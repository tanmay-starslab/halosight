#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{serve, AppState};

fn main() {
    // Launch embedded Rust cgs-server on localhost:8790 in a background Tokio runtime
    std::thread::spawn(|| {
        let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");
        rt.block_on(async {
            let state = AppState::new("ui/dist", ".cgs-cache");
            if let Some(demo) = GasSnapshot::load_preset("demo-cgm", Some(100_000)) {
                state.load_snapshot_blocking(demo, "demo-cgm".into());
            }
            let _ = serve("127.0.0.1:8790", state).await;
        });
    });

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Cosmic Gas Studio desktop application");
}
