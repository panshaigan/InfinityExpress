# WeiDU install

Identity rule also auto-attaches via `.cursor/rules/weidu-mod-ids.mdc`. Architecture: [architecture.md](architecture.md).

## Never confuse these IDs

| Concept | Meaning | Example |
| --- | --- | --- |
| XML `<mod id>` / `<component modId>` | **Download folder** under `{backupDir}/mods` | `Tweaks-Anthology` |
| WeiDU mod id | Folder with `.tp2` after staging (`stagedFolderName`) | `cdtweaks` |
| Component id `folder:N` | Designated WeiDU **number** `N` | `stratagems:6020` |
| Component id without `:N` | WeiDU **LABEL** → resolve via `--list-components-json` | `cd_tweaks_…` → `4000` |

Never treat XML `modId` as WeiDU id, `setup-*.exe` stem, or tp2 path segment.

## Component browser

The browser and install staging prefer the shallowest eligible TP2. At equal depth, `setup-*.tp2` takes precedence. This keeps bundled helpers such as `iwd1_eet/iwdee_data/Setup-source_resource.tp2` behind the main `iwd1_eet/iwd1_eet.tp2`. Explicit install hints and engine filters apply before ranking.

The top-bar component browser inspects already-downloaded sources in `{mainData}/mods` without staging them into a game folder. It recursively discovers TP2 candidates under the selected download ID, then runs WeiDU with `--nogame --noautoupdate --list-languages` and `--list-components-json` from a bounded source working directory. Canonical path checks require the TP2 to remain inside the selected download folder. If the TP2 declares no `LANGUAGE` entries, the browser lists it with synthetic language index `0`; WeiDU then returns literal `BEGIN`, `GROUP`, and `SUBCOMPONENT` strings while retaining its authoritative numbering and metadata.

WeiDU output is authoritative for designated numbers, translated names, LABEL arrays, groups, subgroups, and forced status. The generated XML id uses the first non-empty WeiDU LABEL, falling back to `tp2-parent-folder:designated-number`; XML `modId` remains the download folder ID. The sortable, searchable **TP2 conditions** column supplements this listing with hints from the selected source file. It shows direct component requirements and conflicts, simple game and engine lists, and predicate expressions. The browser matches source blocks by WeiDU index and checks explicit DESIGNATED numbers. Unreadable or mismatched sources show “Unavailable”. “None detected” means the scanner found no supported condition for that row. Includes, macros, and unusual expression layouts can leave hints incomplete. The browser does not evaluate these hints or use them to change generated XML or installation decisions.

Components already present in `InstallSequence.xml` are marked by matching every WeiDU LABEL and the numbered fallback case-insensitively. Ordinary rows can be selected with checkboxes; components sharing a non-empty WeiDU subgroup are mutually exclusive and use radio buttons. The table-header checkbox selects all currently visible ordinary rows plus one component per visible alternatives subgroup; clearing it affects only visible rows. **Copy grouped** emits one `<mod id="download-id">` wrapper containing the selected `<component />` tags in WeiDU order, while **Copy separate** emits unwrapped components with `modId` on each tag. Values edited in the single-component copy form are cached by download, TP2, and component number for the lifetime of the running app and are reused by both single and batch copy. Condition-field suggestions combine XML components with the currently browsed WeiDU listing, so not-yet-added components can be referenced before their tags are pasted into the sequence.

The subgroup label shown below an alternative component name is clickable. Clicking it copies every component in that WeiDU subgroup, in source order, inside an `<alternatives label="subgroup">` wrapper. Cached component-form edits are applied to this output as well. If one of the subgroup's radio buttons is selected, that component is emitted as the sole `default="1"` alternative.

The browser can be targeted from the Mods table, Components tree, or Install steps. Right-click an Install step and choose **Browse components** to target that component. A mod target immediately selects the matching downloaded folder. A component target additionally matches the XML component id against every WeiDU LABEL plus `weidu-id:designated-number`, scrolls the match into view, and marks it as **Opened here**.

When a downloaded mod is selected, its catalog mod-page and readme links are shown when available. The mod search suggestions support Up/Down cursor navigation and Enter selection. In the component copy form, WeiDU-derived identity fields (`id`, download id, and WeiDU name) are read-only; display label, engine, recommended category, package, complexity, `core`, `required`, and `default` remain editable for the session. Package options are collected from the live `InstallSequence.xml` model.

The copy form also edits `alwaysIf`, `displayIf`, and `displayIfNot` with component suggestions from the live XML catalog. Suggestions search IDs, labels, WeiDU names, and mod IDs; Up/Down and Enter insert the exact component ID at the caret. AND (`,`), OR (`|`), and parenthesis buttons supplement direct typing. Syntax errors block copying, while unknown IDs and self-references are warnings because a snippet may intentionally reference a component not pasted yet. Entering a non-empty `alwaysIf` automatically checks `noDisplay`; the checkbox remains manually editable afterward.

For checked rows, **Copy grouped** emits one `<mod id="download-id">` wrapper whose child components omit `modId` and inherit it structurally. **Copy separate** emits unwrapped `<component />` lines and includes `modId="download-id"` on every component.

## Plan

`buildInstallPlan(model, selectedIds, game)` in `install/planBuilder.ts`:

- Same ordering as export: document `orderIndex`, skip `noExport`, first id wins.
- One install step per selected component (no batching by mod).
- **EET:** phases `eet1` then `eet` (same token rules as export). Other games: `single`.
- `tp2Path` / `stagedFolderName` / `weiduNumber` filled later by resolution.

## Cursor

**Follow install cursor** centers the current row below the sticky header where scroll limits allow. Manual Skip leaves installation halted and sends one reminder after 60 seconds if the cursor and run state are unchanged. During a live input prompt, Skip waits for Stop and rollback before advancing.

The install clocks count active work, including failed attempts until retried. Waiting for console input freezes the clocks and triggers a notification. Answering resumes timing without counting the wait. Prompts and reminders use the standard toast, sound preference, and Windows taskbar badge when unfocused.

The console shows the completed step count alongside the percentage of total effective cost installed. The count includes completed skips. The percentage excludes both planned and completed skips and includes already installed components and successes with warnings. Missing costs use the median effective cost of the non-skipped plan, or equal weights if no costs are available.

The toolbar estimates remaining active work after **5 successful steps with costs and 30 seconds of measured work**. Hover or focus the estimate for total time, projected finish while running, sample count, remaining cost coverage and speed. Estimates are preliminary until 20 priced successes and 3 minutes of measured work. Pauses, input waits and snapshots are excluded.

Once the overall estimate is available, the active row shows the time left beneath its **Duration** clock. The countdown freezes during input prompts and shows **Over est.** if the step takes longer than expected.

Speed combines 70% of the full run's active time per effective cost point with 30% of the last 20 priced successes' rate. Warnings count as successes. The estimate uses the same plan-order costs as the table, regardless of sorting or filters. For missing costs it uses the median successful duration for the same mod (at least three samples), then the median for unpriced steps, then all successful steps. Remaining work starts at the cursor and excludes planned skips and finished steps. Retries count as pending work. A slow step never reduces the estimate for later steps.

To replay the repository's recorded successes, run `npm test -- scripts/installEstimate.test.ts --reporter=verbose --silent=false` with `SHOW_INSTALL_ESTIMATES=1`. The table shows signed percentage errors in remaining time at each checkpoint. The same records informed catalog costs, so this comparison cannot establish accuracy on new installations.

`InstallRun.cursor` is the **install cursor**: index of the current package in `steps`.

- Table rows for that step use class `install-cursor` (CSS `--install-cursor`), distinct from selection / keyboard `focused` / row hover.
- Soft pulse (`install-cursor-live`) while `runState === 'running'`.
- **Play (fresh start)** places the cursor on the first unfinished step (`alreadyInstalled` / succeeded / skipped are skipped).
- Before the first **Play**, the table uses the same rule on the live plan (`planSteps`) so the cursor highlight skips packages already identified from `WeiDU.log`.
- Pause / Stop keep the cursor on the interrupted package. Skip advances it. Success advances it.
- Play resume / Skip / Stop all act relative to this index.

Hook: `useInstallRun` exposes `cursorStepId` (`steps[cursor]?.stepId`, or the first unfinished plan step when no run exists yet) for the table.

## Controls

Right-click an Install row to **Skip component** or **Skip all components from this mod**. The latter covers all remaining matching mod IDs across filters and phases. **Will skip** rows appear under the Skipped filter and stay selected in Components. Play omits them from compatibility checks and skips them before snapshots, breakpoints, or staging. During installation only future rows can be marked. Pause before undoing a mark so resume can check compatibility again.

Toolbar in `InstallStation.tsx`; state machine in `useInstallRun.ts`.

| Control | Enabled | Behavior |
| --- | --- | --- |
| **Play** | Not `running` (and paths/mods ready) | Fresh start when no run / `idle` / `completed`: `initRun` + vanillas + `executeFromCursor` from the first unfinished step (`alreadyInstalled` skipped). Resume when `paused` / `stopped` / `failed` / `waitingForInput`: continue from current cursor (no re-init). |
| **Pause** | `running` or `paused` (toggle) | **Pending pause** while `running`: finishes the current step, then halts before the next. Click again while pending to cancel. **Effective pause** sets `runState: 'paused'`. Click again (or Play) to resume. |
| **Stop** | `running` or `waitingForInput` | Kills the WeiDU child, then runs `--force-uninstall` via the same `setup-{weiduId}.exe` as install; resets the interrupted step to `queued`; **keeps cursor**; `runState: 'stopped'`. Less safe than Pause (tooltip says so). |
| **Skip** | `idle` / `paused` / `stopped` / `waitingForInput` / `failed` (or before first Play); at least one step after the cursor; cursor step not already finished | Marks the package at the cursor as `skipped`, advances cursor, stays halted — does **not** auto-continue. Creates an idle run via `ensureIdleRun()` when used before Play. |
| **Previous** | `idle` / `paused` / `stopped` / `failed` (or before first Play); `cursor > 0` | Confirms, then moves cursor back one install step. Force-uninstalls that package via `setup-{weiduId}.exe` when it may be on disk; `queued` / `skipped` are status-reset only (no WeiDU uninstall). Creates an idle run via `ensureIdleRun()` when used before Play. |
| **Restart** | Vanilla exists; install has started; not mid-copy / WeiDU live (`running` / `waitingForInput`) | Restores the vanilla backup (EET: stage-only BG2 or full BG1+BG2) and resets the plan. Enabled at **paused** / **stopped** / **failed** / **completed**. |
| **Hide installed** | Always | Toolbar icon: hides rows with status `succeeded` / `alreadyInstalled` from the plan table. Persisted in the install session. Combined with the facet filters below (AND). |
| **Filters** | Always | Display-only. Search (component XML `label`, WeiDU `name`, component id) plus a Status select, styled like the Mods facets. Column headers sort **visible rows only** (`#` default). Play / Skip / Previous / cursor still walk the plan in install order. Not persisted. `F3` / `Ctrl+F` / `/` focus the search field. |
| **Follow install cursor** | Cursor step exists | Toolbar toggle (next to Hide installed). When **on**, selection and table scroll track the install cursor as it advances. When **off**, selection stays put (row click also turns follow off). Turning **on** jumps to the cursor once. Persisted in the install session. |
| **Pause on warnings** | Always | When enabled, pauses after an exit 3 step classified as `succeededWithWarnings`. Verified installs with only expected warnings continue, as do exit 0 steps with incomplete WeiDU.log verification. Persisted in the install session. |
| **Auto skip on errors** | Always | Toolbar icon (next to Pause on warnings). When **on**, a WeiDU **failed** step stays `failed` in the table and the run continues to the next package. When **off**, failure halts (`runState: failed`). Persisted in the install session. |
| **Take snapshot** | Vanilla exists for the snapshot target folder; not mid-copy / WeiDU live | Name popup (`OutlinedTextField`, default `snapshot-{Ymd-His}`), then immediately copies that game folder (`createNamedBackup`, full copy). Target is the **previous** plan step’s folder (cursor on the first EET-phase package → last Pre-EET / BG1). First plan step (no previous) uses the current step’s folder. |
| **Restore snapshot** | At least one named snapshot exists; not mid-copy / WeiDU live | Opens the snapshot table ([`RestoreSnapshotDialog.tsx`](../src/ui/install/RestoreSnapshotDialog.tsx)). Disabled with “No snapshots yet” when the list is empty. |
| **Clean game folder** | `runState === 'completed'` and leftovers not yet cleaned | Reopens the **Installation finished** dialog with checkboxes for what to remove. Enabled after the last plan step is processed, including when you reopen the project. Disabled after a successful cleanup (`artifactsCleaned`). |

When the last install-order component is processed, `runState` becomes `completed`. Phase nav shows a checkmark on **Install**. The console status reads **Installation finished**. An **Installation finished** dialog opens with duration, outcome counts, and game folder path(s). **Close** dismisses it for this session; the toolbar control stays available until cleanup succeeds.

## Cleanup

The last icon in the Install toolbar opens **Game shortcuts**. It opens each project's modified game folder (both BG1 and BG2 for EET), the app's main data folder, or the game's Documents/savegame folder. The savegame directory name comes from that game's `engine.lua` `engine_name`, including custom EET names; a missing directory is reported without creating it. **Run game** starts `InfinityLoader.exe` when present, otherwise the game's normal executable, with the game folder as its working directory. Launch is disabled during active installation and file operations. These actions require the desktop app.

BG2 executable discovery accepts `Baldur.exe` first, then `BaldurII.exe` (case-insensitive). This covers folder validation, executable-version reads, accepting existing project destinations, and game launch (including EET's BG2 folder). Executable-platform compatibility checks also recognize `BaldurII.exe`. `InfinityLoader.exe` keeps priority when launching.

The **Installation finished** dialog lets you choose what to remove (checkboxes). Defaults check leftover artifacts; whole BG1 is opt-in (EET only).

`cleanup_install_artifacts` (Rust) runs per unique game folder used by the plan (EET: BG1 and BG2), for the selected items:

- Copied mod folders (`stagedFolderName` directories)
- All `setup-*.exe` (case-insensitive)
- All `*.DEBUG` / `*.debug` (case-insensitive)
- `weidu_external` folder
- `zstweaks_logs` folder
- `weidu.conf`

For EET, an optional **Whole BG1 game folder** deletes the configured BG1 path entirely (`removeEntireGameDir`; refuses drive roots). That call skips per-artifact cleanup for BG1.

It does **not** recopy `weidu.exe`, and it leaves `weidu.log` / override content intact (unless the whole BG1 folder is deleted). After success, `InstallRun.artifactsCleaned` is persisted in `run-state.json` so the dialog does not auto-open again.

`InstallRunState` includes `stopped` (hard stop after kill/cleanup), separate from soft `paused`.

When halted (`paused` / `stopped` / `waitingForInput`), cursor normalization skips `succeeded` / `alreadyInstalled` / `skipped` so the highlight stays on the next actionable package.

## Table actions

Install table rows (one per component / install step) expose row actions via a right-click menu and an **Actions** column — visible before the first **Play** as well (disabled/enabled per rules below). Breakpoints can be set on an idle plan via `ensureIdleRun()`. Toolbar **Previous** / **Skip** are not duplicated in the menu.

| Action | When | Behavior |
| --- | --- | --- |
| **Move cursor here** | `idle` / `paused` / `stopped` / `failed`; not on finished steps | Sets `cursor` to the selected install step. First use before **Play** creates an idle run via `ensureIdleRun()`. Disabled when target is `succeeded` / `alreadyInstalled` / `skipped`, and while `running` / `waitingForInput`. Confirms when moving backward across installed packages. |
| **Uninstall back to here** | `idle` / `paused` / `stopped` / `failed`; target step before cursor | Force-uninstall each package from cursor−1 down to the target step (Done / Installed / failed, etc.); `queued` / `skipped` are status-reset only (no WeiDU uninstall). Move cursor to target. Confirms first. Blocked while `running` / `waitingForInput`. |
| **Add / remove breakpoint** | Future, not-yet-installed steps (including before first Play) | Toggle `InstallRun.breakpointStepIds`. Row class `install-breakpoint` (top-edge marker line). |
| **Plan / remove snapshot** | Same eligibility as breakpoints | Adding opens a name popup (`OutlinedTextField`, default `snapshot-{Ymd-His}`). Label uses the **previous** step’s game (first EET-phase row → BG1). Stores `{ stepId, name }` on `InstallRun.plannedSnapshots`. Row class `install-snapshot` (top-edge marker line). Removing does not prompt. |
| **Remove from plan** | `paused` / `stopped` / `failed`; step at or after cursor, not yet finished | Unchecks the component in Components (updates selection + syncs the run plan). |

**Breakpoints (mode B):** when the runner reaches a breakpoint step, it pauses **before staging/copying** that package (`runState: paused`, cursor on the breakpoint step). The hit breakpoint is removed automatically (one-shot), so resuming continues forward and later breakpoints still trigger.

**Planned snapshots:** when the runner is about to start a marked step, it temporarily shows `runState: paused`, copies the **previous** plan step’s live game folder (`createNamedBackup`, full copy), then auto-resumes and continues installing. First plan step (no previous) uses that step’s folder. EET: first `eet` package → last `eet1` / BG1. Marker is one-shot (removed after success). Snapshot failure pauses and keeps the marker so Play retries. A breakpoint on the same step still pauses after the snapshot.

## Cross-phase install lock

After the first **Play**, Components and Mods respect the active install run:

| Run state | Components | Mods | Route reopen |
| --- | --- | --- | --- |
| **Running** / **waitingForInput** | Tree readonly; no toggles | All action icons disabled | Reopen route / stop disabled |
| **Paused** / **stopped** / **failed** | Steps **before cursor** locked (badge: Installed); only at/after cursor toggles; `alwaysIf` partners of locked steps stay locked | Acquire/remove only for mods with no steps before cursor | Reopen allowed |
| **Idle** / no run | Normal | Normal | Normal |

Logic: [`installLock.ts`](../src/lib/install/installLock.ts). Session snapshot in App drives lock even before visiting Install.

Dangerous rollback actions use [`ConfirmDialog.tsx`](../src/ui/ConfirmDialog.tsx) (`confirm-dialog-backdrop` / `confirm-dialog`; `danger` for destructive confirms).

## Bundled WeiDU (desktop)

The installed app ships `weidu.exe` on Windows and native `weidu` on Linux
x86_64 under Tauri resources. Platform configs select the matching binary;
the Linux build sets its execute bit before packaging. On first launch the
desktop shell seeds Settings → App **WeiDU executable** from the bundled path.
Users can override via Browse. Install copies it to
`{gameDir}/setup-{weiduId}.exe` on Windows or `{gameDir}/setup-{weiduId}` on Linux.
On Windows, install and force-uninstall retry the copy up to six times for a sharing
violation (OS error 32) or an open file mapping (OS error 1224). The retries share
a total wait of 2.55 seconds. Other copy errors fail immediately.
See [Linux support](linux.md) for remaining native mod compatibility limitations.

## Resolve & run

Before start/resume stages any mod, target-game compatibility checks inspect the
remaining unfinished plan. Native Linux games skip Bubb's Windows-only pathfinding
revert with an explanatory warning and block EEex; Windows game folders (including
Proton/Wine installs) keep both options. Unknown/mixed executable platforms block
these patches. Auto skip on errors cannot bypass this preflight. Direct staging
and installation enforce the same boundary. See [Linux support](linux.md).

1. Stage by XML `modId` (download folder) → discover tp2 → WeiDU id = tp2 parent folder.
2. Run `--list-languages` and choose English if available. Otherwise, use the first entry. An empty list means the mod can install without a TRA selection.
3. List components with `weidu.exe --nogame --noautoupdate --list-components-json <tp2> <lang>`. This command uses index `0` for mods with no language entries. Both probes keep stdout out of the WeiDU/Results console.
4. Resolve a component by its `:N` suffix when present. For other **component ids**, match the id to WeiDU's `label[]`.
5. Copy `weidu.exe` → `{gameDir}/setup-{weiduId}.exe`; run **that** exe (no tp2 argv) with:

   - `--noautoupdate`
   - `--no-exit-pause`, `--skip-at-view` (no interactive pauses)
   - `--language` when the mod declares languages, and `--use-lang` for the EE game language
   - `--force-install` + component number

WeiDU records language index `0` in `WeiDU.log` for mods installed without a TRA selection.

On Windows, WeiDU and 7-Zip are spawned with `CREATE_NO_WINDOW` so no console window appears; stdout/stderr/stdin stay in the app console. Game exe FileVersion is read in-process via Win32 (no PowerShell).

**Exit codes** (install step status):

| Code | Meaning | Status | Continues? |
| --- | --- | --- | --- |
| `0` + WeiDU.log verified | Success | `succeeded` | yes |
| `0` + log not verified | Soft success | `succeededWithWarnings` | yes |
| `3` + verified log + only expected warnings | Installed | `succeeded` | yes |
| `3` otherwise | Installed with warnings | `succeededWithWarnings` | unless Pause on warnings is enabled |
| stdout/results contain `SKIPPING:` and no success evidence | WeiDU skipped the target component (predicate / game check); sibling SUBCOMPONENT `SKIPPING:` is ignored when `SUCCESSFULLY INSTALLED` or WeiDU.log verify | `skipped` | yes |
| `2` (and other non-0/3) | Failed | `failed` | no (yes if **Auto skip on errors**) |

**Expected warnings** are defined in `src/lib/install/stepStatus.ts` by XML mod ID and resolved WeiDU number. SkitiaNPCs uses a mod-wide rule. Each pattern matches a complete trimmed line, ignoring case. The installer checks both output streams from the current attempt and preserves the raw logs. The generic `INSTALLED WITH WARNINGS` summary alone never qualifies. Missing, incomplete, or mixed diagnostic output keeps the warning status.

**Console tabs:** WeiDU tab = raw process stdout/stderr only (`run-stdout.log` / `run-stderr.log`). Commands tab = setup command lines + app-synthesized status/info/error (`run-commands.log`). Results = keyword highlights (`run-results.log`). List probes (`--list-components-json`, `--list-languages`) stay on the Commands tab as argv only — their JSON/language dumps are not emitted to WeiDU or Results. Header **Response** icon shows the stdin field on demand (auto-opens when WeiDU waits for input). UI keeps only the last ~800 lines per tab (live append and reload); full history stays on disk. On **project open** (when not mid-WeiDU), those tails are loaded from disk into all three tabs; later phase switches do not reload. See `.cursor/rules/weidu-console-tabs.mdc`.

**Install run persistence:** Full install session (`InstallRun` statuses/cursor/durations/breakpoints/log paths + UI toggles) is stored as `{runDir}/run-state.json`. Project localStorage keeps only `installRef: { runId, logDir }`. Legacy inlined `session.install` blobs migrate to disk on project open.

Canonical XML changes refresh saved plans on project open. Previous state is
archived as `{runDir}/run-state.before-catalog-{uuid}.json` before replacement;
matching component/mod/phase history survives and changed plans remain halted
for review. See [update-safety.md](update-safety.md).

**Responsiveness:** Staging, WeiDU listing probes, install/uninstall process waits, cleanup, and text log I/O run on background blocking workers. File-copy progress is limited to ten updates per second, with start/end events always sent. Process output travels in bounded batches (up to 128 lines or roughly 64 KiB, flushed within 50 ms while idle); prompts flush immediately. Each console tab publishes its capped tail at most ten times per second. Full raw output is still written to disk, and normal step completion waits for the output readers to drain. Frontend log appends are ordered per file, and tail reads wait for queued appends.

**Stop cleanup:** same `setup-{weiduId}.exe` path with `--noautoupdate --force-uninstall` (`run_weidu_force_uninstall`). Do not invoke the configured `weidu.exe` directly for install or uninstall.

Orchestration: `hooks/useInstallRun.ts` + `lib/desktop/weiduInstall.ts` → Rust `src-tauri/src/weidu_install.rs`. Console/log helpers under `src/lib/install/`.

## Backups

Settings **main data folder directory** (`appDirs.backupDir`). App-wide **vanilla** bindings live in `infinity-express.vanilla-registry` (managed path under the data root, or an external unmodded folder). UI: Settings → Vanilla backups (cards for set bindings; ⋮ retarget / copy-elsewhere); wizard on new project; Install toolbar **Restart** (restore vanilla + reset plan), **Take snapshot** (name popup then copy now), and **Restore snapshot** ([`RestoreSnapshotDialog.tsx`](../src/ui/install/RestoreSnapshotDialog.tsx)). Rust: [`weidu_backup.rs`](../src-tauri/src/weidu_backup.rs). TS wrappers: [`weiduInstall.ts`](../src/lib/desktop/weiduInstall.ts). Types: `BackupKind` / `BackupManifest` in [`types.ts`](../src/lib/install/types.ts).

### Layout

```text
{backupDir}/
  mods/
    {DownloadId}/            # acquired / staged mod folders (XML mod id)
  backups/
    {gameKey}.json           # per-game backup manifest (sidecar)
    {gameKey}/               # bg1 | bg2 | iwd | pst
      vanilla/               # managed unmodded game copy
      {snapshotName}/        # named snapshots (siblings of vanilla)
  projects/
    {folderName}/            # sanitized project display name
      {YYYY-MM-DD_HH-mm-ss}/ # one install run until Reset all
        run-state.json       # install session (statuses, cursor, UI, transport)
        run-stdout.log       # WeiDU stdout (append)
        run-stderr.log       # WeiDU stderr (append)
        run-commands.log     # Commands tab (append)
        run-results.log      # Results tab (append)
        {NNN}-{safeModId}-{safeComponentId}/
          {safeModId}-{safeComponentId}-mod.log        # process stdout (append)
          {safeModId}-{safeComponentId}-component.log  # process stderr (append)
          {safeModId}-{safeComponentId}-results.log    # result highlights (append)
  metrics/
    component-install-times.jsonl  # append-only per-component install samples
```

**Project destinations** (live/modded folders) are per-project, not under this tree. When creating a project, empty destinations are filled from vanilla. Non-empty destinations must already contain the game executable and may include a `WeiDU.log`. **Cancel copy** stops preparation and removes the files and folders it created, including those from an earlier EET destination in the same attempt. The wizard keeps the entered paths so the copy can be retried.

Project disk folders use `meta.folderName` (from the display name); UUID `meta.id` stays in localStorage only. Renaming a project renames the on-disk folder when possible. A run folder is minted on first Play (or after **Reset all**) and reused across Play / Restart until Reset all clears the install session; prior run folders are kept as history.

### Vanilla vs snapshot

| Kind | Path | Rules |
| --- | --- | --- |
| `vanilla` | `backups/{gameKey}/vanilla/` | One per game key. Required before install Start. Recreate replaces existing. |
| `snapshot` | `backups/{gameKey}/{name}/` | Named; same name replaces. Reserved names: `vanilla`, `baseline`, `snapshots`, `manifest.json`. Only allowed after vanilla exists for that key. |

Named snapshots are created from the Install toolbar (**Take snapshot**) or as planned row snapshots. Both copy the **previous** plan step’s live game folder (full copy); the first plan step (no previous) uses that step’s own folder. Vanilla create/recreate stays in Settings (and the new-project wizard). If vanilla is missing on Play, Install opens Settings.

**EET:** Start requires **both** `bg1` and `bg2` vanillas. A vanilla created earlier under a non-EET BG1/BG2 install counts. Take / planned snapshot uses the previous step’s folder (first `eet` package → last `eet1` / BG1). Restore list merges both keys (Game column). **Restart** offers EET stage only (BG2) or full installation (BG1 + BG2); it is disabled while the install is running or waiting for input.

### Operations & progress

Event: `weidu-backup-progress` (`phase`, `message`, `filesDone`/`bytesDone`, `filesTotal`/`bytesTotal`).

| Op | Progress |
| --- | --- |
| Create | Measure → copy (per-file). Pre-delete of existing dest is async with indeterminate bar. |
| Restore | Wipe live game folder (`Cleaning game folder…`) → measure → copy. |
| Delete | Async `remove_dir_all` with indeterminate “Removing snapshot…”. |

UI shows message on the left and `copied / total` bytes on the right (no em dash). Indeterminate animated bar when totals are 0.

### Destination WeiDU.log import

Picking a project destination that already has `WeiDU.log` (new project or Settings retarget) reverse-maps installed rows onto InstallSequence component ids:

1. Parse `~tp2~ #lang #number` (`parseWeiduLog`). Language is kept on the install step but **not** used for matching.
2. Numbered XML ids (`weiduFolder:N`) match the tp2 parent folder + designated number (no WeiDU process).
3. Leftover LABEL ids: `--list-components-json` on the **game-dir** tp2 (do not stage from the download dir). Find the listing row whose `number` equals the log’s component number, then look up each `label[]` in `componentsById` (case-insensitive). Skip numbered `folder:N` ids so `EEex:1` cannot steal another mod’s `#1`. Export-phase is not used as a filter (`engineMatches` only), so an `eet1` component can still map from the BG2 log.
4. Identified ids are saved on the project session (`installedFromWeiduLog`) and restored on open. Listing failures are reported (not swallowed). If WeiDU.exe is unset, numbered ids still import; the LABEL pass re-runs when a WeiDU path appears. A background rescan **merges** with the persisted hit list while the log is still present (so LABEL hits are not dropped just because listing failed this time).
5. Components selection is **replaced** with required/`alwaysIf` plus mapped ids (Fixes seed is skipped). Unmapped log rows are skipped.
6. Install status is **identified ∩ current plan**, keyed by component id **and** phase: a dual-token EET component (EEFP Core Fixes / Game Text Update) is `alreadyInstalled` on the Pre-EET step only if it is in BG1’s `WeiDU.log`, and on the EET step only if it is in BG2’s log. Checking a previously identified component later still marks the matching-phase step. An in-flight rescan (`weiduLogImport == null`) does not unmark.

Vanilla folders still reject `WeiDU.log`. Mapping lives in [`weiduLogMap.ts`](../src/lib/install/weiduLogMap.ts).

### Restore → install plan

1. Wipe target game dir, then copy snapshot or vanilla tree.
2. `restartFromBackup` re-reads each phase game dir `weidu.log` and its mod component listings, replacing the project's cached identified installs. This also refreshes the live plan before the first Play. For a named snapshot, completed outcomes dated at or before its creation are preserved with diagnostics, timings, and log paths. Successful outcomes must still match the restored log's TP2, component number, and language. Earlier failed/skipped outcomes are preserved when the component is absent from the log. Later or undated outcomes are cleared; matching log rows become `alreadyInstalled`, and absent rows become `queued`. Historical log files remain on disk. EET outcomes in a game folder that was not restored are preserved.
3. Leaves `runState: 'idle'` — **does not** start or resume WeiDU. User presses Play.
4. Vanilla restore clears all outcomes in the restored game folder(s); no log → none marked installed there. Does **not** change Components-phase selection checkboxes.

The snapshot dialog stays busy until the installation state refresh completes. Named snapshot restores retain the console history and append a restore marker. The refreshed identified installs and idle install run are persisted with the project so later plan edits and reopening the project preserve the reconciled history. Snapshots store game files and a creation time; they cannot recover an earlier attempt's details if those have already been overwritten by a later retry.

Install toolbar **Restart** restores the vanilla backup (with EET scope choice) then runs the same plan reset. **Restore snapshot** restores a named snapshot only (vanilla is not listed there).

### Commands

`backup_game_dir`, `create_named_backup`, `list_backups`, `restore_game_dir`, `delete_backup`.

## Key paths

| Area | Path |
| --- | --- |
| Types / plan | `src/lib/install/types.ts`, `planBuilder.ts` |
| WeiDU.log parse | `src/lib/install/weiduLog.ts` |
| WeiDU.log → XML ids | `src/lib/install/weiduLogMap.ts` |
| Label → number | `src/lib/install/weiduResolution.ts` |
| Install timings | `src/lib/install/installTiming.ts` — JSONL under `{backupDir}/metrics/` |
| Run hook | `src/hooks/useInstallRun.ts` |
| Run state on disk | `src/lib/install/runStateStore.ts`, `runStatePersistence.ts` |
| UI | `src/ui/install/InstallStation.tsx`, `InstallTable.tsx`, `InstallFinishedDialog.tsx`, `RestoreSnapshotDialog.tsx`, `PlanSnapshotDialog.tsx`, `RestartConfirmDialog.tsx`, console dock |
| Rust install / backup | `src-tauri/src/weidu_install.rs`, `weidu_backup.rs` |

Tauri FS boundary (dialogs vs persisted paths): `.cursor/rules/tauri-desktop.mdc`.
