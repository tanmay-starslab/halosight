fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "get_embedded_server_config",
                "desktop_update_check",
                "desktop_update_install",
            ]),
        ),
    )
    .expect("error while running tauri-build");
}
