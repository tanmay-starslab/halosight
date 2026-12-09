//! Deadlock-free, timeout-enforced, memory-bounded subprocess runner for toolkit probes
//! and local Python bridge invocations.
//!
//! Spawns dedicated reader threads for stdout (and optionally stderr) *before* polling
//! `Child::try_wait`, ensuring a child process that writes more than the OS pipe buffer
//! (~64 KiB) can never deadlock, while capping buffered RAM strictly at `max_*_bytes`.

use std::io::{self, Read};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

/// Default stdout cap for toolkit status probes (64 KiB).
pub const DEFAULT_PROBE_MAX_STDOUT_BYTES: usize = 64 * 1024;
/// Default stderr cap when a probe inspects stderr (16 KiB).
pub const DEFAULT_PROBE_MAX_STDERR_BYTES: usize = 16 * 1024;

/// Output returned by a completed bounded subprocess invocation.
#[derive(Debug)]
pub struct BoundedProbeOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr: Vec<u8>,
    pub stderr_truncated: bool,
}

/// Errors returned by [`run_bounded_command_until`] / [`run_bounded_command_timeout`].
#[derive(Debug)]
pub enum BoundedProbeError {
    Spawn(io::Error),
    Io(io::Error),
    Timeout,
}

#[cfg(unix)]
fn terminate_process_group(pgid: u32) {
    // POSIX `kill(-pgid, SIGKILL)`: signals every process in the child's isolated
    // process group (created via `CommandExt::process_group(0)`), closing any
    // stdout/stderr pipe descriptors inherited by descendants.
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    const SIGKILL: i32 = 9;
    if let Ok(pgid_i32) = i32::try_from(pgid) {
        if pgid_i32 > 1 {
            // SAFETY: Calling POSIX `kill` with a negative process-group ID (`-pgid`)
            // and `SIGKILL` (9) for a process group we spawned via `process_group(0)`
            // has no memory-safety invariants and cannot affect PID 0 or 1 (`pgid_i32 > 1`).
            unsafe {
                let _ = kill(-pgid_i32, SIGKILL);
            }
        }
    }
}

#[cfg(not(unix))]
fn terminate_process_group(_pgid: u32) {}

type PipeDrainResult = io::Result<(Vec<u8>, bool)>;
type PipeDrainReceiver = mpsc::Receiver<PipeDrainResult>;

/// Initial capture-buffer reservation: covers typical probe output (version strings,
/// small JSON payloads) in one allocation without eagerly reserving the full cap.
const DRAIN_INITIAL_CAPACITY: usize = 8192;

/// Synchronously drain `pipe` to EOF, retaining at most `limit` bytes.
///
/// The capture buffer is reserved up front (`min(limit, 8 KiB)`) and, once the cap is
/// reached, further reads skip all `remaining`/`min` bookkeeping and simply discard data
/// (the pipe must still be drained so the child never blocks on a full pipe).
fn drain_reader_bounded<R: Read>(pipe: &mut R, limit: usize) -> PipeDrainResult {
    let mut buf = Vec::with_capacity(limit.min(DRAIN_INITIAL_CAPACITY));
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match pipe.read(&mut chunk) {
            Ok(0) => return Ok((buf, truncated)),
            Ok(n) => {
                if truncated {
                    continue;
                }
                let remaining = limit - buf.len();
                if n <= remaining {
                    buf.extend_from_slice(&chunk[..n]);
                } else {
                    buf.extend_from_slice(&chunk[..remaining]);
                    truncated = true;
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

fn drain_pipe_bounded<R: Read + Send + 'static>(
    mut pipe: R,
    limit: usize,
) -> PipeDrainReceiver {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let res = drain_reader_bounded(&mut pipe, limit);
        let _ = tx.send(res);
    });
    rx
}

fn recv_pipe_until(
    rx: Option<PipeDrainReceiver>,
    deadline: Instant,
    stream_name: &str,
) -> Result<(Vec<u8>, bool), BoundedProbeError> {
    let Some(rx) = rx else {
        return Ok((Vec::new(), false));
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(remaining) {
        Ok(Ok(pair)) => Ok(pair),
        Ok(Err(e)) => Err(BoundedProbeError::Io(e)),
        Err(mpsc::RecvTimeoutError::Timeout) => Err(BoundedProbeError::Timeout),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(BoundedProbeError::Io(io::Error::other(
            format!("{stream_name} reader thread terminated unexpectedly"),
        ))),
    }
}

/// Execute `cmd` with a hard wall-clock `deadline`, concurrently draining stdout/stderr
/// up to `max_stdout_bytes` / `max_stderr_bytes`.
///
/// Passing `0` for `max_stdout_bytes` or `max_stderr_bytes` redirects that stream to
/// `Stdio::null()`. Always closes stdin (`Stdio::null()`). Kills and reaps the child
/// process (and its process group on Unix) if `deadline` expires, including when a
/// descendant process keeps stdout/stderr open after the direct child exits.
pub fn run_bounded_command_until(
    cmd: &mut Command,
    deadline: Instant,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedProbeOutput, BoundedProbeError> {
    run_bounded_command_until_with_stdin(cmd, None, deadline, max_stdout_bytes, max_stderr_bytes)
}

/// Spawn `cmd` with optional `stdin_bytes` piped asynchronously, draining stdout/stderr
/// up to bounded limits and enforcing `deadline`.
pub fn run_bounded_command_until_with_stdin(
    cmd: &mut Command,
    stdin_bytes: Option<Vec<u8>>,
    deadline: Instant,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedProbeOutput, BoundedProbeError> {
    use std::io::Write;

    if Instant::now() >= deadline {
        return Err(BoundedProbeError::Timeout);
    }

    let capture_stdout = max_stdout_bytes > 0;
    let capture_stderr = max_stderr_bytes > 0;
    let has_stdin = stdin_bytes.is_some();

    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd
        .stdin(if has_stdin {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(if capture_stdout {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(if capture_stderr {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(BoundedProbeError::Spawn)?;

    if let (Some(bytes), Some(mut stdin_pipe)) = (stdin_bytes, child.stdin.take()) {
        thread::spawn(move || {
            let _ = stdin_pipe.write_all(&bytes);
            let _ = stdin_pipe.flush();
            // Dropping `stdin_pipe` closes EOF cleanly for the child process.
        });
    }

    let child_pgid = child.id();

    let stdout_rx = if capture_stdout {
        child
            .stdout
            .take()
            .map(|p| drain_pipe_bounded(p, max_stdout_bytes))
    } else {
        None
    };
    let stderr_rx = if capture_stderr {
        child
            .stderr
            .take()
            .map(|p| drain_pipe_bounded(p, max_stderr_bytes))
    } else {
        None
    };

    const POLL_STEP: Duration = Duration::from_millis(15);
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    terminate_process_group(child_pgid);
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(BoundedProbeError::Timeout);
                }
                let sleep_for = deadline.saturating_duration_since(now).min(POLL_STEP);
                if !sleep_for.is_zero() {
                    thread::sleep(sleep_for);
                }
            }
            Err(e) => {
                terminate_process_group(child_pgid);
                let _ = child.kill();
                let _ = child.wait();
                return Err(BoundedProbeError::Io(e));
            }
        }
    };

    let (stdout, stdout_truncated) = match recv_pipe_until(stdout_rx, deadline, "stdout") {
        Ok(pair) => pair,
        Err(err) => {
            terminate_process_group(child_pgid);
            return Err(err);
        }
    };

    let (stderr, stderr_truncated) = match recv_pipe_until(stderr_rx, deadline, "stderr") {
        Ok(pair) => pair,
        Err(err) => {
            terminate_process_group(child_pgid);
            return Err(err);
        }
    };

    Ok(BoundedProbeOutput {
        status,
        stdout,
        stdout_truncated,
        stderr,
        stderr_truncated,
    })
}

/// Convenience wrapper around [`run_bounded_command_until`] using a relative `timeout`.
pub fn run_bounded_command_timeout(
    cmd: &mut Command,
    timeout: Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedProbeOutput, BoundedProbeError> {
    if timeout.is_zero() {
        return Err(BoundedProbeError::Timeout);
    }
    run_bounded_command_until(
        cmd,
        Instant::now() + timeout,
        max_stdout_bytes,
        max_stderr_bytes,
    )
}

/// Convenience wrapper around [`run_bounded_command_until_with_stdin`] using a relative `timeout`.
pub fn run_bounded_command_with_stdin_timeout(
    cmd: &mut Command,
    stdin_bytes: Vec<u8>,
    timeout: Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedProbeOutput, BoundedProbeError> {
    if timeout.is_zero() {
        return Err(BoundedProbeError::Timeout);
    }
    run_bounded_command_until_with_stdin(
        cmd,
        Some(stdin_bytes),
        Instant::now() + timeout,
        max_stdout_bytes,
        max_stderr_bytes,
    )
}

/// Ordered candidate Python interpreters: explicit `preferred_python` (e.g. a managed `uv` env,
/// marked `isolate = true`), then `CGS_PYTHON`, `CGS_PYTHON_ENV`, `VIRTUAL_ENV`, `CONDA_PREFIX`,
/// and finally `python3` / `python` on `PATH`.
pub fn resolve_python_candidates(preferred_python: Option<&str>) -> Vec<(String, bool)> {
    let mut candidates: Vec<(String, bool)> = Vec::new();
    let mut push_unique = |path: String, isolate: bool| {
        if !path.is_empty() && !candidates.iter().any(|(existing, _)| existing == &path) {
            candidates.push((path, isolate));
        }
    };

    if let Some(pref) = preferred_python.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(pref.to_string(), true);
    }
    if let Ok(cgs_py) = std::env::var("CGS_PYTHON") {
        let trimmed = cgs_py.trim();
        if !trimmed.is_empty() {
            push_unique(trimmed.to_string(), false);
        }
    }
    for env_var in ["CGS_PYTHON_ENV", "VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(root) = std::env::var(env_var) {
            let root = root.trim();
            if root.is_empty() {
                continue;
            }
            for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
                let cand = std::path::Path::new(root).join(rel);
                if cand.is_file() {
                    push_unique(cand.to_string_lossy().into_owned(), false);
                    break;
                }
            }
        }
    }
    for fallback in ["python3", "python"] {
        push_unique(fallback.to_string(), false);
    }
    candidates
}

/// Cache key capturing `preferred_python` and active Python environment variables so TTL
/// probe caches invalidate immediately when the interpreter configuration changes.
pub fn python_env_cache_key(preferred_python: Option<&str>) -> String {
    let pref = preferred_python.map(str::trim).unwrap_or("");
    let cgs_py = std::env::var("CGS_PYTHON").unwrap_or_default();
    let cgs_env = std::env::var("CGS_PYTHON_ENV").unwrap_or_default();
    let venv = std::env::var("VIRTUAL_ENV").unwrap_or_default();
    let conda = std::env::var("CONDA_PREFIX").unwrap_or_default();
    let path = std::env::var("PATH").unwrap_or_default();
    format!("{pref}\0{cgs_py}\0{cgs_env}\0{venv}\0{conda}\0{path}")
}

/// Strip directory prefixes from an executable path so HTTP responses never leak host paths.
pub fn sanitized_exe_label(raw: &str) -> String {
    std::path::Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("python3")
        .to_string()
}

/// Strip user-site/override env vars when probing an isolated managed Python environment.
pub fn apply_isolated_python_env(cmd: &mut Command, isolate: bool) {
    if isolate {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
}

/// Return `true` iff `path` exists as a regular file and (on Unix) has at least one execute bit.
pub fn is_executable_file(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// Pure, deterministic helper to locate an external compiled binary given an optional
/// environment-variable override value, optional `PATH` value, and candidate binary names.
///
/// Rejects empty values, non-existent paths, directories, and non-executable files.
/// If `env_val` holds a single bare command name (no path separators), it is resolved against
/// `path_os`. If `env_val` is set to a non-existent or non-executable path, it is rejected and
/// discovery falls through to `candidates` on `path_os`.
pub fn probe_external_binary_with_env(
    env_val: Option<&str>,
    path_os: Option<&std::ffi::OsStr>,
    candidates: &[&str],
) -> Option<std::path::PathBuf> {
    if let Some(raw) = env_val {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = std::path::PathBuf::from(trimmed);
            if is_executable_file(&p) {
                return Some(p);
            }
            if p.components().count() == 1
                && !trimmed.contains(std::path::MAIN_SEPARATOR)
                && !trimmed.contains('/')
            {
                if let Some(path_var) = path_os {
                    for dir in std::env::split_paths(path_var) {
                        let cand = dir.join(trimmed);
                        if is_executable_file(&cand) {
                            return Some(cand);
                        }
                    }
                }
            }
        }
    }
    if let Some(path_var) = path_os {
        for dir in std::env::split_paths(path_var) {
            for bin in candidates {
                let cand = dir.join(bin);
                if is_executable_file(&cand) {
                    return Some(cand);
                }
            }
        }
    }
    None
}

/// Locate an external compiled binary via an optional environment variable override (`env_var`)
/// followed by `PATH` lookup for `candidates`, without spawning the binary.
pub fn probe_external_binary(
    env_var: Option<&str>,
    candidates: &[&str],
) -> Option<std::path::PathBuf> {
    let env_val = env_var.and_then(|v| std::env::var(v).ok());
    let path_os = std::env::var_os("PATH");
    probe_external_binary_with_env(env_val.as_deref(), path_os.as_deref(), candidates)
}

/// Return only the bare executable filename (no directory components), suitable for
/// HTTP status payloads that must never leak host filesystem paths.
pub fn path_free_binary_label(path: &std::path::Path, fallback: &str) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

/// Default maximum size (2 MiB) when reading text outputs emitted by local external binaries.
pub const DEFAULT_CONFINED_OUTPUT_MAX_BYTES: usize = 2 * 1024 * 1024;

/// RAII-guarded isolated temporary directory for local external binary execution.
///
/// Creates a fresh unique directory under `std::env::temp_dir()` with owner-only
/// permissions (`0o700` on Unix) using an atomic sequence counter + PID so concurrent runs
/// never collide, and removes the entire tree automatically on drop (including on panic).
#[derive(Debug)]
pub struct IsolatedTempDir {
    path: std::path::PathBuf,
}

impl IsolatedTempDir {
    /// Create a fresh isolated temporary directory with the given sanitized prefix.
    pub fn create(prefix: &str) -> io::Result<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(0);

        let safe_prefix: String = prefix
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .take(32)
            .collect();
        let prefix_part = if safe_prefix.is_empty() {
            "halosight_bin"
        } else {
            &safe_prefix
        };
        let pid = std::process::id();
        let base = std::env::temp_dir();

        for _ in 0..16 {
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let candidate = base.join(format!("cgs-{prefix_part}-{pid}-{seq}-{nanos}"));
            match std::fs::create_dir(&candidate) {
                Ok(()) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(
                            &candidate,
                            std::fs::Permissions::from_mode(0o700),
                        );
                    }
                    return Ok(Self { path: candidate });
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "exhausted unique isolated temp directory attempts",
        ))
    }

    /// Alias for [`Self::create`].
    pub fn new(prefix: &str) -> io::Result<Self> {
        Self::create(prefix)
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }
}

impl Drop for IsolatedTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// Safely read a regular, non-symlink text file strictly confined inside `root`.
///
/// Rejects path traversal (`..`), path separators, symlinks, non-regular files, and files
/// whose canonical path escapes `root`, while capping read memory at `max_bytes`.
pub fn read_confined_text_file(
    root: &std::path::Path,
    filename: &str,
    max_bytes: usize,
) -> Option<String> {
    use std::path::Component;

    let rel = std::path::Path::new(filename);
    let mut comps = rel.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => return None,
    }
    if filename.contains('/') || filename.contains('\\') {
        return None;
    }

    let candidate = root.join(rel);
    let meta = std::fs::symlink_metadata(&candidate).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }

    let canon_root = std::fs::canonicalize(root).ok()?;
    let canon_file = std::fs::canonicalize(&candidate).ok()?;
    if !canon_file.starts_with(&canon_root) {
        return None;
    }

    let file = std::fs::File::open(&canon_file).ok()?;
    let mut buf = Vec::with_capacity((meta.len() as usize).min(max_bytes).min(8192));
    let mut limited = file.take(max_bytes as u64);
    limited.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// Return a sanitized single-line stderr diagnostic snippet (free of control characters and
/// stripped of obvious absolute host paths) suitable for `upstream_note` fields.
pub fn sanitized_stderr_snippet(stderr: &[u8], max_chars: usize) -> Option<String> {
    if stderr.is_empty() || max_chars == 0 {
        return None;
    }
    let text = String::from_utf8_lossy(stderr);
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if line.is_empty() {
        return None;
    }
    // Redact tokens that look like host filesystem paths, including quoted or `key=path` forms
    // (e.g. `'/home/alice/file.in'`, `file=/home/alice/file.in`, `path="C:\Users\a\file.dat"`).
    let mut cleaned_tokens: Vec<String> = Vec::new();
    for tok in line.split_whitespace() {
        let (prefix, rest) = if let Some((k, v)) = tok.split_once('=') {
            (format!("{k}="), v)
        } else {
            (String::new(), tok)
        };
        let trimmed = rest.trim_matches(|c: char| {
            matches!(c, '\'' | '"' | '`' | '(' | ')' | '[' | ']' | ',' | ';' | ':')
        });
        let looks_unix_path = trimmed.starts_with('/') && trimmed.len() > 1;
        let looks_win_path = trimmed.len() >= 3
            && trimmed.as_bytes()[0].is_ascii_alphabetic()
            && trimmed.as_bytes()[1] == b':'
            && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/');
        if looks_unix_path || looks_win_path {
            let base = trimmed
                .rsplit(['/', '\\'])
                .find(|s| !s.is_empty())
                .unwrap_or("<path>");
            cleaned_tokens.push(format!("{prefix}{base}"));
        } else {
            cleaned_tokens.push(tok.to_string());
        }
    }
    let joined = cleaned_tokens.join(" ");
    let sanitized: String = joined
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect();
    if sanitized.is_empty() {
        None
    } else {
        Some(sanitized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drains_large_stdout_without_pipe_deadlock_and_enforces_cap() {
        let mut cmd = Command::new("python3");
        cmd.args(["-c", "import sys; sys.stdout.write('A' * 262144)"]);
        let out = run_bounded_command_timeout(&mut cmd, Duration::from_secs(5), 4096, 0)
            .expect("python3 large stdout should complete without deadlock");
        assert!(out.status.success());
        assert_eq!(out.stdout.len(), 4096);
        assert!(out.stdout_truncated);
        assert!(out.stderr.is_empty());
        assert!(!out.stderr_truncated);
    }

    #[test]
    fn enforces_timeout_and_kills_hung_child() {
        let mut cmd = Command::new("python3");
        cmd.args(["-c", "import time; time.sleep(60)"]);
        let start = Instant::now();
        let res = run_bounded_command_timeout(&mut cmd, Duration::from_millis(200), 1024, 0);
        assert!(matches!(res, Err(BoundedProbeError::Timeout)));
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "timed-out child was not reaped promptly"
        );
    }

    #[test]
    fn captures_stdout_and_stderr_concurrently() {
        let mut cmd = Command::new("python3");
        cmd.args([
            "-c",
            "import sys; sys.stdout.write('O' * 80000); sys.stderr.write('E' * 80000)",
        ]);
        let out = run_bounded_command_timeout(&mut cmd, Duration::from_secs(5), 2048, 1024)
            .expect("concurrent stdout+stderr >64KiB should not deadlock");
        assert!(out.status.success());
        assert_eq!(out.stdout.len(), 2048);
        assert!(out.stdout_truncated);
        assert_eq!(out.stderr.len(), 1024);
        assert!(out.stderr_truncated);
    }

    #[test]
    fn enforces_timeout_when_descendant_holds_stdout_open() {
        let mut cmd = Command::new("python3");
        cmd.args([
            "-c",
            "import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); sys.stdout.write('parent-done\\n'); sys.stdout.flush()",
        ]);
        let start = Instant::now();
        let res = run_bounded_command_timeout(&mut cmd, Duration::from_millis(250), 1024, 1024);
        assert!(matches!(res, Err(BoundedProbeError::Timeout)));
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "descendant holding stdout pipe open must not defeat deadline"
        );
    }

    #[test]
    fn pipes_stdin_payload_cleanly_without_temp_files() {
        let mut cmd = Command::new("python3");
        cmd.args([
            "-c",
            "import json, sys; d = json.load(sys.stdin); print(json.dumps({'sum': sum(d['vals'])}))",
        ]);
        let payload = br#"{"vals":[10,20,12]}"#.to_vec();
        let out = run_bounded_command_with_stdin_timeout(
            &mut cmd,
            payload,
            Duration::from_secs(5),
            1024,
            1024,
        )
        .expect("stdin pipe should succeed");
        assert!(out.status.success());
        let parsed: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(parsed["sum"], 42);
    }

    /// Reader yielding `data` in caller-specified chunk sizes, injecting `Interrupted`
    /// before every third chunk and an optional terminal hard error.
    struct ScriptedReader {
        data: Vec<u8>,
        pos: usize,
        chunk_sizes: Vec<usize>,
        call: usize,
        fail_at_end: bool,
    }

    impl Read for ScriptedReader {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            self.call += 1;
            if self.call.is_multiple_of(3) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "eintr"));
            }
            if self.pos >= self.data.len() {
                if self.fail_at_end {
                    return Err(io::Error::other("boom"));
                }
                return Ok(0);
            }
            let want = self.chunk_sizes[self.call % self.chunk_sizes.len()].max(1);
            let n = want.min(out.len()).min(self.data.len() - self.pos);
            out[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    fn drain_reference<R: Read>(pipe: &mut R, limit: usize) -> PipeDrainResult {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        loop {
            match pipe.read(&mut chunk) {
                Ok(0) => return Ok((buf, truncated)),
                Ok(n) => {
                    let remaining = limit.saturating_sub(buf.len());
                    if remaining > 0 {
                        let take = n.min(remaining);
                        buf.extend_from_slice(&chunk[..take]);
                        if n > remaining {
                            truncated = true;
                        }
                    } else {
                        truncated = true;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
    }

    #[test]
    fn wave114b_subprocess_probe_golden_parity() {
        let lens = [0usize, 1, 7, 4095, 4096, 4097, 8192, 8193, 65_536, 70_001];
        let limits = [0usize, 1, 100, 4096, 8192, 16_384, 65_536, 1 << 20];
        let chunk_plans: [&[usize]; 4] = [&[8192], &[1, 3, 4096], &[100, 8192, 7], &[4096]];
        for &len in &lens {
            let data: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
            for &limit in &limits {
                for plan in chunk_plans {
                    for fail_at_end in [false, true] {
                        let mk = || ScriptedReader {
                            data: data.clone(),
                            pos: 0,
                            chunk_sizes: plan.to_vec(),
                            call: 0,
                            fail_at_end,
                        };
                        let got = drain_reader_bounded(&mut mk(), limit);
                        let want = drain_reference(&mut mk(), limit);
                        match (got, want) {
                            (Ok((gb, gt)), Ok((wb, wt))) => {
                                assert_eq!(gb, wb, "bytes len={len} limit={limit} plan={plan:?}");
                                assert_eq!(gt, wt, "trunc len={len} limit={limit} plan={plan:?}");
                                assert!(gb.len() <= limit);
                            }
                            (Err(ge), Err(we)) => assert_eq!(ge.kind(), we.kind()),
                            (g, w) => panic!("result kind mismatch: {g:?} vs {w:?}"),
                        }
                    }
                }
            }
        }

        // Threaded path delivers the same result as the synchronous drain.
        let data = vec![b'Z'; 20_000];
        let rx = drain_pipe_bounded(io::Cursor::new(data.clone()), 12_345);
        let (bytes, truncated) = rx.recv().unwrap().unwrap();
        assert_eq!(bytes, data[..12_345]);
        assert!(truncated);
    }

    #[cfg(unix)]
    #[test]
    fn probe_external_binary_discovers_env_override_and_rejects_invalid_paths() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-probe-bin-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let exe = tmp.join("custom_sim_bin");
        std::fs::write(&exe, "#!/bin/sh\necho 1.2.3\n").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();

        let non_exe = tmp.join("not_executable");
        std::fs::write(&non_exe, "#!/bin/sh\necho 1.2.3\n").unwrap();
        std::fs::set_permissions(&non_exe, std::fs::Permissions::from_mode(0o644)).unwrap();

        let missing = tmp.join("does_not_exist");

        // Valid executable env override is discovered directly
        let found = probe_external_binary_with_env(
            Some(exe.to_str().unwrap()),
            None,
            &["fallback_bin"],
        );
        assert_eq!(found.as_deref(), Some(exe.as_path()));
        assert_eq!(
            path_free_binary_label(found.as_deref().unwrap(), "fallback"),
            "custom_sim_bin"
        );

        // Non-existent path, directory, and non-executable file are rejected
        assert!(
            probe_external_binary_with_env(Some(missing.to_str().unwrap()), None, &["fallback"])
                .is_none()
        );
        assert!(
            probe_external_binary_with_env(Some(tmp.to_str().unwrap()), None, &["fallback"])
                .is_none()
        );
        assert!(
            probe_external_binary_with_env(Some(non_exe.to_str().unwrap()), None, &["fallback"])
                .is_none()
        );

        // Bare command name in env override resolves on PATH
        let path_os = std::ffi::OsStr::new(tmp.to_str().unwrap());
        let bare_found = probe_external_binary_with_env(
            Some("custom_sim_bin"),
            Some(path_os),
            &["other"],
        );
        assert_eq!(bare_found.as_deref(), Some(exe.as_path()));

        // Candidate lookup on PATH when env override is unset
        let path_found =
            probe_external_binary_with_env(None, Some(path_os), &["missing", "custom_sim_bin"]);
        assert_eq!(path_found.as_deref(), Some(exe.as_path()));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn confined_reader_rejects_traversal_separators_symlinks_and_caps_size() {
        let dir = IsolatedTempDir::new("w159-confinement").unwrap();
        let ok_file = dir.path().join("output.dat");
        std::fs::write(&ok_file, "ABCDEFGH").unwrap();

        // Valid confined file succeeds and respects byte cap
        assert_eq!(
            read_confined_text_file(dir.path(), "output.dat", 4).as_deref(),
            Some("ABCD")
        );
        // Traversal and path separators are strictly rejected
        assert!(read_confined_text_file(dir.path(), "../output.dat", 64).is_none());
        assert!(read_confined_text_file(dir.path(), "sub/output.dat", 64).is_none());
        assert!(read_confined_text_file(dir.path(), "sub\\output.dat", 64).is_none());
        assert!(read_confined_text_file(dir.path(), "", 64).is_none());

        // Symlink escaping the isolated temp directory is rejected (Unix)
        #[cfg(unix)]
        {
            let outside = IsolatedTempDir::new("w159-confinement-outside").unwrap();
            let secret = outside.path().join("secret.dat");
            std::fs::write(&secret, "TOP_SECRET").unwrap();
            let link = dir.path().join("escape.dat");
            std::os::unix::fs::symlink(&secret, &link).unwrap();
            assert!(
                read_confined_text_file(dir.path(), "escape.dat", 64).is_none(),
                "symlink escaping isolated workspace must be rejected"
            );
        }

        // Stderr sanitizer redacts Unix & Windows absolute paths (including quoted and key=path forms) and control chars
        let snippet = sanitized_stderr_snippet(
            b"err: '/home/alice/private/model.in' file=/var/tmp/secret/run.cfg path=\"C:\\Users\\alice\\data.dat\" failed\x07\n",
            180,
        )
        .unwrap();
        assert!(
            !snippet.contains("/home/alice"),
            "leaked quoted unix path: {snippet}"
        );
        assert!(
            !snippet.contains("/var/tmp/secret"),
            "leaked key=unix path: {snippet}"
        );
        assert!(
            !snippet.contains("C:\\Users\\alice"),
            "leaked quoted win path: {snippet}"
        );
        assert!(snippet.contains("model.in"));
        assert!(snippet.contains("file=run.cfg"));
        assert!(snippet.contains("path=data.dat"));
        assert!(!snippet.contains('\x07'));
    }
}
