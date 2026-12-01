#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{build_router, default_cache_dir, AppState};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager, RunEvent};

fn build_native_menu(app: &tauri::App) -> tauri::Result<Menu<tauri::Wry>> {
    let handle = app.handle();

    let open_hdf5 = MenuItemBuilder::with_id("menu:open-hdf5", "Open Local HDF5…")
        .accelerator("CmdOrCtrl+O")
        .build(handle)?;
    let export_figure =
        MenuItemBuilder::with_id("menu:export-figure", "Export Publication Figure…")
            .accelerator("CmdOrCtrl+Shift+E")
            .build(handle)?;
    let session = MenuItemBuilder::with_id("menu:session", "Save / Load Research Session…")
        .accelerator("CmdOrCtrl+S")
        .build(handle)?;
    let quit_item = PredefinedMenuItem::quit(handle, Some("Quit HaloSight"))?;

    let file_menu = SubmenuBuilder::new(handle, "File")
        .item(&open_hdf5)
        .separator()
        .item(&export_figure)
        .item(&session)
        .separator()
        .item(&quit_item)
        .build()?;

    let layout_split = MenuItemBuilder::with_id("menu:layout-split", "Split View").build(handle)?;
    let layout_3d = MenuItemBuilder::with_id("menu:layout-3d", "3D Volume").build(handle)?;
    let layout_spectra =
        MenuItemBuilder::with_id("menu:layout-spectra", "Spectra").build(handle)?;
    let tab_analysis = MenuItemBuilder::with_id("menu:tab-analysis", "Analysis").build(handle)?;
    let toggle_theme =
        MenuItemBuilder::with_id("menu:toggle-theme", "Toggle Dark / Light Theme").build(handle)?;
    let toggle_perf_hud =
        MenuItemBuilder::with_id("menu:toggle-perf-hud", "Toggle GPU / FPS Perf HUD")
            .build(handle)?;

    let view_menu = SubmenuBuilder::new(handle, "View")
        .item(&layout_split)
        .item(&layout_3d)
        .item(&layout_spectra)
        .item(&tab_analysis)
        .separator()
        .item(&toggle_theme)
        .item(&toggle_perf_hud)
        .build()?;

    let scale_ism = MenuItemBuilder::with_id("menu:scale-ism", "ISM").build(handle)?;
    let scale_cgm = MenuItemBuilder::with_id("menu:scale-cgm", "CGM").build(handle)?;
    let scale_icm = MenuItemBuilder::with_id("menu:scale-icm", "ICM").build(handle)?;
    let scale_igm = MenuItemBuilder::with_id("menu:scale-igm", "IGM").build(handle)?;

    let scale_menu = SubmenuBuilder::new(handle, "Scale")
        .item(&scale_ism)
        .item(&scale_cgm)
        .item(&scale_icm)
        .item(&scale_igm)
        .build()?;

    let help_credits =
        MenuItemBuilder::with_id("menu:help", "Data Credits & BibTeX").build(handle)?;
    let help_updater =
        MenuItemBuilder::with_id("menu:updater", "Check for Updates…").build(handle)?;

    let help_menu = SubmenuBuilder::new(handle, "Help")
        .item(&help_credits)
        .separator()
        .item(&help_updater)
        .build()?;

    let builder = MenuBuilder::new(handle);

    #[cfg(target_os = "macos")]
    let builder = {
        let app_menu = SubmenuBuilder::new(handle, "HaloSight")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        builder.item(&app_menu)
    };

    builder
        .item(&file_menu)
        .item(&view_menu)
        .item(&scale_menu)
        .item(&help_menu)
        .build()
}

fn has_complete_portals_bundle(dir: &std::path::Path) -> bool {
    dir.join("unified3d").join("index.html").is_file()
        && dir
            .join("learn")
            .join("how-a-spectrum-is-made")
            .join("index.html")
            .is_file()
        && dir.join("learn").join("shared").join("js").is_dir()
}

fn resolve_portals_dir_from_candidates(candidates: &[PathBuf]) -> PathBuf {
    // 1. Prefer a candidate containing both 3D portals and the complete offline story bundle
    if let Some(complete) = candidates
        .iter()
        .find(|dir| has_complete_portals_bundle(dir))
    {
        return complete.clone();
    }
    // 2. Fall back to a candidate containing at least unified3d/index.html
    if let Some(with_3d) = candidates
        .iter()
        .find(|dir| dir.join("unified3d").join("index.html").is_file())
    {
        return with_3d.clone();
    }
    // 3. Fall back to any existing directory
    if let Some(existing) = candidates.iter().find(|dir| dir.is_dir()) {
        return existing.clone();
    }
    PathBuf::from("portals")
}

fn resolve_portals_dir(app: &tauri::App) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("portals"));
        // Tauri v2 on some platforms preserves relative `_up_/portals` structure
        candidates.push(res_dir.join("_up_").join("portals"));
        candidates.push(res_dir.join("resources").join("portals"));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("portals"));
            candidates.push(exe_dir.join("../Resources/portals"));
            candidates.push(exe_dir.join("../lib/HaloSight/portals"));
            candidates.push(exe_dir.join("../lib/halosight/portals"));
            candidates.push(exe_dir.join("../lib/cosmic-gas-studio/portals"));
        }
    }
    candidates.push(PathBuf::from("../portals"));
    candidates.push(PathBuf::from("portals"));

    let resolved = resolve_portals_dir_from_candidates(&candidates);
    if !has_complete_portals_bundle(&resolved) {
        eprintln!(
            "HaloSight desktop warning: resolved portals_dir ({}) is missing offline story bundle portals/learn/how-a-spectrum-is-made/index.html",
            resolved.display()
        );
    }
    resolved
}

fn main() {
    let shutdown_tx_slot: Arc<Mutex<Option<tokio::sync::oneshot::Sender<()>>>> =
        Arc::new(Mutex::new(None));
    let shutdown_tx_for_setup = Arc::clone(&shutdown_tx_slot);

    let app = tauri::Builder::default()
        .setup(move |app| {
            let menu = build_native_menu(app)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app_handle, event| {
                let action_id: &str = event.id().as_ref();
                if let Some(window) = app_handle
                    .get_webview_window("main")
                    .or_else(|| app_handle.webview_windows().values().next().cloned())
                {
                    let _ = window.emit("cgs-menu-action", action_id);
                }
            });

            let portals_dir = resolve_portals_dir(app);
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
            let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
            if let Ok(mut guard) = shutdown_tx_for_setup.lock() {
                *guard = Some(shutdown_tx);
            }

            // Launch embedded Rust cgs-server on 127.0.0.1:8790 in a background Tokio runtime.
            // Uses persistent writable user cache (~/.cache/cosmic-gas-studio) with OS temp fallback
            // so Hugging Face 256^3 cubes cache cleanly inside read-only macOS .app bundles.
            std::thread::spawn(move || {
                let rt = match tokio::runtime::Runtime::new() {
                    Ok(rt) => rt,
                    Err(err) => {
                        let _ = ready_tx.send(Err(format!("failed to create tokio runtime: {err}")));
                        return;
                    }
                };
                rt.block_on(async {
                    let bind_addr = "127.0.0.1:8790";
                    let listener = match tokio::net::TcpListener::bind(bind_addr).await {
                        Ok(listener) => {
                            let _ = ready_tx.send(Ok(()));
                            listener
                        }
                        Err(err) => {
                            let _ = ready_tx.send(Err(err.to_string()));
                            return;
                        }
                    };

                    let cache_dir = default_cache_dir();
                    let _ = std::fs::create_dir_all(&cache_dir);
                    let ui_dir = std::env::temp_dir().join("halosight-ui-unused");
                    let state = AppState::new(ui_dir, cache_dir).with_portals_dir(portals_dir);
                    state.notebook.set_bind_addr(bind_addr);
                    if let Some(demo) = GasSnapshot::load_preset("demo-cgm", Some(100_000)) {
                        state.load_snapshot_blocking(demo, "demo-cgm".into());
                    }

                    let router = build_router(state);
                    if let Err(err) = axum::serve(
                        listener,
                        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                    )
                    .with_graceful_shutdown(async move {
                        let _ = shutdown_rx.await;
                    })
                    .await
                    {
                        eprintln!("HaloSight embedded server exited with error: {err}");
                    }
                });
            });

            match ready_rx.recv_timeout(Duration::from_secs(5)) {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    eprintln!(
                        "HaloSight embedded server could not bind 127.0.0.1:8790: {err} (continuing if an existing server is already running)"
                    );
                }
                Err(err) => {
                    eprintln!(
                        "HaloSight embedded server startup readiness wait timed out: {err}"
                    );
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building HaloSight desktop application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            if let Ok(mut guard) = shutdown_tx_slot.lock() {
                if let Some(tx) = guard.take() {
                    let _ = tx.send(());
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_portals_dir_prefers_complete_offline_story_bundle() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-tauri-portals-test-{stamp}"));
        let partial = root.join("partial");
        let complete = root.join("_up_").join("portals");

        std::fs::create_dir_all(partial.join("unified3d")).unwrap();
        std::fs::write(partial.join("unified3d/index.html"), "<html></html>").unwrap();

        std::fs::create_dir_all(complete.join("unified3d")).unwrap();
        std::fs::write(complete.join("unified3d/index.html"), "<html></html>").unwrap();
        std::fs::create_dir_all(complete.join("learn/how-a-spectrum-is-made")).unwrap();
        std::fs::write(
            complete.join("learn/how-a-spectrum-is-made/index.html"),
            "<html></html>",
        )
        .unwrap();
        std::fs::create_dir_all(complete.join("learn/shared/js")).unwrap();

        let picked = resolve_portals_dir_from_candidates(&[partial.clone(), complete.clone()]);
        assert_eq!(picked, complete);
        assert!(has_complete_portals_bundle(&picked));

        let _ = std::fs::remove_dir_all(&root);
    }
}
