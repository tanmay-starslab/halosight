#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cgs_core::GasSnapshot;
use cgs_server::{build_router, default_cache_dir, AppState};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager, RunEvent};
use tauri_plugin_updater::UpdaterExt;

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

    // macOS routes Cmd+C/V/X/A/Z in text fields through Edit menu key equivalents; without this
    // submenu they do nothing. Same items as tauri's Menu::default.
    let edit_menu = SubmenuBuilder::new(handle, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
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

    let help_docs =
        MenuItemBuilder::with_id("menu:docs", "HaloSight Documentation").build(handle)?;
    let help_credits =
        MenuItemBuilder::with_id("menu:help", "Data Credits & BibTeX").build(handle)?;
    let help_updater =
        MenuItemBuilder::with_id("menu:updater", "Check for Updates…").build(handle)?;

    let help_menu = SubmenuBuilder::new(handle, "Help")
        .item(&help_docs)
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

    let builder = builder.item(&file_menu);
    // Windows and Linux webviews handle clipboard keys themselves; tauri's default menu is macOS-only too.
    let builder = if cfg!(target_os = "macos") {
        builder.item(&edit_menu)
    } else {
        builder
    };

    builder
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
            candidates.push(exe_dir.join("../Resources/_up_/portals"));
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

fn has_complete_docs_bundle(dir: &std::path::Path) -> bool {
    dir.join("index.html").is_file()
        && dir.join("docs.js").is_file()
        && dir.join("styles.css").is_file()
}

fn resolve_docs_dir_from_candidates(candidates: &[PathBuf]) -> PathBuf {
    if let Some(complete) = candidates.iter().find(|dir| has_complete_docs_bundle(dir)) {
        return complete.clone();
    }
    if let Some(with_index) = candidates
        .iter()
        .find(|dir| dir.join("index.html").is_file())
    {
        return with_index.clone();
    }
    if let Some(existing) = candidates.iter().find(|dir| dir.is_dir()) {
        return existing.clone();
    }
    PathBuf::from("docs-site")
}

fn resolve_docs_dir(app: &tauri::App) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("docs-site"));
        candidates.push(res_dir.join("_up_").join("docs-site"));
        candidates.push(res_dir.join("resources").join("docs-site"));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("docs-site"));
            candidates.push(exe_dir.join("../Resources/docs-site"));
            candidates.push(exe_dir.join("../Resources/_up_/docs-site"));
            candidates.push(exe_dir.join("../lib/HaloSight/docs-site"));
            candidates.push(exe_dir.join("../lib/halosight/docs-site"));
            candidates.push(exe_dir.join("../lib/cosmic-gas-studio/docs-site"));
        }
    }
    candidates.push(PathBuf::from("../docs-site"));
    candidates.push(PathBuf::from("docs-site"));

    let resolved = resolve_docs_dir_from_candidates(&candidates);
    if !has_complete_docs_bundle(&resolved) {
        eprintln!(
            "HaloSight desktop warning: resolved docs_dir ({}) is missing docs-site bundle (index.html / docs.js / styles.css)",
            resolved.display()
        );
    }
    resolved
}

/// The first candidate holding `marker` (the file or folder the server checks for).
fn resolve_bundled_dir_from_candidates(candidates: &[PathBuf], marker: &str) -> Option<PathBuf> {
    candidates
        .iter()
        .find(|dir| dir.join(marker).exists())
        .cloned()
}

/// Bundled folders the embedded server finds through an env var: (folder, var, marker).
/// `_runtime` is the marker `cgs_server::labs_api::locate_toolkits_dir` checks; the scripts marker
/// is one of the upstream workers the server spawns.
const BUNDLED_DIRS: &[(&str, &str, &str)] = &[
    ("toolkits", "CGS_TOOLKITS_DIR", "_runtime"),
    ("scripts", "CGS_SCRIPTS_DIR", "upstream_spec_worker.py"),
];

/// Points the embedded server at the bundled `toolkits/` (lab framework, env locks, pinned uv
/// archive) and `scripts/` (upstream workers, bridges) unless the user's env var already names a
/// valid one; the server's fallbacks are cwd-relative, which a shipped app lacks.
fn export_bundled_dirs(app: &tauri::App) {
    for (folder, var, marker) in BUNDLED_DIRS {
        let user_set =
            std::env::var_os(var).is_some_and(|p| PathBuf::from(p).join(marker).exists());
        if user_set {
            continue;
        }
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(res_dir) = app.path().resource_dir() {
            candidates.push(res_dir.join(folder));
            candidates.push(res_dir.join("_up_").join(folder));
            candidates.push(res_dir.join("resources").join(folder));
        }
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                candidates.push(exe_dir.join(folder));
                candidates.push(exe_dir.join("../Resources").join(folder));
                candidates.push(exe_dir.join("../Resources/_up_").join(folder));
                candidates.push(exe_dir.join("../lib/HaloSight").join(folder));
                candidates.push(exe_dir.join("../lib/halosight").join(folder));
            }
        }
        candidates.push(PathBuf::from("..").join(folder));
        candidates.push(PathBuf::from(folder));
        match resolve_bundled_dir_from_candidates(&candidates, marker) {
            Some(dir) => std::env::set_var(var, dir),
            None => eprintln!(
                "HaloSight desktop warning: no bundled {folder}/ folder found; upstream labs are unavailable"
            ),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
struct EmbeddedServerConfig {
    port: u16,
    base_url: String,
    token: String,
}

struct EmbeddedServerState {
    config: Arc<Mutex<Option<EmbeddedServerConfig>>>,
}

#[tauri::command]
fn get_embedded_server_config(
    state: tauri::State<'_, EmbeddedServerState>,
) -> Result<EmbeddedServerConfig, String> {
    let guard = state
        .config
        .lock()
        .map_err(|_| "embedded server state lock poisoned".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "embedded server is not ready".to_string())
}

/// Release builds get the real public key merged into `plugins.updater.pubkey` by the release
/// workflow; local and unsigned builds keep the empty placeholder and fall back to download links.
fn updater_pubkey_configured(plugins: &tauri::utils::config::PluginConfig) -> bool {
    plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

#[derive(Clone, Debug, serde::Serialize)]
struct DesktopUpdateStatus {
    enabled: bool,
    available: bool,
    version: Option<String>,
    notes: Option<String>,
}

#[tauri::command]
async fn desktop_update_check(app: tauri::AppHandle) -> Result<DesktopUpdateStatus, String> {
    if !updater_pubkey_configured(&app.config().plugins) {
        return Ok(DesktopUpdateStatus {
            enabled: false,
            available: false,
            version: None,
            notes: None,
        });
    }
    // Bounded so the dialog never sits on "Checking" when the network stalls (no default timeout).
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    Ok(DesktopUpdateStatus {
        enabled: true,
        available: update.is_some(),
        version: update.as_ref().map(|u| u.version.clone()),
        notes: update.and_then(|u| u.body),
    })
}

/// Downloads the update, verifies its minisign signature against the embedded public key,
/// installs it and restarts the app.
#[tauri::command]
async fn desktop_update_install(app: tauri::AppHandle) -> Result<(), String> {
    if !updater_pubkey_configured(&app.config().plugins) {
        return Err("in-app updates are not enabled in this build".to_string());
    }
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no update available".to_string())?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

fn generate_launch_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|e| format!("failed reading desktop token from the OS random source: {e}"))?;
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

struct EmbeddedServerHandle {
    config: EmbeddedServerConfig,
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl EmbeddedServerHandle {
    fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for EmbeddedServerHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn start_embedded_server(
    portals_dir: PathBuf,
    docs_dir: PathBuf,
    demo_cells: Option<usize>,
) -> Result<EmbeddedServerHandle, String> {
    let launch_token = generate_launch_token()?;
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<EmbeddedServerConfig, String>>(1);
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    // Launch embedded Rust cgs-server on an ephemeral loopback port (127.0.0.1:0)
    // in a dedicated Tokio runtime, protected by a per-launch bearer token.
    // Uses persistent writable user cache with OS temp fallback so Hugging Face 256^3
    // cubes cache cleanly inside read-only macOS .app bundles.
    let thread = std::thread::Builder::new()
        .name("halosight-embedded-server".to_string())
        .spawn(move || {
            let rt = match tokio::runtime::Runtime::new() {
                Ok(rt) => rt,
                Err(err) => {
                    let _ = ready_tx.send(Err(format!("failed to create tokio runtime: {err}")));
                    return;
                }
            };
            rt.block_on(async {
                let listener = match tokio::net::TcpListener::bind("127.0.0.1:0").await {
                    Ok(listener) => listener,
                    Err(err) => {
                        let _ = ready_tx.send(Err(format!(
                            "failed to bind embedded server on 127.0.0.1:0: {err}"
                        )));
                        return;
                    }
                };
                let port = match listener.local_addr() {
                    Ok(addr) => addr.port(),
                    Err(err) => {
                        let _ = ready_tx.send(Err(format!(
                            "failed to inspect embedded server local address: {err}"
                        )));
                        return;
                    }
                };
                let bind_addr = format!("127.0.0.1:{port}");
                let base_url = format!("http://{bind_addr}");

                let cache_dir = default_cache_dir();
                let _ = std::fs::create_dir_all(&cache_dir);
                let ui_dir = std::env::temp_dir().join("halosight-ui-unused");
                let state = AppState::new(ui_dir, cache_dir)
                    .with_portals_dir(portals_dir)
                    .with_docs_dir(docs_dir)
                    .with_desktop_launch_token(&launch_token)
                    .with_live_token(&launch_token);
                state.notebook.set_bind_addr(&bind_addr);
                if let Some(cells) = demo_cells {
                    if let Some(demo) = GasSnapshot::load_preset("demo-cgm", Some(cells)) {
                        state.load_snapshot_blocking(demo, "demo-cgm".into());
                    }
                }

                let router = build_router(state);
                let (stop_tx, mut stop_rx_server) = tokio::sync::watch::channel(false);
                let mut stop_rx_deadline = stop_tx.subscribe();
                tokio::spawn(async move {
                    let _ = shutdown_rx.await;
                    let _ = stop_tx.send(true);
                });

                let server = axum::serve(
                    listener,
                    router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                )
                .with_graceful_shutdown(async move {
                    let _ = stop_rx_server.wait_for(|&stopped| stopped).await;
                });

                // Signal readiness only after AppState, snapshot/KD-tree, and router are initialized.
                let _ = ready_tx.send(Ok(EmbeddedServerConfig {
                    port,
                    base_url,
                    token: launch_token,
                }));

                // Bound graceful shutdown so hung streaming/long-running requests cannot block
                // Tauri's RunEvent::Exit thread indefinitely during handle.join().
                tokio::select! {
                    res = server => {
                        if let Err(err) = res {
                            eprintln!("HaloSight embedded server exited with error: {err}");
                        }
                    }
                    _ = async {
                        let _ = stop_rx_deadline.wait_for(|&stopped| stopped).await;
                        tokio::time::sleep(Duration::from_secs(5)).await;
                    } => {
                        eprintln!(
                            "HaloSight embedded server graceful shutdown timed out after 5s; forcing exit"
                        );
                    }
                }
            });
            rt.shutdown_timeout(Duration::from_secs(1));
        })
        .map_err(|err| format!("failed to spawn embedded server thread: {err}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(30)) {
        Ok(Ok(config)) => Ok(EmbeddedServerHandle {
            config,
            shutdown_tx: Some(shutdown_tx),
            thread: Some(thread),
        }),
        Ok(Err(err)) => {
            let _ = shutdown_tx.send(());
            let _ = thread.join();
            Err(err)
        }
        Err(err) => {
            let _ = shutdown_tx.send(());
            let _ = thread.join();
            Err(format!(
                "HaloSight embedded server startup readiness wait timed out: {err}"
            ))
        }
    }
}

/// The desktop UI (tauri://localhost), the embedded server on its own loopback port, and in debug
/// builds the Vite dev server (devUrl). Any other loopback port is another local program.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn is_app_origin(url: &tauri::Url, server_port: Option<u16>, dev: bool) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http", Some("127.0.0.1")) => server_port.is_some() && url.port() == server_port,
        ("http", Some("localhost")) => dev && url.port() == Some(5173),
        _ => false,
    }
}

/// Port of the running embedded server; `None` until setup has started it.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn embedded_server_port<R: tauri::Runtime, M: Manager<R>>(manager: &M) -> Option<u16> {
    manager
        .try_state::<EmbeddedServerState>()?
        .config
        .lock()
        .ok()?
        .as_ref()
        .map(|c| c.port)
}

fn main() {
    let server_handle_slot: Arc<Mutex<Option<EmbeddedServerHandle>>> = Arc::new(Mutex::new(None));
    let server_handle_for_setup = Arc::clone(&server_handle_slot);
    let server_config_slot: Arc<Mutex<Option<EmbeddedServerConfig>>> = Arc::new(Mutex::new(None));
    let server_config_for_setup = Arc::clone(&server_config_slot);

    let app = tauri::Builder::default()
        .manage(EmbeddedServerState {
            config: server_config_slot,
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init());

    // Grant the camera only, and only while the webview shows the app's own pages (it can still navigate to
    // external sites, e.g. the OpenRouter OAuth page). Linux: WebKitGTK has no prompt and denies unhandled
    // requests, so Hands-Free (headctl.js) would never get the camera. macOS: with no handler, wry's WKUIDelegate
    // grants every camera/microphone request from any origin or frame. Windows keeps WebView2's native prompt.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let app = app.on_permission_request(|webview, kind| {
        use tauri::webview::{PermissionKind, PermissionResponse};
        match kind {
            // wry grants an audio+video request if any kind returns Allow, so deny the microphone explicitly.
            PermissionKind::Microphone => PermissionResponse::Deny,
            PermissionKind::Camera
                if webview.url().is_ok_and(|u| {
                    is_app_origin(&u, embedded_server_port(&webview), cfg!(debug_assertions))
                }) =>
            {
                PermissionResponse::Allow
            }
            PermissionKind::Camera => PermissionResponse::Deny,
            _ => PermissionResponse::Default,
        }
    });

    let app = app
        .invoke_handler(tauri::generate_handler![
            get_embedded_server_config,
            desktop_update_check,
            desktop_update_install
        ])
        .setup(move |app| {
            // WebKitGTK ships with MediaStream off, which leaves navigator.mediaDevices undefined.
            #[cfg(target_os = "linux")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.with_webview(|webview| {
                        use webkit2gtk::{SettingsExt, WebViewExt};
                        if let Some(settings) = webview.inner().settings() {
                            settings.set_enable_media_stream(true);
                        }
                    });
                }
            }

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
            let docs_dir = resolve_docs_dir(app);
            // Before the server thread starts, so no other thread reads the environment meanwhile.
            export_bundled_dirs(app);
            let handle =
                start_embedded_server(portals_dir, docs_dir, Some(100_000)).map_err(|err| {
                    std::io::Error::other(format!("HaloSight embedded server startup failed: {err}"))
                })?;
            let config = handle.config.clone();
            if let Ok(mut guard) = server_config_for_setup.lock() {
                *guard = Some(config);
            }
            if let Ok(mut guard) = server_handle_for_setup.lock() {
                *guard = Some(handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building HaloSight desktop application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            if let Ok(mut guard) = server_handle_slot.lock() {
                if let Some(mut handle) = guard.take() {
                    handle.shutdown();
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

    #[test]
    fn test_resolve_docs_dir_prefers_complete_docs_bundle() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-tauri-docs-test-{stamp}"));
        let partial = root.join("partial");
        let complete = root.join("_up_").join("docs-site");

        std::fs::create_dir_all(&partial).unwrap();
        std::fs::write(partial.join("index.html"), "<html></html>").unwrap();

        std::fs::create_dir_all(&complete).unwrap();
        std::fs::write(complete.join("index.html"), "<html></html>").unwrap();
        std::fs::write(complete.join("docs.js"), "console.log('ok');").unwrap();
        std::fs::write(complete.join("styles.css"), "body {}").unwrap();

        let picked = resolve_docs_dir_from_candidates(&[partial.clone(), complete.clone()]);
        assert_eq!(picked, complete);
        assert!(has_complete_docs_bundle(&picked));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_generate_launch_token_is_unique_64_hex_chars() {
        let t1 = generate_launch_token().expect("token 1");
        let t2 = generate_launch_token().expect("token 2");
        assert_eq!(t1.len(), 64);
        assert_eq!(t2.len(), 64);
        assert!(t1.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }

    #[test]
    fn test_embedded_server_binds_ephemeral_port_requires_token_and_shuts_down_cleanly() {
        use std::io::{Read, Write};
        use std::net::TcpStream;

        let docs_dir = resolve_docs_dir_from_candidates(&[
            PathBuf::from("../docs-site"),
            PathBuf::from("docs-site"),
        ]);
        let mut h1 = start_embedded_server(PathBuf::from("portals"), docs_dir.clone(), Some(128))
            .expect("first embedded server should start");
        let mut h2 = start_embedded_server(PathBuf::from("portals"), docs_dir, Some(128))
            .expect("second concurrent embedded server should bind distinct port");

        assert_ne!(h1.config.port, 0);
        assert_ne!(h2.config.port, 0);
        assert_ne!(h1.config.port, h2.config.port);
        assert_eq!(h1.config.base_url, format!("http://127.0.0.1:{}", h1.config.port));

        // Unauthenticated request must be rejected with 401
        let mut stream = TcpStream::connect(("127.0.0.1", h1.config.port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            stream,
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            h1.config.port
        )
        .unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 401"),
            "expected 401 without token, got: {resp}"
        );

        // Request with per-launch Bearer token must succeed with 200
        let mut auth_stream = TcpStream::connect(("127.0.0.1", h1.config.port)).expect("connect");
        auth_stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            auth_stream,
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
            h1.config.port, h1.config.token
        )
        .unwrap();
        let mut auth_resp = String::new();
        auth_stream.read_to_string(&mut auth_resp).unwrap();
        assert!(
            auth_resp.starts_with("HTTP/1.1 200"),
            "expected 200 with bearer token, got: {auth_resp}"
        );

        // Public /docs/ portal must succeed with 200 WITHOUT requiring Bearer token
        let mut docs_stream = TcpStream::connect(("127.0.0.1", h1.config.port)).expect("connect");
        docs_stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            docs_stream,
            "GET /docs/ HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            h1.config.port
        )
        .unwrap();
        let mut docs_resp = String::new();
        docs_stream.read_to_string(&mut docs_resp).unwrap();
        assert!(
            docs_resp.starts_with("HTTP/1.1 200"),
            "expected 200 on public /docs/ without bearer token, got: {docs_resp}"
        );

        // Unauthenticated POST /api/labs/run must still be rejected with 401
        let body = r#"{"toolkit":"pyneb","action":"diagnostics","inputs":{},"options":{}}"#;
        let mut unauth_lab = TcpStream::connect(("127.0.0.1", h1.config.port)).expect("connect");
        unauth_lab
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            unauth_lab,
            "POST /api/labs/run HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            h1.config.port,
            body.len(),
            body
        )
        .unwrap();
        let mut unauth_lab_resp = String::new();
        unauth_lab.read_to_string(&mut unauth_lab_resp).unwrap();
        assert!(
            unauth_lab_resp.starts_with("HTTP/1.1 401"),
            "expected 401 on unauthenticated /api/labs/run, got: {unauth_lab_resp}"
        );

        // Authenticated POST /api/labs/run on the embedded desktop server must pass the
        // remote-worker execution policy gate (never 403)
        let mut auth_lab = TcpStream::connect(("127.0.0.1", h1.config.port)).expect("connect");
        auth_lab
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            auth_lab,
            "POST /api/labs/run HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            h1.config.port,
            h1.config.token,
            body.len(),
            body
        )
        .unwrap();
        let mut auth_lab_resp = String::new();
        auth_lab.read_to_string(&mut auth_lab_resp).unwrap();
        assert!(
            !auth_lab_resp.starts_with("HTTP/1.1 403"),
            "embedded desktop server must not refuse /api/labs/run with 403, got: {auth_lab_resp}"
        );

        h1.shutdown();
        h2.shutdown();
        assert!(h1.thread.is_none());
        assert!(h2.thread.is_none());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn test_camera_grant_only_for_app_origins() {
        let url = |u: &str| tauri::Url::parse(u).expect("url");
        let ok = |u: &str| is_app_origin(&url(u), Some(38241), false);
        assert!(ok("tauri://localhost/"));
        assert!(ok("http://127.0.0.1:38241/portals/unified3d/index.html"));
        // Another local program on a different loopback port is not the app.
        assert!(!ok("http://127.0.0.1:38242/portals/unified3d/index.html"));
        assert!(!ok("http://127.0.0.1/"));
        // Before the embedded server is up, no loopback page counts as the app.
        assert!(!is_app_origin(&url("http://127.0.0.1:38241/"), None, false));
        // The Vite dev server counts only in debug builds, and only on its devUrl port.
        assert!(!ok("http://localhost:5173/"));
        assert!(is_app_origin(&url("http://localhost:5173/"), Some(38241), true));
        assert!(!is_app_origin(&url("http://localhost:5174/"), Some(38241), true));
        assert!(!is_app_origin(&url("http://localhost:38241/"), Some(38241), true));
        assert!(!ok("https://example.com/"));
        assert!(!ok("http://127.0.0.1.example.com/"));
        assert!(!ok("tauri://evil.example/"));
        assert!(!ok("file:///tmp/x.html"));
        // Top-level external pages the app navigates to (OAuth) and look-alike hosts get no camera.
        assert!(!ok("https://openrouter.ai/auth?callback_url=tauri%3A%2F%2Flocalhost%2F"));
        assert!(!ok("tauri://localhost.evil.example/"));
        assert!(!ok("http://127.0.0.1@evil.example/"));
        assert!(!ok("http://localhost.evil.example:5173/"));
        assert!(!ok("https://127.0.0.1:38241/"));
        assert!(!ok("ws://127.0.0.1:38241/"));
        assert!(!ok("data:text/html,x"));
        assert!(!ok("about:blank"));
    }

    /// Pop-outs (window.open / target=_blank to the app or the embedded server) open as Tauri windows;
    /// every other URL is denied here and goes to the system browser through the opener plugin.
    #[test]
    fn test_new_window_scope_admits_only_app_and_loopback_pages() {
        use tauri::utils::config::{OnNewWindow, WindowConfig};
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let windows = conf["app"]["windows"].as_array().expect("windows");
        assert_eq!(windows.len(), 1);
        let window: WindowConfig = serde_json::from_value(windows[0].clone()).expect("window");
        assert_eq!(window.label, "main");
        let urls = match window.on_new_window {
            OnNewWindow::AllowTauriWindow { urls: Some(urls) } => urls,
            other => panic!("expected allowTauriWindow with a url scope, got {other:?}"),
        };
        let allowed = |u: &str| {
            let u = tauri::Url::parse(u).expect("url");
            urls.iter().any(|scope| scope.test(&u))
        };
        assert!(allowed("tauri://localhost/?toolkit=phoebe&preset=detached"));
        assert!(allowed("http://tauri.localhost/?workspace=spectra&popout=1"));
        assert!(allowed("http://127.0.0.1:49152/docs/?theme=dark&token=abc"));
        assert!(allowed("http://127.0.0.1:49152/portals/unified3d/index.html?token=abc#scene=2"));
        assert!(!allowed("https://github.com/tanmay-starslab/halosight/releases"));
        assert!(!allowed("http://127.0.0.1.evil.example/"));
        assert!(!allowed("http://127.0.0.1:1@evil.example/"));
        assert!(!allowed("http://localhost:49152/"));
        assert!(!allowed("tauri://localhost.evil.example/"));
        assert!(!allowed("https://127.0.0.1:49152/"));
        assert!(!allowed("file:///etc/passwd"));
        assert!(!allowed("javascript:alert(1)"));
    }

    /// The main window gets native events and https links only; no core:default (menu, tray, window, webview).
    #[test]
    fn test_capability_is_least_privilege() {
        let cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).expect("capability");
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert_eq!(
            cap["permissions"],
            serde_json::json!([
                "core:event:allow-listen",
                "core:event:allow-unlisten",
                { "identifier": "opener:allow-open-url", "allow": [{ "url": "https://*" }] }
            ])
        );
    }

    #[test]
    fn test_updater_requires_nonempty_pubkey() {
        let parse = |v: &str| {
            tauri::utils::config::PluginConfig(serde_json::from_str(v).expect("plugin json"))
        };
        assert!(!updater_pubkey_configured(&parse("{}")));
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"  "}}"#
        )));
        assert!(updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu"}}"#
        )));
    }

    #[test]
    fn test_resolve_bundled_dirs_need_their_marker() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-tauri-toolkits-test-{stamp}"));
        let empty = root.join("toolkits");
        let bundled = root.join("_up_").join("toolkits");
        std::fs::create_dir_all(&empty).unwrap();
        std::fs::create_dir_all(bundled.join("_runtime")).unwrap();
        assert_eq!(
            resolve_bundled_dir_from_candidates(std::slice::from_ref(&empty), "_runtime"),
            None
        );
        assert_eq!(
            resolve_bundled_dir_from_candidates(&[empty, bundled.clone()], "_runtime"),
            Some(bundled)
        );

        let scripts = root.join("_up_").join("scripts");
        std::fs::create_dir_all(&scripts).unwrap();
        let (_, _, marker) = BUNDLED_DIRS.iter().find(|d| d.0 == "scripts").unwrap();
        assert_eq!(
            resolve_bundled_dir_from_candidates(std::slice::from_ref(&scripts), marker),
            None
        );
        std::fs::write(scripts.join(marker), "").unwrap();
        assert_eq!(
            resolve_bundled_dir_from_candidates(std::slice::from_ref(&scripts), marker),
            Some(scripts)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The desktop bundle ships the lab framework, else the PyNeb window opens on a 503.
    #[test]
    fn test_bundle_ships_toolkits() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(conf["bundle"]["resources"]["../toolkits"], "toolkits");
        // Upstream workers and bridges; the server finds them through CGS_SCRIPTS_DIR.
        assert_eq!(conf["bundle"]["resources"]["../scripts"], "scripts");
        for (_, _, marker) in BUNDLED_DIRS {
            let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
            assert!(
                repo.join("toolkits").join(marker).exists()
                    || repo.join("scripts").join(marker).exists(),
                "{marker} is not in the repo"
            );
        }
    }

    #[test]
    fn test_committed_updater_config_has_https_endpoint_and_no_key() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let updater = &conf["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"][0],
            "https://github.com/tanmay-starslab/halosight/releases/latest/download/latest.json"
        );
        // The key pair stays out of git; release CI merges the public key in.
        assert_eq!(updater["pubkey"], "");
        assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
    }
}
