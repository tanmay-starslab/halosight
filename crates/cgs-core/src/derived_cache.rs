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
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

/// Default persistent derived cache budget (`512 MB`), overridable via `CGS_DERIVED_CACHE_MAX_MB`.
pub const DEFAULT_DERIVED_CACHE_MAX_MB: u64 = 512;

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
        let mut payload =
            Vec::with_capacity(self.canonical_path.len() + self.query_params.len() + 40);
        payload.extend_from_slice(b"cgs-derived-v1\0");
        payload.extend_from_slice(self.canonical_path.as_bytes());
        payload.push(0);
        payload.extend_from_slice(&self.file_size.to_le_bytes());
        payload.extend_from_slice(&self.mtime_nanos.to_le_bytes());
        payload.push(0);
        payload.extend_from_slice(self.query_params.as_bytes());
        sha256_hex(&payload)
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
        }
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

    fn entry_path(&self, digest: &str) -> PathBuf {
        let shard = &digest[..2];
        self.dir.join(shard).join(format!("{digest}.cgsbin"))
    }

    fn record_access(&self, digest: &str) {
        let seq = self.access_seq.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.lru_lock.lock() {
            map.insert(digest.to_string(), seq);
        }
    }

    /// Look up raw cached bytes for `key`. Updates LRU recency on hit.
    pub fn get(&self, key: &DerivedCacheKey) -> Option<Vec<u8>> {
        let digest = key.digest_hex();
        let path = self.entry_path(&digest);
        match fs::read(&path) {
            Ok(bytes) => {
                self.hits.fetch_add(1, Ordering::Relaxed);
                self.record_access(&digest);
                Some(bytes)
            }
            Err(_) => {
                self.misses.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    /// Atomically persist `bytes` under `key` (`tmp + rename`) and enforce LRU disk quota.
    pub fn put(&self, key: &DerivedCacheKey, bytes: &[u8]) -> io::Result<()> {
        let digest = key.digest_hex();
        let target = self.entry_path(&digest);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }

        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let tmp_path = target.with_extension(format!("cgsbin.tmp.{pid}.{seq}"));

        {
            let mut file = fs::File::create(&tmp_path)?;
            file.write_all(bytes)?;
            file.flush()?;
        }

        if let Err(err) = fs::rename(&tmp_path, &target) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        self.writes.fetch_add(1, Ordering::Relaxed);
        self.record_access(&digest);
        let _ = self.enforce_lru_budget(&digest);
        Ok(())
    }

    /// Look up and deserialize a JSON-encoded derived product.
    pub fn get_json<T: DeserializeOwned>(&self, key: &DerivedCacheKey) -> Option<T> {
        let bytes = self.get(key)?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Serialize and atomically store a JSON-encoded derived product.
    pub fn put_json<T: Serialize>(&self, key: &DerivedCacheKey, value: &T) -> io::Result<()> {
        let bytes = serde_json::to_vec(value)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        self.put(key, &bytes)
    }

    /// Remove all entries from `<cache_root>/derived`.
    pub fn clear(&self) -> io::Result<()> {
        if self.dir.exists() {
            fs::remove_dir_all(&self.dir)?;
        }
        if let Ok(mut map) = self.lru_lock.lock() {
            map.clear();
        }
        Ok(())
    }

    /// Scan `<cache_root>/derived` and return entry count, total bytes, and counters.
    pub fn stats(&self) -> DerivedCacheStats {
        let entries = self.scan_entries();
        let total_bytes: u64 = entries.iter().map(|e| e.size).sum();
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
            if !shard_path.is_dir() {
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
                if !fname.ends_with(".cgsbin") {
                    continue;
                }
                let digest = fname.trim_end_matches(".cgsbin").to_string();
                if let Ok(meta) = file.metadata() {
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
                    });
                }
            }
        }
        out
    }

    fn enforce_lru_budget(&self, keep_digest: &str) -> io::Result<()> {
        // Serialize eviction sweeps separately from `lru_lock` so concurrent `get()` /
        // `record_access()` calls never stall behind 256-shard directory scans or unlinks.
        let Ok(_evict_guard) = self.evict_lock.lock() else {
            return Ok(());
        };
        let entries = self.scan_entries();
        let mut total_bytes: u64 = entries.iter().map(|e| e.size).sum();
        if total_bytes <= self.max_bytes {
            return Ok(());
        }

        // Briefly lock `lru_lock` only to snapshot in-memory access sequence numbers.
        let mut ranked: Vec<(u64, DiskEntryMeta)> = {
            let access_map = self.lru_lock.lock().ok();
            entries
                .into_iter()
                .map(|e| {
                    let seq = access_map
                        .as_ref()
                        .and_then(|m| m.get(&e.digest).copied())
                        .unwrap_or(0);
                    (seq, e)
                })
                .collect()
        };

        // Sort oldest-used first: primary key is in-memory access sequence (0 if unseen since boot),
        // secondary key is filesystem mtime_ns.
        ranked.sort_by_key(|(seq, e)| (*seq, e.mtime_ns));

        let mut evicted_digests = Vec::new();
        for (_seq, entry) in ranked {
            if total_bytes <= self.max_bytes {
                break;
            }
            if entry.digest == keep_digest {
                continue;
            }
            if fs::remove_file(&entry.path).is_ok() {
                total_bytes = total_bytes.saturating_sub(entry.size);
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
        Ok(())
    }
}

struct DiskEntryMeta {
    path: PathBuf,
    digest: String,
    size: u64,
    mtime_ns: u128,
}

/// Pure-Rust FIPS 180-4 SHA-256 returning a lowercase 64-character hex string.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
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

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((data.len() + 9 + 63) & !63);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.as_chunks::<64>().0 {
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

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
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

    let mut hex = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{word:08x}");
    }
    hex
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
}
