mod bundled_tools;
mod dev_reset;
mod file_version;
mod game_shortcuts;
mod install_compatibility;
mod mod_acquire;
mod mod_fs;
mod process_util;
mod profile_safety;
mod weidu_backup;
mod weidu_install;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    // Elevated WebView2 hosts ignore WEBVIEW2_* environment overrides. Pass
    // fixture-only settings through the API; normal release builds omit this.
    #[cfg(all(windows, feature = "desktop-smoke"))]
    let context = {
        let mut context = context;
        if let Ok(port) = std::env::var("IE_SMOKE_DEBUG_PORT") {
            let port: std::num::NonZeroU16 = port.parse().expect("invalid smoke debug port");
            let profile = std::path::PathBuf::from(
                std::env::var_os("IE_SMOKE_PROFILE").expect("missing smoke profile"),
            );
            assert!(profile.is_absolute(), "smoke profile must be absolute");
            for window in &mut context.config_mut().app.windows {
                window.additional_browser_args = Some(format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port} --remote-debugging-address=127.0.0.1"
                ));
                window.data_directory = Some(profile.clone());
            }
        }
        context
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(mod_acquire::AcquireCancelFlag::new())
        .manage(weidu_install::RunningWeidu::new())
        .manage(weidu_backup::ProjectCopyState::default())
        .invoke_handler(tauri::generate_handler![
            profile_safety::save_catalog_snapshot,
            profile_safety::read_catalog_snapshot,
            profile_safety::restore_catalog_snapshot,
            profile_safety::create_profile_checkpoint,
            install_compatibility::check_install_compatibility,
            dev_reset::take_fresh_install_env_flag,
            bundled_tools::bundled_weidu_path,
            game_shortcuts::game_documents_path,
            game_shortcuts::launch_project_game,
            mod_fs::list_subdir_names,
            mod_fs::read_text_file,
            mod_fs::read_optional_text_file,
            mod_fs::file_is_nonempty,
            mod_fs::read_text_file_tail,
            mod_fs::write_text_file,
            mod_fs::append_text_file,
            mod_fs::ensure_dir,
            mod_fs::rename_path,
            mod_fs::validate_creatable_dir,
            mod_fs::game_dir_has_weidu_log,
            mod_fs::dir_is_empty,
            mod_fs::remove_mod_dir,
            mod_acquire::probe_mod_remote,
            mod_acquire::scrape_mod_page_meta,
            mod_acquire::acquire_mod,
            mod_acquire::cancel_mod_acquire,
            weidu_install::list_weidu_components,
            weidu_install::list_weidu_languages,
            weidu_install::discover_mod_tp2_candidates,
            weidu_install::list_mod_weidu_languages,
            weidu_install::list_mod_weidu_components,
            weidu_install::run_weidu_step,
            weidu_install::run_weidu_force_uninstall,
            weidu_install::send_weidu_stdin,
            weidu_install::cancel_weidu_step,
            weidu_install::stage_mod_into_game_dir,
            weidu_install::cleanup_install_artifacts,
            weidu_install::read_game_weidu_log,
            weidu_install::read_game_exe_version,
            weidu_backup::backup_game_dir,
            weidu_backup::restore_game_dir,
            weidu_backup::list_backups,
            weidu_backup::create_named_backup,
            weidu_backup::delete_backup,
            weidu_backup::prepare_project_destination,
            weidu_backup::prepare_project_destinations,
            weidu_backup::cancel_project_destination_copy,
        ])
        .setup(|app| {
            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))
                .expect("failed to load window icon");
            for (_, window) in app.webview_windows() {
                window.set_icon(icon.clone())?;
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(context)
        .expect("error while running tauri application");
}
