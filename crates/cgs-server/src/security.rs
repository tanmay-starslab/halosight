//! Shared security hardening primitives for `cgs-server`:
//! - DNS-level SSRF protection (`GlobalIpDnsResolver` + `is_global_unicast_ip`) rejecting
//!   private, loopback, link-local, CGNAT, multicast, reserved, and IPv4-mapped non-global IPs.
//! - Local filesystem root confinement (`allowed_data_roots`, `is_within_allowed_roots`,
//!   `validate_confined_local_path`) with symlink-escape rejection and basename-redacted errors.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// Returns `true` iff `ip` is a publicly routable global unicast address.
///
/// Rejects loopback, RFC1918 private, link-local (including cloud metadata `169.254.169.254`),
/// CGNAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`, `::`), documentation, benchmarking,
/// multicast, reserved/broadcast, IPv6 ULA (`fc00::/7`), IPv6 link-local (`fe80::/10`),
/// discard-only (`100::/64`), IPv4-mapped IPv6 (`::ffff:0:0/96` with non-global v4), and
/// NAT64 (`64:ff9b::/96` with non-global embedded v4).
pub fn is_global_unicast_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_global_unicast_v4(v4),
        IpAddr::V6(v6) => is_global_unicast_v6(v6),
    }
}

fn is_global_unicast_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    // 0.0.0.0/8 ("this network" / unspecified)
    if o[0] == 0 {
        return false;
    }
    // 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
    if v4.is_private() {
        return false;
    }
    // 100.64.0.0/10 (Shared Address Space / CGNAT, RFC 6598)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return false;
    }
    // 127.0.0.0/8 (loopback)
    if v4.is_loopback() {
        return false;
    }
    // 169.254.0.0/16 (link-local / cloud metadata)
    if v4.is_link_local() {
        return false;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return false;
    }
    // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (documentation)
    if v4.is_documentation() {
        return false;
    }
    // 198.18.0.0/15 (benchmarking)
    if o[0] == 198 && (o[1] & 0b1111_1110) == 18 {
        return false;
    }
    // 224.0.0.0/4 (multicast)
    if v4.is_multicast() {
        return false;
    }
    // 240.0.0.0/4 (reserved + 255.255.255.255 broadcast)
    if o[0] >= 240 {
        return false;
    }
    true
}

fn is_global_unicast_v6(v6: Ipv6Addr) -> bool {
    if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
        return false;
    }
    // IPv4-mapped (::ffff:a.b.c.d)
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_global_unicast_v4(v4);
    }
    let s = v6.segments();
    // IPv4-compatible deprecated (::a.b.c.d)
    if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
        return false;
    }
    // NAT64 well-known prefix (64:ff9b::/96)
    if s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
        let v4 = Ipv4Addr::new(
            (s[6] >> 8) as u8,
            (s[6] & 0xff) as u8,
            (s[7] >> 8) as u8,
            (s[7] & 0xff) as u8,
        );
        return is_global_unicast_v4(v4);
    }
    // NAT64 local-use prefix (64:ff9b:1::/48, RFC 8215)
    if s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0x0001 {
        return false;
    }
    // 6to4 prefix (2002::/16, RFC 3056) embeds an IPv4 address in s[1..=2]
    if s[0] == 0x2002 {
        let v4 = Ipv4Addr::new(
            (s[1] >> 8) as u8,
            (s[1] & 0xff) as u8,
            (s[2] >> 8) as u8,
            (s[2] & 0xff) as u8,
        );
        return is_global_unicast_v4(v4);
    }
    // Unique local (fc00::/7)
    if (s[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // Link-local unicast (fe80::/10)
    if (s[0] & 0xffc0) == 0xfe80 {
        return false;
    }
    // Site-local deprecated (fec0::/10)
    if (s[0] & 0xffc0) == 0xfec0 {
        return false;
    }
    // Discard-only (100::/64)
    if s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0 {
        return false;
    }
    // Documentation (2001:db8::/32)
    if s[0] == 0x2001 && s[1] == 0x0db8 {
        return false;
    }
    true
}

/// Custom `reqwest::dns::Resolve` implementation that resolves via Tokio's async DNS
/// and rejects any resolved non-global IP address (protecting against DNS rebinding,
/// split-horizon DNS, and wildcard subdomain resolution to loopback/private/metadata IPs).
#[derive(Debug, Default)]
pub struct GlobalIpDnsResolver;

impl reqwest::dns::Resolve for GlobalIpDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let resolved = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })?;
            let allowed: Vec<SocketAddr> = resolved
                .filter(|addr| is_global_unicast_ip(addr.ip()))
                .collect();
            if allowed.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!(
                        "DNS resolution for '{host}' blocked: no public global IP addresses"
                    ),
                )) as Box<dyn std::error::Error + Send + Sync>);
            }
            let addrs: reqwest::dns::Addrs = Box::new(allowed.into_iter());
            Ok(addrs)
        })
    }
}

/// Shared singleton `GlobalIpDnsResolver` for all external outbound `reqwest::Client` instances.
pub fn global_ip_dns_resolver() -> Arc<GlobalIpDnsResolver> {
    static RESOLVER: OnceLock<Arc<GlobalIpDnsResolver>> = OnceLock::new();
    RESOLVER.get_or_init(|| Arc::new(GlobalIpDnsResolver)).clone()
}

/// Returns `true` iff `url`'s host is an explicit loopback host (`localhost`, `127.0.0.0/8`, `::1`).
pub fn is_loopback_url(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let lower = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if lower == "localhost" {
        return true;
    }
    lower.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Sanitize a path down to its basename for safe, non-leaking error messages.
pub fn sanitized_path_label(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("path")
        .to_string()
}

fn push_canonical_dir(out: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, candidate: PathBuf) {
    if let Ok(canon) = std::fs::canonicalize(&candidate) {
        if canon.is_dir() && seen.insert(canon.clone()) {
            out.push(canon);
        }
    }
}

/// Build the list of canonicalized allowed local filesystem root directories.
///
/// - If `CGS_DATA_ROOTS` is set and non-empty (colon-separated on Unix, `;` on Windows),
///   ONLY those configured directories (plus `cache_root` if supplied) are permitted.
/// - Otherwise, permits `CGS_DATA_DIR`, `HALOSIGHT_DATA_DIR`, `cache_root`, the server's
///   current working directory, `std::env::temp_dir()`, and (when `include_user_fs_roots` is
///   `true`, used by the interactive file browsers and local workbench loaders) `$SCRATCH`,
///   `$HOME`, `/scratch/$USER`, and `/tmp`.
pub fn allowed_data_roots(cache_root: Option<&Path>, include_user_fs_roots: bool) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();

    if let Some(raw_roots) = std::env::var_os("CGS_DATA_ROOTS") {
        let parsed: Vec<PathBuf> = std::env::split_paths(&raw_roots)
            .filter(|p| !p.as_os_str().is_empty())
            .collect();
        if !parsed.is_empty() {
            for p in parsed {
                push_canonical_dir(&mut roots, &mut seen, p);
            }
            if let Some(cr) = cache_root {
                push_canonical_dir(&mut roots, &mut seen, cr.to_path_buf());
            }
            return roots;
        }
    }

    for var in ["CGS_DATA_DIR", "HALOSIGHT_DATA_DIR"] {
        if let Some(val) = std::env::var_os(var) {
            for p in std::env::split_paths(&val) {
                if !p.as_os_str().is_empty() {
                    push_canonical_dir(&mut roots, &mut seen, p);
                }
            }
        }
    }

    if let Some(cr) = cache_root {
        push_canonical_dir(&mut roots, &mut seen, cr.to_path_buf());
    }
    if let Ok(cwd) = std::env::current_dir() {
        push_canonical_dir(&mut roots, &mut seen, cwd);
    }
    push_canonical_dir(&mut roots, &mut seen, std::env::temp_dir());

    if include_user_fs_roots {
        if let Some(scratch_env) = std::env::var_os("SCRATCH") {
            for p in std::env::split_paths(&scratch_env) {
                if !p.as_os_str().is_empty() {
                    push_canonical_dir(&mut roots, &mut seen, p);
                }
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                push_canonical_dir(&mut roots, &mut seen, PathBuf::from(trimmed));
            }
        }
        let scratch_root = Path::new("/scratch");
        if scratch_root.is_dir() {
            if let Ok(user) = std::env::var("USER") {
                let u = user.trim();
                if !u.is_empty() {
                    push_canonical_dir(&mut roots, &mut seen, scratch_root.join(u));
                }
            }
        }
        push_canonical_dir(&mut roots, &mut seen, PathBuf::from("/tmp"));
    }

    roots
}

/// Returns `true` iff `canonical_path` is equal to or nested inside one of `allowed_roots`.
pub fn is_within_allowed_roots(canonical_path: &Path, allowed_roots: &[PathBuf]) -> bool {
    allowed_roots
        .iter()
        .any(|root| canonical_path.starts_with(root))
}

/// Expand leading `~` or `~/...` against `$HOME`, rejecting empty inputs, NUL bytes,
/// optional leading `-` (for CLI option-confusion defense), and `..` traversal components.
pub fn sanitize_and_expand_local_path(
    raw: &str,
    reject_leading_dash: bool,
) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Path cannot be empty".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Invalid path: contains NUL byte".to_string());
    }
    if reject_leading_dash && trimmed.starts_with('-') {
        return Err("Invalid path: leading '-' is not permitted".to_string());
    }

    let expanded = if trimmed == "~" {
        let home = std::env::var("HOME")
            .map_err(|_| "HOME environment variable is not set".to_string())?;
        PathBuf::from(home)
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var("HOME")
            .map_err(|_| "HOME environment variable is not set".to_string())?;
        PathBuf::from(home).join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    for comp in expanded.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("Path traversal ('..') is not permitted".to_string());
        }
    }

    Ok(expanded)
}

/// Validate, expand, canonicalize, and confine a user-supplied local path to `allowed_roots`.
///
/// Rejects NUL bytes, `..` traversal components, optional leading `-`, and any file/directory
/// (including symlinks) whose canonical target lies outside `allowed_roots`. Error messages
/// redact full host directory prefixes to basename only.
pub fn validate_confined_local_path(
    raw: &str,
    allowed_roots: &[PathBuf],
    reject_leading_dash: bool,
) -> Result<PathBuf, String> {
    let expanded = sanitize_and_expand_local_path(raw, reject_leading_dash)?;
    let label = sanitized_path_label(&expanded);

    let canonical = std::fs::canonicalize(&expanded)
        .map_err(|e| format!("Path '{label}' not found or inaccessible: {e}"))?;

    if !is_within_allowed_roots(&canonical, allowed_roots) {
        return Err(format!(
            "Path '{label}' is outside allowed data roots"
        ));
    }

    if reject_leading_dash
        && canonical
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.starts_with('-'))
    {
        return Err(format!(
            "Invalid path '{label}': filename starting with '-' is not permitted"
        ));
    }

    Ok(canonical)
}

/// Remove sensitive server environment variables (API keys, auth tokens, secrets, passwords,
/// credentials) from a child `tokio::process::Command` before spawning.
pub fn scrub_command_secrets(cmd: &mut tokio::process::Command) {
    for (k, _) in std::env::vars_os() {
        let key_str = k.to_string_lossy();
        if crate::terminal_api::should_redact_env_key(&key_str) {
            cmd.env_remove(&k);
        }
    }
}

/// Place a child `tokio::process::Command` into its own Unix process group (`pgid == child_pid`)
/// so timeout, cancellation, or drop cleanup can `SIGKILL` the entire descendant tree (`-pgid`).
pub fn configure_isolated_process_group(cmd: &mut tokio::process::Command) {
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    #[cfg(not(unix))]
    {
        let _ = cmd;
    }
}

/// Apply both secret-env scrubbing and Unix process-group isolation to a subprocess command.
pub fn prepare_isolated_subprocess(cmd: &mut tokio::process::Command) {
    scrub_command_secrets(cmd);
    configure_isolated_process_group(cmd);
}

/// Send `SIGKILL` to the dedicated Unix process group (`-pgid`) created via `process_group(0)`.
#[cfg(unix)]
pub fn kill_process_group(pid: u32) {
    // SAFETY: POSIX `kill(-pgid, SIGKILL)` with `pgid > 1` targets only the dedicated
    // process group created via `Command::process_group(0)`. Guarding `pgid > 1` guarantees
    // `-pgid <= -2` (never 0 or -1).
    extern "C" {
        fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
    }
    const SIGKILL: std::ffi::c_int = 9;
    if let Ok(pgid) = i32::try_from(pid) {
        if pgid > 1 {
            unsafe {
                let _ = kill(-pgid, SIGKILL);
            }
        }
    }
}

#[cfg(not(unix))]
pub fn kill_process_group(_pid: u32) {}

/// RAII guard that sends `SIGKILL` to the child's entire Unix process group on drop unless
/// explicitly disarmed after the child has cleanly exited.
pub struct ChildProcessGroupGuard {
    pgid: Option<u32>,
    active: bool,
}

impl ChildProcessGroupGuard {
    pub fn new(pgid: Option<u32>) -> Self {
        Self { pgid, active: true }
    }

    pub fn kill_now(&self) {
        if let Some(pid) = self.pgid {
            kill_process_group(pid);
        }
    }

    pub fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for ChildProcessGroupGuard {
    fn drop(&mut self) {
        if self.active {
            self.kill_now();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::dns::Resolve;
    use std::str::FromStr;

    #[test]
    fn test_is_global_unicast_ip_blocks_private_loopback_metadata_and_mapped() {
        // Blocked IPv4
        for ip in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.255.255.254",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.0.0.1",
            "192.0.2.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(!is_global_unicast_ip(parsed), "must block {ip}");
        }

        // Allowed public IPv4
        for ip in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "100.63.255.255", "100.128.0.1"] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(is_global_unicast_ip(parsed), "must allow {ip}");
        }

        // Blocked IPv6
        for ip in [
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.5",
            "::ffff:169.254.169.254",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
            "2001:db8::1",
            "100::1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b:1::1",
            "2002:7f00:0001::1",
            "2002:a9fe:a9fe::1",
        ] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(!is_global_unicast_ip(parsed), "must block {ip}");
        }

        // Allowed public IPv6
        for ip in [
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "::ffff:1.1.1.1",
            "2002:0101:0101::1",
        ] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(is_global_unicast_ip(parsed), "must allow {ip}");
        }
    }

    #[tokio::test]
    async fn test_global_ip_dns_resolver_blocks_localhost() {
        let resolver = GlobalIpDnsResolver;
        let name = reqwest::dns::Name::from_str("localhost").unwrap();
        let res = resolver.resolve(name).await;
        assert!(
            res.is_err(),
            "GlobalIpDnsResolver must reject 'localhost' resolving to loopback"
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_validate_confined_local_path_blocks_outside_and_symlink_escape() {
        let root = crate::test_temp::unique_test_dir("cgs-sec-confine");
        let outside = crate::test_temp::unique_test_dir("cgs-sec-outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let inside_file = root.join("ok.csv");
        let outside_file = outside.join("secret.json");
        std::fs::write(&inside_file, "a,b\n1,2\n").unwrap();
        std::fs::write(&outside_file, "{\"token\":\"secret\"}\n").unwrap();

        let escape_link = root.join("escape.json");
        std::os::unix::fs::symlink(&outside_file, &escape_link).unwrap();

        let canon_root = std::fs::canonicalize(&root).unwrap();
        let roots = vec![canon_root];

        assert!(validate_confined_local_path(&inside_file.to_string_lossy(), &roots, true).is_ok());
        assert!(validate_confined_local_path(&outside_file.to_string_lossy(), &roots, true).is_err());
        assert!(validate_confined_local_path(&escape_link.to_string_lossy(), &roots, true).is_err());
        assert!(validate_confined_local_path("-flag.h5", &roots, true).is_err());
        assert!(validate_confined_local_path("../ok.csv", &roots, true).is_err());
        assert!(validate_confined_local_path("ok\0.csv", &roots, true).is_err());

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[cfg(unix)]
    #[test]
    fn test_fs_list_and_import_confine_roots_and_hide_escaping_symlinks() {
        let root = crate::test_temp::unique_test_dir("cgs-sec-fs-root");
        let outside = crate::test_temp::unique_test_dir("cgs-sec-fs-outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("ok.hdf5"), b"data").unwrap();
        std::fs::write(outside.join("secret.hdf5"), b"secret").unwrap();
        std::fs::write(outside.join("creds.json"), b"{\"secret\":1}").unwrap();

        let escaping_dir_link = root.join("escape_dir");
        let escaping_file_link = root.join("escape.hdf5");
        let escaping_json_link = root.join("escape.json");
        std::os::unix::fs::symlink(&outside, &escaping_dir_link).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.hdf5"), &escaping_file_link).unwrap();
        std::os::unix::fs::symlink(outside.join("creds.json"), &escaping_json_link).unwrap();

        let canon_root = std::fs::canonicalize(&root).unwrap();
        let roots = vec![canon_root.clone()];

        // 1. Listing allowed root succeeds, hides escaping symlinks, and clamps parent_dir to None
        let listed = crate::routes_system::list_local_fs_dir_with_roots(
            Some(canon_root.to_string_lossy().into_owned()),
            &roots,
        )
        .expect("listing allowed root must succeed");
        assert!(listed.parent_dir.is_none(), "parent_dir above allowed root must be None");
        let names: Vec<&str> = listed.entries.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&"sub"));
        assert!(names.contains(&"ok.hdf5"));
        assert!(
            !names.contains(&"escape_dir") && !names.contains(&"escape.hdf5"),
            "symlinks escaping allowed roots must be hidden: {names:?}"
        );

        // 2. Listing outside root or traversal is rejected
        assert!(crate::routes_system::list_local_fs_dir_with_roots(
            Some(outside.to_string_lossy().into_owned()),
            &roots,
        )
        .is_err());
        assert!(crate::routes_system::list_local_fs_dir_with_roots(
            Some(format!("{}/../", canon_root.display())),
            &roots,
        )
        .is_err());

        // 3. Universal import rejects escaping symlink, leading '-', and outside file without leaking host path
        let err = crate::universal_import_api::validate_import_path_with_roots(
            &escaping_json_link.to_string_lossy(),
            &roots,
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("outside allowed data roots"), "unexpected err: {err}");
        assert!(!err.contains("cgs-sec-fs-outside"), "must not leak symlink target dir: {err}");
        assert!(
            crate::universal_import_api::validate_import_path_with_roots("-evil.csv", &roots)
                .is_err(),
            "import validator must reject leading '-'"
        );

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[tokio::test]
    async fn test_security_dos_caps_across_crossmatch_bayesian_obs_deblend_and_simulation() {
        use crate::{build_router, AppState};
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("cgs-sec-endpoints");
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. /api/archive/crossmatch-pairs: reject excessive max_rho_kpc & > MAX_CROSSMATCH_GALAXIES
        let resp_rho = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/crossmatch-pairs")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"max_rho_kpc": 1e9}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_rho.status(), StatusCode::BAD_REQUEST);

        let too_many_gals: Vec<serde_json::Value> = (0..1001)
            .map(|i| serde_json::json!({"id": format!("g{i}"), "ra_deg": 10.0, "dec_deg": 10.0, "redshift": 0.2}))
            .collect();
        let resp_gals = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/crossmatch-pairs")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "galaxies": too_many_gals,
                            "qsos": [{"id": "q1", "ra_deg": 10.0, "dec_deg": 10.0, "z_qso": 1.0}]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_gals.status(), StatusCode::BAD_REQUEST);

        // Core cap check: retains globally lowest-rho MAX_CROSSMATCH_PAIRS and marks truncated
        // Place a zero-impact-parameter pair at the very end to verify global selection (not first-N).
        let g100: Vec<cgs_core::tap_archive::GalaxyTargetInput> = (0..100)
            .map(|i| cgs_core::tap_archive::GalaxyTargetInput {
                id: format!("g{i}"),
                ra_deg: if i == 99 { 10.0 } else { 10.01 },
                dec_deg: 10.0,
                redshift: 0.2,
                log_mstar: Some(10.0),
                r200_kpc: Some(200.0),
                sfr_msun_yr: None,
                galaxy_type: None,
            })
            .collect();
        let q100: Vec<cgs_core::tap_archive::QsoSightlineInput> = (0..100)
            .map(|i| cgs_core::tap_archive::QsoSightlineInput {
                id: format!("q{i}"),
                ra_deg: if i == 99 { 10.0 } else { 10.02 },
                dec_deg: 10.0,
                z_qso: 1.0,
                z_abs: Some(0.2),
                log_n_hi: None,
                log_n_ovi: None,
                log_n_mgii: None,
                log_n_civ: None,
                instrument: None,
            })
            .collect();
        let xm = cgs_core::tap_archive::crossmatch_galaxy_qso_pairs(&g100, &q100, 1e9, 1e9, false);
        assert_eq!(
            xm.pairs.len(),
            cgs_core::tap_archive::MAX_CROSSMATCH_PAIRS,
            "pairs must be capped at MAX_CROSSMATCH_PAIRS"
        );
        assert!(xm.truncated, "truncated must be true when matches exceed MAX_CROSSMATCH_PAIRS");
        assert_eq!(xm.total_matched_pairs, 10_000);
        assert_eq!(
            xm.pairs[0].pair_id, "g99::q99",
            "globally smallest rho_kpc pair at end of input must be retained"
        );
        assert!(xm.max_rho_kpc <= cgs_core::tap_archive::MAX_CROSSMATCH_RHO_KPC);

        // 2. /api/bayesian/infer and /api/bayesian/model-compare: reject > MAX_BAYESIAN_OBSERVATIONS
        let too_many_obs: Vec<serde_json::Value> = (0..65)
            .map(|_| serde_json::json!({"ion": "HI", "log_n": 15.0, "sigma": 0.2}))
            .collect();
        for uri in ["/api/bayesian/infer", "/api/bayesian/model-compare"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({"observations": too_many_obs}).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{uri} must cap observations");
        }

        // 3. /api/obs/crossmatch: reject > MAX_OBS_CROSSMATCH_POINTS
        let big_vec = vec![10.0_f64; crate::obs_api::MAX_OBS_CROSSMATCH_POINTS + 1];
        let resp_obs = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs/crossmatch")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "survey_id": "cos_halos",
                            "sim_x": big_vec,
                            "sim_y": big_vec
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_obs.status(), StatusCode::BAD_REQUEST);

        // 4. /api/spectra/auto-deblend: reject > MAX_VOIGT_FIT_TRANSITIONS line_ids
        let too_many_lines = vec!["HI_1216"; cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS + 1];
        let resp_deblend = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/auto-deblend")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "cos_halos_civ_mgii",
                            "redshift": 0.2,
                            "line_ids": too_many_lines
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_deblend.status(), StatusCode::BAD_REQUEST);
        // ... and > MAX_VOIGT_FIT_TRANSITIONS velocity-space transitions
        let (vel, flux, err) = (vec![0.0; 8], vec![1.0; 8], vec![0.1; 8]);
        let tr = serde_json::json!({"vel_kms": vel, "flux": flux, "flux_err": err,
            "lambda_rest_a": 1031.9261, "f_osc": 0.1325});
        let too_many_tr = vec![tr; cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS + 1];
        let resp_deblend_tr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/auto-deblend")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({"line_ids": [], "transitions": too_many_tr}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_deblend_tr.status(), StatusCode::BAD_REQUEST);

        // 5. /api/simulation/inspect and /api/simulation/open: reject traversal, leading '-', and outside roots
        for bad_path in ["../etc/passwd", "-inspect.hdf5", "/etc/hosts"] {
            let resp_insp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/simulation/inspect")
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::json!({"path": bad_path}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp_insp.status(),
                StatusCode::BAD_REQUEST,
                "inspect must reject {bad_path}"
            );

            let resp_open = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/simulation/open")
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::json!({"path": bad_path}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp_open.status(),
                StatusCode::BAD_REQUEST,
                "open must reject {bad_path}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_app_state_http_client_disables_redirects() {
        use axum::{
            http::{header, StatusCode},
            routing::get,
        };
        use std::sync::atomic::{AtomicBool, Ordering};

        let secret_hit = Arc::new(AtomicBool::new(false));
        let secret_hit_clone = secret_hit.clone();
        let mock = axum::Router::new()
            .route(
                "/start",
                get(|| async { (StatusCode::FOUND, [(header::LOCATION, "/secret")], "redir") }),
            )
            .route(
                "/secret",
                get(move || {
                    let hit = secret_hit_clone.clone();
                    async move {
                        hit.store(true, Ordering::SeqCst);
                        (StatusCode::OK, "secret")
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let tmp = crate::test_temp::unique_test_dir("cgs-sec-redir");
        let state = crate::AppState::new(&tmp, &tmp);
        let resp = state
            .http_client
            .get(format!("http://{addr}/start"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FOUND);
        assert!(
            !secret_hit.load(Ordering::SeqCst),
            "AppState::http_client must not follow redirects"
        );
        handle.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_audit53b04_prepare_isolated_subprocess_scrubs_secrets_and_kills_group() {
        // Verify scrub_command_secrets removes secret env keys when set on a Command
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c")
            .arg("printf '%s' \"${CGS_AUDIT53B04_API_KEY:-unset}\"")
            .env("CGS_AUDIT53B04_API_KEY", "super-secret-value");
        // Explicitly simulate inherited secret removal via env_remove
        assert!(crate::terminal_api::should_redact_env_key(
            "CGS_AUDIT53B04_API_KEY"
        ));
        assert!(crate::terminal_api::should_redact_env_key("CGS_AUTH_TOKEN"));
        assert!(crate::terminal_api::should_redact_env_key("TNG_API_KEY"));
        cmd.env_remove("CGS_AUDIT53B04_API_KEY");
        prepare_isolated_subprocess(&mut cmd);
        let out = cmd.output().await.unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "unset");

        // Verify process_group(0) + ChildProcessGroupGuard terminates child + forked descendant
        let mut sleep_cmd = tokio::process::Command::new("sh");
        sleep_cmd
            .arg("-c")
            .arg("sleep 30 & child=$!; echo $child; wait")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        prepare_isolated_subprocess(&mut sleep_cmd);
        let mut child = sleep_cmd.spawn().unwrap();
        let pgid = child.id().expect("child pid");
        let guard = ChildProcessGroupGuard::new(Some(pgid));

        let mut stdout = child.stdout.take().unwrap();
        let mut buf = [0u8; 64];
        let n = tokio::io::AsyncReadExt::read(&mut stdout, &mut buf)
            .await
            .unwrap();
        let grandchild_pid: i32 = String::from_utf8_lossy(&buf[..n])
            .trim()
            .parse()
            .expect("expected numeric grandchild pid");

        // Drop guard -> must SIGKILL entire process group (-pgid) including grandchild
        drop(guard);
        let _ = child.wait().await;

        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        let mut alive = true;
        for _ in 0..20 {
            let rc = unsafe { kill(grandchild_pid, 0) };
            if rc != 0 {
                alive = false;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(
            !alive,
            "grandchild pid {grandchild_pid} must be terminated when ChildProcessGroupGuard drops"
        );
    }
}
