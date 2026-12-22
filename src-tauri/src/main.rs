#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod window_state;

use cgs_core::GasSnapshot;
use cgs_server::ai_workspace::{
    start_openrouter_oauth_loopback, OpenRouterLoopbackCallback, OpenRouterLoopbackCancel,
    OpenRouterLoopbackWaiter,
};
use cgs_server::{build_router, default_cache_dir, AppState};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Emitter, Manager, RunEvent};
use tauri_plugin_opener::OpenerExt;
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

fn canonicalize_or_self(path: &std::path::Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn non_empty_env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).and_then(|raw| {
        let trimmed = raw.to_string_lossy().trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(PathBuf::from(trimmed))
        }
    })
}

fn resolve_cache_dir_from_env(env_val: Option<&std::ffi::OsStr>) -> PathBuf {
    if let Some(raw) = env_val {
        let trimmed = raw.to_string_lossy().trim().to_string();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    default_cache_dir()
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

fn resolve_portals_dir_from_candidates(candidates: &[PathBuf]) -> Option<PathBuf> {
    // 1. Prefer a candidate containing both 3D portals and the complete offline story bundle
    if let Some(complete) = candidates
        .iter()
        .find(|dir| has_complete_portals_bundle(dir))
    {
        return Some(canonicalize_or_self(complete));
    }
    // 2. Fall back to a candidate containing at least unified3d/index.html
    if let Some(with_3d) = candidates
        .iter()
        .find(|dir| dir.join("unified3d").join("index.html").is_file())
    {
        return Some(canonicalize_or_self(with_3d));
    }
    None
}

fn resolve_portals_dir(app: &tauri::App) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(env_dir) = non_empty_env_path("CGS_PORTALS_DIR") {
        candidates.push(env_dir);
    }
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
    match resolved.as_ref() {
        Some(dir) if has_complete_portals_bundle(dir) => {}
        Some(dir) => eprintln!(
            "HaloSight desktop warning: resolved portals_dir ({}) is missing offline story bundle portals/learn/how-a-spectrum-is-made/index.html",
            dir.display()
        ),
        None => eprintln!(
            "HaloSight desktop warning: no valid portals/ bundle found; offline 3D portals and stories are unavailable"
        ),
    }
    resolved
}

fn has_complete_docs_bundle(dir: &std::path::Path) -> bool {
    dir.join("index.html").is_file()
        && dir.join("docs.js").is_file()
        && dir.join("styles.css").is_file()
}

fn resolve_docs_dir_from_candidates(candidates: &[PathBuf]) -> Option<PathBuf> {
    if let Some(complete) = candidates.iter().find(|dir| has_complete_docs_bundle(dir)) {
        return Some(canonicalize_or_self(complete));
    }
    if let Some(with_index) = candidates
        .iter()
        .find(|dir| dir.join("index.html").is_file())
    {
        return Some(canonicalize_or_self(with_index));
    }
    None
}

fn resolve_docs_dir(app: &tauri::App) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(env_dir) = non_empty_env_path("CGS_DOCS_DIR") {
        candidates.push(env_dir);
    }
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
    match resolved.as_ref() {
        Some(dir) if has_complete_docs_bundle(dir) => {}
        Some(dir) => eprintln!(
            "HaloSight desktop warning: resolved docs_dir ({}) is missing docs-site bundle (index.html / docs.js / styles.css)",
            dir.display()
        ),
        None => eprintln!(
            "HaloSight desktop warning: no valid docs-site/ bundle found; offline documentation is unavailable"
        ),
    }
    resolved
}

/// The first candidate holding `marker` (the file or folder the server checks for), canonicalized.
fn resolve_bundled_dir_from_candidates(candidates: &[PathBuf], marker: &str) -> Option<PathBuf> {
    candidates
        .iter()
        .find(|dir| dir.join(marker).exists())
        .map(|dir| canonicalize_or_self(dir))
}

/// Bundled folders the embedded server finds through an env var: (folder, var, marker).
/// `_runtime` is the marker `cgs_server::labs_api::locate_toolkits_dir` checks; the scripts marker
/// is one of the upstream workers the server spawns.
const BUNDLED_DIRS: &[(&str, &str, &str)] = &[
    ("toolkits", "CGS_TOOLKITS_DIR", "_runtime"),
    ("scripts", "CGS_SCRIPTS_DIR", "upstream_spec_worker.py"),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct BundleReadiness {
    portals_ready: bool,
    docs_ready: bool,
    toolkits_ready: bool,
    scripts_ready: bool,
}

fn resolve_and_export_bundled_dir(
    folder: &str,
    var: &str,
    marker: &str,
    candidates: &[PathBuf],
    set_env: &mut dyn FnMut(&str, &std::path::Path),
) -> bool {
    if let Some(env_dir) = non_empty_env_path(var) {
        if env_dir.join(marker).exists() {
            let canon = canonicalize_or_self(&env_dir);
            set_env(var, &canon);
            return true;
        }
    }
    match resolve_bundled_dir_from_candidates(candidates, marker) {
        Some(dir) => {
            set_env(var, &dir);
            true
        }
        None => {
            eprintln!(
                "HaloSight desktop warning: no bundled {folder}/ folder found; upstream labs are unavailable"
            );
            false
        }
    }
}

/// Points the embedded server at the bundled `toolkits/` (lab framework, env locks, pinned uv
/// archive) and `scripts/` (upstream workers, bridges) unless the user's env var already names a
/// valid one; the server's fallbacks are cwd-relative, which a shipped app lacks.
/// Returns `(toolkits_ready, scripts_ready)`.
fn export_bundled_dirs(app: &tauri::App) -> (bool, bool) {
    let mut toolkits_ready = false;
    let mut scripts_ready = false;
    for (folder, var, marker) in BUNDLED_DIRS {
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
        let ready = resolve_and_export_bundled_dir(
            folder,
            var,
            marker,
            &candidates,
            &mut |k, v| std::env::set_var(k, v),
        );
        if *folder == "toolkits" {
            toolkits_ready = ready;
        } else if *folder == "scripts" {
            scripts_ready = ready;
        }
    }
    (toolkits_ready, scripts_ready)
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
struct EmbeddedServerConfig {
    port: u16,
    base_url: String,
    token: String,
    portals_ready: bool,
    docs_ready: bool,
    toolkits_ready: bool,
    scripts_ready: bool,
    /// For Copy Diagnostics: the webview user agent hides the macOS version.
    os_version: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum EmbeddedServerStatus {
    Starting,
    Ready(EmbeddedServerConfig),
    Failed(String),
}

struct EmbeddedServerState {
    status: Arc<Mutex<EmbeddedServerStatus>>,
}

fn read_embedded_server_config(
    status: &Arc<Mutex<EmbeddedServerStatus>>,
) -> Result<EmbeddedServerConfig, String> {
    let guard = status
        .lock()
        .map_err(|_| "embedded server state lock poisoned".to_string())?;
    match &*guard {
        EmbeddedServerStatus::Ready(cfg) => Ok(cfg.clone()),
        EmbeddedServerStatus::Starting => Err("embedded server is not ready".to_string()),
        EmbeddedServerStatus::Failed(err) => Err(err.clone()),
    }
}

fn menu_action_requires_main_focus(action_id: &str) -> bool {
    !matches!(action_id, "menu:toggle-theme" | "menu:toggle-perf-hud")
}

const MAX_PENDING_OPEN_FILES: usize = 32;

fn is_supported_open_file_path(path: &std::path::Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if lower.ends_with(".fits.gz") || lower.ends_with(".fit.gz") || lower.ends_with(".fts.gz") {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("fits" | "fit" | "fts" | "hdf5" | "h5" | "cgs1" | "cgs-snap")
    )
}

fn extract_open_file_path_from_url(url: &tauri::Url) -> Option<String> {
    if url.scheme() != "file" {
        return None;
    }
    let path = url.to_file_path().ok()?;
    if !is_supported_open_file_path(&path) {
        return None;
    }
    path.to_str().map(ToString::to_string)
}

fn collect_open_file_paths_from_args<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    let mut out = Vec::new();
    for raw in args {
        let Some(raw_str) = raw.as_ref().to_str() else {
            continue;
        };
        let trimmed = raw_str.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            continue;
        }
        let resolved = if trimmed.starts_with("file://") {
            tauri::Url::parse(trimmed)
                .ok()
                .and_then(|u| extract_open_file_path_from_url(&u))
        } else {
            let path = PathBuf::from(trimmed);
            if is_supported_open_file_path(&path) {
                Some(trimmed.to_string())
            } else {
                None
            }
        };
        if let Some(p) = resolved {
            if !out.contains(&p) {
                out.push(p);
                if out.len() >= MAX_PENDING_OPEN_FILES {
                    break;
                }
            }
        }
    }
    out
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn collect_open_file_paths_from_urls(urls: &[tauri::Url]) -> Vec<String> {
    let mut out = Vec::new();
    for url in urls {
        if let Some(p) = extract_open_file_path_from_url(url) {
            if !out.contains(&p) {
                out.push(p);
                if out.len() >= MAX_PENDING_OPEN_FILES {
                    break;
                }
            }
        }
    }
    out
}

struct PendingOpenFilesState {
    paths: Mutex<Vec<String>>,
    frontend_ready: AtomicBool,
}

impl PendingOpenFilesState {
    fn with_initial(initial: Vec<String>) -> Self {
        Self {
            paths: Mutex::new(initial),
            frontend_ready: AtomicBool::new(false),
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn queue_pending_open_files(queue: &Mutex<Vec<String>>, incoming: Vec<String>) {
    if let Ok(mut guard) = queue.lock() {
        for path in incoming {
            if guard.len() >= MAX_PENDING_OPEN_FILES {
                break;
            }
            if !guard.contains(&path) {
                guard.push(path);
            }
        }
    }
}

fn drain_pending_open_files(queue: &Mutex<Vec<String>>) -> Result<Vec<String>, String> {
    let mut guard = queue
        .lock()
        .map_err(|_| "pending open files lock poisoned".to_string())?;
    Ok(std::mem::take(&mut *guard))
}

#[tauri::command]
fn take_pending_open_files(
    state: tauri::State<'_, PendingOpenFilesState>,
) -> Result<Vec<String>, String> {
    state.frontend_ready.store(true, Ordering::SeqCst);
    drain_pending_open_files(&state.paths)
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn dispatch_or_queue_open_files(app_handle: &tauri::AppHandle<tauri::Wry>, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let Some(state) = app_handle.try_state::<PendingOpenFilesState>() else {
        return;
    };
    if state.frontend_ready.load(Ordering::SeqCst) {
        if let Some(window) = app_handle
            .get_webview_window("main")
            .or_else(|| app_handle.webview_windows().values().next().cloned())
        {
            let _ = window.unminimize();
            let _ = window.set_focus();
            if window.emit("cgs-open-file", &paths).is_ok() {
                return;
            }
        }
    }
    queue_pending_open_files(&state.paths, paths);
}

#[tauri::command]
fn get_embedded_server_config(
    state: tauri::State<'_, EmbeddedServerState>,
) -> Result<EmbeddedServerConfig, String> {
    read_embedded_server_config(&state.status)
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
struct OpenRouterOAuthListenerStart {
    listener_id: String,
    callback_url: String,
}

#[derive(Default)]
struct OpenRouterOAuthState {
    waiter: Arc<Mutex<Option<(String, OpenRouterLoopbackWaiter)>>>,
    cancel: Arc<Mutex<Option<(String, OpenRouterLoopbackCancel)>>>,
}

fn cancel_openrouter_oauth_slot(
    waiter_slot: &Arc<Mutex<Option<(String, OpenRouterLoopbackWaiter)>>>,
    cancel_slot: &Arc<Mutex<Option<(String, OpenRouterLoopbackCancel)>>>,
    expected_id: Option<&str>,
) {
    if let Ok(mut guard) = waiter_slot.lock() {
        if expected_id.is_none_or(|id| guard.as_ref().is_some_and(|(cur, _)| cur == id)) {
            let _ = guard.take();
        }
    }
    if let Ok(mut guard) = cancel_slot.lock() {
        if expected_id.is_none_or(|id| guard.as_ref().is_some_and(|(cur, _)| cur == id)) {
            if let Some((_, mut handle)) = guard.take() {
                handle.cancel();
            }
        }
    }
}

#[tauri::command]
async fn start_openrouter_oauth_listener(
    state: tauri::State<'_, OpenRouterOAuthState>,
) -> Result<OpenRouterOAuthListenerStart, String> {
    cancel_openrouter_oauth_slot(&state.waiter, &state.cancel, None);
    let listener_id = generate_launch_token()?;
    let started = start_openrouter_oauth_loopback(Duration::from_secs(300)).await?;
    {
        let mut guard = state
            .waiter
            .lock()
            .map_err(|_| "OpenRouter OAuth waiter lock poisoned".to_string())?;
        *guard = Some((listener_id.clone(), started.waiter));
    }
    {
        let mut guard = state
            .cancel
            .lock()
            .map_err(|_| "OpenRouter OAuth cancel lock poisoned".to_string())?;
        *guard = Some((listener_id.clone(), started.cancel));
    }
    Ok(OpenRouterOAuthListenerStart {
        listener_id,
        callback_url: started.callback_url,
    })
}

#[tauri::command]
async fn await_openrouter_oauth_callback(
    state: tauri::State<'_, OpenRouterOAuthState>,
    listener_id: String,
) -> Result<OpenRouterLoopbackCallback, String> {
    let waiter = {
        let mut guard = state
            .waiter
            .lock()
            .map_err(|_| "OpenRouter OAuth waiter lock poisoned".to_string())?;
        if guard.as_ref().is_some_and(|(id, _)| id == &listener_id) {
            guard.take().map(|(_, w)| w)
        } else {
            None
        }
    }
    .ok_or_else(|| "No active OpenRouter OAuth listener matches listener_id".to_string())?;

    let res = waiter.wait().await;
    if let Ok(mut guard) = state.cancel.lock() {
        if guard.as_ref().is_some_and(|(id, _)| id == &listener_id) {
            let _ = guard.take();
        }
    }
    res
}

#[tauri::command]
fn cancel_openrouter_oauth_listener(
    state: tauri::State<'_, OpenRouterOAuthState>,
    listener_id: Option<String>,
) {
    cancel_openrouter_oauth_slot(&state.waiter, &state.cancel, listener_id.as_deref());
}

const DESKTOP_UPDATE_CHECK_TIMEOUT: Duration = Duration::from_secs(15);
const DESKTOP_UPDATE_INSTALL_TIMEOUT: Duration = Duration::from_secs(300);

fn decode_base64_byte(ch: u8) -> Option<u8> {
    match ch {
        b'A'..=b'Z' => Some(ch - b'A'),
        b'a'..=b'z' => Some(ch - b'a' + 26),
        b'0'..=b'9' => Some(ch - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64_standard(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let (chunks, remainder) = bytes.as_chunks::<4>();
    if !remainder.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(chunks.len() * 3);
    for (idx, chunk) in chunks.iter().enumerate() {
        let is_last = idx + 1 == chunks.len();
        let a = decode_base64_byte(chunk[0])?;
        let b = decode_base64_byte(chunk[1])?;
        let c_pad = chunk[2] == b'=';
        let d_pad = chunk[3] == b'=';
        if (c_pad || d_pad) && !is_last {
            return None;
        }
        if c_pad && !d_pad {
            return None;
        }
        let c = if c_pad { 0 } else { decode_base64_byte(chunk[2])? };
        let d = if d_pad { 0 } else { decode_base64_byte(chunk[3])? };
        out.push((a << 2) | (b >> 4));
        if !c_pad {
            out.push((b << 4) | (c >> 2));
        }
        if !d_pad {
            out.push((c << 6) | d);
        }
    }
    Some(out)
}

/// Validates that `raw` is a Tauri-encoded minisign public key: standard base64 decoding
/// to a two-line UTF-8 `minisign.pub` payload whose second line decodes to a 42-byte
/// `Ed` (`0x45 0x64`) or `ED` (`0x45 0x44`) public key.
fn is_valid_tauri_updater_pubkey(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Some(outer) = decode_base64_standard(trimmed) else {
        return false;
    };
    let Ok(decoded) = std::str::from_utf8(&outer) else {
        return false;
    };
    let mut lines = decoded.lines();
    let Some(comment_line) = lines.next() else {
        return false;
    };
    if comment_line.trim().is_empty() {
        return false;
    }
    let Some(key_b64) = lines.next() else {
        return false;
    };
    let Some(key_bytes) = decode_base64_standard(key_b64.trim()) else {
        return false;
    };
    key_bytes.len() == 42 && key_bytes[0] == 0x45 && matches!(key_bytes[1], 0x64 | 0x44)
}

/// Release builds get the real public key merged into `plugins.updater.pubkey` by the release
/// workflow; local and unsigned builds keep the empty placeholder and fall back to download links.
fn updater_pubkey_configured(plugins: &tauri::utils::config::PluginConfig) -> bool {
    plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(is_valid_tauri_updater_pubkey)
}

struct UpdateInstallState {
    in_flight: Arc<AtomicBool>,
    /// Verified download waiting for "Restart to update"; held in memory only.
    staged: std::sync::Mutex<Option<StagedUpdate>>,
}

struct StagedUpdate {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

struct UpdateInstallInFlight(Arc<AtomicBool>);

impl UpdateInstallInFlight {
    fn try_acquire(flag: &Arc<AtomicBool>) -> Result<Self, String> {
        if flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("an update installation is already in progress".to_string());
        }
        Ok(Self(Arc::clone(flag)))
    }
}

impl Drop for UpdateInstallInFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
struct DesktopUpdateStatus {
    enabled: bool,
    available: bool,
    version: Option<String>,
    notes: Option<String>,
}

fn check_update_preflight(
    plugins: &tauri::utils::config::PluginConfig,
) -> Option<DesktopUpdateStatus> {
    if updater_pubkey_configured(plugins) {
        None
    } else {
        Some(DesktopUpdateStatus {
            enabled: false,
            available: false,
            version: None,
            notes: None,
        })
    }
}

fn install_update_preflight(
    plugins: &tauri::utils::config::PluginConfig,
    in_flight: &Arc<AtomicBool>,
) -> Result<UpdateInstallInFlight, String> {
    if !updater_pubkey_configured(plugins) {
        return Err("in-app updates are not enabled in this build".to_string());
    }
    UpdateInstallInFlight::try_acquire(in_flight)
}

async fn run_with_timeout<F, T, E>(timeout: Duration, label: &str, fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    match tokio::time::timeout(timeout, fut).await {
        Ok(Ok(val)) => Ok(val),
        Ok(Err(err)) => Err(err.to_string()),
        Err(_) => Err(format!("{label} timed out after {}s", timeout.as_secs())),
    }
}

#[tauri::command]
async fn desktop_update_check(app: tauri::AppHandle) -> Result<DesktopUpdateStatus, String> {
    if let Some(disabled) = check_update_preflight(&app.config().plugins) {
        return Ok(disabled);
    }
    // Bounded so the dialog never sits on "Checking" when the network stalls (no default timeout).
    let updater = app
        .updater_builder()
        .timeout(DESKTOP_UPDATE_CHECK_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let update = run_with_timeout(
        DESKTOP_UPDATE_CHECK_TIMEOUT,
        "update check",
        updater.check(),
    )
    .await?;
    Ok(DesktopUpdateStatus {
        enabled: true,
        available: update.is_some(),
        version: update.as_ref().map(|u| u.version.clone()),
        notes: update.and_then(|u| u.body),
    })
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
struct DesktopUpdateProgress {
    stage: &'static str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
}

fn verify_expected_update_version(expected: Option<&str>, actual: &str) -> Result<(), String> {
    if let Some(expected_ver) = expected.map(str::trim).filter(|s| !s.is_empty()) {
        if expected_ver != actual {
            return Err(format!(
                "available update changed from v{expected_ver} to v{actual}; re-check before installing"
            ));
        }
    }
    Ok(())
}

/// Re-checks the manifest and returns the update, refusing a version other than `expected`.
async fn fetch_expected_update(
    app: &tauri::AppHandle,
    expected_version: Option<&str>,
) -> Result<tauri_plugin_updater::Update, String> {
    let updater = app
        .updater_builder()
        .timeout(DESKTOP_UPDATE_CHECK_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut update = run_with_timeout(
        DESKTOP_UPDATE_CHECK_TIMEOUT,
        "update check",
        updater.check(),
    )
    .await?
    .ok_or_else(|| "no update available".to_string())?;
    verify_expected_update_version(expected_version, &update.version)?;
    update.timeout = Some(DESKTOP_UPDATE_INSTALL_TIMEOUT);
    Ok(update)
}

/// Downloads and signature-verifies the package, emitting `cgs-update-progress` events.
async fn download_update_bytes(
    app: &tauri::AppHandle,
    update: &tauri_plugin_updater::Update,
) -> Result<Vec<u8>, String> {
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();
    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_for_chunk = Arc::clone(&downloaded);
    let downloaded_for_finish = Arc::clone(&downloaded);
    let mut last_pct: Option<u64> = None;

    run_with_timeout(
        DESKTOP_UPDATE_INSTALL_TIMEOUT,
        "update download",
        update.download(
            move |chunk_len, content_length| {
                let total_dl = downloaded_for_chunk
                    .fetch_add(chunk_len as u64, Ordering::Relaxed)
                    .saturating_add(chunk_len as u64);
                let pct = content_length
                    .filter(|&total| total > 0)
                    .map(|total| total_dl.saturating_mul(100) / total);
                let should_emit = match (pct, last_pct) {
                    (Some(p), Some(prev)) => p != prev,
                    (Some(_), None) => true,
                    (None, _) => {
                        total_dl == chunk_len as u64 || total_dl % (64 * 1024) < chunk_len as u64
                    }
                };
                if should_emit {
                    last_pct = pct;
                    let _ = app_for_chunk.emit(
                        "cgs-update-progress",
                        DesktopUpdateProgress {
                            stage: "downloading",
                            downloaded_bytes: total_dl,
                            total_bytes: content_length,
                        },
                    );
                }
            },
            move || {
                let _ = app_for_finish.emit(
                    "cgs-update-progress",
                    DesktopUpdateProgress {
                        stage: "downloaded",
                        downloaded_bytes: downloaded_for_finish.load(Ordering::Relaxed),
                        total_bytes: None,
                    },
                );
            },
        ),
    )
    .await
}

/// Background step: downloads and verifies the update, then keeps it in memory. Nothing is
/// installed and the app keeps running until `desktop_update_install` is called.
#[tauri::command]
async fn desktop_update_download(
    app: tauri::AppHandle,
    expected_version: Option<String>,
) -> Result<(), String> {
    let state = app.state::<UpdateInstallState>();
    let _guard = install_update_preflight(&app.config().plugins, &state.in_flight)?;
    let update = fetch_expected_update(&app, expected_version.as_deref()).await?;
    let bytes = download_update_bytes(&app, &update).await?;
    *state.staged.lock().map_err(|e| e.to_string())? = Some(StagedUpdate { update, bytes });
    Ok(())
}

/// Installs the staged download (or downloads first when none is staged), shuts down
/// background services and restarts. The signature is verified again by the plugin's `install`.
#[tauri::command]
async fn desktop_update_install(
    app: tauri::AppHandle,
    expected_version: Option<String>,
) -> Result<(), String> {
    let state = app.state::<UpdateInstallState>();
    let _guard = install_update_preflight(&app.config().plugins, &state.in_flight)?;
    let staged = state.staged.lock().map_err(|e| e.to_string())?.take();
    let (update, bytes) = match staged {
        Some(s)
            if verify_expected_update_version(expected_version.as_deref(), &s.update.version)
                .is_ok() =>
        {
            (s.update, s.bytes)
        }
        _ => {
            let update = fetch_expected_update(&app, expected_version.as_deref()).await?;
            let bytes = download_update_bytes(&app, &update).await?;
            (update, bytes)
        }
    };
    let _ = app.emit(
        "cgs-update-progress",
        DesktopUpdateProgress {
            stage: "installing",
            downloaded_bytes: bytes.len() as u64,
            total_bytes: None,
        },
    );
    update.install(&bytes).map_err(|e| e.to_string())?;
    let _ = app.emit(
        "cgs-update-progress",
        DesktopUpdateProgress {
            stage: "restarting",
            downloaded_bytes: bytes.len() as u64,
            total_bytes: None,
        },
    );
    app.state::<DesktopRuntimeCleanup>()
        .shutdown_background_services();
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
    portals_dir: Option<PathBuf>,
    docs_dir: Option<PathBuf>,
    readiness: BundleReadiness,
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

                let cache_dir =
                    resolve_cache_dir_from_env(std::env::var_os("CGS_CACHE_DIR").as_deref());
                let _ = std::fs::create_dir_all(&cache_dir);
                let missing_portals = cache_dir.join(".missing-portals-bundle");
                let missing_docs = cache_dir.join(".missing-docs-bundle");
                let portals_dir = portals_dir.unwrap_or(missing_portals);
                let docs_dir = docs_dir.unwrap_or(missing_docs);
                let state = AppState::without_ui_dir(&cache_dir)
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

                let state_for_shutdown = state.clone();
                let router = build_router(state);
                let (stop_tx, mut stop_rx_server) = tokio::sync::watch::channel(false);
                let mut stop_rx_deadline = stop_tx.subscribe();
                tokio::spawn(async move {
                    let _ = shutdown_rx.await;
                    state_for_shutdown.trigger_shutdown();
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
                    portals_ready: readiness.portals_ready,
                    docs_ready: readiness.docs_ready,
                    toolkits_ready: readiness.toolkits_ready,
                    scripts_ready: readiness.scripts_ready,
                    os_version: sysinfo::System::long_os_version().ok(),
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
fn embedded_server_port<R: tauri::Runtime, M: Manager<R>>(manager: &M) -> Option<u16> {
    let state = manager.try_state::<EmbeddedServerState>()?;
    let guard = state.status.lock().ok()?;
    match &*guard {
        EmbeddedServerStatus::Ready(c) => Some(c.port),
        EmbeddedServerStatus::Starting | EmbeddedServerStatus::Failed(_) => None,
    }
}

fn is_desktop_or_server_origin(url: &tauri::Url, server_port: Option<u16>, dev: bool) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http", Some("tauri.localhost")) => true,
        ("http", Some("127.0.0.1")) => server_port.is_some() && url.port() == server_port,
        ("http", Some("localhost")) => dev && url.port() == Some(5173),
        _ => false,
    }
}

/// Route external `https://` navigations triggered inside pop-out windows (such as `/docs/`) or
/// `/docs` views to the system browser instead of navigating the desktop WebView off-origin.
fn should_open_external_url_from_navigation(
    webview_label: &str,
    current_url: Option<&tauri::Url>,
    target_url: &tauri::Url,
    server_port: Option<u16>,
    dev: bool,
) -> bool {
    if target_url.scheme() != "https"
        || !target_url.username().is_empty()
        || target_url.password().is_some()
        || is_desktop_or_server_origin(target_url, server_port, dev)
    {
        return false;
    }
    let in_popout_window = webview_label != "main";
    let in_docs_view = current_url.is_some_and(|u| {
        is_desktop_or_server_origin(u, server_port, dev) && u.path().starts_with("/docs")
    });
    in_popout_window || in_docs_view
}

/// Only allow pop-out window creation (`window.open` / `target=_blank`) for the desktop app's own
/// origin, the exact running embedded server loopback port, or (in debug builds) the Vite dev server.
fn should_allow_new_window(url: &tauri::Url, server_port: Option<u16>, dev: bool) -> bool {
    is_desktop_or_server_origin(url, server_port, dev)
}

/// Pop-out windows start on `about:blank` when created via `NewWindowResponse::Create` and may
/// navigate only to the desktop app or its exact embedded server origin.
fn should_allow_popout_navigation(url: &tauri::Url, server_port: Option<u16>, dev: bool) -> bool {
    url.as_str() == "about:blank" || is_desktop_or_server_origin(url, server_port, dev)
}

/// Logical size and position for a pop-out opened without an explicit size, from the main window's monitor.
fn default_popout_rect(app: &tauri::AppHandle<tauri::Wry>) -> Option<(f64, f64, f64, f64)> {
    let main = app.get_webview_window("main")?;
    let monitor = main.current_monitor().ok().flatten()?;
    let sf = monitor.scale_factor();
    let wa = monitor.work_area();
    let work = (
        wa.position.x as f64 / sf,
        wa.position.y as f64 / sf,
        wa.size.width as f64 / sf,
        wa.size.height as f64 / sf,
    );
    let parent = match (main.outer_position(), main.outer_size()) {
        (Ok(p), Ok(sz)) => Some((
            p.x as f64 / sf,
            p.y as f64 / sf,
            sz.width as f64 / sf,
            sz.height as f64 / sf,
        )),
        _ => None,
    };
    Some(window_state::popout_rect(work, parent))
}

/// Last non-maximised rectangle of the main window, kept in memory and written on close.
static MAIN_RESTORED: Mutex<Option<window_state::Rect>> = Mutex::new(None);

fn window_state_path(app: &tauri::AppHandle<tauri::Wry>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window-state.json"))
}

fn outer_rect(w: &tauri::Window<tauri::Wry>) -> Option<window_state::Rect> {
    let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
    Some(window_state::Rect { x: p.x, y: p.y, w: s.width, h: s.height })
}

fn track_main_window(window: &tauri::Window<tauri::Wry>, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    match event {
        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
            let normal = !window.is_maximized().unwrap_or(false)
                && !window.is_minimized().unwrap_or(false)
                && !window.is_fullscreen().unwrap_or(false);
            if let (true, Some(r)) = (normal, outer_rect(window)) {
                if let Ok(mut g) = MAIN_RESTORED.lock() {
                    *g = Some(r);
                }
            }
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            let rect = MAIN_RESTORED.lock().ok().and_then(|g| *g).or_else(|| outer_rect(window));
            let (Some(rect), Some(path)) = (rect, window_state_path(window.app_handle())) else {
                return;
            };
            let state = window_state::SavedWindow {
                rect,
                maximized: window.is_maximized().unwrap_or(false),
            };
            if let (Some(dir), Ok(json)) = (path.parent(), serde_json::to_string(&state)) {
                let _ = std::fs::create_dir_all(dir);
                let _ = std::fs::write(&path, json);
            }
        }
        _ => {}
    }
}

/// Maximised on first launch; afterwards the last restored rectangle when it is still on a monitor.
fn apply_main_window_state(app: &tauri::AppHandle<tauri::Wry>, win: &tauri::WebviewWindow<tauri::Wry>) {
    let saved = window_state_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|j| serde_json::from_str::<window_state::SavedWindow>(&j).ok());
    let monitors: Vec<window_state::Rect> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| window_state::Rect {
            x: m.position().x,
            y: m.position().y,
            w: m.size().width,
            h: m.size().height,
        })
        .collect();
    match window_state::plan_main_window(saved, &monitors) {
        window_state::MainPlan::Restore(r) => {
            let _ = win.unmaximize();
            let _ = win.set_size(tauri::PhysicalSize::new(r.w, r.h));
            let _ = win.set_position(tauri::PhysicalPosition::new(r.x, r.y));
            if let Ok(mut g) = MAIN_RESTORED.lock() {
                *g = Some(r);
            }
        }
        window_state::MainPlan::Maximized => {
            let _ = win.maximize();
            if let Ok(mut g) = MAIN_RESTORED.lock() {
                *g = saved.map(|s| s.rect);
            }
        }
    }
}

type DesktopNewWindowHandler = Box<
    dyn Fn(
            tauri::Url,
            tauri::webview::NewWindowFeatures,
        ) -> tauri::webview::NewWindowResponse<tauri::Wry>
        + Send
        + 'static,
>;

/// Builds a recursive `on_new_window` handler shared by `"main"` and every spawned
/// `"main-created-*"` pop-out so nested pop-outs work and are scoped to the exact embedded server
/// port (plus Vite `devUrl` in debug builds).
fn build_new_window_handler(
    app_handle: tauri::AppHandle<tauri::Wry>,
    counter: Arc<AtomicU64>,
) -> DesktopNewWindowHandler {
    Box::new(move |url, features| {
        let port = embedded_server_port(&app_handle);
        if !should_allow_new_window(&url, port, cfg!(debug_assertions)) {
            return tauri::webview::NewWindowResponse::Deny;
        }
        let label = loop {
            let n = counter.fetch_add(1, Ordering::Relaxed);
            let candidate = format!("main-created-{n}");
            if app_handle.get_webview_window(&candidate).is_none() {
                break candidate;
            }
        };
        let initial_url =
            tauri::WebviewUrl::External("about:blank".parse().expect("about:blank is a valid URL"));
        let nested_handler = build_new_window_handler(app_handle.clone(), Arc::clone(&counter));
        let sized = features.size().is_some();
        let mut builder = tauri::WebviewWindowBuilder::new(&app_handle, label, initial_url)
            .window_features(features)
            .on_document_title_changed(|window, title| {
                let _ = window.set_title(&title);
            })
            .on_new_window(nested_handler)
            .title(url.as_str());
        if !sized {
            // No size in the window.open features: use a share of the monitor instead of the tiny default.
            if let Some((w, h, x, y)) = default_popout_rect(&app_handle) {
                builder = builder.inner_size(w, h).position(x, y);
            }
        }
        match builder.build() {
            Ok(window) => tauri::webview::NewWindowResponse::Create { window },
            Err(err) => {
                eprintln!("HaloSight desktop warning: failed to create pop-out window: {err}");
                tauri::webview::NewWindowResponse::Deny
            }
        }
    })
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn decide_permission_response(
    kind: tauri::webview::PermissionKind,
    current_url: Option<&tauri::Url>,
    server_port: Option<u16>,
    dev: bool,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        // wry grants an audio+video request if any kind returns Allow, so deny the microphone explicitly.
        PermissionKind::Microphone => PermissionResponse::Deny,
        PermissionKind::Camera
            if current_url.is_some_and(|u| is_app_origin(u, server_port, dev)) =>
        {
            PermissionResponse::Allow
        }
        PermissionKind::Camera => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

#[derive(Clone)]
struct DesktopRuntimeCleanup {
    exit_requested: Arc<AtomicBool>,
    server_handle: Arc<Mutex<Option<EmbeddedServerHandle>>>,
    oauth_waiter: Arc<Mutex<Option<(String, OpenRouterLoopbackWaiter)>>>,
    oauth_cancel: Arc<Mutex<Option<(String, OpenRouterLoopbackCancel)>>>,
}

impl DesktopRuntimeCleanup {
    fn shutdown_background_services(&self) {
        self.exit_requested.store(true, Ordering::SeqCst);
        cancel_openrouter_oauth_slot(&self.oauth_waiter, &self.oauth_cancel, None);
        if let Ok(mut guard) = self.server_handle.lock() {
            if let Some(mut handle) = guard.take() {
                handle.shutdown();
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn enable_webkit_media_stream(webview: &tauri::Webview<tauri::Wry>) {
    // WebKitGTK ships with MediaStream off, which leaves navigator.mediaDevices undefined.
    let _ = webview.with_webview(|platform_webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = platform_webview.inner().settings() {
            settings.set_enable_media_stream(true);
        }
    });
}

/// Single expansion site for `tauri::generate_context!()` so macOS does not emit duplicate
/// `_EMBED_INFO_PLIST` symbols when compiling both `main()` and unit tests.
fn desktop_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn main() {
    let server_handle_slot: Arc<Mutex<Option<EmbeddedServerHandle>>> = Arc::new(Mutex::new(None));
    let server_status_slot: Arc<Mutex<EmbeddedServerStatus>> =
        Arc::new(Mutex::new(EmbeddedServerStatus::Starting));
    let server_status_for_setup = Arc::clone(&server_status_slot);
    let oauth_state = OpenRouterOAuthState::default();
    let runtime_cleanup = DesktopRuntimeCleanup {
        exit_requested: Arc::new(AtomicBool::new(false)),
        server_handle: Arc::clone(&server_handle_slot),
        oauth_waiter: Arc::clone(&oauth_state.waiter),
        oauth_cancel: Arc::clone(&oauth_state.cancel),
    };
    let runtime_cleanup_for_exit = runtime_cleanup.clone();

    let initial_open_files = collect_open_file_paths_from_args(std::env::args_os().skip(1));
    let app = tauri::Builder::default()
        .manage(EmbeddedServerState {
            status: server_status_slot,
        })
        .manage(PendingOpenFilesState::with_initial(initial_open_files))
        .manage(oauth_state)
        .manage(runtime_cleanup)
        .manage(UpdateInstallState {
            in_flight: Arc::new(AtomicBool::new(false)),
            staged: std::sync::Mutex::new(None),
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("halosight-external-links")
                .on_webview_ready(|#[allow(unused_variables)] webview| {
                    #[cfg(target_os = "linux")]
                    enable_webkit_media_stream(&webview);
                })
                .on_navigation(|webview, url| {
                    let current = webview.url().ok();
                    let port = embedded_server_port(webview);
                    if should_open_external_url_from_navigation(
                        webview.label(),
                        current.as_ref(),
                        url,
                        port,
                        cfg!(debug_assertions),
                    ) {
                        let _ = webview.opener().open_url(url.as_str(), None::<&str>);
                        return false;
                    }
                    webview.label() == "main"
                        || should_allow_popout_navigation(url, port, cfg!(debug_assertions))
                })
                .build(),
        );

    // Grant the camera only, and only while the webview shows the app's own pages (it can still navigate to
    // external sites, e.g. the OpenRouter OAuth page). Linux: WebKitGTK has no prompt and denies unhandled
    // requests, so Hands-Free (headctl.js) would never get the camera. macOS: with no handler, wry's WKUIDelegate
    // grants every camera/microphone request from any origin or frame. Windows keeps WebView2's native prompt.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let app = app.on_permission_request(|webview, kind| {
        let current_url = webview.url().ok();
        decide_permission_response(
            kind,
            current_url.as_ref(),
            embedded_server_port(&webview),
            cfg!(debug_assertions),
        )
    });

    let app = app
        .on_window_event(track_main_window)
        .invoke_handler(tauri::generate_handler![
            get_embedded_server_config,
            take_pending_open_files,
            start_openrouter_oauth_listener,
            await_openrouter_oauth_callback,
            cancel_openrouter_oauth_listener,
            desktop_update_check,
            desktop_update_download,
            desktop_update_install
        ])
        .setup(move |app| {
            let new_window_counter = Arc::new(AtomicU64::new(1));
            if let Some(main_cfg) = app.config().app.windows.first().cloned() {
                tauri::WebviewWindowBuilder::from_config(app.handle(), &main_cfg)?
                    .on_new_window(build_new_window_handler(
                        app.handle().clone(),
                        Arc::clone(&new_window_counter),
                    ))
                    .build()
                    .map(|w| apply_main_window_state(app.handle(), &w))?;
            }

            let menu = build_native_menu(app)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app_handle, event| {
                let action_id: &str = event.id().as_ref();
                if let Some(window) = app_handle
                    .get_webview_window("main")
                    .or_else(|| app_handle.webview_windows().values().next().cloned())
                {
                    if menu_action_requires_main_focus(action_id) {
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                    let _ = window.emit("cgs-menu-action", action_id);
                }
            });

            let portals_dir = resolve_portals_dir(app);
            let docs_dir = resolve_docs_dir(app);
            // Before the server thread starts, so no other thread reads the environment meanwhile.
            let (toolkits_ready, scripts_ready) = export_bundled_dirs(app);
            let readiness = BundleReadiness {
                portals_ready: portals_dir
                    .as_deref()
                    .is_some_and(has_complete_portals_bundle),
                docs_ready: docs_dir.as_deref().is_some_and(has_complete_docs_bundle),
                toolkits_ready,
                scripts_ready,
            };
            let cleanup_for_setup = app.state::<DesktopRuntimeCleanup>().inner().clone();
            let server_status_for_thread = Arc::clone(&server_status_for_setup);
            if let Err(err) = std::thread::Builder::new()
                .name("halosight-embedded-server-init".to_string())
                .spawn(move || {
                    match start_embedded_server(portals_dir, docs_dir, readiness, Some(100_000)) {
                        Ok(handle) => {
                            let config = handle.config.clone();
                            let mut shutdown_after_unlock = false;
                            if let Ok(mut guard) = cleanup_for_setup.server_handle.lock() {
                                if cleanup_for_setup.exit_requested.load(Ordering::SeqCst) {
                                    shutdown_after_unlock = true;
                                } else {
                                    *guard = Some(handle);
                                }
                            } else {
                                shutdown_after_unlock = true;
                            }
                            if shutdown_after_unlock {
                                // Only reachable when RunEvent::Exit raced startup or lock was poisoned.
                                return;
                            }
                            if let Ok(mut guard) = server_status_for_thread.lock() {
                                *guard = EmbeddedServerStatus::Ready(config);
                            }
                        }
                        Err(err) => {
                            eprintln!("HaloSight embedded server startup failed: {err}");
                            if let Ok(mut guard) = server_status_for_thread.lock() {
                                *guard = EmbeddedServerStatus::Failed(err);
                            }
                        }
                    }
                })
            {
                let msg = format!("failed to spawn embedded server init thread: {err}");
                eprintln!("HaloSight embedded server startup failed: {msg}");
                if let Ok(mut guard) = server_status_for_setup.lock() {
                    *guard = EmbeddedServerStatus::Failed(msg);
                }
            }
            Ok(())
        })
        .build(desktop_context())
        .expect("error while building HaloSight desktop application");

    app.run(move |#[allow(unused_variables)] app_handle, event| {
        if let RunEvent::Exit = &event {
            runtime_cleanup_for_exit.shutdown_background_services();
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Opened { urls } = &event {
            let paths = collect_open_file_paths_from_urls(urls);
            if !paths.is_empty() {
                dispatch_or_queue_open_files(app_handle, paths);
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

        let picked = resolve_portals_dir_from_candidates(&[partial.clone(), complete.clone()])
            .expect("should pick complete portals bundle");
        assert_eq!(picked, canonicalize_or_self(&complete));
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

        let picked = resolve_docs_dir_from_candidates(&[partial.clone(), complete.clone()])
            .expect("should pick complete docs bundle");
        assert_eq!(picked, canonicalize_or_self(&complete));
        assert!(has_complete_docs_bundle(&picked));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_resolve_portals_and_docs_skip_empty_dirs_and_cache_env_override() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-tauri-empty-test-{stamp}"));
        let empty_dir = root.join("empty");
        std::fs::create_dir_all(&empty_dir).unwrap();

        assert_eq!(
            resolve_portals_dir_from_candidates(std::slice::from_ref(&empty_dir)),
            None,
            "empty directories must not be accepted as portals_dir"
        );
        assert_eq!(
            resolve_docs_dir_from_candidates(std::slice::from_ref(&empty_dir)),
            None,
            "empty directories must not be accepted as docs_dir"
        );

        let custom_cache = root.join("custom-cache");
        assert_eq!(
            resolve_cache_dir_from_env(Some(custom_cache.as_os_str())),
            custom_cache
        );
        assert_eq!(
            resolve_cache_dir_from_env(Some(std::ffi::OsStr::new("   "))),
            default_cache_dir()
        );
        assert_eq!(resolve_cache_dir_from_env(None), default_cache_dir());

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
        let portals_dir = resolve_portals_dir_from_candidates(&[
            PathBuf::from("../portals"),
            PathBuf::from("portals"),
        ]);
        let readiness = BundleReadiness {
            portals_ready: portals_dir
                .as_deref()
                .is_some_and(has_complete_portals_bundle),
            docs_ready: docs_dir.as_deref().is_some_and(has_complete_docs_bundle),
            toolkits_ready: true,
            scripts_ready: true,
        };
        let mut h1 = start_embedded_server(portals_dir.clone(), docs_dir.clone(), readiness, Some(128))
            .expect("first embedded server should start");
        let mut h2 = start_embedded_server(portals_dir, docs_dir, readiness, Some(128))
            .expect("second concurrent embedded server should bind distinct port");

        assert_ne!(h1.config.port, 0);
        assert_ne!(h2.config.port, 0);
        assert_ne!(h1.config.port, h2.config.port);
        assert_eq!(h1.config.base_url, format!("http://127.0.0.1:{}", h1.config.port));
        assert!(h1.config.docs_ready);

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

    #[test]
    fn test_external_navigation_routing_for_popout_and_docs_views() {
        let arxiv = tauri::Url::parse("https://arxiv.org/abs/2510.19904").unwrap();
        let docs = tauri::Url::parse("http://127.0.0.1:49152/docs/?desktop=1").unwrap();
        let app_root = tauri::Url::parse("tauri://localhost/").unwrap();
        let evil_creds = tauri::Url::parse("https://user:pass@arxiv.org/abs/2510.19904").unwrap();
        let plain_http = tauri::Url::parse("http://arxiv.org/abs/2510.19904").unwrap();

        // Pop-out /docs window navigates external https links via opener plugin
        assert!(should_open_external_url_from_navigation(
            "main-created-1",
            Some(&docs),
            &arxiv,
            Some(49152),
            false,
        ));
        // Even if current_url is /docs inside any window, https external links route out
        assert!(should_open_external_url_from_navigation(
            "main",
            Some(&docs),
            &arxiv,
            Some(49152),
            false,
        ));
        // Main workbench window leaves direct external navigations untouched (uses JS opener)
        assert!(!should_open_external_url_from_navigation(
            "main",
            Some(&app_root),
            &arxiv,
            Some(49152),
            false,
        ));
        // App & embedded server URLs remain in-app
        assert!(!should_open_external_url_from_navigation(
            "main-created-1",
            Some(&docs),
            &docs,
            Some(49152),
            false,
        ));
        // Credentialed HTTPS and non-HTTPS URLs are not forwarded
        assert!(!should_open_external_url_from_navigation(
            "main-created-1",
            Some(&docs),
            &evil_creds,
            Some(49152),
            false,
        ));
        assert!(!should_open_external_url_from_navigation(
            "main-created-1",
            Some(&docs),
            &plain_http,
            Some(49152),
            false,
        ));
    }

    #[test]
    fn test_cancel_openrouter_oauth_slot_respects_expected_id() {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async {
            let started = start_openrouter_oauth_loopback(Duration::from_secs(10))
                .await
                .expect("loopback listener");
            let state = OpenRouterOAuthState::default();
            *state.waiter.lock().unwrap() = Some(("id-1".to_string(), started.waiter));
            *state.cancel.lock().unwrap() = Some(("id-1".to_string(), started.cancel));

            // Mismatched ID leaves active listener untouched
            cancel_openrouter_oauth_slot(&state.waiter, &state.cancel, Some("id-other"));
            assert!(state.waiter.lock().unwrap().is_some());
            assert!(state.cancel.lock().unwrap().is_some());

            // Matching ID cancels and clears both slots
            cancel_openrouter_oauth_slot(&state.waiter, &state.cancel, Some("id-1"));
            assert!(state.waiter.lock().unwrap().is_none());
            assert!(state.cancel.lock().unwrap().is_none());
        });
    }

    /// The main window gets native events, https links, and explicit custom command permissions;
    /// pop-out windows only get embedded server config (never updater or OAuth commands) and no core:default.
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
                { "identifier": "opener:allow-open-url", "allow": [{ "url": "https://*" }] },
                "allow-get-embedded-server-config",
                "allow-take-pending-open-files",
                "allow-desktop-update-check",
                "allow-desktop-update-download",
                "allow-desktop-update-install",
                "allow-start-openrouter-oauth-listener",
                "allow-await-openrouter-oauth-callback",
                "allow-cancel-openrouter-oauth-listener"
            ])
        );

        let popout: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/popout.json")).expect("popout");
        assert_eq!(popout["windows"], serde_json::json!(["main-created-*"]));
        assert_eq!(
            popout["permissions"],
            serde_json::json!([
                "core:event:allow-listen",
                "core:event:allow-unlisten",
                "allow-get-embedded-server-config",
                { "identifier": "opener:allow-open-url", "allow": [{ "url": "https://*" }] }
            ])
        );
    }

    #[test]
    fn test_app_manifest_enforces_updater_acl_on_main_window_only() {
        let mut ctx: tauri::Context<tauri::Wry> = desktop_context();
        let authority = ctx.runtime_authority_mut();

        assert!(authority
            .resolve_access("desktop_update_check", "main", "main", &tauri::ipc::Origin::Local)
            .is_some());
        assert!(authority
            .resolve_access(
                "desktop_update_install",
                "main",
                "main",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "desktop_update_download",
                "main",
                "main",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "get_embedded_server_config",
                "main",
                "main",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "take_pending_open_files",
                "main",
                "main",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "plugin:opener|open_url",
                "main",
                "main",
                &tauri::ipc::Origin::Local
            )
            .is_some());

        // Pop-out windows can discover the embedded server and open external https links,
        // but must not be permitted to check/install updates or manage OAuth listeners.
        assert!(authority
            .resolve_access(
                "desktop_update_check",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "take_pending_open_files",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "desktop_update_install",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "desktop_update_download",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "start_openrouter_oauth_listener",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "await_openrouter_oauth_callback",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "cancel_openrouter_oauth_listener",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_none());
        assert!(authority
            .resolve_access(
                "get_embedded_server_config",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "plugin:opener|open_url",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "plugin:event|listen",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_some());
        assert!(authority
            .resolve_access(
                "plugin:event|unlisten",
                "main-created-1",
                "main-created-1",
                &tauri::ipc::Origin::Local
            )
            .is_some());

        // Remote origins must never access any custom IPC command, event, or opener plugin.
        let remote = tauri::ipc::Origin::Remote {
            url: tauri::Url::parse("https://evil.example/").expect("url"),
        };
        assert!(authority
            .resolve_access("desktop_update_check", "main", "main", &remote)
            .is_none());
        assert!(authority
            .resolve_access("desktop_update_install", "main", "main", &remote)
            .is_none());
        assert!(authority
            .resolve_access("desktop_update_download", "main", "main", &remote)
            .is_none());
        assert!(authority
            .resolve_access("get_embedded_server_config", "main", "main", &remote)
            .is_none());
        assert!(authority
            .resolve_access("take_pending_open_files", "main", "main", &remote)
            .is_none());
        assert!(authority
            .resolve_access("plugin:opener|open_url", "main-created-1", "main-created-1", &remote)
            .is_none());
        assert!(authority
            .resolve_access("plugin:event|listen", "main-created-1", "main-created-1", &remote)
            .is_none());
    }

    #[test]
    fn test_new_window_and_popout_navigation_scope() {
        let u = |s: &str| tauri::Url::parse(s).expect("url");

        // Release builds allow app origins and the exact embedded server port only.
        assert!(should_allow_new_window(&u("tauri://localhost/?workspace=spectra&popout=1"), Some(49152), false));
        assert!(should_allow_new_window(&u("http://tauri.localhost/?toolkit=phoebe"), Some(49152), false));
        assert!(should_allow_new_window(&u("http://127.0.0.1:49152/docs/?desktop=1"), Some(49152), false));
        assert!(!should_allow_new_window(&u("http://127.0.0.1:49153/docs/?desktop=1"), Some(49152), false));
        assert!(!should_allow_new_window(&u("http://127.0.0.1:49152/docs/?desktop=1"), None, false));
        assert!(!should_allow_new_window(&u("http://localhost:5173/?workspace=spectra&popout=1"), Some(49152), false));
        assert!(!should_allow_new_window(&u("https://github.com/tanmay-starslab/halosight"), Some(49152), false));
        assert!(!should_allow_new_window(&u("file:///etc/passwd"), Some(49152), false));

        // Debug builds also allow the Vite devUrl (localhost:5173), but no other localhost port.
        assert!(should_allow_new_window(&u("http://localhost:5173/?workspace=spectra&popout=1"), Some(49152), true));
        assert!(!should_allow_new_window(&u("http://localhost:5174/?workspace=spectra&popout=1"), Some(49152), true));

        // Pop-out navigation allows initial about:blank + exact app/server origins only.
        assert!(should_allow_popout_navigation(&u("about:blank"), Some(49152), false));
        assert!(should_allow_popout_navigation(&u("http://127.0.0.1:49152/portals/unified3d/index.html"), Some(49152), false));
        assert!(!should_allow_popout_navigation(&u("http://127.0.0.1:9999/"), Some(49152), false));
        assert!(!should_allow_popout_navigation(&u("http://localhost:5173/"), Some(49152), false));
        assert!(should_allow_popout_navigation(&u("http://localhost:5173/"), Some(49152), true));
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn test_permission_request_grants_camera_only_for_app_origin_and_denies_mic() {
        use tauri::webview::{PermissionKind, PermissionResponse};

        let app_url = tauri::Url::parse("tauri://localhost/").unwrap();
        let server_url = tauri::Url::parse("http://127.0.0.1:41234/portals/unified3d/index.html").unwrap();
        let other_port_url = tauri::Url::parse("http://127.0.0.1:41235/").unwrap();
        let external_url = tauri::Url::parse("https://openrouter.ai/auth").unwrap();

        assert_eq!(
            decide_permission_response(PermissionKind::Camera, Some(&app_url), Some(41234), false),
            PermissionResponse::Allow
        );
        assert_eq!(
            decide_permission_response(PermissionKind::Camera, Some(&server_url), Some(41234), false),
            PermissionResponse::Allow
        );
        assert_eq!(
            decide_permission_response(PermissionKind::Camera, Some(&other_port_url), Some(41234), false),
            PermissionResponse::Deny
        );
        assert_eq!(
            decide_permission_response(PermissionKind::Camera, Some(&external_url), Some(41234), false),
            PermissionResponse::Deny
        );
        assert_eq!(
            decide_permission_response(PermissionKind::Camera, None, Some(41234), false),
            PermissionResponse::Deny
        );
        // Microphone is always denied even on app origins.
        assert_eq!(
            decide_permission_response(PermissionKind::Microphone, Some(&app_url), Some(41234), false),
            PermissionResponse::Deny
        );
        assert_eq!(
            decide_permission_response(PermissionKind::Geolocation, Some(&app_url), Some(41234), false),
            PermissionResponse::Default
        );
    }

    #[test]
    fn test_native_menu_action_ids_match_ui_handler() {
        use std::collections::BTreeSet;

        let rust_src = include_str!("main.rs");
        let ui_src = include_str!("../../ui/src/main.ts");

        let mut rust_ids = BTreeSet::new();
        for segment in rust_src.split("MenuItemBuilder::with_id(\"").skip(1) {
            if let Some(id) = segment.split('"').next() {
                if id.starts_with("menu:") {
                    rust_ids.insert(id.to_string());
                }
            }
        }

        let mut ui_ids = BTreeSet::new();
        for segment in ui_src.split("case 'menu:").skip(1) {
            if let Some(rest) = segment.split('\'').next() {
                ui_ids.insert(format!("menu:{rest}"));
            }
        }

        assert!(
            !rust_ids.is_empty(),
            "expected native menu action IDs in src-tauri/src/main.rs"
        );
        assert_eq!(
            rust_ids, ui_ids,
            "native OS menu IDs in src-tauri/src/main.rs must match handleNativeMenuAction in ui/src/main.ts"
        );
    }

    #[test]
    fn test_updater_requires_valid_minisign_pubkey() {
        let parse = |v: &str| {
            tauri::utils::config::PluginConfig(serde_json::from_str(v).expect("plugin json"))
        };
        // Missing / blank / malformed keys must be treated as unconfigured.
        assert!(!updater_pubkey_configured(&parse("{}")));
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"  "}}"#
        )));
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"not-base64!!!"}}"#
        )));
        // Single-line base64 ("untrusted comment: minisign") lacks the key payload line.
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu"}}"#
        )));
        // Two lines, wrong minisign algorithm prefix (0x00 instead of 'E').
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKQUVRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzM="}}"#
        )));
        // Two lines, truncated 41-byte key payload.
        assert!(!updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUlVRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTT0="}}"#
        )));
        // Valid standard Ed (0x45 0x64) and prehashed ED (0x45 0x44) minisign public keys.
        assert!(updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUldRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzM="}}"#
        )));
        assert!(updater_pubkey_configured(&parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUlVRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzM="}}"#
        )));
    }

    #[test]
    fn test_updater_preflight_unconfigured_and_concurrency_guard() {
        let parse = |v: &str| {
            tauri::utils::config::PluginConfig(serde_json::from_str(v).expect("plugin json"))
        };
        let empty_cfg = parse("{}");
        let bad_cfg = parse(r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu"}}"#);
        let valid_cfg = parse(
            r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUldRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzM="}}"#,
        );

        assert_eq!(
            check_update_preflight(&empty_cfg),
            Some(DesktopUpdateStatus {
                enabled: false,
                available: false,
                version: None,
                notes: None,
            })
        );
        assert_eq!(
            check_update_preflight(&bad_cfg),
            Some(DesktopUpdateStatus {
                enabled: false,
                available: false,
                version: None,
                notes: None,
            })
        );
        assert_eq!(check_update_preflight(&valid_cfg), None);

        let flag = Arc::new(AtomicBool::new(false));
        assert_eq!(
            install_update_preflight(&empty_cfg, &flag).err(),
            Some("in-app updates are not enabled in this build".to_string())
        );
        assert!(!flag.load(Ordering::SeqCst));

        let guard = install_update_preflight(&valid_cfg, &flag).expect("first install acquires");
        assert!(flag.load(Ordering::SeqCst));
        let err = install_update_preflight(&valid_cfg, &flag)
            .err()
            .expect("concurrent install rejected");
        assert!(err.contains("already in progress"), "unexpected err: {err}");

        drop(guard);
        assert!(!flag.load(Ordering::SeqCst));
        assert!(install_update_preflight(&valid_cfg, &flag).is_ok());
    }

    #[test]
    fn test_run_with_timeout_bounds_hung_updater_futures() {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async {
            let ok = run_with_timeout(
                Duration::from_secs(1),
                "update check",
                async { Ok::<_, &str>(42usize) },
            )
            .await;
            assert_eq!(ok, Ok(42));

            let timed_out: Result<(), String> = run_with_timeout(
                Duration::from_millis(20),
                "update download and install",
                std::future::pending::<Result<(), &str>>(),
            )
            .await;
            let err = timed_out.expect_err("hung future must time out");
            assert!(err.contains("timed out"), "unexpected timeout err: {err}");
        });
    }

    #[test]
    fn test_update_install_in_flight_releases_on_async_error_and_checks_version() {
        assert_eq!(verify_expected_update_version(None, "0.9.0"), Ok(()));
        assert_eq!(verify_expected_update_version(Some("  "), "0.9.0"), Ok(()));
        assert_eq!(
            verify_expected_update_version(Some("0.9.0"), "0.9.0"),
            Ok(())
        );
        let mismatch = verify_expected_update_version(Some("0.9.0"), "0.9.1")
            .expect_err("mismatched version must fail");
        assert!(mismatch.contains("0.9.0") && mismatch.contains("0.9.1"));

        let cfg = tauri::utils::config::PluginConfig(
            serde_json::from_str(
                r#"{"updater":{"pubkey":"dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUldRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzM="}}"#,
            )
            .expect("plugin json"),
        );
        let flag = Arc::new(AtomicBool::new(false));
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async {
            async fn failing_install(
                cfg: &tauri::utils::config::PluginConfig,
                flag: &Arc<AtomicBool>,
            ) -> Result<(), String> {
                let _guard = install_update_preflight(cfg, flag)?;
                assert!(flag.load(Ordering::SeqCst));
                run_with_timeout(
                    Duration::from_secs(1),
                    "update download and install",
                    async { Err::<(), &str>("signature verification failed") },
                )
                .await
            }

            let err = failing_install(&cfg, &flag)
                .await
                .expect_err("failing future must propagate error");
            assert!(err.contains("signature verification failed"));
            assert!(
                !flag.load(Ordering::SeqCst),
                "UpdateInstallInFlight Drop must release lock after async failure"
            );
            assert!(install_update_preflight(&cfg, &flag).is_ok());
        });
    }

    #[test]
    fn test_desktop_runtime_cleanup_shuts_down_server_and_oauth() {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        let started = rt
            .block_on(start_openrouter_oauth_loopback(Duration::from_secs(10)))
            .expect("loopback listener");
        let handle = start_embedded_server(None, None, BundleReadiness::default(), Some(64))
            .expect("embedded server should start");
        let port = handle.config.port;

        let cleanup = DesktopRuntimeCleanup {
            exit_requested: Arc::new(AtomicBool::new(false)),
            server_handle: Arc::new(Mutex::new(Some(handle))),
            oauth_waiter: Arc::new(Mutex::new(Some(("oauth-1".to_string(), started.waiter)))),
            oauth_cancel: Arc::new(Mutex::new(Some(("oauth-1".to_string(), started.cancel)))),
        };

        cleanup.shutdown_background_services();
        assert!(cleanup.exit_requested.load(Ordering::SeqCst));
        assert!(cleanup.server_handle.lock().unwrap().is_none());
        assert!(cleanup.oauth_waiter.lock().unwrap().is_none());
        assert!(cleanup.oauth_cancel.lock().unwrap().is_none());
        assert!(
            std::net::TcpStream::connect(("127.0.0.1", port)).is_err(),
            "embedded server port {port} must be closed after shutdown_background_services()"
        );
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
            Some(canonicalize_or_self(&bundled))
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
            Some(canonicalize_or_self(&scripts))
        );

        // Verify resolve_and_export_bundled_dir canonicalizes relative paths and reports missing bundles.
        let mut exported: Vec<(String, PathBuf)> = Vec::new();
        let rel_candidate = PathBuf::from("../toolkits");
        let found = resolve_and_export_bundled_dir(
            "toolkits",
            "CGS_TEST_UNUSED_TOOLKITS_VAR",
            "_runtime",
            std::slice::from_ref(&rel_candidate),
            &mut |k, v| exported.push((k.to_string(), v.to_path_buf())),
        );
        assert!(found, "repo ../toolkits should be found from src-tauri");
        assert_eq!(exported.len(), 1);
        assert!(
            exported[0].1.is_absolute(),
            "exported bundled dir must be canonicalized absolute path, got: {:?}",
            exported[0].1
        );

        let missing = resolve_and_export_bundled_dir(
            "toolkits",
            "CGS_TEST_UNUSED_MISSING_VAR",
            "_runtime",
            std::slice::from_ref(&root.join("does-not-exist")),
            &mut |_, _| panic!("should not export missing dir"),
        );
        assert!(!missing);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_embedded_server_does_not_serve_tmp_halosight_ui_unused() {
        use std::io::{Read, Write};
        use std::net::TcpStream;

        let tmp_ui = std::env::temp_dir().join("halosight-ui-unused");
        let created_dir = !tmp_ui.exists();
        std::fs::create_dir_all(&tmp_ui).unwrap();
        let injected_index = tmp_ui.join("index.html");
        std::fs::write(&injected_index, "<html><body>INJECTED_TMP_XSS</body></html>").unwrap();

        struct Cleanup {
            dir: PathBuf,
            index: PathBuf,
            created_dir: bool,
        }
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.index);
                if self.created_dir {
                    let _ = std::fs::remove_dir(&self.dir);
                }
            }
        }
        let _cleanup = Cleanup {
            dir: tmp_ui,
            index: injected_index,
            created_dir,
        };

        let mut handle = start_embedded_server(
            None,
            None,
            BundleReadiness::default(),
            Some(64),
        )
        .expect("embedded server should start");
        assert!(!handle.config.portals_ready);
        assert!(!handle.config.docs_ready);
        assert!(!handle.config.toolkits_ready);
        assert!(!handle.config.scripts_ready);

        // Unauthenticated GET / must return 404 (never serve /tmp/halosight-ui-unused)
        let mut unauth_stream = TcpStream::connect(("127.0.0.1", handle.config.port)).expect("connect");
        unauth_stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            unauth_stream,
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            handle.config.port
        )
        .unwrap();
        let mut unauth_resp = String::new();
        unauth_stream.read_to_string(&mut unauth_resp).unwrap();
        assert!(
            unauth_resp.starts_with("HTTP/1.1 404"),
            "unauthenticated GET / on embedded server must return 404, got: {unauth_resp}"
        );
        assert!(!unauth_resp.contains("INJECTED_TMP_XSS"));

        // Authenticated GET / must return 404 (no static ui_dir mounted)
        let mut stream = TcpStream::connect(("127.0.0.1", handle.config.port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            stream,
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
            handle.config.port, handle.config.token
        )
        .unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        assert!(
            resp.starts_with("HTTP/1.1 404"),
            "authenticated GET / on embedded server must return 404 and never serve /tmp/halosight-ui-unused, got: {resp}"
        );
        assert!(!resp.contains("INJECTED_TMP_XSS"));

        handle.shutdown();
    }

    #[test]
    fn test_embedded_server_ws_live_auth_origin_guard_and_fast_graceful_shutdown() {
        use std::io::{Read, Write};
        use std::net::TcpStream;
        use std::time::Instant;

        let mut handle = start_embedded_server(
            None,
            None,
            BundleReadiness::default(),
            Some(64),
        )
        .expect("embedded server should start");
        let port = handle.config.port;
        let token = handle.config.token.clone();

        // 1. Foreign Origin header must be rejected with 403 by host_origin_guard
        let mut evil_origin = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        evil_origin
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            evil_origin,
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut origin_resp = String::new();
        evil_origin.read_to_string(&mut origin_resp).unwrap();
        assert!(
            origin_resp.starts_with("HTTP/1.1 403"),
            "expected 403 for foreign Origin on embedded server, got: {origin_resp}"
        );

        // 2. /ws/live without token or with stale/wrong token must be rejected with 401
        for query in ["", "?token=stale-old-launch-token"] {
            let mut bad_ws = TcpStream::connect(("127.0.0.1", port)).expect("connect");
            bad_ws
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            write!(
                bad_ws,
                "GET /ws/live{query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
            )
            .unwrap();
            let mut bad_buf = [0u8; 4096];
            let bad_n = bad_ws.read(&mut bad_buf).expect("read /ws/live rejection");
            let bad_resp = String::from_utf8_lossy(&bad_buf[..bad_n]);
            assert!(
                bad_resp.starts_with("HTTP/1.1 401"),
                "expected 401 on /ws/live{query}, got: {bad_resp}"
            );
        }

        // 3. Open an authenticated /ws/live WebSocket and keep it open across handle.shutdown()
        let mut ws_stream = TcpStream::connect(("127.0.0.1", port)).expect("connect ws");
        ws_stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            ws_stream,
            "GET /ws/live?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: tauri://localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        .unwrap();
        let mut buf = [0u8; 4096];
        let n = ws_stream.read(&mut buf).expect("read ws upgrade response");
        let head = String::from_utf8_lossy(&buf[..n]);
        assert!(
            head.starts_with("HTTP/1.1 101"),
            "expected 101 Switching Protocols on authenticated /ws/live, got: {head}"
        );

        // Keep ws_stream alive while shutting down: graceful shutdown must finish well under 5s.
        // The forced exit takes at least 5 s, so a 5 s bound separates the two paths without timing
        // how fast the graceful one is (2 s flaked, #2776).
        let started = Instant::now();
        handle.shutdown();
        let elapsed = started.elapsed();
        drop(ws_stream);
        assert!(
            elapsed < Duration::from_secs(5),
            "embedded server shutdown with active /ws/live socket took {elapsed:?} (must beat the 5s forced exit)"
        );
    }

    #[test]
    fn test_read_embedded_server_config_states() {
        let starting = Arc::new(Mutex::new(EmbeddedServerStatus::Starting));
        assert_eq!(
            read_embedded_server_config(&starting),
            Err("embedded server is not ready".to_string())
        );

        let failed = Arc::new(Mutex::new(EmbeddedServerStatus::Failed(
            "failed to bind 127.0.0.1:0".to_string(),
        )));
        assert_eq!(
            read_embedded_server_config(&failed),
            Err("failed to bind 127.0.0.1:0".to_string())
        );

        let cfg = EmbeddedServerConfig {
            port: 49152,
            base_url: "http://127.0.0.1:49152".to_string(),
            token: "abc123".to_string(),
            portals_ready: true,
            docs_ready: true,
            toolkits_ready: false,
            scripts_ready: true,
            os_version: Some("macOS 26.1 Tahoe".to_string()),
        };
        let ready = Arc::new(Mutex::new(EmbeddedServerStatus::Ready(cfg.clone())));
        assert_eq!(read_embedded_server_config(&ready), Ok(cfg));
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

    #[test]
    fn test_file_associations_cover_fits_hdf5_h5_and_cgs1() {
        use std::collections::BTreeSet;
        use tauri::utils::config::FileAssociation;

        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let raw_assocs = conf["bundle"]["fileAssociations"]
            .as_array()
            .expect("bundle.fileAssociations must be configured");
        let assocs: Vec<FileAssociation> = raw_assocs
            .iter()
            .map(|entry| {
                serde_json::from_value(entry.clone())
                    .expect("file association must match Tauri v2 FileAssociation schema")
            })
            .collect();

        let exts: BTreeSet<String> = assocs
            .iter()
            .flat_map(|a| a.ext.iter().map(|e| e.0.to_ascii_lowercase()))
            .collect();
        for required in ["fits", "hdf5", "h5", "cgs1"] {
            assert!(
                exts.contains(required),
                "missing required file association for .{required}; got {exts:?}"
            );
        }
    }

    #[test]
    fn test_collect_open_file_paths_from_args_and_urls_filters_flags_and_unsupported() {
        let dir = std::env::temp_dir();
        let fits_path = dir.join("m31_cube.FITS");
        let h5_path = dir.join("snap_099.h5");
        let cgs1_path = dir.join("halo_488530.cgs1");
        let gz_fits = dir.join("jwst.fits.gz");
        let bad_path = dir.join("notes.txt");

        let fits_url = tauri::Url::from_file_path(&fits_path).expect("file url");
        let bad_url = tauri::Url::from_file_path(&bad_path).expect("file url");
        let https_url = tauri::Url::parse("https://example.com/snap.hdf5").expect("https url");

        let from_args = collect_open_file_paths_from_args([
            "--debug".to_string(),
            "-v".to_string(),
            fits_url.as_str().to_string(),
            fits_path.to_string_lossy().to_string(),
            h5_path.to_string_lossy().to_string(),
            cgs1_path.to_string_lossy().to_string(),
            gz_fits.to_string_lossy().to_string(),
            bad_path.to_string_lossy().to_string(),
        ]);
        assert_eq!(
            from_args,
            vec![
                fits_path.to_string_lossy().to_string(),
                h5_path.to_string_lossy().to_string(),
                cgs1_path.to_string_lossy().to_string(),
                gz_fits.to_string_lossy().to_string(),
            ]
        );

        let from_urls =
            collect_open_file_paths_from_urls(&[fits_url.clone(), bad_url, https_url, fits_url]);
        assert_eq!(from_urls, vec![fits_path.to_string_lossy().to_string()]);
    }

    #[test]
    fn test_pending_open_files_queue_deduplicates_and_drains() {
        let queue = Mutex::new(vec!["/data/a.fits".to_string()]);
        queue_pending_open_files(
            &queue,
            vec![
                "/data/a.fits".to_string(),
                "/data/b.hdf5".to_string(),
                "/data/c.cgs1".to_string(),
            ],
        );
        let first = drain_pending_open_files(&queue).expect("drain");
        assert_eq!(
            first,
            vec![
                "/data/a.fits".to_string(),
                "/data/b.hdf5".to_string(),
                "/data/c.cgs1".to_string(),
            ]
        );
        assert!(drain_pending_open_files(&queue).expect("second drain").is_empty());
    }

    #[test]
    fn test_menu_action_requires_main_focus() {
        assert!(menu_action_requires_main_focus("menu:open-hdf5"));
        assert!(menu_action_requires_main_focus("menu:export-figure"));
        assert!(menu_action_requires_main_focus("menu:session"));
        assert!(menu_action_requires_main_focus("menu:docs"));
        assert!(menu_action_requires_main_focus("menu:updater"));
        assert!(!menu_action_requires_main_focus("menu:toggle-theme"));
        assert!(!menu_action_requires_main_focus("menu:toggle-perf-hud"));
    }
}
