//! Unified 4-Scale Hugging Face Atlas Registry (ISM, CGM, ICM, IGM) + Local Disk Cache.
//!
//! Indexes all 4 public portals:
//! - **ISM**: 6 regimes (`31 AU -- 1 kpc`)
//! - **CGM**: 507 galaxies (`12 pc -- 400 kpc`)
//! - **ICM**: 382 clusters (`15 kpc -- 4 Mpc`)
//! - **IGM**: 6 whole-box volumes (`25 kpc -- 303 Mpc`)

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime};

/// Default disk cache byte quota (`4096` MB = 4 GiB), overridable via `CGS_CACHE_MAX_MB`.
pub const DEFAULT_DISK_CACHE_MAX_MB: u64 = 4096;
/// Default TTL for mutable catalog/metadata JSON files on disk (24 hours).
pub const DEFAULT_DISK_CACHE_JSON_TTL: Duration = Duration::from_secs(24 * 3600);
/// Default TTL for immutable binary cube/spectrum payloads on disk (30 days).
pub const DEFAULT_DISK_CACHE_BINARY_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
/// Minimum interval between automatic throttled disk-quota prune sweeps (10 minutes).
pub const DEFAULT_DISK_CACHE_PRUNE_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// Explicit allowlist of cache-only subdirectories under `DiskCache::root()`.
///
/// Persistent user and job state that shares `cache_dir` (such as `remote_profiles.json`,
/// `backends_modes.json`, `cgs_backends_probe.py`, `orchestrator_dags.json`, `slurm_jobs/`,
/// `labs/`, and `worker_runtime/`) is never pruned, cleared, or evicted.
pub const DISK_CACHE_SUBDIRS: &[&str] = &[
    "hf",
    "ism",
    "cgm",
    "icm",
    "igm",
    "portals-fallback",
    "derived",
    "snapcache",
    "tng",
    "tng-spectra",
    "obs_archive",
    "tap",
    "zoom_multifile",
];

/// Subdirectories directly owned and pruned by [`DiskCache`] (excluding `"derived"` and
/// `"snapcache"`, which are managed by their own [`crate::derived_cache::DerivedDiskCache`]
/// instances with independent LRU maps and budgets).
pub const DISK_CACHE_OWNED_SUBDIRS: &[&str] = &[
    "hf",
    "ism",
    "cgm",
    "icm",
    "igm",
    "portals-fallback",
    "tng",
    "tng-spectra",
    "obs_archive",
    "tap",
    "zoom_multifile",
];

static DISK_CACHE_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum AtlasScale {
    Ism,
    Cgm,
    Icm,
    Igm,
}

impl AtlasScale {
    pub fn from_slug(s: &str) -> Option<Self> {
        // Zero-allocation ASCII case-insensitive match (no `to_ascii_lowercase` String).
        const SLUGS: [(&str, AtlasScale); 8] = [
            ("ism", AtlasScale::Ism),
            ("multiphase-ism", AtlasScale::Ism),
            ("cgm", AtlasScale::Cgm),
            ("cgm-atlas", AtlasScale::Cgm),
            ("icm", AtlasScale::Icm),
            ("icm-atlas", AtlasScale::Icm),
            ("igm", AtlasScale::Igm),
            ("igm-atlas", AtlasScale::Igm),
        ];
        let trimmed = s.trim();
        SLUGS
            .iter()
            .find(|(slug, _)| trimmed.eq_ignore_ascii_case(slug))
            .map(|&(_, scale)| scale)
    }

    pub fn slug(self) -> &'static str {
        match self {
            Self::Ism => "ism",
            Self::Cgm => "cgm",
            Self::Icm => "icm",
            Self::Igm => "igm",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AtlasEntry {
    pub scale: AtlasScale,
    pub slug: String,
    pub title: String,
    pub object_count: usize,
    pub object_label: String,
    pub spatial_range: String,
    pub min_scale_kpc: f64,
    pub max_scale_kpc: f64,
    #[serde(default)]
    pub default_object_id: String,
    pub hf_repo_id: String,
    pub hf_base_url: String,
    #[serde(default)]
    pub hf_shard_repos: Vec<String>,
    pub portal_url: String,
    pub simulations: Vec<String>,
}

/// Unified 4-scale catalog registry spanning 12 orders of magnitude in cosmic gas scale (31 AU – 303 Mpc).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AtlasRegistry {
    pub atlases: Vec<AtlasEntry>,
}

impl Default for AtlasRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl AtlasRegistry {
    pub fn new() -> Self {
        Self {
            atlases: vec![
                AtlasEntry {
                    scale: AtlasScale::Ism,
                    slug: "ism".into(),
                    title: "Multiphase ISM Atlas".into(),
                    object_count: 6,
                    object_label: "ISM regimes".into(),
                    spatial_range: "31 AU – 1 kpc".into(),
                    min_scale_kpc: 1.5e-7,
                    max_scale_kpc: 1.0,
                    default_object_id: "RTML_50pc".into(),
                    hf_repo_id: "tanmay-starslab/ism-atlas-3d".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/ism-atlas-3d/resolve/main".into(),
                    hf_shard_repos: vec!["tanmay-starslab/ism-atlas-3d".into()],
                    portal_url: "https://ism.tanmaysingh.uk/".into(),
                    simulations: vec![
                        "RTML-Athena++".into(),
                        "Gronke-Oh / Cholla Cloud Crushing".into(),
                        "McCourt-Gronke Thermal Instability Mist".into(),
                        "STARFORGE / SILCC GMC & H II Bubble".into(),
                        "TIGRESS / PRFM Clustered-SN Superbubble".into(),
                        "TIGRESS-ISM".into(),
                    ],
                },
                AtlasEntry {
                    scale: AtlasScale::Cgm,
                    slug: "cgm".into(),
                    title: "Circumgalactic Medium (CGM) Atlas".into(),
                    object_count: 507,
                    object_label: "galaxies".into(),
                    spatial_range: "12 pc – 400 kpc".into(),
                    min_scale_kpc: 0.012,
                    max_scale_kpc: 400.0,
                    default_object_id: "488530".into(),
                    hf_repo_id: "tanmay-starslab/tng50-sub488530-viz".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main".into(),
                    hf_shard_repos: vec![
                        "tanmay-starslab/tng50-sub488530-viz".into(),
                        "tanmay-starslab/tng50-mwm31-web-0".into(),
                        "tanmay-starslab/tng50-mwm31-web-1".into(),
                        "tanmay-starslab/tng50-mwm31-web-2".into(),
                        "tanmay-starslab/tng50-mwm31-web-3".into(),
                        "tanmay-starslab/fire2-core-web-0".into(),
                        "tanmay-starslab/fire2-core-web-1".into(),
                        "tanmay-starslab/fire2-core-web-2".into(),
                        "tanmay-starslab/fire2-core-web-3".into(),
                        "tanmay-starslab/auriga-z0-web-0".into(),
                        "tanmay-starslab/simba-z0-web-0".into(),
                        "tanmay-starslab/tng-illustris-z0-web-0".into(),
                        "tanmay-starslab/public-sims-web-0".into(),
                    ],
                    portal_url: "https://galaxies.tanmaysingh.uk/".into(),
                    simulations: vec![
                        "TNG50-1".into(),
                        "TNG100-1".into(),
                        "TNG300-1".into(),
                        "Illustris-1".into(),
                        "FIRE-2".into(),
                        "Auriga".into(),
                        "SIMBA-100".into(),
                        "SIMBA-25".into(),
                        "AGORA-AREPO".into(),
                        "CAMELS-Astrid".into(),
                        "CAMELS-CROCODILE".into(),
                        "CAMELS-GZ28".into(),
                        "CAMELS-IllustrisTNG".into(),
                        "CAMELS-SIMBA".into(),
                        "CAMELS-Swift-EAGLE".into(),
                    ],
                },
                AtlasEntry {
                    scale: AtlasScale::Icm,
                    slug: "icm".into(),
                    title: "Intracluster Medium (ICM) Atlas".into(),
                    object_count: 382,
                    object_label: "galaxy clusters".into(),
                    spatial_range: "15 kpc – 4 Mpc".into(),
                    min_scale_kpc: 15.0,
                    max_scale_kpc: 4_000.0,
                    default_object_id: "tngc_h14258311".into(),
                    hf_repo_id: "tanmay-starslab/icm-atlas-web-0".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main".into(),
                    hf_shard_repos: vec![
                        "tanmay-starslab/icm-atlas-web-0".into(),
                        "tanmay-starslab/icm-atlas-web-1".into(),
                        "tanmay-starslab/icm-atlas-3d-0".into(),
                        "tanmay-starslab/icm-atlas-3d-1".into(),
                        "tanmay-starslab/icm-cells-0".into(),
                        "tanmay-starslab/tng-illustris-z0-web-0".into(),
                    ],
                    portal_url: "https://icm.tanmaysingh.uk/".into(),
                    simulations: vec![
                        "TNG-Cluster".into(),
                        "TNG300-1".into(),
                        "SIMBA-100".into(),
                    ],
                },
                AtlasEntry {
                    scale: AtlasScale::Igm,
                    slug: "igm".into(),
                    title: "Intergalactic Medium (IGM) Atlas".into(),
                    object_count: 6,
                    object_label: "whole-box volumes".into(),
                    spatial_range: "25 kpc – 303 Mpc".into(),
                    min_scale_kpc: 25.0,
                    max_scale_kpc: 303_000.0,
                    default_object_id: "simba100_cosmic_web".into(),
                    hf_repo_id: "tanmay-starslab/igm-atlas-data".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/igm-atlas-data/resolve/main".into(),
                    hf_shard_repos: vec!["tanmay-starslab/igm-atlas-data".into()],
                    portal_url: "https://igm.tanmaysingh.uk/".into(),
                    simulations: vec![
                        "SIMBA-100".into(),
                        "CAMELS-IllustrisTNG-L50n512".into(),
                        "TNG50-1".into(),
                        "TNG100-1".into(),
                        "TNG300-1".into(),
                        "Illustris-1".into(),
                    ],
                },
            ],
        }
    }

    pub fn get(&self, scale: AtlasScale) -> Option<&AtlasEntry> {
        self.atlases.iter().find(|a| a.scale == scale)
    }

    /// Resolve a proxy path like `cgm/catalog.json` or `icm/volumes/cluster_0.bin`
    /// into `(AtlasEntry, relative_subpath, upstream_hf_url)`.
    pub fn resolve_hf_url(&self, proxy_path: &str) -> Option<(&AtlasEntry, String, String)> {
        let trimmed = proxy_path.trim_start_matches('/');
        let mut parts = trimmed.splitn(2, '/');
        let scale_slug = parts.next()?;
        let rel = parts.next()?.trim_start_matches('/');
        if !is_safe_rel_path(rel) {
            return None;
        }
        let scale = AtlasScale::from_slug(scale_slug)?;
        let entry = self.get(scale)?;
        let url = format!("{}/{}", entry.hf_base_url, rel);
        Some((entry, rel.to_string(), url))
    }
}

/// Freshness status for a local disk cache entry relative to its file-type TTL.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiskCacheEntryStatus {
    Fresh,
    Stale,
}

/// Payload + freshness classification returned by checked disk cache reads.
#[derive(Debug, Clone)]
pub struct DiskCacheRead {
    pub bytes: Vec<u8>,
    pub status: DiskCacheEntryStatus,
}

/// Summary metrics emitted by a disk cache prune sweep.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DiskPruneReport {
    pub expired_removed: u64,
    pub lru_removed: u64,
    pub bytes_freed: u64,
    pub remaining_bytes: u64,
}

fn is_safe_rel_path(rel_path: &str) -> bool {
    if rel_path.is_empty() || rel_path.contains(['\\', '\0']) {
        return false;
    }
    let mut pushed_normal = false;
    for comp in Path::new(rel_path).components() {
        match comp {
            Component::Normal(seg) => {
                if seg.is_empty() {
                    return false;
                }
                pushed_normal = true;
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    pushed_normal
}

fn default_max_bytes_from_env() -> u64 {
    std::env::var("CGS_CACHE_MAX_MB")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&mb| mb > 0)
        .unwrap_or(DEFAULT_DISK_CACHE_MAX_MB)
        .saturating_mul(1024 * 1024)
}

pub const ORPHAN_TMP_MAX_AGE: Duration = Duration::from_secs(3600);

pub fn is_temp_cache_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| {
            name.ends_with(".tmp")
                || name.ends_with(".cgs-tmp")
                || name.ends_with(".part")
                || name.ends_with(".part.meta")
        })
}

pub fn is_cache_meta_sidecar(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with('.') && name.ends_with(".cgs-meta.json"))
}

pub fn cache_meta_sidecar_path(path: &Path) -> Option<PathBuf> {
    if is_temp_cache_file(path) || is_cache_meta_sidecar(path) {
        return None;
    }
    let file_name = path.file_name()?.to_str()?;
    Some(path.with_file_name(format!(".{file_name}.cgs-meta.json")))
}

fn sidecar_owner_path(sidecar: &Path) -> Option<PathBuf> {
    let name = sidecar.file_name()?.to_str()?;
    let stripped = name.strip_prefix('.')?.strip_suffix(".cgs-meta.json")?;
    if stripped.is_empty() {
        return None;
    }
    Some(sidecar.with_file_name(stripped))
}

fn validate_walkable_cache_root(cache_root: &Path) -> Option<PathBuf> {
    if !cache_root.is_dir() {
        return None;
    }
    let root_meta = fs::symlink_metadata(cache_root).ok()?;
    if root_meta.file_type().is_symlink() {
        return None;
    }
    let canonical_root = fs::canonicalize(cache_root).ok()?;
    if canonical_root.parent().is_none() || canonical_root.components().count() < 2 {
        return None;
    }
    Some(canonical_root)
}

/// Canonicalize the deepest existing ancestor of `path` and re-attach any non-existent
/// trailing components (stripping `.` components). Ensures consistent path equality across
/// relative roots, symlinked parent directories, and canonicalized paths passed from callers.
fn canonicalize_best_effort(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };

    let mut cleaned = PathBuf::new();
    for comp in abs.components() {
        if comp != Component::CurDir {
            cleaned.push(comp.as_os_str());
        }
    }

    if let Ok(canon) = fs::canonicalize(&cleaned) {
        return canon;
    }

    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = cleaned.as_path();
    while let Some(parent) = cur.parent() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(mut canon) = fs::canonicalize(parent) {
            for seg in tail.into_iter().rev() {
                canon.push(seg);
            }
            return canon;
        }
        cur = parent;
    }
    cleaned
}

/// Returns `true` when an `io::Error` during `create_dir_all` / `open` / `rename` can be caused
/// by a concurrent `rmdir` removing an empty ancestor directory.
fn is_retryable_concurrent_dir_race(err: &io::Error) -> bool {
    if err.kind() == io::ErrorKind::NotFound {
        return true;
    }
    // On macOS APFS/XNU, concurrent `rmdir` of an ancestor directory during `mkdir`,
    // `open(O_CREAT)`, or `rename` can surface `EINVAL` (errno 22) when the parent
    // directory vnode is unlinked mid-operation. Only match genuine OS `EINVAL`
    // (never custom `InvalidInput` errors from path validation).
    #[cfg(target_os = "macos")]
    if err.raw_os_error() == Some(libc::EINVAL) {
        return true;
    }
    // On Windows, concurrent directory removal / handle teardown can transiently
    // surface `ERROR_ACCESS_DENIED` (5) or `ERROR_DELETE_PENDING` (303).
    #[cfg(windows)]
    if matches!(err.raw_os_error(), Some(5 | 303)) {
        return true;
    }
    false
}

fn backoff_dir_race_retry(attempt: usize) {
    if attempt < 4 {
        std::thread::yield_now();
    } else {
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// RAII guard pinning a cache path against concurrent TTL/LRU pruning until dropped.
pub struct DiskCachePinGuard {
    pinned: Arc<Mutex<HashMap<PathBuf, usize>>>,
    path: PathBuf,
}

impl Drop for DiskCachePinGuard {
    fn drop(&mut self) {
        let mut map = self
            .pinned
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(count) = map.get_mut(&self.path) {
            if *count <= 1 {
                map.remove(&self.path);
            } else {
                *count -= 1;
            }
        }
    }
}

/// Local disk cache for Hugging Face atlas artifacts with path-traversal protection,
/// atomic `tmp + rename` writes, separate mutable-JSON vs. binary TTLs, and a throttled
/// LRU byte-quota pruner (`CGS_CACHE_MAX_MB`, default 4096 MB).
#[derive(Debug, Clone)]
pub struct DiskCache {
    root: PathBuf,
    max_bytes: Arc<AtomicU64>,
    json_ttl: Duration,
    binary_ttl: Duration,
    prune_interval: Duration,
    last_prune: Arc<Mutex<Option<Instant>>>,
    bytes_written_since_prune: Arc<AtomicU64>,
    evictions: Arc<AtomicU64>,
    pinned: Arc<Mutex<HashMap<PathBuf, usize>>>,
}

impl DiskCache {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            max_bytes: Arc::new(AtomicU64::new(default_max_bytes_from_env())),
            json_ttl: DEFAULT_DISK_CACHE_JSON_TTL,
            binary_ttl: DEFAULT_DISK_CACHE_BINARY_TTL,
            prune_interval: DEFAULT_DISK_CACHE_PRUNE_INTERVAL,
            last_prune: Arc::new(Mutex::new(None)),
            bytes_written_since_prune: Arc::new(AtomicU64::new(0)),
            evictions: Arc::new(AtomicU64::new(0)),
            pinned: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Record incremental bytes written into the disk cache since the last prune sweep.
    ///
    /// When cumulative written bytes reach `max_bytes / 8`, [`Self::prune_if_due_excluding`]
    /// bypasses `prune_interval` so burst downloads cannot grow disk usage arbitrarily.
    pub fn record_bytes_written(&self, bytes: u64) {
        self.bytes_written_since_prune
            .fetch_add(bytes, Ordering::Relaxed);
    }

    fn normalize_cache_key(&self, path: &Path) -> PathBuf {
        if let Ok(rel) = path.strip_prefix(&self.root) {
            let mut out = canonicalize_best_effort(&self.root);
            for comp in rel.components() {
                if comp != Component::CurDir {
                    out.push(comp.as_os_str());
                }
            }
            return out;
        }
        canonicalize_best_effort(path)
    }

    fn has_symlink_component_under_root(&self, path: &Path) -> bool {
        let (mut cur, rel): (PathBuf, PathBuf) = if let Ok(r) = path.strip_prefix(&self.root) {
            (self.root.clone(), r.to_path_buf())
        } else {
            let canon_root = canonicalize_best_effort(&self.root);
            match path.strip_prefix(&canon_root) {
                Ok(r) => (canon_root, r.to_path_buf()),
                // Fail closed: any path outside `self.root` / `canon_root` must be refused.
                Err(_) => return true,
            }
        };
        for comp in rel.components() {
            match comp {
                Component::Normal(seg) => {
                    cur.push(seg);
                    if let Ok(meta) = fs::symlink_metadata(&cur) {
                        if meta.file_type().is_symlink() {
                            return true;
                        }
                    }
                }
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => return true,
            }
        }
        false
    }

    /// Pin `path` so concurrent TTL/LRU prune sweeps will not delete it until the returned
    /// guard is dropped.
    pub fn pin_path(&self, path: &Path) -> DiskCachePinGuard {
        let key = self.normalize_cache_key(path);
        let mut map = self
            .pinned
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *map.entry(key.clone()).or_insert(0) += 1;
        DiskCachePinGuard {
            pinned: Arc::clone(&self.pinned),
            path: key,
        }
    }

    pub fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = Arc::new(AtomicU64::new(max_bytes));
        self
    }

    pub fn with_ttls(mut self, json_ttl: Duration, binary_ttl: Duration) -> Self {
        self.json_ttl = json_ttl;
        self.binary_ttl = binary_ttl;
        self
    }

    pub fn with_prune_interval(mut self, interval: Duration) -> Self {
        self.prune_interval = interval;
        self
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn max_bytes(&self) -> u64 {
        self.max_bytes.load(Ordering::Relaxed)
    }

    pub fn set_max_bytes(&self, max_bytes: u64) {
        self.max_bytes.store(max_bytes, Ordering::Relaxed);
    }

    pub fn evictions(&self) -> u64 {
        self.evictions.load(Ordering::Relaxed)
    }

    fn snapshot_pinned_paths(&self, canonical_root: Option<&Path>) -> Option<HashSet<PathBuf>> {
        let map = self
            .pinned
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if map.is_empty() {
            return None;
        }
        let mut set = HashSet::with_capacity(map.len() * 2);
        for p in map.keys() {
            set.insert(p.clone());
            if let Some(canon_root) = canonical_root {
                if let Ok(rel) = p.strip_prefix(&self.root) {
                    set.insert(canon_root.join(rel));
                } else if let Ok(rel) = p.strip_prefix(canon_root) {
                    set.insert(self.root.join(rel));
                }
            }
        }
        Some(set)
    }

    pub fn json_ttl(&self) -> Duration {
        self.json_ttl
    }

    pub fn binary_ttl(&self) -> Duration {
        self.binary_ttl
    }

    /// Returns `true` for mutable catalog/metadata JSON files that carry a shorter TTL
    /// than immutable binary cubes or spectra.
    pub fn is_mutable_json_path(path: &Path) -> bool {
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    }

    /// Effective TTL for `path`: mutable `.json` uses `json_ttl`, immutable binaries use `binary_ttl`.
    pub fn ttl_for_path(&self, path: &Path) -> Duration {
        if Self::is_mutable_json_path(path) {
            self.json_ttl
        } else {
            self.binary_ttl
        }
    }

    /// Compute a safe cache file path under `self.root` for `(scale, rel_path)`.
    pub fn safe_path(&self, scale: AtlasScale, rel_path: &str) -> Option<PathBuf> {
        if !is_safe_rel_path(rel_path) {
            return None;
        }
        let mut out = self.root.join(scale.slug());
        for comp in Path::new(rel_path).components() {
            if let Component::Normal(seg) = comp {
                out.push(seg);
            }
        }
        Some(out)
    }

    /// Read any cached file under `path` along with its `Fresh` / `Stale` TTL classification.
    ///
    /// Pins `path` against concurrent pruning, refuses symlinks (via `symlink_metadata` and
    /// `O_NOFOLLOW` on Unix), and reads both metadata and bytes from the single opened file
    /// descriptor to eliminate metadata/read TOCTOU races.
    pub fn read_path_checked(&self, path: &Path) -> Option<DiskCacheRead> {
        let _pin = self.pin_path(path);
        if self.has_symlink_component_under_root(path) {
            return None;
        }
        let pre_meta = fs::symlink_metadata(path).ok()?;
        if pre_meta.file_type().is_symlink() || !pre_meta.is_file() {
            return None;
        }
        let mut opts = OpenOptions::new();
        opts.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW);
        }
        let mut file = opts.open(path).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.is_file() {
            return None;
        }
        let mut bytes = Vec::with_capacity(meta.len().min(64 * 1024 * 1024) as usize);
        file.read_to_end(&mut bytes).ok()?;
        let ttl = self.ttl_for_path(path);
        let age = meta
            .modified()
            .ok()
            .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
            .unwrap_or(Duration::ZERO);
        let status = if age <= ttl {
            DiskCacheEntryStatus::Fresh
        } else {
            DiskCacheEntryStatus::Stale
        };
        Some(DiskCacheRead { bytes, status })
    }

    /// Read a scaled atlas cache entry along with its `Fresh` / `Stale` TTL classification.
    pub fn read_cached_checked(&self, scale: AtlasScale, rel_path: &str) -> Option<DiskCacheRead> {
        let path = self.safe_path(scale, rel_path)?;
        self.read_path_checked(&path)
    }

    pub fn read_cached(&self, scale: AtlasScale, rel_path: &str) -> Option<Vec<u8>> {
        self.read_cached_checked(scale, rel_path).map(|r| r.bytes)
    }

    /// Atomically write `bytes` to `path` via a unique sibling temp file (`<name>.<pid>.<counter>.tmp`)
    /// + `fs::rename`, then trigger a throttled LRU byte-quota prune sweep.
    pub fn write_path_atomic(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        let _pin = self.pin_path(path);
        if self.has_symlink_component_under_root(path) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Refusing symlink in DiskCache write path",
            ));
        }
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Refusing symlink at DiskCache destination",
                ));
            }
        }

        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("cache");

        // Retry parent creation + temp-file write/rename on transient concurrent-rmdir errors
        // (POSIX `ENOENT`, macOS APFS `EINVAL` on an unlinked parent vnode, Windows delete-pending)
        // to survive concurrent prune sweeps (including across separate DiskCache instances).
        const MAX_WRITE_ATTEMPTS: usize = 16;
        let mut last_err: Option<io::Error> = None;
        for attempt in 0..MAX_WRITE_ATTEMPTS {
            if let Some(parent) = path.parent() {
                if let Err(err) = fs::create_dir_all(parent) {
                    if is_retryable_concurrent_dir_race(&err) && attempt + 1 < MAX_WRITE_ATTEMPTS {
                        last_err = Some(err);
                        backoff_dir_race_retry(attempt);
                        continue;
                    }
                    return Err(err);
                }
            }
            let seq = DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let tmp_name = format!(".{file_name}.{}.{seq}.tmp", std::process::id());
            let tmp_path = path.with_file_name(tmp_name);

            let write_res = (|| -> io::Result<()> {
                let mut opts = OpenOptions::new();
                opts.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    opts.custom_flags(libc::O_NOFOLLOW);
                }
                let mut file = opts.open(&tmp_path)?;
                file.write_all(bytes)?;
                file.flush()?;
                Ok(())
            })();
            if let Err(err) = write_res {
                let _ = fs::remove_file(&tmp_path);
                if is_retryable_concurrent_dir_race(&err) && attempt + 1 < MAX_WRITE_ATTEMPTS {
                    last_err = Some(err);
                    backoff_dir_race_retry(attempt);
                    continue;
                }
                return Err(err);
            }
            if let Err(err) = fs::rename(&tmp_path, path) {
                let _ = fs::remove_file(&tmp_path);
                if is_retryable_concurrent_dir_race(&err) && attempt + 1 < MAX_WRITE_ATTEMPTS {
                    last_err = Some(err);
                    backoff_dir_race_retry(attempt);
                    continue;
                }
                return Err(err);
            }
            last_err = None;
            break;
        }
        if let Some(err) = last_err {
            return Err(err);
        }

        self.record_bytes_written(bytes.len() as u64);
        let _ = self.prune_if_due_excluding(Some(path));
        Ok(())
    }

    pub fn write_cached(&self, scale: AtlasScale, rel_path: &str, bytes: &[u8]) -> io::Result<PathBuf> {
        let path = self
            .safe_path(scale, rel_path)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Unsafe cache path"))?;
        self.write_path_atomic(&path, bytes)?;
        Ok(path)
    }

    /// Run a quota + TTL prune sweep if at least `prune_interval` (default 10 min) has elapsed
    /// since the last sweep.
    pub fn prune_if_due(&self) -> Option<DiskPruneReport> {
        self.prune_if_due_excluding(None)
    }

    /// Run a throttled quota + TTL prune sweep while excluding `protected` (in addition to any
    /// paths currently pinned via [`Self::pin_path`]).
    ///
    /// The time throttle (`prune_interval`) is bypassed whenever incremental bytes written
    /// since the last prune reach at least `max_bytes / 8`.
    pub fn prune_if_due_excluding(&self, protected: Option<&Path>) -> Option<DiskPruneReport> {
        let now = Instant::now();
        let written = self.bytes_written_since_prune.load(Ordering::Relaxed);
        let byte_threshold = (self.max_bytes() / 8).max(1);
        let bytes_exceeded = written >= byte_threshold;
        {
            let mut guard = self
                .last_prune
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(prev) = *guard {
                if !bytes_exceeded && now.saturating_duration_since(prev) < self.prune_interval {
                    return None;
                }
            }
            *guard = Some(now);
            self.bytes_written_since_prune.store(0, Ordering::Relaxed);
        }
        Some(self.prune_at_excluding(SystemTime::now(), protected))
    }

    /// Immediately prune expired entries (honoring mutable `.json` vs immutable binary TTLs)
    /// and evict oldest files (LRU by access/modification time) until total cache size is
    /// within `self.max_bytes`.
    pub fn prune_now(&self) -> DiskPruneReport {
        self.prune_at_excluding(SystemTime::now(), None)
    }

    /// Clock-injectable prune sweep for deterministic TTL & byte-quota tests.
    pub fn prune_at(&self, now: SystemTime) -> DiskPruneReport {
        self.prune_at_excluding(now, None)
    }

    /// Clock-injectable prune sweep that never deletes `protected` or any pinned path.
    ///
    /// Scoped strictly to [`DISK_CACHE_SUBDIRS`] under `self.root` so persistent user/lab
    /// state stored in the shared root directory is never pruned.
    pub fn prune_at_excluding(&self, now: SystemTime, protected: Option<&Path>) -> DiskPruneReport {
        self.bytes_written_since_prune.store(0, Ordering::Relaxed);
        let mut report = DiskPruneReport::default();
        let walk_root = canonicalize_best_effort(&self.root);
        if !walk_root.is_dir() {
            return report;
        }

        // Snapshot pinned paths only when any are pinned (the common case is none, which
        // skips cloning every key into a fresh `HashSet`).
        let pinned_paths: Option<HashSet<PathBuf>> = {
            let map = self
                .pinned
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if map.is_empty() {
                None
            } else {
                Some(map.keys().map(|k| self.normalize_cache_key(k)).collect())
            }
        };
        let protected_norm = protected.map(|ex| self.normalize_cache_key(ex));
        let is_protected = |p: &Path| {
            protected_norm.as_deref().is_some_and(|ex| ex == p)
                || pinned_paths.as_ref().is_some_and(|set| set.contains(p))
        };
        let is_protected_dir = |dir: &Path| {
            protected_norm
                .as_deref()
                .is_some_and(|ex| ex.starts_with(dir))
                || pinned_paths
                    .as_ref()
                    .is_some_and(|set| set.iter().any(|pin| pin.starts_with(dir)))
        };

        struct Candidate {
            path: PathBuf,
            size: u64,
            mtime: SystemTime,
            lru_time: SystemTime,
        }

        let mut stack = Vec::new();
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut live: Vec<Candidate> = Vec::new();

        for sub in DISK_CACHE_OWNED_SUBDIRS {
            let sub_path = walk_root.join(sub);
            let Ok(meta) = fs::symlink_metadata(&sub_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            dirs.push(sub_path.clone());
            stack.push(sub_path);
        }

        while let Some(dir) = stack.pop() {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                if meta.is_dir() {
                    dirs.push(path.clone());
                    stack.push(path);
                    continue;
                }
                if !meta.is_file() {
                    continue;
                }
                let size = meta.len();
                let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                let age = now.duration_since(mtime).unwrap_or(Duration::ZERO);

                // Never delete active concurrent temp files; only clean orphaned ones > 1 hour old.
                if is_temp_cache_file(&path) {
                    if age > ORPHAN_TMP_MAX_AGE && fs::remove_file(&path).is_ok() {
                        report.bytes_freed = report.bytes_freed.saturating_add(size);
                    }
                    continue;
                }

                if is_cache_meta_sidecar(&path) {
                    if let Some(owner) = sidecar_owner_path(&path) {
                        if !owner.exists() && !is_protected(&owner) && age > ORPHAN_TMP_MAX_AGE {
                            let _ = fs::remove_file(&path);
                        }
                    }
                    continue;
                }

                let ttl = self.ttl_for_path(&path);
                if age > ttl && !is_protected(&path) {
                    if fs::remove_file(&path).is_ok() {
                        if let Some(sidecar) = cache_meta_sidecar_path(&path) {
                            let _ = fs::remove_file(&sidecar);
                        }
                        report.expired_removed += 1;
                        report.bytes_freed = report.bytes_freed.saturating_add(size);
                        self.evictions.fetch_add(1, Ordering::Relaxed);
                    }
                    continue;
                }

                let atime = meta.accessed().unwrap_or(mtime);
                let lru_time = if atime > mtime { atime } else { mtime };
                live.push(Candidate {
                    path,
                    size,
                    mtime,
                    lru_time,
                });
            }
        }

        let mut total_bytes: u64 = live.iter().map(|c| c.size).sum();
        let max_bytes = self.max_bytes();

        if total_bytes > max_bytes {
            live.sort_by(|a, b| {
                a.lru_time
                    .cmp(&b.lru_time)
                    .then_with(|| a.mtime.cmp(&b.mtime))
                    .then_with(|| a.path.cmp(&b.path))
            });
            for cand in live {
                if total_bytes <= max_bytes {
                    break;
                }
                if is_protected(&cand.path) {
                    continue;
                }
                if fs::remove_file(&cand.path).is_ok() {
                    if let Some(sidecar) = cache_meta_sidecar_path(&cand.path) {
                        let _ = fs::remove_file(&sidecar);
                    }
                    total_bytes = total_bytes.saturating_sub(cand.size);
                    report.lru_removed += 1;
                    report.bytes_freed = report.bytes_freed.saturating_add(cand.size);
                    self.evictions.fetch_add(1, Ordering::Relaxed);
                }
            }
        }

        // Remove empty child subdirectories deepest-first (never removing walk_root or any
        // ancestor of a pinned/protected path). Hold `self.pinned` across each check-and-rmdir
        // so concurrent `write_path_atomic` calls cannot race `pin_path` + `create_dir_all`/`open`
        // against `fs::remove_dir` on macOS APFS or POSIX filesystems.
        dirs.sort_by_cached_key(|d| std::cmp::Reverse(d.components().count()));
        for dir in dirs {
            if dir == walk_root || is_protected_dir(&dir) {
                continue;
            }
            let map = self
                .pinned
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let pinned_under_dir = map.keys().any(|pin| {
                pin.starts_with(&dir)
                    || pin
                        .strip_prefix(&self.root)
                        .is_ok_and(|rel| walk_root.join(rel).starts_with(&dir))
            });
            if !pinned_under_dir {
                let _ = fs::remove_dir(&dir);
            }
        }

        report.remaining_bytes = total_bytes;
        report
    }

    /// Safely remove unpinned regular cached files (and empty subdirectories strictly inside
    /// `self.root`), skipping symlinks, active temp/partial download files, and pinned paths.
    pub fn clear_unpinned(&self) -> (u64, u64) {
        self.clear_unpinned_in(DISK_CACHE_SUBDIRS)
    }

    /// Like [`Self::clear_unpinned`], scoped strictly to [`DISK_CACHE_OWNED_SUBDIRS`] so
    /// `"derived"` and `"snapcache"` can be cleared through their own [`crate::derived_cache::DerivedDiskCache`]
    /// instances without desynchronizing in-memory LRU maps.
    pub fn clear_unpinned_owned(&self) -> (u64, u64) {
        self.clear_unpinned_in(DISK_CACHE_OWNED_SUBDIRS)
    }

    fn clear_unpinned_in(&self, subdirs: &[&str]) -> (u64, u64) {
        let Some(canonical_root) = validate_walkable_cache_root(&self.root) else {
            return (0, 0);
        };
        let pinned_paths = self.snapshot_pinned_paths(Some(&canonical_root));
        let is_pinned = |p: &Path| pinned_paths.as_ref().is_some_and(|set| set.contains(p));
        let now = SystemTime::now();

        let mut cleared_files = 0_u64;
        let mut freed_bytes = 0_u64;
        let mut dirs_to_visit = Vec::new();
        let mut subdirs_postorder = Vec::new();

        for sub in subdirs {
            let sub_path = canonical_root.join(sub);
            let Ok(meta) = fs::symlink_metadata(&sub_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            subdirs_postorder.push(sub_path.clone());
            dirs_to_visit.push(sub_path);
        }

        while let Some(cur) = dirs_to_visit.pop() {
            let Ok(entries) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if !path.starts_with(&canonical_root) {
                    continue;
                }
                if ft.is_dir() {
                    subdirs_postorder.push(path.clone());
                    dirs_to_visit.push(path);
                } else if ft.is_file() {
                    let meta = match entry.metadata() {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    let age = meta
                        .modified()
                        .ok()
                        .and_then(|mtime| now.duration_since(mtime).ok())
                        .unwrap_or(Duration::ZERO);
                    if is_temp_cache_file(&path) {
                        if age > ORPHAN_TMP_MAX_AGE {
                            let _ = fs::remove_file(&path);
                        }
                        continue;
                    }
                    if is_cache_meta_sidecar(&path) {
                        if let Some(owner) = sidecar_owner_path(&path) {
                            if !is_pinned(&owner) {
                                let _ = fs::remove_file(&path);
                            }
                        }
                        continue;
                    }
                    if is_pinned(&path) {
                        continue;
                    }
                    let len = meta.len();
                    if fs::remove_file(&path).is_ok() {
                        if let Some(sidecar) = cache_meta_sidecar_path(&path) {
                            let _ = fs::remove_file(&sidecar);
                        }
                        cleared_files += 1;
                        freed_bytes += len;
                    }
                }
            }
        }

        self.remove_empty_unprotected_dirs(
            &canonical_root,
            subdirs_postorder,
            pinned_paths.as_ref(),
        );

        (cleared_files, freed_bytes)
    }

    fn remove_empty_unprotected_dirs(
        &self,
        canonical_root: &Path,
        mut dirs: Vec<PathBuf>,
        initial_pinned: Option<&HashSet<PathBuf>>,
    ) {
        dirs.sort_by_cached_key(|d| std::cmp::Reverse(d.components().count()));
        for dir in dirs {
            if dir == canonical_root
                || !dir.starts_with(canonical_root)
                || initial_pinned.is_some_and(|set| set.iter().any(|pin| pin.starts_with(&dir)))
            {
                continue;
            }
            let map = self
                .pinned
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let pinned_under_dir = map.keys().any(|pin| {
                pin.starts_with(&dir)
                    || pin
                        .strip_prefix(&self.root)
                        .is_ok_and(|rel| canonical_root.join(rel).starts_with(&dir))
            });
            if !pinned_under_dir {
                let _ = fs::remove_dir(&dir);
            }
        }
    }

    /// Update `max_bytes` and evict least-recently-used unpinned files beneath `self.root` until
    /// total disk usage is `<= max_bytes`, skipping symlinks and active temp/partial files.
    pub fn enforce_quota(&self, max_bytes: u64) -> (u64, u64, u64) {
        self.set_max_bytes(max_bytes);
        self.enforce_quota_in(max_bytes, DISK_CACHE_SUBDIRS)
    }

    /// Evict least-recently-used unpinned files strictly under [`DISK_CACHE_OWNED_SUBDIRS`]
    /// until their total usage is `<= target_bytes`, without mutating `self.max_bytes`.
    pub fn enforce_quota_owned(&self, target_bytes: u64) -> (u64, u64, u64) {
        self.enforce_quota_in(target_bytes, DISK_CACHE_OWNED_SUBDIRS)
    }

    fn enforce_quota_in(&self, max_bytes: u64, subdirs: &[&str]) -> (u64, u64, u64) {
        let Some(canonical_root) = validate_walkable_cache_root(&self.root) else {
            return (0, 0, 0);
        };
        let pinned_paths = self.snapshot_pinned_paths(Some(&canonical_root));
        let is_pinned = |p: &Path| pinned_paths.as_ref().is_some_and(|set| set.contains(p));
        let now = SystemTime::now();

        let mut files: Vec<(PathBuf, u64, SystemTime, SystemTime)> = Vec::new();
        let mut dirs_to_visit = Vec::new();
        let mut subdirs_postorder = Vec::new();
        let mut total_bytes = 0_u64;

        for sub in subdirs {
            let sub_path = canonical_root.join(sub);
            let Ok(meta) = fs::symlink_metadata(&sub_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            subdirs_postorder.push(sub_path.clone());
            dirs_to_visit.push(sub_path);
        }

        while let Some(cur) = dirs_to_visit.pop() {
            let Ok(entries) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if !path.starts_with(&canonical_root) {
                    continue;
                }
                if ft.is_dir() {
                    subdirs_postorder.push(path.clone());
                    dirs_to_visit.push(path);
                } else if ft.is_file() {
                    let Ok(meta) = entry.metadata() else {
                        continue;
                    };
                    let age = meta
                        .modified()
                        .ok()
                        .and_then(|mtime| now.duration_since(mtime).ok())
                        .unwrap_or(Duration::ZERO);
                    if is_temp_cache_file(&path) {
                        if age > ORPHAN_TMP_MAX_AGE {
                            let _ = fs::remove_file(&path);
                        }
                        continue;
                    }
                    if is_cache_meta_sidecar(&path) {
                        if let Some(owner) = sidecar_owner_path(&path) {
                            if !owner.exists() && !is_pinned(&owner) && age > ORPHAN_TMP_MAX_AGE {
                                let _ = fs::remove_file(&path);
                            }
                        }
                        continue;
                    }
                    let len = meta.len();
                    let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    let atime = meta.accessed().unwrap_or(mtime);
                    let lru_time = if atime > mtime { atime } else { mtime };
                    total_bytes = total_bytes.saturating_add(len);
                    files.push((path, len, lru_time, mtime));
                }
            }
        }

        if total_bytes <= max_bytes {
            return (0, 0, total_bytes);
        }

        let snapcache = canonical_root.join("snapcache");
        files.sort_by(|a, b| {
            (!a.0.starts_with(&snapcache))
                .cmp(&(!b.0.starts_with(&snapcache)))
                .then_with(|| a.2.cmp(&b.2))
                .then_with(|| a.3.cmp(&b.3))
                .then_with(|| a.0.cmp(&b.0))
        });

        let mut evicted_files = 0_u64;
        let mut freed_bytes = 0_u64;
        for (path, len, _, _) in files {
            if total_bytes <= max_bytes {
                break;
            }
            if is_pinned(&path) {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                if let Some(sidecar) = cache_meta_sidecar_path(&path) {
                    let _ = fs::remove_file(&sidecar);
                }
                evicted_files += 1;
                freed_bytes = freed_bytes.saturating_add(len);
                total_bytes = total_bytes.saturating_sub(len);
                self.evictions.fetch_add(1, Ordering::Relaxed);
            }
        }

        self.remove_empty_unprotected_dirs(
            &canonical_root,
            subdirs_postorder,
            pinned_paths.as_ref(),
        );

        (evicted_files, freed_bytes, total_bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    #[test]
    fn test_atlas_registry_4_scales() {
        let reg = AtlasRegistry::new();
        assert_eq!(reg.atlases.len(), 4);
        let (entry, rel, url) = reg.resolve_hf_url("cgm/catalog.json").unwrap();
        assert_eq!(entry.object_count, 507);
        assert_eq!(rel, "catalog.json");
        assert!(url.starts_with("https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main"));

        let (_, _, ism_url) = reg.resolve_hf_url("ism/RTML_50pc/catalog.json").unwrap();
        assert_eq!(
            ism_url,
            "https://huggingface.co/datasets/tanmay-starslab/ism-atlas-3d/resolve/main/RTML_50pc/catalog.json"
        );
        let (_, _, icm_url) = reg.resolve_hf_url("icm/tngc_h14258311/catalog.json").unwrap();
        assert_eq!(
            icm_url,
            "https://huggingface.co/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main/tngc_h14258311/catalog.json"
        );
        let (_, _, igm_url) = reg.resolve_hf_url("igm/simba100_cosmic_web/viz/manifest_v2.json").unwrap();
        assert_eq!(
            igm_url,
            "https://huggingface.co/datasets/tanmay-starslab/igm-atlas-data/resolve/main/simba100_cosmic_web/viz/manifest_v2.json"
        );
    }

    #[test]
    fn test_atlas_registry_matches_portals_and_catalog_901() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let cat901_path = repo_root.join("ui/src/data/catalog_901.json");
        let cat901_raw = fs::read_to_string(&cat901_path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", cat901_path.display()));
        let cat901: Vec<serde_json::Value> = serde_json::from_str(&cat901_raw).unwrap();

        let extract_hf_repo = |url: &str| -> Option<String> {
            let marker = "huggingface.co/datasets/";
            let start = url.find(marker)? + marker.len();
            let rest = &url[start..];
            let end = rest.find("/resolve/main")?;
            Some(rest[..end].to_string())
        };

        let reg = AtlasRegistry::new();
        for entry in &reg.atlases {
            let scale_upper = entry.scale.slug().to_ascii_uppercase();
            let scale_items: Vec<&serde_json::Value> = cat901
                .iter()
                .filter(|v| v.get("scale").and_then(|s| s.as_str()) == Some(scale_upper.as_str()))
                .collect();

            // 1. Object count parity
            assert_eq!(
                entry.object_count,
                scale_items.len(),
                "{scale_upper}: object_count drifted from catalog_901.json"
            );

            // 2. Simulation suites parity (no phantom suites, no omitted active suites)
            let expected_suites: HashSet<String> = scale_items
                .iter()
                .filter_map(|v| v.get("suite").and_then(|s| s.as_str()).map(String::from))
                .collect();
            let actual_suites: HashSet<String> = entry.simulations.iter().cloned().collect();
            assert_eq!(
                actual_suites, expected_suites,
                "{scale_upper}: AtlasRegistry::simulations drifted from catalog_901.json"
            );

            // 3. Portal index.html canonical URL, default object, and bundled catalog.json
            let portal_dir = repo_root.join("portals").join(entry.slug.as_str());
            assert!(
                portal_dir.join("data/catalog.json").is_file(),
                "missing bundled portals/{}/data/catalog.json",
                entry.slug
            );
            let html = fs::read_to_string(portal_dir.join("index.html")).unwrap();
            let canonical_needle = format!(r#"<link rel="canonical" href="{}""#, entry.portal_url);
            assert!(
                html.contains(&canonical_needle),
                "{scale_upper}: portal_url {:?} not found as canonical link in portals/{}/index.html",
                entry.portal_url,
                entry.slug
            );
            assert!(
                !entry.portal_url.contains("github.io"),
                "{scale_upper}: portal_url must not use 301-downgraded github.io URL"
            );

            // Extract `const DATA = {...};` from portal index.html
            let data_marker = "const DATA = ";
            let data_start = html
                .find(data_marker)
                .expect("const DATA = not found in portal index.html")
                + data_marker.len();
            let data_end = html[data_start..]
                .find(";\n")
                .or_else(|| html[data_start..].find(";\r\n"))
                .map(|i| data_start + i)
                .expect("const DATA terminator not found");
            let portal_data: serde_json::Value =
                serde_json::from_str(&html[data_start..data_end]).unwrap();
            let portal_default = portal_data
                .pointer("/galaxies/default")
                .and_then(|v| {
                    v.as_str()
                        .map(String::from)
                        .or_else(|| v.as_u64().map(|n| n.to_string()))
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .expect("portal galaxies.default missing");
            assert_eq!(
                entry.default_object_id, portal_default,
                "{scale_upper}: default_object_id drifted from portals/{}/index.html",
                entry.slug
            );

            // 4. HF repo parity across catalog_901.json and portal index.html
            let mut expected_repos: HashSet<String> = HashSet::new();
            for item in &scale_items {
                for key in ["baseUrl", "vizUrl", "cellsUrl"] {
                    if let Some(u) = item.get(key).and_then(|v| v.as_str()) {
                        if let Some(repo) = extract_hf_repo(u) {
                            expected_repos.insert(repo);
                        }
                    }
                }
            }
            if let Some(ds) = portal_data.pointer("/viz/dataset").and_then(|v| v.as_str()) {
                expected_repos.insert(ds.to_string());
            }
            for ptr in ["/viz/base", "/galaxies/base", "/galaxies/viz_base", "/galaxies/cells_base"] {
                if let Some(u) = portal_data.pointer(ptr).and_then(|v| v.as_str()) {
                    if let Some(repo) = extract_hf_repo(u) {
                        expected_repos.insert(repo);
                    }
                }
            }
            let actual_repos: HashSet<String> = entry.hf_shard_repos.iter().cloned().collect();
            assert_eq!(
                actual_repos, expected_repos,
                "{scale_upper}: hf_shard_repos drifted from catalog_901.json / portals/{}/index.html",
                entry.slug
            );
            assert!(
                actual_repos.contains(&entry.hf_repo_id),
                "{scale_upper}: primary hf_repo_id {} must be in hf_shard_repos",
                entry.hf_repo_id
            );
            assert_eq!(
                entry.hf_base_url,
                format!(
                    "https://huggingface.co/datasets/{}/resolve/main",
                    entry.hf_repo_id
                )
            );
        }
    }

    #[test]
    fn test_disk_cache_rejects_traversal() {
        let cache = DiskCache::new("/tmp/cgs-test-cache");
        assert!(cache.safe_path(AtlasScale::Cgm, "../../etc/passwd").is_none());
        assert!(cache.safe_path(AtlasScale::Icm, "clusters/halo_0.bin").is_some());
    }

    #[test]
    fn test_disk_cache_atomic_concurrent_writes() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-atomic-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = Arc::new(DiskCache::new(&dir));

        let payload_a = vec![b'A'; 65_536];
        let payload_b = vec![b'B'; 65_536];
        cache
            .write_cached(AtlasScale::Cgm, "concurrent/cube.bin", &payload_a)
            .unwrap();

        let mut handles = Vec::new();
        for t in 0..8 {
            let c = Arc::clone(&cache);
            let p = if t % 2 == 0 {
                payload_a.clone()
            } else {
                payload_b.clone()
            };
            handles.push(thread::spawn(move || {
                for _ in 0..25 {
                    c.write_cached(AtlasScale::Cgm, "concurrent/cube.bin", &p)
                        .unwrap();
                    if let Some(got) = c.read_cached(AtlasScale::Cgm, "concurrent/cube.bin") {
                        assert_eq!(got.len(), 65_536);
                        let first = got[0];
                        assert!(first == b'A' || first == b'B');
                        assert!(
                            got.iter().all(|&b| b == first),
                            "observed torn/corrupted concurrent DiskCache read"
                        );
                    }
                }
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        // Verify zero leftover temp files in directory
        let parent = cache
            .safe_path(AtlasScale::Cgm, "concurrent/cube.bin")
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let leftovers: Vec<_> = fs::read_dir(&parent)
            .unwrap()
            .flatten()
            .filter(|e| is_temp_cache_file(&e.path()))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_byte_quota_lru_pruner_and_separate_ttls() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-quota-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);

        let cache = DiskCache::new(&dir)
            .with_max_bytes(2500)
            .with_ttls(Duration::from_secs(60), Duration::from_secs(3600))
            .with_prune_interval(Duration::from_secs(600));

        // Seed 3 binary cubes (1000 bytes each) with deterministically ordered mtimes + 1 mutable catalog JSON
        let now = SystemTime::now();
        let set_mtime = |path: &Path, ts: SystemTime| {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(ts)
                .unwrap();
        };
        let cgm_dir = dir.join("cgm");
        fs::create_dir_all(&cgm_dir).unwrap();
        let old_path = cgm_dir.join("old.bin");
        let mid_path = cgm_dir.join("mid.bin");
        let new_path = cgm_dir.join("new.bin");
        let cat_path = cgm_dir.join("catalog.json");
        fs::write(&old_path, [1u8; 1000]).unwrap();
        fs::write(&mid_path, [2u8; 1000]).unwrap();
        fs::write(&new_path, [3u8; 1000]).unwrap();
        fs::write(&cat_path, [b'{'; 200]).unwrap();
        set_mtime(&old_path, now - Duration::from_secs(30));
        set_mtime(&mid_path, now - Duration::from_secs(20));
        set_mtime(&new_path, now - Duration::from_secs(10));
        set_mtime(&cat_path, now - Duration::from_secs(5));

        // 1. Quota prune at current time: 3200 bytes > 2500 -> evicts oldest (old.bin) to reach 2200 <= 2500
        let rep = cache.prune_now();
        assert_eq!(rep.expired_removed, 0);
        assert_eq!(rep.lru_removed, 1);
        assert!(rep.remaining_bytes <= 2500);
        assert!(cache.read_cached(AtlasScale::Cgm, "old.bin").is_none());
        assert!(cache.read_cached(AtlasScale::Cgm, "mid.bin").is_some());
        assert!(cache.read_cached(AtlasScale::Cgm, "new.bin").is_some());
        assert!(cache.read_cached(AtlasScale::Cgm, "catalog.json").is_some());

        // 2. Separate TTLs: at now + 120s, mutable catalog.json (>60s) expires while immutable .bin (<3600s) survives
        let future = SystemTime::now() + Duration::from_secs(120);
        let rep_ttl = cache.prune_at(future);
        assert_eq!(rep_ttl.expired_removed, 1);
        assert!(cache.read_cached(AtlasScale::Cgm, "catalog.json").is_none());
        assert!(cache.read_cached(AtlasScale::Cgm, "mid.bin").is_some());
        assert!(cache.read_cached(AtlasScale::Cgm, "new.bin").is_some());

        // 3. Throttle check: first prune_if_due arms last_prune, immediate second call returns None
        assert!(cache.prune_if_due().is_some());
        assert!(cache.prune_if_due().is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_prune_preserves_persistent_state() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-persistent-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("labs/jobs/lab-1")).unwrap();
        fs::create_dir_all(dir.join("slurm_jobs")).unwrap();
        fs::create_dir_all(dir.join("hf/test")).unwrap();

        let old_ts = SystemTime::now() - Duration::from_secs(48 * 3600);
        let set_old_mtime = |p: &Path| {
            fs::File::options()
                .write(true)
                .open(p)
                .unwrap()
                .set_modified(old_ts)
                .unwrap();
        };

        let persistent_files = [
            dir.join("remote_profiles.json"),
            dir.join("backends_modes.json"),
            dir.join("orchestrator_dags.json"),
            dir.join("slurm_jobs/job-1.json"),
            dir.join("labs/jobs/lab-1/state.json"),
        ];
        for p in &persistent_files {
            fs::write(p, br#"{"persistent":true}"#).unwrap();
            set_old_mtime(p);
        }

        let expired_hf = dir.join("hf/test/catalog.json");
        fs::write(&expired_hf, br#"{"stale":true}"#).unwrap();
        set_old_mtime(&expired_hf);

        let cache = DiskCache::new(&dir).with_max_bytes(16);
        let report = cache.prune_now();
        assert_eq!(report.expired_removed, 1);
        assert!(!expired_hf.exists(), "expired hf/ cache entry must be pruned");

        for p in &persistent_files {
            assert!(
                p.is_file(),
                "persistent state file must survive DiskCache::prune_now: {}",
                p.display()
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_burst_writes_bypass_10m_prune_throttle() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-burst-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);

        let max_bytes = 16 * 1024;
        let cache = DiskCache::new(&dir)
            .with_max_bytes(max_bytes)
            .with_prune_interval(Duration::from_secs(600));

        // First write arms last_prune.
        cache
            .write_cached(AtlasScale::Cgm, "seed.bin", &vec![1u8; 1024])
            .unwrap();

        // Burst of ten 4 KiB files (40 KiB total) within the 600s window must bypass the
        // time throttle via bytes_written_since_prune and keep total bytes <= max_bytes.
        for i in 0..10 {
            cache
                .write_cached(AtlasScale::Cgm, &format!("burst_{i}.bin"), &vec![i as u8; 4096])
                .unwrap();
        }

        let mut remaining_bytes = 0u64;
        let cgm_dir = dir.join("cgm");
        if let Ok(entries) = fs::read_dir(&cgm_dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        remaining_bytes += meta.len();
                    }
                }
            }
        }
        assert!(
            remaining_bytes <= max_bytes,
            "burst writes bypassed 16 KiB quota: remaining_bytes={remaining_bytes}"
        );
        assert!(
            remaining_bytes > 0,
            "most recent burst files should remain cached"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_cached_checked_fresh_and_stale() {
        let dir = std::env::temp_dir().join(format!(
            "cgs_atlas_checked_{}_{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = DiskCache::new(&dir)
            .with_ttls(Duration::from_secs(60), Duration::from_secs(3600));

        assert!(cache.read_cached_checked(AtlasScale::Cgm, "missing.bin").is_none());

        let path = cache
            .write_cached(AtlasScale::Cgm, "checked.bin", b"hello-atlas")
            .unwrap();
        let fresh = cache
            .read_cached_checked(AtlasScale::Cgm, "checked.bin")
            .expect("written entry should exist");
        assert_eq!(fresh.bytes, b"hello-atlas");
        assert_eq!(fresh.status, DiskCacheEntryStatus::Fresh);

        let old_ts = SystemTime::now() - Duration::from_secs(7200);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(old_ts)
            .unwrap();
        let stale = cache
            .read_cached_checked(AtlasScale::Cgm, "checked.bin")
            .expect("stale entry should still be readable");
        assert_eq!(stale.bytes, b"hello-atlas");
        assert_eq!(stale.status, DiskCacheEntryStatus::Stale);

        let _ = fs::remove_dir_all(&dir);
    }

    fn from_slug_reference(s: &str) -> Option<AtlasScale> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ism" | "multiphase-ism" => Some(AtlasScale::Ism),
            "cgm" | "cgm-atlas" => Some(AtlasScale::Cgm),
            "icm" | "icm-atlas" => Some(AtlasScale::Icm),
            "igm" | "igm-atlas" => Some(AtlasScale::Igm),
            _ => None,
        }
    }

    #[test]
    fn wave114b_atlas_golden_parity() {
        // 1. Zero-allocation `from_slug` matches the lowercase-String reference.
        for input in [
            "ism", "ISM", " Ism ", "multiphase-ism", "MULTIPHASE-ISM", "cgm", "Cgm-Atlas", "\tcgm\n",
            "icm", "ICM-atlas", "igm", "IGM-ATLAS", "", " ", "cgmx", "cgm-atlas2", "atlas", "ıgm",
            "İSM", "cgm/", "c gm",
        ] {
            assert_eq!(AtlasScale::from_slug(input), from_slug_reference(input), "from_slug({input:?})");
        }
        for scale in [AtlasScale::Ism, AtlasScale::Cgm, AtlasScale::Icm, AtlasScale::Igm] {
            assert_eq!(AtlasScale::from_slug(scale.slug()), Some(scale));
        }

        // 2. Prune sweep: unpinned fast path + pinned snapshot path + orphan temp cleanup +
        //    deepest-first empty-dir removal.
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-w114b-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = DiskCache::new(&dir)
            .with_max_bytes(u64::MAX)
            .with_ttls(Duration::from_secs(60), Duration::from_secs(3600))
            .with_prune_interval(Duration::from_secs(3600));
        let a = cache.write_cached(AtlasScale::Icm, "deep/nested/a.bin", &[1u8; 100]).unwrap();
        let b = cache.write_cached(AtlasScale::Icm, "deep/b.bin", &[2u8; 200]).unwrap();
        let c = cache.write_cached(AtlasScale::Igm, "c.json", &[b'{'; 50]).unwrap();
        let orphan = dir.join("icm").join(".orphan.1.1.tmp");
        fs::write(&orphan, [9u8; 7]).unwrap();

        // Pin `a`; at now + 2 h every file is expired, but `a` must survive.
        let future = SystemTime::now() + Duration::from_secs(7200);
        let guard = cache.pin_path(&a);
        let rep = cache.prune_at(future);
        assert_eq!(rep.expired_removed, 2);
        assert_eq!(rep.lru_removed, 0);
        assert_eq!(rep.bytes_freed, 200 + 50 + 7);
        assert_eq!(rep.remaining_bytes, 100);
        assert!(a.exists());
        assert!(!b.exists() && !c.exists() && !orphan.exists());
        assert!(!dir.join("igm").exists(), "empty scale dir should be removed");
        assert!(dir.join("icm/deep/nested").is_dir());

        // `protected` exclusion without pins still shields the file.
        drop(guard);
        let rep_protected = cache.prune_at_excluding(future, Some(&a));
        assert_eq!(rep_protected.expired_removed, 0);
        assert!(a.exists());

        // Unpinned fast path removes it and then every now-empty directory, deepest first.
        let rep_unpinned = cache.prune_at(future);
        assert_eq!(rep_unpinned.expired_removed, 1);
        assert_eq!(rep_unpinned.bytes_freed, 100);
        assert_eq!(rep_unpinned.remaining_bytes, 0);
        assert!(!dir.join("icm").exists());
        assert!(dir.is_dir(), "cache root must never be removed");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_safe_path_edge_cases() {
        let cache = DiskCache::new("/tmp/cgs-test-cache");
        for bad in [
            "",
            ".",
            "./",
            "./.",
            "/",
            "/etc/passwd",
            "../../etc/passwd",
            "a/../../b",
            "a\\..\\b",
            "foo\\bar.bin",
            "a\0b.bin",
        ] {
            assert!(
                cache.safe_path(AtlasScale::Cgm, bad).is_none(),
                "safe_path must reject {bad:?}"
            );
        }
        assert_eq!(
            cache.safe_path(AtlasScale::Cgm, "./catalog.json"),
            Some(PathBuf::from("/tmp/cgs-test-cache/cgm/catalog.json"))
        );
        assert_eq!(
            cache.safe_path(AtlasScale::Icm, "clusters/halo_0.bin"),
            Some(PathBuf::from("/tmp/cgs-test-cache/icm/clusters/halo_0.bin"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_disk_cache_read_refuses_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-symlink-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        let outside = dir.join("outside_secret.txt");
        let cgm_dir = dir.join("cache/cgm");
        fs::create_dir_all(&cgm_dir).unwrap();
        fs::write(&outside, b"top-secret").unwrap();

        // 1. Direct file symlink inside cache dir
        let file_link = cgm_dir.join("evil.bin");
        symlink(&outside, &file_link).unwrap();

        // 2. Symlinked subdirectory inside cache dir
        let outside_dir = dir.join("outside_dir");
        fs::create_dir_all(&outside_dir).unwrap();
        fs::write(outside_dir.join("escaped.bin"), b"escaped").unwrap();
        let dir_link = cgm_dir.join("sub");
        symlink(&outside_dir, &dir_link).unwrap();

        let cache = DiskCache::new(dir.join("cache"));
        assert!(cache.read_cached(AtlasScale::Cgm, "evil.bin").is_none());
        assert!(cache.read_cached_checked(AtlasScale::Cgm, "evil.bin").is_none());
        assert!(cache.read_cached(AtlasScale::Cgm, "sub/escaped.bin").is_none());
        assert!(cache
            .read_cached_checked(AtlasScale::Cgm, "sub/escaped.bin")
            .is_none());
        assert!(cache
            .write_cached(AtlasScale::Cgm, "evil.bin", b"nope")
            .is_err());
        assert!(cache
            .write_cached(AtlasScale::Cgm, "sub/escaped.bin", b"nope")
            .is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_disk_cache_pin_and_protected_with_symlink_and_relative_root() {
        use std::os::unix::fs::symlink;

        let base = std::env::temp_dir().join(format!(
            "cgs-diskcache-canonpin-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&base);
        let real_root = base.join("real_cache");
        let link_root = base.join("link_cache");
        fs::create_dir_all(&real_root).unwrap();
        symlink(&real_root, &link_root).unwrap();

        // Construct DiskCache with symlinked root; pass canonicalized path (like routes_hosted)
        let cache = DiskCache::new(&link_root)
            .with_max_bytes(1)
            .with_ttls(Duration::from_secs(60), Duration::from_secs(60));
        let raw_path = cache
            .write_cached(AtlasScale::Cgm, "pinned.bin", &[7u8; 256])
            .unwrap();
        let canon_path = fs::canonicalize(&raw_path).unwrap();
        assert_ne!(
            raw_path, canon_path,
            "test requires distinct symlink vs canonical paths"
        );

        let future = SystemTime::now() + Duration::from_secs(3600);

        // 1. Canonicalized `protected` path protects against prune_at_excluding
        let rep_prot = cache.prune_at_excluding(future, Some(&canon_path));
        assert_eq!(rep_prot.expired_removed, 0);
        assert_eq!(rep_prot.lru_removed, 0);
        assert!(canon_path.is_file());

        // 2. Canonicalized `pin_path` protects against prune_at
        let guard = cache.pin_path(&canon_path);
        let rep_pin = cache.prune_at(future);
        assert_eq!(rep_pin.expired_removed, 0);
        assert_eq!(rep_pin.lru_removed, 0);
        assert!(canon_path.is_file());
        drop(guard);

        // 3. Relative root path (e.g. `./...`) also matches canonicalized `protected` and `pin_path`
        let cwd = std::env::current_dir().unwrap();
        let rel_dir_name = format!(
            ".cgs-rel-cache-test-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let rel_root = PathBuf::from(".").join(&rel_dir_name);
        let abs_rel_root = cwd.join(&rel_dir_name);
        let _ = fs::remove_dir_all(&abs_rel_root);
        let rel_cache = DiskCache::new(&rel_root)
            .with_max_bytes(1)
            .with_ttls(Duration::from_secs(60), Duration::from_secs(60));
        let rel_file = rel_cache
            .write_cached(AtlasScale::Ism, "item.bin", &[5u8; 128])
            .unwrap();
        let canon_rel_file = fs::canonicalize(&rel_file).unwrap();

        let rep_rel_prot = rel_cache.prune_at_excluding(future, Some(&canon_rel_file));
        assert_eq!(rep_rel_prot.expired_removed, 0);
        assert!(canon_rel_file.is_file());

        let rel_guard = rel_cache.pin_path(&canon_rel_file);
        let rep_rel_pin = rel_cache.prune_at(future);
        assert_eq!(rep_rel_pin.expired_removed, 0);
        assert!(canon_rel_file.is_file());
        drop(rel_guard);

        let _ = fs::remove_dir_all(&abs_rel_root);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_disk_cache_concurrent_write_read_vs_prune_stress() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-stress-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = Arc::new(
            DiskCache::new(&dir)
                .with_max_bytes(512)
                .with_ttls(Duration::from_secs(1), Duration::from_secs(1))
                .with_prune_interval(Duration::from_millis(1)),
        );

        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut handles = Vec::new();

        // Pruner thread aggressively sweeps and removes empty nested directories
        {
            let c = Arc::clone(&cache);
            let s = Arc::clone(&stop);
            handles.push(thread::spawn(move || {
                while !s.load(Ordering::Relaxed) {
                    let _ = c.prune_now();
                }
            }));
        }

        // Writers write into nested subdirectories while pruner runs concurrently
        for w in 0..4 {
            let c = Arc::clone(&cache);
            handles.push(thread::spawn(move || {
                let payload = vec![b'A' + w as u8; 1024];
                for i in 0..40 {
                    let rel = format!("nested_{w}/sub_{}/file.bin", i % 5);
                    c.write_cached(AtlasScale::Cgm, &rel, &payload)
                        .expect("write_cached must not fail with ENOENT under concurrent prune");
                    if let Some(read) = c.read_cached_checked(AtlasScale::Cgm, &rel) {
                        assert_eq!(read.bytes.len(), 1024);
                        assert!(read.bytes.iter().all(|&b| b == b'A' + w as u8));
                    }
                }
            }));
        }

        // Wait for writers, then stop pruner
        let pruner = handles.remove(0);
        for h in handles {
            h.join().unwrap();
        }
        stop.store(true, Ordering::Relaxed);
        pruner.join().unwrap();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_prune_if_due_recovers_from_poisoned_last_prune() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-poison-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = DiskCache::new(&dir).with_max_bytes(100);
        cache
            .write_cached(AtlasScale::Cgm, "a.bin", &[1u8; 200])
            .unwrap();

        // Poison `last_prune` mutex intentionally
        let lp = Arc::clone(&cache.last_prune);
        let _ = thread::spawn(move || {
            let _guard = lp.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert!(cache.last_prune.is_poisoned());

        // Trigger byte-threshold bypass so prune_if_due_excluding runs immediately
        cache.record_bytes_written(1024);
        let rep = cache
            .prune_if_due_excluding(None)
            .expect("prune_if_due_excluding must recover from poisoned last_prune mutex");
        assert!(rep.remaining_bytes <= 100);
        assert!(cache.evictions() >= 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_disk_cache_rejects_out_of_root_read_and_write() {
        let root = std::env::temp_dir().join(format!(
            "cgs-diskcache-root-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let outside_dir = std::env::temp_dir().join(format!(
            "cgs-diskcache-outside-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside_dir);
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let outside_file = outside_dir.join("secret.bin");
        fs::write(&outside_file, b"OUTSIDE_SECRET").unwrap();

        let cache = DiskCache::new(&root);
        assert!(
            cache.read_path_checked(&outside_file).is_none(),
            "read_path_checked must fail closed on out-of-root paths"
        );
        let write_target = outside_dir.join("escaped.bin");
        let err = cache
            .write_path_atomic(&write_target, b"BAD")
            .expect_err("write_path_atomic must reject out-of-root paths");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert!(!write_target.exists());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn test_disk_cache_enforce_quota_and_clear_preserve_pinned_parent_dirs() {
        let root = std::env::temp_dir().join(format!(
            "cgs-diskcache-pin-dir-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        let cache = DiskCache::new(&root);

        let unpinned = root.join("hf/old.bin");
        let pinned_dir = root.join("hf/pinned_sub/nested");
        let pinned_future = pinned_dir.join("in_flight.bin");
        fs::create_dir_all(&pinned_dir).unwrap();
        fs::write(&unpinned, [1u8; 4096]).unwrap();

        // Pin a not-yet-created path under `pinned_dir` (simulating an in-flight writer)
        let _pin = cache.pin_path(&pinned_future);

        let (evicted, _, _) = cache.enforce_quota(100);
        assert_eq!(evicted, 1);
        assert!(
            pinned_dir.exists(),
            "enforce_quota must not remove empty ancestor directory of a pinned path"
        );

        let _ = cache.clear_unpinned();
        assert!(
            pinned_dir.exists(),
            "clear_unpinned must not remove empty ancestor directory of a pinned path"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_disk_cache_prune_now_does_not_truncate_derived_or_snapcache() {
        let root = std::env::temp_dir().join(format!(
            "cgs-diskcache-owned-prune-{}-{}",
            std::process::id(),
            DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        let cache = DiskCache::new(&root).with_max_bytes(512);

        let hf_file = root.join("hf/a.bin");
        let derived_file = root.join("derived/ab/entry.cgsbin");
        let snap_file = root.join("snapcache/cd/entry.cgsbin");
        for p in [&hf_file, &derived_file, &snap_file] {
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, [7u8; 1024]).unwrap();
        }

        let rep = cache.prune_now();
        assert_eq!(rep.lru_removed, 1);
        assert!(!hf_file.exists(), "owned hf/ file over quota must be pruned");
        assert!(
            derived_file.exists(),
            "DiskCache::prune_now must not delete DerivedDiskCache files in derived/"
        );
        assert!(
            snap_file.exists(),
            "DiskCache::prune_now must not delete snap_cache files in snapcache/"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_disk_cache_retryable_dir_race_classification() {
        assert!(is_retryable_concurrent_dir_race(&io::Error::from(
            io::ErrorKind::NotFound
        )));
        // Custom InvalidInput (e.g. path validation) must never be retried
        assert!(!is_retryable_concurrent_dir_race(&io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsafe cache path",
        )));
        assert!(!is_retryable_concurrent_dir_race(&io::Error::from(
            io::ErrorKind::PermissionDenied
        )));
        #[cfg(target_os = "macos")]
        assert!(is_retryable_concurrent_dir_race(
            &io::Error::from_raw_os_error(libc::EINVAL)
        ));
    }

    #[test]
    fn test_resolve_hf_url_rejects_traversal_and_unsafe_paths() {
        let reg = AtlasRegistry::new();
        for bad in [
            "cgm",
            "cgm/",
            "cgm/.",
            "cgm/./",
            "cgm/../../etc/passwd",
            "cgm/a/../../b",
            "cgm/a\\b",
            "cgm/a\0b",
            "unknown/catalog.json",
        ] {
            assert!(
                reg.resolve_hf_url(bad).is_none(),
                "resolve_hf_url must reject {bad:?}"
            );
        }
        let (_, rel, url) = reg.resolve_hf_url("cgm/catalog.json").unwrap();
        assert_eq!(rel, "catalog.json");
        assert!(url.ends_with("/resolve/main/catalog.json"));
    }
}
