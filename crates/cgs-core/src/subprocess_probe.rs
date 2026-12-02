//! Deadlock-free, timeout-enforced, memory-bounded subprocess runner for toolkit probes
//! and local Python bridge invocations.
//!
//! Spawns dedicated reader threads for stdout (and optionally stderr) *before* polling
//! `Child::try_wait`, ensuring a child process that writes more than the OS pipe buffer
//! (~64 KiB) can never deadlock, while capping buffered RAM strictly at `max_*_bytes`.

use std::io::{self, Read};
use std::process::{Command, ExitStatus, Stdio};
use std::thread::{self, JoinHandle};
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

fn drain_pipe_bounded<R: Read + Send + 'static>(
    mut pipe: R,
    limit: usize,
) -> JoinHandle<io::Result<(Vec<u8>, bool)>> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        loop {
            match pipe.read(&mut chunk) {
                Ok(0) => break,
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
        Ok((buf, truncated))
    })
}

/// Execute `cmd` with a hard wall-clock `deadline`, concurrently draining stdout/stderr
/// up to `max_stdout_bytes` / `max_stderr_bytes`.
///
/// Passing `0` for `max_stdout_bytes` or `max_stderr_bytes` redirects that stream to
/// `Stdio::null()`. Always closes stdin (`Stdio::null()`). Kills and reaps the child
/// process if `deadline` expires.
pub fn run_bounded_command_until(
    cmd: &mut Command,
    deadline: Instant,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedProbeOutput, BoundedProbeError> {
    if Instant::now() >= deadline {
        return Err(BoundedProbeError::Timeout);
    }

    let capture_stdout = max_stdout_bytes > 0;
    let capture_stderr = max_stderr_bytes > 0;

    let mut child = cmd
        .stdin(Stdio::null())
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

    let stdout_handle = if capture_stdout {
        child
            .stdout
            .take()
            .map(|p| drain_pipe_bounded(p, max_stdout_bytes))
    } else {
        None
    };
    let stderr_handle = if capture_stderr {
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
                let _ = child.kill();
                let _ = child.wait();
                return Err(BoundedProbeError::Io(e));
            }
        }
    };

    let (stdout, stdout_truncated) = match stdout_handle {
        Some(h) => match h.join() {
            Ok(Ok(pair)) => pair,
            Ok(Err(e)) => return Err(BoundedProbeError::Io(e)),
            Err(_) => {
                return Err(BoundedProbeError::Io(io::Error::other(
                    "stdout reader thread panicked",
                )))
            }
        },
        None => (Vec::new(), false),
    };

    let (stderr, stderr_truncated) = match stderr_handle {
        Some(h) => match h.join() {
            Ok(Ok(pair)) => pair,
            Ok(Err(e)) => return Err(BoundedProbeError::Io(e)),
            Err(_) => {
                return Err(BoundedProbeError::Io(io::Error::other(
                    "stderr reader thread panicked",
                )))
            }
        },
        None => (Vec::new(), false),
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
        cmd.args(["-c", "import time; time.sleep(10)"]);
        let start = Instant::now();
        let res = run_bounded_command_timeout(&mut cmd, Duration::from_millis(200), 1024, 0);
        assert!(matches!(res, Err(BoundedProbeError::Timeout)));
        assert!(
            start.elapsed() < Duration::from_secs(3),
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
}
