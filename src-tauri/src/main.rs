#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{default_cache_dir, serve, AppState};
use std::path::PathBuf;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager};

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
    let quit_item = PredefinedMenuItem::quit(handle, Some("Quit Cosmic Gas Studio"))?;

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
        let app_menu = SubmenuBuilder::new(handle, "Cosmic Gas Studio")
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
