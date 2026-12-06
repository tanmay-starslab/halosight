//! Unified 4-Scale Hugging Face Atlas Registry (ISM, CGM, ICM, IGM) + Local Disk Cache.
//!
//! Indexes all 4 public portals:
//! - **ISM**: 6 regimes (`31 AU -- 1 kpc`)
//! - **CGM**: 507 galaxies (`12 pc -- 400 kpc`)
//! - **ICM**: 382 clusters (`15 kpc -- 4 Mpc`)
//! - **IGM**: 6 whole-box volumes (`25 kpc -- 303 Mpc`)

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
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
    pub hf_repo_id: String,
    pub hf_base_url: String,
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
                    hf_repo_id: "tanmay-starslab/multiphase-ism".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/multiphase-ism/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/multiphase-ism/".into(),
                    simulations: vec!["TIGRESS".into(), "SILCC".into(), "STARFORGE".into()],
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
                    hf_repo_id: "tanmay-starslab/cgm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/cgm-atlas/".into(),
                    simulations: vec![
                        "TNG50-1".into(),
                        "FIRE-2".into(),
                        "EAGLE".into(),
                        "SIMBA".into(),
                        "FOGGIE".into(),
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
                    hf_repo_id: "tanmay-starslab/icm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/icm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/icm-atlas/".into(),
                    simulations: vec!["TNG-Cluster".into(), "TNG300-1".into(), "Magneticum".into()],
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
                    hf_repo_id: "tanmay-starslab/igm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/igm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/igm-atlas/".into(),
                    simulations: vec!["TNG300-1".into(), "TNG100-1".into(), "TNG50-1".into(), "CAMELS".into()],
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
        if rel.is_empty() {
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

    /// Pin `path` so concurrent TTL/LRU prune sweeps will not delete it until the returned
    /// guard is dropped.
    pub fn pin_path(&self, path: &Path) -> DiskCachePinGuard {
        let key = path.to_path_buf();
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
        let mut out = self.root.join(scale.slug());
        for comp in Path::new(rel_path).components() {
            match comp {
                Component::Normal(seg) => out.push(seg),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
            }
        }
        Some(out)
    }

    /// Read any cached file under `path` along with its `Fresh` / `Stale` TTL classification.
    pub fn read_path_checked(&self, path: &Path) -> Option<DiskCacheRead> {
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() {
            return None;
        }
        let bytes = fs::read(path).ok()?;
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
        let path = self.safe_path(scale, rel_path)?;
        fs::read(path).ok()
    }

    /// Atomically write `bytes` to `path` via a unique sibling temp file (`<name>.<pid>.<counter>.tmp`)
    /// + `fs::rename`, then trigger a throttled LRU byte-quota prune sweep.
    pub fn write_path_atomic(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let seq = DISK_CACHE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("cache");
        let tmp_name = format!(".{file_name}.{}.{seq}.tmp", std::process::id());
        let tmp_path = path.with_file_name(tmp_name);

        if let Err(err) = fs::write(&tmp_path, bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        if let Err(err) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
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
            let mut guard = self.last_prune.lock().ok()?;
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
        if !self.root.is_dir() {
            return report;
        }

        let canonical_root = fs::canonicalize(&self.root).ok();
        let pinned_paths = self.snapshot_pinned_paths(canonical_root.as_deref());
        let is_protected = |p: &Path| {
            protected.is_some_and(|ex| ex == p)
                || pinned_paths.as_ref().is_some_and(|set| set.contains(p))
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

        for sub in DISK_CACHE_SUBDIRS {
            let sub_path = self.root.join(sub);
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
                }
            }
        }

        // Remove empty child subdirectories deepest-first (never removing self.root);
        // depth keys are computed once per directory instead of per comparison.
        dirs.sort_by_cached_key(|d| std::cmp::Reverse(d.components().count()));
        for dir in dirs {
            if dir != self.root {
                let _ = fs::remove_dir(&dir);
            }
        }

        report.remaining_bytes = total_bytes;
        report
    }

    /// Safely remove unpinned regular cached files (and empty subdirectories strictly inside
    /// `self.root`), skipping symlinks, active temp/partial download files, and pinned paths.
    pub fn clear_unpinned(&self) -> (u64, u64) {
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

        for sub in DISK_CACHE_SUBDIRS {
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

        for dir in subdirs_postorder.into_iter().rev() {
            if dir != canonical_root && dir.starts_with(&canonical_root) {
                let _ = fs::remove_dir(&dir);
            }
        }

        (cleared_files, freed_bytes)
    }

    /// Update `max_bytes` and evict oldest-modified unpinned files beneath `self.root` until
    /// total disk usage is `<= max_bytes`, skipping symlinks and active temp/partial files.
    pub fn enforce_quota(&self, max_bytes: u64) -> (u64, u64, u64) {
        self.set_max_bytes(max_bytes);
        let Some(canonical_root) = validate_walkable_cache_root(&self.root) else {
            return (0, 0, 0);
        };
        let pinned_paths = self.snapshot_pinned_paths(Some(&canonical_root));
        let is_pinned = |p: &Path| pinned_paths.as_ref().is_some_and(|set| set.contains(p));
        let now = SystemTime::now();

        let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut dirs_to_visit = Vec::new();
        let mut subdirs_postorder = Vec::new();
        let mut total_bytes = 0_u64;

        for sub in DISK_CACHE_SUBDIRS {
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
                    total_bytes = total_bytes.saturating_add(len);
                    files.push((path, len, mtime));
                }
            }
        }

        if total_bytes <= max_bytes {
            return (0, 0, total_bytes);
        }

        let snapcache = canonical_root.join("snapcache");
        files.sort_by_key(|(path, _, mtime)| (!path.starts_with(&snapcache), *mtime));

        let mut evicted_files = 0_u64;
        let mut freed_bytes = 0_u64;
        for (path, len, _) in files {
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
            }
        }

        for dir in subdirs_postorder.into_iter().rev() {
            if dir != canonical_root && dir.starts_with(&canonical_root) {
                let _ = fs::remove_dir(&dir);
            }
        }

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
        assert!(url.starts_with("https://huggingface.co/datasets/tanmay-starslab/cgm-atlas"));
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
}
