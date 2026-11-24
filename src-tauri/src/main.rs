#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{serve, AppState};

fn main() {
    // Launch embedded Rust cgs-server on 127.0.0.1:8790 in a background Tokio runtime.
    // Use a writable OS temp cache directory (relative paths fail inside read-only macOS .app bundles).
    std::thread::spawn(|| {
        let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");
        rt.block_on(async {
            let cache_dir = std::env::temp_dir().join("cosmic-gas-studio-cache");
            let _ = std::fs::create_dir_all(&cache_dir);
            let ui_dir = std::env::temp_dir().join("cosmic-gas-studio-ui-unused");
            let state = AppState::new(ui_dir, cache_dir);
            if let Some(demo) = GasSnapshot::load_preset("demo-cgm", Some(100_000)) {
                state.load_snapshot_blocking(demo, "demo-cgm".into());
            }
            if let Err(err) = serve("127.0.0.1:8790", state).await {
                eprintln!(
                    "Cosmic Gas Studio embedded server note (127.0.0.1:8790): {err} (continuing if already running)"
                );
            }
        });
    });

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Cosmic Gas Studio desktop application");
}
