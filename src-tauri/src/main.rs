#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{default_cache_dir, serve, AppState};
use std::path::PathBuf;
use tauri::Manager;

fn resolve_portals_dir(app: &tauri::App) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("portals");
        if bundled.exists() {
            return bundled;
        }
        // Tauri v2 on some platforms preserves relative `_up_/portals` structure
        let up_bundled = res_dir.join("_up_").join("portals");
        if up_bundled.exists() {
            return up_bundled;
        }
    }
    let dev_parent = PathBuf::from("../portals");
    if dev_parent.exists() {
        return dev_parent;
    }
    PathBuf::from("portals")
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let portals_dir = resolve_portals_dir(app);
            // Launch embedded Rust cgs-server on 127.0.0.1:8790 in a background Tokio runtime.
            // Uses persistent writable user cache (~/.cache/cosmic-gas-studio) with OS temp fallback
            // so Hugging Face 256^3 cubes cache cleanly inside read-only macOS .app bundles.
            std::thread::spawn(move || {
                let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");
                rt.block_on(async {
                    let cache_dir = default_cache_dir();
                    let _ = std::fs::create_dir_all(&cache_dir);
                    let ui_dir = std::env::temp_dir().join("cosmic-gas-studio-ui-unused");
                    let state = AppState::new(ui_dir, cache_dir).with_portals_dir(portals_dir);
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Cosmic Gas Studio desktop application");
}
