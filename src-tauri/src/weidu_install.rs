//! WeiDU process spawning, listing, staging, and cleanup.

use crate::file_version::read_exe_file_version;
use crate::mod_fs::{find_subdir_ci, validate_folder_name};
use crate::process_util::configure_headless;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const INSTALL_EVENT: &str = "weidu-install-event";
const STAGE_PROGRESS_EVENT: &str = "weidu-stage-progress";
const DEFAULT_TIMEOUT_SECS: u64 = 3600;

pub struct RunningWeidu {
    pub child: Mutex<Option<std::process::Child>>,
    pub cancel: Arc<AtomicBool>,
}

impl RunningWeidu {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn clear_cancel(&self) {
        self.cancel.store(false, Ordering::SeqCst);
    }

    pub fn request_cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    let opt = Option::<T>::deserialize(deserializer)?;
    Ok(opt.unwrap_or_default())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeiduComponentInfo {
    pub index: i32,
    pub number: i32,
    pub name: String,
    /// WeiDU may emit `"label": null` when a component has no LABEL flags.
    #[serde(default, deserialize_with = "deserialize_null_default")]
    pub label: Vec<String>,
    #[serde(default)]
    pub group: Vec<String>,
    #[serde(default)]
    pub subgroup: Option<String>,
    #[serde(default)]
    pub forced: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModTp2Candidate {
    pub relative_path: String,
    pub weidu_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeiduLanguageInfo {
    pub index: i32,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStepInput {
    pub weidu_path: String,
    pub tp2_path: String,
    pub game_dir: String,
    pub bg1_dir: Option<String>,
    pub component_id: String,
    pub component_number: i32,
    pub language_index: Option<i32>,
    pub step_id: String,
    pub log_dir: String,
    pub step_folder: String,
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepResult {
    pub exit_code: Option<i32>,
    pub stdout_path: String,
    pub stderr_path: String,
    pub debug_path: Option<String>,
    pub log_verified: bool,
    pub diagnostics: Option<Vec<String>>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageProgress {
    pub phase: String,
    pub message: String,
    pub files_done: u64,
    pub bytes_done: u64,
}

fn emit_stage_progress(app: &AppHandle, payload: StageProgress) {
    let _ = app.emit(STAGE_PROGRESS_EVENT, &payload);
}

fn copy_recursive_with_progress(
    app: &AppHandle,
    from: &Path,
    to: &Path,
    files: &Arc<AtomicU64>,
    bytes: &Arc<AtomicU64>,
    last_progress: &mut Instant,
) -> Result<(), String> {
    if from.is_dir() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(from).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_recursive_with_progress(
                app,
                &entry.path(),
                &to.join(entry.file_name()),
                files,
                bytes,
                last_progress,
            )?;
        }
    } else {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let meta = from.metadata().map_err(|e| e.to_string())?;
        fs::copy(from, to).map_err(|e| e.to_string())?;
        let name = from
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let fd = files.fetch_add(1, Ordering::SeqCst) + 1;
        let bd = bytes.fetch_add(meta.len(), Ordering::SeqCst) + meta.len();
        if last_progress.elapsed() >= Duration::from_millis(100) {
            *last_progress = Instant::now();
            emit_stage_progress(
                app,
                StageProgress {
                    phase: "copy".into(),
                    message: name,
                    files_done: fd,
                    bytes_done: bd,
                },
            );
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum InstallEventPayload {
    OutputBatch {
        stream: String,
        lines: Vec<String>,
    },
    Classified {
        level: String,
        message: String,
    },
    InputRequired {
        prompt: String,
    },
    StepStarted {
        step_id: String,
    },
    StepFinished {
        step_id: String,
        success: bool,
        exit_code: Option<i32>,
    },
    /// Full command line about to run (exe + args); no process output.
    CommandLogged {
        command: String,
    },
}

fn emit_event(app: &AppHandle, payload: InstallEventPayload) {
    let _ = app.emit(INSTALL_EVENT, &payload);
}

fn format_weidu_command(exe: &Path, cwd: &Path, args: &[String]) -> String {
    fn quote_arg(s: &str) -> String {
        if s.is_empty() || s.chars().any(|c| c.is_whitespace() || c == '"') {
            format!("\"{}\"", s.replace('"', "\\\""))
        } else {
            s.to_string()
        }
    }
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(quote_arg(&exe.to_string_lossy()));
    for a in args {
        parts.push(quote_arg(a));
    }
    format!("[{}] {}", cwd.to_string_lossy(), parts.join(" "))
}

fn emit_command_logged(app: &AppHandle, exe: &Path, cwd: &Path, args: &[String]) {
    emit_event(
        app,
        InstallEventPayload::CommandLogged {
            command: format_weidu_command(exe, cwd, args),
        },
    );
}

fn emit_classified_error(app: &AppHandle, message: &str) {
    emit_event(
        app,
        InstallEventPayload::Classified {
            level: "error".into(),
            message: message.to_string(),
        },
    );
}

fn validate_weidu_path(path: &str) -> Result<PathBuf, String> {
    let p = strip_verbatim_prefix(&PathBuf::from(path.trim()));
    if p.as_os_str().is_empty() {
        return Err("WeiDU executable path is not set".into());
    }
    if !p.is_file() {
        return Err(format!("WeiDU executable not found: {}", p.display()));
    }
    Ok(p)
}

/// Strip Windows `\\?\` verbatim prefix so canonicalize'd paths strip_prefix cleanly.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// WeiDU TRA / %MOD_FOLDER% resolve relative to the parent of the folder that
/// contains the tp2 (e.g. cwd=`…/A7-DlcMerger`, tp2=`DlcMerger/DlcMerger.tp2`),
/// not always the game root. Nested download layouts need that parent cwd.
/// `game_dir` is still required so we refuse tp2 paths outside the game tree.
fn weidu_game_cwd_and_tp2_arg(game_dir: &Path, tp2: &Path) -> Result<(PathBuf, String), String> {
    let game = PathBuf::from(game_dir);
    if !game.is_dir() {
        return Err(format!("Game directory not found: {}", game.display()));
    }
    if !tp2.is_file() {
        return Err(format!("TP2 not found: {}", tp2.display()));
    }

    let game_canon =
        fs::canonicalize(&game).map_err(|e| format!("Cannot resolve game directory: {e}"))?;
    let tp2_canon = fs::canonicalize(tp2).map_err(|e| format!("Cannot resolve TP2 path: {e}"))?;
    let game_clean = strip_verbatim_prefix(&game_canon);
    let tp2_clean = strip_verbatim_prefix(&tp2_canon);

    if !tp2_clean.starts_with(&game_clean) {
        return Err(format!(
            "TP2 is not under game directory (tp2={}, game={})",
            tp2.display(),
            game.display()
        ));
    }

    let mod_folder = tp2_clean
        .parent()
        .ok_or_else(|| format!("TP2 has no parent directory: {}", tp2.display()))?;
    // Parent of the folder that contains the tp2. For `game/MyMod/setup.tp2` that is
    // the game dir; for `game/A7-DlcMerger/DlcMerger/DlcMerger.tp2` it is A7-DlcMerger
    // (required so LANGUAGE paths like `DlcMerger/languages/...` resolve).
    let cwd_clean = mod_folder
        .parent()
        .filter(|p| *p == game_clean.as_path() || p.starts_with(&game_clean))
        .unwrap_or(game_clean.as_path());

    let rel = tp2_clean.strip_prefix(cwd_clean).map_err(|_| {
        format!(
            "TP2 is not under WeiDU cwd (tp2={}, cwd={})",
            tp2.display(),
            cwd_clean.display()
        )
    })?;
    let tp2_arg = rel.to_string_lossy().replace('\\', "/");
    if tp2_arg.is_empty() || tp2_arg.split('/').any(|p| p == "..") {
        return Err("Invalid relative TP2 path".into());
    }

    // Prefer the non-verbatim path for process cwd (WeiDU is picky on Windows).
    let cwd = if cwd_clean == game_clean.as_path() {
        game
    } else {
        let rel_cwd = cwd_clean
            .strip_prefix(&game_clean)
            .map(|p| game.join(p))
            .unwrap_or_else(|_| cwd_clean.to_path_buf());
        rel_cwd
    };

    Ok((cwd, tp2_arg))
}

fn run_weidu_capture(
    app: &AppHandle,
    weidu: &Path,
    cwd: &Path,
    args: &[String],
) -> Result<String, String> {
    emit_command_logged(app, weidu, cwd, args);
    run_weidu_capture_quiet(weidu, cwd, args)
}

fn run_weidu_capture_quiet(weidu: &Path, cwd: &Path, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new(weidu);
    configure_headless(&mut cmd);
    let output = cmd
        .current_dir(cwd)
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let combined = if !stdout.trim().is_empty() {
        let stderr_trim = stderr.trim();
        if stderr_trim.is_empty() || stdout.trim() == stderr_trim || stdout.contains(stderr_trim) {
            stdout
        } else {
            format!("{stdout}\n{stderr}")
        }
    } else {
        stderr
    };
    if !output.status.success() && combined.trim().is_empty() {
        return Err(format!(
            "WeiDU exited with status {} without output",
            output.status
        ));
    }
    Ok(combined)
}

/// Find the closing `]` matching `text[start]` (`[`), ignoring brackets inside JSON strings.
fn find_matching_array_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if start >= bytes.len() || bytes[start] != b'[' {
        return None;
    }
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escape = false;
    for (idx, &b) in bytes.iter().enumerate().skip(start) {
        if in_string {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(idx);
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_json_array<T: for<'de> Deserialize<'de>>(text: &str) -> Result<Vec<T>, String> {
    // Do not use bare find('[') — WeiDU banners look like `[D:\path\weidu.exe] version …`.
    let bytes = text.as_bytes();
    let mut last_err: Option<String> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            // Real JSON arrays start with `{`, `"`, or `]` (empty). Path banners start with a drive letter.
            if j < bytes.len() && matches!(bytes[j], b'{' | b'"' | b']') {
                if let Some(end) = find_matching_array_end(text, i) {
                    let slice = &text[i..=end];
                    match serde_json::from_str::<Vec<T>>(slice) {
                        Ok(v) => return Ok(v),
                        Err(e) => last_err = Some(format!("Invalid JSON: {e}")),
                    }
                }
            }
        }
        i += 1;
    }
    Err(last_err.unwrap_or_else(|| "No JSON array in WeiDU output".into()))
}

#[tauri::command]
pub async fn list_weidu_components(
    app: AppHandle,
    weidu_path: String,
    tp2_path: String,
    game_dir: String,
    lang: i32,
) -> Result<Vec<WeiduComponentInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_weidu_components_blocking(app, weidu_path, tp2_path, game_dir, lang)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_weidu_components_blocking(
    app: AppHandle,
    weidu_path: String,
    tp2_path: String,
    game_dir: String,
    lang: i32,
) -> Result<Vec<WeiduComponentInfo>, String> {
    let weidu = validate_weidu_path(&weidu_path)?;
    let tp2 = PathBuf::from(tp2_path.trim());
    let (cwd, tp2_arg) = weidu_game_cwd_and_tp2_arg(Path::new(game_dir.trim()), &tp2)?;
    let args = vec![
        "--nogame".into(),
        "--noautoupdate".into(),
        "--list-components-json".into(),
        tp2_arg,
        lang.to_string(),
    ];
    let out = match run_weidu_capture(&app, &weidu, &cwd, &args) {
        Ok(text) => text,
        Err(e) => {
            emit_classified_error(&app, &e);
            return Err(e);
        }
    };
    // Probe stdout is used only for parsing — do not mirror into the WeiDU/Results console.
    parse_json_array(&out).map_err(|e| {
        emit_classified_error(&app, &e);
        e
    })
}

fn parse_languages_output(text: &str) -> Vec<WeiduLanguageInfo> {
    if let Ok(list) = parse_json_array::<WeiduLanguageInfo>(text) {
        return list;
    }
    if let Ok(raw) = parse_json_array::<serde_json::Value>(text) {
        let mut out = Vec::new();
        for (i, v) in raw.iter().enumerate() {
            if let Some(s) = v.as_str() {
                out.push(WeiduLanguageInfo {
                    index: i as i32,
                    name: s.to_string(),
                });
            } else if let (Some(idx), Some(name)) = (
                v.get("index").and_then(|x| x.as_i64()),
                v.get("name").and_then(|x| x.as_str()),
            ) {
                out.push(WeiduLanguageInfo {
                    index: idx as i32,
                    name: name.to_string(),
                });
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[')
            && (line.contains("] WeiDU version") || line.contains(" translation strings"))
        {
            continue;
        }
        if let Some((idx, name)) = line.split_once(':') {
            if let Ok(index) = idx.trim().parse::<i32>() {
                out.push(WeiduLanguageInfo {
                    index,
                    name: name.trim().to_string(),
                });
                continue;
            }
        }
        out.push(WeiduLanguageInfo {
            index: out.len() as i32,
            name: line.to_string(),
        });
    }
    out
}

#[tauri::command]
pub async fn list_weidu_languages(
    app: AppHandle,
    weidu_path: String,
    tp2_path: String,
    game_dir: String,
) -> Result<Vec<WeiduLanguageInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_weidu_languages_blocking(app, weidu_path, tp2_path, game_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_weidu_languages_blocking(
    app: AppHandle,
    weidu_path: String,
    tp2_path: String,
    game_dir: String,
) -> Result<Vec<WeiduLanguageInfo>, String> {
    let weidu = validate_weidu_path(&weidu_path)?;
    let tp2 = PathBuf::from(tp2_path.trim());
    let (cwd, tp2_arg) = weidu_game_cwd_and_tp2_arg(Path::new(game_dir.trim()), &tp2)?;
    let args = vec![
        "--nogame".into(),
        "--noautoupdate".into(),
        "--list-languages".into(),
        tp2_arg,
    ];
    let out = match run_weidu_capture(&app, &weidu, &cwd, &args) {
        Ok(text) => text,
        Err(e) => {
            emit_classified_error(&app, &e);
            return Err(e);
        }
    };
    // Probe stdout is used only for parsing — do not mirror into the WeiDU/Results console.
    Ok(parse_languages_output(&out))
}

fn classify_line(line: &str) -> Option<&'static str> {
    let lower = line.trim().to_lowercase();
    if lower.is_empty() {
        return None;
    }
    const CHOICE_PHRASES: &[&str] = &[
        "do you want",
        "do you wish to leave these items where they are?",
        "would you like",
        "please enter",
        "please choose",
        "please select",
        "select your language",
        "choose your language",
        "choose one of the following",
        "press any key",
    ];
    for p in CHOICE_PHRASES {
        if lower.contains(p) {
            return Some("inputRequired");
        }
    }
    // Some mods print a bare choice prompt without a preceding "please".
    if (lower.starts_with("choose ")
        || lower.starts_with("select ")
        || lower.starts_with("enter ")
        || lower.starts_with("your choice")
        || lower.starts_with("choice:"))
        && (lower.contains('?') || lower.contains(':'))
    {
        return Some("inputRequired");
    }
    const ERROR_PHRASES: &[&str] = &[
        "not installed due to errors",
        "stopping installation because of error",
        "error installing",
        "failed to install",
        "error:",
    ];
    for p in ERROR_PHRASES {
        if lower.contains(p) {
            return Some("error");
        }
    }
    const WARNING_PHRASES: &[&str] = &[
        "installed with warnings",
        "warning:",
        "continuing despite error",
    ];
    for p in WARNING_PHRASES {
        if lower.contains(p) {
            return Some("warning");
        }
    }
    const FINISHED_PHRASES: &[&str] = &[
        "successfully installed",
        "installation complete",
        "installed successfully",
    ];
    for p in FINISHED_PHRASES {
        if lower.contains(p) {
            return Some("finished");
        }
    }
    None
}

/// `{NNN}-{safeMod}-{safeComponent}` → `{safeMod}-{safeComponent}` for stream filenames.
fn stream_stem_from_folder(step_folder: &str) -> String {
    let trimmed = step_folder.trim();
    match trimmed.split_once('-') {
        Some((_, rest)) if !rest.is_empty() => rest.to_string(),
        _ => {
            if trimmed.is_empty() {
                "step".into()
            } else {
                trimmed.to_string()
            }
        }
    }
}

fn step_stream_paths(step_dir: &Path, step_folder: &str) -> (PathBuf, PathBuf) {
    let stem = stream_stem_from_folder(step_folder);
    (
        step_dir.join(format!("{stem}-mod.log")),
        step_dir.join(format!("{stem}-component.log")),
    )
}

fn find_debug_file(tp2: &Path) -> Option<PathBuf> {
    let search_dir = tp2.parent()?;
    let entries = fs::read_dir(search_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.ends_with(".debug") && name.contains("setup") {
            return Some(path);
        }
    }
    None
}

fn verify_weidu_log(game_dir: &Path, tp2: &Path, lang: i32, number: i32) -> bool {
    let Some(log_path) = find_named_file_ci(game_dir, "weidu.log") else {
        return false;
    };
    let Ok(text) = read_weidu_log_text(&log_path) else {
        return false;
    };
    let tp2_norm = tp2
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let tp2_name = tp2
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let Ok(re) = Regex::new(r"(?i)^~([^~]+)~ #(\d+) #(\d+)") else {
        return false;
    };
    for line in text.lines() {
        let Some(caps) = re.captures(line.trim()) else {
            continue;
        };
        let path = caps
            .get(1)
            .map(|m| m.as_str().replace('\\', "/").to_ascii_lowercase())
            .unwrap_or_default();
        let lang_idx: i32 = caps
            .get(2)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(-1);
        let num: i32 = caps
            .get(3)
            .and_then(|m| m.as_str().parse().ok())
            .unwrap_or(-1);
        if lang_idx != lang {
            continue;
        }
        if !(path == tp2_norm || path.ends_with(&tp2_name) || tp2_norm.ends_with(&path)) {
            continue;
        }
        if num == number {
            return true;
        }
    }
    false
}

fn weidu_language_args(language_index: Option<i32>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(index) = language_index {
        args.extend(["--language".into(), index.to_string()]);
    }
    // Set the EE game language independently of the mod's TRA language.
    args.extend(["--use-lang".into(), "en_US".into()]);
    args
}

// Bound both the queue and each IPC payload. Idle pipes flush within 50 ms,
// while prompts flush immediately; no timer depends on another output line arriving.
fn dispatch_output(receiver: mpsc::Receiver<String>, mut emit: impl FnMut(Vec<String>)) {
    while let Ok(first) = receiver.recv() {
        let deadline = Instant::now() + Duration::from_millis(50);
        let mut bytes = first.len();
        let mut prompt = classify_line(&first) == Some("inputRequired");
        let mut lines = vec![first];
        while !prompt && lines.len() < 128 && bytes < 64 * 1024 {
            match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(line) => {
                    bytes += line.len();
                    prompt = classify_line(&line) == Some("inputRequired");
                    lines.push(line);
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
            }
        }
        emit(lines);
    }
}

// Keep only distinct diagnostic lines from this invocation. An incomplete
// capture must never allow an exit-3 result to be treated as clean.
fn capture_diagnostic(diagnostics: &mut Option<Vec<String>>, line: &str) {
    let Some(lines) = diagnostics.as_mut() else {
        return;
    };
    let line = line.trim();
    let lower = line.to_ascii_lowercase();
    if lower.starts_with("installed with warnings") {
        return;
    }
    if lower.contains("warning") || lower.contains("error") || lower.contains("failed to install") {
        if line.len() > 4096 || lines.len() >= 32 {
            *diagnostics = None;
        } else if !lines.iter().any(|existing| existing == line) {
            lines.push(line.to_owned());
        }
    }
}

fn stream_pipe(
    reader: impl BufRead + Send + 'static,
    stream: &'static str,
    step_log: PathBuf,
    run_log: PathBuf,
    cancel: Arc<AtomicBool>,
    app: AppHandle,
) -> thread::JoinHandle<Option<Vec<String>>> {
    thread::spawn(move || {
        let (sender, receiver) = mpsc::sync_channel(256);
        let dispatcher = thread::spawn(move || {
            dispatch_output(receiver, |lines| {
                let prompts: Vec<_> = lines
                    .iter()
                    .filter(|line| classify_line(line) == Some("inputRequired"))
                    .cloned()
                    .collect();
                emit_event(
                    &app,
                    InstallEventPayload::OutputBatch {
                        stream: stream.into(),
                        lines,
                    },
                );
                for prompt in prompts {
                    emit_event(&app, InstallEventPayload::InputRequired { prompt });
                }
            });
        });
        // Keep the files open for the entire pipe instead of opening both for every line.
        // Writes are unbuffered so tails remain readable when the step completes.
        let open_log = |path: &Path| {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            OpenOptions::new().create(true).append(true).open(path).ok()
        };
        let mut step_file = open_log(&step_log);
        let mut run_file = open_log(&run_log);
        let mut diagnostics = Some(Vec::new());
        for line in reader.lines() {
            let line = match line {
                Ok(line) => line,
                // Match the existing handling of non-UTF-8 WeiDU lines while
                // continuing to drain the pipe. Other I/O errors end the reader.
                Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
                    diagnostics = None;
                    continue;
                }
                Err(_) => return None,
            };
            if cancel.load(Ordering::SeqCst) {
                return None;
            }
            capture_diagnostic(&mut diagnostics, &line);
            let nl = format!("{line}\n");
            if let Some(file) = step_file.as_mut() {
                let _ = file.write_all(nl.as_bytes());
            }
            if let Some(file) = run_file.as_mut() {
                let _ = file.write_all(nl.as_bytes());
            }
            if sender.send(line).is_err() {
                return None;
            }
        }
        drop(sender);
        let _ = dispatcher.join();
        diagnostics
    })
}

/// WeiDU mod id = folder that contains the tp2 → `setup-{weiduId}.exe` in the game dir.
fn setup_exe_for_tp2(game_dir: &Path, tp2: &Path) -> Result<(String, PathBuf), String> {
    let weidu_id = tp2
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Cannot derive WeiDU id from tp2: {}", tp2.display()))?;
    validate_folder_name(&weidu_id)?;
    let setup_name = if cfg!(windows) {
        format!("setup-{weidu_id}.exe")
    } else {
        format!("setup-{weidu_id}")
    };
    Ok((weidu_id, game_dir.join(&setup_name)))
}

fn is_setup_copy_lock(error: &std::io::Error) -> bool {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const ERROR_USER_MAPPED_FILE: i32 = 1224;
    cfg!(windows)
        && matches!(
            error.raw_os_error(),
            Some(ERROR_SHARING_VIOLATION | ERROR_USER_MAPPED_FILE)
        )
}

fn copy_weidu_setup(
    weidu: &Path,
    setup: &Path,
    mut wait: impl FnMut(Duration),
) -> Result<(), String> {
    // Windows can briefly keep the previous component's executable locked after exit.
    let mut delays = [50, 100, 200, 400, 800, 1000].into_iter();
    loop {
        let Err(error) = fs::copy(weidu, setup) else {
            return Ok(());
        };
        if is_setup_copy_lock(&error) {
            if let Some(ms) = delays.next() {
                wait(Duration::from_millis(ms));
                continue;
            }
        }
        return Err(format!(
            "Failed to copy WeiDU to {}: {error}",
            setup.display()
        ));
    }
}

/// Single edit point for WeiDU install command exceptions.
/// Key is exact InstallSequence component id (e.g. "EET:0").
fn weidu_install_exception_args(input: &RunStepInput, game_dir: &Path) -> Option<Vec<String>> {
    let bg1_arg = input
        .bg1_dir
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| p.to_string())
        .unwrap_or_else(|| game_dir.to_string_lossy().into_owned());
    match input.component_id.as_str() {
        "EET:0" => Some(vec!["--args-list".into(), "sp".into(), bg1_arg]),
        _ => None,
    }
}

#[tauri::command]
pub async fn run_weidu_step(app: AppHandle, input: RunStepInput) -> Result<StepResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state_app = app.clone();
        let state = state_app.state::<RunningWeidu>();
        run_weidu_step_blocking(app, &state, input)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_weidu_step_blocking(
    app: AppHandle,
    state: &RunningWeidu,
    input: RunStepInput,
) -> Result<StepResult, String> {
    state.clear_cancel();
    let weidu = validate_weidu_path(&input.weidu_path)?;
    let tp2 = PathBuf::from(input.tp2_path.trim());
    let game_dir = PathBuf::from(input.game_dir.trim());
    if !tp2.is_file() {
        return Err(format!("TP2 not found: {}", tp2.display()));
    }
    if !game_dir.is_dir() {
        return Err(format!("Game directory not found: {}", game_dir.display()));
    }

    let log_dir = PathBuf::from(input.log_dir.trim());
    let step_dir = log_dir.join(&input.step_folder);
    fs::create_dir_all(&step_dir).map_err(|e| e.to_string())?;
    let (stdout_path, stderr_path) = step_stream_paths(&step_dir, &input.step_folder);
    let run_stdout = log_dir.join("run-stdout.log");
    let run_stderr = log_dir.join("run-stderr.log");

    let (cwd, _tp2_arg) = weidu_game_cwd_and_tp2_arg(&game_dir, &tp2)?;
    let (weidu_id, setup_exe) = setup_exe_for_tp2(&game_dir, &tp2)?;
    crate::install_compatibility::require_compatible(&game_dir, &weidu_id)?;
    copy_weidu_setup(&weidu, &setup_exe, thread::sleep)?;
    if state.cancel.load(Ordering::SeqCst) {
        return Err("Installation cancelled".into());
    }

    // setup-{weiduId}.exe auto-binds the tp2; do not pass the tp2 path as argv.
    // --no-exit-pause / --skip-at-view avoid interactive pauses during automated installs.
    let mut args: Vec<String> = vec![
        "--noautoupdate".into(),
        "--no-exit-pause".into(),
        "--skip-at-view".into(),
    ];
    args.extend(weidu_language_args(input.language_index));
    args.extend(["--force-install".into(), input.component_number.to_string()]);
    if let Some(extra_args) = weidu_install_exception_args(&input, &game_dir) {
        emit_event(
            &app,
            InstallEventPayload::Classified {
                level: "info".into(),
                message: format!(
                    "Applying WeiDU install exception for {}",
                    input.component_id
                ),
            },
        );
        args.extend(extra_args);
    }

    emit_event(
        &app,
        InstallEventPayload::StepStarted {
            step_id: input.step_id.clone(),
        },
    );

    emit_command_logged(&app, &setup_exe, &cwd, &args);

    let timeout = Duration::from_secs(input.timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS));
    let cancel = Arc::clone(&state.cancel);

    let mut cmd = Command::new(&setup_exe);
    configure_headless(&mut cmd);
    let mut child = cmd
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args(&args)
        .spawn()
        .map_err(|e| e.to_string())?;

    let mut pipes = Vec::new();
    if let Some(out) = child.stdout.take() {
        pipes.push(stream_pipe(
            BufReader::new(out),
            "stdout",
            stdout_path.clone(),
            run_stdout.clone(),
            Arc::clone(&cancel),
            app.clone(),
        ));
    }
    if let Some(err) = child.stderr.take() {
        pipes.push(stream_pipe(
            BufReader::new(err),
            "stderr",
            stderr_path.clone(),
            run_stderr.clone(),
            Arc::clone(&cancel),
            app.clone(),
        ));
    }

    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        *guard = Some(child);
    }

    let start = Instant::now();
    let mut timed_out = false;
    let mut cancelled = false;
    loop {
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            state.request_cancel();
            break;
        }
        let done = {
            let mut guard = state.child.lock().map_err(|e| e.to_string())?;
            if let Some(ref mut c) = guard.as_mut() {
                match c.try_wait() {
                    Ok(Some(_)) => true,
                    Ok(None) => false,
                    Err(e) => return Err(e.to_string()),
                }
            } else {
                true
            }
        };
        if done {
            break;
        }
        if start.elapsed() > timeout {
            timed_out = true;
            state.request_cancel();
            break;
        }
        thread::sleep(Duration::from_millis(200));
    }

    let exit_code = {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(mut c) = guard.take() {
            c.wait().ok().and_then(|s| s.code())
        } else {
            None
        }
    };
    let duration_ms = start.elapsed().as_millis() as u64;

    let diagnostics = if !cancelled && !timed_out {
        let mut lines = Some(Vec::new());
        for pipe in pipes {
            match pipe.join() {
                Ok(Some(batch)) => {
                    if let Some(all) = &mut lines {
                        all.extend(batch);
                    }
                }
                _ => lines = None,
            }
        }
        lines
    } else {
        None
    };

    let debug_src = find_debug_file(&tp2);
    let debug_path = debug_src.as_ref().map(|src| {
        let dest = step_dir.join(src.file_name().unwrap_or_default());
        let _ = fs::copy(src, &dest);
        dest.to_string_lossy().into_owned()
    });

    let log_verified = verify_weidu_log(
        &game_dir,
        &tp2,
        // WeiDU records language 0 when the TP2 declares none.
        input.language_index.unwrap_or(0),
        input.component_number,
    );
    // 0 = success, 3 = installed with warnings (non-breaking). Exact status is refined in TS.
    let success = !timed_out && !cancelled && matches!(exit_code, Some(0) | Some(3));

    emit_event(
        &app,
        InstallEventPayload::StepFinished {
            step_id: input.step_id.clone(),
            success,
            exit_code,
        },
    );

    Ok(StepResult {
        exit_code,
        stdout_path: stdout_path.to_string_lossy().into_owned(),
        stderr_path: stderr_path.to_string_lossy().into_owned(),
        debug_path,
        log_verified,
        diagnostics,
        timed_out,
        cancelled,
        duration_ms,
    })
}

#[tauri::command]
pub fn send_weidu_stdin(state: State<'_, RunningWeidu>, text: String) -> Result<(), String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    let child = guard.as_mut().ok_or("No WeiDU process running")?;
    let stdin = child.stdin.as_mut().ok_or("WeiDU stdin not available")?;
    let line = if text.ends_with('\n') {
        text
    } else {
        format!("{text}\n")
    };
    stdin
        .write_all(line.as_bytes())
        .map_err(|e| e.to_string())?;
    stdin.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cancel_weidu_step(state: State<'_, RunningWeidu>) {
    state.request_cancel();
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForceUninstallInput {
    pub weidu_path: String,
    pub tp2_path: String,
    pub game_dir: String,
    pub component_number: i32,
    pub language_index: Option<i32>,
    pub log_dir: String,
    pub step_folder: String,
}

/// Same launcher as install: copy weidu → `setup-{weiduId}.exe`, run that exe (no tp2 argv)
/// with `--force-uninstall` to roll back a component.
#[tauri::command]
pub async fn run_weidu_force_uninstall(
    app: AppHandle,
    input: ForceUninstallInput,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_weidu_force_uninstall_blocking(app, input))
        .await
        .map_err(|e| e.to_string())?
}

fn run_weidu_force_uninstall_blocking(
    app: AppHandle,
    input: ForceUninstallInput,
) -> Result<(), String> {
    let weidu = validate_weidu_path(&input.weidu_path)?;
    let tp2 = PathBuf::from(input.tp2_path.trim());
    let game_dir = PathBuf::from(input.game_dir.trim());
    if !tp2.is_file() {
        return Err(format!("TP2 not found: {}", tp2.display()));
    }
    if !game_dir.is_dir() {
        return Err(format!("Game directory not found: {}", game_dir.display()));
    }

    let log_dir = PathBuf::from(input.log_dir.trim());
    let step_dir = log_dir.join(input.step_folder.trim());
    fs::create_dir_all(&step_dir).map_err(|e| e.to_string())?;
    let (stdout_path, stderr_path) = step_stream_paths(&step_dir, &input.step_folder);
    let run_stdout = log_dir.join("run-stdout.log");
    let run_stderr = log_dir.join("run-stderr.log");

    let (cwd, _tp2_arg) = weidu_game_cwd_and_tp2_arg(&game_dir, &tp2)?;
    let (_, setup_exe) = setup_exe_for_tp2(&game_dir, &tp2)?;
    copy_weidu_setup(&weidu, &setup_exe, thread::sleep)?;

    let mut args = vec!["--noautoupdate".into()];
    args.extend(weidu_language_args(input.language_index));
    args.extend([
        "--force-uninstall".into(),
        input.component_number.to_string(),
    ]);

    emit_command_logged(&app, &setup_exe, &cwd, &args);

    let cancel = Arc::new(AtomicBool::new(false));

    let mut cmd = Command::new(&setup_exe);
    configure_headless(&mut cmd);
    let mut child = cmd
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args(&args)
        .spawn()
        .map_err(|e| e.to_string())?;

    let mut pipes = Vec::new();
    if let Some(out) = child.stdout.take() {
        pipes.push(stream_pipe(
            BufReader::new(out),
            "stdout",
            stdout_path.clone(),
            run_stdout.clone(),
            Arc::clone(&cancel),
            app.clone(),
        ));
    }
    if let Some(err) = child.stderr.take() {
        pipes.push(stream_pipe(
            BufReader::new(err),
            "stderr",
            stderr_path.clone(),
            run_stderr.clone(),
            Arc::clone(&cancel),
            app.clone(),
        ));
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    for pipe in pipes {
        let _ = pipe.join();
    }

    if !status.success() {
        return Err(format!(
            "Force uninstall exited with status {}",
            status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "unknown".into())
        ));
    }
    Ok(())
}

fn find_tp2_in_dir(dir: &Path) -> Result<PathBuf, String> {
    let candidates = collect_tp2_candidates(dir)?;
    pick_tp2_candidate(candidates, None, None)
}

fn collect_tp2_candidates(dir: &Path) -> Result<Vec<PathBuf>, String> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) -> Result<(), String> {
        if depth > 8 {
            return Ok(());
        }
        let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.is_dir() {
                walk(&path, depth + 1, out)?;
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if name.ends_with(".tp2") {
                out.push(path);
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(dir, 0, &mut out)?;
    if out.is_empty() {
        return Err(format!("No .tp2 found under {}", dir.display()));
    }
    Ok(out)
}

fn source_tp2_context(
    mods_download_dir: &str,
    codename: &str,
    relative_path: &str,
) -> Result<(PathBuf, PathBuf, String), String> {
    let codename = codename.trim();
    validate_folder_name(codename)?;
    let download = PathBuf::from(mods_download_dir.trim());
    if !download.is_dir() {
        return Err("Mods download directory does not exist".into());
    }
    let source_name = find_subdir_ci(&download, codename)?
        .ok_or_else(|| format!("Mod folder \"{codename}\" not found in download directory"))?;
    let source = download.join(source_name);
    let rel = Path::new(relative_path.trim());
    if rel.as_os_str().is_empty()
        || rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err("TP2 path must be a relative path inside the mod folder".into());
    }
    let tp2 = source.join(rel);
    if !tp2.is_file()
        || !tp2
            .extension()
            .map(|x| x.to_string_lossy().eq_ignore_ascii_case("tp2"))
            .unwrap_or(false)
    {
        return Err(format!("TP2 not found: {}", tp2.display()));
    }

    let download_canon = strip_verbatim_prefix(
        &fs::canonicalize(&download).map_err(|e| format!("Cannot resolve mods directory: {e}"))?,
    );
    let source_canon = strip_verbatim_prefix(
        &fs::canonicalize(&source).map_err(|e| format!("Cannot resolve mod folder: {e}"))?,
    );
    let tp2_canon = strip_verbatim_prefix(
        &fs::canonicalize(&tp2).map_err(|e| format!("Cannot resolve TP2 path: {e}"))?,
    );
    if !source_canon.starts_with(&download_canon) || !tp2_canon.starts_with(&source_canon) {
        return Err("TP2 path escapes the selected mod folder".into());
    }

    let mod_folder = tp2_canon
        .parent()
        .ok_or_else(|| format!("TP2 has no parent directory: {}", tp2.display()))?;
    let cwd = mod_folder
        .parent()
        .filter(|p| p.starts_with(&download_canon))
        .unwrap_or(source_canon.as_path())
        .to_path_buf();
    let tp2_arg = tp2_canon
        .strip_prefix(&cwd)
        .map_err(|_| "TP2 is not under the resolved WeiDU working directory".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    if tp2_arg.is_empty() || tp2_arg.split('/').any(|p| p == "..") {
        return Err("Invalid relative TP2 path".into());
    }
    Ok((tp2_canon, cwd, tp2_arg))
}

#[tauri::command]
pub async fn discover_mod_tp2_candidates(
    mods_download_dir: String,
    codename: String,
) -> Result<Vec<ModTp2Candidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        discover_mod_tp2_candidates_blocking(mods_download_dir, codename)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn discover_mod_tp2_candidates_blocking(
    mods_download_dir: String,
    codename: String,
) -> Result<Vec<ModTp2Candidate>, String> {
    let codename = codename.trim();
    validate_folder_name(codename)?;
    let download = PathBuf::from(mods_download_dir.trim());
    if !download.is_dir() {
        return Err("Mods download directory does not exist".into());
    }
    let source_name = find_subdir_ci(&download, codename)?
        .ok_or_else(|| format!("Mod folder \"{codename}\" not found in download directory"))?;
    let source = download.join(source_name);
    let download_canon = strip_verbatim_prefix(
        &fs::canonicalize(&download).map_err(|e| format!("Cannot resolve mods directory: {e}"))?,
    );
    let source_canon = strip_verbatim_prefix(
        &fs::canonicalize(&source).map_err(|e| format!("Cannot resolve mod folder: {e}"))?,
    );
    if !source_canon.starts_with(&download_canon) {
        return Err("Selected mod folder escapes the mods download directory".into());
    }
    let mut paths = collect_tp2_candidates(&source)?;
    paths.sort_by(|a, b| {
        let suspicious = |p: &Path| {
            path_has_segment(p, "test")
                || path_has_segment(p, "tests")
                || path_has_segment(p, "fixture")
                || path_has_segment(p, "fixtures")
        };
        suspicious(a)
            .cmp(&suspicious(b))
            .then_with(|| compare_tp2_candidates(a, b))
    });
    paths
        .into_iter()
        .map(|path| {
            let canon = strip_verbatim_prefix(
                &fs::canonicalize(&path).map_err(|e| format!("Cannot resolve TP2 path: {e}"))?,
            );
            if !canon.starts_with(&source_canon) {
                return Err("Discovered TP2 path escapes the selected mod folder".into());
            }
            let relative_path = canon
                .strip_prefix(&source_canon)
                .map_err(|_| "Cannot make TP2 path relative to mod folder".to_string())?
                .to_string_lossy()
                .trim_start_matches(['/', '\\'])
                .replace('\\', "/");
            let weidu_id = canon
                .parent()
                .and_then(Path::file_name)
                .map(|x| x.to_string_lossy().into_owned())
                .ok_or_else(|| "Cannot derive WeiDU id from TP2 path".to_string())?;
            Ok(ModTp2Candidate {
                relative_path,
                weidu_id,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn list_mod_weidu_languages(
    weidu_path: String,
    mods_download_dir: String,
    codename: String,
    tp2_relative_path: String,
) -> Result<Vec<WeiduLanguageInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_mod_weidu_languages_blocking(
            weidu_path,
            mods_download_dir,
            codename,
            tp2_relative_path,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_mod_weidu_languages_blocking(
    weidu_path: String,
    mods_download_dir: String,
    codename: String,
    tp2_relative_path: String,
) -> Result<Vec<WeiduLanguageInfo>, String> {
    let weidu = validate_weidu_path(&weidu_path)?;
    let (_, cwd, tp2_arg) = source_tp2_context(&mods_download_dir, &codename, &tp2_relative_path)?;
    let args = vec![
        "--nogame".into(),
        "--noautoupdate".into(),
        "--list-languages".into(),
        tp2_arg,
    ];
    let out = run_weidu_capture_quiet(&weidu, &cwd, &args)?;
    Ok(parse_languages_output(&out))
}

#[derive(Serialize)]
pub struct ModComponentListing {
    components: Vec<WeiduComponentInfo>,
    source: Option<String>,
}

#[tauri::command]
pub async fn list_mod_weidu_components(
    weidu_path: String,
    mods_download_dir: String,
    codename: String,
    tp2_relative_path: String,
    lang: i32,
) -> Result<ModComponentListing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_mod_weidu_components_blocking(
            weidu_path,
            mods_download_dir,
            codename,
            tp2_relative_path,
            lang,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn list_mod_weidu_components_blocking(
    weidu_path: String,
    mods_download_dir: String,
    codename: String,
    tp2_relative_path: String,
    lang: i32,
) -> Result<ModComponentListing, String> {
    let weidu = validate_weidu_path(&weidu_path)?;
    let (tp2, cwd, tp2_arg) = source_tp2_context(&mods_download_dir, &codename, &tp2_relative_path)?;
    let args = vec![
        "--nogame".into(),
        "--noautoupdate".into(),
        "--list-components-json".into(),
        tp2_arg,
        lang.to_string(),
    ];
    let components = parse_json_array(&run_weidu_capture_quiet(&weidu, &cwd, &args)?)?;
    // Supplemental source hints must never prevent browsing a valid WeiDU listing.
    let source = fs::read(tp2)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
    Ok(ModComponentListing { components, source })
}

fn path_has_segment(path: &Path, segment: &str) -> bool {
    let target = segment.to_ascii_lowercase();
    path.components()
        .any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase() == target)
}

fn windows_engine_folder_from_version(version: &str) -> Option<String> {
    let parts: Vec<&str> = version
        .trim()
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() >= 2 {
        Some(format!("windows-engine-v{}.{}", parts[0], parts[1]))
    } else {
        None
    }
}

fn parse_windows_engine_rank(path: &Path) -> Option<(u32, u32)> {
    for c in path.components() {
        let name = c.as_os_str().to_string_lossy().to_ascii_lowercase();
        let Some(rest) = name.strip_prefix("windows-engine-v") else {
            continue;
        };
        let mut parts = rest.split('.');
        let major = parts.next()?.parse().ok()?;
        let minor = parts.next()?.parse().ok()?;
        return Some((major, minor));
    }
    None
}

fn pick_bubb_pathfinding_candidates(
    candidates: Vec<PathBuf>,
    game_version: Option<&str>,
) -> Vec<PathBuf> {
    let bubb: Vec<PathBuf> = candidates
        .iter()
        .filter(|p| path_has_segment(p, "bubb_revert_pathfinding"))
        .cloned()
        .collect();
    let pool = if bubb.is_empty() { candidates } else { bubb };

    if let Some(folder) = game_version.and_then(windows_engine_folder_from_version) {
        let matched: Vec<PathBuf> = pool
            .iter()
            .filter(|p| path_has_segment(p, &folder))
            .cloned()
            .collect();
        if !matched.is_empty() {
            return matched;
        }
    }

    // Fall back to highest windows-engine-v* present.
    let mut ranked: Vec<(u32, u32, PathBuf)> = pool
        .iter()
        .filter_map(|p| parse_windows_engine_rank(p).map(|(maj, min)| (maj, min, p.clone())))
        .collect();
    if ranked.is_empty() {
        return pool;
    }
    ranked.sort_by(|a, b| (b.0, b.1).cmp(&(a.0, a.1)));
    let (best_maj, best_min, _) = ranked[0];
    ranked
        .into_iter()
        .filter(|(maj, min, _)| *maj == best_maj && *min == best_min)
        .map(|(_, _, p)| p)
        .collect()
}

// A nested setup-*.tp2 can be a bundled helper (e.g. IWD1_EET).
// Prefer the shallowest installer, using the setup prefix only to break ties.
fn compare_tp2_candidates(a: &Path, b: &Path) -> std::cmp::Ordering {
    let setup = |p: &Path| {
        p.file_name().is_some_and(|n| {
            n.to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("setup-")
        })
    };
    a.components()
        .count()
        .cmp(&b.components().count())
        .then_with(|| setup(b).cmp(&setup(a)))
        .then_with(|| {
            a.to_string_lossy()
                .to_ascii_lowercase()
                .cmp(&b.to_string_lossy().to_ascii_lowercase())
        })
}

fn pick_tp2_candidate(
    candidates: Vec<PathBuf>,
    tp2_hint: Option<&str>,
    game_version: Option<&str>,
) -> Result<PathBuf, String> {
    let mut pool = candidates;
    if let Some(hint) = tp2_hint.map(str::trim).filter(|h| !h.is_empty()) {
        let hinted: Vec<PathBuf> = pool
            .iter()
            .filter(|p| path_has_segment(p, hint))
            .cloned()
            .collect();
        if !hinted.is_empty() {
            pool = hinted;
        }
    }

    let hint_is_bubb = tp2_hint
        .map(|h| h.eq_ignore_ascii_case("bubb_revert_pathfinding"))
        .unwrap_or(false);
    if hint_is_bubb
        || pool
            .iter()
            .all(|p| path_has_segment(p, "bubb_revert_pathfinding"))
    {
        // Engine-folder picking is only for bubb_revert_pathfinding.
        pool = pick_bubb_pathfinding_candidates(pool, game_version);
    }

    pool.sort_by(|a, b| compare_tp2_candidates(a, b));
    pool.into_iter()
        .next()
        .ok_or_else(|| "No .tp2 candidate remaining after filters".to_string())
}

#[tauri::command]
pub async fn stage_mod_into_game_dir(
    app: AppHandle,
    mods_download_dir: String,
    codename: String,
    game_dir: String,
    tp2_hint: Option<String>,
    game_version: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        stage_mod_into_game_dir_blocking(
            app,
            mods_download_dir,
            codename,
            game_dir,
            tp2_hint,
            game_version,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn stage_mod_into_game_dir_blocking(
    app: AppHandle,
    mods_download_dir: String,
    codename: String,
    game_dir: String,
    tp2_hint: Option<String>,
    game_version: Option<String>,
) -> Result<String, String> {
    let codename = codename.trim();
    validate_folder_name(codename)?;
    let download = PathBuf::from(mods_download_dir.trim());
    if !download.is_dir() {
        return Err("Mods download directory does not exist".into());
    }
    let game = PathBuf::from(game_dir.trim());
    if game.as_os_str().is_empty() {
        return Err("Game directory is not set".into());
    }
    fs::create_dir_all(&game).map_err(|e| e.to_string())?;

    let source_name = find_subdir_ci(&download, codename)?
        .ok_or_else(|| format!("Mod folder \"{codename}\" not found in download directory"))?;
    let source_root = download.join(&source_name);
    let candidates = collect_tp2_candidates(&source_root)?;
    let tp2_in_source =
        pick_tp2_candidate(candidates, tp2_hint.as_deref(), game_version.as_deref())?;
    let mod_folder = tp2_in_source
        .parent()
        .ok_or_else(|| format!("TP2 has no parent directory: {}", tp2_in_source.display()))?;
    let staged_name = mod_folder
        .file_name()
        .ok_or_else(|| format!("Invalid mod folder name for {}", mod_folder.display()))?
        .to_string_lossy()
        .into_owned();
    validate_folder_name(&staged_name)?;

    let target = game.join(&staged_name);
    crate::install_compatibility::require_compatible(&game, &staged_name)?;
    emit_stage_progress(
        &app,
        StageProgress {
            phase: "start".into(),
            message: format!("Copying {} → {}", mod_folder.display(), target.display()),
            files_done: 0,
            bytes_done: 0,
        },
    );

    if target.exists() {
        if target.is_dir() {
            fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        } else {
            fs::remove_file(&target).map_err(|e| e.to_string())?;
        }
    }
    let files = Arc::new(AtomicU64::new(0));
    let bytes = Arc::new(AtomicU64::new(0));
    copy_recursive_with_progress(
        &app,
        mod_folder,
        &target,
        &files,
        &bytes,
        &mut Instant::now(),
    )?;
    let tp2 = find_tp2_in_dir(&target)?;
    emit_stage_progress(
        &app,
        StageProgress {
            phase: "done".into(),
            message: format!("Staged {}", tp2.display()),
            files_done: files.load(Ordering::SeqCst),
            bytes_done: bytes.load(Ordering::SeqCst),
        },
    );
    Ok(tp2.to_string_lossy().into_owned())
}

fn find_named_file_ci(game: &Path, exe_name: &str) -> Option<PathBuf> {
    let trimmed = exe_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = game.join(trimmed);
    if p.is_file() {
        return Some(p);
    }
    // Also handle differently cased filenames on case-sensitive filesystems.
    let want = trimmed.to_ascii_lowercase();
    let Ok(entries) = fs::read_dir(game) else {
        return None;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name == want && entry.path().is_file() {
            return Some(entry.path());
        }
    }
    None
}

pub(crate) fn find_named_game_exe(game: &Path, exe_name: &str) -> Option<PathBuf> {
    if let Some(path) = find_named_file_ci(game, exe_name) {
        return Some(path);
    }
    // Some BG2 Windows distributions use BaldurII.exe instead of Baldur.exe.
    if exe_name.trim().eq_ignore_ascii_case("Baldur.exe") {
        if let Some(path) = find_named_file_ci(game, "BaldurII.exe") {
            return Some(path);
        }
    }
    // Native Linux names supplement Windows installs used through Proton.
    #[cfg(target_os = "linux")]
    {
        let names: &[&str] = match exe_name.trim().to_ascii_lowercase().as_str() {
            "baldur.exe" => &["BaldursGate", "BaldursGateII"],
            "icewind.exe" => &["IcewindDale"],
            "torment.exe" => &["Torment"],
            _ => &[],
        };
        for name in names {
            if let Some(path) = find_named_file_ci(game, name) {
                return Some(path);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn read_game_exe_version(game_dir: String, exe_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_game_exe_version_blocking(game_dir, exe_name))
        .await
        .map_err(|e| e.to_string())?
}

fn read_game_exe_version_blocking(game_dir: String, exe_name: String) -> Result<String, String> {
    let game = PathBuf::from(game_dir.trim());
    if !game.is_dir() {
        return Err("Game directory does not exist".into());
    }
    let exe = find_named_game_exe(&game, &exe_name)
        .ok_or_else(|| format!("No {} found in game directory", exe_name.trim()))?;
    read_exe_file_version(&exe)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupInput {
    pub game_dir: String,
    #[serde(default)]
    pub staged_folders: Vec<String>,
    #[serde(default)]
    pub remove_mod_folders: bool,
    #[serde(default)]
    pub remove_setup_exes: bool,
    #[serde(default)]
    pub remove_debug_files: bool,
    #[serde(default)]
    pub remove_weidu_external: bool,
    #[serde(default)]
    pub remove_zstweaks_logs: bool,
    #[serde(default)]
    pub remove_weidu_conf: bool,
    /// Delete the entire game_dir (EET BG1 wipe). Skips per-artifact cleanup.
    #[serde(default)]
    pub remove_entire_game_dir: bool,
}

pub(crate) fn is_setup_exe_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("setup-")
        && (n.ends_with(".exe") || (!cfg!(windows) && Path::new(name).extension().is_none()))
}

pub(crate) fn is_debug_file_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".debug")
}

fn is_weidu_conf_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("weidu.conf")
}

/// Reject drive roots / bare paths that must never be wiped.
fn is_unsafe_entire_dir_wipe(path: &Path) -> bool {
    let trimmed = path.as_os_str().is_empty();
    if trimmed {
        return true;
    }
    path.file_name().is_none()
}

fn remove_named_subdir(game: &Path, name: &str) -> Result<(), String> {
    validate_folder_name(name)?;
    let path = game.join(name);
    if path.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn cleanup_install_artifacts(input: CleanupInput) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || cleanup_install_artifacts_blocking(input))
        .await
        .map_err(|e| e.to_string())?
}

fn cleanup_install_artifacts_blocking(input: CleanupInput) -> Result<(), String> {
    let game = PathBuf::from(input.game_dir.trim());
    if !game.is_dir() {
        return Err(format!("Game folder not found: {}", game.display()));
    }

    if input.remove_entire_game_dir {
        if is_unsafe_entire_dir_wipe(&game) {
            return Err(format!(
                "Refusing to delete unsafe path: {}",
                game.display()
            ));
        }
        fs::remove_dir_all(&game).map_err(|e| e.to_string())?;
        return Ok(());
    }

    if input.remove_mod_folders {
        for folder in &input.staged_folders {
            let name = folder.trim();
            if name.is_empty() {
                continue;
            }
            remove_named_subdir(&game, name)?;
        }
    }

    if input.remove_weidu_external {
        remove_named_subdir(&game, "weidu_external")?;
    }
    if input.remove_zstweaks_logs {
        remove_named_subdir(&game, "zstweaks_logs")?;
    }

    if input.remove_setup_exes || input.remove_debug_files || input.remove_weidu_conf {
        if let Ok(entries) = fs::read_dir(&game) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                let drop = (input.remove_setup_exes && is_setup_exe_name(&name))
                    || (input.remove_debug_files && is_debug_file_name(&name))
                    || (input.remove_weidu_conf && is_weidu_conf_name(&name));
                if drop {
                    let _ = fs::remove_file(&path);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn read_game_weidu_log(game_dir: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_game_weidu_log_blocking(game_dir))
        .await
        .map_err(|e| e.to_string())?
}

fn read_game_weidu_log_blocking(game_dir: String) -> Result<String, String> {
    let Some(path) = find_named_file_ci(Path::new(game_dir.trim()), "weidu.log") else {
        return Ok(String::new());
    };
    read_weidu_log_text(&path).map_err(|e| e.to_string())
}

fn read_weidu_log_text(path: &Path) -> std::io::Result<String> {
    // Localized comments can contain legacy bytes alongside ASCII TP2 paths and numbers.
    let bytes = fs::read(path)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_diagnostics_without_install_summary() {
        let mut lines = Some(Vec::new());
        for line in [
            "Installing [Component]",
            " WARNING EET_NPC_TRANSITION: missing file ",
            "WARNING: unexpected",
            "WARNING: unexpected",
            "Continuing despite error",
            "INSTALLED WITH WARNINGS     [Component]",
        ] {
            capture_diagnostic(&mut lines, line);
        }
        assert_eq!(
            lines.unwrap(),
            [
                "WARNING EET_NPC_TRANSITION: missing file",
                "WARNING: unexpected",
                "Continuing despite error",
            ]
        );
    }

    #[test]
    fn recognizes_component_choices_without_flagging_install_status() {
        for prompt in [
            "Choose an option:",
            "Your choice: ",
            "Enter a number:",
            "Select a portrait?",
            "Do you wish to leave these items where they are? Please answer [y]es or [n]o.",
        ] {
            assert_eq!(classify_line(prompt), Some("inputRequired"));
        }
        assert_ne!(
            classify_line("Installing [Choice: Alternative]"),
            Some("inputRequired")
        );
    }

    #[test]
    fn output_bursts_are_batched_without_losing_or_reordering_lines() {
        let (sender, receiver) = mpsc::channel();
        for i in 0..10_000 {
            sender.send(format!("line {i}")).unwrap();
        }
        drop(sender);
        let mut batches = Vec::new();
        dispatch_output(receiver, |lines| batches.push(lines));
        assert!(batches.len() < 100);
        assert!(batches.iter().all(|batch| batch.len() <= 128));
        let lines: Vec<_> = batches.into_iter().flatten().collect();
        assert_eq!(
            lines,
            (0..10_000).map(|i| format!("line {i}")).collect::<Vec<_>>()
        );
    }

    #[test]
    fn output_and_prompts_flush_while_the_process_keeps_its_pipe_open() {
        for line in ["one line then silence", "Please enter your choice"] {
            let (sender, receiver) = mpsc::channel();
            let (batches, flushed) = mpsc::channel();
            let worker = thread::spawn(move || {
                dispatch_output(receiver, |lines| {
                    batches.send(lines).unwrap();
                })
            });
            sender.send(line.to_string()).unwrap();
            assert_eq!(
                flushed.recv_timeout(Duration::from_secs(1)).unwrap(),
                vec![line.to_string()]
            );
            drop(sender);
            worker.join().unwrap();
        }
    }
    use serde_json::json;

    #[test]
    fn imports_and_verifies_mixed_case_weidu_log() {
        let game = tempfile::tempdir().unwrap();
        fs::write(
            game.path().join("WeiDU.LOG"),
            b"~CDTWEAKS/SETUP-CDTWEAKS.TP2~ #0 #4000 // Caf\xe9\n",
        )
        .unwrap();
        assert!(
            read_game_weidu_log_blocking(game.path().display().to_string())
                .unwrap()
                .contains("#4000")
        );
        assert!(verify_weidu_log(
            game.path(),
            &game.path().join("cdtweaks/setup-cdtweaks.tp2"),
            0,
            4000
        ));
    }

    #[test]
    fn finds_bg2_alternate_exe_case_insensitively_and_prefers_original() {
        let game = tempfile::tempdir().unwrap();
        assert!(find_named_game_exe(game.path(), "Baldur.exe").is_none());
        let alternate = game.path().join("BALDURII.EXE");
        fs::write(&alternate, b"MZtest").unwrap();
        assert_eq!(
            find_named_game_exe(game.path(), "Baldur.exe")
                .unwrap()
                .canonicalize()
                .unwrap(),
            alternate.canonicalize().unwrap()
        );
        assert!(find_named_game_exe(game.path(), "Icewind.exe").is_none());
        let original = game.path().join("Baldur.exe");
        fs::write(&original, b"MZtest").unwrap();
        assert_eq!(
            find_named_game_exe(game.path(), "Baldur.exe"),
            Some(original)
        );
    }

    #[test]
    fn game_version_command_reports_missing_directory() {
        let root = tempfile::tempdir().unwrap();
        let result = tauri::async_runtime::block_on(read_game_exe_version(
            root.path().join("missing").display().to_string(),
            "Baldur.exe".into(),
        ));
        assert_eq!(result.unwrap_err(), "Game directory does not exist");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn accepts_native_and_windows_game_folders_without_pe_versions() {
        for (expected, actual) in [
            ("Baldur.exe", "BaldursGate"),
            ("Baldur.exe", "BaldursGateII"),
            ("Icewind.exe", "IcewindDale"),
            ("Torment.exe", "Torment"),
            ("Baldur.exe", "Baldur.exe"),
        ] {
            let game = tempfile::tempdir().unwrap();
            fs::write(game.path().join(actual), b"game").unwrap();
            assert_eq!(
                tauri::async_runtime::block_on(read_game_exe_version(
                    game.path().display().to_string(), expected.into(),
                )).unwrap(),
                ""
            );
            fs::remove_file(game.path().join(actual)).unwrap();
            assert!(
                tauri::async_runtime::block_on(read_game_exe_version(
                    game.path().display().to_string(), expected.into(),
                )).is_err()
            );
        }
    }

    #[test]
    fn cleanup_recognizes_native_launchers_without_removing_tp2() {
        assert_eq!(is_setup_exe_name("setup-cdtweaks"), !cfg!(windows));
        assert!(!is_setup_exe_name("setup-cdtweaks.tp2"));
        assert!(!is_setup_exe_name("setup-cdtweaks.sh"));
    }

    #[test]
    fn setup_copy_recognizes_windows_sharing_and_mapping_errors() {
        for code in [32, 1224] {
            let error = std::io::Error::from_raw_os_error(code);
            assert_eq!(is_setup_copy_lock(&error), cfg!(windows));
        }
        assert!(!is_setup_copy_lock(&std::io::Error::from_raw_os_error(5)));
    }

    #[cfg(windows)]
    #[test]
    fn setup_copy_retries_only_while_locked_and_limits_wait() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("weidu.exe");
        let setup = dir.path().join("setup-CotSC.exe");
        fs::write(&source, b"new").unwrap();
        fs::write(&setup, b"old").unwrap();
        let mut lock = Some(
            OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&setup)
                .unwrap(),
        );
        let mut waited = Duration::ZERO;
        let error = copy_weidu_setup(&source, &setup, |delay| waited += delay).unwrap_err();
        assert!(error.contains("os error 32"));
        assert_eq!(waited, Duration::from_millis(2550));

        copy_weidu_setup(&source, &setup, |_| drop(lock.take().unwrap())).unwrap();
        assert!(lock.is_none());
        assert_eq!(fs::read(setup).unwrap(), b"new");
    }

    #[test]
    fn setup_copy_fails_immediately_for_missing_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("missing");
        let setup = dir.path().join("setup-test.exe");
        assert!(copy_weidu_setup(&source, &setup, |_| panic!("unexpected retry")).is_err());
    }

    #[test]
    fn setup_exe_name_from_tp2_parent() {
        let game = PathBuf::from(r"D:\games\bg\eet");
        let tp2 = game.join("cdtweaks").join("setup-cdtweaks.tp2");
        let (weidu_id, setup) = setup_exe_for_tp2(&game, &tp2).expect("setup path");
        assert_eq!(weidu_id, "cdtweaks");
        assert_eq!(
            setup,
            game.join(if cfg!(windows) {
                "setup-cdtweaks.exe"
            } else {
                "setup-cdtweaks"
            })
        );
    }

    #[test]
    fn weidu_component_label_null_deserializes() {
        let v = json!({
          "index": 0,
          "number": 4000,
          "name": "Adjust Evil Joinable NPC Reaction Rolls",
          "label": null
        });
        let info: WeiduComponentInfo = serde_json::from_value(v).expect("parse");
        assert_eq!(info.number, 4000);
        assert!(info.label.is_empty());
    }

    #[test]
    fn weidu_component_label_array_deserializes() {
        let v = json!({
          "index": 0,
          "number": 4000,
          "name": "Adjust Evil Joinable NPC Reaction Rolls",
          "label": ["cd_tweaks_adjust_evil_npc_reactions"],
          "group": ["NPC Tweaks"],
          "subgroup": "Reaction rolls",
          "forced": true
        });
        let info: WeiduComponentInfo = serde_json::from_value(v).expect("parse");
        assert_eq!(info.label, vec!["cd_tweaks_adjust_evil_npc_reactions"]);
        assert_eq!(info.group, vec!["NPC Tweaks"]);
        assert_eq!(info.subgroup.as_deref(), Some("Reaction rolls"));
        assert!(info.forced);
    }

    #[test]
    fn language_parser_ignores_weidu_banner() {
        let output = "[C:\\tools\\weidu.exe] WeiDU version 24900\n0:English\n1:Polski\n";
        let languages = parse_languages_output(output);
        assert_eq!(languages.len(), 2);
        assert_eq!(languages[0].name, "English");
        assert_eq!(languages[1].index, 1);
    }

    #[test]
    fn language_parser_accepts_a_literal_only_tp2() {
        let output = "[C:\\tools\\weidu.exe] WeiDU version 24900\n";
        assert!(parse_languages_output(output).is_empty());
        assert!(parse_languages_output(&format!("{output}[]\n")).is_empty());
    }

    #[test]
    fn iwd1_eet_prefers_main_tp2_over_nested_setup_helpers() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("IWD1_EET");
        let folder = source.join("iwd1_eet");
        for file in [
            "iwd1_eet.tp2",
            "iwdee_data/Setup-source_resource.tp2",
            "ub_iwd/setup-ub_iwd.tp2",
            "iwd_ee_res/raznitsa_EE.tp2",
        ] {
            let path = folder.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"").unwrap();
        }

        let main = folder.join("iwd1_eet.tp2");
        assert_eq!(find_tp2_in_dir(&source).unwrap(), main);
        assert_eq!(find_tp2_in_dir(&folder).unwrap(), main);
        let browser = discover_mod_tp2_candidates_blocking(
            root.path().to_string_lossy().into_owned(),
            "IWD1_EET".into(),
        )
        .unwrap();
        assert_eq!(browser.len(), 4);
        assert_eq!(browser[0].relative_path, "iwd1_eet/iwd1_eet.tp2");

        let candidates = collect_tp2_candidates(&source).unwrap();
        assert_eq!(
            pick_tp2_candidate(candidates, Some("ub_iwd"), None).unwrap(),
            folder.join("ub_iwd/setup-ub_iwd.tp2")
        );
    }

    #[test]
    fn prefers_setup_tp2_at_equal_depth() {
        let paths = vec![PathBuf::from("a.tp2"), PathBuf::from("Setup-z.tp2")];
        assert_eq!(
            pick_tp2_candidate(paths, None, None).unwrap(),
            PathBuf::from("Setup-z.tp2")
        );
    }

    #[test]
    fn discovers_tp2_candidates_with_primary_first() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("Example-Download");
        fs::create_dir_all(source.join("example")).unwrap();
        fs::create_dir_all(source.join("tests").join("fixtures")).unwrap();
        fs::write(source.join("example").join("setup-example.tp2"), b"").unwrap();
        fs::write(
            source.join("tests").join("fixtures").join("fixture.tp2"),
            b"",
        )
        .unwrap();

        let result = discover_mod_tp2_candidates_blocking(
            root.path().to_string_lossy().into_owned(),
            "example-download".into(),
        )
        .expect("candidates");
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].relative_path, "example/setup-example.tp2");
        assert_eq!(result[0].weidu_id, "example");
        assert!(result[1].relative_path.contains("fixtures"));
    }

    #[test]
    fn source_tp2_context_rejects_parent_traversal() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("Example");
        fs::create_dir_all(&source).unwrap();
        fs::write(root.path().join("outside.tp2"), b"").unwrap();

        let error = source_tp2_context(&root.path().to_string_lossy(), "Example", "../outside.tp2")
            .expect_err("traversal must fail");
        assert!(error.contains("relative path"));
    }

    #[test]
    fn format_weidu_command_includes_cwd_and_args() {
        let exe = PathBuf::from(r"D:\dev\weidu.exe");
        let cwd = PathBuf::from(r"D:\games\bg\eet");
        let args = vec![
            "--nogame".into(),
            "--list-components-json".into(),
            r"cdtweaks\setup-cdtweaks.tp2".into(),
            "0".into(),
        ];
        let line = format_weidu_command(&exe, &cwd, &args);
        assert!(line.starts_with(r"[D:\games\bg\eet]"));
        assert!(line.contains(r"D:\dev\weidu.exe"));
        assert!(line.contains("--list-components-json"));
        assert!(line.contains("0"));
    }

    #[test]
    fn setup_exe_and_debug_name_matchers() {
        assert!(is_setup_exe_name("setup-cdtweaks.exe"));
        assert!(is_setup_exe_name("SETUP-FOO.EXE"));
        assert!(!is_setup_exe_name("weidu.exe"));
        assert!(!is_setup_exe_name("setup-cdtweaks.debug"));
        assert!(is_debug_file_name("setup-cdtweaks.debug"));
        assert!(is_debug_file_name("SETUP-FOO.DEBUG"));
        assert!(is_debug_file_name("other.debug"));
        assert!(!is_debug_file_name("weidu.log"));
    }

    #[test]
    fn cleanup_deletes_mod_folder_setup_exe_and_debug() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path();
        fs::create_dir_all(game.join("cdtweaks")).unwrap();
        fs::write(game.join("cdtweaks").join("readme.txt"), b"x").unwrap();
        fs::write(game.join("setup-cdtweaks.exe"), b"x").unwrap();
        fs::write(game.join("SETUP-FOO.DEBUG"), b"x").unwrap();
        fs::write(game.join("weidu.log"), b"keep").unwrap();
        fs::write(game.join("other.txt"), b"keep").unwrap();

        cleanup_install_artifacts_blocking(CleanupInput {
            game_dir: game.to_string_lossy().into_owned(),
            staged_folders: vec!["cdtweaks".into()],
            remove_mod_folders: true,
            remove_setup_exes: true,
            remove_debug_files: true,
            remove_weidu_external: false,
            remove_zstweaks_logs: false,
            remove_weidu_conf: false,
            remove_entire_game_dir: false,
        })
        .expect("cleanup");

        assert!(!game.join("cdtweaks").exists());
        assert!(!game.join("setup-cdtweaks.exe").exists());
        assert!(!game.join("SETUP-FOO.DEBUG").exists());
        assert!(game.join("weidu.log").is_file());
        assert!(game.join("other.txt").is_file());
    }

    #[test]
    fn cleanup_respects_flags_and_extra_artifacts() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path();
        fs::create_dir_all(game.join("cdtweaks")).unwrap();
        fs::create_dir_all(game.join("weidu_external")).unwrap();
        fs::create_dir_all(game.join("zstweaks_logs")).unwrap();
        fs::write(game.join("setup-cdtweaks.exe"), b"x").unwrap();
        fs::write(game.join("setup-foo.debug"), b"x").unwrap();
        fs::write(game.join("weidu.conf"), b"lang").unwrap();
        fs::write(game.join("weidu.log"), b"keep").unwrap();

        cleanup_install_artifacts_blocking(CleanupInput {
            game_dir: game.to_string_lossy().into_owned(),
            staged_folders: vec!["cdtweaks".into()],
            remove_mod_folders: false,
            remove_setup_exes: false,
            remove_debug_files: true,
            remove_weidu_external: true,
            remove_zstweaks_logs: true,
            remove_weidu_conf: true,
            remove_entire_game_dir: false,
        })
        .expect("cleanup");

        assert!(game.join("cdtweaks").is_dir());
        assert!(game.join("setup-cdtweaks.exe").is_file());
        assert!(!game.join("setup-foo.debug").exists());
        assert!(!game.join("weidu_external").exists());
        assert!(!game.join("zstweaks_logs").exists());
        assert!(!game.join("weidu.conf").exists());
        assert!(game.join("weidu.log").is_file());
    }

    #[test]
    fn cleanup_can_remove_entire_game_dir() {
        let parent = tempfile::tempdir().unwrap();
        let game = parent.path().join("bg1-install");
        fs::create_dir_all(game.join("data")).unwrap();
        fs::write(game.join("chitin.key"), b"x").unwrap();

        cleanup_install_artifacts_blocking(CleanupInput {
            game_dir: game.to_string_lossy().into_owned(),
            staged_folders: vec![],
            remove_mod_folders: false,
            remove_setup_exes: false,
            remove_debug_files: false,
            remove_weidu_external: false,
            remove_zstweaks_logs: false,
            remove_weidu_conf: false,
            remove_entire_game_dir: true,
        })
        .expect("cleanup");

        assert!(!game.exists());
        assert!(parent.path().is_dir());
    }

    #[test]
    fn cleanup_refuses_drive_root_wipe() {
        let err = cleanup_install_artifacts_blocking(CleanupInput {
            game_dir: if cfg!(windows) {
                "C:\\".into()
            } else {
                "/".into()
            },
            staged_folders: vec![],
            remove_mod_folders: false,
            remove_setup_exes: false,
            remove_debug_files: false,
            remove_weidu_external: false,
            remove_zstweaks_logs: false,
            remove_weidu_conf: false,
            remove_entire_game_dir: true,
        })
        .expect_err("must refuse");
        assert!(err.contains("Refusing") || err.contains("not found"));
    }
}
