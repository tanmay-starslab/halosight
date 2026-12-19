fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "get_embedded_server_config",
                "take_pending_open_files",
                "desktop_update_check",
                "desktop_update_download",
                "desktop_update_install",
                "start_openrouter_oauth_listener",
                "await_openrouter_oauth_callback",
                "cancel_openrouter_oauth_listener",
            ]),
        ),
    )
    .expect("error while running tauri-build");
}
