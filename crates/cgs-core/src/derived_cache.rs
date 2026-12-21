//! Persistent Derived Disk LRU Cache (`<cache_dir>/derived/`).
//!
//! Caches computed astrophysical derived products (radial thermodynamic profiles,
//! quantized $N^3$ voxel cubes, emission packs) on disk using atomic `tmp + rename`
//! writes and collision-free SHA-256 keys derived from:
//! `(canonical_path, file_size, mtime_nanos, query_params)`.
//!
//! Automatic invalidation: whenever a local source file's `size` or `mtime` changes,
//! its key changes immediately and previously cached products are bypassed without stale reads.
//! Automatic LRU budget enforcement: keeps disk usage under `max_bytes` (default `512 MB`)
//! by evicting least-recently-used entries.

use serde::{de::DeserializeOwned, Serialize};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Default persistent derived cache budget (`512 MB`), overridable via `CGS_DERIVED_CACHE_MAX_MB`.
pub const DEFAULT_DERIVED_CACHE_MAX_MB: u64 = 512;

/// Minimum age before an orphaned `.cgsbin.tmp.*` file is reaped during eviction sweeps.
const STALE_TMP_AGE: Duration = Duration::from_secs(3600);

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Deterministic cache key capturing source file identity (`canonical_path`, `file_size`, `mtime_nanos`)
/// and query parameters (`bbox`, `field`, `resolution`, `stretch`, `n_bins`, etc.).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DerivedCacheKey {
    pub canonical_path: String,
    pub file_size: u64,
    pub mtime_nanos: u128,
    pub query_params: String,
}

impl DerivedCacheKey {
    /// Build a key directly from a local file path on disk by inspecting its canonical path,
    /// byte length, and nanosecond modification timestamp.
    pub fn from_path(path: &Path, query_params: impl Into<String>) -> io::Result<Self> {
        let meta = fs::metadata(path)?;
        let file_size = meta.len();
        let mtime_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let canonical_path = fs::canonicalize(path)
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .into_owned();
        Ok(Self {
            canonical_path,
            file_size,
            mtime_nanos,
            query_params: query_params.into(),
        })
    }

    /// Build a key covering multiple local shard paths on disk. Any change to any shard's
    /// canonical path, byte length, or nanosecond modification timestamp changes the key.
    pub fn from_paths<P: AsRef<Path>>(
        paths: &[P],
        query_params: impl Into<String>,
    ) -> io::Result<Self> {
        if paths.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "from_paths requires at least one path",
            ));
        }
        if paths.len() == 1 {
            return Self::from_path(paths[0].as_ref(), query_params);
        }
        let mut hasher = Sha256Hasher::new();
        hasher.update(b"cgs-multishard-v1\0");
        let mut total_size = 0u64;
        let mut max_mtime = 0u128;
        for path_ref in paths {
            let path = path_ref.as_ref();
            let meta = fs::metadata(path)?;
            let size = meta.len();
            let mtime_nanos = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let canonical_path = fs::canonicalize(path)
                .unwrap_or_else(|_| path.to_path_buf())
                .to_string_lossy()
                .into_owned();
            total_size = total_size.saturating_add(size);
            if mtime_nanos > max_mtime {
                max_mtime = mtime_nanos;
            }
            hasher.update(canonical_path.as_bytes());
            hasher.update(&[0]);
            hasher.update(&size.to_le_bytes());
            hasher.update(&mtime_nanos.to_le_bytes());
            hasher.update(&[0]);
        }
        Ok(Self {
            canonical_path: format!("multishard:{}#{}", paths.len(), hasher.finalize_hex()),
            file_size: total_size,
            mtime_nanos: max_mtime,
            query_params: query_params.into(),
        })
    }

    /// Build a key for a synthetic/preset dataset or explicit `(id, size, mtime_ns, query_params)` tuple.
    pub fn from_parts(
        canonical_path: impl Into<String>,
        file_size: u64,
        mtime_nanos: u128,
        query_params: impl Into<String>,
    ) -> Self {
        Self {
            canonical_path: canonical_path.into(),
            file_size,
            mtime_nanos,
            query_params: query_params.into(),
        }
    }

    /// Deterministic 64-hex-character SHA-256 digest of all key components.
    pub fn digest_hex(&self) -> String {
        let mut hasher = Sha256Hasher::new();
        hasher.update(b"cgs-derived-v1\0");
        hasher.update(self.canonical_path.as_bytes());
        hasher.update(&[0]);
        hasher.update(&self.file_size.to_le_bytes());
        hasher.update(&self.mtime_nanos.to_le_bytes());
        hasher.update(&[0]);
        hasher.update(self.query_params.as_bytes());
        hasher.finalize_hex()
    }
}

/// Runtime telemetry snapshot for the persistent derived disk cache.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DerivedCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub writes: u64,
    pub evictions: u64,
    pub entry_count: u64,
    pub total_bytes: u64,
}

fn default_derived_max_bytes() -> u64 {
    std::env::var("CGS_DERIVED_CACHE_MAX_MB")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&mb| mb > 0)
        .unwrap_or(DEFAULT_DERIVED_CACHE_MAX_MB)
        .saturating_mul(1024 * 1024)
}

/// Pure-Rust persistent disk LRU cache stored under `<cache_dir>/derived/`.
#[derive(Debug)]
pub struct DerivedDiskCache {
    dir: PathBuf,
    max_bytes: u64,
    hits: AtomicU64,
    misses: AtomicU64,
    writes: AtomicU64,
    evictions: AtomicU64,
    access_seq: AtomicU64,
    /// Protects per-key in-memory access rank tracking (never held across disk I/O).
    lru_lock: Mutex<std::collections::HashMap<String, u64>>,
    /// Serializes disk eviction sweeps without blocking concurrent `get()`/`record_access()` calls.
    evict_lock: Mutex<()>,
    /// Coordinates `clear()` (exclusive write lock) against concurrent `put_parts()` (shared read lock)
    /// so writes cannot race with directory removal or survive `clear()`.
    clear_lock: RwLock<()>,
}

impl DerivedDiskCache {
    /// Create a derived disk cache rooted at `<cache_root>/derived`.
    pub fn new(cache_root: impl Into<PathBuf>) -> Self {
        let dir = cache_root.into().join("derived");
        Self {
            dir,
            max_bytes: default_derived_max_bytes(),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            writes: AtomicU64::new(0),
            evictions: AtomicU64::new(0),
            access_seq: AtomicU64::new(1),
            lru_lock: Mutex::new(std::collections::HashMap::new()),
            evict_lock: Mutex::new(()),
            clear_lock: RwLock::new(()),
        }
    }

    /// Cache rooted exactly at `dir` (no `derived/` suffix), e.g. a separate budget per product.
    pub fn in_dir(dir: impl Into<PathBuf>) -> Self {
        let mut cache = Self::new("");
        cache.dir = dir.into();
        cache
    }

    pub fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes.max(1024);
        self
    }

    pub fn with_max_mb(self, max_mb: u64) -> Self {
        self.with_max_bytes(max_mb.max(1).saturating_mul(1024 * 1024))
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn max_bytes(&self) -> u64 {
        self.max_bytes
    }

    /// Number of digests currently tracked in the in-memory LRU map.
    pub fn lru_len(&self) -> usize {
        self.lru_lock.lock().map(|m| m.len()).unwrap_or(0)
    }

    fn entry_path(&self, digest: &str) -> PathBuf {
        let is_safe_hex = digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit());
        if is_safe_hex {
            let mut path = PathBuf::with_capacity(self.dir.as_os_str().len() + 76);
            path.push(&self.dir);
            path.push(&digest[..2]);
            let mut fname = [0u8; 71];
            fname[..64].copy_from_slice(digest.as_bytes());
            fname[64..].copy_from_slice(b".cgsbin");
            if let Ok(fname_str) = std::str::from_utf8(&fname) {
                path.push(fname_str);
                return path;
            }
        }
        // Defense in depth: never slice short/non-UTF-8 strings or allow path traversal.
        let safe_digest = sha256_hex(digest.as_bytes());
        self.dir
            .join(&safe_digest[..2])
            .join(format!("{safe_digest}.cgsbin"))
    }

    fn ensure_shard_dir_not_symlink(parent: &Path) -> io::Result<()> {
        match fs::symlink_metadata(parent) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "derived cache shard directory is not a regular directory",
            )),
            Ok(_) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }

    fn drop_lru_entry(&self, digest: &str) {
        if let Ok(mut map) = self.lru_lock.lock() {
            map.remove(digest);
        }
    }

    fn open_regular_entry(path: &Path) -> io::Result<fs::File> {
        let mut opts = fs::OpenOptions::new();
        opts.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        opts.open(path)
    }

    fn read_entry_bytes(&self, digest: &str) -> Option<(Vec<u8>, PathBuf)> {
        let path = self.entry_path(digest);
        if let Some(parent) = path.parent() {
            if Self::ensure_shard_dir_not_symlink(parent).is_err() {
                self.drop_lru_entry(digest);
                return None;
            }
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(err) => {
                if err.kind() == io::ErrorKind::NotFound {
                    self.drop_lru_entry(digest);
                }
                return None;
            }
        };
        if !meta.file_type().is_file() {
            if meta.file_type().is_symlink() {
                let _ = fs::remove_file(&path);
            }
            self.drop_lru_entry(digest);
            return None;
        }
        if meta.len() > self.max_bytes {
            let _ = fs::remove_file(&path);
            self.drop_lru_entry(digest);
            return None;
        }
        let file = match Self::open_regular_entry(&path) {
            Ok(f) => f,
            Err(_) => {
                self.drop_lru_entry(digest);
                return None;
            }
        };
        let Ok(open_meta) = file.metadata() else {
            return None;
        };
        if !open_meta.is_file() || open_meta.len() > self.max_bytes {
            if open_meta.is_file() && open_meta.len() > self.max_bytes {
                let _ = fs::remove_file(&path);
            }
            self.drop_lru_entry(digest);
            return None;
        }
        let cap = open_meta.len().min(self.max_bytes).min(usize::MAX as u64) as usize;
        let mut buf = Vec::with_capacity(cap);
        if file
            .take(self.max_bytes.saturating_add(1))
            .read_to_end(&mut buf)
            .is_err()
        {
            return None;
        }
        if (buf.len() as u64) > self.max_bytes {
            let _ = fs::remove_file(&path);
            self.drop_lru_entry(digest);
            return None;
        }
        Some((buf, path))
    }

    fn touch_entry_hit(&self, digest: &str, path: &Path) {
        self.hits.fetch_add(1, Ordering::Relaxed);
        self.record_access(digest);
        // Best-effort mtime touch so cross-restart LRU eviction reflects recent hits.
        let mut opts = fs::OpenOptions::new();
        opts.write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        if let Ok(file) = opts.open(path) {
            let _ = file.set_modified(SystemTime::now());
        }
    }

    fn record_access(&self, digest: &str) {
        let seq = self.access_seq.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.lru_lock.lock() {
            if let Some(slot) = map.get_mut(digest) {
                *slot = seq;
            } else {
                map.insert(digest.to_string(), seq);
            }
        }
    }

    /// Look up raw cached bytes for `key`. Updates LRU recency and file mtime on hit so LRU
    /// ordering survives across process restarts.
    pub fn get(&self, key: &DerivedCacheKey) -> Option<Vec<u8>> {
        let _clear_guard = self.clear_lock.read().unwrap_or_else(|e| e.into_inner());
        let digest = key.digest_hex();
        match self.read_entry_bytes(&digest) {
            Some((bytes, path)) => {
                self.touch_entry_hit(&digest, &path);
                Some(bytes)
            }
            None => {
                self.misses.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    /// Atomically persist `bytes` under `key` (`tmp + rename`) and enforce LRU disk quota.
    pub fn put(&self, key: &DerivedCacheKey, bytes: &[u8]) -> io::Result<()> {
        self.put_parts(key, &[bytes])
    }

    /// Remove the entry for `key`, if any (e.g. after it failed validation on read).
    pub fn remove(&self, key: &DerivedCacheKey) {
        let _clear_guard = self.clear_lock.read().unwrap_or_else(|e| e.into_inner());
        let digest = key.digest_hex();
        let target = self.entry_path(&digest);
        if let Some(parent) = target.parent() {
            if Self::ensure_shard_dir_not_symlink(parent).is_ok() {
                let _ = fs::remove_file(&target);
            }
        }
        self.drop_lru_entry(&digest);
    }

    fn create_unique_tmp_file(target: &Path) -> io::Result<(PathBuf, fs::File)> {
        let pid = std::process::id();
        for _ in 0..16 {
            let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = target.with_extension(format!("cgsbin.tmp.{pid}.{seq}"));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)
            {
                Ok(file) => return Ok((tmp_path, file)),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(err),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "failed to allocate unique temporary cache file",
        ))
    }

    fn write_and_commit_tmp(&self, digest: &str, target: &Path, parts: &[&[u8]]) -> io::Result<()> {
        let (tmp_path, mut file) = Self::create_unique_tmp_file(target)?;
        let write_res = (|| -> io::Result<()> {
            for part in parts {
                file.write_all(part)?;
            }
            file.flush()?;
            drop(file);
            fs::rename(&tmp_path, target)
        })();
        if let Err(err) = write_res {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        self.writes.fetch_add(1, Ordering::Relaxed);
        self.record_access(digest);
        let _ = self.enforce_lru_budget(digest);
        Ok(())
    }

    /// Like [`Self::put`], but writes the concatenation of `parts` without building it in memory.
    pub fn put_parts(&self, key: &DerivedCacheKey, parts: &[&[u8]]) -> io::Result<()> {
        let _clear_guard = self.clear_lock.read().unwrap_or_else(|e| e.into_inner());
        let digest = key.digest_hex();
        let target = self.entry_path(&digest);
        if let Some(parent) = target.parent() {
            Self::ensure_shard_dir_not_symlink(parent)?;
        }
        let total_part_bytes: u64 = parts
            .iter()
            .fold(0u64, |acc, p| acc.saturating_add(p.len() as u64));

        // Reject entries larger than `max_bytes` up front (matching `LruTtlCache::insert_at`),
        // removing any stale entry for `key` without evicting unrelated cache entries.
        if total_part_bytes > self.max_bytes {
            let _ = fs::remove_file(&target);
            self.drop_lru_entry(&digest);
            return Ok(());
        }

        // Proactively evict older LRU entries before writing so disk usage stays bounded even
        // during the write window.
        let target_before_write = self.max_bytes.saturating_sub(total_part_bytes);
        let _ = self.enforce_lru_budget_to(&digest, target_before_write);

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
            Self::ensure_shard_dir_not_symlink(parent)?;
        }

        // A failed write (e.g. disk full) must not leave a tmp file the LRU scan never counts.
        // On ENOSPC / StorageFull, evict remaining cache entries once and retry the write.
        if let Err(err) = self.write_and_commit_tmp(&digest, &target, parts) {
            if is_disk_full_error(&err) {
                let (evicted, _, _) = self.enforce_lru_budget_to(&digest, 0);
                if evicted > 0 {
                    return self.write_and_commit_tmp(&digest, &target, parts);
                }
            }
            return Err(err);
        }
        Ok(())
    }

    /// Look up and deserialize a JSON-encoded derived product.
    ///
    /// Automatically removes corrupt or schema-mismatched entries so they cannot pin
    /// cache budget or repeatedly fail deserialization.
    pub fn get_json<T: DeserializeOwned>(&self, key: &DerivedCacheKey) -> Option<T> {
        let _clear_guard = self.clear_lock.read().unwrap_or_else(|e| e.into_inner());
        let digest = key.digest_hex();
        let Some((bytes, path)) = self.read_entry_bytes(&digest) else {
            self.misses.fetch_add(1, Ordering::Relaxed);
            return None;
        };
        match serde_json::from_slice(&bytes) {
            Ok(value) => {
                self.touch_entry_hit(&digest, &path);
                Some(value)
            }
            Err(_) => {
                let _ = fs::remove_file(&path);
                self.drop_lru_entry(&digest);
                self.misses.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    /// Serialize and atomically store a JSON-encoded derived product.
    pub fn put_json<T: Serialize>(&self, key: &DerivedCacheKey, value: &T) -> io::Result<()> {
        let bytes = serde_json::to_vec(value)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        self.put(key, &bytes)
    }

    /// Remove all entries from `<cache_root>/derived`, synchronized against concurrent
    /// `get()`/`put_parts()` calls and LRU eviction sweeps.
    pub fn clear(&self) -> io::Result<()> {
        let _ = self.clear_with_stats()?;
        Ok(())
    }

    /// Like [`Self::clear`], returning `(cleared_files, freed_bytes)`.
    pub fn clear_with_stats(&self) -> io::Result<(u64, u64)> {
        let _clear_guard = self.clear_lock.write().unwrap_or_else(|e| e.into_inner());
        let _evict_guard = self.evict_lock.lock().unwrap_or_else(|e| e.into_inner());
        let entries = self.scan_entries();
        let cleared_files = entries.len() as u64;
        let freed_bytes: u64 = entries.iter().fold(0u64, |acc, e| acc.saturating_add(e.size));
        if self.dir.exists() {
            if let Err(err) = fs::remove_dir_all(&self.dir) {
                if err.kind() != io::ErrorKind::NotFound {
                    return Err(err);
                }
            }
        }
        if let Ok(mut map) = self.lru_lock.lock() {
            map.clear();
        }
        Ok((cleared_files, freed_bytes))
    }

    /// Evict least-recently-used entries until total disk usage is `<= target_bytes`,
    /// updating `lru_lock` and `evictions`. Returns `(evicted_files, freed_bytes, remaining_bytes)`.
    pub fn prune_to_bytes(&self, target_bytes: u64) -> (u64, u64, u64) {
        let _clear_guard = self.clear_lock.read().unwrap_or_else(|e| e.into_inner());
        self.enforce_lru_budget_to("", target_bytes)
    }

    /// Scan `<cache_root>/derived` and return entry count, total bytes, and counters.
    pub fn stats(&self) -> DerivedCacheStats {
        let entries = self.scan_entries();
        let total_bytes: u64 = entries.iter().fold(0u64, |acc, e| acc.saturating_add(e.size));
        DerivedCacheStats {
            hits: self.hits.load(Ordering::Relaxed),
            misses: self.misses.load(Ordering::Relaxed),
            writes: self.writes.load(Ordering::Relaxed),
            evictions: self.evictions.load(Ordering::Relaxed),
            entry_count: entries.len() as u64,
            total_bytes,
        }
    }

    fn scan_entries(&self) -> Vec<DiskEntryMeta> {
        let mut out = Vec::new();
        let Ok(shards) = fs::read_dir(&self.dir) else {
            return out;
        };
        for shard in shards.flatten() {
            let shard_path = shard.path();
            let Ok(shard_meta) = shard.metadata() else {
                continue;
            };
            if !shard_meta.is_dir() {
                continue;
            }
            let Ok(files) = fs::read_dir(&shard_path) else {
                continue;
            };
            for file in files.flatten() {
                let p = file.path();
                let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if let Ok(meta) = file.metadata() {
                    if !meta.is_file() {
                        continue;
                    }
                    if let Some(stem) = fname.strip_suffix(".cgsbin") {
                        let digest = stem.to_string();
                        let mtime_ns = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_nanos())
                            .unwrap_or(0);
                        out.push(DiskEntryMeta {
                            path: p,
                            digest,
                            size: meta.len(),
                            mtime_ns,
                            seq: 0,
                        });
                    }
                }
            }
        }
        out
    }

    fn cleanup_stale_tmp_files(&self) {
        let now = SystemTime::now();
        let Ok(shards) = fs::read_dir(&self.dir) else {
            return;
        };
        for shard in shards.flatten() {
            let Ok(shard_meta) = shard.metadata() else {
                continue;
            };
            if !shard_meta.is_dir() {
                continue;
            }
            let Ok(files) = fs::read_dir(shard.path()) else {
                continue;
            };
            for file in files.flatten() {
                let p = file.path();
                let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                let Some((stem, _)) = fname.split_once(".cgsbin.tmp.") else {
                    continue;
                };
                if stem.len() != 64 || !stem.bytes().all(|b| b.is_ascii_hexdigit()) {
                    continue;
                }
                let Ok(meta) = file.metadata() else {
                    continue;
                };
                if !meta.is_file() {
                    continue;
                }
                let is_stale = meta
                    .modified()
                    .ok()
                    .and_then(|t| now.duration_since(t).ok())
                    .is_some_and(|age| age >= STALE_TMP_AGE);
                if is_stale {
                    let _ = fs::remove_file(&p);
                }
            }
        }
    }

    fn enforce_lru_budget(&self, keep_digest: &str) -> io::Result<()> {
        let _ = self.enforce_lru_budget_to(keep_digest, self.max_bytes);
        Ok(())
    }

    fn enforce_lru_budget_to(&self, keep_digest: &str, target_bytes: u64) -> (u64, u64, u64) {
        // Serialize eviction sweeps separately from `lru_lock` so concurrent `get()` /
        // `record_access()` calls never stall behind 256-shard directory scans or unlinks.
        let _evict_guard = self.evict_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut entries = self.scan_entries();
        let mut total_bytes: u64 = entries.iter().fold(0u64, |acc, e| acc.saturating_add(e.size));
        if total_bytes <= target_bytes {
            return (0, 0, total_bytes);
        }
        self.cleanup_stale_tmp_files();

        // Briefly lock `lru_lock` only to snapshot in-memory access sequence numbers in place.
        if let Ok(access_map) = self.lru_lock.lock() {
            for e in &mut entries {
                e.seq = access_map.get(&e.digest).copied().unwrap_or(0);
            }
        }

        // Sort oldest-used first: primary key is in-memory access sequence (0 if unseen since boot),
        // secondary key is filesystem mtime_ns.
        entries.sort_unstable_by_key(|e| (e.seq, e.mtime_ns));

        let mut evicted_files = 0u64;
        let mut freed_bytes = 0u64;
        let mut evicted_digests = Vec::new();
        for entry in entries {
            if total_bytes <= target_bytes {
                break;
            }
            if !keep_digest.is_empty() && entry.digest == keep_digest {
                continue;
            }
            if fs::remove_file(&entry.path).is_ok() {
                total_bytes = total_bytes.saturating_sub(entry.size);
                evicted_files += 1;
                freed_bytes = freed_bytes.saturating_add(entry.size);
                evicted_digests.push(entry.digest);
                self.evictions.fetch_add(1, Ordering::Relaxed);
            }
        }

        if !evicted_digests.is_empty() {
            if let Ok(mut access_map) = self.lru_lock.lock() {
                for digest in evicted_digests {
                    access_map.remove(&digest);
                }
            }
        }
        (evicted_files, freed_bytes, total_bytes)
    }
}

fn is_disk_full_error(err: &io::Error) -> bool {
    #[cfg(unix)]
    {
        err.kind() == io::ErrorKind::StorageFull || err.raw_os_error() == Some(libc::ENOSPC)
    }
    #[cfg(not(unix))]
    {
        err.kind() == io::ErrorKind::StorageFull
    }
}

struct DiskEntryMeta {
    path: PathBuf,
    digest: String,
    size: u64,
    mtime_ns: u128,
    seq: u64,
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
    0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
    0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
    0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
    0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
];

const SHA256_H0: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
    0x5be0cd19,
];

#[inline]
fn sha256_compress_block(h: &mut [u32; 8], chunk: &[u8; 64]) {
    let mut w = [0u32; 64];
    for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
        w[i] = u32::from_be_bytes(*word);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = hh
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        hh = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    h[0] = h[0].wrapping_add(a);
    h[1] = h[1].wrapping_add(b);
    h[2] = h[2].wrapping_add(c);
    h[3] = h[3].wrapping_add(d);
    h[4] = h[4].wrapping_add(e);
    h[5] = h[5].wrapping_add(f);
    h[6] = h[6].wrapping_add(g);
    h[7] = h[7].wrapping_add(hh);
}

/// Stack-buffered incremental FIPS 180-4 SHA-256 hasher (zero heap allocations during updates).
pub(crate) struct Sha256Hasher {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Sha256Hasher {
    #[inline]
    pub(crate) fn new() -> Self {
        Self {
            state: SHA256_H0,
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    #[inline]
    pub(crate) fn update(&mut self, mut data: &[u8]) {
        if data.is_empty() {
            return;
        }
        self.total_bytes = self.total_bytes.wrapping_add(data.len() as u64);

        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            if data.len() < need {
                self.buf[self.buf_len..self.buf_len + data.len()].copy_from_slice(data);
                self.buf_len += data.len();
                return;
            }
            self.buf[self.buf_len..64].copy_from_slice(&data[..need]);
            sha256_compress_block(&mut self.state, &self.buf);
            self.buf_len = 0;
            data = &data[need..];
        }

        let (chunks, rem) = data.as_chunks::<64>();
        for block in chunks {
            sha256_compress_block(&mut self.state, block);
        }

        if !rem.is_empty() {
            self.buf[..rem.len()].copy_from_slice(rem);
            self.buf_len = rem.len();
        }
    }

    #[inline]
    pub(crate) fn finalize_hex(mut self) -> String {
        const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";
        let bit_len = self.total_bytes.wrapping_mul(8);

        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;

        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            sha256_compress_block(&mut self.state, &self.buf);
            self.buf_len = 0;
        }

        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        sha256_compress_block(&mut self.state, &self.buf);

        let mut hex = [0u8; 64];
        for (wi, word) in self.state.into_iter().enumerate() {
            let bytes = word.to_be_bytes();
            let base = wi * 8;
            hex[base] = HEX_LOWER[(bytes[0] >> 4) as usize];
            hex[base + 1] = HEX_LOWER[(bytes[0] & 0x0F) as usize];
            hex[base + 2] = HEX_LOWER[(bytes[1] >> 4) as usize];
            hex[base + 3] = HEX_LOWER[(bytes[1] & 0x0F) as usize];
            hex[base + 4] = HEX_LOWER[(bytes[2] >> 4) as usize];
            hex[base + 5] = HEX_LOWER[(bytes[2] & 0x0F) as usize];
            hex[base + 6] = HEX_LOWER[(bytes[3] >> 4) as usize];
            hex[base + 7] = HEX_LOWER[(bytes[3] & 0x0F) as usize];
        }
        String::from_utf8(hex.to_vec()).expect("64 lowercase ASCII hex bytes")
    }
}

impl Write for Sha256Hasher {
    #[inline]
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.update(buf);
        Ok(buf.len())
    }

    #[inline]
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Pure-Rust FIPS 180-4 SHA-256 returning a lowercase 64-character hex string.
pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256Hasher::new();
    hasher.update(data);
    hasher.finalize_hex()
}

/// Streaming SHA-256 of a file (lowercase hex); never holds more than one read buffer in memory,
/// so multi-GB simulation bundles can be fingerprinted.
pub fn sha256_file_hex(path: &Path) -> io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256Hasher::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::time::{Duration, SystemTime};

    fn unique_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("cgs-derived-test-{tag}-{nanos}-{seq}"))
    }

    #[test]
    fn test_sha256_file_hex_matches_buffer_hash_across_read_chunks() {
        let dir = unique_temp_dir("sha-file");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("blob.bin");
        // Longer than the 1 MiB read chunk and not a multiple of it or of the 64-byte block.
        let data: Vec<u8> = (0..(2 * (1 << 20) + 37)).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &data).unwrap();
        assert_eq!(sha256_file_hex(&path).unwrap(), sha256_hex(&data));
        assert!(sha256_file_hex(&dir.join("missing.bin")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_sha256_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_derived_cache_atomic_write_fast_hit_and_invalidation_on_mtime_or_size() {
        let root = unique_temp_dir("invalidate");
        fs::create_dir_all(&root).unwrap();
        let src_file = root.join("sim_snapshot.hdf5");
        let set_mtime = |path: &Path, secs: u64| {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(secs))
                .unwrap();
        };
        fs::write(&src_file, b"initial-hdf5-bytes-v1").unwrap();
        set_mtime(&src_file, 1_700_000_000);

        let cache = DerivedDiskCache::new(&root);
        let key1 = DerivedCacheKey::from_path(&src_file, "field=nH|n=128|lvl=L0").unwrap();
        assert!(cache.get(&key1).is_none());

        let payload = vec![42u8; 64 * 1024];
        cache.put(&key1, &payload).unwrap();

        let hit = cache.get(&key1).expect("derived cache should hit");
        assert_eq!(hit, payload);

        // Mutate file size -> key must change and cache must miss
        fs::write(&src_file, b"updated-hdf5-bytes-v2-longer").unwrap();
        set_mtime(&src_file, 1_700_000_010);
        let key2 = DerivedCacheKey::from_path(&src_file, "field=nH|n=128|lvl=L0").unwrap();
        assert_ne!(key1.digest_hex(), key2.digest_hex());
        assert!(
            cache.get(&key2).is_none(),
            "Cache must invalidate automatically when source file size/mtime changes"
        );

        // Mutate mtime with identical size -> key must also change
        let key2_same_size_before = key2.clone();
        fs::write(&src_file, b"xxxxxxx-hdf5-bytes-v3-longer").unwrap();
        set_mtime(&src_file, 1_700_000_020);
        let key3 = DerivedCacheKey::from_path(&src_file, "field=nH|n=128|lvl=L0").unwrap();
        assert_eq!(key3.file_size, key2_same_size_before.file_size);
        assert_ne!(
            key3.mtime_nanos, key2_same_size_before.mtime_nanos,
            "mtime_nanos should advance on rewrite"
        );
        assert_ne!(key3.digest_hex(), key2_same_size_before.digest_hex());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_lru_eviction_under_budget() {
        let root = unique_temp_dir("lru");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(4096);

        let k1 = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "L0");
        let k2 = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "L1");
        let k3 = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "L2");
        let k4 = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "L3");

        let blob = vec![7u8; 1500];
        cache.put(&k1, &blob).unwrap();
        cache.put(&k2, &blob).unwrap();
        // Touch k1 so k2 becomes the least-recently-used entry
        assert!(cache.get(&k1).is_some());

        // Insert k3 (4500 > 4096) -> should evict k2 while preserving k1 and k3
        cache.put(&k3, &blob).unwrap();
        assert!(cache.get(&k1).is_some(), "Recently read k1 should survive LRU eviction");
        assert!(cache.get(&k3).is_some(), "Newly written k3 should survive");
        assert!(cache.get(&k2).is_none(), "Oldest unused k2 should be evicted");

        // Insert k4 -> total stays <= 4096
        cache.put(&k4, &blob).unwrap();
        let stats = cache.stats();
        assert!(
            stats.total_bytes <= 4096,
            "Total derived cache bytes {} exceeded budget 4096",
            stats.total_bytes
        );
        assert!(stats.evictions >= 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_json_roundtrip() {
        #[derive(Debug, PartialEq, Serialize, Deserialize)]
        struct ProfileStub {
            halo: String,
            bins: Vec<f64>,
        }
        let root = unique_temp_dir("json");
        let cache = DerivedDiskCache::new(&root);
        let key = DerivedCacheKey::from_parts("demo-cgm", 100_000, 0, "radial-profiles:n=24");
        let stub = ProfileStub {
            halo: "TNG50-488530".to_string(),
            bins: vec![1.0, 2.5, 5.0],
        };
        cache.put_json(&key, &stub).unwrap();
        let loaded: ProfileStub = cache.get_json(&key).expect("JSON derived entry should hit");
        assert_eq!(loaded, stub);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_concurrent_reads_and_lru_eviction() {
        use std::sync::Arc;

        let root = unique_temp_dir("concurrent-lru");
        let cache = Arc::new(DerivedDiskCache::new(&root).with_max_bytes(4096));
        let hot_key = DerivedCacheKey::from_parts("sim.bin", 1, 1, "hot");
        cache.put(&hot_key, &vec![42u8; 1024]).unwrap();

        let reader_cache = Arc::clone(&cache);
        let reader_key = hot_key.clone();
        let reader = std::thread::spawn(move || {
            for _ in 0..20 {
                let _ = reader_cache.get(&reader_key);
            }
        });

        for i in 0..12 {
            let k = DerivedCacheKey::from_parts("sim.bin", 1, 1, format!("entry-{i}"));
            cache.put(&k, &vec![i as u8; 1500]).unwrap();
        }
        reader.join().unwrap();

        let stats = cache.stats();
        assert!(stats.total_bytes <= 4096);
        assert!(stats.evictions >= 6);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_with_max_mb() {
        let root = unique_temp_dir("max-mb");
        let cache = DerivedDiskCache::new(&root).with_max_mb(4);
        assert_eq!(cache.max_bytes(), 4 * 1024 * 1024);
        let cache_min = DerivedDiskCache::new(&root).with_max_mb(0);
        assert_eq!(cache_min.max_bytes(), 1024 * 1024);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn wave112b_derived_cache_golden_parity() {
        // 1. NIST FIPS 180-4 vectors + boundary block lengths (0, 55, 56, 63, 64, 65, 119, 128, 513)
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );

        let naive_sha256 = |data: &[u8]| -> String {
            let bit_len = (data.len() as u64).wrapping_mul(8);
            let mut padded = Vec::with_capacity((data.len() + 9 + 63) & !63);
            padded.extend_from_slice(data);
            padded.push(0x80);
            while (padded.len() % 64) != 56 {
                padded.push(0);
            }
            padded.extend_from_slice(&bit_len.to_be_bytes());
            let mut h = SHA256_H0;
            for block in padded.as_chunks::<64>().0 {
                sha256_compress_block(&mut h, block);
            }
            let mut out = String::with_capacity(64);
            for w in h {
                use std::fmt::Write as _;
                let _ = write!(&mut out, "{w:08x}");
            }
            out
        };

        for len in [0usize, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 513] {
            let payload: Vec<u8> = (0..len)
                .map(|i| (i.wrapping_mul(131).wrapping_add(17) & 0xFF) as u8)
                .collect();
            let expected = naive_sha256(&payload);
            assert_eq!(sha256_hex(&payload), expected, "mismatch at len={len}");

            // Verify incremental chunked streaming via io::Write across arbitrary split sizes
            for step in [1usize, 7, 19, 64, 100] {
                let mut stream = Sha256Hasher::new();
                for ch in payload.chunks(step) {
                    stream.write_all(ch).unwrap();
                }
                assert_eq!(
                    stream.finalize_hex(),
                    expected,
                    "streaming mismatch at len={len}, step={step}"
                );
            }
        }

        // 2. DerivedCacheKey::digest_hex bit-exact parity against concatenated payload reference
        let key = DerivedCacheKey::from_parts(
            "/scratch/sim/TNG50-1/snap_099.hdf5",
            987_654_321,
            1_712_345_678_901_234_567,
            "field=OVI|res=256|stretch=log",
        );
        let mut ref_payload = Vec::new();
        ref_payload.extend_from_slice(b"cgs-derived-v1\0");
        ref_payload.extend_from_slice(key.canonical_path.as_bytes());
        ref_payload.push(0);
        ref_payload.extend_from_slice(&key.file_size.to_le_bytes());
        ref_payload.extend_from_slice(&key.mtime_nanos.to_le_bytes());
        ref_payload.push(0);
        ref_payload.extend_from_slice(key.query_params.as_bytes());
        let expected_digest = naive_sha256(&ref_payload);
        assert_eq!(key.digest_hex(), expected_digest);

        // 3. Stack-formatted entry_path + zero-alloc repeat record_access + in-place LRU eviction parity
        let root = unique_temp_dir("wave112b-parity");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(3200);
        let expected_path = cache
            .dir()
            .join(&expected_digest[..2])
            .join(format!("{expected_digest}.cgsbin"));
        assert_eq!(cache.entry_path(&expected_digest), expected_path);

        let k_a = DerivedCacheKey::from_parts("snap.h5", 10, 1, "a");
        let k_b = DerivedCacheKey::from_parts("snap.h5", 10, 1, "b");
        let k_c = DerivedCacheKey::from_parts("snap.h5", 10, 1, "c");
        cache.put(&k_a, &[1u8; 1200]).unwrap();
        cache.put(&k_b, &[2u8; 1200]).unwrap();
        // Repeat hits update existing LRU map slot in-place without allocating new String keys
        for _ in 0..5 {
            assert_eq!(cache.get(&k_a).unwrap().len(), 1200);
        }
        cache.put(&k_c, &[3u8; 1200]).unwrap();
        assert!(cache.get(&k_a).is_some());
        assert!(cache.get(&k_c).is_some());
        assert!(cache.get(&k_b).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_get_updates_mtime_for_cross_restart_lru() {
        let root = unique_temp_dir("mtime-lru");
        let k_a = DerivedCacheKey::from_parts("snap.h5", 10, 1, "a");
        let k_b = DerivedCacheKey::from_parts("snap.h5", 10, 1, "b");
        let k_c = DerivedCacheKey::from_parts("snap.h5", 10, 1, "c");

        {
            let cache = DerivedDiskCache::new(&root).with_max_bytes(3200);
            cache.put(&k_a, &[1u8; 1200]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(25));
            cache.put(&k_b, &[2u8; 1200]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(25));
            // Touch k_a via get() so its mtime becomes newer than k_b
            assert!(cache.get(&k_a).is_some());
        }

        // Simulate restart with a fresh DerivedDiskCache (empty in-memory lru_lock)
        {
            let restarted = DerivedDiskCache::new(&root).with_max_bytes(3200);
            restarted.put(&k_c, &[3u8; 1200]).unwrap();
            assert!(
                restarted.get(&k_a).is_some(),
                "k_a was touched via get() before restart and must survive LRU eviction"
            );
            assert!(
                restarted.get(&k_b).is_none(),
                "k_b had older mtime and should be evicted after restart"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_clear_synchronized_with_concurrent_puts() {
        use std::sync::Arc;
        let root = unique_temp_dir("clear-race");
        let cache = Arc::new(DerivedDiskCache::new(&root).with_max_bytes(64 * 1024));

        let mut handles = Vec::new();
        for t in 0..4 {
            let c = Arc::clone(&cache);
            handles.push(std::thread::spawn(move || {
                for i in 0..25 {
                    let k = DerivedCacheKey::from_parts("snap.h5", 10, 1, format!("t{t}-{i}"));
                    c.put(&k, &[t as u8; 256]).expect("put_parts must not fail with ENOENT during clear()");
                }
            }));
        }
        for _ in 0..8 {
            cache.clear().expect("clear must succeed");
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        for h in handles {
            h.join().unwrap();
        }
        // Final clear leaves zero entries
        cache.clear().unwrap();
        assert_eq!(cache.stats().entry_count, 0);
        assert_eq!(cache.lru_len(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_rejects_oversized_entry_without_evicting_existing() {
        let root = unique_temp_dir("oversized");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(2048);
        let k_keep = DerivedCacheKey::from_parts("snap.h5", 10, 1, "keep");
        let k_big = DerivedCacheKey::from_parts("snap.h5", 10, 1, "big");

        cache.put(&k_keep, &[7u8; 1024]).unwrap();
        // Put a small entry under k_big first, then overwrite with an oversized payload
        cache.put(&k_big, &[8u8; 512]).unwrap();
        assert!(cache.get(&k_big).is_some());

        // Oversized write (> 2048 B) must be skipped, remove stale k_big, and keep k_keep intact
        cache.put(&k_big, &[9u8; 4096]).unwrap();
        assert!(
            cache.get(&k_big).is_none(),
            "oversized entry must not be stored and stale entry for same key must be removed"
        );
        assert_eq!(
            cache.get(&k_keep).as_deref(),
            Some(&[7u8; 1024][..]),
            "existing smaller entry must not be evicted by an oversized put"
        );
        let st = cache.stats();
        assert!(st.total_bytes <= cache.max_bytes());
        assert_eq!(st.entry_count, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_concurrent_get_and_clear_leaves_lru_empty() {
        use std::sync::Arc;
        let root = unique_temp_dir("get-clear-race");
        let cache = Arc::new(DerivedDiskCache::new(&root).with_max_bytes(64 * 1024));
        let keys: Vec<DerivedCacheKey> = (0..16)
            .map(|i| DerivedCacheKey::from_parts("snap.h5", 10, 1, format!("k{i}")))
            .collect();
        for k in &keys {
            cache.put(k, &[42u8; 256]).unwrap();
        }

        let c_reader = Arc::clone(&cache);
        let keys_r = keys.clone();
        let reader = std::thread::spawn(move || {
            for _ in 0..40 {
                for k in &keys_r {
                    let _ = c_reader.get(k);
                }
            }
        });
        for _ in 0..10 {
            let _ = cache.clear();
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        reader.join().unwrap();

        cache.clear().unwrap();
        assert_eq!(cache.stats().entry_count, 0);
        assert_eq!(
            cache.lru_len(),
            0,
            "lru_lock must have zero phantom digests after clear()"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_from_paths_invalidates_on_non_zero_shard_change() {
        let root = unique_temp_dir("multishard-key");
        fs::create_dir_all(&root).unwrap();
        let s0 = root.join("snap_000.0.hdf5");
        let s1 = root.join("snap_000.1.hdf5");
        fs::write(&s0, b"shard-0-data").unwrap();
        fs::write(&s1, b"shard-1-data").unwrap();

        let k1 = DerivedCacheKey::from_paths(&[&s0, &s1], "q=1").unwrap();
        // Modify shard 1 (same length, bumped mtime)
        let bumped = SystemTime::now() + Duration::from_secs(5);
        fs::OpenOptions::new()
            .write(true)
            .open(&s1)
            .unwrap()
            .set_modified(bumped)
            .unwrap();
        let k2 = DerivedCacheKey::from_paths(&[&s0, &s1], "q=1").unwrap();
        assert_ne!(
            k1.digest_hex(),
            k2.digest_hex(),
            "modifying shard 1 mtime must invalidate DerivedCacheKey::from_paths"
        );

        // Modify shard 1 size
        fs::write(&s1, b"shard-1-data-longer").unwrap();
        let k3 = DerivedCacheKey::from_paths(&[&s0, &s1], "q=1").unwrap();
        assert_ne!(k2.digest_hex(), k3.digest_hex());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_prune_to_bytes_updates_lru_and_evictions() {
        let root = unique_temp_dir("prune-to-bytes");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(64 * 1024);
        let k1 = DerivedCacheKey::from_parts("snap.h5", 10, 1, "1");
        let k2 = DerivedCacheKey::from_parts("snap.h5", 10, 1, "2");
        let k3 = DerivedCacheKey::from_parts("snap.h5", 10, 1, "3");
        cache.put(&k1, &[1u8; 1024]).unwrap();
        cache.put(&k2, &[2u8; 1024]).unwrap();
        cache.put(&k3, &[3u8; 1024]).unwrap();
        assert_eq!(cache.lru_len(), 3);

        let (evicted, freed, remaining) = cache.prune_to_bytes(1500);
        assert_eq!(evicted, 2);
        assert_eq!(freed, 2048);
        assert_eq!(remaining, 1024);
        assert_eq!(cache.lru_len(), 1);
        assert_eq!(cache.stats().evictions, 2);
        assert!(cache.get(&k3).is_some());
        assert!(cache.get(&k1).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn test_derived_cache_readonly_dir_returns_err_cleanly() {
        use std::os::unix::fs::PermissionsExt;
        // Skip if running as root (chmod 0o555 does not block root writes).
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let root = unique_temp_dir("readonly");
        let derived_dir = root.join("derived");
        fs::create_dir_all(&derived_dir).unwrap();
        fs::set_permissions(&derived_dir, fs::Permissions::from_mode(0o555)).unwrap();

        let cache = DerivedDiskCache::new(&root).with_max_bytes(16 * 1024);
        let k = DerivedCacheKey::from_parts("snap.h5", 10, 1, "ro");
        let res = cache.put(&k, b"hello");
        assert!(res.is_err(), "writing into read-only cache dir must return Err");
        assert_eq!(cache.stats().writes, 0);

        fs::set_permissions(&derived_dir, fs::Permissions::from_mode(0o755)).unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_entry_path_guards_traversal_and_short_digests() {
        let root = unique_temp_dir("entry-path-safe");
        let cache = DerivedDiskCache::new(&root);

        for bad in ["", "a", "../escape", "../../etc/passwd", "éééé"] {
            let p = cache.entry_path(bad);
            assert!(
                p.starts_with(cache.dir()),
                "entry_path({bad:?}) escaped cache dir: {}",
                p.display()
            );
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap();
            assert_eq!(stem.len(), 64);
            assert!(stem.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_get_json_recovers_corrupt_and_nan_entries() {
        #[derive(Debug, PartialEq, Serialize, Deserialize)]
        struct Payload {
            values: Vec<f64>,
        }
        let root = unique_temp_dir("json-recover");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(16 * 1024);

        // 1. Corrupt truncated JSON is evicted on read and counted as a miss.
        let k_corrupt = DerivedCacheKey::from_parts("snap.h5", 10, 1, "corrupt");
        cache.put(&k_corrupt, b"{\"values\":[1.0, ").unwrap();
        assert_eq!(cache.stats().entry_count, 1);
        assert!(cache.get_json::<Payload>(&k_corrupt).is_none());
        assert_eq!(cache.stats().hits, 0);
        assert_eq!(cache.stats().misses, 1);
        assert_eq!(cache.stats().entry_count, 0);
        assert_eq!(cache.lru_len(), 0);

        // 2. NaN/Inf floats serialize to JSON null via serde_json; reading back into Vec<f64>
        //    fails deserialization, removes the poisoned entry, and returns None cleanly.
        let k_nan = DerivedCacheKey::from_parts("snap.h5", 10, 1, "nan");
        let poisoned = Payload {
            values: vec![1.0, f64::NAN, f64::INFINITY],
        };
        cache.put_json(&k_nan, &poisoned).unwrap();
        assert_eq!(cache.stats().entry_count, 1);
        assert!(cache.get_json::<Payload>(&k_nan).is_none());
        assert_eq!(cache.stats().entry_count, 0);
        assert_eq!(cache.lru_len(), 0);

        // Subsequent valid write under the same key succeeds.
        let good = Payload {
            values: vec![1.0, 2.0, 3.0],
        };
        cache.put_json(&k_nan, &good).unwrap();
        assert_eq!(cache.get_json::<Payload>(&k_nan), Some(good));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_rejects_oversized_on_disk_entry_and_reaps_stale_tmp() {
        let root = unique_temp_dir("oversized-disk-and-tmp");
        let cache = DerivedDiskCache::new(&root).with_max_bytes(2048);

        // Plant an oversized file (> max_bytes) directly at a key path.
        let k_huge = DerivedCacheKey::from_parts("snap.h5", 10, 1, "huge-on-disk");
        let digest = k_huge.digest_hex();
        let target = cache.entry_path(&digest);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, vec![0xAAu8; 4096]).unwrap();
        assert!(cache.get(&k_huge).is_none());
        assert!(!target.exists(), "oversized entry on disk must be removed on get()");

        // Plant an old orphan tmp file and a fresh active tmp file.
        let stale_tmp = target.with_extension("cgsbin.tmp.99999.1");
        let fresh_tmp = target.with_extension("cgsbin.tmp.99999.2");
        fs::write(&stale_tmp, b"orphan").unwrap();
        fs::File::options()
            .write(true)
            .open(&stale_tmp)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(7200))
            .unwrap();
        fs::write(&fresh_tmp, b"in-flight").unwrap();

        // Trigger eviction sweep by inserting > max_bytes across two entries.
        let k1 = DerivedCacheKey::from_parts("snap.h5", 10, 1, "a");
        let k2 = DerivedCacheKey::from_parts("snap.h5", 10, 1, "b");
        cache.put(&k1, &[1u8; 1500]).unwrap();
        cache.put(&k2, &[2u8; 1500]).unwrap();
        assert!(!stale_tmp.exists(), "stale orphan tmp file must be reaped");
        assert!(fresh_tmp.exists(), "fresh in-flight tmp file must be preserved");
        assert!(cache.stats().total_bytes <= 2048);

        // Directory masquerading as .cgsbin is ignored by scan_entries and get().
        let k_dir = DerivedCacheKey::from_parts("snap.h5", 10, 1, "fake-dir");
        let dir_entry = cache.entry_path(&k_dir.digest_hex());
        fs::create_dir_all(&dir_entry).unwrap();
        assert!(cache.get(&k_dir).is_none());
        assert_eq!(cache.stats().entry_count, 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn test_derived_cache_rejects_symlink_entry_and_symlink_shard_dir() {
        use std::os::unix::fs::symlink;

        let root = unique_temp_dir("symlink-safety");
        let outside = root.join("outside.txt");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, b"secret-outside-data").unwrap();

        let cache = DerivedDiskCache::new(&root).with_max_bytes(16 * 1024);
        let k_link = DerivedCacheKey::from_parts("snap.h5", 10, 1, "sym-entry");
        let entry = cache.entry_path(&k_link.digest_hex());
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        symlink(&outside, &entry).unwrap();

        assert!(cache.get(&k_link).is_none(), "symlink cache entry must be rejected");
        assert!(!entry.exists() && fs::symlink_metadata(&entry).is_err());
        assert_eq!(fs::read(&outside).unwrap(), b"secret-outside-data");

        // Symlinked shard directory must be rejected by put() and get().
        let k_dir_link = DerivedCacheKey::from_parts("snap.h5", 10, 1, "sym-shard-dir");
        let target_in_dir = cache.entry_path(&k_dir_link.digest_hex());
        let shard_dir = target_in_dir.parent().unwrap();
        let outside_dir = root.join("outside_dir");
        fs::create_dir_all(&outside_dir).unwrap();
        if shard_dir.exists() {
            fs::remove_dir_all(shard_dir).unwrap();
        }
        symlink(&outside_dir, shard_dir).unwrap();

        assert!(cache.put(&k_dir_link, b"nope").is_err());
        assert!(cache.get(&k_dir_link).is_none());
        assert!(fs::read_dir(&outside_dir).unwrap().next().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_derived_cache_key_disambiguates_query_and_rejects_empty_paths() {
        assert!(DerivedCacheKey::from_paths::<&Path>(&[], "q=1").is_err());
        let a = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "field=nH|r=10");
        let b = DerivedCacheKey::from_parts("/sim/a.h5", 100, 1, "field=nH|r=20");
        let c = DerivedCacheKey::from_parts("/sim/a.h5", 101, 1, "field=nH|r=10");
        let d = DerivedCacheKey::from_parts("/sim/a.h5", 100, 2, "field=nH|r=10");
        let digests = [a.digest_hex(), b.digest_hex(), c.digest_hex(), d.digest_hex()];
        let unique: std::collections::HashSet<&str> = digests.iter().map(String::as_str).collect();
        assert_eq!(unique.len(), 4);
    }
}
