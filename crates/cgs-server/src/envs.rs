//! App-managed Python environments for upstream toolkits (uv route).
//!
//! Each group (`toolkits/envs/<group>/{pyproject.toml,uv.lock}`, bundled into the binary) is
//! installed with one button into `<root>/envs/<group>/<lockhash>-<op>/venv`, where `<root>` is
//! `CGS_ENVS_DIR` or the per-user app data dir. A build never touches the live env: it runs in a
//! fresh dir, and `envs/<group>/current` (a plain file holding the dir name) is flipped only after
//! the self-test passes. Cancel kills the process group and deletes the fresh dir, so a working
//! env can never be half-broken by a cancel, a timeout or a crash.
//!
//! - Installs are `uv sync --frozen` against the bundled lock (sha256 for every registry file,
//!   commit SHA for git sources) with uv-managed CPython 3.12, `UV_NO_CONFIG=1` and a cleared
//!   environment, so user `uv.toml`/`pip.conf`/`UV_*`/`PIP_*` settings cannot steer them.
//! - No uv on the machine: the op first fetches the uv pinned in `toolkits/envs/uv-pins.txt`
//!   (bundled archive, else the release download), sha256-checked, into `<root>/tools/uv/<ver>/`.
//! - Requests name a group id only; specs, paths and arguments come from the bundled table.
//! - The bundled lock differing from the installed one means "update available"; nothing
//!   updates on its own.
//! - Progress is reported as real phases (step k of n) plus uv's own output lines. The op log is
//!   kept on disk (`<root>/ops/<op>.ndjson`), so a client that reconnects resumes the stream.
//! - Each group takes an exclusive advisory lock (`<root>/locks/<group>.lock`) for the lifetime
//!   of an operation, so `status` sweeps, `remove`, `clear_cache` and competing `start` calls in
//!   other processes (or racing within this process) never delete an active staging dir.

use crate::AppState;
use axum::{
    body::Body,
    extract::{Path as AxPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_util::sync::CancellationToken;

pub const PYTHON_VERSION: &str = "3.12";
/// Minimum supported host Python fallback version (`3.10`). Legacy `3.9.x` (such as macOS
/// `/usr/bin/python3` 3.9.6) is refused when probing host fallbacks; managed envs use `uv`
/// to download modern CPython independently of the host interpreter.
pub const MIN_HOST_PYTHON: (u32, u32) = (3, 10);
const UV_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_CONCURRENT_OPS: usize = 2;
/// shortcut: rough wheel-to-disk unpack factor for the free-space check; measure per group later.
const UNPACK_FACTOR: u64 = 3;
const NET_TIMEOUT: Duration = Duration::from_secs(6);
/// Pinned uv release used when no uv is found; see the file's header.
const UV_PINS: &str = include_str!("../../../toolkits/envs/uv-pins.txt");
const UV_RELEASES: &str = "https://github.com/astral-sh/uv/releases/download";
/// Refuse a uv download larger than this (the archives are about 20 MB).
const UV_MAX_DOWNLOAD: usize = 256 << 20;

/// Groups bundled with this build. Each entry is one uv project; see `toolkits/envs/README.md`.
macro_rules! bundled {
    ($($id:literal),* $(,)?) => {
        &[$(($id,
            include_str!(concat!("../../../toolkits/envs/", $id, "/pyproject.toml")),
            include_str!(concat!("../../../toolkits/envs/", $id, "/uv.lock")))),*]
    };
}
const BUNDLED: &[(&str, &str, &str)] = bundled!("cgm", "sed", "dyn", "jax", "ppxf", "radex", "cigale");

/// Self-test run inside the new env with `python -I`: import every module listed under
/// `[tool.halosight] selftest-imports` and record the interpreter version.
/// Supports Python 3.10+ (uses `tomllib` on 3.11+, `tomli` if installed, else a pure-stdlib fallback).
const SELFTEST_PY: &str = r##"
import ast, importlib, json, platform, re, sys

def _load_selftest_imports(path):
    try:
        import tomllib
        with open(path, "rb") as fh:
            return tomllib.load(fh).get("tool", {}).get("halosight", {}).get("selftest-imports", [])
    except ImportError:
        pass
    try:
        import tomli
        with open(path, "rb") as fh:
            return tomli.load(fh).get("tool", {}).get("halosight", {}).get("selftest-imports", [])
    except ImportError:
        pass
    with open(path, "r", encoding="utf-8") as fh:
        lines = fh.readlines()
    in_hs = False
    collecting = False
    buf = []
    depth = 0
    for raw in lines:
        out, q, esc = [], None, False
        for ch in raw:
            if esc:
                out.append(ch)
                esc = False
                continue
            if ch == "\\" and q == '"':
                out.append(ch)
                esc = True
                continue
            if q:
                out.append(ch)
                if ch == q:
                    q = None
            elif ch in ('"', "'"):
                q = ch
                out.append(ch)
            elif ch == "#":
                break
            else:
                out.append(ch)
        s = "".join(out).strip()
        if not s:
            continue
        if s.startswith("[") and not collecting:
            in_hs = re.sub(r"\s+", "", s) == "[tool.halosight]"
            continue
        if not in_hs:
            continue
        if not collecting:
            m = re.match(r"^selftest-imports\s*=\s*(.*)$", s)
            if not m:
                continue
            rhs = m.group(1)
            collecting = True
        else:
            rhs = s
        buf.append(rhs)
        q, esc = None, False
        for ch in rhs:
            if esc:
                esc = False
                continue
            if ch == "\\" and q == '"':
                esc = True
                continue
            if q:
                if ch == q:
                    q = None
            elif ch in ('"', "'"):
                q = ch
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
        if depth <= 0 and buf:
            break
    return ast.literal_eval(" ".join(buf)) if buf else []

mods = _load_selftest_imports(sys.argv[1])
res = {"python": platform.python_version(), "imports": {}, "ok": True}
for m in mods:
    try:
        importlib.import_module(m)
        res["imports"][m] = "ok"
    except BaseException as e:
        res["imports"][m] = (type(e).__name__ + ": " + str(e))[:300]
        res["ok"] = False
with open(sys.argv[2], "w") as fh:
    json.dump(res, fh, indent=1)
for m, r in res["imports"].items():
    print("import " + m + ": " + r)
sys.exit(0 if res["ok"] else 1)
"##;

// ---------------------------------------------------------------------------------------------
// Group specs and lock parsing
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct GroupSpec {
    pub id: String,
    pub pyproject: String,
    pub lock: String,
    pub python_version: String,
}

/// Alias for `GroupSpec` representing a managed environment group definition.
pub type EnvGroup = GroupSpec;

/// Result of probing a host Python fallback interpreter against `MIN_HOST_PYTHON`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct HostPythonProbe {
    pub executable: String,
    pub version: Option<String>,
    pub ok: bool,
    pub diagnostic: Option<String>,
}

/// Target operating system used to format actionable preflight install hints.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostOs {
    Macos,
    Linux,
    Windows,
    Other,
}

impl HostOs {
    pub fn current() -> Self {
        match std::env::consts::OS {
            "macos" => Self::Macos,
            "linux" => Self::Linux,
            "windows" => Self::Windows,
            _ => Self::Other,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Macos => "macos",
            Self::Linux => "linux",
            Self::Windows => "windows",
            Self::Other => "other",
        }
    }
}

/// Single check entry inside a `GroupPreflightReport`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PreflightCheck {
    pub id: String,
    pub ok: bool,
    pub status: String,
    pub message: String,
    pub hint: Option<String>,
}

/// Host probe inputs for `preflight_group_install_with_probe` (separates I/O from decision logic).
#[derive(Clone, Debug)]
pub struct PreflightProbe {
    pub os: HostOs,
    pub uv_found: bool,
    pub uv_bootstrap_version: Option<String>,
    pub git_available: bool,
    pub git_lfs_available: bool,
    pub free_bytes: Option<u64>,
}

/// Structured pre-install readiness report for a managed environment group.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct GroupPreflightReport {
    pub group: String,
    pub python_version: String,
    pub os: HostOs,
    pub ok: bool,
    pub needs_git: bool,
    pub needs_git_lfs: bool,
    pub uv_available: bool,
    pub uv_auto_bootstrap: bool,
    pub git_available: bool,
    pub git_lfs_available: bool,
    pub required_bytes: u64,
    pub free_bytes: Option<u64>,
    pub disk_ok: bool,
    pub blocking_reason: Option<String>,
    pub checks: Vec<PreflightCheck>,
    pub install_hints: Vec<String>,
}

impl GroupPreflightReport {
    /// Map the first failing preflight check to its HTTP status code and actionable error message.
    pub fn blocking_http_error(&self) -> Option<(StatusCode, String)> {
        if self.ok {
            return None;
        }
        let failing = self.checks.iter().find(|c| !c.ok);
        let status = match failing.map(|c| c.id.as_str()) {
            Some("disk_space") => StatusCode::INSUFFICIENT_STORAGE,
            Some("git") | Some("git_lfs") => StatusCode::FAILED_DEPENDENCY,
            _ => StatusCode::CONFLICT,
        };
        let msg = self
            .blocking_reason
            .clone()
            .unwrap_or_else(|| "Environment preflight failed.".to_string());
        Some((status, msg))
    }
}

/// Parse `(major, minor)` from a Python version string such as `"3.9.6"`, `"Python 3.12.4"`, or `"3.11"`.
pub fn parse_python_major_minor(raw: &str) -> Option<(u32, u32)> {
    let trimmed = raw.trim();
    let rest = if let Some(idx) = trimmed.to_ascii_lowercase().strip_prefix("python") {
        trimmed[trimmed.len() - idx.len()..].trim_start()
    } else {
        trimmed
    };
    let token = rest.split_whitespace().next()?;
    let mut parts = token.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor_raw = parts.next()?;
    let minor_digits: String = minor_raw.chars().take_while(char::is_ascii_digit).collect();
    let minor: u32 = minor_digits.parse().ok()?;
    Some((major, minor))
}

fn normalize_python_version_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let rest = if let Some(idx) = trimmed.to_ascii_lowercase().strip_prefix("python") {
        trimmed[trimmed.len() - idx.len()..].trim_start()
    } else {
        trimmed
    };
    let token = rest.split_whitespace().next()?;
    (!token.is_empty()).then(|| token.to_string())
}

/// Where a probed host Python interpreter came from, used to tailor diagnostics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostPythonSource {
    /// Implicit fallback discovery (`python3` on PATH).
    Fallback,
    /// Active virtual/conda environment (`CGS_PYTHON_ENV`, `VIRTUAL_ENV`, `CONDA_PREFIX`).
    Environment,
    /// Explicit interpreter override via `CGS_PYTHON`.
    ExplicitCgsPython,
}

impl HostPythonSource {
    fn subject(self, executable: &str) -> String {
        match self {
            Self::Fallback => format!("Host Python fallback ({executable})"),
            Self::Environment => format!("Active Python environment ({executable})"),
            Self::ExplicitCgsPython => format!("Configured CGS_PYTHON interpreter ({executable})"),
        }
    }

    fn remediation(self, min_str: &str) -> String {
        match self {
            Self::Fallback | Self::Environment => format!(
                "Install a managed environment in HaloSight so uv downloads CPython automatically, \
                 or set CGS_PYTHON to a Python {min_str}+ interpreter."
            ),
            Self::ExplicitCgsPython => format!(
                "Point CGS_PYTHON to a Python {min_str}+ interpreter, or unset CGS_PYTHON and \
                 install a managed environment in HaloSight so uv downloads CPython automatically."
            ),
        }
    }
}

/// Validate a Python interpreter version against `MIN_HOST_PYTHON` (`(3, 10)`) with source-aware wording.
pub fn validate_host_python_version_for_source(
    executable: &str,
    version_output: &str,
    source: HostPythonSource,
) -> Result<(u32, u32), String> {
    let min_str = format!("{}.{}", MIN_HOST_PYTHON.0, MIN_HOST_PYTHON.1);
    let subject = source.subject(executable);
    let remediation = source.remediation(&min_str);
    let Some((major, minor)) = parse_python_major_minor(version_output) else {
        return Err(format!(
            "Could not parse Python version from {subject} ({version_output:?}). \
             HaloSight requires Python {min_str}+. {remediation}"
        ));
    };
    if (major, minor) < MIN_HOST_PYTHON {
        let found = normalize_python_version_token(version_output)
            .unwrap_or_else(|| format!("{major}.{minor}"));
        return Err(format!(
            "{subject} is {found}, which is below HaloSight's minimum \
             supported Python {min_str}+ (legacy Python 3.9.x such as macOS /usr/bin/python3 3.9.6 \
             is not supported). {remediation}"
        ));
    }
    Ok((major, minor))
}

/// Validate a host Python fallback version against `MIN_HOST_PYTHON` (`(3, 10)`).
/// Refuses legacy `3.9.x` (e.g. macOS `/usr/bin/python3` 3.9.6) with a clear diagnostic pointing
/// users to HaloSight's managed `uv` Python download.
pub fn validate_host_python_version(
    executable: &str,
    version_output: &str,
) -> Result<(u32, u32), String> {
    validate_host_python_version_for_source(executable, version_output, HostPythonSource::Fallback)
}

/// Probe a host Python executable and check its version against `MIN_HOST_PYTHON`.
pub fn probe_host_python(executable: &str) -> HostPythonProbe {
    let mut attempt = 0u8;
    let output = loop {
        let res = std::process::Command::new(executable)
            .args([
                "-c",
                "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}')",
            ])
            .stdin(Stdio::null())
            .output();
        match res {
            Err(ref e)
                if e.kind() == std::io::ErrorKind::ExecutableFileBusy && attempt < 5 =>
            {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(10));
            }
            other => break other,
        }
    };
    match output {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let ver = normalize_python_version_token(&stdout);
            match validate_host_python_version(executable, &stdout) {
                Ok(_) => HostPythonProbe {
                    executable: executable.to_string(),
                    version: ver,
                    ok: true,
                    diagnostic: None,
                },
                Err(diag) => HostPythonProbe {
                    executable: executable.to_string(),
                    version: ver,
                    ok: false,
                    diagnostic: Some(diag),
                },
            }
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let detail = if stderr.is_empty() {
                format!("exit status {}", out.status)
            } else {
                stderr.chars().take(200).collect()
            };
            HostPythonProbe {
                executable: executable.to_string(),
                version: None,
                ok: false,
                diagnostic: Some(format!(
                    "Host Python fallback ({executable}) failed version probe ({detail}). \
                     Install a managed environment so uv downloads CPython automatically, or set CGS_PYTHON."
                )),
            }
        }
        Err(err) => HostPythonProbe {
            executable: executable.to_string(),
            version: None,
            ok: false,
            diagnostic: Some(format!(
                "Host Python fallback ({executable}) could not be executed ({err}). \
                 Install a managed environment so uv downloads CPython automatically, or set CGS_PYTHON."
            )),
        },
    }
}

fn strip_toml_inline_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double {
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => in_double = true,
                '\'' => in_single = true,
                '#' => return &line[..idx],
                _ => {}
            }
        }
    }
    line
}

fn parse_toml_kv<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(key)?.trim_start();
    let val = rest.strip_prefix('=')?.trim();
    if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
        || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
    {
        Some(&val[1..val.len() - 1])
    } else {
        Some(val)
    }
}

fn normalize_toml_header(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.starts_with('[') && trimmed.ends_with(']') && !trimmed.starts_with("[[") {
        Some(trimmed.chars().filter(|c| !c.is_whitespace()).collect())
    } else {
        None
    }
}

fn looks_like_pep440_range(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.split(',').all(|clause| {
            let c = clause.trim();
            ["===", "~=", ">=", "<=", "!=", "==", ">", "<"]
                .iter()
                .find_map(|op| c.strip_prefix(op))
                .map(str::trim)
                .is_some_and(|v| !v.is_empty() && v.chars().next().is_some_and(|ch| ch.is_ascii_digit()))
        })
}

/// Strictly resolve per-group Python `major.minor` from `pyproject.toml`: checks
/// `[tool.halosight] python-version` (or `python_version`) first, then `[project] requires-python = "==X.Y.*"`,
/// returning an error for malformed or `< MIN_HOST_PYTHON` values.
pub fn try_resolve_group_python_version(pyproject: &str) -> Result<String, String> {
    let min_str = format!("{}.{}", MIN_HOST_PYTHON.0, MIN_HOST_PYTHON.1);
    let mut section: Option<String> = None;
    let mut project_req: Option<String> = None;

    for raw_line in pyproject.lines() {
        let t = strip_toml_inline_comment(raw_line).trim();
        if t.is_empty() {
            continue;
        }
        if let Some(hdr) = normalize_toml_header(t) {
            section = Some(hdr);
            continue;
        }
        match section.as_deref() {
            Some("[tool.halosight]") => {
                for key in ["python-version", "python_version"] {
                    if let Some(candidate) = parse_toml_kv(t, key) {
                        let Some((maj, min)) = parse_python_major_minor(candidate) else {
                            return Err(format!(
                                "Malformed [tool.halosight].{key} value {candidate:?}"
                            ));
                        };
                        if (maj, min) < MIN_HOST_PYTHON {
                            return Err(format!(
                                "[tool.halosight].{key} {maj}.{min} is below minimum supported Python {min_str}"
                            ));
                        }
                        return Ok(format!("{maj}.{min}"));
                    }
                }
            }
            Some("[project]") if project_req.is_none() => {
                if let Some(raw) = parse_toml_kv(t, "requires-python") {
                    project_req = Some(raw.trim().to_string());
                }
            }
            _ => {}
        }
    }

    if let Some(raw) = project_req {
        if let Some(exact) = raw.strip_prefix("==") {
            let base = exact.trim().trim_end_matches(".*");
            let Some((maj, min)) = parse_python_major_minor(base) else {
                return Err(format!("Malformed [project].requires-python {raw:?}"));
            };
            if (maj, min) < MIN_HOST_PYTHON {
                return Err(format!(
                    "[project].requires-python {raw:?} is below minimum supported Python {min_str}"
                ));
            }
            return Ok(format!("{maj}.{min}"));
        }
        if !looks_like_pep440_range(&raw) {
            return Err(format!("Malformed [project].requires-python {raw:?}"));
        }
    }

    Ok(PYTHON_VERSION.to_string())
}

/// Extract per-group Python `major.minor` from `pyproject.toml`: checks
/// `[tool.halosight] python-version` (or `python_version`) first, then `[project] requires-python = "==X.Y.*"`,
/// defaulting to `PYTHON_VERSION` (`"3.12"`). Logs a warning if a configured value is malformed or `< 3.10`.
pub fn resolve_group_python_version(pyproject: &str) -> String {
    match try_resolve_group_python_version(pyproject) {
        Ok(ver) => ver,
        Err(err) => {
            tracing::warn!("{err}; falling back to Python {PYTHON_VERSION}");
            PYTHON_VERSION.to_string()
        }
    }
}

pub fn uv_install_hint(os: HostOs) -> &'static str {
    match os {
        HostOs::Macos => "macOS: brew install uv (or set CGS_UV)",
        HostOs::Linux => "Linux: curl -LsSf https://astral.sh/uv/install.sh | sh (or set CGS_UV)",
        HostOs::Windows => {
            "Windows: winget install --id=astral-sh.uv -e (or set CGS_UV)"
        }
        HostOs::Other => "Install uv (https://docs.astral.sh/uv/) or set CGS_UV",
    }
}

pub fn git_install_hint(os: HostOs) -> &'static str {
    match os {
        HostOs::Macos => "macOS: xcode-select --install (or brew install git)",
        HostOs::Linux => "Linux: sudo apt install git (Debian/Ubuntu) or sudo dnf install git",
        HostOs::Windows => "Windows: winget install --id Git.Git -e",
        HostOs::Other => "Install git and ensure it is on PATH",
    }
}

pub fn git_lfs_install_hint(os: HostOs) -> &'static str {
    match os {
        HostOs::Macos => "macOS: brew install git-lfs && git lfs install",
        HostOs::Linux => {
            "Linux: sudo apt install git-lfs && git lfs install (or conda install -c conda-forge git-lfs)"
        }
        HostOs::Windows => "Windows: winget install --id GitHub.GitLFS -e && git lfs install",
        HostOs::Other => "Install git-lfs and run `git lfs install`",
    }
}

pub fn disk_space_hint(os: HostOs, needed_mb: u64) -> String {
    match os {
        HostOs::Macos => format!(
            "macOS: free at least {needed_mb} MB on ~/Library/Application Support/HaloSight, clear uv cache, or point CGS_ENVS_DIR to another volume."
        ),
        HostOs::Linux => format!(
            "Linux: free at least {needed_mb} MB on $XDG_DATA_HOME/halosight, clear uv cache, or set CGS_ENVS_DIR to a larger filesystem."
        ),
        HostOs::Windows => format!(
            "Windows: free at least {needed_mb} MB on %LOCALAPPDATA%\\HaloSight, clear uv cache, or set CGS_ENVS_DIR to another drive."
        ),
        HostOs::Other => format!(
            "Free at least {needed_mb} MB on the environments root, clear uv cache, or set CGS_ENVS_DIR."
        ),
    }
}

/// Evaluate pre-install dependencies and disk threshold for a group from probed host state.
pub fn preflight_group_install_with_probe(
    spec: &GroupSpec,
    probe: &PreflightProbe,
) -> GroupPreflightReport {
    let py_ver = spec.python_version();
    let pkgs = parse_lock_for_python(&spec.lock, py_ver);
    let needs_git = pkgs.iter().any(|p| p.git);
    let needs_git_lfs = spec.needs_git_lfs();
    let estimate = pkgs.iter().map(|p| p.download_bytes).sum::<u64>() * UNPACK_FACTOR;
    let required_bytes = 2 * estimate;

    let mut checks = Vec::with_capacity(4);
    let mut install_hints = Vec::new();
    let mut blocking_reason: Option<String> = None;

    // 1. uv availability / auto-bootstrap
    let uv_auto_bootstrap = !probe.uv_found && probe.uv_bootstrap_version.is_some();
    let uv_ok = probe.uv_found || uv_auto_bootstrap;
    let uv_check = if probe.uv_found {
        PreflightCheck {
            id: "uv".to_string(),
            ok: true,
            status: "ready".to_string(),
            message: format!("uv is ready (will manage CPython {py_ver})."),
            hint: None,
        }
    } else if let Some(ref ver) = probe.uv_bootstrap_version {
        PreflightCheck {
            id: "uv".to_string(),
            ok: true,
            status: "auto_bootstrap".to_string(),
            message: format!(
                "uv {ver} will be bootstrapped automatically (sha256-verified) to install CPython {py_ver}."
            ),
            hint: None,
        }
    } else {
        let hint = uv_install_hint(probe.os).to_string();
        let msg = format!(
            "uv was not found and no bundled bootstrap archive is available for this platform. {hint}."
        );
        install_hints.push(hint.clone());
        if blocking_reason.is_none() {
            blocking_reason = Some(msg.clone());
        }
        PreflightCheck {
            id: "uv".to_string(),
            ok: false,
            status: "missing".to_string(),
            message: msg,
            hint: Some(hint),
        }
    };
    checks.push(uv_check);

    // 2. git (when group has git dependencies)
    let git_ok = !needs_git || probe.git_available;
    let git_check = if !needs_git {
        PreflightCheck {
            id: "git".to_string(),
            ok: true,
            status: "not_required".to_string(),
            message: "No git dependencies in lockfile.".to_string(),
            hint: None,
        }
    } else if probe.git_available {
        PreflightCheck {
            id: "git".to_string(),
            ok: true,
            status: "ready".to_string(),
            message: "git is available for source dependencies.".to_string(),
            hint: None,
        }
    } else {
        let hint = git_install_hint(probe.os).to_string();
        let msg = format!(
            "The {} environment builds packages from git, and git was not found on this machine. {hint}.",
            spec.id
        );
        install_hints.push(hint.clone());
        if blocking_reason.is_none() {
            blocking_reason = Some(msg.clone());
        }
        PreflightCheck {
            id: "git".to_string(),
            ok: false,
            status: "missing".to_string(),
            message: msg,
            hint: Some(hint),
        }
    };
    checks.push(git_check);

    // 3. git-lfs (when group fetches from git-lfs backed repositories such as CIGALE)
    let git_lfs_ok = !needs_git_lfs || probe.git_lfs_available;
    let git_lfs_check = if !needs_git_lfs {
        PreflightCheck {
            id: "git_lfs".to_string(),
            ok: true,
            status: "not_required".to_string(),
            message: "git-lfs is not required for this environment.".to_string(),
            hint: None,
        }
    } else if probe.git_lfs_available {
        PreflightCheck {
            id: "git_lfs".to_string(),
            ok: true,
            status: "ready".to_string(),
            message: "git-lfs is available.".to_string(),
            hint: None,
        }
    } else {
        let hint = git_lfs_install_hint(probe.os).to_string();
        let msg = format!(
            "The {} environment requires git-lfs to fetch repository data, and git-lfs was not found on this machine. {hint}.",
            spec.id
        );
        install_hints.push(hint.clone());
        if blocking_reason.is_none() {
            blocking_reason = Some(msg.clone());
        }
        PreflightCheck {
            id: "git_lfs".to_string(),
            ok: false,
            status: "missing".to_string(),
            message: msg,
            hint: Some(hint),
        }
    };
    checks.push(git_lfs_check);

    // 4. Disk space threshold on env root
    let disk_ok = probe
        .free_bytes
        .is_none_or(|free| free >= required_bytes);
    let disk_check = if disk_ok {
        PreflightCheck {
            id: "disk_space".to_string(),
            ok: true,
            status: "ready".to_string(),
            message: match probe.free_bytes {
                Some(free) => format!(
                    "{} MB free ({} MB needed).",
                    free >> 20,
                    required_bytes >> 20
                ),
                None => format!("About {} MB needed.", required_bytes >> 20),
            },
            hint: None,
        }
    } else {
        let free = probe.free_bytes.unwrap_or(0);
        let needed_mb = required_bytes >> 20;
        let hint = disk_space_hint(probe.os, needed_mb);
        let msg = format!(
            "Not enough disk space: {} MB free, about {} MB needed. {hint}",
            free >> 20,
            needed_mb
        );
        install_hints.push(hint.clone());
        if blocking_reason.is_none() {
            blocking_reason = Some(msg.clone());
        }
        PreflightCheck {
            id: "disk_space".to_string(),
            ok: false,
            status: "insufficient".to_string(),
            message: msg,
            hint: Some(hint),
        }
    };
    checks.push(disk_check);

    let ok = uv_ok && git_ok && git_lfs_ok && disk_ok;

    GroupPreflightReport {
        group: spec.id.clone(),
        python_version: py_ver.to_string(),
        os: probe.os,
        ok,
        needs_git,
        needs_git_lfs,
        uv_available: probe.uv_found,
        uv_auto_bootstrap,
        git_available: probe.git_available,
        git_lfs_available: probe.git_lfs_available,
        required_bytes,
        free_bytes: probe.free_bytes,
        disk_ok,
        blocking_reason,
        checks,
        install_hints,
    }
}

/// The CIGALE source on gitlab.lam.fr stores its data with git-lfs; `git clone` without it fails
/// late and unreadably ("It is likely that git-lfs is not installed").
const GIT_LFS_MISSING_MSG: &str = "pcigale needs git-lfs on this machine. Install it (macOS: brew install git-lfs, Debian or Ubuntu: sudo apt install git-lfs, conda: conda install -c conda-forge git-lfs), run `git lfs install`, then install the cigale environment again. The first install also builds the CIGALE model database, which takes about an hour.";

fn git_lfs_available() -> bool {
    std::process::Command::new("git")
        .args(["lfs", "version"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

impl GroupSpec {
    /// True when the lock fetches a source from the CIGALE gitlab (git-lfs data).
    pub fn needs_git_lfs(&self) -> bool {
        self.lock.contains("git = \"https://gitlab.lam.fr/cigale/")
    }

    pub fn new(id: &str, pyproject: &str, lock: &str) -> Self {
        let python_version = resolve_group_python_version(pyproject);
        Self {
            id: id.to_string(),
            pyproject: pyproject.to_string(),
            lock: lock.to_string(),
            python_version,
        }
    }

    /// Override the group's Python `major.minor` version, validating against `MIN_HOST_PYTHON`.
    pub fn try_with_python_version(mut self, version: impl Into<String>) -> Result<Self, String> {
        let raw = version.into();
        let trimmed = raw.trim();
        let Some((maj, min)) = parse_python_major_minor(trimmed) else {
            return Err(format!("Invalid group Python version {raw:?}"));
        };
        if (maj, min) < MIN_HOST_PYTHON {
            return Err(format!(
                "Group Python version {maj}.{min} is below minimum supported Python {}.{}",
                MIN_HOST_PYTHON.0, MIN_HOST_PYTHON.1
            ));
        }
        self.python_version = format!("{maj}.{min}");
        Ok(self)
    }

    /// Builder override for the group's Python `major.minor` version; ignores values that fail
    /// `MIN_HOST_PYTHON` validation (logging a warning).
    pub fn with_python_version(self, version: impl Into<String>) -> Self {
        let raw = version.into();
        match self.clone().try_with_python_version(&raw) {
            Ok(updated) => updated,
            Err(err) => {
                tracing::warn!("{err}; keeping {}", self.python_version);
                self
            }
        }
    }

    pub fn python_version(&self) -> &str {
        &self.python_version
    }

    pub fn lock_hash(&self) -> String {
        lock_hash(&self.lock)
    }

    pub fn description(&self) -> String {
        self.pyproject
            .lines()
            .find_map(|l| l.trim().strip_prefix("description = \"")?.strip_suffix('"'))
            .unwrap_or("")
            .to_string()
    }

    /// Normalised names of the direct dependencies (the group's member packages).
    pub fn direct_deps(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut inside = false;
        for line in self.pyproject.lines() {
            let t = line.trim();
            if t.starts_with("dependencies = [") {
                inside = true;
                continue;
            }
            if inside {
                if t.starts_with(']') {
                    break;
                }
                let req = t.trim_matches(|c| c == '"' || c == ',' || c == ' ');
                let name: String = req
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c))
                    .collect();
                if !name.is_empty() {
                    out.push(normalize_name(&name));
                }
            }
        }
        out
    }
}

/// Toolkit to env group, keyed by lowercase backend id, worker engine name or import root. A key
/// is listed only when the package it names is a member of that group's bundled lock (a test
/// checks every self-test import); anything absent has no managed env.
const TOOLKIT_GROUPS: &[(&str, &str)] = &[
    ("specutils", "cgm"),
    ("linetools", "cgm"),
    ("voigtfit", "cgm"),
    ("rbcodes", "cgm"),
    ("pyigm", "cgm"),
    ("yt", "cgm"),
    ("trident", "cgm"),
    ("trident-yt", "cgm"),
    ("salsa", "cgm"),
    ("osyris", "cgm"),
    ("ramses", "cgm"),
    ("pymses", "cgm"),
    ("swift", "cgm"),
    ("swiftsimio", "cgm"),
    ("pynbody", "cgm"),
    ("pynbody-tangos", "cgm"),
    ("tangos", "cgm"),
    ("ytree", "cgm"),
    ("rockstar", "cgm"),
    ("consistent-trees", "cgm"),
    ("pyneb", "cgm"),
    ("colossus", "cgm"),
    ("emcee", "cgm"),
    ("dynesty", "cgm"),
    ("emcee-dynesty", "cgm"),
    ("arepo-sublink", "cgm"),
    ("arepo", "cgm"),
    ("illustris_python", "cgm"),
    ("enzo-grackle", "cgm"),
    ("pygrackle", "cgm"),
    ("gracklepy", "cgm"),
    ("gizmo-fire", "cgm"),
    ("gizmo_analysis", "cgm"),
    ("halo_analysis", "cgm"),
    ("firestudio", "cgm"),
    ("fire_studio", "cgm"),
    ("fsps", "sed"),
    ("sedpy", "sed"),
    ("prospect", "sed"),
    ("prospector", "sed"),
    ("bagpipes", "sed"),
    ("nautilus", "sed"),
    ("eazy", "sed"),
    ("eazy-sextractor", "sed"),
    ("photutils", "sed"),
    ("statmorph", "sed"),
    ("galfit", "sed"),
    ("sep", "sed"),
    ("galapy", "sed"),
    ("galpy", "dyn"),
    ("gala", "dyn"),
    ("galpy-gala", "dyn"),
    ("camb", "dyn"),
    ("classy", "dyn"),
    ("camb-class", "dyn"),
    ("lenstronomy", "dyn"),
    ("rebound", "dyn"),
    ("halotools", "dyn"),
    ("halomod", "dyn"),
    ("hmf", "dyn"),
    ("phoebe", "dyn"),
    ("mesa", "dyn"),
    ("mesa_reader", "dyn"),
    ("py_mesa_reader", "dyn"),
    ("jax", "jax"),
    ("galax", "jax"),
    ("halox", "jax"),
    ("dsps", "jax"),
    ("diffstar", "jax"),
    ("pianistpy", "jax"),
    ("ppxf", "ppxf"),
    ("radex", "radex"),
    ("pythonradex", "radex"),
    ("cigale", "cigale"),
    ("pcigale", "cigale"),
];

/// Env group of a toolkit id, engine name or (dotted) module path.
pub fn group_for_toolkit(id: &str) -> Option<&'static str> {
    let root = id.trim().split('.').next()?.to_ascii_lowercase();
    TOOLKIT_GROUPS
        .iter()
        .find(|(k, _)| *k == root)
        .map(|(_, g)| *g)
}

/// Keep a managed interpreter from importing the server's own packages (`PYTHONPATH`, user
/// site), which would make it report and run software that is not in its lock.
pub fn isolate_managed_python(cmd: &mut tokio::process::Command, group: Option<&str>) {
    if group.is_some() {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
        // Callers clear the environment first: without these two a worker writes caches into a shared env.
        for var in ["PYTHONDONTWRITEBYTECODE", "NUMBA_CACHE_DIR"] {
            if let Some(v) = std::env::var_os(var) {
                cmd.env(var, v);
            }
        }
    }
}

/// Overlay one managed env's probe onto a worker status payload. `rows_key` holds an array or
/// a map of row objects named by `id_key`; rows that `route` sends to `group` take `flag` and
/// `version` from the same row of `probe` and gain `env_group`. A failed group probe makes those
/// rows read not installed, since runs of those toolkits use that env.
pub fn overlay_status_rows(
    base: &mut Value,
    probe: &Result<Value, String>,
    group: &str,
    (rows_key, id_key, flag): (&str, &str, &str),
    route: impl Fn(&str) -> Option<&'static str>,
) {
    fn rows(v: &mut Value) -> Vec<&mut Value> {
        match v {
            Value::Array(a) => a.iter_mut().collect(),
            Value::Object(o) => o.values_mut().collect(),
            _ => Vec::new(),
        }
    }
    let fresh: Vec<Value> = match probe {
        Ok(p) => p.get(rows_key).map_or_else(Vec::new, |r| match r {
            Value::Array(a) => a.clone(),
            Value::Object(o) => o.values().cloned().collect(),
            _ => Vec::new(),
        }),
        Err(_) => Vec::new(),
    };
    let Some(base_rows) = base.get_mut(rows_key) else {
        return;
    };
    for row in rows(base_rows) {
        let Some(id) = row.get(id_key).and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if route(&id) != Some(group) {
            continue;
        }
        let same = fresh
            .iter()
            .find(|f| f.get(id_key).and_then(Value::as_str) == Some(id.as_str()));
        row[flag] = same
            .and_then(|f| f.get(flag))
            .cloned()
            .unwrap_or(json!(false));
        row["version"] = same
            .and_then(|f| f.get("version"))
            .cloned()
            .unwrap_or(Value::Null);
        row["env_group"] = json!(group);
    }
}

pub fn bundled_groups() -> Vec<GroupSpec> {
    BUNDLED
        .iter()
        .map(|(id, py, lock)| GroupSpec::new(id, py, lock))
        .collect()
}

fn normalize_name(name: &str) -> String {
    name.to_ascii_lowercase().replace(['_', '.'], "-")
}

/// Stable identity of a lock file: FNV-1a 64 over its bytes with `\r` dropped, so a CRLF checkout
/// hashes like the LF original. (Integrity of the packages themselves comes from the lock's sha256s.)
pub fn lock_hash(lock: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in lock.bytes().filter(|b| *b != b'\r') {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

#[derive(Clone, Debug, PartialEq)]
pub struct LockedPackage {
    pub name: String,
    pub version: String,
    pub git: bool,
    /// Largest wheel for this host (or the sdist when no wheel fits): an upper bound on download.
    pub download_bytes: u64,
}

fn wheel_fits_host_for_python(file: &str, python_version: &str) -> bool {
    let any = file.ends_with("-any.whl");
    let os = any
        || if cfg!(target_os = "macos") {
            file.contains("macosx")
        } else if cfg!(windows) {
            file.contains("win")
        } else {
            file.contains("linux")
        };
    let arch = any
        || file.contains("universal2")
        || match std::env::consts::ARCH {
            "x86_64" => file.contains("x86_64") || file.contains("amd64"),
            "aarch64" => file.contains("aarch64") || file.contains("arm64"),
            _ => true,
        };
    let cp_tag = match parse_python_major_minor(python_version) {
        Some((maj, min)) => format!("cp{maj}{min}"),
        None => "cp312".to_string(),
    };
    let py = file.contains(&cp_tag) || file.contains("abi3") || file.contains("py3");
    os && arch && py
}

fn field_u64(line: &str, key: &str) -> Option<u64> {
    let rest = &line[line.find(key)? + key.len()..];
    rest.chars()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .parse()
        .ok()
}

/// Parse a `uv.lock` for the given target `python_version`: one entry per `[[package]]`, skipping
/// the group's own virtual project.
pub fn parse_lock_for_python(lock: &str, python_version: &str) -> Vec<LockedPackage> {
    let mut out: Vec<LockedPackage> = Vec::new();
    let mut cur: Option<(LockedPackage, u64, bool)> = None; // (pkg, sdist size, virtual)
    let flush = |cur: &mut Option<(LockedPackage, u64, bool)>, out: &mut Vec<LockedPackage>| {
        if let Some((mut p, sdist, virt)) = cur.take() {
            if !virt && !p.name.is_empty() {
                if p.download_bytes == 0 {
                    p.download_bytes = sdist;
                }
                out.push(p);
            }
        }
    };
    for line in lock.lines() {
        if line.starts_with("[[package]]") {
            flush(&mut cur, &mut out);
            let p = LockedPackage {
                name: String::new(),
                version: String::new(),
                git: false,
                download_bytes: 0,
            };
            cur = Some((p, 0, false));
            continue;
        }
        let Some((p, sdist, virt)) = cur.as_mut() else {
            continue;
        };
        if let Some(v) = line
            .strip_prefix("name = \"")
            .and_then(|s| s.strip_suffix('"'))
        {
            if p.name.is_empty() {
                p.name = v.to_string();
            }
        } else if let Some(v) = line
            .strip_prefix("version = \"")
            .and_then(|s| s.strip_suffix('"'))
        {
            if p.version.is_empty() {
                p.version = v.to_string();
            }
        } else if line.starts_with("source = {") {
            p.git |= line.contains("git = \"");
            *virt |= line.contains("virtual = ") || line.contains("editable = ");
        } else if line.starts_with("sdist = {") {
            *sdist = field_u64(line, "size = ").unwrap_or(0);
        } else if line.contains(".whl\"") {
            let url = line.split('"').nth(1).unwrap_or("");
            let file = url.rsplit('/').next().unwrap_or("");
            if wheel_fits_host_for_python(file, python_version) {
                p.download_bytes = p
                    .download_bytes
                    .max(field_u64(line, "size = ").unwrap_or(0));
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Parse a `uv.lock` using the default `PYTHON_VERSION`.
pub fn parse_lock(lock: &str) -> Vec<LockedPackage> {
    parse_lock_for_python(lock, PYTHON_VERSION)
}

fn version_map_for_python(lock: &str, python_version: &str) -> BTreeMap<String, String> {
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    for p in parse_lock_for_python(lock, python_version) {
        map.entry(normalize_name(&p.name))
            .and_modify(|v| {
                if !v.split(" | ").any(|x| x == p.version) {
                    v.push_str(" | ");
                    v.push_str(&p.version);
                }
            })
            .or_insert(p.version);
    }
    map
}

/// Packages whose locked version differs between two locks for the given target Python versions:
/// `(name, from, to)`.
pub fn lock_changes_for_python(
    old: &str,
    new: &str,
    old_python: &str,
    new_python: &str,
) -> Vec<(String, Option<String>, Option<String>)> {
    let (a, b) = (
        version_map_for_python(old, old_python),
        version_map_for_python(new, new_python),
    );
    let mut names: Vec<&String> = a.keys().chain(b.keys()).collect();
    names.sort();
    names.dedup();
    names
        .into_iter()
        .filter(|n| a.get(*n) != b.get(*n))
        .map(|n| (n.clone(), a.get(n).cloned(), b.get(n).cloned()))
        .collect()
}

/// Packages whose locked version differs between two locks: `(name, from, to)`.
pub fn lock_changes(old: &str, new: &str) -> Vec<(String, Option<String>, Option<String>)> {
    lock_changes_for_python(old, new, PYTHON_VERSION, PYTHON_VERSION)
}

// ---------------------------------------------------------------------------------------------
// Paths and the install plan
// ---------------------------------------------------------------------------------------------

/// Opt-in environment variable allowing group-readable (`0750` / `2750`) permissions
/// on `CGS_ENVS_DIR` instead of forcing private `0700`.
pub const ENVS_SHARED_ENV: &str = "CGS_ENVS_SHARED";

fn parse_env_flag(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn shared_from_env() -> bool {
    std::env::var(ENVS_SHARED_ENV)
        .ok()
        .is_some_and(|v| parse_env_flag(&v))
}

#[cfg(unix)]
fn dir_mode(path: &Path) -> std::io::Result<u32> {
    use std::os::unix::fs::PermissionsExt;
    Ok(std::fs::metadata(path)?.permissions().mode())
}

#[cfg(unix)]
fn set_shared_dir_mode(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = dir_mode(path).map_err(|e| format!("Cannot stat {}: {e}", path.display()))?;
    let target = (mode & 0o2000) | 0o750;
    if (mode & 0o2777) != target {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(target))
            .map_err(|e| format!("Cannot set permissions on {}: {e}", path.display()))?;
    }
    Ok(())
}

#[cfg(unix)]
fn validate_root_mode(root: &Path, mode: u32, check_group_write: bool) -> Result<(), String> {
    if mode & 0o002 != 0 {
        return Err(format!(
            "Refusing a world-writable environments root: {}",
            root.display()
        ));
    }
    if check_group_write && (mode & 0o020 != 0) {
        return Err(format!(
            "Refusing a group-writable environments root in shared mode ({ENVS_SHARED_ENV}=1 requires read-only group access such as 0750 or 2750): {}",
            root.display()
        ));
    }
    Ok(())
}

/// `CGS_ENVS_DIR`, else the per-user app data dir (never a cache dir: users clear those).
pub fn default_root() -> Option<PathBuf> {
    let env = |k: &str| {
        std::env::var_os(k)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    if let Some(dir) = env("CGS_ENVS_DIR") {
        return Some(dir);
    }
    if cfg!(target_os = "macos") {
        return env("HOME").map(|h| h.join("Library/Application Support/HaloSight"));
    }
    if cfg!(windows) {
        return env("LOCALAPPDATA").map(|d| d.join("HaloSight"));
    }
    env("XDG_DATA_HOME")
        .or_else(|| env("HOME").map(|h| h.join(".local/share")))
        .map(|d| d.join("halosight"))
}

/// `<16 hex lock hash>-<16 hex op id>`: the only names the manager ever creates or deletes.
pub fn is_env_dir_name(name: &str) -> bool {
    name.len() == 33
        && name.as_bytes()[16] == b'-'
        && name
            .chars()
            .enumerate()
            .all(|(i, c)| i == 16 || c.is_ascii_hexdigit())
}

/// Strict allowlist check for managed environment group IDs (`[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}`).
pub fn is_safe_group_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_op_id(id: &str) -> bool {
    id.len() == 16 && id.chars().all(|c| c.is_ascii_hexdigit())
}

pub fn venv_python(env_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        env_dir.join("venv").join("Scripts").join("python.exe")
    } else {
        env_dir.join("venv").join("bin").join("python")
    }
}

fn find_on_path(exe: &str) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        format!("{exe}.exe")
    } else {
        exe.to_string()
    };
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|d| d.join(&name))
        .find(|p| p.is_file())
}

/// Recursive size of a directory (symlinks are not followed).
pub fn dir_size(path: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(path) else {
        return 0;
    };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

fn free_bytes(path: &Path) -> Option<u64> {
    let mut probe = path.to_path_buf();
    while !probe.exists() {
        probe = probe.parent()?.to_path_buf();
    }
    let probe = probe.canonicalize().ok()?;
    let disks = sysinfo::Disks::new_with_refreshed_list().ok()?;
    disks
        .iter()
        .filter(|d| probe.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(|d| d.available_space())
}

/// One spawned command of an install. `program` and `args` never contain request text.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub phase: &'static str,
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

/// One pinned uv release asset (`toolkits/envs/uv-pins.txt`).
#[derive(Clone, Debug, PartialEq)]
pub struct UvPin {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    pub url: String,
}

/// The uv release asset for this host; Linux uses the static musl build (no glibc floor).
pub fn host_uv_asset() -> Option<&'static str> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "uv-x86_64-unknown-linux-musl.tar.gz",
        ("linux", "aarch64") => "uv-aarch64-unknown-linux-musl.tar.gz",
        ("macos", "x86_64") => "uv-x86_64-apple-darwin.tar.gz",
        ("macos", "aarch64") => "uv-aarch64-apple-darwin.tar.gz",
        ("windows", "x86_64") => "uv-x86_64-pc-windows-msvc.zip",
        ("windows", "aarch64") => "uv-aarch64-pc-windows-msvc.zip",
        _ => return None,
    })
}

/// Parse a pins file (version line, then `<sha256>  <asset>` lines) for one asset.
pub fn uv_pin_for(pins: &str, asset: &str) -> Option<UvPin> {
    let mut lines = pins
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'));
    let version = lines.next()?.to_string();
    let sha256 = lines.find_map(|l| {
        let (h, a) = l.split_once("  ")?;
        (a.trim() == asset && h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| h.to_ascii_lowercase())
    })?;
    Some(UvPin {
        url: format!("{UV_RELEASES}/{version}/{asset}"),
        version,
        asset: asset.to_string(),
        sha256,
    })
}

fn uv_exe() -> &'static str {
    if cfg!(windows) {
        "uv.exe"
    } else {
        "uv"
    }
}

/// Check `bytes` against the pin's sha256, then unpack only the `uv` binary into
/// `<tools_dir>/<version>/` through a staging dir named by `tag`. Nothing is unpacked on a
/// mismatch, and a failure leaves no partial dir. A dir already in place (another op won) is kept.
pub fn install_uv_archive(
    bytes: &[u8],
    pin: &UvPin,
    tools_dir: &Path,
    tag: &str,
) -> Result<PathBuf, String> {
    let got = cgs_core::derived_cache::sha256_hex(bytes);
    if got != pin.sha256 {
        return Err(format!(
            "{} failed its sha256 check (expected {}, got {got}); nothing was installed.",
            pin.asset, pin.sha256
        ));
    }
    let dest = tools_dir.join(&pin.version);
    let exe = dest.join(uv_exe());
    if exe.is_file() {
        return Ok(exe);
    }
    let tmp = tools_dir.join(format!(".{}-{tag}", pin.version));
    let res = (|| -> Result<(), String> {
        let data = archive_member(bytes, &pin.asset, uv_exe())?;
        std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        std::fs::write(tmp.join(uv_exe()), data).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(tmp.join(uv_exe()), std::fs::Permissions::from_mode(0o755))
                .map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    match res {
        Ok(()) => Ok(exe),
        Err(_) if exe.is_file() => Ok(exe),
        Err(e) => Err(format!("Could not unpack {}: {e}", pin.asset)),
    }
}

/// The bytes of the regular file whose last path component is `name`, from a `.zip` or `.tar.gz`.
fn archive_member(bytes: &[u8], asset: &str, name: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let last = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or("").to_string();
    if asset.ends_with(".zip") {
        let mut zip =
            zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
            if f.is_file() && f.name().is_ok_and(|n| last(&n) == name) {
                let mut out = Vec::new();
                f.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
    } else {
        // Minimal ustar/GNU reader: 512-byte headers, octal size, data padded to 512.
        let mut r = flate2::read::GzDecoder::new(bytes);
        let mut hdr = [0u8; 512];
        loop {
            r.read_exact(&mut hdr).map_err(|e| e.to_string())?;
            if hdr.iter().all(|b| *b == 0) {
                break;
            }
            let field = |a: usize, b: usize| {
                String::from_utf8_lossy(&hdr[a..b])
                    .trim_matches(|c: char| c == '\0' || c == ' ')
                    .to_string()
            };
            let size = u64::from_str_radix(&field(124, 136), 8)
                .map_err(|_| "corrupt tar header".to_string())?;
            let padded = size.div_ceil(512) * 512;
            if matches!(hdr[156], b'0' | 0) && last(&field(0, 100)) == name {
                let mut out = vec![0u8; size as usize];
                r.read_exact(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
            std::io::copy(&mut (&mut r).take(padded), &mut std::io::sink())
                .map_err(|e| e.to_string())?;
        }
    }
    Err(format!("{asset} has no {name}"))
}

/// GET `url` into memory, capped at `UV_MAX_DOWNLOAD`.
async fn download_capped(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(NET_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut resp = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download of {url} failed: {e}"))?;
    let mut out = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Download of {url} failed: {e}"))?
    {
        out.extend_from_slice(&chunk);
        if out.len() > UV_MAX_DOWNLOAD {
            return Err(format!(
                "Download of {url} is larger than expected; refused."
            ));
        }
    }
    Ok(out)
}

/// Test hook for the reachability check.
#[derive(Clone, Debug)]
pub enum NetCheck {
    Real,
    Fixed(Result<(), String>),
}

enum LockError {
    Busy,
    Io(std::io::Error),
}

struct GroupLock {
    file: std::fs::File,
}

impl Drop for GroupLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

fn try_lock_file(path: &Path) -> Result<GroupLock, LockError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(LockError::Io)?;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(path)
        .map_err(LockError::Io)?;
    match file.try_lock() {
        Ok(()) => Ok(GroupLock { file }),
        Err(std::fs::TryLockError::WouldBlock) => Err(LockError::Busy),
        Err(std::fs::TryLockError::Error(e)) => Err(LockError::Io(e)),
    }
}

pub struct Op {
    pub id: String,
    pub group: String,
    pub kind: String,
    cancel: CancellationToken,
    finished: AtomicBool,
}

const TOOL_PROBE_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Default)]
struct ToolProbeCache {
    git_checked_at: Option<(std::time::Instant, bool)>,
    git_lfs_checked_at: Option<(std::time::Instant, bool)>,
}

/// Return true when `<root>/python` already holds a `uv`-managed CPython matching `python_version`
/// (`major.minor`).
pub fn has_cached_managed_python(root: &Path, python_version: &str) -> bool {
    let py_dir = root.join("python");
    let Ok(rd) = std::fs::read_dir(&py_dir) else {
        return false;
    };
    let ver = parse_python_major_minor(python_version)
        .map(|(maj, min)| format!("{maj}.{min}"))
        .unwrap_or_else(|| python_version.trim().to_string());
    let dot_pat = format!("-{ver}.");
    let dash_pat = format!("-{ver}-");
    let prefix_dot = format!("{ver}.");
    rd.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || name == "bin" {
            return false;
        }
        let matches_ver = name.contains(&dot_pat)
            || name.contains(&dash_pat)
            || name == ver
            || name.starts_with(&prefix_dot);
        matches_ver && entry.path().is_dir()
    })
}

pub struct EnvsManager {
    root: Option<PathBuf>,
    groups: Vec<GroupSpec>,
    uv_override: Option<PathBuf>,
    /// uv to fetch when none is found; `None` on hosts without a pinned build.
    uv_pin: Option<UvPin>,
    /// Dir that may hold the pinned archive shipped with the app (`toolkits/envs`), used before
    /// any download.
    uv_bundle_dir: Option<PathBuf>,
    uv_search_path: bool,
    shared: bool,
    net: NetCheck,
    timeout: Duration,
    ops: Mutex<HashMap<String, Arc<Op>>>,
    seq: AtomicU64,
    /// Monotonic counter incremented whenever a managed environment is activated, removed,
    /// or its cache is cleared so status-probe caches invalidate immediately.
    generation: AtomicU64,
    /// Short-TTL cache for `git` / `git-lfs` availability so idle `GET /api/envs` polls
    /// do not fork subprocesses on every tick.
    tool_probe_cache: Mutex<ToolProbeCache>,
}

enum StepEnd {
    Ok,
    Failed(Option<i32>, String),
    Cancelled,
    TimedOut,
}

impl EnvsManager {
    pub fn new(root: Option<PathBuf>, groups: Vec<GroupSpec>) -> Self {
        Self {
            root,
            groups,
            uv_override: None,
            uv_pin: host_uv_asset().and_then(|a| uv_pin_for(UV_PINS, a)),
            uv_bundle_dir: None,
            uv_search_path: true,
            shared: false,
            net: NetCheck::Real,
            timeout: UV_TIMEOUT,
            ops: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            tool_probe_cache: Mutex::new(ToolProbeCache::default()),
        }
    }

    /// Monotonic environment-mutation generation counter for status-probe cache validation.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    /// Increment the environment generation counter, invalidating cached status probes.
    pub fn bump_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn from_env() -> Self {
        let mut m = Self::new(default_root(), bundled_groups());
        m.uv_bundle_dir = crate::labs_api::locate_toolkits_dir().map(|d| d.join("envs"));
        m.shared = shared_from_env();
        m
    }

    /// Opt in to shared group-readable (`0750` / `2750`) permissions instead of private `0700`.
    pub fn with_shared(mut self, shared: bool) -> Self {
        self.shared = shared;
        self
    }

    pub fn is_shared(&self) -> bool {
        self.shared
    }

    /// Test hook: no `CGS_UV` or `PATH` lookup, and fetch uv from `pin` (bundle dir first).
    pub fn with_uv_bootstrap_only(
        mut self,
        pin: Option<UvPin>,
        bundle_dir: Option<PathBuf>,
    ) -> Self {
        self.uv_pin = pin;
        self.uv_bundle_dir = bundle_dir;
        self.uv_search_path = false;
        self
    }

    pub fn with_uv(mut self, uv: PathBuf) -> Self {
        self.uv_override = Some(uv);
        self
    }

    pub fn with_net_check(mut self, net: NetCheck) -> Self {
        self.net = net;
        self
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn root(&self) -> Option<&Path> {
        self.root.as_deref()
    }

    pub fn group(&self, id: &str) -> Option<&GroupSpec> {
        if !is_safe_group_id(id) {
            return None;
        }
        self.groups.iter().find(|g| g.id == id)
    }

    fn group_dir(&self, id: &str) -> Option<PathBuf> {
        if !is_safe_group_id(id) {
            return None;
        }
        Some(self.root.as_ref()?.join("envs").join(id))
    }

    fn lock_path(&self, id: &str) -> Option<PathBuf> {
        if !is_safe_group_id(id) {
            return None;
        }
        Some(self.root.as_ref()?.join("locks").join(format!("{id}.lock")))
    }

    fn try_lock_group(&self, group: &str) -> Result<GroupLock, LockError> {
        let Some(path) = self.lock_path(group) else {
            return Err(LockError::Io(std::io::Error::other("no root")));
        };
        try_lock_file(&path)
    }

    fn try_lock_all_groups(&self) -> Result<Vec<GroupLock>, LockError> {
        let Some(root) = self.root.as_ref() else {
            return Ok(Vec::new());
        };
        let mut paths: std::collections::BTreeSet<PathBuf> = self
            .groups
            .iter()
            .filter_map(|g| self.lock_path(&g.id))
            .collect();
        if let Ok(rd) = std::fs::read_dir(root.join("locks")) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) == Some("lock") && p.is_file() {
                    paths.insert(p);
                }
            }
        }
        let mut locks = Vec::with_capacity(paths.len());
        for p in paths {
            locks.push(try_lock_file(&p)?);
        }
        Ok(locks)
    }

    fn read_pointer(&self, id: &str, file: &str) -> Option<String> {
        let name = std::fs::read_to_string(self.group_dir(id)?.join(file)).ok()?;
        let name = name.trim().to_string();
        is_env_dir_name(&name).then_some(name)
    }

    /// The live env dir of a group, if `current` names a valid existing dir.
    pub fn current_dir(&self, id: &str) -> Option<PathBuf> {
        let dir = self.group_dir(id)?.join(self.read_pointer(id, "current")?);
        dir.is_dir().then_some(dir)
    }

    fn root_is_safe_to_execute(&self) -> bool {
        let Some(_root) = self.root.as_deref() else {
            return false;
        };
        #[cfg(unix)]
        if let Ok(mode) = dir_mode(_root) {
            if mode & 0o002 != 0 {
                tracing::warn!(
                    "Ignoring world-writable environments root: {}",
                    _root.display()
                );
                return false;
            }
            if self.shared && (mode & 0o020 != 0) {
                tracing::warn!(
                    "Ignoring group-writable shared environments root: {} (expected 0750 or 2750)",
                    _root.display()
                );
                return false;
            }
        }
        true
    }

    /// Interpreter of a group's installed managed env. `None` when `CGS_PYTHON` is set (it
    /// overrides every group, for HPC deployments and fixtures) or the env is not installed;
    /// callers then use their usual resolution, which honours `CGS_PYTHON` first.
    pub fn managed_python_for_group(&self, id: &str) -> Option<PathBuf> {
        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return None;
        }
        if !self.root_is_safe_to_execute() {
            return None;
        }
        Some(venv_python(&self.current_dir(id)?)).filter(|p| p.is_file())
    }

    /// Group and interpreter of the installed managed env a toolkit runs in (see
    /// `managed_python_for_group`); `None` also when the toolkit has no group.
    pub fn managed_python_for_toolkit(&self, id: &str) -> Option<(&'static str, PathBuf)> {
        let group = group_for_toolkit(id)?;
        Some((group, self.managed_python_for_group(group)?))
    }

    /// Interpreter a run of toolkit `id` uses: its installed managed env, else `fallback()` (the
    /// old chain, which honours `CGS_PYTHON`). The group is `None` for the fallback.
    pub fn toolkit_python(
        &self,
        id: &str,
        fallback: impl FnOnce() -> String,
    ) -> (String, Option<&'static str>) {
        match self.managed_python_for_toolkit(id) {
            Some((g, p)) => (p.to_string_lossy().into_owned(), Some(g)),
            None => (fallback(), None),
        }
    }

    /// Every installed managed env (group, interpreter): a cache key for probes.
    pub fn installed_envs(&self) -> Vec<(&'static str, String)> {
        self.managed_groups(TOOLKIT_GROUPS.iter().map(|(k, _)| *k))
    }

    /// Installed managed envs (group, interpreter) that any of `ids` runs in, once per group.
    pub fn managed_groups<'a>(
        &self,
        ids: impl IntoIterator<Item = &'a str>,
    ) -> Vec<(&'static str, String)> {
        let mut out: Vec<(&'static str, String)> = Vec::new();
        for id in ids {
            if let Some((g, p)) = self.managed_python_for_toolkit(id) {
                if !out.iter().any(|(h, _)| *h == g) {
                    out.push((g, p.to_string_lossy().into_owned()));
                }
            }
        }
        out
    }

    /// uv binary: test override, `CGS_UV`, the pinned `<root>/tools/uv/<version>/uv`,
    /// `<root>/tools/uv/uv`, then `PATH`. `None` means the next op fetches the pinned uv.
    pub fn find_uv(&self) -> Option<PathBuf> {
        if let Some(p) = &self.uv_override {
            return Some(p.clone());
        }
        if let Some(p) = self.cgs_uv().map(PathBuf::from) {
            return p.is_file().then_some(p);
        }
        if self.root_is_safe_to_execute() {
            if let Some(tools) = self.root.as_ref().map(|r| r.join("tools").join("uv")) {
                let pinned = self.uv_pin.as_ref().map(|p| tools.join(&p.version));
                for dir in pinned.into_iter().chain([tools.clone()]) {
                    let p = dir.join(uv_exe());
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
        self.uv_search_path.then(|| find_on_path("uv")).flatten()
    }

    /// `CGS_UV`, unless the test hook turned host lookups off.
    fn cgs_uv(&self) -> Option<OsString> {
        std::env::var_os("CGS_UV").filter(|v| self.uv_search_path && !v.is_empty())
    }

    /// The uv the next op would fetch: only when none is found, and never when `CGS_UV` is set
    /// (a wrong `CGS_UV` stays an error rather than silently triggering a download).
    fn bootstrap_pin(&self) -> Option<UvPin> {
        if self.cgs_uv().is_some() || self.find_uv().is_some() {
            return None;
        }
        self.uv_pin.clone()
    }

    /// Fetch the pinned uv: the archive shipped in `toolkits/envs` if present, else the release
    /// download; either way the sha256 is checked before anything is unpacked.
    async fn bootstrap_uv(
        &self,
        pin: &UvPin,
        tag: &str,
        cancel: &CancellationToken,
        frame: &mut impl FnMut(Value),
    ) -> Result<PathBuf, (String, bool)> {
        let tools = self
            .root
            .as_ref()
            .ok_or(("No app data directory".to_string(), false))?
            .join("tools")
            .join("uv");
        std::fs::create_dir_all(&tools).map_err(|e| (e.to_string(), false))?;
        #[cfg(unix)]
        if self.shared {
            if let Some(root) = self.root.as_deref() {
                set_shared_dir_mode(&root.join("tools")).map_err(|e| (e, false))?;
                set_shared_dir_mode(&tools).map_err(|e| (e, false))?;
            }
        }
        let bundled = self
            .uv_bundle_dir
            .as_ref()
            .map(|d| d.join(&pin.asset))
            .filter(|p| p.is_file());
        let bytes = if let Some(p) = bundled {
            frame(
                json!({ "t": "log", "line": format!("Using the bundled uv {} ({})", pin.version, p.display()) }),
            );
            std::fs::read(&p).map_err(|e| (e.to_string(), false))?
        } else {
            frame(
                json!({ "t": "log", "line": format!("uv not found; downloading uv {} from {}", pin.version, pin.url) }),
            );
            tokio::select! {
                _ = cancel.cancelled() => return Err(("Cancelled".into(), true)),
                r = download_capped(&pin.url) => r.map_err(|e| (e, false))?,
            }
        };
        let exe = install_uv_archive(&bytes, pin, &tools, tag).map_err(|e| (e, false))?;
        #[cfg(unix)]
        if self.shared {
            if let Some(ver_dir) = exe.parent() {
                set_shared_dir_mode(ver_dir).map_err(|e| (e, false))?;
            }
        }
        frame(
            json!({ "t": "log", "line": format!("sha256 ok; uv {} installed at {}", pin.version, exe.display()) }),
        );
        Ok(exe)
    }

    /// The commands that build `env_dir` from the group's bundled lock using `python_version`.
    /// Pure; exposed for tests.
    pub fn plan_with_python(
        &self,
        uv: &Path,
        env_dir: &Path,
        python_version: &str,
    ) -> Vec<Step> {
        let project = env_dir.join("project");
        let s = |v: &[&str]| v.iter().map(OsString::from).collect::<Vec<_>>();
        let sync = |extra: &[&str]| {
            let mut a = s(&[
                "sync",
                "--frozen",
                "--no-install-project",
                "--managed-python",
                "--python",
            ]);
            a.push(python_version.into());
            a.extend(s(&["--no-progress", "--color", "never", "--project"]));
            a.push(project.clone().into_os_string());
            a.extend(s(extra));
            a
        };
        let mut selftest = s(&["-I", "-c", SELFTEST_PY]);
        selftest.push(project.join("pyproject.toml").into_os_string());
        selftest.push(env_dir.join("selftest.json").into_os_string());
        vec![
            Step {
                phase: "python",
                program: uv.to_path_buf(),
                // `--no-bin`: never drop a `python3.x` shim into the user's ~/.local/bin.
                args: s(&[
                    "python",
                    "install",
                    python_version,
                    "--no-bin",
                    "--no-progress",
                    "--color",
                    "never",
                ]),
            },
            Step {
                phase: "sync",
                program: uv.to_path_buf(),
                args: sync(&[]),
            },
            Step {
                phase: "verify",
                program: uv.to_path_buf(),
                args: sync(&["--check"]),
            },
            Step {
                phase: "selftest",
                program: venv_python(env_dir),
                args: selftest,
            },
        ]
    }

    /// The commands that build `env_dir` for a specific `GroupSpec` using its configured Python
    /// version.
    pub fn plan_for_group(&self, spec: &GroupSpec, uv: &Path, env_dir: &Path) -> Vec<Step> {
        self.plan_with_python(uv, env_dir, spec.python_version())
    }

    /// The commands that build `env_dir` with the default `PYTHON_VERSION`. Pure; exposed for tests.
    pub fn plan(&self, uv: &Path, env_dir: &Path) -> Vec<Step> {
        self.plan_with_python(uv, env_dir, PYTHON_VERSION)
    }

    /// Cleared environment plus an allowlist (PATH, home, temp, proxies, CA bundles), then uv's
    /// own settings pointing into the managed root.
    pub fn step_env(&self, env_dir: &Path) -> Vec<(OsString, OsString)> {
        const KEEP: &[&str] = &[
            "PATH",
            "HOME",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "SYSTEMROOT",
            "SYSTEMDRIVE",
            "TMPDIR",
            "TEMP",
            "TMP",
            "LANG",
            "LC_ALL",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "ALL_PROXY",
            "http_proxy",
            "https_proxy",
            "no_proxy",
            "all_proxy",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        ];
        let mut env: Vec<(OsString, OsString)> = KEEP
            .iter()
            .filter_map(|k| std::env::var_os(k).map(|v| (OsString::from(k), v)))
            .collect();
        let root = self.root.clone().unwrap_or_default();
        for (k, v) in [
            ("UV_NO_CONFIG", OsString::from("1")),
            ("UV_PYTHON_DOWNLOADS", "automatic".into()),
            (
                "UV_CACHE_DIR",
                root.join("cache").join("uv").into_os_string(),
            ),
            (
                "UV_PYTHON_INSTALL_DIR",
                root.join("python").into_os_string(),
            ),
            (
                "UV_PYTHON_BIN_DIR",
                root.join("python").join("bin").into_os_string(),
            ),
            (
                "UV_PROJECT_ENVIRONMENT",
                env_dir.join("venv").into_os_string(),
            ),
            ("GIT_TERMINAL_PROMPT", "0".into()),
            ("PYTHONUNBUFFERED", "1".into()),
            ("PYTHONNOUSERSITE", "1".into()),
        ] {
            env.push((OsString::from(k), v));
        }
        env
    }

    fn active_op(&self, group: &str) -> Option<Arc<Op>> {
        let ops = self.ops.lock().ok()?;
        ops.values()
            .find(|o| o.group == group && !o.finished.load(Ordering::SeqCst))
            .cloned()
    }

    pub fn is_running(&self, op_id: &str) -> bool {
        self.ops
            .lock()
            .ok()
            .and_then(|ops| ops.get(op_id).map(|o| !o.finished.load(Ordering::SeqCst)))
            .unwrap_or(false)
    }

    pub fn op_log_path(&self, op_id: &str) -> Option<PathBuf> {
        is_op_id(op_id).then(|| {
            self.root
                .as_ref()
                .map(|r| r.join("ops").join(format!("{op_id}.ndjson")))
        })?
    }

    fn new_op_id(&self) -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = self.seq.fetch_add(1, Ordering::SeqCst);
        lock_hash(&format!("{nanos}-{}-{seq}", std::process::id()))
    }

    /// Delete env dirs that neither `current` nor `previous` names (leftovers of a crash).
    fn sweep(&self, group: &str) {
        let Some(gdir) = self.group_dir(group).filter(|d| d.is_dir()) else {
            return;
        };
        let Ok(_lock) = self.try_lock_group(group) else {
            return;
        };
        if self.active_op(group).is_some() {
            return;
        }
        self.sweep_locked(&gdir, group);
    }

    /// Inner sweep; caller must hold the group lock (and know no op is running on `group`).
    fn sweep_locked(&self, gdir: &Path, group: &str) {
        let keep = [
            self.read_pointer(group, "current"),
            self.read_pointer(group, "previous"),
        ];
        let Ok(rd) = std::fs::read_dir(gdir) else {
            return;
        };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if is_env_dir_name(&name) && !keep.iter().flatten().any(|k| *k == name) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }

    fn ensure_root(&self) -> Result<PathBuf, String> {
        let root = self
            .root
            .clone()
            .ok_or("No app data directory: set CGS_ENVS_DIR")?;
        #[cfg(unix)]
        let pre_existing_mode = dir_mode(&root).ok();
        #[cfg(unix)]
        if let Some(mode) = pre_existing_mode {
            validate_root_mode(&root, mode, self.shared)?;
        }
        std::fs::create_dir_all(root.join("ops"))
            .map_err(|e| format!("Cannot create {}: {e}", root.display()))?;
        std::fs::create_dir_all(root.join("locks"))
            .map_err(|e| format!("Cannot create {}: {e}", root.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = dir_mode(&root).map_err(|e| e.to_string())?;
            validate_root_mode(&root, mode, self.shared && pre_existing_mode.is_some())?;
            if self.shared {
                if let Some(prev) = pre_existing_mode.filter(|m| m & 0o007 != 0) {
                    tracing::warn!(
                        "Tightening world permissions on shared environments root {} from {:04o} to {:04o}",
                        root.display(),
                        prev & 0o7777,
                        (prev & 0o2000) | 0o750
                    );
                }
                set_shared_dir_mode(&root)?;
                for sub in ["ops", "locks"] {
                    set_shared_dir_mode(&root.join(sub))?;
                }
            } else {
                if let Some(prev) = pre_existing_mode.filter(|m| m & 0o077 != 0) {
                    tracing::warn!(
                        "Tightening permissions on private environments root {} from {:04o} to 0700 (set {ENVS_SHARED_ENV}=1 for group-readable 0750 mode)",
                        root.display(),
                        prev & 0o7777
                    );
                }
                if (mode & 0o7777) != 0o700 {
                    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))
                        .map_err(|e| format!("Cannot set permissions on {}: {e}", root.display()))?;
                }
            }
        }
        Ok(root)
    }

    async fn check_network(&self, needs_github: bool) -> Result<(), String> {
        match &self.net {
            NetCheck::Fixed(r) => r.clone(),
            NetCheck::Real => {
                // reqwest honours HTTP(S)_PROXY, unlike a raw TCP connect.
                let client = reqwest::Client::builder()
                    .timeout(NET_TIMEOUT)
                    .build()
                    .map_err(|e| e.to_string())?;
                let mut hosts = vec![
                    "https://pypi.org/simple/",
                    "https://files.pythonhosted.org/",
                ];
                if needs_github {
                    hosts.push("https://github.com/");
                }
                for url in hosts {
                    client.head(url).send().await.map_err(|e| {
                        format!("Offline: cannot reach {url} ({e}). Installed environments keep working.")
                    })?;
                }
                Ok(())
            }
        }
    }

    fn probe_git_tools(
        &self,
        needs_git: bool,
        needs_git_lfs: bool,
        use_cache: bool,
    ) -> (bool, bool) {
        let git_available = if !needs_git {
            true
        } else if use_cache {
            let cached = self
                .tool_probe_cache
                .lock()
                .ok()
                .and_then(|g| g.git_checked_at)
                .filter(|(at, _)| at.elapsed() < TOOL_PROBE_TTL)
                .map(|(_, ok)| ok);
            if let Some(ok) = cached {
                ok
            } else {
                let ok = git_command_available(&["--version"]);
                if let Ok(mut g) = self.tool_probe_cache.lock() {
                    g.git_checked_at = Some((std::time::Instant::now(), ok));
                }
                ok
            }
        } else {
            git_command_available(&["--version"])
        };

        let git_lfs_ok = if !needs_git_lfs {
            true
        } else if !git_available {
            false
        } else if use_cache {
            let cached = self
                .tool_probe_cache
                .lock()
                .ok()
                .and_then(|g| g.git_lfs_checked_at)
                .filter(|(at, _)| at.elapsed() < TOOL_PROBE_TTL)
                .map(|(_, ok)| ok);
            if let Some(ok) = cached {
                ok
            } else {
                let ok = git_lfs_available();
                if let Ok(mut g) = self.tool_probe_cache.lock() {
                    g.git_lfs_checked_at = Some((std::time::Instant::now(), ok));
                }
                ok
            }
        } else {
            git_lfs_available()
        };

        (git_available, git_lfs_ok)
    }

    fn preflight_group_install_with_options(
        &self,
        spec: &GroupSpec,
        root_override: Option<&Path>,
        use_tool_cache: bool,
        shared_uv: Option<(bool, Option<&str>)>,
        shared_free_bytes: Option<Option<u64>>,
    ) -> GroupPreflightReport {
        let pkgs = parse_lock_for_python(&spec.lock, spec.python_version());
        let needs_git = pkgs.iter().any(|p| p.git);
        let needs_git_lfs = spec.needs_git_lfs();
        let (uv_found, uv_bootstrap_version) = match shared_uv {
            Some((found, boot)) => (found, boot.map(str::to_string)),
            None => {
                let found = self.find_uv().is_some();
                let boot = if found {
                    None
                } else {
                    self.bootstrap_pin().map(|p| p.version)
                };
                (found, boot)
            }
        };
        let (git_available, git_lfs_available) =
            self.probe_git_tools(needs_git, needs_git_lfs, use_tool_cache);
        let free = match shared_free_bytes {
            Some(v) => v,
            None => root_override.or(self.root.as_deref()).and_then(free_bytes),
        };
        let probe = PreflightProbe {
            os: HostOs::current(),
            uv_found,
            uv_bootstrap_version,
            git_available,
            git_lfs_available,
            free_bytes: free,
        };
        preflight_group_install_with_probe(spec, &probe)
    }

    /// Run pre-install dependency and disk checks for `spec`.
    pub fn preflight_group_install_spec(
        &self,
        spec: &GroupSpec,
        root_override: Option<&Path>,
    ) -> GroupPreflightReport {
        self.preflight_group_install_with_options(spec, root_override, false, None, None)
    }

    /// Run structured pre-install dependency, disk, and OS hint checks for `group`.
    pub fn preflight_group_install(
        &self,
        group: &str,
    ) -> Result<GroupPreflightReport, (StatusCode, String)> {
        let spec = self.group(group).ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!(
                    "Unknown environment {:?}",
                    crate::api_helpers::truncate_error_value(group, 64)
                ),
            )
        })?;
        Ok(self.preflight_group_install_spec(spec, None))
    }

    fn installed_python_version(cur: &Path) -> Option<String> {
        if let Ok(raw) = std::fs::read_to_string(cur.join("python_version")) {
            if let Some((maj, min)) = parse_python_major_minor(&raw) {
                return Some(format!("{maj}.{min}"));
            }
        }
        if let Ok(raw) = std::fs::read_to_string(cur.join("selftest.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                if let Some((maj, min)) = v
                    .get("python")
                    .and_then(Value::as_str)
                    .and_then(parse_python_major_minor)
                {
                    return Some(format!("{maj}.{min}"));
                }
            }
        }
        if let Ok(py_toml) = std::fs::read_to_string(cur.join("project").join("pyproject.toml")) {
            return Some(resolve_group_python_version(&py_toml));
        }
        None
    }

    /// Status of every bundled group (`GET /api/envs`).
    pub fn status(&self, sizes: bool) -> Value {
        let root = self.root.as_deref();
        let uv_path = self.find_uv();
        let uv_bootstrap = if uv_path.is_some() {
            None
        } else {
            self.bootstrap_pin().map(|p| p.version)
        };
        let free = root.and_then(free_bytes);
        let shared_uv = (uv_path.is_some(), uv_bootstrap.as_deref());
        let groups: Vec<Value> = self
            .groups
            .iter()
            .map(|g| self.group_status(g, shared_uv, free))
            .collect();
        let mut out = json!({
            "root": root.map(|r| r.display().to_string()),
            "shared": self.shared,
            "uv": uv_path.map(|p| p.display().to_string()),
            "uv_bootstrap": uv_bootstrap,
            "python": PYTHON_VERSION,
            "min_host_python": format!("{}.{}", MIN_HOST_PYTHON.0, MIN_HOST_PYTHON.1),
            "free_bytes": free,
            "groups": groups,
        });
        if sizes {
            if let Some(r) = root {
                out["python_bytes"] = json!(dir_size(&r.join("python")));
                out["cache_bytes"] = json!(dir_size(&r.join("cache")));
            }
        }
        out
    }

    fn group_status(
        &self,
        g: &GroupSpec,
        shared_uv: (bool, Option<&str>),
        shared_free_bytes: Option<u64>,
    ) -> Value {
        let op = self.active_op(&g.id);
        if op.is_none() {
            self.sweep(&g.id);
        }
        let pointer_exists = self
            .group_dir(&g.id)
            .is_some_and(|d| d.join("current").exists());
        let cur = self.current_dir(&g.id);
        let installed_lock = cur
            .as_ref()
            .and_then(|d| std::fs::read_to_string(d.join("project").join("uv.lock")).ok());
        let installed_py = cur.as_deref().and_then(Self::installed_python_version);
        let bundled_hash = g.lock_hash();
        let installed_hash = installed_lock.as_deref().map(lock_hash);
        let lock_changed = installed_hash.as_deref() != Some(bundled_hash.as_str());
        let python_changed = installed_py
            .as_deref()
            .is_some_and(|p| p != g.python_version());
        let state = match (&op, &cur) {
            (Some(_), _) => "installing",
            (None, None) if pointer_exists => "broken",
            (None, None) => "absent",
            (None, Some(d)) if !venv_python(d).is_file() => "broken",
            (None, Some(_)) if lock_changed || python_changed => "update-available",
            _ => "ready",
        };
        let bundled = version_map_for_python(&g.lock, g.python_version());
        let inst_py_for_lock = installed_py.as_deref().unwrap_or(g.python_version());
        let installed = installed_lock
            .as_deref()
            .map(|l| version_map_for_python(l, inst_py_for_lock))
            .unwrap_or_default();
        let pkgs = parse_lock_for_python(&g.lock, g.python_version());
        let packages: Vec<Value> = g
            .direct_deps()
            .iter()
            .map(|n| {
                json!({
                    "name": n,
                    "version": bundled.get(n),
                    "installed_version": installed.get(n),
                    "git": pkgs.iter().any(|p| normalize_name(&p.name) == *n && p.git),
                })
            })
            .collect();
        let mut changes: Vec<Value> = match installed_lock.as_deref() {
            Some(old) if state == "update-available" => {
                lock_changes_for_python(old, &g.lock, inst_py_for_lock, g.python_version())
                    .into_iter()
                    .map(|(n, a, b)| json!({ "name": n, "from": a, "to": b }))
                    .collect()
            }
            _ => Vec::new(),
        };
        if state == "update-available" && python_changed {
            changes.insert(
                0,
                json!({
                    "name": "python",
                    "from": installed_py,
                    "to": g.python_version(),
                }),
            );
        }
        let read_json = |f: &str| {
            cur.as_ref()
                .and_then(|d| std::fs::read_to_string(d.join(f)).ok())
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        };
        let preflight = self.preflight_group_install_with_options(
            g,
            None,
            true,
            Some(shared_uv),
            Some(shared_free_bytes),
        );
        json!({
            "id": g.id,
            "description": g.description(),
            "python_version": g.python_version(),
            "installed_python_version": installed_py,
            "state": state,
            "bundled_lock": bundled_hash,
            "installed_lock": installed_hash,
            "size_bytes": read_json("size.json").and_then(|v| v.get("bytes").cloned()),
            "download_estimate_bytes": pkgs.iter().map(|p| p.download_bytes).sum::<u64>(),
            "locked_packages": pkgs.len(),
            "packages": packages,
            "changes": changes,
            "selftest": read_json("selftest.json"),
            "preflight": preflight,
            "op": op.map(|o| json!({ "id": o.id, "kind": o.kind })),
            "last_error": self
                .group_dir(&g.id)
                .and_then(|d| std::fs::read_to_string(d.join("last_error.json")).ok())
                .and_then(|t| serde_json::from_str::<Value>(&t).ok()),
        })
    }

    /// Start install/update/repair of a group. Returns the op id.
    pub async fn start(
        self: &Arc<Self>,
        group: &str,
        kind: &str,
    ) -> Result<String, (StatusCode, String)> {
        let spec = self.group(group).cloned().ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!(
                    "Unknown environment {:?}",
                    crate::api_helpers::truncate_error_value(group, 64)
                ),
            )
        })?;
        let uv = self.find_uv();
        let bootstrap = self.bootstrap_pin();
        if uv.is_none() && bootstrap.is_none() {
            let preflight = self.preflight_group_install_spec(&spec, None);
            return Err(preflight.blocking_http_error().unwrap_or_else(|| {
                (
                    StatusCode::CONFLICT,
                    format!(
                        "uv was not found and no bundled bootstrap archive is available for this platform. {}.",
                        uv_install_hint(HostOs::current())
                    ),
                )
            }));
        }
        let root = self.ensure_root().map_err(|e| (StatusCode::CONFLICT, e))?;
        let preflight = self.preflight_group_install_spec(&spec, Some(&root));
        if let Some(err) = preflight.blocking_http_error() {
            return Err(err);
        }
        let needs_github = preflight.needs_git
            || !has_cached_managed_python(&root, spec.python_version())
            || preflight.uv_auto_bootstrap;
        self.check_network(needs_github)
            .await
            .map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;

        let (op, group_lock) = {
            let mut ops = self
                .ops
                .lock()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "lock".to_string()))?;
            let running: Vec<&Arc<Op>> = ops
                .values()
                .filter(|o| !o.finished.load(Ordering::SeqCst))
                .collect();
            if running.iter().any(|o| o.group == group) {
                return Err((
                    StatusCode::CONFLICT,
                    format!("An operation on {group} is already running."),
                ));
            }
            if running.len() >= MAX_CONCURRENT_OPS {
                return Err((
                    StatusCode::CONFLICT,
                    "Two environment operations are already running.".into(),
                ));
            }
            let group_lock = match self.try_lock_group(group) {
                Ok(l) => l,
                Err(LockError::Busy) => {
                    return Err((
                        StatusCode::CONFLICT,
                        format!("An operation on {group} is already running."),
                    ));
                }
                Err(LockError::Io(e)) => {
                    return Err((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Cannot lock environment {group}: {e}"),
                    ));
                }
            };
            ops.retain(|_, o| !o.finished.load(Ordering::SeqCst));
            let op = Arc::new(Op {
                id: self.new_op_id(),
                group: group.to_string(),
                kind: kind.to_string(),
                cancel: CancellationToken::new(),
                finished: AtomicBool::new(false),
            });
            ops.insert(op.id.clone(), op.clone());
            (op, group_lock)
        };
        let log_path = root.join("ops").join(format!("{}.ndjson", op.id));
        let log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| {
                op.finished.store(true, Ordering::SeqCst);
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Cannot write op log: {e}"),
                )
            })?;
        let mgr = self.clone();
        let op_id = op.id.clone();
        tokio::spawn(async move { mgr.run_op(op, spec, uv, bootstrap, log, group_lock).await });
        Ok(op_id)
    }

    async fn run_op(
        self: Arc<Self>,
        op: Arc<Op>,
        spec: GroupSpec,
        uv: Option<PathBuf>,
        bootstrap: Option<UvPin>,
        mut log: std::fs::File,
        group_lock: GroupLock,
    ) {
        let mut frame = |v: Value| {
            let _ = writeln!(log, "{v}");
            let _ = log.flush();
        };
        let gdir = self.group_dir(&spec.id).unwrap_or_default();
        let dir_name = format!("{}-{}", spec.lock_hash(), op.id);
        let env_dir = gdir.join(&dir_name);
        frame(json!({ "t": "start", "group": spec.id, "kind": op.kind, "lock": spec.lock_hash() }));
        let result: Result<(), (String, bool)> = async {
            let project = env_dir.join("project");
            std::fs::create_dir_all(&project).map_err(|e| (e.to_string(), false))?;
            #[cfg(unix)]
            if self.shared {
                if let Some(root) = self.root.as_deref() {
                    set_shared_dir_mode(&root.join("envs")).map_err(|e| (e, false))?;
                    set_shared_dir_mode(&gdir).map_err(|e| (e, false))?;
                    set_shared_dir_mode(&env_dir).map_err(|e| (e, false))?;
                    set_shared_dir_mode(&project).map_err(|e| (e, false))?;
                }
            }
            std::fs::write(project.join("pyproject.toml"), &spec.pyproject)
                .map_err(|e| (e.to_string(), false))?;
            std::fs::write(project.join("uv.lock"), &spec.lock)
                .map_err(|e| (e.to_string(), false))?;
            std::fs::write(env_dir.join("python_version"), spec.python_version())
                .map_err(|e| (e.to_string(), false))?;
            if spec.needs_git_lfs() && !git_lfs_available() {
                return Err((GIT_LFS_MISSING_MSG.to_string(), false));
            }
            let deadline = tokio::time::Instant::now() + self.timeout;
            let extra = usize::from(bootstrap.is_some());
            let total = self.plan_for_group(&spec, Path::new("uv"), &env_dir).len() + extra;
            let uv = match (uv, &bootstrap) {
                (Some(uv), _) => uv,
                (None, Some(pin)) => {
                    frame(json!({ "t": "phase", "phase": "uv", "step": 1, "of": total }));
                    tokio::time::timeout_at(
                        deadline,
                        self.bootstrap_uv(pin, &op.id, &op.cancel, &mut frame),
                    )
                    .await
                    .map_err(|_| ("Timed out fetching uv".to_string(), false))??
                }
                (None, None) => return Err(("uv was not found".into(), false)),
            };
            let steps = self.plan_for_group(&spec, &uv, &env_dir);
            let env = self.step_env(&env_dir);
            for (i, step) in steps.iter().enumerate() {
                frame(
                    json!({ "t": "phase", "phase": step.phase, "step": i + 1 + extra, "of": total }),
                );
                let mut cmd = tokio::process::Command::new(&step.program);
                cmd.args(&step.args)
                    .env_clear()
                    .envs(env.iter().cloned())
                    .current_dir(&env_dir)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);
                #[cfg(unix)]
                cmd.process_group(0);
                match run_step(cmd, &mut frame, &op.cancel, deadline).await {
                    Ok(StepEnd::Ok) => {}
                    Ok(StepEnd::Failed(code, reason)) => {
                        let why = if reason.is_empty() {
                            String::new()
                        } else {
                            format!(": {reason}")
                        };
                        return Err((
                            format!(
                                "{} failed (exit code {}){why}",
                                step.phase,
                                code.map_or("none".into(), |c| c.to_string())
                            ),
                            false,
                        ))
                    }
                    Ok(StepEnd::Cancelled) => return Err(("Cancelled".into(), true)),
                    Ok(StepEnd::TimedOut) => {
                        return Err((
                            format!("Timed out after {} min", self.timeout.as_secs() / 60),
                            false,
                        ))
                    }
                    Err(e) => return Err((e, false)),
                }
            }
            let size = dir_size(&env_dir);
            let _ = std::fs::write(
                env_dir.join("size.json"),
                json!({ "bytes": size }).to_string(),
            );
            self.commit(&spec.id, &dir_name)
                .map_err(|e| (format!("Could not activate the environment: {e}"), false))?;
            Ok(())
        }
        .await;
        match result {
            Ok(()) => {
                if let Some(d) = self.group_dir(&spec.id) {
                    let _ = std::fs::remove_file(d.join("last_error.json"));
                }
                frame(json!({ "t": "done", "ok": true, "cancelled": false, "error": null }))
            }
            Err((err, cancelled)) => {
                if !cancelled {
                    if let Some(d) = self.group_dir(&spec.id) {
                        let _ = std::fs::create_dir_all(&d);
                        let _ = std::fs::write(
                            d.join("last_error.json"),
                            json!({ "error": err, "op": op.kind, "at_ms": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |t| t.as_millis() as u64) }).to_string(),
                        );
                    }
                }
                // The child is already reaped; the fresh dir is never `current`, so delete it.
                if self.read_pointer(&spec.id, "current").as_deref() != Some(dir_name.as_str()) {
                    let _ = std::fs::remove_dir_all(&env_dir);
                }
                frame(json!({ "t": "done", "ok": false, "cancelled": cancelled, "error": err }));
            }
        }
        drop(group_lock);
        op.finished.store(true, Ordering::SeqCst);
    }

    /// Flip `current` to the new dir (write then rename), keep the old one as `previous`.
    fn commit(&self, group: &str, dir_name: &str) -> std::io::Result<()> {
        let gdir = self
            .group_dir(group)
            .ok_or_else(|| std::io::Error::other("no root"))?;
        let old = self.read_pointer(group, "current");
        let tmp = gdir.join("current.tmp");
        std::fs::write(&tmp, dir_name)?;
        std::fs::rename(&tmp, gdir.join("current"))?;
        if let Some(old) = old.filter(|o| o != dir_name) {
            std::fs::write(gdir.join("previous"), old)?;
        }
        self.sweep_locked(&gdir, group);
        self.bump_generation();
        Ok(())
    }

    pub fn cancel(&self, op_id: &str) -> bool {
        let ops = self.ops.lock();
        match ops.ok().and_then(|o| o.get(op_id).cloned()) {
            Some(op) if !op.finished.load(Ordering::SeqCst) => {
                op.cancel.cancel();
                true
            }
            _ => false,
        }
    }

    /// Delete a group's environments. Returns the bytes freed.
    pub fn remove(&self, group: &str) -> Result<u64, (StatusCode, String)> {
        self.group(group).ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!(
                    "Unknown environment {:?}",
                    crate::api_helpers::truncate_error_value(group, 64)
                ),
            )
        })?;
        if self.active_op(group).is_some() {
            return Err((
                StatusCode::CONFLICT,
                format!("An operation on {group} is running."),
            ));
        }
        let has_dir = self.group_dir(group).is_some_and(|d| d.is_dir());
        let has_lock = self.lock_path(group).is_some_and(|p| p.exists());
        if !has_dir && !has_lock {
            return Ok(0);
        }
        let _lock = self.try_lock_group(group).map_err(|e| match e {
            LockError::Busy => (
                StatusCode::CONFLICT,
                format!("An operation on {group} is running."),
            ),
            LockError::Io(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
        })?;
        if self.active_op(group).is_some() {
            return Err((
                StatusCode::CONFLICT,
                format!("An operation on {group} is running."),
            ));
        }
        let Some(gdir) = self.group_dir(group).filter(|d| d.is_dir()) else {
            return Ok(0);
        };
        let freed = dir_size(&gdir);
        std::fs::remove_dir_all(&gdir)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        self.bump_generation();
        Ok(freed)
    }

    /// Clear uv's download cache (never the managed Python or the envs).
    pub fn clear_cache(&self) -> Result<u64, (StatusCode, String)> {
        let has_running = |ops: &Mutex<HashMap<String, Arc<Op>>>| {
            ops.lock()
                .map(|o| o.values().any(|o| !o.finished.load(Ordering::SeqCst)))
                .unwrap_or(true)
        };
        if has_running(&self.ops) {
            return Err((
                StatusCode::CONFLICT,
                "An environment operation is running.".into(),
            ));
        }
        let Some(root) = self.root.as_ref().filter(|r| r.is_dir()) else {
            return Ok(0);
        };
        if !root.join("cache").is_dir() && !root.join("locks").is_dir() {
            return Ok(0);
        }
        let _locks = self.try_lock_all_groups().map_err(|e| match e {
            LockError::Busy => (
                StatusCode::CONFLICT,
                "An environment operation is running.".into(),
            ),
            LockError::Io(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
        })?;
        if has_running(&self.ops) {
            return Err((
                StatusCode::CONFLICT,
                "An environment operation is running.".into(),
            ));
        }
        let cache = root.join("cache");
        if !cache.is_dir() {
            return Ok(0);
        }
        let freed = dir_size(&cache);
        std::fs::remove_dir_all(&cache)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        self.bump_generation();
        Ok(freed)
    }
}

fn kill_group(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid.and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 1) {
        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        // SAFETY: SIGKILL to the step's own process group (`process_group(0)`).
        unsafe { kill(-pid, 9) };
    }
    #[cfg(not(unix))]
    let _ = pid;
}

fn git_command_available(args: &[&str]) -> bool {
    std::process::Command::new("git")
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .is_ok_and(|o| o.status.success())
}

async fn run_step(
    mut cmd: tokio::process::Command,
    frame: &mut impl FnMut(Value),
    cancel: &CancellationToken,
    deadline: tokio::time::Instant,
) -> Result<StepEnd, String> {
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start {:?}: {e}", cmd.as_std().get_program()))?;
    let pid = child.id();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    for pipe in [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        tokio::spawn(async move {
            // Bytes, not `lines()`: one non-UTF-8 line would end the reader and SIGPIPE the build.
            let mut lines = BufReader::new(pipe).split(b'\n');
            while let Ok(Some(raw)) = lines.next_segment().await {
                let line = String::from_utf8_lossy(&raw)
                    .trim_end_matches('\r')
                    .to_string();
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    // Last error-looking line of the step, so a failure names its cause and not only an exit code.
    let mut reason = String::new();
    let end = loop {
        tokio::select! {
            line = rx.recv() => match line {
                Some(line) => {
                    let l = line.trim();
                    if !l.is_empty() && (l.contains("error") || l.contains("Error") || l.contains("fatal")) {
                        reason = l.chars().take(240).collect();
                    }
                    frame(json!({ "t": "log", "line": line }))
                }
                None => break None,
            },
            _ = cancel.cancelled() => break Some(StepEnd::Cancelled),
            _ = tokio::time::sleep_until(deadline) => break Some(StepEnd::TimedOut),
        }
    };
    if let Some(end) = end {
        kill_group(pid);
        let _ = child.kill().await; // also reaps, so the dir can be deleted safely
        return Ok(end);
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    Ok(if status.success() {
        StepEnd::Ok
    } else {
        StepEnd::Failed(status.code(), reason)
    })
}

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct StatusQuery {
    #[serde(default)]
    pub sizes: Option<u8>,
}

const ENVS_STATUS_CACHE_CONTROL: &str = "private, no-cache";

pub(crate) fn compute_envs_status_etag(generation: u64, sizes: bool, payload: &Value) -> String {
    let mut canonical = payload.clone();
    if let Some(obj) = canonical.as_object_mut() {
        // `free_bytes` reflects live filesystem free space and can fluctuate between
        // consecutive polls without any environment state change; omit it from the
        // weak ETag input (RFC 9110 §8.8.3.2) so idle polls reliably receive 304.
        obj.remove("free_bytes");
        if let Some(groups) = obj.get_mut("groups").and_then(Value::as_array_mut) {
            for g in groups {
                if let Some(pf) = g.get_mut("preflight").and_then(Value::as_object_mut) {
                    pf.remove("free_bytes");
                    let first_failing_is_disk = pf
                        .get("checks")
                        .and_then(Value::as_array)
                        .and_then(|checks| {
                            checks
                                .iter()
                                .find(|c| c.get("ok").and_then(Value::as_bool) == Some(false))
                        })
                        .and_then(|c| c.get("id").and_then(Value::as_str))
                        == Some("disk_space");
                    let disk_blocking_reason = pf.get("disk_ok").and_then(Value::as_bool)
                        == Some(false)
                        && pf
                            .get("blocking_reason")
                            .and_then(Value::as_str)
                            .is_some_and(|s| s.starts_with("Not enough disk space:"));
                    if first_failing_is_disk || disk_blocking_reason {
                        pf.remove("blocking_reason");
                    }
                    if let Some(checks) = pf.get_mut("checks").and_then(Value::as_array_mut) {
                        for chk in checks {
                            if chk.get("id").and_then(Value::as_str) == Some("disk_space") {
                                if let Some(chk_obj) = chk.as_object_mut() {
                                    chk_obj.remove("message");
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let payload_bytes = serde_json::to_vec(&canonical).unwrap_or_default();
    let mut material = Vec::with_capacity(24 + payload_bytes.len());
    material.extend_from_slice(b"envs-v1:");
    material.extend_from_slice(&generation.to_le_bytes());
    material.push(u8::from(sizes));
    material.extend_from_slice(&payload_bytes);
    crate::compute_weak_sha256_etag(&material)
}

/// `GET /api/envs[?sizes=1]`
pub async fn envs_status_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(q): Query<StatusQuery>,
) -> Response {
    let mgr = state.envs.clone();
    let include_sizes = q.sizes == Some(1);
    match tokio::task::spawn_blocking(move || {
        let gen_before = mgr.generation();
        let status = mgr.status(include_sizes);
        let gen_after = mgr.generation();
        (gen_before.max(gen_after), status)
    })
    .await
    {
        Ok((generation, v)) => {
            let etag = compute_envs_status_etag(generation, include_sizes, &v);
            if crate::if_none_match_matches(&req_headers, &etag) {
                return crate::not_modified_response(&etag, ENVS_STATUS_CACHE_CONTROL);
            }
            let mut resp = Json(v).into_response();
            let headers = resp.headers_mut();
            headers.insert(
                crate::status_cache::X_CGS_CACHE_HEADER,
                HeaderValue::from_static("MISS"),
            );
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static(ENVS_STATUS_CACHE_CONTROL),
            );
            if let Ok(val) = HeaderValue::from_str(&etag) {
                headers.insert(header::ETAG, val);
            }
            resp
        }
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// `POST /api/envs/{group}/{install|update|repair|remove}`
pub async fn envs_action_handler(
    State(state): State<AppState>,
    AxPath((group, action)): AxPath<(String, String)>,
) -> Response {
    if let Some(resp) = crate::backends_install::install_gate(&state) {
        return resp;
    }
    match action.as_str() {
        "install" | "update" | "repair" => match state.envs.start(&group, &action).await {
            Ok(op_id) => {
                state.invalidate_status_probe_caches();
                (StatusCode::ACCEPTED, Json(json!({ "op_id": op_id }))).into_response()
            }
            Err((code, msg)) => json_error(code, msg),
        },
        "remove" => {
            let mgr = state.envs.clone();
            match tokio::task::spawn_blocking(move || mgr.remove(&group)).await {
                Ok(Ok(freed)) => {
                    state.invalidate_status_probe_caches();
                    Json(json!({ "ok": true, "freed_bytes": freed })).into_response()
                }
                Ok(Err((code, msg))) => json_error(code, msg),
                Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
            }
        }
        _ => json_error(
            StatusCode::NOT_FOUND,
            format!(
                "Unknown action {:?}",
                crate::api_helpers::truncate_error_value(&action, 64)
            ),
        ),
    }
}

/// `DELETE /api/envs/cache`
pub async fn envs_clear_cache_handler(State(state): State<AppState>) -> Response {
    if let Some(resp) = crate::backends_install::install_gate(&state) {
        return resp;
    }
    let mgr = state.envs.clone();
    match tokio::task::spawn_blocking(move || mgr.clear_cache()).await {
        Ok(Ok(freed)) => {
            state.invalidate_status_probe_caches();
            Json(json!({ "ok": true, "freed_bytes": freed })).into_response()
        }
        Ok(Err((code, msg))) => json_error(code, msg),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// `POST /api/envs/ops/{op}/cancel`
pub async fn envs_cancel_handler(
    State(state): State<AppState>,
    AxPath(op_id): AxPath<String>,
) -> Response {
    if let Some(resp) = crate::backends_install::install_gate(&state) {
        return resp;
    }
    if state.envs.cancel(&op_id) {
        Json(json!({ "ok": true })).into_response()
    } else {
        json_error(StatusCode::NOT_FOUND, "No running operation with that id")
    }
}

/// `GET /api/envs/ops/{op}/events`: the op log as NDJSON from the start, following it until the
/// `done` frame. Works after a reconnect; an op cut off by a server restart ends with an error.
pub async fn envs_events_handler(
    State(state): State<AppState>,
    AxPath(op_id): AxPath<String>,
) -> Response {
    let Some(path) = state.envs.op_log_path(&op_id).filter(|p| p.is_file()) else {
        return json_error(StatusCode::NOT_FOUND, "Unknown operation");
    };
    let (mut tx, rx) = tokio::io::duplex(16 * 1024);
    let mgr = state.envs.clone();
    tokio::spawn(async move {
        let mut offset = 0usize;
        let mut pending = String::new();
        loop {
            let running = mgr.is_running(&op_id);
            let bytes = tokio::fs::read(&path).await.unwrap_or_default();
            if bytes.len() > offset {
                pending.push_str(&String::from_utf8_lossy(&bytes[offset..]));
                offset = bytes.len();
            }
            let mut done = false;
            while let Some(nl) = pending.find('\n') {
                let line: String = pending.drain(..=nl).collect();
                done |= serde_json::from_str::<Value>(&line)
                    .ok()
                    .is_some_and(|v| v["t"] == "done");
                if tx.write_all(line.as_bytes()).await.is_err() {
                    return; // client gone; the op itself keeps running
                }
            }
            if done {
                break;
            }
            if !running {
                let end = json!({ "t": "done", "ok": false, "cancelled": false, "error": "Operation was interrupted (server restarted)" });
                let _ = tx.write_all(format!("{end}\n").as_bytes()).await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let _ = tx.shutdown().await;
    });
    (
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(tokio_util::io::ReaderStream::new(rx)),
    )
        .into_response()
}

#[cfg(test)]
mod tests;
