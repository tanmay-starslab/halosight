//! Wave 41D — Remote SSH & HPC Cluster Compute Connector (`Slurm` / `PBS` / `LSF` / `Direct SSH`).
//!
//! Security invariants (C5):
//! - NEVER accepts, stores, echoes, or logs SSH passwords or private key contents.
//!   Authentication relies strictly on the user's `~/.ssh/config`, `IdentityFile`, and `ssh-agent`
//!   with `-o BatchMode=yes`.
//! - Every user-supplied identifier (SSH host/alias, username, port, partition, account, GPU type,
//!   walltime, remote binary/cache paths, job IDs, compute node hostnames) is validated against
//!   strict allowlists rejecting shell metacharacters (`;`, `|`, `&`, `$`, backticks, quotes,
//!   newlines, control chars, `..`, leading `-`).
//! - Local `ssh` processes are executed strictly via `tokio::process::Command::new("ssh")` with
//!   explicit argv arrays — zero local shell interpolation.

use crate::api_helpers::json_error;
use crate::AppState;
use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::System;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStderr, Command};

const PROFILES_FILENAME: &str = "remote_profiles.json";
const ACTIVE_SESSION_FILENAME: &str = "remote_active_session.json";
const DEFAULT_SSH_CONNECT_TIMEOUT_SECS: u64 = 10;
const PROBE_COMMAND_TIMEOUT_SECS: u64 = 20;
const SUBMIT_COMMAND_TIMEOUT_SECS: u64 = 30;
const CANCEL_COMMAND_TIMEOUT_SECS: u64 = 15;
const HEALTH_POLL_ATTEMPTS: usize = 24;
/// Direct SSH workers load `CGS_SNAPSHOT` synchronously before binding `serve()`; give them a
/// longer readiness window (60s default, 120s when `CGS_SNAPSHOT` is configured) so slow snapshot
/// loads are not prematurely killed.
const DIRECT_HEALTH_POLL_ATTEMPTS: usize = 240;
const DIRECT_SNAPSHOT_HEALTH_POLL_ATTEMPTS: usize = 480;
const HEALTH_POLL_INTERVAL_MS: u64 = 250;
/// Gentle on slurmctld/pbs_server: one squeue/qstat every 10 s while the job queues.
const RENDEZVOUS_POLL_INTERVAL_MS: u64 = 10_000;
/// How long a batch job may sit in the queue before connect gives up and cancels it.
const QUEUE_TIMEOUT_SECS: u64 = 1800;
/// Consecutive successful polls with no scheduler state before the job is treated as gone.
const MAX_EMPTY_STATE_POLLS: usize = 5;
/// Rendezvous file and job logs live under `$HOME` because `/tmp` is node-local on HPC systems
/// (the compute node's write never reaches the login node) and is world-writable.
const REMOTE_RUN_DIR: &str = ".cgs/run";

/// Supported HPC workload schedulers and Direct SSH mode.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SchedulerKind {
    #[default]
    Auto,
    Direct,
    Slurm,
    Pbs,
    Lsf,
}

impl SchedulerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SchedulerKind::Auto => "auto",
            SchedulerKind::Direct => "direct",
            SchedulerKind::Slurm => "slurm",
            SchedulerKind::Pbs => "pbs",
            SchedulerKind::Lsf => "lsf",
        }
    }
}

fn default_cpus() -> u16 {
    8
}

fn default_ram_gb() -> u32 {
    32
}

fn default_walltime() -> String {
    "02:00:00".to_string()
}

fn default_remote_binary() -> String {
    "cgs-server".to_string()
}

/// Non-secret saved HPC / remote SSH cluster profile persisted in `<cache_dir>/remote_profiles.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct RemoteClusterProfile {
    pub id: String,
    pub name: String,
    pub ssh_host: String,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub scheduler: SchedulerKind,
    #[serde(default = "default_cpus")]
    pub cpus: u16,
    #[serde(default = "default_ram_gb")]
    pub ram_gb: u32,
    #[serde(default)]
    pub gpus: u8,
    #[serde(default)]
    pub gpu_type: Option<String>,
    #[serde(default)]
    pub partition: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default = "default_walltime")]
    pub walltime: String,
    #[serde(default = "default_remote_binary")]
    pub remote_binary: String,
    #[serde(default)]
    pub remote_cache_dir: Option<String>,
    /// Optional remote HDF5/snapshot path or preset ID exported as `CGS_SNAPSHOT` on launch.
    #[serde(default)]
    pub remote_snapshot: Option<String>,
}

/// Request body for creating/updating a saved cluster profile.
/// Uses `deny_unknown_fields` so secret keys (`password`, `private_key`, `passphrase`) are rejected.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpsertProfileRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub ssh_host: String,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub scheduler: SchedulerKind,
    #[serde(default = "default_cpus")]
    pub cpus: u16,
    #[serde(default = "default_ram_gb")]
    pub ram_gb: u32,
    #[serde(default)]
    pub gpus: u8,
    #[serde(default)]
    pub gpu_type: Option<String>,
    #[serde(default)]
    pub partition: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default = "default_walltime")]
    pub walltime: String,
    #[serde(default = "default_remote_binary")]
    pub remote_binary: String,
    #[serde(default)]
    pub remote_cache_dir: Option<String>,
    /// Optional remote HDF5/snapshot path or preset ID exported as `CGS_SNAPSHOT` on launch.
    #[serde(default)]
    pub remote_snapshot: Option<String>,
}

/// Auto-discovered non-wildcard `Host` entry from `~/.ssh/config`.
/// Only stores metadata paths — never reads or exposes key file contents.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshConfigHost {
    pub alias: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

/// GPU device description returned by `nvidia-smi`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GpuInfo {
    pub name: String,
    pub memory_mb: Option<u64>,
}

/// Hardware summary of the local workstation running `cgs-server`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LocalHardwareSummary {
    pub hostname: String,
    pub os: String,
    pub arch: String,
    pub cpus: usize,
    pub ram_gb: u64,
    pub gpus: Vec<GpuInfo>,
}

/// Response for `GET /api/remote/profiles`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfilesListResponse {
    pub profiles: Vec<RemoteClusterProfile>,
    pub discovered_hosts: Vec<SshConfigHost>,
    pub local_hardware: LocalHardwareSummary,
    /// Redacted virtual label (`"~/.ssh/config"`) when an SSH config file was read;
    /// never exposes the raw local filesystem path.
    pub ssh_config_path: Option<String>,
    /// Whether an SSH config file was discovered and read on the host.
    #[serde(default)]
    pub ssh_config_found: bool,
}

/// Request body for `POST /api/remote/probe`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProbeRequest {
    pub ssh_host: String,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub remote_binary: Option<String>,
}

/// Slurm/cluster partition specification parsed from `sinfo --noheader -o "%P|%c|%m|%G|%l"`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PartitionInfo {
    pub name: String,
    pub is_default: bool,
    pub cpus: u32,
    pub mem_mb: u64,
    pub gres: String,
    pub max_time: String,
}

/// Structured response for `POST /api/remote/probe`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProbeResponse {
    pub reachable: bool,
    pub hostname: String,
    pub os: String,
    pub cpus: u32,
    pub ram_gb: u64,
    pub gpus: Vec<GpuInfo>,
    pub scheduler: SchedulerKind,
    pub detected_schedulers: Vec<SchedulerKind>,
    pub partitions: Vec<PartitionInfo>,
    pub remote_cgs_found: bool,
    pub remote_cgs_path: Option<String>,
    pub probe_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Request body for `POST /api/remote/preview-script` and `POST /api/remote/connect`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LaunchConfigRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub profile_name: Option<String>,
    pub ssh_host: String,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub scheduler: SchedulerKind,
    #[serde(default = "default_cpus")]
    pub cpus: u16,
    #[serde(default = "default_ram_gb")]
    pub ram_gb: u32,
    #[serde(default)]
    pub gpus: u8,
    #[serde(default)]
    pub gpu_type: Option<String>,
    #[serde(default)]
    pub partition: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default = "default_walltime")]
    pub walltime: String,
    #[serde(default = "default_remote_binary")]
    pub remote_binary: String,
    #[serde(default)]
    pub remote_cache_dir: Option<String>,
    /// Optional remote HDF5/snapshot path or preset ID exported as `CGS_SNAPSHOT` on launch.
    #[serde(default)]
    pub remote_snapshot: Option<String>,
    #[serde(default)]
    pub local_port: Option<u16>,
    #[serde(default)]
    pub remote_port: Option<u16>,
}

/// Deterministic preview returned by `POST /api/remote/preview-script`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScriptPreviewResponse {
    pub resolved_scheduler: SchedulerKind,
    pub submit_command: String,
    pub script: String,
    pub tunnel_command: String,
    pub cancel_command: Option<String>,
    pub rayon_num_threads: u16,
    pub cache_max_mb: u64,
    pub enforcement_summary: String,
}

/// Connection lifecycle state reported by `GET /api/remote/status`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStateKind {
    Disconnected,
    Connecting,
    Connected,
    Error,
}

/// Response for `GET /api/remote/status` and `POST /api/remote/connect`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteStatusResponse {
    pub mode: String, // "local" | "remote"
    pub state: ConnectionStateKind,
    pub scheduler: Option<SchedulerKind>,
    pub profile: Option<RemoteClusterProfile>,
    pub local_endpoint: Option<String>,
    pub remote_node: Option<String>,
    pub remote_port: Option<u16>,
    pub local_port: Option<u16>,
    pub job_id: Option<String>,
    pub tunnel_pid: Option<u32>,
    pub allocated_cpus: Option<u16>,
    pub allocated_ram_gb: Option<u32>,
    pub allocated_gpus: Option<u8>,
    pub connected_since: Option<u64>,
    pub error: Option<String>,
    /// Scheduler state while a batch job queues (for example `PENDING`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_state: Option<String>,
    /// Whether the connected remote worker requires a server-side per-session bearer token.
    /// The token itself is kept strictly server-side and injected by the reverse proxy.
    #[serde(default)]
    pub has_auth_token: bool,
    pub local_hardware: LocalHardwareSummary,
}

/// Response for `POST /api/remote/disconnect`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisconnectResponse {
    pub ok: bool,
    pub mode: String,
    pub cancelled_job_id: Option<String>,
    pub terminated_tunnel_pid: Option<u32>,
    pub message: String,
}

/// Validated SSH connection target (strictly non-secret).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshTarget {
    pub host: String,
    pub user: Option<String>,
    pub port: Option<u16>,
}

impl SshTarget {
    /// Build explicit `ssh` argv flags (always non-interactive `BatchMode=yes`, strict host-key
    /// checking, never shell-interpolated).
    pub fn base_ssh_args(&self, exit_on_forward_failure: bool) -> Vec<String> {
        let mut args = vec![
            "-o".to_string(),
            "BatchMode=yes".to_string(),
            "-o".to_string(),
            "StrictHostKeyChecking=yes".to_string(),
            "-o".to_string(),
            format!("ConnectTimeout={DEFAULT_SSH_CONNECT_TIMEOUT_SECS}"),
            "-o".to_string(),
            "ServerAliveInterval=30".to_string(),
            "-o".to_string(),
            "ServerAliveCountMax=3".to_string(),
        ];
        if exit_on_forward_failure {
            args.push("-o".to_string());
            args.push("ExitOnForwardFailure=yes".to_string());
        }
        if let Some(ref user) = self.user {
            args.push("-l".to_string());
            args.push(user.clone());
        }
        if let Some(port) = self.port {
            args.push("-p".to_string());
            args.push(port.to_string());
        }
        args
    }

    /// Format `[user@]host[:port]` for OpenSSH `-J` ProxyJump, bracketing literal IPv6 hosts.
    fn proxy_jump_spec(&self) -> String {
        let host = bracket_ipv6_host(&self.host);
        let with_user = match self.user.as_deref() {
            Some(u) if !u.is_empty() => format!("{u}@{host}"),
            _ => host,
        };
        match self.port {
            Some(p) => format!("{with_user}:{p}"),
            None => with_user,
        }
    }
}

fn bracket_ipv6_host(host: &str) -> String {
    if host.contains(':') && !(host.starts_with('[') && host.ends_with(']')) {
        format!("[{host}]")
    } else {
        host.to_string()
    }
}

/// Format OpenSSH `-L` local port-forward specification, bracketing literal IPv6 remote hosts.
pub fn format_ssh_local_forward(local_port: u16, remote_host: &str, remote_port: u16) -> String {
    let host = bracket_ipv6_host(remote_host);
    format!("127.0.0.1:{local_port}:{host}:{remote_port}")
}

/// Build explicit `ssh` argv for a direct `-N -L` tunnel to `target.host`.
pub fn build_tunnel_ssh_args(
    target: &SshTarget,
    local_port: u16,
    remote_host: &str,
    remote_port: u16,
) -> Vec<String> {
    let mut args = vec![
        "-N".to_string(),
        "-L".to_string(),
        format_ssh_local_forward(local_port, remote_host, remote_port),
    ];
    args.extend(target.base_ssh_args(true));
    args.push("--".to_string());
    args.push(target.host.clone());
    args
}

/// Build explicit `ssh` argv for a `-J` hop tunnel through the login node (`target`) to a
/// loopback-bound worker (`127.0.0.1:<remote_port>`) on `compute_node`.
pub fn build_hop_tunnel_ssh_args(
    target: &SshTarget,
    local_port: u16,
    compute_node: &str,
    remote_port: u16,
) -> Vec<String> {
    let mut args = vec![
        "-N".to_string(),
        "-L".to_string(),
        format_ssh_local_forward(local_port, "127.0.0.1", remote_port),
        "-J".to_string(),
        target.proxy_jump_spec(),
    ];
    // For the compute-node hop, preserve SSH options and user, but keep the login node's `-p`
    // inside `-J` rather than applying it to the compute node.
    let hop_target = SshTarget {
        host: compute_node.to_string(),
        user: target.user.clone(),
        port: None,
    };
    args.extend(hop_target.base_ssh_args(true));
    args.push("--".to_string());
    args.push(compute_node.to_string());
    args
}

// ============================================================================
// Strict C5 Allowlist Validation (Zero Command Injection)
// ============================================================================

fn contains_control_or_unsafe_whitespace(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() || c == '\0' || (c.is_whitespace() && c != ' '))
}

/// Quote a string as a single POSIX shell literal (`'...'` with internal `'` escaped as `'\''`).
fn shell_quote_posix(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Escape characters that are special inside POSIX double quotes (`\`, `"`, `$`, `` ` ``)
/// and strip control/NUL characters so injected newlines cannot break out of shell lines,
/// while leaving safe relative paths like `.cgs/run/rdv-1.txt` unchanged.
fn escape_posix_double_quoted(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if c.is_control() || c == '\0' {
            continue;
        }
        if matches!(c, '\\' | '"' | '$' | '`') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn is_safe_rendezvous_path(rdv: &str) -> bool {
    let prefix = format!("{REMOTE_RUN_DIR}/");
    rdv.starts_with(&prefix)
        && rdv.len() > prefix.len()
        && !rdv.ends_with('/')
        && rdv == rdv.trim()
        && validate_remote_path(rdv, "rendezvous").is_ok()
}

fn is_safe_proxy_jump(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 256
        || value.contains("..")
        || contains_forbidden_metachar(value)
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '@' | ',' | '[' | ']'))
    {
        return false;
    }
    value.split(',').all(|hop| {
        if hop.is_empty() || hop.starts_with('-') {
            return false;
        }
        match hop.split_once('@') {
            Some((user, host)) => {
                !user.is_empty()
                    && !user.starts_with('-')
                    && !host.is_empty()
                    && !host.starts_with('-')
                    && !host.contains('@')
            }
            None => true,
        }
    })
}

fn contains_forbidden_metachar(s: &str) -> bool {
    s.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                ';' | '|'
                    | '&'
                    | '$'
                    | '`'
                    | '<'
                    | '>'
                    | '('
                    | ')'
                    | '{'
                    | '}'
                    | '\\'
                    | '\''
                    | '"'
                    | '*'
                    | '?'
                    | '!'
                    | '~'
                    | '\0'
            )
    })
}

pub fn validate_ssh_host(raw: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err("ssh_host contains forbidden control or whitespace characters".into());
    }
    let s = raw.trim();
    if s.is_empty() || s.len() > 128 {
        return Err("ssh_host must be 1..=128 characters".into());
    }
    if s.starts_with('-') {
        return Err("ssh_host cannot start with '-'".into());
    }
    if s.contains("..") || contains_forbidden_metachar(s) {
        return Err("ssh_host contains forbidden characters or '..'".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    {
        return Err("ssh_host may only contain ASCII letters, digits, '.', '-', '_', ':'".into());
    }
    Ok(s.to_string())
}

pub fn validate_optional_username(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(r) = raw else {
        return Ok(None);
    };
    if contains_control_or_unsafe_whitespace(r) {
        return Err("user contains invalid characters".into());
    }
    let s = r.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 64 || s.starts_with('-') || s.contains("..") || contains_forbidden_metachar(s) {
        return Err("user contains invalid characters".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err("user may only contain ASCII letters, digits, '.', '-', '_'".into());
    }
    Ok(Some(s.to_string()))
}

pub fn validate_optional_port(port: Option<u16>) -> Result<Option<u16>, String> {
    match port {
        None => Ok(None),
        Some(0) => Err("port must be between 1 and 65535".into()),
        Some(p) => Ok(Some(p)),
    }
}

pub fn validate_optional_partition(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(r) = raw else {
        return Ok(None);
    };
    if contains_control_or_unsafe_whitespace(r) {
        return Err("partition contains invalid characters".into());
    }
    let s = r.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 64 || s.starts_with('-') || s.contains("..") || contains_forbidden_metachar(s) {
        return Err("partition contains invalid characters".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ','))
    {
        return Err("partition may only contain ASCII letters, digits, '.', '-', '_', ','".into());
    }
    Ok(Some(s.to_string()))
}

pub fn validate_optional_account(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(r) = raw else {
        return Ok(None);
    };
    if contains_control_or_unsafe_whitespace(r) {
        return Err("account contains invalid characters".into());
    }
    let s = r.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 64 || s.starts_with('-') || s.contains("..") || contains_forbidden_metachar(s) {
        return Err("account contains invalid characters".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    {
        return Err("account may only contain ASCII letters, digits, '.', '-', '_', ':'".into());
    }
    Ok(Some(s.to_string()))
}

pub fn validate_optional_gpu_type(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(r) = raw else {
        return Ok(None);
    };
    if contains_control_or_unsafe_whitespace(r) {
        return Err("gpu_type contains invalid characters".into());
    }
    let s = r.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 48 || s.starts_with('-') || s.contains("..") || contains_forbidden_metachar(s) {
        return Err("gpu_type contains invalid characters".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    {
        return Err("gpu_type may only contain ASCII letters, digits, '.', '-', '_', ':'".into());
    }
    Ok(Some(s.to_string()))
}

pub fn validate_walltime(raw: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err("walltime contains forbidden characters".into());
    }
    let s = raw.trim();
    if contains_forbidden_metachar(s) {
        return Err("walltime contains forbidden characters".into());
    }
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 3 {
        return Err("walltime must use HH:MM:SS format (e.g. 02:00:00)".into());
    }
    if parts[0].is_empty() || parts[0].len() > 3 || parts[1].len() != 2 || parts[2].len() != 2 {
        return Err("walltime must use HH:MM:SS format (e.g. 02:00:00)".into());
    }
    if !parts
        .iter()
        .all(|p| p.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("walltime components must contain only ASCII digits".into());
    }
    let hours: u32 = parts[0]
        .parse()
        .map_err(|_| "walltime hours must be numeric".to_string())?;
    let mins: u32 = parts[1]
        .parse()
        .map_err(|_| "walltime minutes must be numeric".to_string())?;
    let secs: u32 = parts[2]
        .parse()
        .map_err(|_| "walltime seconds must be numeric".to_string())?;
    if hours > 720 || mins >= 60 || secs >= 60 {
        return Err("walltime out of range (max 720:59:59)".into());
    }
    if hours == 0 && mins == 0 && secs == 0 {
        return Err("walltime must be greater than 00:00:00".into());
    }
    Ok(format!("{hours:02}:{mins:02}:{secs:02}"))
}

pub fn validate_remote_path(raw: &str, field_name: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err(format!(
            "{field_name} contains forbidden control or whitespace characters"
        ));
    }
    let s = raw.trim();
    if s.is_empty() || s.len() > 256 {
        return Err(format!("{field_name} must be 1..=256 characters"));
    }
    if s.starts_with('-') {
        return Err(format!("{field_name} cannot start with '-'"));
    }
    if s.contains("..") || contains_forbidden_metachar(s) {
        return Err(format!("{field_name} contains forbidden characters or '..'"));
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'))
    {
        return Err(format!(
            "{field_name} may only contain ASCII letters, digits, '.', '-', '_', '/'"
        ));
    }
    Ok(s.to_string())
}

pub fn validate_optional_remote_path(
    raw: Option<&str>,
    field_name: &str,
) -> Result<Option<String>, String> {
    let Some(r) = raw else {
        return Ok(None);
    };
    if contains_control_or_unsafe_whitespace(r) {
        return Err(format!(
            "{field_name} contains forbidden control or whitespace characters"
        ));
    }
    let s = r.trim();
    if s.is_empty() {
        return Ok(None);
    }
    validate_remote_path(s, field_name).map(Some)
}

pub fn validate_profile_id(raw: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err("profile id must be 1..=64 safe characters".into());
    }
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 || s.starts_with('-') {
        return Err("profile id must be 1..=64 safe characters".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err("profile id may only contain ASCII letters, digits, '-', '_'".into());
    }
    Ok(s.to_string())
}

pub fn validate_profile_name(raw: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err("profile name cannot contain control characters".into());
    }
    let s = raw.trim();
    if s.is_empty() || s.len() > 80 {
        return Err("profile name must be 1..=80 characters".into());
    }
    if s.chars().any(|c| c.is_control()) {
        return Err("profile name cannot contain control characters".into());
    }
    Ok(s.to_string())
}

pub fn validate_resources(cpus: u16, ram_gb: u32, gpus: u8) -> Result<(), String> {
    if cpus == 0 || cpus > 1024 {
        return Err("cpus must be between 1 and 1024".into());
    }
    if ram_gb == 0 || ram_gb > 8192 {
        return Err("ram_gb must be between 1 and 8192".into());
    }
    if gpus > 16 {
        return Err("gpus must be between 0 and 16".into());
    }
    Ok(())
}

pub fn validate_job_id(raw: &str) -> Result<String, String> {
    if contains_control_or_unsafe_whitespace(raw) {
        return Err("invalid remote job id".into());
    }
    let s = raw.trim();
    if s.is_empty()
        || s.len() > 64
        || s.starts_with('-')
        || s.contains("..")
        || contains_forbidden_metachar(s)
        || !s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
    {
        return Err("invalid remote job id".into());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '[' | ']'))
    {
        return Err("remote job id contains unexpected characters".into());
    }
    Ok(s.to_string())
}

fn slugify_profile_id(name: &str, ssh_host: &str) -> String {
    let base = if !name.trim().is_empty() {
        name.trim()
    } else {
        ssh_host.trim()
    };
    let mut out = String::with_capacity(32);
    let mut prev_dash = false;
    for c in base.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("cluster-{ts}")
    } else {
        trimmed
    }
}

pub fn validate_profile(profile: &RemoteClusterProfile) -> Result<RemoteClusterProfile, String> {
    let id = validate_profile_id(&profile.id)?;
    let name = validate_profile_name(&profile.name)?;
    let ssh_host = validate_ssh_host(&profile.ssh_host)?;
    let user = validate_optional_username(profile.user.as_deref())?;
    let port = validate_optional_port(profile.port)?;
    validate_resources(profile.cpus, profile.ram_gb, profile.gpus)?;
    let gpu_type = validate_optional_gpu_type(profile.gpu_type.as_deref())?;
    let partition = validate_optional_partition(profile.partition.as_deref())?;
    let account = validate_optional_account(profile.account.as_deref())?;
    let walltime = validate_walltime(&profile.walltime)?;
    let remote_binary = validate_remote_path(&profile.remote_binary, "remote_binary")?;
    let remote_cache_dir =
        validate_optional_remote_path(profile.remote_cache_dir.as_deref(), "remote_cache_dir")?;
    let remote_snapshot =
        validate_optional_remote_path(profile.remote_snapshot.as_deref(), "remote_snapshot")?;

    Ok(RemoteClusterProfile {
        id,
        name,
        ssh_host,
        user,
        port,
        scheduler: profile.scheduler,
        cpus: profile.cpus,
        ram_gb: profile.ram_gb,
        gpus: profile.gpus,
        gpu_type,
        partition,
        account,
        walltime,
        remote_binary,
        remote_cache_dir,
        remote_snapshot,
    })
}

fn validate_launch_config(req: &LaunchConfigRequest) -> Result<RemoteClusterProfile, String> {
    let ssh_host = validate_ssh_host(&req.ssh_host)?;
    let name = match req.profile_name.as_deref() {
        Some(raw) => {
            if contains_control_or_unsafe_whitespace(raw) {
                return Err("profile name cannot contain control characters".into());
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                ssh_host.clone()
            } else {
                trimmed.to_string()
            }
        }
        None => ssh_host.clone(),
    };
    let id = match req.profile_id.as_deref() {
        Some(raw) => {
            if contains_control_or_unsafe_whitespace(raw) {
                return Err("profile id must be 1..=64 safe characters".into());
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                slugify_profile_id(&name, &ssh_host)
            } else {
                validate_profile_id(trimmed)?
            }
        }
        None => slugify_profile_id(&name, &ssh_host),
    };
    let raw_profile = RemoteClusterProfile {
        id,
        name,
        ssh_host,
        user: req.user.clone(),
        port: req.port,
        scheduler: req.scheduler,
        cpus: req.cpus,
        ram_gb: req.ram_gb,
        gpus: req.gpus,
        gpu_type: req.gpu_type.clone(),
        partition: req.partition.clone(),
        account: req.account.clone(),
        walltime: req.walltime.clone(),
        remote_binary: req.remote_binary.clone(),
        remote_cache_dir: req.remote_cache_dir.clone(),
        remote_snapshot: req.remote_snapshot.clone(),
    };
    validate_profile(&raw_profile)
}

// ============================================================================
// `~/.ssh/config` Auto-Discovery Parser (Non-Secret Metadata Only)
// ============================================================================

/// Default `~/.ssh/config` path if `HOME` (or `USERPROFILE` on Windows) is set.
pub fn default_ssh_config_path() -> Option<PathBuf> {
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join(".ssh").join("config"));
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let trimmed = profile.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join(".ssh").join("config"));
        }
    }
    None
}

fn strip_ssh_comment(line: &str) -> &str {
    let mut in_quotes = false;
    for (idx, ch) in line.char_indices() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == '#' && !in_quotes {
            return &line[..idx];
        }
    }
    line
}

fn split_ssh_key_value(line: &str) -> Option<(String, String)> {
    let trimmed = strip_ssh_comment(line).trim();
    if trimmed.is_empty() {
        return None;
    }
    // Support both `Key Value` and `Key=Value`
    let mut split_idx = None;
    for (i, ch) in trimmed.char_indices() {
        if ch.is_whitespace() || ch == '=' {
            split_idx = Some(i);
            break;
        }
    }
    let idx = split_idx?;
    let key = trimmed[..idx].trim().to_ascii_lowercase();
    let rest = trimmed[idx..]
        .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
        .trim();
    if key.is_empty() || rest.is_empty() {
        return None;
    }
    let unquoted = rest.trim_matches('"').to_string();
    Some((key, unquoted))
}

/// Parse `~/.ssh/config` content into selectable non-wildcard `Host` aliases.
/// Ignores wildcard patterns (`*`, `?`, negated `!pattern`) and never reads any key file.
pub fn parse_ssh_config(content: &str) -> Vec<SshConfigHost> {
    let mut result: Vec<SshConfigHost> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut current_indices: Vec<usize> = Vec::new();
    let mut in_match_block = false;

    for raw_line in content.lines() {
        let Some((key, value)) = split_ssh_key_value(raw_line) else {
            continue;
        };
        if key == "match" {
            in_match_block = true;
            current_indices.clear();
            continue;
        }
        if key == "host" {
            in_match_block = false;
            current_indices.clear();
            for token in value.split_whitespace() {
                let alias = token.trim_matches('"');
                if alias.is_empty()
                    || alias.contains('*')
                    || alias.contains('?')
                    || alias.starts_with('!')
                {
                    continue;
                }
                if validate_ssh_host(alias).is_err() {
                    continue;
                }
                if seen.insert(alias.to_string()) {
                    let idx = result.len();
                    result.push(SshConfigHost {
                        alias: alias.to_string(),
                        hostname: None,
                        user: None,
                        port: None,
                        identity_file: None,
                        proxy_jump: None,
                    });
                    current_indices.push(idx);
                } else if let Some(idx) = result.iter().position(|h| h.alias == alias) {
                    current_indices.push(idx);
                }
            }
            continue;
        }
        if in_match_block || current_indices.is_empty() {
            continue;
        }
        for &idx in &current_indices {
            let entry = &mut result[idx];
            match key.as_str() {
                "hostname" if entry.hostname.is_none() && validate_ssh_host(&value).is_ok() => {
                    entry.hostname = Some(value.clone());
                }
                "user"
                    if entry.user.is_none()
                        && validate_optional_username(Some(&value))
                            .ok()
                            .flatten()
                            .is_some() =>
                {
                    entry.user = Some(value.clone());
                }
                "port" if entry.port.is_none() => {
                    if let Ok(p) = value.parse::<u16>() {
                        if p > 0 {
                            entry.port = Some(p);
                        }
                    }
                }
                "identityfile"
                    if entry.identity_file.is_none() && !value.chars().any(|c| c.is_control()) =>
                {
                    entry.identity_file =
                        Some(crate::security::sanitized_path_label(Path::new(&value)));
                }
                "proxyjump"
                    if entry.proxy_jump.is_none() && is_safe_proxy_jump(&value) =>
                {
                    entry.proxy_jump = Some(value.clone());
                }
                _ => {}
            }
        }
    }
    result
}

pub fn discover_ssh_config_hosts(path: Option<&Path>) -> (Vec<SshConfigHost>, Option<String>) {
    let resolved = path
        .map(PathBuf::from)
        .or_else(default_ssh_config_path);
    let Some(cfg_path) = resolved else {
        return (Vec::new(), None);
    };
    match std::fs::read_to_string(&cfg_path) {
        Ok(content) => (parse_ssh_config(&content), Some("~/.ssh/config".to_string())),
        Err(_) => (Vec::new(), None),
    }
}

/// Resolve the configured `User` for `host` from `~/.ssh/config` (or an override path) so
/// `-J` hop tunnels to compute nodes carry the same cluster username when `user` is omitted.
pub fn resolve_ssh_config_user(host: &str, ssh_config_override: Option<&Path>) -> Option<String> {
    let (hosts, _) = discover_ssh_config_hosts(ssh_config_override);
    hosts
        .into_iter()
        .find(|entry| entry.alias == host || entry.hostname.as_deref() == Some(host))
        .and_then(|entry| entry.user)
}

// ============================================================================
// Local Hardware Summary (Cached Fast Telemetry)
// ============================================================================

fn parse_nvidia_smi_csv(raw: &str) -> Vec<GpuInfo> {
    let mut gpus = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, ',');
        let name = parts.next().unwrap_or("").trim();
        if name.is_empty() {
            continue;
        }
        let mem_mb = parts.next().and_then(|m| {
            let digits = m
                .trim()
                .trim_end_matches("MiB")
                .trim_end_matches("MB")
                .trim();
            digits.parse::<u64>().ok()
        });
        gpus.push(GpuInfo {
            name: name.to_string(),
            memory_mb: mem_mb,
        });
    }
    gpus
}

const NVIDIA_SMI_TIMEOUT: Duration = Duration::from_secs(3);
const NVIDIA_SMI_MAX_STDOUT_BYTES: usize = 64 * 1024;

fn run_command_stdout_with_timeout(
    cmd: &mut std::process::Command,
    timeout: Duration,
    max_bytes: usize,
) -> Option<String> {
    use std::io::Read;

    let mut child = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(max_bytes as u64).read_to_end(&mut buf);
        buf
    });

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    let _ = reader.join();
                    return None;
                }
                let bytes = reader.join().ok()?;
                return Some(String::from_utf8_lossy(&bytes).into_owned());
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn detect_local_gpus_once() -> Vec<GpuInfo> {
    static LOCAL_GPUS: OnceLock<Vec<GpuInfo>> = OnceLock::new();
    LOCAL_GPUS
        .get_or_init(|| {
            let mut cmd = std::process::Command::new("nvidia-smi");
            cmd.args([
                "--query-gpu=name,memory.total",
                "--format=csv,noheader,nounits",
            ]);
            match run_command_stdout_with_timeout(
                &mut cmd,
                NVIDIA_SMI_TIMEOUT,
                NVIDIA_SMI_MAX_STDOUT_BYTES,
            ) {
                Some(stdout) => parse_nvidia_smi_csv(&stdout),
                None => Vec::new(),
            }
        })
        .clone()
}

pub fn collect_local_hardware() -> LocalHardwareSummary {
    let mut sys = System::new().ok();
    if let Some(s) = sys.as_mut() {
        s.refresh_memory();
    }
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let ram_gb = (sys.as_ref().map_or(0, |s| s.total_memory()) as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;
    let hostname = System::host_name().unwrap_or_else(|_| "localhost".to_string());
    let os = format!(
        "{} {}",
        std::env::consts::OS,
        System::os_version().unwrap_or_default()
    )
    .trim()
    .to_string();
    LocalHardwareSummary {
        hostname,
        os,
        arch: std::env::consts::ARCH.to_string(),
        cpus,
        ram_gb: ram_gb.max(1),
        gpus: detect_local_gpus_once(),
    }
}

// ============================================================================
// Probe Command & Output Parser
// ============================================================================

/// Build the single read-only SSH probe command.
pub fn build_probe_remote_command(custom_binary: Option<&str>) -> String {
    let bin_check = match custom_binary {
        Some(bin) if !bin.is_empty() => {
            let q_bin = shell_quote_posix(bin);
            format!(
                "if [ -x {q_bin} ]; then printf '%s' {q_bin}; else command -v -- {q_bin} 2>/dev/null || command -v cgs-server 2>/dev/null || true; fi"
            )
        }
        _ => "command -v cgs-server 2>/dev/null || true".to_string(),
    };
    format!(
        "printf '===CGS_PROBE_START===\\n'; \
         printf 'OS:%s\\n' \"$(uname -sm 2>/dev/null || echo unknown)\"; \
         printf 'HOST:%s\\n' \"$(hostname -f 2>/dev/null || hostname 2>/dev/null || echo unknown)\"; \
         printf 'CPUS:%s\\n' \"$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 0)\"; \
         printf 'RAM_GB:%s\\n' \"$(free -g 2>/dev/null | awk '/^Mem:/{{print $2}}' || awk '/MemTotal/{{printf \"%d\", $2/1048576}}' /proc/meminfo 2>/dev/null || echo 0)\"; \
         printf 'SCHED_SLURM:%s\\n' \"$(command -v sbatch 2>/dev/null || true)\"; \
         printf 'SCHED_PBS:%s\\n' \"$(command -v qsub 2>/dev/null || true)\"; \
         printf 'SCHED_LSF:%s\\n' \"$(command -v bsub 2>/dev/null || true)\"; \
         printf 'CGS_BIN:%s\\n' \"$({bin_check})\"; \
         printf '===CGS_GPUS===\\n'; \
         nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null || true; \
         printf '===CGS_PARTITIONS===\\n'; \
         sinfo --noheader -o '%P|%c|%m|%G|%l' 2>/dev/null | head -n 16 || true; \
         printf '===CGS_PROBE_END===\\n'"
    )
}

fn parse_first_uint(raw: &str) -> u64 {
    let trimmed = raw.trim().trim_end_matches('+');
    trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse::<u64>()
        .unwrap_or(0)
}

/// Parse the marker-delimited stdout from `build_probe_remote_command`.
pub fn parse_probe_output(stdout: &str, probe_ms: u64) -> ProbeResponse {
    let mut started = false;
    let mut section = "meta";
    let mut os = "unknown".to_string();
    let mut hostname = "unknown".to_string();
    let mut cpus: u32 = 0;
    let mut ram_gb: u64 = 0;
    let mut has_slurm = false;
    let mut has_pbs = false;
    let mut has_lsf = false;
    let mut remote_cgs_path: Option<String> = None;
    let mut gpu_lines = String::new();
    let mut partitions: Vec<PartitionInfo> = Vec::new();

    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line == "===CGS_PROBE_START===" {
            started = true;
            section = "meta";
            continue;
        }
        if !started {
            continue;
        }
        if line == "===CGS_GPUS===" {
            section = "gpus";
            continue;
        }
        if line == "===CGS_PARTITIONS===" {
            section = "partitions";
            continue;
        }
        if line == "===CGS_PROBE_END===" {
            break;
        }
        if line.is_empty() {
            continue;
        }

        match section {
            "meta" => {
                if let Some((k, v)) = line.split_once(':') {
                    let val = v.trim();
                    match k {
                        "OS" if !val.is_empty() => os = val.to_string(),
                        "HOST" if !val.is_empty() => hostname = val.to_string(),
                        "CPUS" => cpus = parse_first_uint(val) as u32,
                        "RAM_GB" => ram_gb = parse_first_uint(val),
                        "SCHED_SLURM" if !val.is_empty() => has_slurm = true,
                        "SCHED_PBS" if !val.is_empty() => has_pbs = true,
                        "SCHED_LSF" if !val.is_empty() => has_lsf = true,
                        "CGS_BIN" if !val.is_empty() => remote_cgs_path = Some(val.to_string()),
                        _ => {}
                    }
                }
            }
            "gpus" => {
                gpu_lines.push_str(line);
                gpu_lines.push('\n');
            }
            "partitions" => {
                let cols: Vec<&str> = line.split('|').collect();
                if cols.len() >= 5 {
                    let raw_name = cols[0].trim();
                    let is_default = raw_name.ends_with('*');
                    let name = raw_name.trim_end_matches('*').to_string();
                    if name.is_empty() {
                        continue;
                    }
                    let p_cpus = parse_first_uint(cols[1]) as u32;
                    let p_mem = parse_first_uint(cols[2]);
                    let gres = cols[3].trim().to_string();
                    let max_time = cols[4].trim().to_string();

                    if let Some(existing) = partitions.iter_mut().find(|p| p.name == name) {
                        existing.cpus = existing.cpus.max(p_cpus);
                        existing.mem_mb = existing.mem_mb.max(p_mem);
                        existing.is_default = existing.is_default || is_default;
                        if (existing.gres.is_empty() || existing.gres == "(null)")
                            && !gres.is_empty()
                            && gres != "(null)"
                        {
                            existing.gres = gres;
                        }
                    } else {
                        partitions.push(PartitionInfo {
                            name,
                            is_default,
                            cpus: p_cpus,
                            mem_mb: p_mem,
                            gres,
                            max_time,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    let mut detected_schedulers = Vec::new();
    if has_slurm {
        detected_schedulers.push(SchedulerKind::Slurm);
    }
    if has_pbs {
        detected_schedulers.push(SchedulerKind::Pbs);
    }
    if has_lsf {
        detected_schedulers.push(SchedulerKind::Lsf);
    }
    detected_schedulers.push(SchedulerKind::Direct);

    let scheduler = if has_slurm {
        SchedulerKind::Slurm
    } else if has_pbs {
        SchedulerKind::Pbs
    } else if has_lsf {
        SchedulerKind::Lsf
    } else {
        SchedulerKind::Direct
    };

    ProbeResponse {
        reachable: started,
        hostname,
        os,
        cpus,
        ram_gb,
        gpus: parse_nvidia_smi_csv(&gpu_lines),
        scheduler,
        detected_schedulers,
        partitions,
        remote_cgs_found: remote_cgs_path.is_some(),
        remote_cgs_path,
        probe_ms,
        error: if started {
            None
        } else {
            Some("Remote probe did not emit expected CGS marker output".into())
        },
    }
}

// ============================================================================
// Deterministic Slurm / PBS / LSF / Direct SSH Script & Tunnel Preview
// ============================================================================

pub fn compute_cache_max_mb(ram_gb: u32) -> u64 {
    ((ram_gb as u64) * 1024 * 80 / 100).max(512)
}

/// Fresh 256-bit hex token the remote worker requires on every request (`CGS_AUTH_TOKEN`).
fn generate_session_token() -> Result<String, String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf)
        .map_err(|e| format!("failed generating OS random session token: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// Non-predictable ephemeral port in `20000..=59999` for Direct SSH launches when no explicit
/// `remote_port` is provided.
fn generate_ephemeral_direct_port() -> Result<u16, String> {
    let mut buf = [0u8; 2];
    getrandom::fill(&mut buf)
        .map_err(|e| format!("failed generating OS random remote port: {e}"))?;
    Ok(20000 + (u16::from_be_bytes(buf) % 40000))
}

fn walltime_to_lsf_hhmm(walltime: &str) -> String {
    let parts: Vec<u32> = walltime
        .split(':')
        .filter_map(|p| p.parse::<u32>().ok())
        .collect();
    if parts.len() != 3 {
        return "02:00".to_string();
    }
    let mut total_mins = parts[0] * 60 + parts[1];
    if parts[2] > 0 {
        total_mins += 1;
    }
    let h = total_mins / 60;
    let m = total_mins % 60;
    format!("{h:02}:{m:02}")
}

fn format_ssh_tunnel_preview(
    target: &SshTarget,
    local_port: u16,
    remote_bind_host: &str,
    remote_port: u16,
) -> String {
    let mut parts = vec!["ssh".to_string()];
    parts.extend(build_tunnel_ssh_args(
        target,
        local_port,
        remote_bind_host,
        remote_port,
    ));
    parts.join(" ")
}

fn format_ssh_hop_tunnel_preview(
    target: &SshTarget,
    local_port: u16,
    compute_node: &str,
    remote_port: u16,
) -> String {
    let mut parts = vec!["ssh".to_string()];
    parts.extend(build_hop_tunnel_ssh_args(
        target,
        local_port,
        compute_node,
        remote_port,
    ));
    parts.join(" ")
}

/// Common batch-job worker launch body: binds loopback (`127.0.0.1:<remote_port>`, where `0` lets
/// the kernel choose a collision-free ephemeral port), discovers the actual bound port via
/// `CGS_PORT_FILE`, writes `<compute_node>:<bound_port>` to `${HOME}/<rendezvous_file>` with
/// `umask 077`, and forwards termination signals cleanly to the server process.
fn build_batch_worker_body(
    cpus: u16,
    cache_max_mb: u64,
    extra_exports: &str,
    remote_port: u16,
    auth_token: &str,
    rendezvous_file: &str,
    remote_binary: &str,
) -> String {
    let q_token = shell_quote_posix(auth_token);
    let q_binary = shell_quote_posix(remote_binary);
    let safe_rdv = escape_posix_double_quoted(rendezvous_file);
    format!(
        "umask 077\n\
export RAYON_NUM_THREADS={cpus}\n\
export CGS_CACHE_MAX_MB={cache_max_mb}\n\
{extra_exports}\
NODE_HOST=\"$(hostname -f 2>/dev/null || hostname)\"\n\
export CGS_BIND=\"127.0.0.1:{remote_port}\"\n\
export CGS_PORT_FILE=\"${{HOME}}/{safe_rdv}.port\"\n\
export CGS_AUTH_TOKEN={q_token}\n\
rm -f \"${{CGS_PORT_FILE}}\"\n\
{q_binary} &\n\
SERVER_PID=$!\n\
cleanup_worker() {{\n\
  rm -f \"${{CGS_PORT_FILE}}\"\n\
}}\n\
forward_sig() {{\n\
  set +e\n\
  kill \"-$1\" \"${{SERVER_PID}}\" 2>/dev/null || true\n\
  wait \"${{SERVER_PID}}\" 2>/dev/null || true\n\
  exit 143\n\
}}\n\
trap cleanup_worker EXIT\n\
trap 'forward_sig INT' INT\n\
trap 'forward_sig TERM' TERM\n\
trap 'forward_sig HUP' HUP\n\
while [ ! -s \"${{CGS_PORT_FILE}}\" ]; do\n\
  if ! kill -0 \"${{SERVER_PID}}\" 2>/dev/null; then\n\
    wait \"${{SERVER_PID}}\"\n\
    exit $?\n\
  fi\n\
  sleep 0.05 2>/dev/null || sleep 1\n\
done\n\
BOUND_PORT=\"$(tr -d '[:space:]' < \"${{CGS_PORT_FILE}}\")\"\n\
printf '%s:%s\\n' \"${{NODE_HOST}}\" \"${{BOUND_PORT}}\" > \"${{HOME}}/{safe_rdv}\"\n\
wait \"${{SERVER_PID}}\"\n"
    )
}

/// Generate a deterministic script + tunnel preview for the validated profile.
pub fn generate_launch_preview(
    profile: &RemoteClusterProfile,
    resolved_scheduler: SchedulerKind,
    local_port: u16,
    remote_port: u16,
    rendezvous_file: &str,
    auth_token: &str,
) -> ScriptPreviewResponse {
    let effective = match resolved_scheduler {
        SchedulerKind::Auto => SchedulerKind::Slurm,
        other => other,
    };
    let target = SshTarget {
        host: profile.ssh_host.clone(),
        user: profile.user.clone(),
        port: profile.port,
    };
    let cache_max_mb = compute_cache_max_mb(profile.ram_gb);
    let safe_partition = validate_optional_partition(profile.partition.as_deref())
        .ok()
        .flatten();
    let safe_account = validate_optional_account(profile.account.as_deref())
        .ok()
        .flatten();
    let safe_gpu_type = validate_optional_gpu_type(profile.gpu_type.as_deref())
        .ok()
        .flatten();
    let safe_walltime = validate_walltime(&profile.walltime).ok();
    let cache_dir_export = profile
        .remote_cache_dir
        .as_deref()
        .map(|d| format!("export CGS_CACHE_DIR={}\n", shell_quote_posix(d)))
        .unwrap_or_default();
    let snapshot_export = profile
        .remote_snapshot
        .as_deref()
        .map(|s| format!("export CGS_SNAPSHOT={}\n", shell_quote_posix(s)))
        .unwrap_or_default();
    let extra_exports = format!("{cache_dir_export}{snapshot_export}");

    match effective {
        SchedulerKind::Direct | SchedulerKind::Auto => {
            let mut env_parts = vec![
                format!("RAYON_NUM_THREADS={}", profile.cpus),
                format!("CGS_CACHE_MAX_MB={cache_max_mb}"),
                format!("CGS_BIND=127.0.0.1:{remote_port}"),
                format!("CGS_AUTH_TOKEN={}", shell_quote_posix(auth_token)),
            ];
            if let Some(ref cache_dir) = profile.remote_cache_dir {
                env_parts.push(format!("CGS_CACHE_DIR={}", shell_quote_posix(cache_dir)));
            }
            if let Some(ref snap) = profile.remote_snapshot {
                env_parts.push(format!("CGS_SNAPSHOT={}", shell_quote_posix(snap)));
            }
            // Piped to `sh -s` on stdin so the token and env vars never appear in argv / `ps`.
            // Logs live under private `${HOME}/.cgs/run` (mode 700), never world-writable `/tmp`.
            let q_binary = shell_quote_posix(&profile.remote_binary);
            let script = format!(
                "umask 077\nmkdir -p -m 700 \"${{HOME}}/{REMOTE_RUN_DIR}\" || exit 1\nexport {}\nnohup {q_binary} >\"${{HOME}}/{REMOTE_RUN_DIR}/cgs-direct-{remote_port}.log\" 2>&1 </dev/null & echo $!\n",
                env_parts.join(" "),
            );
            let mut ssh_exec = vec!["ssh".to_string()];
            ssh_exec.extend(target.base_ssh_args(false));
            ssh_exec.push("--".to_string());
            ssh_exec.push(target.host.clone());
            ssh_exec.push("sh -s < script".to_string());

            let tunnel_command =
                format_ssh_tunnel_preview(&target, local_port, "127.0.0.1", remote_port);

            ScriptPreviewResponse {
                resolved_scheduler: SchedulerKind::Direct,
                submit_command: ssh_exec.join(" "),
                script,
                tunnel_command,
                cancel_command: Some("kill <remote_pid>".to_string()),
                rayon_num_threads: profile.cpus,
                cache_max_mb,
                enforcement_summary: format!(
                    "Direct SSH process limits: RAYON_NUM_THREADS={} and CGS_CACHE_MAX_MB={} MB on loopback 127.0.0.1:{} (no batch queue cgroup isolation).",
                    profile.cpus, cache_max_mb, remote_port
                ),
            }
        }
        SchedulerKind::Slurm => {
            let mut headers = vec![
                "#!/usr/bin/env bash".to_string(),
                "#SBATCH --job-name=cgs-server".to_string(),
                "#SBATCH --nodes=1".to_string(),
                "#SBATCH --ntasks=1".to_string(),
                format!("#SBATCH --cpus-per-task={}", profile.cpus),
                format!("#SBATCH --mem={}G", profile.ram_gb),
            ];
            if let Some(ref wt) = safe_walltime {
                headers.push(format!("#SBATCH --time={wt}"));
            }
            if let Some(ref part) = safe_partition {
                headers.push(format!("#SBATCH --partition={part}"));
            }
            if let Some(ref acct) = safe_account {
                headers.push(format!("#SBATCH --account={acct}"));
            }
            if profile.gpus > 0 {
                let gres = match safe_gpu_type.as_deref() {
                    Some(gt) => format!("gpu:{gt}:{}", profile.gpus),
                    None => format!("gpu:{}", profile.gpus),
                };
                headers.push(format!("#SBATCH --gres={gres}"));
            }
            headers.push(format!(
                "#SBATCH --output={REMOTE_RUN_DIR}/cgs-slurm-%j.log"
            ));

            let worker_body = build_batch_worker_body(
                profile.cpus,
                cache_max_mb,
                &extra_exports,
                remote_port,
                auth_token,
                rendezvous_file,
                &profile.remote_binary,
            );
            let script = format!("{}\n\nset -euo pipefail\n{worker_body}", headers.join("\n"));
            let tunnel_command =
                format_ssh_hop_tunnel_preview(&target, local_port, "<compute_node>", remote_port);
            ScriptPreviewResponse {
                resolved_scheduler: SchedulerKind::Slurm,
                submit_command: format!(
                    "ssh {} -- {} \"{}\"",
                    target.base_ssh_args(false).join(" "),
                    target.host,
                    submit_command(effective)
                ),
                script,
                tunnel_command,
                cancel_command: Some("scancel <job_id>".to_string()),
                rayon_num_threads: profile.cpus,
                cache_max_mb,
                enforcement_summary: format!(
                    "Slurm cgroup allocation: {} CPU cores, {} GB RAM{}, walltime {}, plus RAYON_NUM_THREADS={} and CGS_CACHE_MAX_MB={} MB.",
                    profile.cpus,
                    profile.ram_gb,
                    if profile.gpus > 0 {
                        format!(", {} GPU(s)", profile.gpus)
                    } else {
                        String::new()
                    },
                    safe_walltime.as_deref().unwrap_or("default"),
                    profile.cpus,
                    cache_max_mb
                ),
            }
        }
        SchedulerKind::Pbs => {
            let gpu_suffix = if profile.gpus > 0 {
                format!(":ngpus={}", profile.gpus)
            } else {
                String::new()
            };
            let mut headers = vec![
                "#!/usr/bin/env bash".to_string(),
                "#PBS -N cgs-server".to_string(),
                format!(
                    "#PBS -l select=1:ncpus={}:mem={}gb{}",
                    profile.cpus, profile.ram_gb, gpu_suffix
                ),
            ];
            if let Some(ref wt) = safe_walltime {
                headers.push(format!("#PBS -l walltime={wt}"));
            }
            if let Some(ref part) = safe_partition {
                headers.push(format!("#PBS -q {part}"));
            }
            if let Some(ref acct) = safe_account {
                headers.push(format!("#PBS -A {acct}"));
            }
            headers.push("#PBS -j oe".to_string());
            headers.push(format!("#PBS -o {REMOTE_RUN_DIR}/cgs-pbs.log"));

            // `#PBS -o` cannot hold the job id, so the job redirects into its own log file.
            let worker_body = build_batch_worker_body(
                profile.cpus,
                cache_max_mb,
                &extra_exports,
                remote_port,
                auth_token,
                rendezvous_file,
                &profile.remote_binary,
            );
            let script = format!(
                "{}\n\nset -euo pipefail\nexec >\"${{HOME}}/{REMOTE_RUN_DIR}/cgs-pbs-${{PBS_JOBID}}.log\" 2>&1\n{worker_body}",
                headers.join("\n"),
            );
            let tunnel_command =
                format_ssh_hop_tunnel_preview(&target, local_port, "<compute_node>", remote_port);
            ScriptPreviewResponse {
                resolved_scheduler: SchedulerKind::Pbs,
                submit_command: format!(
                    "ssh {} -- {} \"{}\"",
                    target.base_ssh_args(false).join(" "),
                    target.host,
                    submit_command(effective)
                ),
                script,
                tunnel_command,
                cancel_command: Some("qdel <job_id>".to_string()),
                rayon_num_threads: profile.cpus,
                cache_max_mb,
                enforcement_summary: format!(
                    "PBS / OpenPBS allocation: select=1:ncpus={}:mem={}gb{}, walltime {}, plus RAYON_NUM_THREADS={} and CGS_CACHE_MAX_MB={} MB.",
                    profile.cpus,
                    profile.ram_gb,
                    gpu_suffix,
                    safe_walltime.as_deref().unwrap_or("default"),
                    profile.cpus,
                    cache_max_mb
                ),
            }
        }
        SchedulerKind::Lsf => {
            let mem_mb = (profile.ram_gb as u64) * 1024;
            let wall_hhmm = walltime_to_lsf_hhmm(safe_walltime.as_deref().unwrap_or("02:00:00"));
            let mut headers = vec![
                "#!/usr/bin/env bash".to_string(),
                "#BSUB -J cgs-server".to_string(),
                format!("#BSUB -n {}", profile.cpus),
                format!("#BSUB -R \"span[hosts=1] rusage[mem={mem_mb}]\""),
                format!("#BSUB -W {wall_hhmm}"),
            ];
            if let Some(ref part) = safe_partition {
                headers.push(format!("#BSUB -q {part}"));
            }
            if let Some(ref acct) = safe_account {
                headers.push(format!("#BSUB -P {acct}"));
            }
            if profile.gpus > 0 {
                headers.push(format!(
                    "#BSUB -gpu \"num={}:mode=exclusive_process\"",
                    profile.gpus
                ));
            }
            headers.push(format!("#BSUB -oo {REMOTE_RUN_DIR}/cgs-lsf-%J.log"));

            let worker_body = build_batch_worker_body(
                profile.cpus,
                cache_max_mb,
                &extra_exports,
                remote_port,
                auth_token,
                rendezvous_file,
                &profile.remote_binary,
            );
            let script = format!("{}\n\nset -euo pipefail\n{worker_body}", headers.join("\n"));
            let tunnel_command =
                format_ssh_hop_tunnel_preview(&target, local_port, "<compute_node>", remote_port);
            ScriptPreviewResponse {
                resolved_scheduler: SchedulerKind::Lsf,
                submit_command: format!(
                    "ssh {} -- {} \"{}\"",
                    target.base_ssh_args(false).join(" "),
                    target.host,
                    submit_command(effective)
                ),
                script,
                tunnel_command,
                cancel_command: Some("bkill <job_id>".to_string()),
                rayon_num_threads: profile.cpus,
                cache_max_mb,
                enforcement_summary: format!(
                    "IBM Spectrum LSF allocation: -n {}, rusage[mem={} MB], -W {}, plus RAYON_NUM_THREADS={} and CGS_CACHE_MAX_MB={} MB.",
                    profile.cpus, mem_mb, wall_hhmm, profile.cpus, cache_max_mb
                ),
            }
        }
    }
}

// ============================================================================
// Job ID & Rendezvous Parsers
// ============================================================================

/// Remote submit command; creates the private run directory in the same ssh round-trip.
pub fn submit_command(scheduler: SchedulerKind) -> String {
    let bin = match scheduler {
        SchedulerKind::Pbs => "qsub",
        SchedulerKind::Lsf => "bsub",
        _ => "sbatch --parsable",
    };
    format!("mkdir -p -m 700 {REMOTE_RUN_DIR} && {bin}")
}

/// One ssh command that prints the rendezvous file, a `---` marker, then the scheduler state.
pub fn rendezvous_poll_command(scheduler: SchedulerKind, job_id: &str, rdv_path: &str) -> String {
    let q_job = shell_quote_posix(job_id);
    let q_rdv = shell_quote_posix(rdv_path);
    let state = match scheduler {
        SchedulerKind::Pbs => format!("qstat -f {q_job} 2>/dev/null | grep job_state"),
        SchedulerKind::Lsf => format!("bjobs -noheader -o stat {q_job} 2>/dev/null"),
        _ => format!("squeue -h -j {q_job} -o %T 2>/dev/null"),
    };
    format!("cat {q_rdv} 2>/dev/null; echo '---'; {state}; true")
}

/// Split poll output into (rendezvous endpoint, scheduler state token).
pub fn parse_rendezvous_poll(raw: &str) -> (Option<(String, u16)>, Option<String>) {
    let (rdv, state) = raw.split_once("---").unwrap_or((raw, ""));
    // `qstat -f` prints `job_state = Q`; the others print the bare state.
    let state = state
        .split_whitespace()
        .last()
        .map(|s| s.to_ascii_uppercase());
    (parse_rendezvous_endpoint(rdv), state)
}

/// Scheduler states after which the job will never write the rendezvous file.
pub fn is_terminal_job_state(state: &str) -> bool {
    matches!(
        state,
        "FAILED"
            | "CANCELLED"
            | "COMPLETED"
            | "TIMEOUT"
            | "OUT_OF_MEMORY"
            | "NODE_FAIL"
            | "BOOT_FAIL"
            | "DEADLINE"
            | "PREEMPTED"
            | "SPECIAL_EXIT"
            | "REVOKED"
            | "EXIT"
            | "DONE"
            | "C"
            | "E"
            | "F"
    )
}

pub fn job_log_path(scheduler: SchedulerKind, job_id: &str) -> String {
    match scheduler {
        SchedulerKind::Pbs => format!("{REMOTE_RUN_DIR}/cgs-pbs-{job_id}.log"),
        SchedulerKind::Lsf => format!("{REMOTE_RUN_DIR}/cgs-lsf-{job_id}.log"),
        _ => format!("{REMOTE_RUN_DIR}/cgs-slurm-{job_id}.log"),
    }
}

pub fn parse_submitted_job_id(scheduler: SchedulerKind, stdout: &str) -> Result<String, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("scheduler returned empty job id output".into());
    }
    let raw_id = match scheduler {
        SchedulerKind::Slurm => trimmed
            .lines()
            .last()
            .unwrap_or("")
            .trim()
            .split(';')
            .next()
            .unwrap_or("")
            .trim(),
        SchedulerKind::Pbs => trimmed.lines().last().unwrap_or("").trim(),
        SchedulerKind::Lsf => {
            // Typical output: "Job <123456> is submitted to queue <normal>."
            if let Some(start) = trimmed.find('<') {
                if let Some(end) = trimmed[start + 1..].find('>') {
                    &trimmed[start + 1..start + 1 + end]
                } else {
                    trimmed
                }
            } else {
                trimmed
            }
        }
        SchedulerKind::Direct | SchedulerKind::Auto => trimmed,
    };
    validate_job_id(raw_id)
}

pub fn parse_rendezvous_endpoint(raw: &str) -> Option<(String, u16)> {
    let line = raw.lines().find(|l| !l.trim().is_empty())?.trim();
    let (host_raw, port_raw) = line.rsplit_once(':')?;
    let host = validate_ssh_host(host_raw).ok()?;
    let port: u16 = port_raw.trim().parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((host, port))
}

// ============================================================================
// SshRunner Trait (Real OpenSSH Child Execution + Deterministic Test Mock)
// ============================================================================

#[derive(Debug, Clone)]
pub struct SshCommandOutput {
    pub status_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub trait ManagedTunnel: Send + Sync {
    fn pid(&self) -> Option<u32>;
    fn is_alive(&mut self) -> bool;
    fn terminate(&mut self);
}

const TUNNEL_STDERR_READ_BUF_BYTES: usize = 4096;
const TUNNEL_STDERR_LOG_BUDGET_BYTES: usize = 16 * 1024;
const TUNNEL_STDERR_SNIPPET_MAX_BYTES: usize = 512;

/// Continuously drains an SSH tunnel's piped `stderr` so the OS pipe buffer can never fill
/// and deadlock `ssh -N -L`. Logs a bounded prefix via `tracing::debug!` and discards the rest.
fn spawn_tunnel_stderr_drainer(
    mut stderr: ChildStderr,
    pid: Option<u32>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut buf = [0u8; TUNNEL_STDERR_READ_BUF_BYTES];
        let mut logged_bytes: usize = 0;
        let mut budget_exhausted = false;
        loop {
            match stderr.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    if !budget_exhausted {
                        let raw = String::from_utf8_lossy(&buf[..n]);
                        let trimmed = raw.trim();
                        if !trimmed.is_empty() {
                            let remaining =
                                TUNNEL_STDERR_LOG_BUDGET_BYTES.saturating_sub(logged_bytes);
                            if remaining == 0 {
                                budget_exhausted = true;
                                tracing::debug!(
                                    target: "cgs_server::remote_ssh::tunnel",
                                    pid = ?pid,
                                    "ssh tunnel stderr log budget reached; continuing to drain silently"
                                );
                            } else {
                                let cap = remaining.min(TUNNEL_STDERR_SNIPPET_MAX_BYTES);
                                let mut end = cap.min(trimmed.len());
                                while end > 0 && !trimmed.is_char_boundary(end) {
                                    end -= 1;
                                }
                                let snippet = &trimmed[..end];
                                logged_bytes = logged_bytes.saturating_add(snippet.len());
                                tracing::debug!(
                                    target: "cgs_server::remote_ssh::tunnel",
                                    pid = ?pid,
                                    "ssh tunnel stderr: {snippet}"
                                );
                            }
                        }
                    }
                }
                Err(err) => {
                    tracing::debug!(
                        target: "cgs_server::remote_ssh::tunnel",
                        pid = ?pid,
                        "ssh tunnel stderr drain stopped: {err}"
                    );
                    break;
                }
            }
        }
    })
}

struct ChildManagedTunnel {
    child: Option<Child>,
    pid: Option<u32>,
    stderr_drain: Option<tokio::task::JoinHandle<()>>,
}

impl ChildManagedTunnel {
    fn new(mut child: Child) -> Self {
        let pid = child.id();
        let stderr_drain = child
            .stderr
            .take()
            .map(|stderr| spawn_tunnel_stderr_drainer(stderr, pid));
        Self {
            child: Some(child),
            pid,
            stderr_drain,
        }
    }
}

impl ManagedTunnel for ChildManagedTunnel {
    fn pid(&self) -> Option<u32> {
        self.pid
    }

    fn is_alive(&mut self) -> bool {
        let Some(ref mut child) = self.child else {
            return false;
        };
        match child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) | Err(_) => false,
        }
    }

    fn terminate(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
        }
        if let Some(handle) = self.stderr_drain.take() {
            handle.abort();
        }
    }
}

impl Drop for ChildManagedTunnel {
    fn drop(&mut self) {
        self.terminate();
    }
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
pub type BoxedTunnel = Box<dyn ManagedTunnel>;

pub trait SshRunner: Send + Sync {
    fn run_remote_command<'a>(
        &'a self,
        target: &'a SshTarget,
        remote_cmd: &'a str,
        stdin_payload: Option<&'a str>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<SshCommandOutput, String>>;

    fn spawn_tunnel<'a>(
        &'a self,
        target: &'a SshTarget,
        local_port: u16,
        remote_host: &'a str,
        remote_port: u16,
    ) -> BoxFuture<'a, Result<BoxedTunnel, String>>;

    /// `auth_token` is sent as a Bearer header: a 2xx proves the tunnel reached our own worker,
    /// not another user's server that happens to hold the port.
    fn check_health<'a>(
        &'a self,
        local_port: u16,
        auth_token: &'a str,
    ) -> BoxFuture<'a, Result<bool, String>>;

    fn poll_interval(&self) -> Duration {
        Duration::from_millis(HEALTH_POLL_INTERVAL_MS)
    }

    fn rendezvous_interval(&self) -> Duration {
        Duration::from_millis(RENDEZVOUS_POLL_INTERVAL_MS)
    }
}

pub struct RealSshRunner {
    http_client: reqwest::Client,
}

impl RealSshRunner {
    pub fn new(http_client: reqwest::Client) -> Self {
        Self { http_client }
    }
}

impl SshRunner for RealSshRunner {
    fn run_remote_command<'a>(
        &'a self,
        target: &'a SshTarget,
        remote_cmd: &'a str,
        stdin_payload: Option<&'a str>,
        timeout: Duration,
    ) -> Pin<Box<dyn Future<Output = Result<SshCommandOutput, String>> + Send + 'a>> {
        let args = target.base_ssh_args(false);
        let host = target.host.clone();
        let cmd_str = remote_cmd.to_string();
        let stdin_owned = stdin_payload.map(|s| s.to_string());

        Box::pin(async move {
            let mut cmd = Command::new("ssh");
            cmd.args(&args)
                .arg("--")
                .arg(&host)
                .arg(&cmd_str)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            if stdin_owned.is_some() {
                cmd.stdin(Stdio::piped());
            } else {
                cmd.stdin(Stdio::null());
            }

            let mut child = cmd
                .spawn()
                .map_err(|e| format!("failed to spawn ssh binary: {e}"))?;

            if let Some(payload) = stdin_owned {
                if let Some(mut stdin) = child.stdin.take() {
                    stdin
                        .write_all(payload.as_bytes())
                        .await
                        .map_err(|e| format!("failed writing stdin to ssh: {e}"))?;
                    let _ = stdin.shutdown().await;
                }
            }

            let output = tokio::time::timeout(timeout, child.wait_with_output())
                .await
                .map_err(|_| {
                    format!(
                        "ssh command to '{host}' timed out after {}s",
                        timeout.as_secs()
                    )
                })?
                .map_err(|e| format!("ssh process error: {e}"))?;

            Ok(SshCommandOutput {
                status_code: output.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            })
        })
    }

    fn spawn_tunnel<'a>(
        &'a self,
        target: &'a SshTarget,
        local_port: u16,
        remote_host: &'a str,
        remote_port: u16,
    ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
        let is_loopback = matches!(remote_host, "127.0.0.1" | "::1" | "[::1]" | "localhost");
        let ssh_args = if is_loopback {
            build_tunnel_ssh_args(target, local_port, remote_host, remote_port)
        } else {
            build_hop_tunnel_ssh_args(target, local_port, remote_host, remote_port)
        };

        Box::pin(async move {
            let child = Command::new("ssh")
                .args(&ssh_args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .map_err(|e| format!("failed to spawn ssh tunnel: {e}"))?;

            Ok(Box::new(ChildManagedTunnel::new(child)) as Box<dyn ManagedTunnel>)
        })
    }

    fn check_health<'a>(
        &'a self,
        local_port: u16,
        auth_token: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<bool, String>> + Send + 'a>> {
        let client = self.http_client.clone();
        let url = format!("http://127.0.0.1:{local_port}/api/health");
        let token = auth_token.to_string();
        Box::pin(async move {
            let req = client.get(&url).bearer_auth(&token).send();
            match tokio::time::timeout(Duration::from_secs(2), req).await {
                Ok(Ok(resp)) => Ok(resp.status().is_success()),
                Ok(Err(_)) | Err(_) => Ok(false),
            }
        })
    }
}

// ============================================================================
// Persistent Profile Store & Active Session Manager
// ============================================================================

/// Non-secret remote session handle persisted under `<cache_dir>/remote_active_session.json`
/// so server restarts can reconcile and cleanly cancel orphaned Slurm/PBS/LSF jobs, Direct SSH
/// workers, and local SSH tunnel processes. Never stores `auth_token`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersistedRemoteSession {
    pub scheduler: SchedulerKind,
    pub profile: RemoteClusterProfile,
    pub local_port: u16,
    pub remote_node: String,
    pub remote_port: u16,
    pub job_id: Option<String>,
    pub remote_pid: Option<u32>,
    pub rendezvous_file: Option<String>,
    pub tunnel_pid: Option<u32>,
    pub connected_since: u64,
}

#[derive(Default)]
struct ConnectFlightState {
    active_generation: Option<u64>,
    cancelled: bool,
    next_generation: u64,
}

struct ConnectFlightGuard {
    state: Arc<Mutex<ConnectFlightState>>,
    generation: u64,
}

impl Drop for ConnectFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.lock() {
            if guard.active_generation == Some(self.generation) {
                guard.active_generation = None;
                guard.cancelled = false;
            }
        }
    }
}

/// Safely terminate an orphaned local SSH tunnel PID loaded from a persisted session file.
/// Only signals the process if we can verify it is an `ssh` process (avoiding PID-reuse kills).
fn terminate_orphaned_ssh_tunnel_pid(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        let comm_path = format!("/proc/{pid}/comm");
        let Ok(comm) = std::fs::read_to_string(&comm_path) else {
            return false;
        };
        if comm.trim() != "ssh" {
            return false;
        }
        let status = std::process::Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        matches!(status, Ok(s) if s.success())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        false
    }
}

fn load_persisted_session_file(path: &Path) -> Option<PersistedRemoteSession> {
    let raw = std::fs::read_to_string(path).ok()?;
    let persisted: PersistedRemoteSession = serde_json::from_str(&raw).ok()?;
    validate_profile(&persisted.profile).ok()?;
    if let Some(ref jid) = persisted.job_id {
        validate_job_id(jid).ok()?;
    }
    if let Some(ref rdv) = persisted.rendezvous_file {
        if !is_safe_rendezvous_path(rdv) {
            return None;
        }
    }
    Some(persisted)
}

fn write_persisted_session_file(
    path: &Path,
    persisted: &PersistedRemoteSession,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed creating session state dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(persisted)
        .map_err(|e| format!("failed serializing active remote session: {e}"))?;
    let tmp_path = path.with_extension("json.tmp");
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| format!("failed creating temp session file: {e}"))?;
        f.write_all(json.as_bytes())
            .map_err(|e| format!("failed writing temp session file: {e}"))?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp_path, json)
            .map_err(|e| format!("failed writing temp session file: {e}"))?;
    }
    std::fs::rename(&tmp_path, path)
        .map_err(|e| format!("failed committing active remote session file: {e}"))?;
    Ok(())
}

struct ActiveRemoteSession {
    state: ConnectionStateKind,
    scheduler: SchedulerKind,
    profile: RemoteClusterProfile,
    local_port: u16,
    remote_node: String,
    remote_port: u16,
    job_id: Option<String>,
    remote_pid: Option<u32>,
    rendezvous_file: Option<String>,
    tunnel: Option<Box<dyn ManagedTunnel>>,
    /// Local SSH tunnel PID recovered from a persisted session file after a server restart.
    orphaned_tunnel_pid: Option<u32>,
    connected_since: u64,
    error: Option<String>,
    /// Last scheduler state seen while the job queues (`PENDING`, `Q`, `PEND`, ...).
    job_state: Option<String>,
    /// Per-session bearer token delivered to the remote worker via `CGS_AUTH_TOKEN`.
    auth_token: String,
}

impl ActiveRemoteSession {
    fn to_persisted(&self) -> PersistedRemoteSession {
        PersistedRemoteSession {
            scheduler: self.scheduler,
            profile: self.profile.clone(),
            local_port: self.local_port,
            remote_node: self.remote_node.clone(),
            remote_port: self.remote_port,
            job_id: self.job_id.clone(),
            remote_pid: self.remote_pid,
            rendezvous_file: self.rendezvous_file.clone(),
            tunnel_pid: self
                .tunnel
                .as_ref()
                .and_then(|t| t.pid())
                .or(self.orphaned_tunnel_pid),
            connected_since: self.connected_since,
        }
    }

    fn from_recovered(persisted: PersistedRemoteSession) -> Self {
        Self {
            state: ConnectionStateKind::Error,
            scheduler: persisted.scheduler,
            profile: persisted.profile,
            local_port: persisted.local_port,
            remote_node: persisted.remote_node,
            remote_port: persisted.remote_port,
            job_id: persisted.job_id,
            remote_pid: persisted.remote_pid,
            rendezvous_file: persisted.rendezvous_file,
            tunnel: None,
            orphaned_tunnel_pid: persisted.tunnel_pid,
            connected_since: persisted.connected_since,
            error: Some(
                "Recovered orphaned remote session from previous server instance; disconnect to cancel remote job/process"
                    .into(),
            ),
            job_state: None,
            auth_token: String::new(),
        }
    }
}

#[derive(Clone)]
pub struct RemoteSshManager {
    profiles_path: PathBuf,
    session_state_path: PathBuf,
    ssh_config_override: Option<PathBuf>,
    runner: Arc<dyn SshRunner>,
    /// Dedicated loopback-only HTTP client (`no_proxy` + `redirect::Policy::none`) so
    /// `Authorization: Bearer <auth_token>` can never leak to `HTTP_PROXY`/`ALL_PROXY` or 3xx targets.
    tunnel_proxy_client: reqwest::Client,
    session: Arc<Mutex<Option<ActiveRemoteSession>>>,
    profiles_lock: Arc<Mutex<()>>,
    /// Only one connect runs at a time, so a second connect cannot leak the first one's job.
    connect_lock: Arc<tokio::sync::Mutex<()>>,
    /// Tracks in-flight connect generation so `disconnect()` can cancel launches even before
    /// `self.session` is populated (during probe, Direct SSH start, or batch submission).
    connect_flight: Arc<Mutex<ConnectFlightState>>,
    /// Wakes a queue-waiting or health-polling connect as soon as Disconnect cancels it.
    cancel_notify: Arc<tokio::sync::Notify>,
}

/// Build a dedicated loopback-only `reqwest::Client` that bypasses environment proxies and
/// refuses HTTP redirects, protecting per-session Bearer tokens sent over the SSH tunnel.
fn build_loopback_proxy_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(crate::DEFAULT_HTTP_REQUEST_TIMEOUT_SECS))
        .build()
        .expect("failed to build loopback tunnel proxy HTTP client")
}

/// Error returned when a connect is requested while another one is still running.
pub const CONNECT_IN_PROGRESS: &str = "Another connect is already in progress";

impl RemoteSshManager {
    pub fn new(cache_dir: PathBuf, _http_client: reqwest::Client) -> Self {
        let tunnel_proxy_client = build_loopback_proxy_client();
        let session_state_path = cache_dir.join(ACTIVE_SESSION_FILENAME);
        let recovered = load_persisted_session_file(&session_state_path)
            .map(ActiveRemoteSession::from_recovered);
        Self {
            profiles_path: cache_dir.join(PROFILES_FILENAME),
            session_state_path,
            ssh_config_override: None,
            runner: Arc::new(RealSshRunner::new(tunnel_proxy_client.clone())),
            tunnel_proxy_client,
            session: Arc::new(Mutex::new(recovered)),
            profiles_lock: Arc::new(Mutex::new(())),
            connect_lock: Arc::new(tokio::sync::Mutex::new(())),
            connect_flight: Arc::new(Mutex::new(ConnectFlightState::default())),
            cancel_notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    /// Path to the persisted active remote session handle file.
    pub fn session_state_path(&self) -> &Path {
        &self.session_state_path
    }

    fn persist_session(&self, sess: &ActiveRemoteSession) {
        if let Err(err) = write_persisted_session_file(&self.session_state_path, &sess.to_persisted())
        {
            tracing::warn!("failed persisting remote session state: {err}");
        }
    }

    fn clear_persisted_session(&self) {
        let _ = std::fs::remove_file(&self.session_state_path);
    }

    fn begin_connect_flight(&self) -> (u64, ConnectFlightGuard) {
        let mut guard = self
            .connect_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.next_generation = guard.next_generation.saturating_add(1);
        let generation = guard.next_generation;
        guard.active_generation = Some(generation);
        guard.cancelled = false;
        (
            generation,
            ConnectFlightGuard {
                state: Arc::clone(&self.connect_flight),
                generation,
            },
        )
    }

    fn is_connect_cancelled(&self, generation: u64) -> bool {
        self.connect_flight
            .lock()
            .map(|g| g.cancelled || g.active_generation != Some(generation))
            .unwrap_or(true)
    }

    /// Reap an orphaned session recovered from disk on startup (if any).
    pub async fn reap_orphaned_session(&self) -> Option<DisconnectResponse> {
        let has_orphaned = self
            .session
            .lock()
            .ok()
            .and_then(|g| {
                g.as_ref().map(|s| {
                    s.state == ConnectionStateKind::Error
                        && s.tunnel.is_none()
                        && (s.job_id.is_some()
                            || s.remote_pid.is_some()
                            || s.orphaned_tunnel_pid.is_some())
                })
            })
            .unwrap_or(false);
        if has_orphaned {
            self.disconnect().await.ok()
        } else {
            None
        }
    }

    pub fn proxy_client(&self) -> &reqwest::Client {
        &self.tunnel_proxy_client
    }

    pub fn with_runner(mut self, runner: Arc<dyn SshRunner>) -> Self {
        self.runner = runner;
        self
    }

    pub fn with_ssh_config_path(mut self, path: impl Into<PathBuf>) -> Self {
        self.ssh_config_override = Some(path.into());
        self
    }

    pub fn load_profiles(&self) -> Vec<RemoteClusterProfile> {
        let _guard = self.profiles_lock.lock().ok();
        let Ok(raw) = std::fs::read_to_string(&self.profiles_path) else {
            return Vec::new();
        };
        serde_json::from_str::<Vec<RemoteClusterProfile>>(&raw)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| validate_profile(&p).ok())
            .collect()
    }

    fn read_profiles_strict_locked(&self) -> Result<Vec<RemoteClusterProfile>, String> {
        match std::fs::read_to_string(&self.profiles_path) {
            Ok(raw) => serde_json::from_str::<Vec<RemoteClusterProfile>>(&raw).map_err(|e| {
                format!(
                    "remote_profiles.json is malformed ({e}); refusing to overwrite saved profiles"
                )
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(format!("failed reading remote_profiles.json: {e}")),
        }
    }

    fn save_profiles_locked(&self, profiles: &[RemoteClusterProfile]) -> Result<(), String> {
        if let Some(parent) = self.profiles_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed creating cache dir: {e}"))?;
        }
        let json = serde_json::to_string_pretty(profiles)
            .map_err(|e| format!("failed serializing profiles: {e}"))?;
        let tmp_path = self.profiles_path.with_extension("json.tmp");
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp_path)
                .map_err(|e| format!("failed creating temp profiles file: {e}"))?;
            f.write_all(json.as_bytes())
                .map_err(|e| format!("failed writing temp profiles file: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            std::fs::write(&tmp_path, json)
                .map_err(|e| format!("failed writing temp profiles file: {e}"))?;
        }
        std::fs::rename(&tmp_path, &self.profiles_path)
            .map_err(|e| format!("failed committing profiles file: {e}"))?;
        Ok(())
    }

    pub fn upsert_profile(&self, req: UpsertProfileRequest) -> Result<RemoteClusterProfile, String> {
        let id = match req.id.as_deref() {
            Some(raw) => {
                if contains_control_or_unsafe_whitespace(raw) {
                    return Err("profile id must be 1..=64 safe characters".into());
                }
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    slugify_profile_id(&req.name, &req.ssh_host)
                } else {
                    validate_profile_id(trimmed)?
                }
            }
            None => slugify_profile_id(&req.name, &req.ssh_host),
        };
        let candidate = RemoteClusterProfile {
            id,
            name: req.name,
            ssh_host: req.ssh_host,
            user: req.user,
            port: req.port,
            scheduler: req.scheduler,
            cpus: req.cpus,
            ram_gb: req.ram_gb,
            gpus: req.gpus,
            gpu_type: req.gpu_type,
            partition: req.partition,
            account: req.account,
            walltime: req.walltime,
            remote_binary: req.remote_binary,
            remote_cache_dir: req.remote_cache_dir,
            remote_snapshot: req.remote_snapshot,
        };
        let validated = validate_profile(&candidate)?;

        let _guard = self
            .profiles_lock
            .lock()
            .map_err(|_| "profiles lock poisoned".to_string())?;
        let mut list = self.read_profiles_strict_locked()?;

        if let Some(pos) = list.iter().position(|p| p.id == validated.id) {
            list[pos] = validated.clone();
        } else {
            list.push(validated.clone());
        }
        self.save_profiles_locked(&list)?;
        Ok(validated)
    }

    pub fn delete_profile(&self, raw_id: &str) -> Result<bool, String> {
        let id = validate_profile_id(raw_id)?;
        let _guard = self
            .profiles_lock
            .lock()
            .map_err(|_| "profiles lock poisoned".to_string())?;
        let mut list = self.read_profiles_strict_locked()?;
        let before = list.len();
        list.retain(|p| p.id != id);
        let removed = list.len() != before;
        if removed {
            self.save_profiles_locked(&list)?;
        }
        Ok(removed)
    }

    pub fn list_profiles_response(&self) -> ProfilesListResponse {
        let profiles = self.load_profiles();
        let (discovered_hosts, ssh_config_path) =
            discover_ssh_config_hosts(self.ssh_config_override.as_deref());
        let ssh_config_found = ssh_config_path.is_some();
        let local_hardware = collect_local_hardware();
        ProfilesListResponse {
            profiles,
            discovered_hosts,
            local_hardware,
            ssh_config_path,
            ssh_config_found,
        }
    }

    /// Returns `(local_port, auth_token)` when a remote session is `Connected` and its SSH
    /// tunnel process is alive. If the tunnel has exited unexpectedly, transitions the session
    /// to `Error` and returns `None` so requests fall back to local compute.
    pub fn active_tunnel_target(&self) -> Option<(u16, String)> {
        let mut guard = self.session.lock().ok()?;
        let sess = guard.as_mut()?;
        if sess.state != ConnectionStateKind::Connected {
            return None;
        }
        let tunnel_alive = sess
            .tunnel
            .as_mut()
            .map(|t| t.is_alive())
            .unwrap_or(false);
        if !tunnel_alive {
            sess.state = ConnectionStateKind::Error;
            sess.error = Some("SSH tunnel exited unexpectedly".into());
            return None;
        }
        Some((sess.local_port, sess.auth_token.clone()))
    }

    /// Mark an active connected session as lost when a proxied request fails to connect to the
    /// local tunnel port, so subsequent requests immediately route locally and status reflects it.
    pub fn mark_tunnel_lost(&self, reason: &str) {
        if let Ok(mut guard) = self.session.lock() {
            if let Some(sess) = guard.as_mut() {
                if sess.state == ConnectionStateKind::Connected {
                    sess.state = ConnectionStateKind::Error;
                    sess.error = Some(reason.to_string());
                    if let Some(mut tunnel) = sess.tunnel.take() {
                        tunnel.terminate();
                    }
                }
            }
        }
    }

    pub fn current_status(&self) -> RemoteStatusResponse {
        let local_hardware = collect_local_hardware();
        let mut guard = match self.session.lock() {
            Ok(g) => g,
            Err(_) => {
                return RemoteStatusResponse {
                    mode: "local".into(),
                    state: ConnectionStateKind::Disconnected,
                    scheduler: None,
                    profile: None,
                    local_endpoint: None,
                    remote_node: None,
                    remote_port: None,
                    local_port: None,
                    job_id: None,
                    tunnel_pid: None,
                    allocated_cpus: None,
                    allocated_ram_gb: None,
                    allocated_gpus: None,
                    connected_since: None,
                    error: None,
                    job_state: None,
                    has_auth_token: false,
                    local_hardware,
                };
            }
        };

        if let Some(ref mut sess) = *guard {
            let tunnel_alive = sess
                .tunnel
                .as_mut()
                .map(|t| t.is_alive())
                .unwrap_or(false);
            if sess.state == ConnectionStateKind::Connected && !tunnel_alive {
                sess.state = ConnectionStateKind::Error;
                sess.error = Some("SSH tunnel exited unexpectedly".into());
            }
            let tunnel_pid = sess
                .tunnel
                .as_ref()
                .and_then(|t| t.pid())
                .or(sess.orphaned_tunnel_pid);
            let is_remote = sess.state == ConnectionStateKind::Connected;
            return RemoteStatusResponse {
                mode: if is_remote {
                    "remote".into()
                } else {
                    "local".into()
                },
                state: sess.state,
                scheduler: Some(sess.scheduler),
                profile: Some(sess.profile.clone()),
                local_endpoint: Some(format!("http://127.0.0.1:{}", sess.local_port)),
                remote_node: Some(sess.remote_node.clone()),
                remote_port: Some(sess.remote_port),
                local_port: Some(sess.local_port),
                job_id: sess.job_id.clone(),
                tunnel_pid,
                allocated_cpus: Some(sess.profile.cpus),
                allocated_ram_gb: Some(sess.profile.ram_gb),
                allocated_gpus: Some(sess.profile.gpus),
                connected_since: Some(sess.connected_since),
                error: sess.error.clone(),
                job_state: sess.job_state.clone(),
                has_auth_token: is_remote && !sess.auth_token.is_empty(),
                local_hardware,
            };
        }

        RemoteStatusResponse {
            mode: "local".into(),
            state: ConnectionStateKind::Disconnected,
            scheduler: None,
            profile: None,
            local_endpoint: None,
            remote_node: None,
            remote_port: None,
            local_port: None,
            job_id: None,
            tunnel_pid: None,
            allocated_cpus: None,
            allocated_ram_gb: None,
            allocated_gpus: None,
            connected_since: None,
            error: None,
            job_state: None,
            has_auth_token: false,
            local_hardware,
        }
    }

    pub async fn probe_host(&self, req: ProbeRequest) -> Result<ProbeResponse, String> {
        let host = validate_ssh_host(&req.ssh_host)?;
        let user = validate_optional_username(req.user.as_deref())?;
        let port = validate_optional_port(req.port)?;
        let custom_bin =
            validate_optional_remote_path(req.remote_binary.as_deref(), "remote_binary")?;

        let target = SshTarget { host, user, port };
        let remote_cmd = build_probe_remote_command(custom_bin.as_deref());
        let started = Instant::now();
        let out = self
            .runner
            .run_remote_command(
                &target,
                &remote_cmd,
                None,
                Duration::from_secs(PROBE_COMMAND_TIMEOUT_SECS),
            )
            .await;
        let elapsed_ms = started.elapsed().as_millis() as u64;

        match out {
            Ok(cmd_out) => {
                if cmd_out.status_code != 0 && !cmd_out.stdout.contains("===CGS_PROBE_START===") {
                    let stderr_clean = cmd_out.stderr.trim();
                    return Ok(ProbeResponse {
                        reachable: false,
                        hostname: target.host,
                        os: "unknown".into(),
                        cpus: 0,
                        ram_gb: 0,
                        gpus: Vec::new(),
                        scheduler: SchedulerKind::Direct,
                        detected_schedulers: Vec::new(),
                        partitions: Vec::new(),
                        remote_cgs_found: false,
                        remote_cgs_path: None,
                        probe_ms: elapsed_ms,
                        error: Some(if stderr_clean.is_empty() {
                            format!("SSH probe exited with status {}", cmd_out.status_code)
                        } else {
                            stderr_clean.to_string()
                        }),
                    });
                }
                Ok(parse_probe_output(&cmd_out.stdout, elapsed_ms))
            }
            Err(err) => Ok(ProbeResponse {
                reachable: false,
                hostname: target.host,
                os: "unknown".into(),
                cpus: 0,
                ram_gb: 0,
                gpus: Vec::new(),
                scheduler: SchedulerKind::Direct,
                detected_schedulers: Vec::new(),
                partitions: Vec::new(),
                remote_cgs_found: false,
                remote_cgs_path: None,
                probe_ms: elapsed_ms,
                error: Some(err),
            }),
        }
    }

    pub async fn connect(&self, req: LaunchConfigRequest) -> Result<RemoteStatusResponse, String> {
        let profile = validate_launch_config(&req)?;
        // A second connect would otherwise wait up to the queue timeout behind a queued job.
        let _connect_guard = self
            .connect_lock
            .try_lock()
            .map_err(|_| CONNECT_IN_PROGRESS.to_string())?;
        let resolved_user = profile.user.clone().or_else(|| {
            resolve_ssh_config_user(&profile.ssh_host, self.ssh_config_override.as_deref())
        });
        let target = SshTarget {
            host: profile.ssh_host.clone(),
            user: resolved_user,
            port: profile.port,
        };

        // Disconnect any prior active session cleanly first
        let _ = self.disconnect().await;

        // Track this connect attempt so a concurrent `disconnect()` cancels it even before
        // `self.session` is populated (during probe, Direct launch, or sbatch/qsub/bsub).
        let (flight_gen, _flight_guard) = self.begin_connect_flight();

        // Defer ephemeral local port allocation until after batch rendezvous so another local
        // process cannot claim the port during an up-to-30-min queue wait.
        let requested_local_port = req.local_port.filter(|&p| p > 0);
        let preview_local_port = requested_local_port.unwrap_or(0);
        let session_tag = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() % 100_000_000)
            .unwrap_or(1001);
        let auth_token = generate_session_token()?;

        // Resolve `Auto` scheduler via quick probe
        let resolved_scheduler = if profile.scheduler == SchedulerKind::Auto {
            let probe = self
                .probe_host(ProbeRequest {
                    ssh_host: profile.ssh_host.clone(),
                    user: profile.user.clone(),
                    port: profile.port,
                    remote_binary: Some(profile.remote_binary.clone()),
                })
                .await?;
            if self.is_connect_cancelled(flight_gen) {
                return Err("Connect cancelled by disconnect".into());
            }
            if !probe.reachable {
                return Err(probe.error.unwrap_or_else(|| {
                    format!("Host '{}' is unreachable via SSH", profile.ssh_host)
                }));
            }
            probe.scheduler
        } else {
            profile.scheduler
        };

        // Scheduler workers bind `:0` by default (kernel-assigned ephemeral port discovered via
        // `CGS_PORT_FILE`), avoiding predictable port collisions. Direct SSH picks a random port
        // from `/dev/urandom` when `req.remote_port` is omitted.
        let remote_port = match req.remote_port {
            Some(p) if p >= 1024 => p,
            _ => match resolved_scheduler {
                SchedulerKind::Slurm | SchedulerKind::Pbs | SchedulerKind::Lsf => 0,
                SchedulerKind::Direct | SchedulerKind::Auto => generate_ephemeral_direct_port()?,
            },
        };

        let (remote_node, active_remote_port, job_id, remote_pid, rendezvous_file) =
            match resolved_scheduler {
                SchedulerKind::Direct | SchedulerKind::Auto => {
                    let preview = generate_launch_preview(
                        &profile,
                        SchedulerKind::Direct,
                        preview_local_port,
                        remote_port,
                        "",
                        &auth_token,
                    );
                    // Script on stdin keeps the token and env vars out of argv (`ps`) on a shared host.
                    let out = self
                        .runner
                        .run_remote_command(
                            &target,
                            "sh -s",
                            Some(&preview.script),
                            Duration::from_secs(SUBMIT_COMMAND_TIMEOUT_SECS),
                        )
                        .await?;
                    if out.status_code != 0 {
                        return Err(format!(
                            "Failed to start remote cgs-server via Direct SSH: {}",
                            out.stderr.trim()
                        ));
                    }
                    let pid = out
                        .stdout
                        .lines()
                        .last()
                        .and_then(|l| l.trim().parse::<u32>().ok());
                    if self.is_connect_cancelled(flight_gen) {
                        if let Some(p) = pid {
                            let _ = self
                                .runner
                                .run_remote_command(
                                    &target,
                                    &format!("kill {p} 2>/dev/null || true"),
                                    None,
                                    Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
                                )
                                .await;
                        }
                        return Err("Connect cancelled; stopped remote Direct SSH worker".into());
                    }
                    // Record & persist the Direct worker PID now so Disconnect or a restart can reap it.
                    let connecting = ActiveRemoteSession {
                        state: ConnectionStateKind::Connecting,
                        scheduler: SchedulerKind::Direct,
                        profile: profile.clone(),
                        local_port: preview_local_port,
                        remote_node: profile.ssh_host.clone(),
                        remote_port,
                        job_id: None,
                        remote_pid: pid,
                        rendezvous_file: None,
                        tunnel: None,
                        orphaned_tunnel_pid: None,
                        connected_since: 0,
                        error: None,
                        job_state: None,
                        auth_token: auth_token.clone(),
                    };
                    self.persist_session(&connecting);
                    if let Ok(mut guard) = self.session.lock() {
                        *guard = Some(connecting);
                    }
                    ("127.0.0.1".to_string(), remote_port, None, pid, None)
                }
                SchedulerKind::Slurm | SchedulerKind::Pbs | SchedulerKind::Lsf => {
                    let rdv_path = format!("{REMOTE_RUN_DIR}/rdv-{session_tag}.txt");
                    let preview = generate_launch_preview(
                        &profile,
                        resolved_scheduler,
                        preview_local_port,
                        remote_port,
                        &rdv_path,
                        &auth_token,
                    );
                    let submit_cmd = submit_command(resolved_scheduler);
                    let submit_out = self
                        .runner
                        .run_remote_command(
                            &target,
                            &submit_cmd,
                            Some(&preview.script),
                            Duration::from_secs(SUBMIT_COMMAND_TIMEOUT_SECS),
                        )
                        .await?;
                    if submit_out.status_code != 0 {
                        return Err(format!(
                            "Job submission ({submit_cmd}) failed: {}",
                            submit_out.stderr.trim()
                        ));
                    }
                    let jid = parse_submitted_job_id(resolved_scheduler, &submit_out.stdout)?;
                    if self.is_connect_cancelled(flight_gen) {
                        let _ = self
                            .cancel_remote_job(&target, resolved_scheduler, &jid, Some(&rdv_path))
                            .await;
                        return Err(format!("Connect cancelled; job {jid} was cancelled"));
                    }

                    // Record & persist the job now so Disconnect or a server restart can cancel it while it queues.
                    let connecting = ActiveRemoteSession {
                        state: ConnectionStateKind::Connecting,
                        scheduler: resolved_scheduler,
                        profile: profile.clone(),
                        local_port: preview_local_port,
                        remote_node: profile.ssh_host.clone(),
                        remote_port,
                        job_id: Some(jid.clone()),
                        remote_pid: None,
                        rendezvous_file: Some(rdv_path.clone()),
                        tunnel: None,
                        orphaned_tunnel_pid: None,
                        connected_since: 0,
                        error: None,
                        job_state: None,
                        auth_token: auth_token.clone(),
                    };
                    self.persist_session(&connecting);
                    if let Ok(mut guard) = self.session.lock() {
                        *guard = Some(connecting);
                    }

                    // Poll rendezvous file + scheduler state until the compute node writes
                    // `<compute_node>:<remote_port>`, the job dies, or the queue deadline passes.
                    let poll_cmd = rendezvous_poll_command(resolved_scheduler, &jid, &rdv_path);
                    let deadline = Instant::now() + Duration::from_secs(QUEUE_TIMEOUT_SECS);
                    let mut empty_polls = 0;
                    let (node, node_port) = loop {
                        // Registered before the check so a Disconnect during the poll still wakes us.
                        let cancelled = self.cancel_notify.notified();
                        tokio::pin!(cancelled);
                        cancelled.as_mut().enable();
                        if self.is_connect_cancelled(flight_gen) || !self.session_holds_job(&jid) {
                            return Err(format!("Connect cancelled; job {jid} was cancelled"));
                        }
                        let poll = self
                            .runner
                            .run_remote_command(&target, &poll_cmd, None, Duration::from_secs(20))
                            .await;
                        // ssh exits 255 when it cannot reach the login node; a missing `---`
                        // marker means the remote command never ran. Both are transient: retry
                        // until the queue deadline instead of cancelling a healthy job.
                        let (endpoint, state, transient) = match &poll {
                            Ok(out) => {
                                let (endpoint, state) = parse_rendezvous_poll(&out.stdout);
                                let transient =
                                    out.status_code == 255 || !out.stdout.contains("---");
                                (endpoint, state, transient)
                            }
                            Err(_) => (None, None, true),
                        };
                        if let Some(ep) = endpoint {
                            break ep;
                        }
                        let failure = match state {
                            Some(st) if is_terminal_job_state(&st) => Some(format!(
                                "job {jid} ended with state {st} before starting cgs-server"
                            )),
                            Some(st) => {
                                empty_polls = 0;
                                self.set_job_state(&jid, st);
                                None
                            }
                            None if transient => None,
                            None => {
                                empty_polls += 1;
                                (empty_polls >= MAX_EMPTY_STATE_POLLS).then(|| {
                                    format!("job {jid} left the queue before starting cgs-server")
                                })
                            }
                        };
                        if let Some(msg) = failure {
                            let msg = format!(
                                "{} {msg}{}",
                                resolved_scheduler.as_str(),
                                self.job_log_tail(&target, resolved_scheduler, &jid).await
                            );
                            return Err(self
                                .abort_job(&target, resolved_scheduler, &jid, &rdv_path, msg)
                                .await);
                        }
                        if Instant::now() >= deadline {
                            let msg = format!(
                                "Timed out after {} min waiting for {} job {} to start; job cancelled",
                                QUEUE_TIMEOUT_SECS / 60,
                                resolved_scheduler.as_str(),
                                jid
                            );
                            return Err(self
                                .abort_job(&target, resolved_scheduler, &jid, &rdv_path, msg)
                                .await);
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(self.runner.rendezvous_interval()) => {}
                            _ = cancelled => {}
                        }
                    };

                    (node, node_port, Some(jid), None, Some(rdv_path))
                }
            };

        if self.is_connect_cancelled(flight_gen) {
            return Err("Connect cancelled by disconnect".into());
        }

        // Allocate the ephemeral local port right before spawning the SSH tunnel so it is not
        // stolen while a batch job sits in the cluster queue.
        let local_port = match requested_local_port {
            Some(p) => p,
            None => allocate_free_local_port()?,
        };

        // Open SSH local port forward tunnel
        let mut tunnel = match self
            .runner
            .spawn_tunnel(&target, local_port, &remote_node, active_remote_port)
            .await
        {
            Ok(t) => t,
            Err(err) => {
                if let (Some(jid), Some(rdv)) = (&job_id, &rendezvous_file) {
                    return Err(self
                        .abort_job(&target, resolved_scheduler, jid, rdv, err)
                        .await);
                }
                if let Some(pid) = remote_pid {
                    self.clear_session_if_direct_pid(pid);
                    let _ = self
                        .runner
                        .run_remote_command(
                            &target,
                            &format!("kill {pid} 2>/dev/null || true"),
                            None,
                            Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
                        )
                        .await;
                }
                return Err(err);
            }
        };

        // Wait for tunneled `/api/health` to become ready.
        // Direct SSH workers load `CGS_SNAPSHOT` synchronously before binding `serve()`, so give
        // them a larger startup readiness budget than batch jobs (which already signaled readiness
        // via their rendezvous file).
        let health_poll_attempts = match resolved_scheduler {
            SchedulerKind::Direct | SchedulerKind::Auto => {
                if profile.remote_snapshot.is_some() {
                    DIRECT_SNAPSHOT_HEALTH_POLL_ATTEMPTS
                } else {
                    DIRECT_HEALTH_POLL_ATTEMPTS
                }
            }
            SchedulerKind::Slurm | SchedulerKind::Pbs | SchedulerKind::Lsf => HEALTH_POLL_ATTEMPTS,
        };
        let mut healthy = false;
        let mut cancelled_during_health = false;
        for _ in 0..health_poll_attempts {
            let cancelled = self.cancel_notify.notified();
            tokio::pin!(cancelled);
            cancelled.as_mut().enable();
            if self.is_connect_cancelled(flight_gen) {
                cancelled_during_health = true;
                break;
            }
            if !tunnel.is_alive() {
                break;
            }
            if self
                .runner
                .check_health(local_port, &auth_token)
                .await
                .unwrap_or(false)
            {
                healthy = true;
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep(self.runner.poll_interval()) => {}
                _ = cancelled => {
                    if self.is_connect_cancelled(flight_gen) {
                        cancelled_during_health = true;
                        break;
                    }
                }
            }
        }

        if cancelled_during_health {
            tunnel.terminate();
            if let (Some(jid), Some(rdv)) = (&job_id, &rendezvous_file) {
                if self.session_holds_job(jid) {
                    let _ = self
                        .abort_job(&target, resolved_scheduler, jid, rdv, String::new())
                        .await;
                }
                return Err(format!("Connect cancelled; job {jid} was cancelled"));
            }
            if let Some(pid) = remote_pid {
                if self.clear_session_if_direct_pid(pid) {
                    let _ = self
                        .runner
                        .run_remote_command(
                            &target,
                            &format!("kill {pid} 2>/dev/null || true"),
                            None,
                            Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
                        )
                        .await;
                }
            }
            return Err("Connect cancelled by disconnect".into());
        }

        if !healthy {
            tunnel.terminate();
            let msg = format!(
                "SSH tunnel to {}:{} did not pass /api/health readiness check on local port {}",
                remote_node, active_remote_port, local_port
            );
            if let (Some(jid), Some(rdv)) = (&job_id, &rendezvous_file) {
                // A missing or crashing binary only shows up here; the job log says why.
                let msg = format!(
                    "{msg}{}",
                    self.job_log_tail(&target, resolved_scheduler, jid).await
                );
                return Err(self
                    .abort_job(&target, resolved_scheduler, jid, rdv, msg)
                    .await);
            } else if let Some(pid) = remote_pid {
                let msg = format!("{msg}{}", self.direct_log_tail(&target, active_remote_port).await);
                self.clear_session_if_direct_pid(pid);
                let _ = self
                    .runner
                    .run_remote_command(
                        &target,
                        &format!("kill {pid} 2>/dev/null || true"),
                        None,
                        Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
                    )
                    .await;
                return Err(msg);
            }
            return Err(msg);
        }

        let now_epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let display_node = if remote_node == "127.0.0.1" {
            profile.ssh_host.clone()
        } else {
            remote_node
        };

        let mut persisted_connected: Option<PersistedRemoteSession> = None;
        if let Ok(mut guard) = self.session.lock() {
            // Checked under the same lock as the write, so a Disconnect cannot slip in between.
            let cancelled = self.is_connect_cancelled(flight_gen)
                || match (&job_id, remote_pid) {
                    (Some(jid), _) => {
                        guard.as_ref().and_then(|s| s.job_id.as_deref()) != Some(jid.as_str())
                    }
                    (None, Some(pid)) => guard.as_ref().and_then(|s| s.remote_pid) != Some(pid),
                    (None, None) => guard.is_none(),
                };
            if cancelled {
                tunnel.terminate();
                return Err(match job_id {
                    Some(jid) => format!("Connect cancelled; job {jid} was cancelled"),
                    None => "Connect cancelled by disconnect".into(),
                });
            }
            let connected = ActiveRemoteSession {
                state: ConnectionStateKind::Connected,
                scheduler: resolved_scheduler,
                profile,
                local_port,
                remote_node: display_node,
                remote_port: active_remote_port,
                job_id,
                remote_pid,
                rendezvous_file,
                tunnel: Some(tunnel),
                orphaned_tunnel_pid: None,
                connected_since: now_epoch,
                error: None,
                job_state: None,
                auth_token,
            };
            persisted_connected = Some(connected.to_persisted());
            *guard = Some(connected);
        }
        if let Some(persisted) = persisted_connected {
            if let Err(err) = write_persisted_session_file(&self.session_state_path, &persisted) {
                tracing::warn!("failed persisting connected remote session: {err}");
            }
        }

        let manager = self.clone();
        tokio::task::spawn_blocking(move || manager.current_status())
            .await
            .map_err(|e| format!("failed collecting remote status: {e}"))
    }

    fn session_holds_job(&self, jid: &str) -> bool {
        self.session
            .lock()
            .map(|g| g.as_ref().and_then(|s| s.job_id.as_deref()) == Some(jid))
            .unwrap_or(false)
    }

    fn clear_session_if_direct_pid(&self, pid: u32) -> bool {
        let mut cleared = false;
        if let Ok(mut guard) = self.session.lock() {
            if guard.as_ref().and_then(|s| s.remote_pid) == Some(pid) {
                *guard = None;
                cleared = true;
            }
        }
        if cleared {
            self.clear_persisted_session();
        }
        cleared
    }

    /// `"; log ~/<path>:\n<last 40 lines>"` for a batch job, for connect error messages.
    async fn job_log_tail(
        &self,
        target: &SshTarget,
        scheduler: SchedulerKind,
        jid: &str,
    ) -> String {
        let log = job_log_path(scheduler, jid);
        let q_log = shell_quote_posix(&log);
        let tail = self
            .runner
            .run_remote_command(
                target,
                &format!("tail -n 40 {q_log} 2>/dev/null; true"),
                None,
                Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
            )
            .await
            .map(|o| o.stdout)
            .unwrap_or_default();
        format!("; log ~/{log}:\n{}", tail.trim())
    }

    /// `"; log ~/<path>:\n<last 40 lines>"` for a Direct SSH worker, for connect error messages.
    async fn direct_log_tail(&self, target: &SshTarget, remote_port: u16) -> String {
        let log = format!("{REMOTE_RUN_DIR}/cgs-direct-{remote_port}.log");
        let tail = self
            .runner
            .run_remote_command(
                target,
                &format!("tail -n 40 '{log}' 2>/dev/null; true"),
                None,
                Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
            )
            .await
            .map(|o| o.stdout)
            .unwrap_or_default();
        let trimmed = tail.trim();
        if trimmed.is_empty() {
            String::new()
        } else {
            format!("; log ~/{log}:\n{trimmed}")
        }
    }

    fn set_job_state(&self, jid: &str, state: String) {
        if let Ok(mut guard) = self.session.lock() {
            if let Some(sess) = guard.as_mut().filter(|s| s.job_id.as_deref() == Some(jid)) {
                sess.job_state = Some(state);
            }
        }
    }

    /// Cancel a submitted job after a failed connect and clear its session; returns `msg`.
    async fn abort_job(
        &self,
        target: &SshTarget,
        scheduler: SchedulerKind,
        jid: &str,
        rdv_path: &str,
        msg: String,
    ) -> String {
        if let Ok(mut guard) = self.session.lock() {
            if guard.as_ref().and_then(|s| s.job_id.as_deref()) == Some(jid) {
                *guard = None;
            }
        }
        self.clear_persisted_session();
        let _ = self
            .cancel_remote_job(target, scheduler, jid, Some(rdv_path))
            .await;
        msg
    }

    async fn cancel_remote_job(
        &self,
        target: &SshTarget,
        scheduler: SchedulerKind,
        job_id: &str,
        rendezvous_file: Option<&str>,
    ) -> Result<(), String> {
        let jid = validate_job_id(job_id)?;
        let q_jid = shell_quote_posix(&jid);
        let cancel_bin = match scheduler {
            SchedulerKind::Slurm => "scancel",
            SchedulerKind::Pbs => "qdel",
            SchedulerKind::Lsf => "bkill",
            SchedulerKind::Direct | SchedulerKind::Auto => return Ok(()),
        };
        let mut cmd = format!("{cancel_bin} {q_jid}");
        if let Some(rdv) = rendezvous_file {
            if is_safe_rendezvous_path(rdv) {
                let q_rdv = shell_quote_posix(rdv);
                let q_port = shell_quote_posix(&format!("{rdv}.port"));
                cmd.push_str(&format!("; rm -f {q_rdv} {q_port}"));
            }
        }
        let _ = self
            .runner
            .run_remote_command(
                target,
                &cmd,
                None,
                Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
            )
            .await?;
        Ok(())
    }

    pub async fn disconnect(&self) -> Result<DisconnectResponse, String> {
        // Mark any in-flight connect attempt as cancelled BEFORE taking `self.session`, so
        // launches in probe / Direct startup / sbatch submission cannot race past disconnect.
        let was_connecting = self
            .connect_flight
            .lock()
            .map(|mut flight| {
                if flight.active_generation.is_some() {
                    flight.cancelled = true;
                    true
                } else {
                    false
                }
            })
            .unwrap_or(false);

        let taken = self
            .session
            .lock()
            .map_err(|_| "session lock poisoned".to_string())?
            .take();
        self.clear_persisted_session();
        // A connect waiting on this job's queue or health check stops right away.
        self.cancel_notify.notify_waiters();

        let Some(mut sess) = taken else {
            return Ok(DisconnectResponse {
                ok: true,
                mode: "local".into(),
                cancelled_job_id: None,
                terminated_tunnel_pid: None,
                message: if was_connecting {
                    "Cancelled in-flight remote connection".into()
                } else {
                    "Already using local workstation compute".into()
                },
            });
        };

        let terminated_tunnel_pid = if let Some(mut tunnel) = sess.tunnel.take() {
            let pid = tunnel.pid();
            tunnel.terminate();
            pid
        } else if let Some(orphan_pid) = sess.orphaned_tunnel_pid.take() {
            let _ = terminate_orphaned_ssh_tunnel_pid(orphan_pid);
            Some(orphan_pid)
        } else {
            None
        };

        let target = SshTarget {
            host: sess.profile.ssh_host.clone(),
            user: sess.profile.user.clone(),
            port: sess.profile.port,
        };

        let cancelled_job_id = sess.job_id.clone();
        if let Some(ref jid) = cancelled_job_id {
            let _ = self
                .cancel_remote_job(
                    &target,
                    sess.scheduler,
                    jid,
                    sess.rendezvous_file.as_deref(),
                )
                .await;
        } else if let Some(pid) = sess.remote_pid {
            let _ = self
                .runner
                .run_remote_command(
                    &target,
                    &format!("kill {pid} 2>/dev/null || true"),
                    None,
                    Duration::from_secs(CANCEL_COMMAND_TIMEOUT_SECS),
                )
                .await;
        }

        Ok(DisconnectResponse {
            ok: true,
            mode: "local".into(),
            cancelled_job_id: cancelled_job_id.clone(),
            terminated_tunnel_pid,
            message: match cancelled_job_id {
                Some(jid) => format!(
                    "Disconnected SSH tunnel and cancelled {} job {}",
                    sess.scheduler.as_str(),
                    jid
                ),
                None => format!(
                    "Disconnected SSH tunnel from {}",
                    sess.profile.ssh_host
                ),
            },
        })
    }
}

fn allocate_free_local_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to allocate ephemeral local port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed reading local port: {e}"))?
        .port();
    Ok(port)
}

// ============================================================================
// Axum HTTP Route Handlers
// ============================================================================

pub async fn profiles_get_handler(State(state): State<AppState>) -> Response {
    let manager = state.remote_ssh.clone();
    match tokio::task::spawn_blocking(move || manager.list_profiles_response()).await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed collecting remote profiles: {e}"),
        ),
    }
}

pub async fn profiles_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertProfileRequest>,
) -> Response {
    let manager = state.remote_ssh.clone();
    match tokio::task::spawn_blocking(move || manager.upsert_profile(req)).await {
        Ok(Ok(profile)) => (StatusCode::OK, Json(profile)).into_response(),
        Ok(Err(err)) => json_error(StatusCode::BAD_REQUEST, err),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed saving remote profile: {e}"),
        ),
    }
}

pub async fn profiles_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let manager = state.remote_ssh.clone();
    let id_for_task = id.clone();
    match tokio::task::spawn_blocking(move || manager.delete_profile(&id_for_task)).await {
        Ok(Ok(true)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "deleted_id": id })),
        )
            .into_response(),
        Ok(Ok(false)) => json_error(StatusCode::NOT_FOUND, format!("profile '{id}' not found")),
        Ok(Err(err)) => json_error(StatusCode::BAD_REQUEST, err),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed deleting remote profile: {e}"),
        ),
    }
}

pub async fn probe_handler(
    State(state): State<AppState>,
    Json(req): Json<ProbeRequest>,
) -> Response {
    match state.remote_ssh.probe_host(req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(err) => json_error(StatusCode::BAD_REQUEST, err),
    }
}

pub async fn preview_script_handler(Json(req): Json<LaunchConfigRequest>) -> Response {
    let profile = match validate_launch_config(&req) {
        Ok(p) => p,
        Err(err) => return json_error(StatusCode::BAD_REQUEST, err),
    };
    let local_port = req.local_port.unwrap_or(18790);
    let resolved = match profile.scheduler {
        SchedulerKind::Auto => SchedulerKind::Slurm,
        other => other,
    };
    let remote_port = req.remote_port.unwrap_or(match resolved {
        SchedulerKind::Direct | SchedulerKind::Auto => 18890,
        SchedulerKind::Slurm | SchedulerKind::Pbs | SchedulerKind::Lsf => 0,
    });
    let preview = generate_launch_preview(
        &profile,
        resolved,
        local_port,
        remote_port,
        &format!("{REMOTE_RUN_DIR}/rdv-<session>.txt"),
        "<generated-per-session>",
    );
    (StatusCode::OK, Json(preview)).into_response()
}

pub async fn connect_handler(
    State(state): State<AppState>,
    Json(req): Json<LaunchConfigRequest>,
) -> Response {
    // Spawned so a dropped HTTP request cannot abandon a job mid-submission.
    let manager = state.remote_ssh.clone();
    match tokio::spawn(async move { manager.connect(req).await }).await {
        Ok(Ok(status)) => (StatusCode::OK, Json(status)).into_response(),
        Ok(Err(err)) if err == CONNECT_IN_PROGRESS => json_error(StatusCode::CONFLICT, err),
        Ok(Err(err)) => json_error(StatusCode::BAD_REQUEST, err),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("connect task failed: {e}"),
        ),
    }
}

pub async fn disconnect_handler(State(state): State<AppState>) -> Response {
    match state.remote_ssh.disconnect().await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

pub async fn status_handler(State(state): State<AppState>) -> Response {
    let manager = state.remote_ssh.clone();
    match tokio::task::spawn_blocking(move || manager.current_status()).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed reading remote status: {e}"),
        ),
    }
}

// ============================================================================
// Remote Tunnel Reverse Proxy Middleware (/api/* -> 127.0.0.1:<local_port>)
// ============================================================================

const DEFAULT_PROXY_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_PROXY_BODY_BYTES: usize = 64 * 1024 * 1024;
const IMPORT_PROXY_BODY_BYTES: usize = 65 * 1024 * 1024;
const LARGE_UPLOAD_PROXY_BODY_BYTES: usize = 256 * 1024 * 1024;
const MAX_PROXY_FALLBACK_RETAIN_BYTES: usize = 1024 * 1024;
const MAX_CONCURRENT_LARGE_PROXY_BODIES: usize = 4;
const PROXY_LOOP_HEADER: &str = "x-cgs-proxied";
const COMPUTE_TARGET_HEADER: &str = "x-cgs-compute-target";

fn proxy_loop_nonce() -> &'static str {
    static NONCE: OnceLock<String> = OnceLock::new();
    NONCE.get_or_init(|| {
        generate_session_token().unwrap_or_else(|_| format!("cgs-loop-{}", std::process::id()))
    })
}

fn is_labs_session_input_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/labs/sessions/") else {
        return false;
    };
    let mut parts = rest.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next(), parts.next()),
        (Some(sid), Some("inputs"), Some(slot), None) if !sid.is_empty() && !slot.is_empty()
    )
}

fn is_toolkit_upload_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/toolkits/") else {
        return false;
    };
    let mut parts = rest.split('/');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(tool), Some("upload"), None) if !tool.is_empty()
    )
}

fn large_proxy_body_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: std::sync::OnceLock<Arc<tokio::sync::Semaphore>> = std::sync::OnceLock::new();
    SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_LARGE_PROXY_BODIES)))
}

/// Endpoint-aware request body byte cap for the remote SSH tunnel proxy.
/// Matches per-route `DefaultBodyLimit` layers in `lib.rs` and `routes_labs.rs`
/// (2 MiB default, 64 MiB toolkit/movie/upstream uploads, 65 MiB universal import,
/// 256 MiB FITS 2D export and lab session inputs).
pub fn remote_proxy_request_limit_for_path(path: &str) -> usize {
    if path == "/api/export/fits-2d" || is_labs_session_input_path(path) {
        LARGE_UPLOAD_PROXY_BODY_BYTES
    } else if crate::path_matches_segment(path, "/api/import") {
        IMPORT_PROXY_BODY_BYTES
    } else if matches!(
        path,
        "/api/export/paper-package"
            | "/api/ifu/load"
            | "/api/upload"
            | "/api/toolkit-upload/inspect"
            | "/api/movie/frame"
            | "/api/mcmc-sim/inspect-upload"
            | "/api/wave3d/inspect-upload"
    ) || is_toolkit_upload_path(path)
        || (path.starts_with("/api/upstream-") && path.contains("/upload-"))
    {
        MAX_PROXY_BODY_BYTES
    } else {
        DEFAULT_PROXY_BODY_BYTES
    }
}

/// Returns `true` when an `/api/*` request should be forwarded through the active remote SSH
/// tunnel. Control-plane, local workstation telemetry/filesystem, package/env/cluster/worker
/// management, external-internet archive proxies, local movie assembly, and non-API routes always
/// stay on the local server.
pub fn is_remote_proxyable_api_path(path: &str) -> bool {
    if !path.starts_with("/api/") {
        return false;
    }
    // Reject path-traversal / non-canonical segments so normalized paths like
    // `/api/x/../remote/status` or `/api/%2e%2e/remote/status` can never bypass local-only checks.
    let lower = path.to_ascii_lowercase();
    if path.contains("..")
        || path.contains("//")
        || path.contains('\\')
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        return false;
    }
    const LOCAL_ONLY_EXACT: &[&str] = &[
        "/api/health",
        "/api/check-update",
        "/api/stats",
        "/api/telemetry",
        "/api/perf/telemetry",
        "/api/hf-cache",
        "/api/chat",
        "/api/chat/status",
    ];
    if LOCAL_ONLY_EXACT.contains(&path) {
        return false;
    }
    const LOCAL_ONLY_SEGMENTS: &[&str] = &[
        "/api/auth",
        "/api/remote",
        "/api/notebook",
        "/api/fs",
        "/api/hf",
        "/api/hosted",
        "/api/archive",
        "/api/obs-archive",
        "/api/tng",
        "/api/tap",
        "/api/vo",
        "/api/ai",
        "/api/terminal",
        "/api/cluster",
        "/api/workers",
        "/api/backends",
        "/api/envs",
        "/api/orchestrator",
        "/api/cache",
        "/api/samp",
        "/api/session/bibtex",
        "/api/packfile",
        "/api/splats",
        "/api/movie",
    ];
    !LOCAL_ONLY_SEGMENTS
        .iter()
        .any(|prefix| crate::path_matches_segment(path, prefix))
}

fn is_hop_by_hop_or_stripped_req_header(name: &str) -> bool {
    matches!(
        name,
        "host"
            | "origin"
            | "referer"
            | "authorization"
            | "cookie"
            | "connection"
            | "keep-alive"
            | "transfer-encoding"
            | "te"
            | "trailer"
            | "upgrade"
            | "proxy-authorization"
            | "proxy-authenticate"
            | "accept-encoding"
            | "content-length"
            | "x-cgs-proxied"
    )
}

fn is_hop_by_hop_resp_header(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "keep-alive"
            | "transfer-encoding"
            | "te"
            | "trailer"
            | "upgrade"
            | "proxy-authorization"
            | "proxy-authenticate"
            | "content-length"
            | "content-encoding"
    )
}

/// Endpoint-aware upstream response byte cap for the remote SSH tunnel proxy.
///
/// Most compute endpoints fit within [`crate::bounded_http::MAX_UPSTREAM_BINARY_BYTES`] (64 MiB),
/// whereas `/api/volume/multilevel` concatenates up to 5 concentric `N^3` levels up to `N = 256`
/// (`80 MiB` for scalar `u8`, `320 MiB` for `stars_gri` `RGBA8`).
pub fn remote_proxy_response_limit_for_path(path: &str) -> usize {
    remote_proxy_response_limit_for_path_with_caps(
        path,
        crate::bounded_http::MAX_UPSTREAM_BINARY_BYTES,
        crate::bounded_http::MAX_UPSTREAM_MULTILEVEL_VOLUME_BYTES,
    )
}

fn remote_proxy_response_limit_for_path_with_caps(
    path: &str,
    default_cap: usize,
    multilevel_cap: usize,
) -> usize {
    if path == "/api/volume/multilevel" {
        multilevel_cap
    } else {
        default_cap
    }
}

/// Axum middleware that transparently proxies compute `/api/*` requests to the active remote
/// SSH tunnel (`http://127.0.0.1:<local_port>`) with `Authorization: Bearer <auth_token>` while
/// a remote cluster session is `Connected`, and falls back to local handlers when disconnected
/// or if the tunnel drops.
pub async fn remote_tunnel_proxy_middleware(
    State(state): State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let max_resp_bytes = remote_proxy_response_limit_for_path(req.uri().path());
    remote_tunnel_proxy_middleware_with_limit(state, req, next, max_resp_bytes).await
}

async fn remote_tunnel_proxy_middleware_with_limit(
    state: AppState,
    req: axum::extract::Request,
    next: axum::middleware::Next,
    max_resp_bytes: usize,
) -> Response {
    let path = req.uri().path();
    let is_self_loop = req
        .headers()
        .get(PROXY_LOOP_HEADER)
        .and_then(|v| v.to_str().ok())
        == Some(proxy_loop_nonce());
    if !is_remote_proxyable_api_path(path) || is_self_loop {
        return next.run(req).await;
    }

    let Some((local_port, auth_token)) = state.remote_ssh.active_tunnel_target() else {
        return next.run(req).await;
    };

    let max_req_bytes = remote_proxy_request_limit_for_path(path);
    let _large_body_permit = if max_req_bytes > DEFAULT_PROXY_BODY_BYTES {
        match Arc::clone(large_proxy_body_semaphore()).try_acquire_owned() {
            Ok(permit) => Some(permit),
            Err(_) => {
                return json_error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many concurrent large remote tunnel proxy requests in progress; retry shortly",
                );
            }
        }
    } else {
        None
    };

    let (parts, body) = req.into_parts();
    let body_bytes = match axum::body::to_bytes(body, max_req_bytes).await {
        Ok(b) => b,
        Err(_) => {
            return json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!(
                    "Request body exceeds remote tunnel proxy limit ({} MiB)",
                    max_req_bytes / (1024 * 1024)
                ),
            );
        }
    };

    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or_else(|| parts.uri.path());
    let upstream_url = format!("http://127.0.0.1:{local_port}{path_and_query}");

    let method = match reqwest::Method::from_bytes(parts.method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            let fallback = axum::extract::Request::from_parts(parts, axum::body::Body::from(body_bytes));
            return next.run(fallback).await;
        }
    };

    let mut builder = state
        .remote_ssh
        .proxy_client()
        .request(method, &upstream_url)
        .bearer_auth(&auth_token)
        .header(PROXY_LOOP_HEADER, proxy_loop_nonce());

    for (name, value) in &parts.headers {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop_or_stripped_req_header(&lower) {
            continue;
        }
        if let (Ok(r_name), Ok(r_val)) = (
            reqwest::header::HeaderName::from_bytes(name.as_str().as_bytes()),
            reqwest::header::HeaderValue::from_bytes(value.as_bytes()),
        ) {
            builder = builder.header(r_name, r_val);
        }
    }

    // Only retain a fallback copy for small request bodies (<= 1 MiB) so large uploads do not
    // double-allocate RAM in the proxy middleware.
    let fallback_body = (body_bytes.len() <= MAX_PROXY_FALLBACK_RETAIN_BYTES)
        .then(|| body_bytes.clone());
    if !body_bytes.is_empty() {
        builder = builder.body(body_bytes);
    }

    let upstream_resp = match builder.send().await {
        Ok(resp) => resp,
        Err(err) if err.is_connect() => {
            tracing::warn!(
                "Remote SSH tunnel on 127.0.0.1:{local_port} dropped ({err}); falling back to local compute"
            );
            state
                .remote_ssh
                .mark_tunnel_lost("SSH tunnel connection lost");
            if let Some(fb) = fallback_body {
                let fallback =
                    axum::extract::Request::from_parts(parts, axum::body::Body::from(fb));
                return next.run(fallback).await;
            }
            return json_error(
                StatusCode::BAD_GATEWAY,
                "Remote compute tunnel dropped while forwarding large request body; retry request",
            );
        }
        Err(err) if err.is_timeout() => {
            return json_error(
                StatusCode::GATEWAY_TIMEOUT,
                format!("Remote compute worker timed out: {err}"),
            );
        }
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Remote compute tunnel error: {err}"),
            );
        }
    };

    let status = StatusCode::from_u16(upstream_resp.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let resp_headers = upstream_resp.headers().clone();
    let resp_bytes = match crate::bounded_http::read_bounded_bytes(upstream_resp, max_resp_bytes).await
    {
        Ok(b) => b,
        Err(err @ crate::bounded_http::BoundedReadError::TooLarge { .. }) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Remote compute response exceeds proxy limit: {err}"),
            );
        }
        Err(err) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                format!("Failed reading remote compute response: {err}"),
            );
        }
    };

    let mut out = Response::builder().status(status);
    for (name, value) in &resp_headers {
        let lower = name.as_str().to_ascii_lowercase();
        if is_hop_by_hop_resp_header(&lower) {
            continue;
        }
        if let (Ok(a_name), Ok(a_val)) = (
            axum::http::HeaderName::from_bytes(name.as_str().as_bytes()),
            axum::http::HeaderValue::from_bytes(value.as_bytes()),
        ) {
            out = out.header(a_name, a_val);
        }
    }
    out = out.header(COMPUTE_TARGET_HEADER, "remote");

    out.body(axum::body::Body::from(resp_bytes))
        .unwrap_or_else(|_| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed constructing proxied response",
            )
        })
}

// ============================================================================
// Comprehensive Unit & Integration Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use tower::ServiceExt;

    struct MockTunnel {
        pid: u32,
        alive: Arc<AtomicBool>,
    }

    impl ManagedTunnel for MockTunnel {
        fn pid(&self) -> Option<u32> {
            Some(self.pid)
        }

        fn is_alive(&mut self) -> bool {
            self.alive.load(Ordering::SeqCst)
        }

        fn terminate(&mut self) {
            self.alive.store(false, Ordering::SeqCst);
        }
    }

    struct MockSshRunner {
        probe_stdout: String,
        submit_stdout: String,
        rendezvous_stdout: String,
        commands_seen: Arc<Mutex<Vec<String>>>,
        stdin_seen: Arc<Mutex<Vec<String>>>,
        next_pid: AtomicU32,
        healthy: bool,
        /// The first N polls fail like a dropped ssh link (alternating Err and exit 255).
        flaky_polls: AtomicU32,
        /// The next N good polls report the job as PENDING.
        pending_polls: AtomicU32,
    }

    impl MockSshRunner {
        fn slurm_cluster() -> Self {
            Self {
                probe_stdout: "\
Welcome to ASU Sol Supercomputer!
===CGS_PROBE_START===
OS:Linux x86_64
HOST:sol-login01.asu.edu
CPUS:64
RAM_GB:512
SCHED_SLURM:/usr/bin/sbatch
SCHED_PBS:
SCHED_LSF:
CGS_BIN:/home/user/.cargo/bin/cgs-server
===CGS_GPUS===
NVIDIA A100-SXM4-80GB, 81920
NVIDIA A100-SXM4-80GB, 81920
===CGS_PARTITIONS===
general*|128|515000|(null)|7-00:00:00
htc|64|256000|(null)|4:00:00
publicgpu|64|515000|gpu:a100:4|2-00:00:00
===CGS_PROBE_END===
"
                .to_string(),
                submit_stdout: "9876543;sol\n".to_string(),
                rendezvous_stdout: "c042.hpc.example.edu:18890\n".to_string(),
                commands_seen: Arc::new(Mutex::new(Vec::new())),
                stdin_seen: Arc::new(Mutex::new(Vec::new())),
                next_pid: AtomicU32::new(42001),
                healthy: true,
                flaky_polls: AtomicU32::new(0),
                pending_polls: AtomicU32::new(0),
            }
        }

        fn direct_workstation() -> Self {
            Self {
                probe_stdout: "\
===CGS_PROBE_START===
OS:Linux x86_64
HOST:astro-gpu01.local
CPUS:32
RAM_GB:128
SCHED_SLURM:
SCHED_PBS:
SCHED_LSF:
CGS_BIN:/usr/local/bin/cgs-server
===CGS_GPUS===
NVIDIA RTX 4090, 24564
===CGS_PARTITIONS===
===CGS_PROBE_END===
"
                .to_string(),
                submit_stdout: "55123\n".to_string(),
                rendezvous_stdout: String::new(),
                commands_seen: Arc::new(Mutex::new(Vec::new())),
                stdin_seen: Arc::new(Mutex::new(Vec::new())),
                next_pid: AtomicU32::new(43001),
                healthy: true,
                flaky_polls: AtomicU32::new(0),
                pending_polls: AtomicU32::new(0),
            }
        }
    }

    impl SshRunner for MockSshRunner {
        fn run_remote_command<'a>(
            &'a self,
            _target: &'a SshTarget,
            remote_cmd: &'a str,
            stdin_payload: Option<&'a str>,
            _timeout: Duration,
        ) -> Pin<Box<dyn Future<Output = Result<SshCommandOutput, String>> + Send + 'a>> {
            let cmd = remote_cmd.to_string();
            if let Ok(mut seen) = self.commands_seen.lock() {
                seen.push(cmd.clone());
            }
            if let (Some(payload), Ok(mut seen)) = (stdin_payload, self.stdin_seen.lock()) {
                seen.push(payload.to_string());
            }
            let stdout = if cmd.contains("===CGS_PROBE_START===") {
                self.probe_stdout.clone()
            } else if cmd.starts_with("mkdir -p -m 700 .cgs/run && ") {
                self.submit_stdout.clone()
            } else if cmd.starts_with("cat '.cgs/run/rdv-") {
                // Returns the pre-decrement count, or Err once the counter is used up.
                let take = |n: &AtomicU32| {
                    let v = n.load(Ordering::SeqCst);
                    n.store(v.saturating_sub(1), Ordering::SeqCst);
                    if v > 0 {
                        Ok(v)
                    } else {
                        Err(())
                    }
                };
                if let Ok(n) = take(&self.flaky_polls) {
                    if n % 2 == 1 {
                        return Box::pin(async { Err("ssh connection reset".to_string()) });
                    }
                    return Box::pin(async {
                        Ok(SshCommandOutput {
                            status_code: 255,
                            stdout: String::new(),
                            stderr: "ssh: connect to host sol port 22: Connection refused".into(),
                        })
                    });
                }
                if take(&self.pending_polls).is_ok() {
                    "---\nPENDING\n".to_string()
                } else {
                    self.rendezvous_stdout.clone()
                }
            } else if cmd.starts_with("tail -n 40 '.cgs/run/") {
                "error: cgs-server: command not found\n".to_string()
            } else if cmd == "sh -s" {
                "77412\n".to_string()
            } else {
                String::new()
            };
            Box::pin(async move {
                Ok(SshCommandOutput {
                    status_code: 0,
                    stdout,
                    stderr: String::new(),
                })
            })
        }

        fn spawn_tunnel<'a>(
            &'a self,
            _target: &'a SshTarget,
            _local_port: u16,
            _remote_host: &'a str,
            _remote_port: u16,
        ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
            let pid = self.next_pid.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                Ok(Box::new(MockTunnel {
                    pid,
                    alive: Arc::new(AtomicBool::new(true)),
                }) as Box<dyn ManagedTunnel>)
            })
        }

        fn check_health<'a>(
            &'a self,
            _local_port: u16,
            auth_token: &'a str,
        ) -> Pin<Box<dyn Future<Output = Result<bool, String>> + Send + 'a>> {
            // A real worker answers 401 without its 64-hex-char token.
            let ok = self.healthy
                && auth_token.len() == 64
                && auth_token.bytes().all(|b| b.is_ascii_hexdigit());
            Box::pin(async move { Ok(ok) })
        }

        fn poll_interval(&self) -> Duration {
            Duration::from_millis(1)
        }

        fn rendezvous_interval(&self) -> Duration {
            Duration::from_millis(1)
        }
    }

    #[test]
    fn test_ssh_config_parser_extracts_named_hosts_and_skips_wildcards() {
        let cfg = r#"
# Global defaults (should be ignored)
Host *
    ServerAliveInterval 60
    IdentityFile ~/.ssh/id_ed25519

Host sol
    HostName hpc.example.edu
    User researcher
    Port 2222
    IdentityFile ~/.ssh/id_sol

Host bridges2 perlmutter
    User astrouser
    ProxyJump bastion.nersc.gov

Host *.internal !badhost
    User nobody

Host raven
    HostName=raven.mpcdf.mpg.de
    User=mpcdf_user
"#;
        let hosts = parse_ssh_config(cfg);
        assert_eq!(hosts.len(), 4);
        assert_eq!(hosts[0].alias, "sol");
        assert_eq!(hosts[0].hostname.as_deref(), Some("hpc.example.edu"));
        assert_eq!(hosts[0].user.as_deref(), Some("researcher"));
        assert_eq!(hosts[0].port, Some(2222));
        assert_eq!(hosts[0].identity_file.as_deref(), Some("id_sol"));

        assert_eq!(hosts[1].alias, "bridges2");
        assert_eq!(hosts[1].proxy_jump.as_deref(), Some("bastion.nersc.gov"));
        assert_eq!(hosts[2].alias, "perlmutter");
        assert_eq!(hosts[2].user.as_deref(), Some("astrouser"));

        assert_eq!(hosts[3].alias, "raven");
        assert_eq!(hosts[3].hostname.as_deref(), Some("raven.mpcdf.mpg.de"));
        assert_eq!(hosts[3].user.as_deref(), Some("mpcdf_user"));
    }

    #[test]
    fn test_c5_validator_rejects_shell_injections_and_traversal() {
        // Host injection attempts
        assert!(validate_ssh_host("sol; rm -rf /").is_err());
        assert!(validate_ssh_host("sol | cat /etc/passwd").is_err());
        assert!(validate_ssh_host("$(whoami).cluster.edu").is_err());
        assert!(validate_ssh_host("`id`.cluster.edu").is_err());
        assert!(validate_ssh_host("-oProxyCommand=evil").is_err());
        assert!(validate_ssh_host("sol\nmalicious").is_err());
        assert!(validate_ssh_host("sol..edu").is_err());
        assert!(validate_ssh_host("hpc.example.edu").is_ok());

        // Partition / account / path traversal attempts
        assert!(validate_optional_partition(Some("general;scancel")).is_err());
        assert!(validate_optional_account(Some("grp$(id)")).is_err());
        assert!(validate_remote_path("/usr/bin/../../etc/shadow", "remote_binary").is_err());
        assert!(validate_remote_path("-rf", "remote_binary").is_err());
        assert!(validate_remote_path("/scratch/user/bin/cgs-server", "remote_binary").is_ok());

        // Walltime validation
        assert!(validate_walltime("02:00:00").is_ok());
        assert!(validate_walltime("00:00:00").is_err());
        assert!(validate_walltime("02:60:00").is_err());
        assert!(validate_walltime("02:00:00;id").is_err());

        // Reject secret fields in deserialization (C5 deny_unknown_fields)
        let bad_json = serde_json::json!({
            "name": "Sol",
            "ssh_host": "sol",
            "password": "super-secret-password"
        });
        assert!(serde_json::from_value::<UpsertProfileRequest>(bad_json).is_err());
    }

    #[test]
    fn test_script_generators_slurm_pbs_lsf_direct() {
        let profile = RemoteClusterProfile {
            id: "sol-gpu".into(),
            name: "ASU Sol GPU".into(),
            ssh_host: "sol".into(),
            user: Some("researcher".into()),
            port: Some(22),
            scheduler: SchedulerKind::Slurm,
            cpus: 16,
            ram_gb: 64,
            gpus: 1,
            gpu_type: Some("a100".into()),
            partition: Some("publicgpu".into()),
            account: Some("grp_sborthak".into()),
            walltime: "04:00:00".into(),
            remote_binary: "/home/researcher/.cargo/bin/cgs-server".into(),
            remote_cache_dir: Some("/scratch/researcher/cgs-cache".into()),
            remote_snapshot: None,
        };

        let slurm = generate_launch_preview(
            &profile,
            SchedulerKind::Slurm,
            18790,
            18890,
            ".cgs/run/rdv-1.txt",
            "tok123",
        );
        assert!(slurm.script.contains("#SBATCH --cpus-per-task=16"));
        assert!(slurm.script.contains("#SBATCH --mem=64G"));
        assert!(slurm.script.contains("#SBATCH --gres=gpu:a100:1"));
        assert!(slurm.script.contains("#SBATCH --partition=publicgpu"));
        assert!(slurm.script.contains("#SBATCH --account=grp_sborthak"));
        assert!(slurm.script.contains("RAYON_NUM_THREADS=16"));
        assert!(slurm.script.contains("export CGS_AUTH_TOKEN='tok123'"));
        assert!(slurm.tunnel_command.contains("ExitOnForwardFailure=yes"));
        assert!(slurm.tunnel_command.contains("BatchMode=yes"));
        assert_eq!(slurm.cancel_command.as_deref(), Some("scancel <job_id>"));
        // Rendezvous + logs must live on the shared $HOME, never node-local /tmp.
        let rdv = ".cgs/run/rdv-1.txt";
        for p in [
            slurm.clone(),
            generate_launch_preview(&profile, SchedulerKind::Pbs, 1, 2, rdv, "tok123"),
            generate_launch_preview(&profile, SchedulerKind::Lsf, 1, 2, rdv, "tok123"),
        ] {
            assert!(
                p.script.contains("> \"${HOME}/.cgs/run/rdv-1.txt\""),
                "{}",
                p.script
            );
            assert!(!p.script.contains("/tmp/"), "{}", p.script);
            assert!(p.submit_command.contains("mkdir -p -m 700 .cgs/run && "));
            assert!(p.script.contains("export CGS_AUTH_TOKEN='tok123'"));
        }
        assert!(slurm
            .script
            .contains("#SBATCH --output=.cgs/run/cgs-slurm-%j.log"));

        let pbs = generate_launch_preview(
            &profile,
            SchedulerKind::Pbs,
            18790,
            18890,
            ".cgs/run/rdv-1.txt",
            "tok123",
        );
        assert!(pbs.script.contains("#PBS -l select=1:ncpus=16:mem=64gb:ngpus=1"));
        assert!(pbs.script.contains("#PBS -l walltime=04:00:00"));
        assert!(pbs.script.contains("#PBS -q publicgpu"));
        assert_eq!(pbs.cancel_command.as_deref(), Some("qdel <job_id>"));
        assert!(pbs
            .script
            .contains("exec >\"${HOME}/.cgs/run/cgs-pbs-${PBS_JOBID}.log\" 2>&1"));
        assert_eq!(
            job_log_path(SchedulerKind::Pbs, "123.pbs01"),
            ".cgs/run/cgs-pbs-123.pbs01.log"
        );

        let lsf = generate_launch_preview(
            &profile,
            SchedulerKind::Lsf,
            18790,
            18890,
            ".cgs/run/rdv-1.txt",
            "tok123",
        );
        assert!(lsf.script.contains("#BSUB -n 16"));
        assert!(lsf.script.contains("#BSUB -W 04:00"));
        assert!(lsf.script.contains("#BSUB -gpu \"num=1:mode=exclusive_process\""));
        assert_eq!(lsf.cancel_command.as_deref(), Some("bkill <job_id>"));

        let direct = generate_launch_preview(
            &profile,
            SchedulerKind::Direct,
            18790,
            18890,
            ".cgs/run/rdv-1.txt",
            "tok123",
        );
        assert!(direct.script.contains("CGS_BIND=127.0.0.1:18890"));
        assert!(direct.script.contains("RAYON_NUM_THREADS=16"));
        assert!(direct.tunnel_command.contains("127.0.0.1:18790:127.0.0.1:18890"));
        // Direct mode: token and env vars travel in the stdin script, never in the ssh argv,
        // and logs go under private `${HOME}/.cgs/run`, never world-writable `/tmp`.
        assert!(direct.script.starts_with("umask 077\n"));
        assert!(direct
            .script
            .contains("mkdir -p -m 700 \"${HOME}/.cgs/run\""));
        assert!(direct
            .script
            .contains(">\"${HOME}/.cgs/run/cgs-direct-18890.log\" 2>&1"));
        assert!(!direct.script.contains("/tmp/"), "{}", direct.script);
        assert!(direct.script.contains("CGS_AUTH_TOKEN='tok123'"));
        assert!(!direct.submit_command.contains("tok123"));
        assert!(!direct.submit_command.contains("CGS_AUTH_TOKEN"));
        assert!(!direct.submit_command.contains("CGS_BIND"));
    }

    #[test]
    fn test_probe_output_parser_handles_motd_gpus_and_partitions() {
        let runner = MockSshRunner::slurm_cluster();
        let parsed = parse_probe_output(&runner.probe_stdout, 142);
        assert!(parsed.reachable);
        assert_eq!(parsed.hostname, "sol-login01.asu.edu");
        assert_eq!(parsed.os, "Linux x86_64");
        assert_eq!(parsed.cpus, 64);
        assert_eq!(parsed.ram_gb, 512);
        assert_eq!(parsed.scheduler, SchedulerKind::Slurm);
        assert_eq!(parsed.gpus.len(), 2);
        assert_eq!(parsed.gpus[0].name, "NVIDIA A100-SXM4-80GB");
        assert_eq!(parsed.gpus[0].memory_mb, Some(81920));
        assert_eq!(parsed.partitions.len(), 3);
        assert_eq!(parsed.partitions[0].name, "general");
        assert!(parsed.partitions[0].is_default);
        assert_eq!(parsed.partitions[0].cpus, 128);
        assert!(parsed.remote_cgs_found);
        assert_eq!(
            parsed.remote_cgs_path.as_deref(),
            Some("/home/user/.cargo/bin/cgs-server")
        );
    }

    fn slurm_request(local_port: u16) -> LaunchConfigRequest {
        LaunchConfigRequest {
            profile_id: None,
            profile_name: None,
            ssh_host: "sol".into(),
            user: None,
            port: None,
            scheduler: SchedulerKind::Slurm,
            cpus: 4,
            ram_gb: 16,
            gpus: 0,
            gpu_type: None,
            partition: None,
            account: None,
            walltime: "01:00:00".into(),
            remote_binary: "cgs-server".into(),
            remote_cache_dir: None,
            remote_snapshot: None,
            local_port: Some(local_port),
            remote_port: Some(18890),
        }
    }

    fn test_manager(mock: MockSshRunner) -> (RemoteSshManager, Arc<Mutex<Vec<String>>>) {
        let commands = mock.commands_seen.clone();
        let dir = std::env::temp_dir().join(format!(
            "cgs-remote-ssh-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mgr = RemoteSshManager::new(dir, reqwest::Client::new()).with_runner(Arc::new(mock));
        (mgr, commands)
    }

    #[test]
    fn test_rendezvous_poll_parser_reads_endpoint_and_scheduler_state() {
        assert_eq!(
            parse_rendezvous_poll("c042.hpc.example.edu:18890\n---\nRUNNING\n"),
            (
                Some(("c042.hpc.example.edu".to_string(), 18890)),
                Some("RUNNING".to_string())
            )
        );
        assert_eq!(
            parse_rendezvous_poll("---\nPENDING\n"),
            (None, Some("PENDING".to_string()))
        );
        assert_eq!(
            parse_rendezvous_poll("---\n    job_state = Q\n")
                .1
                .as_deref(),
            Some("Q")
        );
        assert_eq!(parse_rendezvous_poll("---\n"), (None, None));
        assert!(is_terminal_job_state("FAILED") && is_terminal_job_state("EXIT"));
        assert!(!is_terminal_job_state("PENDING") && !is_terminal_job_state("PEND"));
        let cmd = rendezvous_poll_command(SchedulerKind::Slurm, "42", ".cgs/run/rdv-1.txt");
        assert!(cmd.starts_with("cat '.cgs/run/rdv-1.txt'") && cmd.contains("squeue -h -j '42'"));
    }

    #[tokio::test]
    async fn test_job_that_fails_in_queue_stops_early_with_log_and_is_cancelled() {
        let (mgr, commands) = test_manager(MockSshRunner {
            rendezvous_stdout: "---\nFAILED\n".into(),
            ..MockSshRunner::slurm_cluster()
        });
        let err = mgr.connect(slurm_request(19111)).await.unwrap_err();
        assert!(
            err.contains("FAILED") && err.contains("command not found"),
            "{err}"
        );
        let seen = commands.lock().unwrap().clone();
        assert_eq!(
            seen.iter()
                .filter(|c| c.starts_with("cat '.cgs/run/rdv-"))
                .count(),
            1
        );
        assert!(seen.iter().any(|c| c.starts_with("scancel '9876543'")));
        assert_eq!(
            mgr.current_status().state,
            ConnectionStateKind::Disconnected
        );
    }

    #[tokio::test]
    async fn test_transient_ssh_failures_while_queued_do_not_cancel_the_job() {
        // More failed polls than MAX_EMPTY_STATE_POLLS: they must not count as "left the queue".
        let (mgr, commands) = test_manager(MockSshRunner {
            flaky_polls: AtomicU32::new(MAX_EMPTY_STATE_POLLS as u32 + 1),
            ..MockSshRunner::slurm_cluster()
        });
        let status = mgr.connect(slurm_request(19112)).await.unwrap();
        assert_eq!(status.state, ConnectionStateKind::Connected);
        assert_eq!(status.job_id.as_deref(), Some("9876543"));
        assert!(!commands
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.starts_with("scancel")));
    }

    #[tokio::test]
    async fn test_failed_health_check_reports_job_log_tail_and_cancels() {
        let (mgr, commands) = test_manager(MockSshRunner {
            healthy: false,
            ..MockSshRunner::slurm_cluster()
        });
        let err = mgr.connect(slurm_request(19117)).await.unwrap_err();
        assert!(
            err.contains("/api/health") && err.contains("command not found"),
            "{err}"
        );
        assert!(commands
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.starts_with("scancel '9876543'")));
    }

    #[tokio::test]
    async fn test_queued_job_reports_state_and_disconnect_cancels_it() {
        let (mgr, commands) = test_manager(MockSshRunner {
            pending_polls: AtomicU32::new(u32::MAX),
            ..MockSshRunner::slurm_cluster()
        });
        let watcher = async {
            loop {
                let st = mgr.current_status();
                if st.job_state.is_some() {
                    assert_eq!(st.state, ConnectionStateKind::Connecting);
                    assert_eq!(st.job_state.as_deref(), Some("PENDING"));
                    assert_eq!(
                        mgr.connect(slurm_request(19116)).await.unwrap_err(),
                        CONNECT_IN_PROGRESS
                    );
                    mgr.disconnect().await.unwrap();
                    break;
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        let (res, ()) = tokio::join!(mgr.connect(slurm_request(19115)), watcher);
        assert!(res.unwrap_err().contains("cancelled"));
        let seen = commands.lock().unwrap().clone();
        assert_eq!(
            seen.iter()
                .filter(|c| c.starts_with("scancel '9876543'"))
                .count(),
            1
        );
        assert_eq!(seen.iter().filter(|c| c.contains("sbatch")).count(), 1);
        assert_eq!(
            mgr.current_status().state,
            ConnectionStateKind::Disconnected
        );
    }

    #[tokio::test]
    async fn test_concurrent_connects_leave_exactly_one_live_job() {
        // One PENDING poll makes the first connect yield while it holds the connect lock.
        let (mgr, commands) = test_manager(MockSshRunner {
            pending_polls: AtomicU32::new(1),
            ..MockSshRunner::slurm_cluster()
        });
        let (a, b) = tokio::join!(
            mgr.connect(slurm_request(19113)),
            mgr.connect(slurm_request(19114))
        );
        assert!(a.is_ok());
        assert_eq!(b.unwrap_err(), CONNECT_IN_PROGRESS);
        let seen = commands.lock().unwrap().clone();
        let submits = seen
            .iter()
            .filter(|c| c.contains("sbatch --parsable"))
            .count();
        let cancels = seen.iter().filter(|c| c.starts_with("scancel")).count();
        assert_eq!((submits, cancels), (1, 0), "{seen:?}");
        assert_eq!(mgr.current_status().state, ConnectionStateKind::Connected);
    }

    #[tokio::test]
    async fn test_mock_slurm_and_direct_connect_disconnect_lifecycle() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-ssh-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mock = Arc::new(MockSshRunner::slurm_cluster());
        let commands = mock.commands_seen.clone();
        let stdins = mock.stdin_seen.clone();
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(mock);

        // 1. Probe
        let probe = mgr
            .probe_host(ProbeRequest {
                ssh_host: "sol".into(),
                user: Some("researcher".into()),
                port: None,
                remote_binary: None,
            })
            .await
            .unwrap();
        assert!(probe.reachable);
        assert_eq!(probe.scheduler, SchedulerKind::Slurm);

        // 2. Connect (Auto resolves to Slurm -> sbatch -> rendezvous -> tunnel -> health)
        let status = mgr
            .connect(LaunchConfigRequest {
                profile_id: Some("sol".into()),
                profile_name: Some("ASU Sol".into()),
                ssh_host: "sol".into(),
                user: Some("researcher".into()),
                port: None,
                scheduler: SchedulerKind::Auto,
                cpus: 16,
                ram_gb: 64,
                gpus: 1,
                gpu_type: Some("a100".into()),
                partition: Some("publicgpu".into()),
                account: Some("grp_sborthak".into()),
                walltime: "02:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
                local_port: Some(19101),
                remote_port: Some(18890),
            })
            .await
            .unwrap();
        assert_eq!(status.mode, "remote");
        assert_eq!(status.state, ConnectionStateKind::Connected);
        assert_eq!(status.scheduler, Some(SchedulerKind::Slurm));
        assert_eq!(status.job_id.as_deref(), Some("9876543"));
        assert_eq!(status.remote_node.as_deref(), Some("c042.hpc.example.edu"));
        assert_eq!(status.local_endpoint.as_deref(), Some("http://127.0.0.1:19101"));
        assert_eq!(status.allocated_cpus, Some(16));
        assert_eq!(status.allocated_ram_gb, Some(64));
        assert_eq!(status.allocated_gpus, Some(1));
        assert!(
            status.has_auth_token,
            "connected session reports has_auth_token=true without leaking secret"
        );
        let (_, token) = mgr
            .active_tunnel_target()
            .expect("connected session holds server-side auth token");
        assert_eq!(token.len(), 64);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
        let status_json = serde_json::to_string(&status).unwrap();
        assert!(
            !status_json.contains(&token) && !status_json.contains("\"auth_token\""),
            "RemoteStatusResponse must never serialize bearer auth_token: {status_json}"
        );
        assert!(stdins
            .lock()
            .unwrap()
            .iter()
            .any(|s| s.contains(&format!("export CGS_AUTH_TOKEN='{token}'"))));

        // 3. Disconnect cancels Slurm job & terminates tunnel
        let disc = mgr.disconnect().await.unwrap();
        assert!(disc.ok);
        assert_eq!(disc.cancelled_job_id.as_deref(), Some("9876543"));
        assert!(disc.terminated_tunnel_pid.is_some());
        let seen = commands.lock().unwrap().clone();
        assert!(seen.iter().any(|c| c.contains("scancel '9876543'")));

        let after = mgr.current_status();
        assert_eq!(after.mode, "local");
        assert_eq!(after.state, ConnectionStateKind::Disconnected);
        assert!(!after.has_auth_token);

        // 4. Direct SSH workstation lifecycle
        let direct_mock = Arc::new(MockSshRunner::direct_workstation());
        let direct_cmds = direct_mock.commands_seen.clone();
        let direct_stdins = direct_mock.stdin_seen.clone();
        let mgr_direct =
            RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(direct_mock);
        let st2 = mgr_direct
            .connect(LaunchConfigRequest {
                profile_id: None,
                profile_name: Some("Astro GPU Box".into()),
                ssh_host: "astro-gpu01".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Direct,
                cpus: 12,
                ram_gb: 48,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "01:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
                local_port: Some(19102),
                remote_port: Some(18891),
            })
            .await
            .unwrap();
        assert_eq!(st2.mode, "remote");
        assert_eq!(st2.scheduler, Some(SchedulerKind::Direct));
        assert_eq!(st2.job_id, None);
        assert!(st2.has_auth_token);
        let (_, token2) = mgr_direct
            .active_tunnel_target()
            .expect("direct connected session holds server-side auth token");
        assert_ne!(token2, token, "each session gets a fresh random token");
        let cmds2 = direct_cmds.lock().unwrap().clone();
        assert!(cmds2.iter().any(|c| c == "sh -s"));
        assert!(
            !cmds2.iter().any(|c| c.contains(&token2)
                || c.contains("CGS_AUTH_TOKEN")
                || c.contains("CGS_BIND")
                || c.contains("RAYON_NUM_THREADS")),
            "direct mode must never pass token or env vars in ssh argv: {cmds2:?}"
        );
        assert!(direct_stdins.lock().unwrap().iter().any(|s| s
            .contains(&format!("CGS_AUTH_TOKEN='{token2}'"))
            && s.contains("umask 077")));
        let d2 = mgr_direct.disconnect().await.unwrap();
        assert!(d2.ok);
        assert!(direct_cmds
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.contains("kill 77412")));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_http_api_routes_profiles_preview_probe_connect_disconnect() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-http-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let ssh_cfg = tmp_dir.join("ssh_config");
        std::fs::write(
            &ssh_cfg,
            "Host sol\n  HostName hpc.example.edu\n  User researcher\n\nHost *\n  ForwardAgent no\n",
        )
        .unwrap();

        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone())
            .with_remote_ssh_manager(
                RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new())
                    .with_runner(Arc::new(MockSshRunner::slurm_cluster()))
                    .with_ssh_config_path(&ssh_cfg),
            );
        let app = crate::build_router(state);

        // GET /api/remote/profiles
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/remote/profiles")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let list: ProfilesListResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(list.discovered_hosts.len(), 1);
        assert_eq!(list.discovered_hosts[0].alias, "sol");
        assert!(list.local_hardware.cpus >= 1);

        // POST /api/remote/profiles
        let create_payload = serde_json::json!({
            "name": "ASU Sol Cluster",
            "ssh_host": "sol",
            "user": "researcher",
            "scheduler": "slurm",
            "cpus": 32,
            "ram_gb": 128,
            "gpus": 1,
            "gpu_type": "a100",
            "partition": "publicgpu",
            "account": "grp_sborthak",
            "walltime": "04:00:00",
            "remote_binary": "cgs-server"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/profiles")
                    .header("content-type", "application/json")
                    .body(Body::from(create_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let saved: RemoteClusterProfile =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(saved.id, "asu-sol-cluster");

        // POST /api/remote/preview-script
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/preview-script")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ssh_host": "sol",
                            "scheduler": "slurm",
                            "cpus": 32,
                            "ram_gb": 128,
                            "gpus": 1,
                            "walltime": "04:00:00",
                            "remote_binary": "cgs-server"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let preview: ScriptPreviewResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(preview.script.contains("#SBATCH --cpus-per-task=32"));
        assert!(
            preview
                .script
                .contains("export CGS_AUTH_TOKEN='<generated-per-session>'"),
            "preview must use redacted placeholder, not a real token"
        );

        // POST /api/remote/probe rejects injection
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/probe")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "ssh_host": "sol;whoami" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // POST /api/remote/connect -> GET /api/remote/status -> POST /api/remote/disconnect
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/connect")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ssh_host": "sol",
                            "scheduler": "slurm",
                            "cpus": 16,
                            "ram_gb": 64,
                            "gpus": 1,
                            "walltime": "02:00:00",
                            "remote_binary": "cgs-server",
                            "local_port": 19105
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let conn: RemoteStatusResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(conn.mode, "remote");
        assert_eq!(conn.job_id.as_deref(), Some("9876543"));

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/remote/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let status_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["has_auth_token"], serde_json::json!(true));
        assert!(
            status_val.get("auth_token").is_none(),
            "GET /api/remote/status must never leak auth_token: {status_val}"
        );

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/disconnect")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // DELETE /api/remote/profiles/{id}
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/remote/profiles/asu-sol-cluster")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_remote_snapshot_validation_and_script_export() {
        let profile = RemoteClusterProfile {
            id: "sol-snap".into(),
            name: "Sol Snap".into(),
            ssh_host: "sol".into(),
            user: None,
            port: None,
            scheduler: SchedulerKind::Slurm,
            cpus: 8,
            ram_gb: 32,
            gpus: 0,
            gpu_type: None,
            partition: Some("general".into()),
            account: None,
            walltime: "02:00:00".into(),
            remote_binary: "cgs-server".into(),
            remote_cache_dir: None,
            remote_snapshot: Some("/scratch/user/tng50/snap_099.hdf5".into()),
        };
        let validated = validate_profile(&profile).unwrap();
        assert_eq!(
            validated.remote_snapshot.as_deref(),
            Some("/scratch/user/tng50/snap_099.hdf5")
        );

        for sched in [SchedulerKind::Slurm, SchedulerKind::Pbs, SchedulerKind::Lsf] {
            let preview = generate_launch_preview(
                &validated,
                sched,
                18790,
                18890,
                ".cgs/run/rdv-1.txt",
                "<generated-per-session>",
            );
            assert!(
                preview
                    .script
                    .contains("export CGS_SNAPSHOT='/scratch/user/tng50/snap_099.hdf5'"),
                "missing CGS_SNAPSHOT export for {sched:?}"
            );
            assert!(
                preview
                    .script
                    .contains("export CGS_AUTH_TOKEN='<generated-per-session>'"),
                "preview token redaction must be preserved for {sched:?}"
            );
        }

        let direct = generate_launch_preview(
            &validated,
            SchedulerKind::Direct,
            18790,
            18890,
            "",
            "<generated-per-session>",
        );
        assert!(direct
            .script
            .contains("CGS_SNAPSHOT='/scratch/user/tng50/snap_099.hdf5'"));

        // Injection and traversal rejected
        for bad in [
            "/scratch/snap.hdf5; rm -rf /",
            "/scratch/$(whoami)/snap.hdf5",
            "../etc/passwd",
            "-flag",
        ] {
            let mut p = profile.clone();
            p.remote_snapshot = Some(bad.into());
            assert!(validate_profile(&p).is_err(), "expected error for {bad}");
        }

        // Resource bounds rejected
        assert!(validate_resources(0, 32, 0).is_err());
        assert!(validate_resources(2048, 32, 0).is_err());
        assert!(validate_resources(8, 0, 0).is_err());
        assert!(validate_resources(8, 9000, 0).is_err());
        assert!(validate_walltime("00:00:00").is_err());
        assert!(validate_optional_partition(Some("general;id")).is_err());
    }

    #[test]
    fn test_is_remote_proxyable_api_path_classification() {
        for compute in [
            "/api/ray/cast",
            "/api/raycast",
            "/api/ray/bundle",
            "/api/spectrum",
            "/api/volume/voxelize",
            "/api/volume/multilevel",
            "/api/local-viz/superres",
            "/api/simulation/inspect",
            "/api/simulation/open",
            "/api/snapshot/open",
            "/api/maps/render",
            "/api/cloudy/models",
            "/api/voigt/fit",
        ] {
            assert!(
                is_remote_proxyable_api_path(compute),
                "expected compute route {compute} to proxy"
            );
        }

        for local_only in [
            "/api/remote",
            "/api/remote/status",
            "/api/remote/connect",
            "/api/remote/disconnect",
            "/api/remote/profiles",
            "/api/health",
            "/api/auth",
            "/api/auth/embed-ticket",
            "/api/stats",
            "/api/telemetry",
            "/api/perf/telemetry",
            "/api/cache/clear",
            "/api/cache/quota",
            "/api/cluster",
            "/api/cluster/status",
            "/api/workers",
            "/api/workers/spawn",
            "/api/backends/install",
            "/api/backends/status",
            "/api/envs",
            "/api/envs/ops/op-1/events",
            "/api/orchestrator/run",
            "/api/obs-archive/mast",
            "/api/samp/status",
            "/api/session/bibtex",
            "/api/packfile/build",
            "/api/splats/export",
            "/api/check-update",
            "/api/chat",
            "/api/chat/status",
            "/api/notebook/status",
            "/api/fs/list",
            "/api/hf-cache",
            "/api/hf/tng50/snap.bin",
            "/api/hosted/catalog",
            "/api/archive/query",
            "/api/archive/mast",
            "/api/tng/simulations",
            "/api/tap/query",
            "/api/vo/cone",
            // AI workspace (keys, OAuth PKCE codes, local execution) and local terminal
            "/api/ai/proxy",
            "/api/ai/proxy/test",
            "/api/ai/oauth/openrouter/exchange",
            "/api/ai/providers/detect",
            "/api/ai/execute",
            "/api/ai/tasks",
            "/api/terminal/status",
            "/api/terminal/exec",
            "/api/movie/frame",
            "/api/movie/finish",
            "/api/movie/mp4",
            "/api/movie/job",
            // Path-traversal / non-canonical bypass attempts must never proxy
            "/api/x/../remote/status",
            "/api/x/../ai/proxy",
            "/api/x/../terminal/exec",
            "/api/..%2fremote/status",
            "/api/%2e%2e/remote/disconnect",
            "/api/%2E%2E/remote/status",
            "/api//remote/status",
            "/api/x\\..\\remote/status",
            "/api/x%5c..%5Cremote/status",
            "/ws/live",
            "/",
        ] {
            assert!(
                !is_remote_proxyable_api_path(local_only),
                "expected local route {local_only} NOT to proxy"
            );
        }
    }

    #[tokio::test]
    async fn test_remote_tunnel_reverse_proxy_routes_compute_and_falls_back_on_disconnect_or_drop() {
        use axum::routing::any;

        type RecordedProxyReq = (
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            String,
        );
        let seen_requests: Arc<Mutex<Vec<RecordedProxyReq>>> =
            Arc::new(Mutex::new(Vec::new()));
        let seen_clone = seen_requests.clone();

        let upstream = axum::Router::new().fallback(any(
            move |req: axum::extract::Request| {
                let seen = seen_clone.clone();
                async move {
                    let method = req.method().to_string();
                    let path = req
                        .uri()
                        .path_and_query()
                        .map(|pq| pq.as_str().to_string())
                        .unwrap_or_else(|| req.uri().path().to_string());
                    let auth = req
                        .headers()
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string());
                    let origin = req
                        .headers()
                        .get(axum::http::header::ORIGIN)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string());
                    let referer = req
                        .headers()
                        .get(axum::http::header::REFERER)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string());
                    let body_bytes = axum::body::to_bytes(req.into_body(), 1024 * 1024)
                        .await
                        .unwrap_or_default();
                    let body_str = String::from_utf8_lossy(&body_bytes).into_owned();
                    seen.lock().unwrap().push((
                        method.clone(),
                        path.clone(),
                        auth.clone(),
                        origin,
                        referer,
                        body_str.clone(),
                    ));
                    if path == "/api/redirect-test" {
                        return (
                            StatusCode::FOUND,
                            [(axum::http::header::LOCATION, "http://127.0.0.1:1/leak")],
                            Json(serde_json::json!({ "redirect": true })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(serde_json::json!({
                            "proxied_upstream": true,
                            "method": method,
                            "path": path,
                            "auth_present": auth.is_some(),
                            "echo_body": body_str,
                        })),
                    )
                        .into_response()
                }
            },
        ));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-proxy-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let mock_runner = Arc::new(MockSshRunner::slurm_cluster());
        let stdins = mock_runner.stdin_seen.clone();
        let mgr =
            RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(mock_runner);
        let state =
            AppState::new(tmp_dir.join("ui"), tmp_dir.clone()).with_remote_ssh_manager(mgr.clone());
        let app = crate::build_router(state);

        // 1. Before connect: compute route hits local handler
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(COMPUTE_TARGET_HEADER).is_none());
        assert!(seen_requests.lock().unwrap().is_empty());

        // 2. Connect pointing tunnel to mock_port with remote_snapshot
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/connect")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ssh_host": "sol",
                            "scheduler": "slurm",
                            "cpus": 16,
                            "ram_gb": 64,
                            "gpus": 0,
                            "partition": "general",
                            "walltime": "02:00:00",
                            "remote_binary": "cgs-server",
                            "remote_snapshot": "/scratch/sim/snap_099.hdf5",
                            "local_port": mock_port
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let conn: RemoteStatusResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(conn.mode, "remote");
        assert!(conn.has_auth_token);
        let (_, live_token) = mgr
            .active_tunnel_target()
            .expect("connected session keeps auth token server-side");
        let expected_auth = format!("Bearer {live_token}");
        assert!(
            stdins
                .lock()
                .unwrap()
                .iter()
                .any(|s| s.contains("export CGS_SNAPSHOT='/scratch/sim/snap_099.hdf5'")),
            "submitted script must export CGS_SNAPSHOT"
        );

        // 3. While connected: compute routes forward to 127.0.0.1:<mock_port> with Bearer token
        //    and strip Origin / Referer so remote host_origin_guard never rejects CGS_CORS_ORIGINS.
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast?mode=test")
                    .header("content-type", "application/json")
                    .header("origin", "http://localhost:5173")
                    .header("referer", "http://localhost:5173/")
                    .body(Body::from(r#"{"b_kpc":25.0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(COMPUTE_TARGET_HEADER)
                .and_then(|v| v.to_str().ok()),
            Some("remote")
        );
        let body: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["proxied_upstream"], true);
        assert_eq!(body["path"], "/api/ray/cast?mode=test");
        assert_eq!(body["echo_body"], r#"{"b_kpc":25.0}"#);

        {
            let recorded = seen_requests.lock().unwrap();
            assert_eq!(recorded.len(), 1);
            assert_eq!(recorded[0].0, "POST");
            assert_eq!(recorded[0].1, "/api/ray/cast?mode=test");
            assert_eq!(recorded[0].2.as_deref(), Some(expected_auth.as_str()));
            assert_eq!(recorded[0].3, None, "Origin header must be stripped on tunnel proxy");
            assert_eq!(recorded[0].4, None, "Referer header must be stripped on tunnel proxy");
        }

        // 3b. Upstream 3xx redirects are NEVER followed server-side (prevents Bearer token leakage)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/redirect-test")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FOUND);
        assert_eq!(seen_requests.lock().unwrap().len(), 2);

        // 4. Local control-plane routes MUST stay local even while connected
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(COMPUTE_TARGET_HEADER).is_none());
        assert_eq!(seen_requests.lock().unwrap().len(), 2);

        // 5. Disconnect -> compute route immediately reverts to local handler
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/disconnect")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(COMPUTE_TARGET_HEADER).is_none());
        assert_eq!(seen_requests.lock().unwrap().len(), 2);

        // 6. Tunnel drop mid-session -> connect to dead port, request falls back locally & marks lost
        server_handle.abort();
        let dead_port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/connect")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "ssh_host": "sol",
                            "scheduler": "slurm",
                            "cpus": 8,
                            "ram_gb": 32,
                            "walltime": "01:00:00",
                            "remote_binary": "cgs-server",
                            "local_port": dead_port
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // Compute request hits connection refused on dead_port -> falls back to local handler
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(COMPUTE_TARGET_HEADER).is_none());

        // Remote status now reports local mode + error state
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/remote/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let st: RemoteStatusResponse =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(st.mode, "local");
        assert_eq!(st.state, ConnectionStateKind::Error);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_child_managed_tunnel_drains_large_stderr_without_deadlock() {
        // Emit >256 KiB to stderr (4x Linux's 64 KiB pipe buffer). Without an active
        // stderr drainer, the child blocks indefinitely on write(2) and never exits.
        let child = Command::new("sh")
            .arg("-c")
            .arg("dd if=/dev/zero bs=4096 count=64 2>/dev/null | tr '\\0' 'x' >&2")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .expect("spawn stderr emitter");

        let mut tunnel = ChildManagedTunnel::new(child);
        // A deadlocked child never exits; the deadline only stops the test from hanging.
        let deadline = Instant::now() + Duration::from_secs(30);
        while tunnel.is_alive() {
            assert!(
                Instant::now() < deadline,
                "ChildManagedTunnel deadlocked on >64 KiB piped stderr output"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tunnel.terminate();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_direct_ssh_script_creates_private_run_dir_and_log_file() {
        use std::os::unix::fs::PermissionsExt;

        let fake_home = std::env::temp_dir().join(format!(
            "cgs-direct-home-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&fake_home).unwrap();

        let profile = RemoteClusterProfile {
            id: "direct-log-test".into(),
            name: "Direct Log Test".into(),
            ssh_host: "workstation".into(),
            user: None,
            port: None,
            scheduler: SchedulerKind::Direct,
            cpus: 2,
            ram_gb: 8,
            gpus: 0,
            gpu_type: None,
            partition: None,
            account: None,
            walltime: "01:00:00".into(),
            remote_binary: "/bin/true".into(),
            remote_cache_dir: None,
            remote_snapshot: None,
        };
        let preview = generate_launch_preview(
            &profile,
            SchedulerKind::Direct,
            18790,
            19123,
            "",
            "secret-tok",
        );
        assert!(!preview.script.contains("/tmp/"), "{}", preview.script);
        assert!(preview
            .script
            .contains("mkdir -p -m 700 \"${HOME}/.cgs/run\""));
        assert!(preview
            .script
            .contains(">\"${HOME}/.cgs/run/cgs-direct-19123.log\" 2>&1"));

        // Execute the exact generated script under `sh -s` with an isolated HOME and
        // verify the directory (0700) and log file (0600) permissions.
        let mut child = Command::new("sh")
            .arg("-s")
            .env("HOME", &fake_home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn sh -s");
        {
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(preview.script.as_bytes()).await.unwrap();
            let _ = stdin.shutdown().await;
        }
        let out = child.wait_with_output().await.unwrap();
        assert!(
            out.status.success(),
            "Direct SSH script failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );

        let run_dir = fake_home.join(".cgs/run");
        let log_file = run_dir.join("cgs-direct-19123.log");
        assert!(run_dir.is_dir(), "expected private run dir to exist");
        assert!(log_file.is_file(), "expected direct log file to exist");
        let dir_mode = std::fs::metadata(&run_dir).unwrap().permissions().mode() & 0o777;
        let file_mode = std::fs::metadata(&log_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700, "run dir must be mode 0700, got {dir_mode:o}");
        assert_eq!(
            file_mode & 0o077,
            0,
            "log file must not be group/world accessible, got {file_mode:o}"
        );

        let _ = std::fs::remove_dir_all(&fake_home);
    }

    #[tokio::test]
    async fn remote_tunnel_proxy_enforces_bounded_upstream_response() {
        use axum::routing::get;

        let upstream = axum::Router::new()
            .route("/api/cloudy/models", get(|| async { r#"{"models":["ok"]}"# }))
            .route(
                "/api/volume/oversized",
                get(|| async { "X".repeat(2048) }),
            )
            .route(
                "/api/volume/multilevel",
                get(
                    |axum::extract::Query(params): axum::extract::Query<
                        std::collections::HashMap<String, String>,
                    >| async move {
                        let size = params
                            .get("size")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(1024);
                        "M".repeat(size)
                    },
                ),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-bounded-resp-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone()).with_remote_ssh_manager(
            RemoteSshManager::new(
                tmp_dir.clone(),
                reqwest::Client::builder().no_proxy().build().unwrap(),
            ),
        );
        {
            let mut st = state.remote_ssh.session.lock().unwrap();
            *st = Some(ActiveRemoteSession {
                state: ConnectionStateKind::Connected,
                scheduler: SchedulerKind::Direct,
                profile: RemoteClusterProfile {
                    id: "bounded-resp-test".into(),
                    name: "Bounded Resp Test".into(),
                    ssh_host: "workstation".into(),
                    user: None,
                    port: None,
                    scheduler: SchedulerKind::Direct,
                    cpus: 2,
                    ram_gb: 8,
                    gpus: 0,
                    gpu_type: None,
                    partition: None,
                    account: None,
                    walltime: "01:00:00".into(),
                    remote_binary: "cgs-server".into(),
                    remote_cache_dir: None,
                    remote_snapshot: None,
                },
                local_port: mock_port,
                remote_node: "127.0.0.1".into(),
                remote_port: mock_port,
                job_id: None,
                remote_pid: Some(12345),
                rendezvous_file: None,
                tunnel: Some(Box::new(MockTunnel {
                    pid: 12345,
                    alive: Arc::new(AtomicBool::new(true)),
                })),
                orphaned_tunnel_pid: None,
                connected_since: 0,
                error: None,
                job_state: None,
                auth_token: "deadbeef".into(),
            });
        }

        let app = axum::Router::new()
            .route("/api/cloudy/models", get(|| async { "local-fallback" }))
            .route("/api/volume/oversized", get(|| async { "local-fallback" }))
            .route("/api/volume/multilevel", get(|| async { "local-fallback" }))
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                |State(s): State<AppState>, req: axum::extract::Request, next| async move {
                    let limit =
                        remote_proxy_response_limit_for_path_with_caps(req.uri().path(), 512, 2048);
                    remote_tunnel_proxy_middleware_with_limit(s, req, next, limit).await
                },
            ));

        // 1. Valid bounded upstream response succeeds and carries remote target header
        let ok_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/cloudy/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(
            ok_resp
                .headers()
                .get(COMPUTE_TARGET_HEADER)
                .and_then(|v| v.to_str().ok()),
            Some("remote")
        );
        let ok_body = ok_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&ok_body[..], br#"{"models":["ok"]}"#);

        // 2. Oversized generic upstream response is rejected with 502 Bad Gateway
        let big_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/oversized")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_resp.status(), StatusCode::BAD_GATEWAY);
        let big_body = big_resp.into_body().collect().await.unwrap().to_bytes();
        let big_json: serde_json::Value = serde_json::from_slice(&big_body).unwrap();
        assert!(
            big_json["error"]
                .as_str()
                .unwrap_or_default()
                .contains("exceeds proxy limit"),
            "unexpected error payload: {big_json}"
        );

        // 3. /api/volume/multilevel above the default cap (512) but within the multilevel cap (2048) succeeds
        let ml_ok_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?size=1024")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ml_ok_resp.status(), StatusCode::OK);
        assert_eq!(
            ml_ok_resp
                .headers()
                .get(COMPUTE_TARGET_HEADER)
                .and_then(|v| v.to_str().ok()),
            Some("remote")
        );
        let ml_ok_body = ml_ok_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(ml_ok_body.len(), 1024);

        // 4. /api/volume/multilevel exceeding the multilevel cap (2048) is still rejected with 502
        let ml_big_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?size=2049")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ml_big_resp.status(), StatusCode::BAD_GATEWAY);
        let ml_big_body = ml_big_resp.into_body().collect().await.unwrap().to_bytes();
        let ml_big_json: serde_json::Value = serde_json::from_slice(&ml_big_body).unwrap();
        assert!(
            ml_big_json["error"]
                .as_str()
                .unwrap_or_default()
                .contains("exceeds proxy limit"),
            "unexpected error payload: {ml_big_json}"
        );

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn remote_proxy_response_limit_supports_multilevel_256_rgba8() {
        use axum::routing::get;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 5 concentric levels * 4 RGBA8 channels * 256^3 voxels = 320 MiB
        let max_multilevel_rgba8 = 5 * 4 * 256 * 256 * 256;
        assert_eq!(
            remote_proxy_response_limit_for_path("/api/volume/multilevel"),
            crate::bounded_http::MAX_UPSTREAM_MULTILEVEL_VOLUME_BYTES
        );
        assert!(
            remote_proxy_response_limit_for_path("/api/volume/multilevel") >= max_multilevel_rgba8
        );
        assert_eq!(
            remote_proxy_response_limit_for_path("/api/volume/voxelize"),
            crate::bounded_http::MAX_UPSTREAM_BINARY_BYTES
        );
        assert_eq!(
            remote_proxy_response_limit_for_path("/api/cloudy/models"),
            crate::bounded_http::MAX_UPSTREAM_BINARY_BYTES
        );

        // Verify the production middleware enforces the endpoint-aware Content-Length caps upfront
        // without allocating hundreds of MiB.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 2048];
                    let n = sock.read(&mut req_buf).await.unwrap_or(0);
                    let req_head = String::from_utf8_lossy(&req_buf[..n]);
                    let advertised_len = if req_head.starts_with("GET /api/volume/multilevel") {
                        crate::bounded_http::MAX_UPSTREAM_MULTILEVEL_VOLUME_BYTES + 1
                    } else {
                        5 * 256 * 256 * 256 // 80 MiB (> 64 MiB default)
                    };
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {advertised_len}\r\nContent-Type: application/octet-stream\r\n\r\n"
                    );
                    let _ = sock.write_all(header.as_bytes()).await;
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
            }
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-multilevel-cap-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone()).with_remote_ssh_manager(
            RemoteSshManager::new(
                tmp_dir.clone(),
                reqwest::Client::builder().no_proxy().build().unwrap(),
            ),
        );
        {
            let mut st = state.remote_ssh.session.lock().unwrap();
            *st = Some(ActiveRemoteSession {
                state: ConnectionStateKind::Connected,
                scheduler: SchedulerKind::Direct,
                profile: RemoteClusterProfile {
                    id: "multilevel-cap-test".into(),
                    name: "Multilevel Cap Test".into(),
                    ssh_host: "workstation".into(),
                    user: None,
                    port: None,
                    scheduler: SchedulerKind::Direct,
                    cpus: 2,
                    ram_gb: 8,
                    gpus: 0,
                    gpu_type: None,
                    partition: None,
                    account: None,
                    walltime: "01:00:00".into(),
                    remote_binary: "cgs-server".into(),
                    remote_cache_dir: None,
                    remote_snapshot: None,
                },
                local_port: mock_port,
                remote_node: "127.0.0.1".into(),
                remote_port: mock_port,
                job_id: None,
                remote_pid: Some(12345),
                rendezvous_file: None,
                tunnel: Some(Box::new(MockTunnel {
                    pid: 12345,
                    alive: Arc::new(AtomicBool::new(true)),
                })),
                orphaned_tunnel_pid: None,
                connected_since: 0,
                error: None,
                job_state: None,
                auth_token: "deadbeef".into(),
            });
        }

        let app = axum::Router::new()
            .route("/api/volume/voxelize", get(|| async { "local-fallback" }))
            .route("/api/volume/multilevel", get(|| async { "local-fallback" }))
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                remote_tunnel_proxy_middleware,
            ));

        // 80 MiB on /api/volume/voxelize exceeds the 64 MiB default cap -> 502 upfront
        let vox_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/volume/voxelize")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(vox_resp.status(), StatusCode::BAD_GATEWAY);

        // 320 MiB + 1 on /api/volume/multilevel exceeds the 320 MiB multilevel cap -> 502 upfront
        let ml_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/volume/multilevel?resolution=256&field=stars_gri")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ml_resp.status(), StatusCode::BAD_GATEWAY);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn run_command_stdout_with_timeout_kills_hung_process() {
        let started = Instant::now();
        let mut cmd = std::process::Command::new("sleep");
        cmd.arg("60");
        let out = run_command_stdout_with_timeout(&mut cmd, Duration::from_millis(120), 4096);
        assert!(out.is_none(), "hung subprocess should time out and return None");
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired (#2776).
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "timeout helper should terminate hung subprocess promptly, took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn remote_proxy_request_limit_is_route_scoped() {
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/cloudy/models"),
            DEFAULT_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/ray-cast"),
            DEFAULT_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/export/fits-2d"),
            LARGE_UPLOAD_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/labs/sessions/sess-1/inputs/spectrum"),
            LARGE_UPLOAD_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/export/paper-package"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/movie/frame"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/import/load"),
            IMPORT_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/import/inspect"),
            IMPORT_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/toolkit-upload/inspect"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/movie/frame"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/mcmc-sim/inspect-upload"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/wave3d/inspect-upload"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/toolkits/radex/upload"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/toolkits/phoebe/upload"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/toolkits/lenstronomy/upload"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/upstream-rt/upload-input"),
            MAX_PROXY_BODY_BYTES
        );
        assert_eq!(
            remote_proxy_request_limit_for_path("/api/upstream-dynamics/upload-ic"),
            MAX_PROXY_BODY_BYTES
        );
        assert!(
            remote_proxy_request_limit_for_path("/api/import/load") > DEFAULT_PROXY_BODY_BYTES
        );
        assert!(
            remote_proxy_request_limit_for_path("/api/ray-cast")
                < remote_proxy_request_limit_for_path("/api/export/fits-2d")
        );
    }

    #[test]
    fn test_ssh_args_strict_host_key_ipv6_brackets_and_double_dash() {
        let target = SshTarget {
            host: "2001:db8::1".into(),
            user: Some("researcher".into()),
            port: Some(2222),
        };
        let base = target.base_ssh_args(false);
        assert!(base.windows(2).any(|w| w == ["-o", "BatchMode=yes"]));
        assert!(base
            .windows(2)
            .any(|w| w == ["-o", "StrictHostKeyChecking=yes"]));

        assert_eq!(
            format_ssh_local_forward(19000, "2001:db8::42", 8790),
            "127.0.0.1:19000:[2001:db8::42]:8790"
        );
        assert_eq!(
            format_ssh_local_forward(19000, "::1", 8790),
            "127.0.0.1:19000:[::1]:8790"
        );
        assert_eq!(
            format_ssh_local_forward(19000, "127.0.0.1", 8790),
            "127.0.0.1:19000:127.0.0.1:8790"
        );

        let direct_args = build_tunnel_ssh_args(&target, 19000, "2001:db8::42", 8790);
        assert!(direct_args
            .windows(2)
            .any(|w| w == ["-L", "127.0.0.1:19000:[2001:db8::42]:8790"]));
        assert!(direct_args
            .windows(2)
            .any(|w| w == ["-o", "StrictHostKeyChecking=yes"]));
        assert!(direct_args.windows(2).any(|w| w == ["--", "2001:db8::1"]));

        let hop_args = build_hop_tunnel_ssh_args(&target, 19000, "c042.hpc.example.edu", 43210);
        assert!(hop_args
            .windows(2)
            .any(|w| w == ["-L", "127.0.0.1:19000:127.0.0.1:43210"]));
        assert!(hop_args
            .windows(2)
            .any(|w| w == ["-J", "researcher@[2001:db8::1]:2222"]));
        assert!(hop_args
            .windows(2)
            .any(|w| w == ["--", "c042.hpc.example.edu"]));
        assert!(
            !hop_args.iter().any(|a| a == "-p"),
            "login port belongs in -J jump spec, not compute-node target: {hop_args:?}"
        );

        // Scheduler launch scripts bind loopback + :0 + CGS_PORT_FILE and include `--`
        let profile = RemoteClusterProfile {
            id: "sol-loopback".into(),
            name: "ASU Sol".into(),
            ssh_host: "sol".into(),
            user: Some("researcher".into()),
            port: None,
            scheduler: SchedulerKind::Slurm,
            cpus: 8,
            ram_gb: 32,
            gpus: 0,
            gpu_type: None,
            partition: None,
            account: None,
            walltime: "01:00:00".into(),
            remote_binary: "cgs-server".into(),
            remote_cache_dir: None,
            remote_snapshot: None,
        };
        for sched in [SchedulerKind::Slurm, SchedulerKind::Pbs, SchedulerKind::Lsf] {
            let p = generate_launch_preview(&profile, sched, 18790, 0, ".cgs/run/rdv-0.txt", "tok");
            assert!(
                p.script.contains("export CGS_BIND=\"127.0.0.1:0\""),
                "{sched:?} should bind loopback :0: {}",
                p.script
            );
            assert!(
                !p.script.contains("0.0.0.0"),
                "{sched:?} must not bind 0.0.0.0: {}",
                p.script
            );
            assert!(
                p.script
                    .contains("export CGS_PORT_FILE=\"${HOME}/.cgs/run/rdv-0.txt.port\""),
                "{sched:?} should use CGS_PORT_FILE: {}",
                p.script
            );
            assert!(
                p.submit_command.contains(" -- sol "),
                "{sched:?} submit preview must include `--` before host: {}",
                p.submit_command
            );
            assert!(
                p.tunnel_command.contains(" -- <compute_node>"),
                "{sched:?} tunnel preview must include `--` before compute node: {}",
                p.tunnel_command
            );
            assert!(
                p.tunnel_command.contains("StrictHostKeyChecking=yes"),
                "{sched:?} tunnel preview must enforce StrictHostKeyChecking=yes: {}",
                p.tunnel_command
            );
        }
        let direct = generate_launch_preview(
            &profile,
            SchedulerKind::Direct,
            18790,
            18890,
            "",
            "tok",
        );
        assert!(direct.submit_command.contains(" -- sol "));
        assert!(direct.tunnel_command.contains(" -- sol"));
    }

    #[tokio::test]
    async fn test_persisted_session_reconciles_and_cancels_orphaned_job_after_restart() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-persist-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        // 1. First server instance connects a Slurm session and persists its handle to disk
        let mock1 = Arc::new(MockSshRunner::slurm_cluster());
        let mgr1 = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(mock1);
        let status1 = mgr1
            .connect(LaunchConfigRequest {
                profile_id: Some("sol".into()),
                profile_name: Some("ASU Sol".into()),
                ssh_host: "sol".into(),
                user: Some("researcher".into()),
                port: None,
                scheduler: SchedulerKind::Slurm,
                cpus: 8,
                ram_gb: 32,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "01:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
                local_port: Some(19120),
                remote_port: None,
            })
            .await
            .unwrap();
        assert_eq!(status1.mode, "remote");
        assert_eq!(status1.job_id.as_deref(), Some("9876543"));

        let session_file = mgr1.session_state_path().to_path_buf();
        assert!(session_file.is_file(), "active remote session must be persisted");
        let raw_file = std::fs::read_to_string(&session_file).unwrap();
        let (_, secret_tok) = mgr1.active_tunnel_target().unwrap();
        assert!(
            !raw_file.contains(&secret_tok) && !raw_file.contains("auth_token"),
            "persisted session file must never store bearer auth_token: {raw_file}"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&session_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "persisted session file must be mode 0600");
        }
        // Drop first manager without disconnecting to simulate crash/restart
        drop(mgr1);

        // 2. Fresh server instance reconciles persisted session on startup
        let mock2 = Arc::new(MockSshRunner::slurm_cluster());
        let commands2 = mock2.commands_seen.clone();
        let mgr2 = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(mock2);
        let recovered = mgr2.current_status();
        assert_eq!(recovered.mode, "local");
        assert_eq!(recovered.state, ConnectionStateKind::Error);
        assert_eq!(recovered.job_id.as_deref(), Some("9876543"));
        assert!(!recovered.has_auth_token);
        assert!(
            recovered
                .error
                .as_deref()
                .is_some_and(|e| e.contains("orphaned")),
            "recovered status should surface orphaned session error: {:?}",
            recovered.error
        );

        // 3. Disconnect cancels the persisted Slurm job and removes the state file
        let disc = mgr2.disconnect().await.unwrap();
        assert!(disc.ok);
        assert_eq!(disc.cancelled_job_id.as_deref(), Some("9876543"));
        let cmds = commands2.lock().unwrap().clone();
        assert!(
            cmds.iter().any(|c| c.contains("scancel '9876543'")),
            "disconnect must cancel persisted Slurm job: {cmds:?}"
        );
        assert!(
            !session_file.exists(),
            "persisted session file must be deleted after disconnect"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    struct RacingSshRunner {
        entered_launch: Arc<tokio::sync::Notify>,
        release_launch: Arc<tokio::sync::Notify>,
        commands_seen: Arc<Mutex<Vec<String>>>,
        mode: SchedulerKind,
    }

    impl SshRunner for RacingSshRunner {
        fn run_remote_command<'a>(
            &'a self,
            _target: &'a SshTarget,
            remote_cmd: &'a str,
            _stdin_payload: Option<&'a str>,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<SshCommandOutput, String>> {
            let cmd = remote_cmd.to_string();
            self.commands_seen.lock().unwrap().push(cmd.clone());
            let entered = Arc::clone(&self.entered_launch);
            let release = Arc::clone(&self.release_launch);
            let mode = self.mode;
            Box::pin(async move {
                if cmd == "sh -s" || cmd.contains("sbatch") {
                    entered.notify_one();
                    release.notified().await;
                    let stdout = match mode {
                        SchedulerKind::Direct => "55123\n".to_string(),
                        _ => "445566\n".to_string(),
                    };
                    return Ok(SshCommandOutput {
                        status_code: 0,
                        stdout,
                        stderr: String::new(),
                    });
                }
                Ok(SshCommandOutput {
                    status_code: 0,
                    stdout: String::new(),
                    stderr: String::new(),
                })
            })
        }

        fn spawn_tunnel<'a>(
            &'a self,
            _target: &'a SshTarget,
            _local_port: u16,
            _remote_host: &'a str,
            _remote_port: u16,
        ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
            Box::pin(async {
                Ok(Box::new(MockTunnel {
                    pid: 99999,
                    alive: Arc::new(AtomicBool::new(true)),
                }) as BoxedTunnel)
            })
        }

        fn check_health<'a>(
            &'a self,
            _local_port: u16,
            _auth_token: &'a str,
        ) -> BoxFuture<'a, Result<bool, String>> {
            Box::pin(async { Ok(true) })
        }
    }

    #[tokio::test]
    async fn test_connect_disconnect_race_cancels_in_flight_direct_and_slurm_launches() {
        for (sched, expected_cleanup) in [
            (SchedulerKind::Direct, "kill 55123"),
            (SchedulerKind::Slurm, "scancel '445566'"),
        ] {
            let tmp_dir = std::env::temp_dir().join(format!(
                "cgs-remote-race-{:?}-{}",
                sched,
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let entered = Arc::new(tokio::sync::Notify::new());
            let release = Arc::new(tokio::sync::Notify::new());
            let commands = Arc::new(Mutex::new(Vec::new()));
            let runner = Arc::new(RacingSshRunner {
                entered_launch: Arc::clone(&entered),
                release_launch: Arc::clone(&release),
                commands_seen: Arc::clone(&commands),
                mode: sched,
            });
            let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new())
                .with_runner(runner);

            let mgr_connect = mgr.clone();
            let connect_task = tokio::spawn(async move {
                mgr_connect
                    .connect(LaunchConfigRequest {
                        profile_id: None,
                        profile_name: Some("Race Host".into()),
                        ssh_host: "sol".into(),
                        user: None,
                        port: None,
                        scheduler: sched,
                        cpus: 4,
                        ram_gb: 16,
                        gpus: 0,
                        gpu_type: None,
                        partition: None,
                        account: None,
                        walltime: "01:00:00".into(),
                        remote_binary: "cgs-server".into(),
                        remote_cache_dir: None,
                        remote_snapshot: None,
                        local_port: Some(19130),
                        remote_port: None,
                    })
                    .await
            });

            // Wait until connect() is mid-launch with `self.session == None`
            entered.notified().await;
            let disc = mgr.disconnect().await.unwrap();
            assert!(disc.ok);
            assert!(
                disc.message.contains("in-flight"),
                "disconnect during in-flight {sched:?} launch must acknowledge cancellation, got: {}",
                disc.message
            );

            // Release the blocked remote command; connect() must abort & clean up the remote process/job
            release.notify_one();
            let res = connect_task.await.unwrap();
            assert!(
                res.is_err(),
                "{sched:?} connect must fail cleanly after concurrent disconnect: {res:?}"
            );
            let seen = commands.lock().unwrap().clone();
            assert!(
                seen.iter().any(|c| c.contains(expected_cleanup)),
                "{sched:?} late launch must be cleaned up via `{expected_cleanup}`, saw: {seen:?}"
            );
            assert_eq!(mgr.current_status().state, ConnectionStateKind::Disconnected);
            let _ = std::fs::remove_dir_all(&tmp_dir);
        }
    }

    #[test]
    fn test_corrupt_profiles_file_is_preserved_and_saved_with_0600() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-corrupt-profiles-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new());
        let profiles_file = tmp_dir.join(PROFILES_FILENAME);

        // Write corrupt JSON and ensure upsert/delete refuse to wipe it
        let corrupt = "{ not valid json [";
        std::fs::write(&profiles_file, corrupt).unwrap();

        let err = mgr
            .upsert_profile(UpsertProfileRequest {
                id: Some("sol".into()),
                name: "Sol".into(),
                ssh_host: "sol.asu.edu".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Slurm,
                cpus: 8,
                ram_gb: 32,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "02:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
            })
            .unwrap_err();
        assert!(
            err.contains("malformed"),
            "expected malformed profiles error, got: {err}"
        );
        assert_eq!(std::fs::read_to_string(&profiles_file).unwrap(), corrupt);

        let del_err = mgr.delete_profile("sol").unwrap_err();
        assert!(del_err.contains("malformed"));
        assert_eq!(std::fs::read_to_string(&profiles_file).unwrap(), corrupt);

        // Remove corrupt file and verify clean save uses 0o600 on Unix
        std::fs::remove_file(&profiles_file).unwrap();
        let saved = mgr
            .upsert_profile(UpsertProfileRequest {
                id: Some("sol".into()),
                name: "Sol".into(),
                ssh_host: "sol.asu.edu".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Slurm,
                cpus: 8,
                ram_gb: 32,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "02:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
            })
            .unwrap();
        assert_eq!(saved.id, "sol");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&profiles_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "remote_profiles.json must be mode 0600");
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_hop_tunnel_resolves_ssh_config_user_and_allocates_local_port_post_rendezvous() {
        struct InspectRunner {
            seen_tunnel_target_user: Arc<Mutex<Option<String>>>,
            seen_tunnel_local_port: Arc<Mutex<u16>>,
            poll_count: Arc<std::sync::atomic::AtomicUsize>,
        }
        impl SshRunner for InspectRunner {
            fn poll_interval(&self) -> Duration {
                Duration::from_millis(1)
            }
            fn rendezvous_interval(&self) -> Duration {
                Duration::from_millis(1)
            }
            fn run_remote_command<'a>(
                &'a self,
                _target: &'a SshTarget,
                remote_cmd: &'a str,
                _stdin_payload: Option<&'a str>,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<SshCommandOutput, String>> {
                let cmd = remote_cmd.to_string();
                let polls = Arc::clone(&self.poll_count);
                Box::pin(async move {
                    if cmd.contains("sbatch") {
                        return Ok(SshCommandOutput {
                            stdout: "778899\n".into(),
                            stderr: String::new(),
                            status_code: 0,
                        });
                    }
                    if cmd.contains("squeue") {
                        let n = polls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        let stdout = if n == 0 {
                            "\n---\nPENDING\n".to_string()
                        } else {
                            "c042:29901\n---\nRUNNING\n".to_string()
                        };
                        return Ok(SshCommandOutput {
                            stdout,
                            stderr: String::new(),
                            status_code: 0,
                        });
                    }
                    Ok(SshCommandOutput {
                        stdout: String::new(),
                        stderr: String::new(),
                        status_code: 0,
                    })
                })
            }
            fn spawn_tunnel<'a>(
                &'a self,
                target: &'a SshTarget,
                local_port: u16,
                _remote_host: &'a str,
                _remote_port: u16,
            ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
                *self.seen_tunnel_target_user.lock().unwrap() = target.user.clone();
                *self.seen_tunnel_local_port.lock().unwrap() = local_port;
                Box::pin(async {
                    Ok(Box::new(MockTunnel {
                        pid: 4242,
                        alive: Arc::new(AtomicBool::new(true)),
                    }) as BoxedTunnel)
                })
            }
            fn check_health<'a>(
                &'a self,
                _local_port: u16,
                _auth_token: &'a str,
            ) -> BoxFuture<'a, Result<bool, String>> {
                Box::pin(async { Ok(true) })
            }
        }

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-hop-user-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let ssh_cfg = tmp_dir.join("ssh_config");
        std::fs::write(
            &ssh_cfg,
            "Host sol\n  HostName sol.asu.edu\n  User astro_hpc\n",
        )
        .unwrap();

        let seen_user = Arc::new(Mutex::new(None));
        let seen_port = Arc::new(Mutex::new(0u16));
        let runner = Arc::new(InspectRunner {
            seen_tunnel_target_user: Arc::clone(&seen_user),
            seen_tunnel_local_port: Arc::clone(&seen_port),
            poll_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        });
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new())
            .with_ssh_config_path(&ssh_cfg)
            .with_runner(runner);

        let st = mgr
            .connect(LaunchConfigRequest {
                profile_id: None,
                profile_name: Some("Sol".into()),
                ssh_host: "sol".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Slurm,
                cpus: 4,
                ram_gb: 16,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "01:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
                local_port: None,
                remote_port: None,
            })
            .await
            .unwrap();
        assert_eq!(st.state, ConnectionStateKind::Connected);
        assert_eq!(seen_user.lock().unwrap().as_deref(), Some("astro_hpc"));
        assert!(*seen_port.lock().unwrap() > 0);

        let hop_args = build_hop_tunnel_ssh_args(
            &SshTarget {
                host: "sol".into(),
                user: seen_user.lock().unwrap().clone(),
                port: None,
            },
            *seen_port.lock().unwrap(),
            "c042",
            29901,
        );
        let l_idx = hop_args.iter().position(|a| a == "-l").expect("missing -l");
        assert_eq!(hop_args.get(l_idx + 1).map(String::as_str), Some("astro_hpc"));

        let _ = mgr.disconnect().await;
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_direct_mode_failure_reports_log_tail_and_extended_health_budget() {
        struct DirectFailRunner {
            health_checks: Arc<std::sync::atomic::AtomicUsize>,
        }
        impl SshRunner for DirectFailRunner {
            fn poll_interval(&self) -> Duration {
                Duration::from_millis(0)
            }
            fn run_remote_command<'a>(
                &'a self,
                _target: &'a SshTarget,
                remote_cmd: &'a str,
                _stdin_payload: Option<&'a str>,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<SshCommandOutput, String>> {
                let cmd = remote_cmd.to_string();
                Box::pin(async move {
                    if cmd == "sh -s" {
                        return Ok(SshCommandOutput {
                            stdout: "66112\n".into(),
                            stderr: String::new(),
                            status_code: 0,
                        });
                    }
                    if cmd.contains("tail -n 40") && cmd.contains("cgs-direct-") {
                        return Ok(SshCommandOutput {
                            stdout: "Error: failed opening snapshot /scratch/missing.hdf5\n".into(),
                            stderr: String::new(),
                            status_code: 0,
                        });
                    }
                    Ok(SshCommandOutput {
                        stdout: String::new(),
                        stderr: String::new(),
                        status_code: 0,
                    })
                })
            }
            fn spawn_tunnel<'a>(
                &'a self,
                _target: &'a SshTarget,
                _local_port: u16,
                _remote_host: &'a str,
                _remote_port: u16,
            ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
                Box::pin(async {
                    Ok(Box::new(MockTunnel {
                        pid: 7777,
                        alive: Arc::new(AtomicBool::new(true)),
                    }) as BoxedTunnel)
                })
            }
            fn check_health<'a>(
                &'a self,
                _local_port: u16,
                _auth_token: &'a str,
            ) -> BoxFuture<'a, Result<bool, String>> {
                self.health_checks
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Box::pin(async { Ok(false) })
            }
        }

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-direct-log-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let checks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new()).with_runner(
            Arc::new(DirectFailRunner {
                health_checks: Arc::clone(&checks),
            }),
        );
        let err = mgr
            .connect(LaunchConfigRequest {
                profile_id: None,
                profile_name: Some("Direct".into()),
                ssh_host: "workstation".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Direct,
                cpus: 4,
                ram_gb: 16,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "01:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: Some("/scratch/missing.hdf5".into()),
                local_port: Some(19145),
                remote_port: Some(19245),
            })
            .await
            .unwrap_err();
        assert!(
            checks.load(std::sync::atomic::Ordering::SeqCst) == DIRECT_SNAPSHOT_HEALTH_POLL_ATTEMPTS,
            "Direct snapshot mode must poll for extended readiness window"
        );
        assert!(
            err.contains("cgs-direct-19245.log") && err.contains("failed opening snapshot"),
            "Direct startup failure must tail cgs-direct log, got: {err}"
        );
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_spoofed_proxy_loop_header_cannot_bypass_remote_routing() {
        use axum::{body::Body, http::Request, routing::get};
        use tower::ServiceExt;

        let upstream = axum::Router::new().route("/api/ray/cast", get(|| async { "from-remote" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-loop-hdr-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let state = crate::AppState::without_ui_dir(tmp_dir.clone());
        {
            let mut guard = state.remote_ssh.session.lock().unwrap();
            *guard = Some(ActiveRemoteSession {
                state: ConnectionStateKind::Connected,
                scheduler: SchedulerKind::Direct,
                profile: RemoteClusterProfile {
                    id: "t".into(),
                    name: "T".into(),
                    ssh_host: "sol".into(),
                    user: None,
                    port: None,
                    scheduler: SchedulerKind::Direct,
                    cpus: 4,
                    ram_gb: 16,
                    gpus: 0,
                    gpu_type: None,
                    partition: None,
                    account: None,
                    walltime: "01:00:00".into(),
                    remote_binary: "cgs-server".into(),
                    remote_cache_dir: None,
                    remote_snapshot: None,
                },
                local_port: port,
                remote_node: "sol".into(),
                remote_port: port,
                job_id: None,
                remote_pid: Some(1234),
                rendezvous_file: None,
                tunnel: Some(Box::new(MockTunnel {
                    pid: 1234,
                    alive: Arc::new(AtomicBool::new(true)),
                })),
                orphaned_tunnel_pid: None,
                connected_since: 0,
                error: None,
                job_state: None,
                auth_token: "tok".into(),
            });
        }

        let app = axum::Router::new()
            .route("/api/ray/cast", get(|| async { "from-local" }))
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                remote_tunnel_proxy_middleware,
            ));

        // Spoofed `x-cgs-proxied: 1` MUST still route to remote
        let spoofed = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ray/cast")
                    .header(PROXY_LOOP_HEADER, "1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body = axum::body::to_bytes(spoofed.into_body(), 1024).await.unwrap();
        assert_eq!(&body[..], b"from-remote");

        // Matching per-process nonce stops self-loop and falls through locally
        let self_loop = app
            .oneshot(
                Request::builder()
                    .uri("/api/ray/cast")
                    .header(PROXY_LOOP_HEADER, proxy_loop_nonce())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body2 = axum::body::to_bytes(self_loop.into_body(), 1024).await.unwrap();
        assert_eq!(&body2[..], b"from-local");

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_request_timeout_middleware_exempts_remote_connect() {
        use axum::{body::Body, http::Request};
        use tower::ServiceExt;

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-remote-connect-timeout-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        struct SlowConnectRunner;
        impl SshRunner for SlowConnectRunner {
            fn poll_interval(&self) -> Duration {
                Duration::from_millis(1)
            }
            fn run_remote_command<'a>(
                &'a self,
                _target: &'a SshTarget,
                _remote_cmd: &'a str,
                _stdin_payload: Option<&'a str>,
                _timeout: Duration,
            ) -> BoxFuture<'a, Result<SshCommandOutput, String>> {
                Box::pin(async {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    Ok(SshCommandOutput {
                        stdout: "77712\n".into(),
                        stderr: String::new(),
                        status_code: 0,
                    })
                })
            }
            fn spawn_tunnel<'a>(
                &'a self,
                _target: &'a SshTarget,
                _local_port: u16,
                _remote_host: &'a str,
                _remote_port: u16,
            ) -> BoxFuture<'a, Result<BoxedTunnel, String>> {
                Box::pin(async {
                    Ok(Box::new(MockTunnel {
                        pid: 8888,
                        alive: Arc::new(AtomicBool::new(true)),
                    }) as BoxedTunnel)
                })
            }
            fn check_health<'a>(
                &'a self,
                _local_port: u16,
                _auth_token: &'a str,
            ) -> BoxFuture<'a, Result<bool, String>> {
                Box::pin(async { Ok(true) })
            }
        }

        let mut state = crate::AppState::without_ui_dir(tmp_dir.clone());
        state.http_request_timeout = Some(Duration::from_millis(40));
        state.remote_ssh = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new())
            .with_runner(Arc::new(SlowConnectRunner));
        let app = crate::build_router(state);

        let payload = serde_json::json!({
            "ssh_host": "sol",
            "scheduler": "direct",
            "cpus": 4,
            "ram_gb": 16,
            "gpus": 0,
            "walltime": "01:00:00",
            "remote_binary": "cgs-server"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/remote/connect")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::OK,
            "POST /api/remote/connect must not be aborted by global HTTP request timeout"
        );
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    #[ignore = "requires live SSH host via CGS_TEST_REAL_SSHD_HOST env var"]
    async fn test_real_sshd_probe_smoke() {
        let Ok(host) = std::env::var("CGS_TEST_REAL_SSHD_HOST") else {
            return;
        };
        let tmp_dir = std::env::temp_dir().join("cgs-real-sshd-smoke");
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new());
        let probe = mgr
            .probe_host(ProbeRequest {
                ssh_host: host,
                user: None,
                port: None,
                remote_binary: None,
            })
            .await
            .unwrap();
        assert!(probe.reachable, "real sshd host should be reachable: {probe:?}");
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_validators_reject_boundary_newlines_nulls_option_injection_and_signed_walltime() {
        // Valid SSH/Slurm/PBS/LSF workflows remain intact
        assert_eq!(validate_ssh_host("hpc.example.edu").unwrap(), "hpc.example.edu");
        assert_eq!(validate_ssh_host(" sol ").unwrap(), "sol");
        assert_eq!(validate_ssh_host("2001:db8::1").unwrap(), "2001:db8::1");
        assert_eq!(validate_ssh_host("::1").unwrap(), "::1");
        assert_eq!(
            validate_optional_username(Some("first.last-1_a")).unwrap().as_deref(),
            Some("first.last-1_a")
        );
        assert_eq!(validate_optional_username(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_optional_partition(Some("general,highmem")).unwrap().as_deref(),
            Some("general,highmem")
        );
        assert_eq!(
            validate_optional_account(Some("proj:123_a")).unwrap().as_deref(),
            Some("proj:123_a")
        );
        assert_eq!(
            validate_optional_gpu_type(Some("a100:sxm4")).unwrap().as_deref(),
            Some("a100:sxm4")
        );
        assert_eq!(validate_walltime("2:05:09").unwrap(), "02:05:09");
        assert_eq!(validate_walltime("720:59:59").unwrap(), "720:59:59");
        for valid_jid in ["9876543", "12345_0", "123.pbs01", "12345[1-4]", "job-1"] {
            assert_eq!(validate_job_id(valid_jid).unwrap(), valid_jid);
        }

        // Reject leading/trailing/embedded control chars, newlines, tabs, null bytes, U+2028
        for bad_ws in [
            "sol\n",
            "\nsol",
            "sol\r\n",
            "sol\t",
            "sol\x0b",
            "sol\x0c",
            "sol\x7f",
            "sol\0",
            "sol\u{2028}",
            "\n",
            "\0",
            "\t",
        ] {
            assert!(validate_ssh_host(bad_ws).is_err(), "host accepted {bad_ws:?}");
            assert!(
                validate_optional_username(Some(bad_ws)).is_err(),
                "user accepted {bad_ws:?}"
            );
            assert!(
                validate_optional_partition(Some(bad_ws)).is_err(),
                "partition accepted {bad_ws:?}"
            );
            assert!(
                validate_optional_account(Some(bad_ws)).is_err(),
                "account accepted {bad_ws:?}"
            );
            assert!(
                validate_optional_gpu_type(Some(bad_ws)).is_err(),
                "gpu_type accepted {bad_ws:?}"
            );
            assert!(
                validate_remote_path(bad_ws, "remote_binary").is_err(),
                "remote_path accepted {bad_ws:?}"
            );
            assert!(
                validate_optional_remote_path(Some(bad_ws), "remote_cache_dir").is_err(),
                "optional remote_path accepted {bad_ws:?}"
            );
            assert!(
                validate_profile_id(bad_ws).is_err(),
                "profile_id accepted {bad_ws:?}"
            );
            assert!(
                validate_profile_name(bad_ws).is_err(),
                "profile_name accepted {bad_ws:?}"
            );
            assert!(
                validate_job_id(bad_ws).is_err(),
                "job_id accepted {bad_ws:?}"
            );
        }

        // Reject option injection, traversal, and malformed job IDs / walltimes
        for bad_jid in ["-9", "--help", "..", "12..34", ".123", "_123", "[123]", "123;id"] {
            assert!(validate_job_id(bad_jid).is_err(), "job_id accepted {bad_jid:?}");
        }
        for bad_wt in ["+2:00:00", "02:+0:00", "02:00:00\n", "\n02:00:00", "02:00:00\0"] {
            assert!(validate_walltime(bad_wt).is_err(), "walltime accepted {bad_wt:?}");
        }

        // validate_launch_config and upsert_profile reject newline-only optional profile_id/name
        let mut bad_launch = slurm_request(19199);
        bad_launch.profile_id = Some("\n".into());
        assert!(validate_launch_config(&bad_launch).is_err());
        bad_launch.profile_id = None;
        bad_launch.profile_name = Some("Sol\n".into());
        assert!(validate_launch_config(&bad_launch).is_err());

        let tmp_dir = crate::test_temp::unique_test_dir("cgs-remote-upsert-ctrl");
        let mgr = RemoteSshManager::new(tmp_dir.clone(), reqwest::Client::new());
        let res = mgr.upsert_profile(UpsertProfileRequest {
            id: Some("\t".into()),
            name: "Sol".into(),
            ssh_host: "sol".into(),
            user: None,
            port: None,
            scheduler: SchedulerKind::Slurm,
            cpus: 4,
            ram_gb: 16,
            gpus: 0,
            gpu_type: None,
            partition: None,
            account: None,
            walltime: "01:00:00".into(),
            remote_binary: "cgs-server".into(),
            remote_cache_dir: None,
            remote_snapshot: None,
        });
        assert!(res.is_err());
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_ssh_config_proxy_jump_rejects_option_injection_and_spaces() {
        let cfg = "\
Host good_jump
    HostName cluster.example.edu
    ProxyJump user@jump1:2222,user2@[2001:db8::1]:22

Host bad_flag
    HostName cluster.example.edu
    ProxyJump -oProxyCommand=id

Host bad_trav
    HostName cluster.example.edu
    ProxyJump ../evil

Host bad_space
    HostName cluster.example.edu
    ProxyJump jump1 jump2

Host bad_second_hop_flag
    HostName cluster.example.edu
    ProxyJump jump1,-v

Host bad_empty_hop
    HostName cluster.example.edu
    ProxyJump jump1,,jump2

Host bad_leading_comma
    HostName cluster.example.edu
    ProxyJump ,jump1

Host bad_user_at_dash_host
    HostName cluster.example.edu
    ProxyJump user@-host

Host bad_empty_user
    HostName cluster.example.edu
    ProxyJump @jump1
";
        let hosts = parse_ssh_config(cfg);
        assert_eq!(hosts.len(), 9);
        assert_eq!(
            hosts[0].proxy_jump.as_deref(),
            Some("user@jump1:2222,user2@[2001:db8::1]:22")
        );
        for host in &hosts[1..] {
            assert_eq!(host.proxy_jump, None, "accepted unsafe ProxyJump for {}", host.alias);
        }
    }

    #[test]
    fn test_shell_quoting_hygiene_for_probe_poll_preview_and_persisted_rdv() {
        // Probe escapes single quotes and uses `--` with `command -v`
        let probe = build_probe_remote_command(Some("bin'$(id)"));
        assert!(probe.contains("'bin'\\''$(id)'"));
        assert!(probe.contains("command -v -- 'bin'\\''$(id)'"));

        // Poll escapes single quotes for Slurm, PBS, and LSF
        for sched in [SchedulerKind::Slurm, SchedulerKind::Pbs, SchedulerKind::Lsf] {
            let poll = rendezvous_poll_command(sched, "42';id;'", ".cgs/run/a'b");
            assert!(poll.contains("cat '.cgs/run/a'\\''b'"));
            assert!(poll.contains("'42'\\'';id;'\\'''"));
        }

        // Direct caller to generate_launch_preview cannot break out of quotes or inject #SBATCH lines
        let evil_profile = RemoteClusterProfile {
            id: "evil".into(),
            name: "Evil".into(),
            ssh_host: "sol".into(),
            user: None,
            port: None,
            scheduler: SchedulerKind::Slurm,
            cpus: 4,
            ram_gb: 16,
            gpus: 1,
            gpu_type: Some("a100\nrm -rf /".into()),
            partition: Some("general\nrm -rf /".into()),
            account: Some("acct\nrm -rf /".into()),
            walltime: "01:00:00\nrm -rf /".into(),
            remote_binary: "/bin/app'$(id)".into(),
            remote_cache_dir: Some("/cache/'$(id)".into()),
            remote_snapshot: Some("/snap/'$(id)".into()),
        };
        let slurm = generate_launch_preview(
            &evil_profile,
            SchedulerKind::Slurm,
            18790,
            0,
            ".cgs/run/$(id)\"a`\nb",
            "tok'$(id)",
        );
        assert!(!slurm.script.contains("\nrm -rf /"), "{}", slurm.script);
        assert!(!slurm.script.contains("#SBATCH --partition="));
        assert!(!slurm.script.contains("#SBATCH --account="));
        assert!(!slurm.script.contains("#SBATCH --gres=gpu:a100"));
        assert!(!slurm.script.contains("#SBATCH --time="));
        assert!(slurm.script.contains("export CGS_AUTH_TOKEN='tok'\\''$(id)'"));
        assert!(slurm.script.contains("'/bin/app'\\''$(id)' &"));
        assert!(slurm.script.contains("export CGS_CACHE_DIR='/cache/'\\''$(id)'"));
        assert!(slurm.script.contains("export CGS_SNAPSHOT='/snap/'\\''$(id)'"));
        assert!(
            slurm
                .script
                .contains("export CGS_PORT_FILE=\"${HOME}/.cgs/run/\\$(id)\\\"a\\`b.port\""),
            "{}",
            slurm.script
        );

        let direct = generate_launch_preview(
            &evil_profile,
            SchedulerKind::Direct,
            18790,
            18890,
            "",
            "tok'$(id)",
        );
        assert!(direct.script.contains("CGS_AUTH_TOKEN='tok'\\''$(id)'"));
        assert!(direct.script.contains("nohup '/bin/app'\\''$(id)'"));

        // Persisted rendezvous_file outside `.cgs/run/`, bare dir, or untrimmed whitespace must be rejected
        assert!(is_safe_rendezvous_path(".cgs/run/rdv-1234.txt"));
        assert!(!is_safe_rendezvous_path(".cgs/run/"));
        assert!(!is_safe_rendezvous_path(".cgs/run/subdir/"));
        assert!(!is_safe_rendezvous_path(".cgs/run/rdv-1.txt "));
        assert!(!is_safe_rendezvous_path("/etc/passwd"));
        assert!(!is_safe_rendezvous_path("other/rdv-1234.txt"));
        assert!(!is_safe_rendezvous_path(".cgs/run/../secret"));

        let tmp_dir = crate::test_temp::unique_test_dir("cgs-remote-bad-rdv");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let sess_path = tmp_dir.join(ACTIVE_SESSION_FILENAME);
        let bad_persisted = PersistedRemoteSession {
            scheduler: SchedulerKind::Slurm,
            profile: RemoteClusterProfile {
                id: "sol".into(),
                name: "Sol".into(),
                ssh_host: "sol".into(),
                user: None,
                port: None,
                scheduler: SchedulerKind::Slurm,
                cpus: 4,
                ram_gb: 16,
                gpus: 0,
                gpu_type: None,
                partition: None,
                account: None,
                walltime: "01:00:00".into(),
                remote_binary: "cgs-server".into(),
                remote_cache_dir: None,
                remote_snapshot: None,
            },
            local_port: 19190,
            remote_node: "c001".into(),
            remote_port: 18890,
            job_id: Some("12345".into()),
            remote_pid: None,
            rendezvous_file: Some("/home/user/important_data".into()),
            tunnel_pid: None,
            connected_since: 0,
        };
        write_persisted_session_file(&sess_path, &bad_persisted).unwrap();
        assert!(load_persisted_session_file(&sess_path).is_none());
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_cancel_remote_job_ignores_rendezvous_outside_run_dir() {
        let (mgr, commands) = test_manager(MockSshRunner::slurm_cluster());
        let target = SshTarget {
            host: "sol".into(),
            user: None,
            port: None,
        };
        mgr.cancel_remote_job(
            &target,
            SchedulerKind::Slurm,
            "9876543",
            Some("/home/user/important_file"),
        )
        .await
        .unwrap();
        let seen = commands.lock().unwrap().clone();
        assert_eq!(seen, vec!["scancel '9876543'".to_string()]);
    }
}
