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
/// CGNAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`, `::`), documentation (`192.0.2.0/24`,
/// `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`, `3fff::/20`), deprecated 6to4 relay
/// anycast (`192.88.99.0/24`), benchmarking (`198.18.0.0/15`, `2001:2::/48`), multicast,
/// reserved/broadcast, non-`2000::/3` IPv6 space (including ULA `fc00::/7`, link-local
/// `fe80::/10`, site-local `fec0::/10`, discard-only `100::/64`, NAT64 local-use
/// `64:ff9b:1::/48`, SRv6 SIDs `5f00::/16`), Teredo (`2001::/32`), ORCHID / ORCHIDv2
/// (`2001:10::/28`, `2001:20::/28`), deprecated 6bone (`3ffe::/16`), IPv4-mapped IPv6
/// (`::ffff:0:0/96` with non-global v4), deprecated SIIT IPv4-translated (`::ffff:0:0:0/96`),
/// NAT64 (`64:ff9b::/96` with non-global embedded v4), 6to4 (`2002::/16` with non-global
/// embedded v4), and ISATAP (`*::0000:5efe:a.b.c.d` / `*::0200:5efe:a.b.c.d` with non-global
/// embedded v4).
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
    // 192.88.99.0/24 (deprecated 6to4 relay anycast, RFC 7526)
    if o[0] == 192 && o[1] == 88 && o[2] == 99 {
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
    // Deprecated SIIT IPv4-translated (::ffff:0:0:0/96, RFC 2765)
    if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0xffff && s[5] == 0 {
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
    // IANA Global Unicast is strictly 2000::/3 (RFC 4291). Rejects all other
    // reserved/unallocated prefixes (e.g. 0100::/8, 4000::/3, SRv6 5f00::/16, fe00::/9).
    if (s[0] & 0xe000) != 0x2000 {
        return false;
    }
    // 6to4 prefix (2002::/16, RFC 3056) embeds an IPv4 address in s[1..=2].
    // Do not early-return true so an embedded non-global ISATAP IID is still checked below.
    if s[0] == 0x2002 {
        let v4 = Ipv4Addr::new(
            (s[1] >> 8) as u8,
            (s[1] & 0xff) as u8,
            (s[2] >> 8) as u8,
            (s[2] & 0xff) as u8,
        );
        if !is_global_unicast_v4(v4) {
            return false;
        }
    }
    // Teredo tunneling (2001::/32, RFC 4380)
    if s[0] == 0x2001 && s[1] == 0 {
        return false;
    }
    // IPv6 Benchmarking (2001:2::/48, RFC 5180)
    if s[0] == 0x2001 && s[1] == 0x0002 && s[2] == 0 {
        return false;
    }
    // ORCHID (2001:10::/28, RFC 4843) and ORCHIDv2 (2001:20::/28, RFC 7343)
    if s[0] == 0x2001 && ((s[1] & 0xfff0) == 0x0010 || (s[1] & 0xfff0) == 0x0020) {
        return false;
    }
    // Documentation (2001:db8::/32, RFC 3849; 3fff::/20, RFC 9637)
    if (s[0] == 0x2001 && s[1] == 0x0db8) || (s[0] == 0x3fff && (s[1] & 0xf000) == 0) {
        return false;
    }
    // Deprecated 6bone (3ffe::/16, RFC 3701)
    if s[0] == 0x3ffe {
        return false;
    }
    // ISATAP (RFC 5214): interface identifier 0000:5efe:a.b.c.d or 0200:5efe:a.b.c.d
    // (u/g bits in s[4], 0x5efe in s[5]) embeds an IPv4 address in s[6..=7].
    if s[5] == 0x5efe && (s[4] & 0xfcff) == 0 {
        let v4 = Ipv4Addr::new(
            (s[6] >> 8) as u8,
            (s[6] & 0xff) as u8,
            (s[7] >> 8) as u8,
            (s[7] & 0xff) as u8,
        );
        if !is_global_unicast_v4(v4) {
            return false;
        }
    }
    true
}

/// Custom `reqwest::dns::Resolve` implementation that resolves via Tokio's async DNS
/// and rejects any resolved non-global IP address (protecting against DNS rebinding,
/// split-horizon DNS, and wildcard subdomain resolution to loopback/private/metadata IPs).
#[derive(Debug, Default)]
pub struct GlobalIpDnsResolver;

pub(crate) fn filter_global_socket_addrs(
    host: &str,
    addrs: impl IntoIterator<Item = SocketAddr>,
) -> std::io::Result<Vec<SocketAddr>> {
    let allowed: Vec<SocketAddr> = addrs
        .into_iter()
        .filter(|addr| is_global_unicast_ip(addr.ip()))
        .collect();
    if allowed.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("DNS resolution for '{host}' blocked: no public global IP addresses"),
        ));
    }
    Ok(allowed)
}

impl reqwest::dns::Resolve for GlobalIpDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let resolved = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })?;
            let allowed = filter_global_socket_addrs(&host, resolved)
                .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })?;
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
    let raw_roots = std::env::var_os("CGS_DATA_ROOTS");
    allowed_data_roots_with_override(raw_roots.as_deref(), cache_root, include_user_fs_roots)
}

/// Same as [`allowed_data_roots`], using an explicit `raw_data_roots` value instead of reading
/// process-global `CGS_DATA_ROOTS` (useful for deterministic parallel unit tests).
pub fn allowed_data_roots_with_override(
    raw_data_roots: Option<&std::ffi::OsStr>,
    cache_root: Option<&Path>,
    include_user_fs_roots: bool,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();

    if let Some(raw_roots) = raw_data_roots {
        let parsed: Vec<PathBuf> = std::env::split_paths(raw_roots)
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
        if let Some(home) = resolve_user_home_env() {
            push_canonical_dir(&mut roots, &mut seen, PathBuf::from(home.trim()));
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
    #[cfg(windows)]
    {
        let norm_path = strip_windows_verbatim_prefix(canonical_path.to_path_buf());
        allowed_roots.iter().any(|root| {
            let norm_root = strip_windows_verbatim_prefix(root.clone());
            !norm_root.as_os_str().is_empty() && norm_path.starts_with(&norm_root)
        })
    }
    #[cfg(not(windows))]
    {
        allowed_roots
            .iter()
            .any(|root| !root.as_os_str().is_empty() && canonical_path.starts_with(root))
    }
}

/// Returns `true` if `canon` points into a sensitive hidden directory or credential file
/// under `$HOME` (e.g. `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.netrc`, `~/.config/gcloud`).
pub fn is_sensitive_home_path(canon: &Path) -> bool {
    let Some(home_str) = resolve_user_home_env() else {
        return false;
    };
    let trimmed = home_str.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(canon_home) = std::fs::canonicalize(trimmed) else {
        return false;
    };
    is_sensitive_home_path_for_home(canon, &canon_home)
}

fn is_sensitive_home_path_for_home(canon: &Path, canon_home: &Path) -> bool {
    const SENSITIVE_HOME_ENTRIES: &[&str] = &[
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
        ".netrc",
        ".docker",
        ".git-credentials",
        ".npmrc",
        ".pypirc",
        ".pgpass",
        ".my.cnf",
        ".env",
        ".azure",
        ".boto",
        ".s3cfg",
        ".vault-token",
    ];
    let Ok(rel) = canon.strip_prefix(canon_home) else {
        return false;
    };
    let mut comps = rel.components();
    let Some(first) = comps.next() else {
        return false;
    };
    let first_str = first.as_os_str().to_string_lossy();
    if SENSITIVE_HOME_ENTRIES.contains(&first_str.as_ref()) {
        return true;
    }
    if first_str == ".config" {
        if let Some(second) = comps.next() {
            let second_str = second.as_os_str().to_string_lossy();
            if matches!(second_str.as_ref(), "gcloud" | "gh" | "aws" | "stripe") {
                return true;
            }
        }
    }
    false
}

/// Returns `true` if `raw` or `expanded` uses a Windows UNC (`\\server\share`), verbatim
/// (`\\?\...`), NT object namespace (`\??\...`), or device (`\\.\...`) prefix.
///
/// Checked before `std::fs::canonicalize()` so Windows cannot issue an outbound SMB/NTLM
/// lookup prior to allowed-root confinement.
fn has_disallowed_windows_prefix(raw: &str, expanded: &Path) -> bool {
    if raw.starts_with(r"\\")
        || raw.starts_with(r"\??\")
        || raw.starts_with("//?/")
        || raw.starts_with("//./")
    {
        return true;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if raw.starts_with("//") {
            return true;
        }
        for comp in expanded.components() {
            if let Component::Prefix(prefix) = comp {
                if matches!(
                    prefix.kind(),
                    Prefix::UNC(..)
                        | Prefix::VerbatimUNC(..)
                        | Prefix::DeviceNS(..)
                        | Prefix::Verbatim(..)
                        | Prefix::VerbatimDisk(..)
                ) {
                    return true;
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = expanded;
    }
    false
}

/// Strip Windows verbatim disk prefix (`\\?\C:\...` -> `C:\...`) from an already
/// canonicalized path while preserving `\\?\UNC\...` and non-Windows paths untouched.
pub fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let mut comps = path.components();
        if let Some(Component::Prefix(prefix)) = comps.next() {
            if let Prefix::VerbatimDisk(drive) = prefix.kind() {
                let mut clean = PathBuf::from(format!("{}:", drive as char));
                for c in comps {
                    clean.push(c.as_os_str());
                }
                return clean;
            }
        }
    }
    path
}

pub(crate) fn resolve_user_home_env() -> Option<String> {
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return Some(home);
        }
    }
    #[cfg(windows)]
    if let Ok(profile) = std::env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return Some(profile);
        }
    }
    None
}

fn resolve_home_dir_for_tilde() -> Result<String, String> {
    resolve_user_home_env().ok_or_else(|| "HOME environment variable is not set".to_string())
}

/// Expand leading `~` or `~/...` against `$HOME` (or `%USERPROFILE%` on Windows), rejecting
/// empty inputs, NUL bytes, Windows UNC/verbatim/device prefixes, optional leading `-` (for CLI
/// option-confusion defense), and `..` traversal components.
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
        PathBuf::from(resolve_home_dir_for_tilde()?)
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        PathBuf::from(resolve_home_dir_for_tilde()?).join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    if has_disallowed_windows_prefix(trimmed, &expanded) {
        return Err(
            "Invalid path: Windows UNC, verbatim, or device prefixes are not permitted".to_string(),
        );
    }

    for comp in expanded.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("Path traversal ('..') is not permitted".to_string());
        }
    }

    Ok(expanded)
}

/// Why a path cannot be used, without the system's own words ("No such file or directory (os error 2)").
pub fn path_error(label: &str, e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => {
            format!("'{label}' was not found. It may have been moved or deleted. Check the path")
        }
        std::io::ErrorKind::PermissionDenied => format!("'{label}' cannot be read: this account has no permission"),
        kind => format!("'{label}' cannot be read: {kind}"),
    }
}

/// Whether a message is one of [`path_error`]'s, not a refusal of the path itself.
pub fn is_path_error(msg: &str) -> bool {
    msg.contains("' was not found. ") || msg.contains("' cannot be read: ")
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
        .map_err(|e| path_error(&label, &e))?;

    if !is_within_allowed_roots(&canonical, allowed_roots) {
        return Err(format!(
            "Path '{label}' is outside allowed data roots"
        ));
    }

    if is_sensitive_home_path(&canonical) {
        return Err(format!(
            "Path '{label}' is in a restricted sensitive location"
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

/// Validate that an existing filesystem path (following symlinks via `canonicalize`)
/// resolves inside `allowed_roots` and does not have a leading `-` filename.
pub fn validate_existing_path_confined(
    path: &Path,
    allowed_roots: &[PathBuf],
    reject_leading_dash: bool,
) -> Result<PathBuf, String> {
    let label = sanitized_path_label(path);
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| path_error(&label, &e))?;

    if !is_within_allowed_roots(&canonical, allowed_roots) {
        return Err(format!("Path '{label}' is outside allowed data roots"));
    }

    if is_sensitive_home_path(&canonical) {
        return Err(format!(
            "Path '{label}' is in a restricted sensitive location"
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

fn is_ramses_amr_sibling_name(name_lower: &str) -> bool {
    name_lower == "hydro_file_descriptor.txt"
        || name_lower == "namelist.txt"
        || name_lower == "compilation.txt"
        || name_lower.starts_with("info_")
        || name_lower.starts_with("amr_")
        || name_lower.starts_with("hydro_")
        || name_lower.starts_with("part_")
        || name_lower.starts_with("sink_")
        || name_lower.starts_with("grav_")
        || name_lower.starts_with("rt_")
        || name_lower.starts_with("cooling_")
}

/// Canonicalize and confine all inner/sibling entries of an `AmrYt` directory or native AMR
/// descriptor file (`info_XXXXX.txt`, Enzo parameter file) to `allowed_roots`, rejecting any
/// symlink escape or broken symlink inside the dataset directory.
pub fn confine_amr_targets(path: &Path, allowed_roots: &[PathBuf]) -> Result<(), String> {
    const MAX_ENTRIES: usize = 65_536;
    let check_entry = |ep: &Path, ctx: &Path| -> Result<PathBuf, String> {
        let canon = std::fs::canonicalize(ep).map_err(|e| {
            format!(
                "Cannot access '{}' inside '{}': {e}",
                sanitized_path_label(ep),
                sanitized_path_label(ctx)
            )
        })?;
        if !is_within_allowed_roots(&canon, allowed_roots) {
            return Err(format!(
                "Path '{}' inside '{}' is outside allowed data roots",
                sanitized_path_label(ep),
                sanitized_path_label(ctx)
            ));
        }
        if is_sensitive_home_path(&canon) {
            return Err(format!(
                "Path '{}' inside '{}' is in a restricted sensitive location",
                sanitized_path_label(ep),
                sanitized_path_label(ctx)
            ));
        }
        Ok(canon)
    };

    if path.is_dir() {
        let mut stack = vec![path.to_path_buf()];
        let mut visited = 0usize;
        while let Some(dir) = stack.pop() {
            let entries = std::fs::read_dir(&dir).map_err(|e| {
                format!(
                    "Cannot read AMR directory '{}': {e}",
                    sanitized_path_label(&dir)
                )
            })?;
            for entry in entries {
                let entry = entry.map_err(|e| {
                    format!(
                        "Cannot inspect entry in '{}': {e}",
                        sanitized_path_label(&dir)
                    )
                })?;
                visited += 1;
                if visited > MAX_ENTRIES {
                    return Err(format!(
                        "AMR directory '{}' exceeds maximum entry limit ({MAX_ENTRIES})",
                        sanitized_path_label(path)
                    ));
                }
                let ep = entry.path();
                let canon = check_entry(&ep, path)?;
                let is_symlink = ep
                    .symlink_metadata()
                    .is_ok_and(|m| m.file_type().is_symlink());
                if !is_symlink && canon.is_dir() {
                    stack.push(ep);
                }
            }
        }
        return Ok(());
    }

    check_entry(path, path)?;
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    let Some(fname_lower) = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
    else {
        return Ok(());
    };
    let is_ramses_info = fname_lower
        .strip_prefix("info_")
        .and_then(|r| r.strip_suffix(".txt"))
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()));

    if is_ramses_info {
        let entries = std::fs::read_dir(parent).map_err(|e| {
            format!(
                "Cannot read RAMSES directory '{}': {e}",
                sanitized_path_label(parent)
            )
        })?;
        for entry in entries.flatten() {
            let ep = entry.path();
            if let Some(name) = ep.file_name().and_then(|s| s.to_str()) {
                if is_ramses_amr_sibling_name(&name.to_ascii_lowercase()) {
                    check_entry(&ep, parent)?;
                }
            }
        }
    } else if let Some(stem) = path.file_name().and_then(|s| s.to_str()) {
        let enzo_stem = stem.strip_suffix(".hierarchy").unwrap_or(stem);
        let entries = std::fs::read_dir(parent).map_err(|e| {
            format!(
                "Cannot read AMR directory '{}': {e}",
                sanitized_path_label(parent)
            )
        })?;
        for entry in entries.flatten() {
            let ep = entry.path();
            if let Some(name) = ep.file_name().and_then(|s| s.to_str()) {
                if name == enzo_stem
                    || (name.len() > enzo_stem.len()
                        && name.starts_with(enzo_stem)
                        && name.as_bytes()[enzo_stem.len()] == b'.')
                {
                    check_entry(&ep, parent)?;
                }
            }
        }
    }
    Ok(())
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

/// Remove sensitive server environment variables (API keys, auth tokens, secrets, passwords,
/// credentials) from a child `std::process::Command` before spawning.
pub fn scrub_std_command_secrets(cmd: &mut std::process::Command) {
    for (k, _) in std::env::vars_os() {
        let key_str = k.to_string_lossy();
        if crate::terminal_api::should_redact_env_key(&key_str) {
            cmd.env_remove(&k);
        }
    }
}

/// Place a child `tokio::process::Command` into its own process group (`pgid == child_pid` on
/// Unix; `CREATE_NEW_PROCESS_GROUP` on Windows) so timeout, cancellation, or drop cleanup can
/// terminate the entire descendant tree.
pub fn configure_isolated_process_group(cmd: &mut tokio::process::Command) {
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = cmd;
    }
}

/// Place a child `std::process::Command` into its own process group (`pgid == child_pid` on
/// Unix; `CREATE_NEW_PROCESS_GROUP` on Windows) so timeout, cancellation, or drop cleanup can
/// terminate the entire descendant tree.
pub fn configure_isolated_std_process_group(cmd: &mut std::process::Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = cmd;
    }
}

/// Apply both secret-env scrubbing and process-group isolation to a `tokio::process::Command`.
pub fn prepare_isolated_subprocess(cmd: &mut tokio::process::Command) {
    scrub_command_secrets(cmd);
    configure_isolated_process_group(cmd);
}

/// Apply both secret-env scrubbing and process-group isolation to a `std::process::Command`.
pub fn prepare_isolated_std_subprocess(cmd: &mut std::process::Command) {
    scrub_std_command_secrets(cmd);
    configure_isolated_std_process_group(cmd);
}

#[cfg(windows)]
mod windows_job {
    use std::ffi::c_void;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_SET_QUOTA: u32 = 0x0100;

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(
            lp_job_attributes: *const c_void,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn SetInformationJobObject(
            h_job: *mut c_void,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
        fn TerminateJobObject(h_job: *mut c_void, u_exit_code: u32) -> i32;
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut c_void;
        fn TerminateProcess(h_process: *mut c_void, u_exit_code: u32) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    pub(super) struct WindowsJobObject {
        handle: *mut c_void,
    }

    // SAFETY: Win32 Job Object handles are process-wide kernel handles and may be safely
    // terminated or closed from any thread in the owning process.
    unsafe impl Send for WindowsJobObject {}
    unsafe impl Sync for WindowsJobObject {}

    impl WindowsJobObject {
        pub(super) fn attach_pid(pid: u32) -> Option<Self> {
            if pid == 0 {
                return None;
            }
            unsafe {
                let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if proc_handle.is_null() {
                    return None;
                }
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    let _ = CloseHandle(proc_handle);
                    return None;
                }
                let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
                info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let set_ok = SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                );
                if set_ok == 0 {
                    let _ = CloseHandle(job);
                    let _ = CloseHandle(proc_handle);
                    return None;
                }
                let assign_ok = AssignProcessToJobObject(job, proc_handle);
                let _ = CloseHandle(proc_handle);
                if assign_ok == 0 {
                    let _ = CloseHandle(job);
                    return None;
                }
                Some(Self { handle: job })
            }
        }

        pub(super) fn terminate(&self) {
            unsafe {
                let _ = TerminateJobObject(self.handle, 1);
            }
        }
    }

    impl Drop for WindowsJobObject {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }

    pub(super) fn terminate_process_by_pid(pid: u32) {
        if pid == 0 {
            return;
        }
        unsafe {
            let proc_handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !proc_handle.is_null() {
                let _ = TerminateProcess(proc_handle, 1);
                let _ = CloseHandle(proc_handle);
            }
        }
    }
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

/// Terminate the target process on Windows (fallback when a Job Object handle is unavailable).
#[cfg(windows)]
pub fn kill_process_group(pid: u32) {
    windows_job::terminate_process_by_pid(pid);
}

#[cfg(not(any(unix, windows)))]
pub fn kill_process_group(_pid: u32) {}

/// RAII guard that terminates the child's entire process tree (Unix process group `-pgid` or
/// Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) on drop unless explicitly
/// disarmed after the child has cleanly exited.
pub struct ChildProcessGroupGuard {
    pgid: Option<u32>,
    #[cfg(windows)]
    job: Option<windows_job::WindowsJobObject>,
    active: std::sync::atomic::AtomicBool,
}

impl ChildProcessGroupGuard {
    pub fn new(pgid: Option<u32>) -> Self {
        #[cfg(windows)]
        let job = pgid.and_then(windows_job::WindowsJobObject::attach_pid);
        Self {
            pgid,
            #[cfg(windows)]
            job,
            active: std::sync::atomic::AtomicBool::new(true),
        }
    }

    pub fn kill_now(&self) {
        #[cfg(windows)]
        if let Some(ref job) = self.job {
            job.terminate();
            return;
        }
        if let Some(pid) = self.pgid {
            kill_process_group(pid);
        }
    }

    pub fn disarm(&mut self) {
        self.active.store(false, std::sync::atomic::Ordering::Release);
    }

    /// Disarm the guard through a shared reference (e.g. when wrapped in `Arc`).
    pub fn disarm_shared(&self) {
        self.active.store(false, std::sync::atomic::Ordering::Release);
    }
}

impl Drop for ChildProcessGroupGuard {
    fn drop(&mut self) {
        if self.active.load(std::sync::atomic::Ordering::Acquire) {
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
            "::ffff:0:127.0.0.1",
            "::ffff:0:169.254.169.254",
            "::ffff:0:1.1.1.1",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "ff02::1",
            "2001::1",
            "2001::ffff:7f00:1",
            "2001:2::1",
            "2001:10::1",
            "2001:20::1",
            "2001:2f:ffff::1",
            "2001:db8::1",
            "3ffe::1",
            "100::1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b:1::1",
            "2002:7f00:0001::1",
            "2002:a9fe:a9fe::1",
            "2000::5efe:127.0.0.1",
            "2000::5efe:169.254.169.254",
            "2000::0200:5efe:10.0.0.1",
            "fc00::5efe:1.1.1.1",
        ] {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(!is_global_unicast_ip(parsed), "must block {ip}");
        }

        // Allowed public IPv6
        for ip in [
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "2001:2:1::1",
            "2001:30::1",
            "::ffff:1.1.1.1",
            "2002:0101:0101::1",
            "2000::5efe:1.1.1.1",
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

    #[test]
    fn test_sanitize_and_expand_local_path_rejects_windows_unc_and_device_prefixes() {
        for bad in [
            r"\\server\share\file.hdf5",
            r"\\?\C:\file.hdf5",
            r"\\?\UNC\server\share\file.hdf5",
            r"\\.\pipe\halosight",
            r"\??\C:\Windows\System32\drivers\etc\hosts",
            "//?/C:/file.hdf5",
            "//./COM1",
        ] {
            let err = sanitize_and_expand_local_path(bad, true).unwrap_err();
            assert!(
                err.contains("Windows UNC, verbatim, or device prefixes"),
                "expected UNC/device rejection for {bad}, got: {err}"
            );
            // validate_confined_local_path must reject before canonicalize() is ever called
            let err2 = validate_confined_local_path(bad, &[], true).unwrap_err();
            assert!(
                err2.contains("Windows UNC, verbatim, or device prefixes"),
                "expected pre-canonicalize rejection for {bad}, got: {err2}"
            );
        }
    }

    #[test]
    fn test_strip_windows_verbatim_prefix_preserves_normal_and_unc_paths() {
        let normal = std::env::temp_dir().join("halosight_verbatim_check");
        assert_eq!(strip_windows_verbatim_prefix(normal.clone()), normal);

        #[cfg(windows)]
        {
            assert_eq!(
                strip_windows_verbatim_prefix(PathBuf::from(r"\\?\C:\Users\alice\data")),
                PathBuf::from(r"C:\Users\alice\data")
            );
            assert_eq!(
                strip_windows_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\file.h5")),
                PathBuf::from(r"\\?\UNC\server\share\file.h5")
            );
            assert!(is_within_allowed_roots(
                Path::new(r"C:\Users\alice\data\run1"),
                &[PathBuf::from(r"\\?\C:\Users\alice\data")]
            ));
            assert!(is_within_allowed_roots(
                Path::new(r"\\?\C:\Users\alice\data\run1"),
                &[PathBuf::from(r"C:\Users\alice\data")]
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn test_prepare_isolated_std_subprocess_scrubs_secrets_and_kills_group() {
        use std::io::Read;

        // Set a unique redacted env var in the parent process and verify
        // prepare_isolated_std_subprocess scrubs it before the child sees it.
        const TEST_SECRET_KEY: &str = "CGS_R5_STD_SECRET_TOKEN";
        assert!(crate::terminal_api::should_redact_env_key(TEST_SECRET_KEY));
        std::env::set_var(TEST_SECRET_KEY, "r5-super-secret");
        let mut cmd = std::process::Command::new("sh");
        cmd.arg("-c")
            .arg("printf '%s' \"${CGS_R5_STD_SECRET_TOKEN:-unset}\"");
        prepare_isolated_std_subprocess(&mut cmd);
        let out = cmd.output().unwrap();
        std::env::remove_var(TEST_SECRET_KEY);
        assert_eq!(String::from_utf8_lossy(&out.stdout), "unset");

        // Verify process_group(0) + ChildProcessGroupGuard terminates std::process::Child grandchild
        let mut sleep_cmd = std::process::Command::new("sh");
        sleep_cmd
            .arg("-c")
            .arg("sleep 30 & child=$!; echo $child; wait")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        prepare_isolated_std_subprocess(&mut sleep_cmd);
        let mut child = sleep_cmd.spawn().unwrap();
        let guard = ChildProcessGroupGuard::new(Some(child.id()));

        let mut stdout = child.stdout.take().unwrap();
        let mut buf = [0u8; 64];
        let n = stdout.read(&mut buf).unwrap();
        let grandchild_pid: i32 = String::from_utf8_lossy(&buf[..n])
            .trim()
            .parse()
            .expect("expected numeric grandchild pid");

        drop(guard);
        let _ = child.wait();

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
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(
            !alive,
            "grandchild pid {grandchild_pid} must be terminated when std ChildProcessGroupGuard drops"
        );
    }

    #[cfg(windows)]
    #[test]
    fn test_windows_job_object_guard_terminates_process_tree() {
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "ping -n 30 127.0.0.1 >NUL"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        prepare_isolated_std_subprocess(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let guard = ChildProcessGroupGuard::new(Some(child.id()));
        drop(guard);
        let status = child.wait().unwrap();
        assert!(
            !status.success(),
            "child must be terminated when Windows Job Object guard drops"
        );
    }

    #[test]
    fn test_is_global_unicast_ip_comprehensive_edge_cases() {
        let blocked_v4 = [
            // Unspecified / "this network" (0.0.0.0/8)
            "0.0.0.0",
            "0.255.255.255",
            // RFC1918 private
            "10.0.0.0",
            "10.255.255.255",
            "172.16.0.0",
            "172.31.255.255",
            "192.168.0.0",
            "192.168.255.255",
            // CGNAT (100.64.0.0/10, RFC 6598)
            "100.64.0.0",
            "100.64.0.1",
            "100.100.100.200",
            "100.127.255.255",
            // Loopback (127.0.0.0/8)
            "127.0.0.0",
            "127.0.0.1",
            "127.255.255.255",
            // Link-local / cloud metadata (169.254.0.0/16)
            "169.254.0.0",
            "169.254.169.254",
            "169.254.255.255",
            // IETF protocol assignments (192.0.0.0/24)
            "192.0.0.0",
            "192.0.0.255",
            // Documentation (TEST-NET-1/2/3)
            "192.0.2.0",
            "192.0.2.255",
            "198.51.100.0",
            "198.51.100.255",
            "203.0.113.0",
            "203.0.113.255",
            // Deprecated 6to4 relay anycast (192.88.99.0/24, RFC 7526)
            "192.88.99.0",
            "192.88.99.1",
            "192.88.99.255",
            // Benchmarking (198.18.0.0/15)
            "198.18.0.0",
            "198.19.255.255",
            // Multicast (224.0.0.0/4)
            "224.0.0.0",
            "239.255.255.255",
            // Reserved & broadcast (240.0.0.0/4)
            "240.0.0.0",
            "255.255.255.255",
        ];
        for ip in blocked_v4 {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(!is_global_unicast_ip(parsed), "must block IPv4 {ip}");
        }

        let allowed_v4 = [
            "1.0.0.1",
            "1.1.1.1",
            "8.8.8.8",
            "9.255.255.255",
            "11.0.0.0",
            "93.184.216.34",
            "100.63.255.255",
            "100.128.0.0",
            "126.255.255.255",
            "128.0.0.0",
            "169.253.255.255",
            "169.255.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "192.0.1.0",
            "192.0.3.0",
            "192.88.98.255",
            "192.88.100.0",
            "192.167.255.255",
            "192.169.0.0",
            "198.17.255.255",
            "198.20.0.0",
            "198.51.99.255",
            "198.51.101.0",
            "203.0.112.255",
            "203.0.114.0",
            "223.255.255.255",
        ];
        for ip in allowed_v4 {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(is_global_unicast_ip(parsed), "must allow IPv4 {ip}");
        }

        let blocked_v6 = [
            // Unspecified, loopback, multicast
            "::",
            "::1",
            "ff00::1",
            "ff02::1",
            "ff0e::1",
            // IPv4-mapped IPv6 (::ffff:0:0/96)
            "::ffff:0.0.0.0",
            "::ffff:10.0.0.1",
            "::ffff:100.64.0.1",
            "::ffff:100.127.255.254",
            "::ffff:127.0.0.1",
            "0:0:0:0:0:ffff:7f00:1",
            "::ffff:169.254.169.254",
            "::ffff:172.16.0.1",
            "::ffff:192.0.2.1",
            "::ffff:192.88.99.1",
            "::ffff:192.168.1.1",
            "::ffff:198.18.0.1",
            "::ffff:198.51.100.1",
            "::ffff:203.0.113.1",
            "::ffff:224.0.0.1",
            "::ffff:240.0.0.1",
            "::ffff:255.255.255.255",
            // Deprecated IPv4-compatible (::/96) and SIIT (::ffff:0:0:0/96)
            "::127.0.0.1",
            "::1.1.1.1",
            "::ffff:0:127.0.0.1",
            "::ffff:0:1.1.1.1",
            // NAT64 well-known (64:ff9b::/96) & local-use (64:ff9b:1::/48) & non-/96
            "64:ff9b::0.0.0.0",
            "64:ff9b::10.0.0.1",
            "64:ff9b::100.64.0.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b::172.16.0.1",
            "64:ff9b::192.0.2.1",
            "64:ff9b::192.88.99.1",
            "64:ff9b::192.168.1.1",
            "64:ff9b::198.51.100.1",
            "64:ff9b::203.0.113.1",
            "64:ff9b::224.0.0.1",
            "64:ff9b::255.255.255.255",
            "64:ff9b:1::1",
            "64:ff9b:0:1::1",
            // 6to4 (2002::/16) with non-global v4 or embedded non-global ISATAP IID
            "2002:0000:0000::1",
            "2002:0a00:0001::1",
            "2002:6440:0001::1",
            "2002:7f00:0001::1",
            "2002:a9fe:a9fe::1",
            "2002:ac10:0001::1",
            "2002:c000:0201::1",
            "2002:c058:6301::1",
            "2002:c0a8:0101::1",
            "2002:e000:0001::1",
            "2002:f000:0001::1",
            "2002:0101:0101:0:0000:5efe:127.0.0.1",
            "2002:0101:0101:0:0200:5efe:169.254.169.254",
            // Teredo (2001::/32), benchmarking, ORCHID/v2, documentation (RFC 3849 + RFC 9637), 6bone
            "2001::",
            "2001::1",
            "2001:0:ffff:ffff:ffff:ffff:ffff:ffff",
            "2001:2::1",
            "2001:10::1",
            "2001:1f:ffff::1",
            "2001:20::1",
            "2001:2f:ffff::1",
            "2001:db8::1",
            "2001:db8:ffff::1",
            "3fff::1",
            "3fff:0fff:ffff::1",
            "3ffe::1",
            // ISATAP with non-global embedded IPv4
            "2000::0000:5efe:100.64.0.1",
            "2000::0200:5efe:169.254.169.254",
            "2000::0300:5efe:127.0.0.1",
            // Non-2000::/3 reserved/local/special ranges (including ULA, link-local, site-local, discard, SRv6)
            "100::1",
            "100:0:0:1::1",
            "0064:ff9a::1",
            "1000::1",
            "4000::1",
            "5f00::1",
            "8000::1",
            "fc00::1",
            "fdff:ffff::1",
            "fe00::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "feff::1",
        ];
        for ip in blocked_v6 {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(!is_global_unicast_ip(parsed), "must block IPv6 {ip}");
        }

        let allowed_v6 = [
            "2606:4700:4700::1111",
            "2001:4860:4860::8888",
            "2001:2:1::1",
            "2001:30::1",
            "3fff:1000::1",
            "::ffff:1.1.1.1",
            "::ffff:93.184.216.34",
            "::ffff:100.63.255.255",
            "::ffff:100.128.0.1",
            "64:ff9b::1.1.1.1",
            "64:ff9b::8.8.8.8",
            "2002:0101:0101::1",
            "2002:0808:0808::1",
            "2000::5efe:1.1.1.1",
        ];
        for ip in allowed_v6 {
            let parsed: IpAddr = ip.parse().unwrap();
            assert!(is_global_unicast_ip(parsed), "must allow IPv6 {ip}");
        }
    }

    #[test]
    fn test_filter_global_socket_addrs_mixed_and_blocked() {
        let addr = |ip: &str| SocketAddr::new(ip.parse().unwrap(), 443);

        // Mixed response drops all non-global records and preserves only public ones
        let mixed = filter_global_socket_addrs(
            "mixed.example",
            [
                addr("127.0.0.1"),
                addr("100.64.0.1"),
                addr("::ffff:169.254.169.254"),
                addr("64:ff9b::10.0.0.1"),
                addr("2002:7f00:0001::1"),
                addr("1.1.1.1"),
                addr("64:ff9b::8.8.8.8"),
            ],
        )
        .expect("public records in mixed DNS response must remain allowed");
        assert_eq!(mixed, vec![addr("1.1.1.1"), addr("64:ff9b::8.8.8.8")]);

        // All-blocked and empty responses fail closed with PermissionDenied
        for set in [
            vec![],
            vec![addr("127.0.0.1"), addr("::1")],
            vec![addr("::ffff:100.64.0.1"), addr("64:ff9b::169.254.169.254")],
            vec![addr("2002:a9fe:a9fe::1"), addr("2001:db8::1")],
        ] {
            let err = filter_global_socket_addrs("blocked.example", set).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
        }
    }

    #[test]
    fn test_is_sensitive_home_path_for_home_and_prefix_collision() {
        let base = std::env::temp_dir().join("cgs-sec-home-check");
        let home = base.join("alice");
        let sibling = base.join("alice2");

        // Sensitive entries under home
        assert!(is_sensitive_home_path_for_home(&home.join(".ssh"), &home));
        assert!(is_sensitive_home_path_for_home(
            &home.join(".ssh").join("id_rsa"),
            &home
        ));
        assert!(is_sensitive_home_path_for_home(
            &home.join(".aws").join("credentials"),
            &home
        ));
        assert!(is_sensitive_home_path_for_home(
            &home.join(".config").join("gcloud").join("application_default_credentials.json"),
            &home
        ));
        assert!(is_sensitive_home_path_for_home(&home.join(".netrc"), &home));

        // Non-sensitive entries under home and prefix-collision sibling home
        assert!(!is_sensitive_home_path_for_home(&home, &home));
        assert!(!is_sensitive_home_path_for_home(
            &home.join("data").join("ok.csv"),
            &home
        ));
        assert!(!is_sensitive_home_path_for_home(
            &home.join(".config").join("halosight").join("prefs.json"),
            &home
        ));
        assert!(!is_sensitive_home_path_for_home(
            &sibling.join(".ssh").join("id_rsa"),
            &home
        ));
    }

    #[cfg(unix)]
    #[test]
    fn test_path_confinement_edge_cases_traversal_nul_prefix_collision_and_symlinks() {
        let base = crate::test_temp::unique_test_dir("cgs-sec-edge-base");
        let root = base.join("root");
        let root_sibling = base.join("root2");
        let root_alias = base.join("root_alias");
        let sub = root.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&root_sibling).unwrap();

        let ok_file = root.join("ok.csv");
        let nested_file = sub.join("data.csv");
        let dash_file = root.join("-flag.csv");
        let sibling_file = root_sibling.join("secret.csv");
        std::fs::write(&ok_file, "a,b\n1,2\n").unwrap();
        std::fs::write(&nested_file, "x,y\n3,4\n").unwrap();
        std::fs::write(&dash_file, "bad\n").unwrap();
        std::fs::write(&sibling_file, "sibling-secret\n").unwrap();

        // Symlinks: valid in-root, symlinked root alias, dash target, sibling prefix collision,
        // multi-hop chain, broken external symlink, and symlink loop.
        let valid_link = root.join("link_ok.csv");
        let dash_link = root.join("safe_name.csv");
        let sibling_link = root.join("to_root2.csv");
        let hop1_link = root.join("hop1.csv");
        let hop2_link = root.join("hop2.csv");
        let broken_link = root.join("broken.csv");
        let loop_a = root.join("loop_a.csv");
        let loop_b = root.join("loop_b.csv");

        std::os::unix::fs::symlink(&nested_file, &valid_link).unwrap();
        std::os::unix::fs::symlink(&root, &root_alias).unwrap();
        std::os::unix::fs::symlink(&dash_file, &dash_link).unwrap();
        std::os::unix::fs::symlink(&sibling_file, &sibling_link).unwrap();
        std::os::unix::fs::symlink(&sibling_file, &hop2_link).unwrap();
        std::os::unix::fs::symlink(&hop2_link, &hop1_link).unwrap();
        std::os::unix::fs::symlink(root_sibling.join("missing.csv"), &broken_link).unwrap();
        std::os::unix::fs::symlink(&loop_b, &loop_a).unwrap();
        std::os::unix::fs::symlink(&loop_a, &loop_b).unwrap();

        let canon_root = std::fs::canonicalize(&root).unwrap();
        let canon_sibling = std::fs::canonicalize(&root_sibling).unwrap();
        let roots = vec![canon_root.clone()];

        // Empty allowed_roots fails closed; empty root entry never matches relative paths
        assert!(!is_within_allowed_roots(&canon_root, &[]));
        assert!(!is_within_allowed_roots(Path::new("rel/ok.csv"), &[PathBuf::new()]));

        // Prefix-collision rejection (/.../root2 vs /.../root)
        assert!(!is_within_allowed_roots(&canon_sibling, &roots));
        assert!(!is_within_allowed_roots(&canon_sibling.join("secret.csv"), &roots));
        assert!(validate_confined_local_path(&sibling_file.to_string_lossy(), &roots, true).is_err());
        assert!(validate_confined_local_path(&canon_sibling.to_string_lossy(), &roots, true).is_err());
        assert!(validate_confined_local_path(&sibling_link.to_string_lossy(), &roots, true).is_err());

        // Valid confined paths (direct, nested, `.` segment, in-root symlink, symlinked root alias)
        assert!(validate_confined_local_path(&ok_file.to_string_lossy(), &roots, true).is_ok());
        assert!(validate_confined_local_path(&nested_file.to_string_lossy(), &roots, true).is_ok());
        assert!(validate_confined_local_path(
            &format!("{}/./ok.csv", canon_root.display()),
            &roots,
            true
        )
        .is_ok());
        assert!(validate_confined_local_path(&valid_link.to_string_lossy(), &roots, true).is_ok());
        assert!(validate_confined_local_path(
            &root_alias.join("ok.csv").to_string_lossy(),
            &roots,
            true
        )
        .is_ok());

        // Traversal, NUL bytes, whitespace, leading dash (direct & symlink target)
        for bad in [
            "",
            "   ",
            "\0ok.csv",
            "ok\0.csv",
            "ok.csv\0",
            "../ok.csv",
            "~/../etc/passwd",
            "-flag.csv",
            " -flag.csv",
        ] {
            assert!(
                validate_confined_local_path(bad, &roots, true).is_err(),
                "must reject {bad:?}"
            );
        }
        assert!(validate_confined_local_path(
            &format!("{}/sub/../ok.csv", canon_root.display()),
            &roots,
            true
        )
        .is_err());
        assert!(validate_confined_local_path(
            &format!("{}/..", canon_root.display()),
            &roots,
            true
        )
        .is_err());
        assert!(validate_confined_local_path(&dash_link.to_string_lossy(), &roots, true).is_err());

        // Multi-hop escaping symlink chain redacts target dir name
        let hop_err =
            validate_confined_local_path(&hop1_link.to_string_lossy(), &roots, true).unwrap_err();
        assert!(hop_err.contains("outside allowed data roots"), "unexpected err: {hop_err}");
        assert!(!hop_err.contains("root2"), "must not leak symlink target dir: {hop_err}");

        // Broken symlink & symlink loop
        assert!(validate_confined_local_path(&broken_link.to_string_lossy(), &roots, true).is_err());
        assert!(validate_confined_local_path(&loop_a.to_string_lossy(), &roots, true).is_err());

        // confine_amr_targets accepts clean in-root dir and rejects escaping/broken symlinks
        let amr_ok = root.join("amr_ok");
        std::fs::create_dir_all(&amr_ok).unwrap();
        std::fs::write(amr_ok.join("info_00001.txt"), "ok").unwrap();
        assert!(confine_amr_targets(&amr_ok, &roots).is_ok());

        let amr_escape = root.join("amr_escape");
        std::fs::create_dir_all(&amr_escape).unwrap();
        std::os::unix::fs::symlink(&sibling_file, amr_escape.join("amr_00001.out")).unwrap();
        assert!(confine_amr_targets(&amr_escape, &roots).is_err());

        let amr_broken = root.join("amr_broken");
        std::fs::create_dir_all(&amr_broken).unwrap();
        std::os::unix::fs::symlink(root_sibling.join("gone"), amr_broken.join("hydro_00001.out"))
            .unwrap();
        assert!(confine_amr_targets(&amr_broken, &roots).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_fs_routes_reject_percent_encoded_traversal_and_nul() {
        use crate::{build_router, AppState};
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("cgs-sec-encoded");
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        for uri in [
            "/api/fs/list?dir=..%2F..%2Fetc",
            "/api/fs/list?dir=%2e%2e%2fetc",
            "/api/fs/list?dir=%2ftmp%00",
            "/api/fs/read?path=..%2F..%2Fetc%2Fpasswd.csv",
            "/api/fs/read?path=%2e%2e%2fetc%2Fpasswd.csv",
            "/api/fs/read?path=%2ftmp%2fok.csv%00.csv",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "{uri} must be rejected with 400 Bad Request"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
