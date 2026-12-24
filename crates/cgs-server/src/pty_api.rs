//! Real PTY shell over WebSocket: `GET /api/terminal/pty?cols=&rows=`.
//!
//! The command workbench in `terminal_api.rs` runs each command as its own piped child, so
//! programs that need a TTY (`python`, `less`, `vim`, `htop`, `git` prompts) cannot work there.
//! This endpoint gives the workbench a login-free interactive shell on a pseudo-terminal via
//! `portable-pty`, drawn by xterm.js in the UI.
//!
//! Same gates as the command workbench: `CGS_ENABLE_LOCAL_TERMINAL=1`, loopback bind, and the
//! server-wide auth token middleware (browsers pass `?token=`, since a WebSocket cannot carry an
//! `Authorization` header). The global host/origin guard rejects cross-site WebSocket handshakes.
//! The shell starts in the terminal default cwd, but it is a real shell: it can `cd` anywhere the
//! server user can. Secret-looking environment variables are removed from the child.
//!
//! Protocol: server to client frames are binary PTY output. Client to server frames are either
//! binary (raw input bytes) or JSON text: `{"t":"i","d":"<input>"}` or `{"t":"r","c":<cols>,"r":<rows>}`.

use crate::terminal_api::{should_redact_env_key, ActivatedPythonEnv, ENABLE_LOCAL_TERMINAL_ENV};
use crate::AppState;
use axum::{
    extract::{
        ws::{rejection::WebSocketUpgradeRejection, Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use serde_json::json;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Maximum concurrent PTY shells.
pub const MAX_PTY_SESSIONS: usize = 8;
/// Maximum accepted size of one client frame (64 KiB).
const MAX_PTY_FRAME_BYTES: usize = 64 * 1024;

static ACTIVE_PTYS: AtomicUsize = AtomicUsize::new(0);

/// Slot in a PTY cap counter, released on drop.
pub struct PtySlot(&'static AtomicUsize);

impl PtySlot {
    pub fn try_acquire(counter: &'static AtomicUsize) -> Option<Self> {
        let mut cur = counter.load(Ordering::Acquire);
        loop {
            if cur >= MAX_PTY_SESSIONS {
                return None;
            }
            match counter.compare_exchange_weak(
                cur,
                cur + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Self(counter)),
                Err(actual) => cur = actual,
            }
        }
    }
}

impl Drop for PtySlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// A running shell on a pseudo-terminal. Dropping it kills the shell's process group (Unix)
/// or Job Object process tree (Windows ConPTY).
pub struct PtyShell {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    #[cfg(windows)]
    job_guard: crate::security::ChildProcessGroupGuard,
}

impl PtyShell {
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(pty_size(cols, rows))
            .map_err(|e| e.to_string())
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.process_id()
    }
}

impl Drop for PtyShell {
    fn drop(&mut self) {
        // portable-pty runs `setsid()` in the child, so the shell pid is also its process group id.
        #[cfg(unix)]
        if let Some(pid) = self.child.process_id() {
            hangup_then_kill_group(pid);
        }
        #[cfg(windows)]
        self.job_guard.kill_now();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Kill everything in the shell's session. Job control puts each background job in its own
/// process group, so killing only the shell's group would leave `cmd &` jobs running. Processes
/// that started their own session (`setsid`, tmux, screen) are left alone, as in a real terminal.
#[cfg(unix)]
fn hangup_then_kill_group(pid: u32) {
    extern "C" {
        fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
    }
    let Ok(sid) = i32::try_from(pid) else { return };
    // `sid > 1` keeps `-sid` away from 0 and -1 (own group / every process).
    if sid <= 1 {
        return;
    }
    // SAFETY: POSIX kill on the shell's own process group (SIGHUP, as a closing terminal sends).
    unsafe { kill(-sid, 1) };
    let Ok(mut sys) = sysinfo::System::new() else {
        return;
    };
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    for (member, proc_) in sys.processes() {
        if proc_.session_id() == Some(sysinfo::Pid::from_u32(pid)) {
            if let Ok(m) = i32::try_from(member.as_u32()) {
                if m > 1 {
                    // SAFETY: SIGKILL to a single pid that belongs to the shell's session.
                    unsafe { kill(m, 9) };
                }
            }
        }
    }
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 500),
        cols: cols.clamp(10, 1000),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Build the shell command: inherited environment minus secrets, TERM for xterm.js, and the
/// configured Python environment first on PATH (same activation as the command workbench).
pub fn build_shell_command(shell: &str, cwd: &Path, py_env: Option<&ActivatedPythonEnv>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    cmd.cwd(cwd);
    for (key, _) in std::env::vars_os() {
        if key.to_str().is_none_or(should_redact_env_key) {
            cmd.env_remove(&key);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if let Some(env) = py_env {
        let mut paths = vec![env.bin_dir.clone()];
        if let Some(existing) = std::env::var_os("PATH") {
            paths.extend(std::env::split_paths(&existing));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
        if env.kind == "conda" {
            cmd.env("CONDA_PREFIX", &env.prefix);
            cmd.env("CONDA_DEFAULT_ENV", &env.name);
        } else {
            cmd.env("VIRTUAL_ENV", &env.prefix);
        }
    }
    cmd
}

/// Spawn `cmd` on a new pseudo-terminal. Returns the shell and a blocking output reader.
pub fn spawn_pty(cmd: CommandBuilder, cols: u16, rows: u16) -> Result<(PtyShell, Box<dyn Read + Send>), String> {
    let pair = native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(|e| format!("Could not open a pseudo-terminal: {e}"))?;
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Could not start the shell: {e}"))?;
    // Drop our copy of the slave so the reader sees EOF once the shell exits.
    drop(pair.slave);
    #[cfg(windows)]
    let job_guard = crate::security::ChildProcessGroupGuard::new(child.process_id());
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Could not read the pseudo-terminal: {e}"))?;
    Ok((
        PtyShell {
            master: pair.master,
            child,
            #[cfg(windows)]
            job_guard,
        },
        reader,
    ))
}

#[derive(Debug, Deserialize, Default)]
pub struct PtyQuery {
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t")]
enum ClientFrame {
    #[serde(rename = "i")]
    Input { d: String },
    #[serde(rename = "r")]
    Resize { c: u16, r: u16 },
}

/// `GET /api/terminal/pty` (WebSocket upgrade).
pub async fn pty_ws_handler(
    State(state): State<AppState>,
    Query(query): Query<PtyQuery>,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    if let Err(reason) = state.terminal.execution_policy(&state.notebook.bind_addr()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": reason,
                "enabled": false,
                "opt_in_env": format!("{ENABLE_LOCAL_TERMINAL_ENV}=1"),
            })),
        )
            .into_response();
    }
    let ws = match ws {
        Ok(ws) => ws,
        Err(rejection) => return rejection.into_response(),
    };
    let Some(slot) = PtySlot::try_acquire(&ACTIVE_PTYS) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": format!("At most {MAX_PTY_SESSIONS} shells can run at once.") })),
        )
            .into_response();
    };
    let (shell_path, home) = state.terminal.pty_shell();
    let mut cmd = build_shell_command(
        &shell_path,
        &state.terminal.default_cwd(),
        state.terminal.resolve_python_env(None).as_ref(),
    );
    if let Some(home) = home {
        cmd.env("HOME", home);
        cmd.env_remove("ENV"); // an interactive `sh` runs this file
    }
    let (shell, reader) = match spawn_pty(cmd, query.cols.unwrap_or(80), query.rows.unwrap_or(24)) {
        Ok(v) => v,
        Err(err) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": err }))).into_response()
        }
    };
    let shutdown_rx = state.subscribe_shutdown();
    ws.max_message_size(MAX_PTY_FRAME_BYTES)
        .max_frame_size(MAX_PTY_FRAME_BYTES)
        .on_upgrade(move |socket| run_pty_socket(socket, shell, reader, slot, shutdown_rx))
}

/// Maximum queued stdin frames buffered between the WebSocket and PTY writer thread.
pub const PTY_INPUT_QUEUE_CAP: usize = 64;

#[cfg(all(test, unix))]
fn enqueue_pty_input(
    tx: &std::sync::mpsc::SyncSender<Vec<u8>>,
    bytes: Vec<u8>,
) -> Result<(), std::sync::mpsc::TrySendError<Vec<u8>>> {
    tx.try_send(bytes)
}

/// Forward a stdin frame into the bounded PTY writer channel, applying WebSocket backpressure
/// (stopping further `socket.recv()` reads) while continuing to drain PTY output and honoring shutdown.
async fn send_pty_input_with_backpressure(
    in_tx: &tokio::sync::mpsc::Sender<Vec<u8>>,
    mut bytes: Vec<u8>,
    out_rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    socket: &mut WebSocket,
    shutdown_rx: &mut tokio::sync::watch::Receiver<bool>,
) -> bool {
    loop {
        match in_tx.try_send(bytes) {
            Ok(()) => return true,
            Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) => return false,
            Err(tokio::sync::mpsc::error::TrySendError::Full(returned)) => {
                bytes = returned;
                tokio::select! {
                    biased;
                    _ = AppState::wait_for_shutdown(shutdown_rx) => {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_millis(250),
                            socket.send(Message::Close(None)),
                        )
                        .await;
                        return false;
                    }
                    out = out_rx.recv() => match out {
                        Some(out_bytes) => {
                            if socket.send(Message::Binary(out_bytes.into())).await.is_err() {
                                return false;
                            }
                        }
                        None => {
                            let _ = socket.send(Message::Close(None)).await;
                            return false;
                        }
                    },
                    permit = in_tx.reserve() => match permit {
                        Ok(permit) => {
                            permit.send(bytes);
                            return true;
                        }
                        Err(_) => return false,
                    }
                }
            }
        }
    }
}

async fn run_pty_socket(
    mut socket: WebSocket,
    shell: PtyShell,
    mut reader: Box<dyn Read + Send>,
    _slot: PtySlot,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
) {
    if *shutdown_rx.borrow() {
        let _ = tokio::task::spawn_blocking(move || drop(shell)).await;
        return;
    }
    let writer = match shell.master.take_writer() {
        Ok(w) => w,
        Err(_) => return,
    };
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out_tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    // PTY writes can block while the shell is not reading; keep them off the async runtime
    // with a bounded queue so WebSocket backpressure pauses reads without dropping keystrokes.
    let (in_tx, mut in_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(PTY_INPUT_QUEUE_CAP);
    let writer = Arc::new(std::sync::Mutex::new(writer));
    std::thread::spawn(move || {
        while let Some(bytes) = in_rx.blocking_recv() {
            let Ok(mut w) = writer.lock() else { break };
            if w.write_all(&bytes).and_then(|_| w.flush()).is_err() {
                break;
            }
        }
    });

    loop {
        tokio::select! {
            _ = AppState::wait_for_shutdown(&mut shutdown_rx) => {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_millis(250),
                    socket.send(Message::Close(None)),
                )
                .await;
                break;
            }
            out = out_rx.recv() => match out {
                Some(bytes) => {
                    if socket.send(Message::Binary(bytes.into())).await.is_err() {
                        break;
                    }
                }
                None => {
                    // The shell exited.
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Binary(bytes))) => {
                    if !send_pty_input_with_backpressure(
                        &in_tx,
                        bytes.to_vec(),
                        &mut out_rx,
                        &mut socket,
                        &mut shutdown_rx,
                    ).await {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<ClientFrame>(text.as_str()) {
                    Ok(ClientFrame::Input { d }) => {
                        if !send_pty_input_with_backpressure(
                            &in_tx,
                            d.into_bytes(),
                            &mut out_rx,
                            &mut socket,
                            &mut shutdown_rx,
                        ).await {
                            break;
                        }
                    }
                    Ok(ClientFrame::Resize { c, r }) => {
                        let _ = shell.resize(c, r);
                    }
                    Err(_) => {}
                },
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                Some(Ok(_)) => {}
            },
        }
    }
    drop(in_tx);
    // Dropping kills the session and reaps the shell; both block briefly.
    let _ = tokio::task::spawn_blocking(move || drop(shell)).await;
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn read_until(reader: &mut Box<dyn Read + Send>, done: impl Fn(&str) -> bool) -> String {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut owned: Box<dyn Read + Send> = std::mem::replace(reader, Box::new(std::io::empty()));
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = owned.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let deadline = Instant::now() + Duration::from_secs(60);
        let mut seen = String::new();
        while Instant::now() < deadline {
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) {
                seen.push_str(&String::from_utf8_lossy(&chunk));
                if done(&seen) {
                    break;
                }
            }
        }
        seen
    }

    fn pid_alive(pid: u32) -> bool {
        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        unsafe { kill(pid as i32, 0) == 0 }
    }

    #[test]
    fn shell_runs_on_a_tty_resizes_and_is_killed_with_its_group_on_drop() {
        let dir = crate::test_temp::unique_test_dir("cgs-pty");
        std::fs::create_dir_all(&dir).unwrap();
        let cmd = build_shell_command("/bin/sh", &dir, None);
        let (shell, mut reader) = spawn_pty(cmd, 80, 24).unwrap();
        shell.resize(123, 41).unwrap();
        let mut writer = shell.master.take_writer().unwrap();
        // A background job in the shell's group must also die when the shell is dropped.
        writer
            .write_all(b"test -t 0 && echo TTY_$((6*7)); stty size; pwd; sleep 300 & echo BG_$!\n")
            .unwrap();
        writer.flush().unwrap();
        let out = read_until(&mut reader, |o| {
            o.contains("TTY_42")
                && o.contains("41 123")
                && o.split("BG_").skip(1).any(|s| s.starts_with(|c: char| c.is_ascii_digit()))
        });
        assert!(out.contains("TTY_42"), "stdin is not a tty: {out}");
        assert!(out.contains("41 123"), "resize not applied: {out}");
        let canon = std::fs::canonicalize(&dir).unwrap();
        assert!(out.contains(canon.to_str().unwrap()), "wrong cwd: {out}");
        // The tty echoes the typed line ("BG_$!") before the shell prints the real pid.
        let bg_pid: u32 = out
            .split("BG_")
            .skip(1)
            .find_map(|s| s.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok())
            .expect("background pid");
        let shell_pid = shell.pid().unwrap();
        assert!(pid_alive(bg_pid));
        drop(shell);
        let deadline = Instant::now() + Duration::from_secs(60);
        while (pid_alive(bg_pid) || pid_alive(shell_pid)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!pid_alive(shell_pid), "shell survived drop");
        assert!(!pid_alive(bg_pid), "background job survived drop");
    }

    #[test]
    fn shell_environment_drops_secrets_and_activates_python_env() {
        // Unique name so no other test reads or writes it.
        std::env::set_var("CGS_PTY_TEST_ONLY_API_KEY", "do-not-leak");
        let env = ActivatedPythonEnv {
            prefix: "/opt/venv".into(),
            bin_dir: "/opt/venv/bin".into(),
            name: "venv".into(),
            kind: "venv",
        };
        let cmd = build_shell_command("/bin/sh", Path::new("/"), Some(&env));
        assert!(cmd.get_env("CGS_PTY_TEST_ONLY_API_KEY").is_none());
        assert_eq!(cmd.get_env("TERM").and_then(|v| v.to_str()), Some("xterm-256color"));
        assert_eq!(cmd.get_env("VIRTUAL_ENV").and_then(|v| v.to_str()), Some("/opt/venv"));
        assert!(cmd
            .get_env("PATH")
            .and_then(|v| v.to_str())
            .is_some_and(|p| p.starts_with("/opt/venv/bin")));
        std::env::remove_var("CGS_PTY_TEST_ONLY_API_KEY");
    }

    #[test]
    fn slot_cap_is_enforced_and_released() {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let slots: Vec<_> = std::iter::from_fn(|| PtySlot::try_acquire(&COUNTER))
            .take(MAX_PTY_SESSIONS + 1)
            .collect();
        assert_eq!(slots.len(), MAX_PTY_SESSIONS);
        assert!(PtySlot::try_acquire(&COUNTER).is_none());
        drop(slots);
        assert_eq!(COUNTER.load(Ordering::Acquire), 0);
        assert!(PtySlot::try_acquire(&COUNTER).is_some());
    }

    async fn status_of(state: AppState, uri: &str) -> StatusCode {
        use tower::ServiceExt;
        crate::build_router(state)
            .oneshot(
                axum::http::Request::builder()
                    .uri(uri)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
    }

    #[test]
    fn without_the_test_override_the_pty_runs_the_users_shell_and_home() {
        let terminal = crate::terminal_api::TerminalState::new();
        assert_eq!(terminal.pty_shell(), (crate::terminal_api::resolve_shell(), None));
    }

    fn app_state() -> AppState {
        let tmp = crate::test_temp::unique_test_dir("cgs-pty-router");
        let home = tmp.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let mut state = AppState::new(tmp.join("ui-nonexistent"), tmp.join("cache"));
        state.terminal = crate::terminal_api::TerminalState::new().with_shell_home_override(home);
        state
    }

    #[tokio::test]
    async fn pty_route_keeps_the_terminal_gates() {
        let disabled = app_state().with_terminal_enabled(false);
        assert_eq!(status_of(disabled, "/api/terminal/pty").await, StatusCode::FORBIDDEN);

        let remote = app_state().with_terminal_enabled(true);
        remote.notebook.set_bind_addr("0.0.0.0:8790");
        assert_eq!(status_of(remote, "/api/terminal/pty").await, StatusCode::FORBIDDEN);

        let authed = app_state().with_terminal_enabled(true).with_auth_token("pty-secret");
        assert_eq!(status_of(authed, "/api/terminal/pty").await, StatusCode::UNAUTHORIZED);

        // Enabled but not a WebSocket handshake: rejected before any shell is spawned.
        let plain = app_state().with_terminal_enabled(true);
        assert!(status_of(plain, "/api/terminal/pty").await.is_client_error());
    }

    #[tokio::test]
    async fn websocket_round_trips_input_and_resize_with_query_token() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as WsMsg;

        let state = app_state().with_terminal_enabled(true).with_auth_token("pty-secret");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, crate::build_router(state)).await;
        });

        let bad = tokio_tungstenite::connect_async(format!("ws://{addr}/api/terminal/pty?token=wrong")).await;
        assert!(bad.is_err(), "wrong token must not open a shell");

        let (mut ws, _) = tokio_tungstenite::connect_async(format!(
            "ws://{addr}/api/terminal/pty?token=pty-secret&cols=90&rows=30"
        ))
        .await
        .unwrap();
        ws.send(WsMsg::Text(r#"{"t":"r","c":111,"r":33}"#.into())).await.unwrap();
        ws.send(WsMsg::Text(
            r#"{"t":"i","d":"stty size; test -t 1 && echo OUT_$((40+2))\n"}"#.into(),
        ))
        .await
        .unwrap();
        let mut seen = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
        while !(seen.contains("33 111") && seen.contains("OUT_42")) {
            match tokio::time::timeout_at(deadline, ws.next()).await {
                Ok(Some(Ok(WsMsg::Binary(b)))) => seen.push_str(&String::from_utf8_lossy(&b)),
                Ok(Some(Ok(_))) => {}
                other => panic!("stream ended early ({other:?}); output so far: {seen}"),
            }
        }
        // `exit` closes the socket from the server side.
        ws.send(WsMsg::Text(r#"{"t":"i","d":"exit\n"}"#.into())).await.unwrap();
        let closed = tokio::time::timeout(Duration::from_secs(120), async {
            while let Some(msg) = ws.next().await {
                if matches!(msg, Ok(WsMsg::Close(_)) | Err(_)) {
                    break;
                }
            }
        })
        .await;
        assert!(closed.is_ok(), "socket did not close after exit");
        server.abort();
    }

    #[test]
    fn pty_input_queue_enforces_backpressure_at_cap() {
        let (tx, _rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(PTY_INPUT_QUEUE_CAP);
        for i in 0..PTY_INPUT_QUEUE_CAP {
            assert!(
                enqueue_pty_input(&tx, vec![i as u8]).is_ok(),
                "enqueue {i} below cap should succeed"
            );
        }
        let overflow = enqueue_pty_input(&tx, vec![0xff]);
        assert!(
            matches!(overflow, Err(std::sync::mpsc::TrySendError::Full(_))),
            "enqueue beyond PTY_INPUT_QUEUE_CAP must fail with TrySendError::Full, got {overflow:?}"
        );
    }

    #[tokio::test]
    async fn pty_websocket_delivers_burst_input_above_queue_cap_without_drops() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as WsMsg;

        let state = app_state().with_terminal_enabled(true).with_auth_token("pty-burst");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, crate::build_router(state)).await;
        });

        let (mut ws, _) = tokio_tungstenite::connect_async(format!(
            "ws://{addr}/api/terminal/pty?token=pty-burst&cols=120&rows=30"
        ))
        .await
        .unwrap();

        // Send > PTY_INPUT_QUEUE_CAP (64) distinct frames in a burst; none may be silently dropped.
        let frame_count = PTY_INPUT_QUEUE_CAP + 24;
        // The tty echoes typed bytes only while the shell is not in raw line-edit mode, so the
        // echo of the burst can arrive before (or without) the reader consuming it. Count a frame
        // as delivered only when the reader prints it back with a prefix the echo cannot contain.
        ws.send(WsMsg::Text(
            r#"{"t":"i","d":"awk '{ print \"GOT_\" $0; fflush() }'\n"}"#.into(),
        ))
        .await
        .unwrap();
        for idx in 0..frame_count {
            let payload = json!({ "t": "i", "d": format!("F_{idx:03}\n") }).to_string();
            ws.send(WsMsg::Text(payload.into())).await.unwrap();
        }
        ws.send(WsMsg::Text(r#"{"t":"i","d":"BURST_DONE\n"}"#.into()))
            .await
            .unwrap();

        let mut seen = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
        while !seen.contains("GOT_BURST_DONE") {
            match tokio::time::timeout_at(deadline, ws.next()).await {
                Ok(Some(Ok(WsMsg::Binary(b)))) => seen.push_str(&String::from_utf8_lossy(&b)),
                Ok(Some(Ok(_))) => {}
                other => panic!("stream ended early ({other:?}); seen len={}", seen.len()),
            }
        }
        for idx in 0..frame_count {
            let marker = format!("GOT_F_{idx:03}");
            assert!(
                seen.contains(&marker),
                "frame {marker} was dropped under burst load above PTY_INPUT_QUEUE_CAP"
            );
        }

        // Ctrl+D exits awk, then exit closes shell cleanly.
        ws.send(WsMsg::Text(r#"{"t":"i","d":"\u0004exit\n"}"#.into()))
            .await
            .unwrap();
        let _ = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(msg) = ws.next().await {
                if matches!(msg, Ok(WsMsg::Close(_)) | Err(_)) {
                    break;
                }
            }
        })
        .await;
        server.abort();
    }
}
