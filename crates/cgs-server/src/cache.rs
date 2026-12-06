//! Bounded LRU+TTL in-memory caches and per-host upstream circuit breaker.

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

/// Default consecutive upstream failure count before tripping a host circuit breaker.
pub const DEFAULT_CB_FAILURE_THRESHOLD: u32 = 3;
/// Default open-circuit cooldown before allowing a half-open probe request.
pub const DEFAULT_CB_COOLDOWN: Duration = Duration::from_secs(60);

/// Result of a read-lock (`&self`) lookup on [`LruTtlCache`].
#[derive(Debug, PartialEq, Eq)]
pub enum FreshLookup<V> {
    /// Entry was present and fresh; its LRU recency atomics were updated lock-free.
    Hit(V),
    /// Entry was not present in the cache.
    Miss,
    /// Entry was present but expired; caller should upgrade to a write lock to evict it.
    Expired,
}

#[derive(Debug)]
struct CacheEntry<V> {
    value: V,
    created_at: Instant,
    /// Nanoseconds since `LruTtlCache::epoch`, updated atomically on read-lock hits.
    last_access_ns: AtomicU64,
    /// Monotonic access sequence, updated atomically on read-lock hits.
    access_seq: AtomicU64,
    byte_size: usize,
}

/// Bounded LRU + TTL in-memory cache enforcing both a maximum entry count and a maximum byte
/// budget. Active entries refresh `last_access_ns` and `access_seq` atomically so hot reads can
/// run under an `RwLock::read()` guard without serializing concurrent readers.
#[derive(Debug)]
pub struct LruTtlCache<K, V> {
    entries: HashMap<K, CacheEntry<V>>,
    max_entries: usize,
    max_bytes: usize,
    total_bytes: usize,
    ttl: Duration,
    epoch: Instant,
    seq: AtomicU64,
}

impl<K, V> LruTtlCache<K, V>
where
    K: Eq + Hash + Clone,
{
    pub fn new(max_entries: usize, max_bytes: usize, ttl: Duration) -> Self {
        Self {
            entries: HashMap::new(),
            max_entries,
            max_bytes,
            total_bytes: 0,
            ttl,
            epoch: Instant::now(),
            seq: AtomicU64::new(0),
        }
    }

    #[inline]
    fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }

    #[inline]
    fn now_ns(&self, now: Instant) -> u64 {
        now.saturating_duration_since(self.epoch)
            .as_nanos()
            .min(u64::MAX as u128) as u64
    }

    #[inline]
    fn is_expired(&self, entry: &CacheEntry<V>, now: Instant) -> bool {
        now.saturating_duration_since(entry.created_at) >= self.ttl
    }

    /// Read-lock-friendly lookup (`&self`): refreshes LRU recency atomically on a fresh hit
    /// without requiring `&mut self`, returning [`FreshLookup::Expired`] only when a write-lock
    /// upgrade is needed to lazily evict the expired entry.
    pub fn get_if_fresh(&self, key: &K) -> FreshLookup<V>
    where
        V: Clone,
    {
        self.get_if_fresh_at(key, Instant::now())
    }

    /// Clock-injectable read-lock-friendly lookup for deterministic testing.
    pub fn get_if_fresh_at(&self, key: &K, now: Instant) -> FreshLookup<V>
    where
        V: Clone,
    {
        let Some(entry) = self.entries.get(key) else {
            return FreshLookup::Miss;
        };
        if self.is_expired(entry, now) {
            return FreshLookup::Expired;
        }
        let seq = self.next_seq();
        entry
            .last_access_ns
            .store(self.now_ns(now), Ordering::Relaxed);
        entry.access_seq.store(seq, Ordering::Relaxed);
        FreshLookup::Hit(entry.value.clone())
    }

    /// Look up `key`, refreshing `last_access` on hit. Expired entries are removed on access.
    pub fn get(&mut self, key: &K) -> Option<&V> {
        self.get_at(key, Instant::now())
    }

    /// Clock-injectable lookup for deterministic testing.
    pub fn get_at(&mut self, key: &K, now: Instant) -> Option<&V> {
        let expired = self
            .entries
            .get(key)
            .is_some_and(|e| self.is_expired(e, now));
        if expired {
            if let Some(removed) = self.entries.remove(key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
            }
            return None;
        }
        let seq = self.next_seq();
        let now_ns = self.now_ns(now);
        let entry = self.entries.get(key)?;
        entry.last_access_ns.store(now_ns, Ordering::Relaxed);
        entry.access_seq.store(seq, Ordering::Relaxed);
        Some(&entry.value)
    }

    /// Look up and clone the value, also reporting how many expired entries were evicted (`0` or `1`).
    pub fn get_tracked(&mut self, key: &K) -> (Option<V>, usize)
    where
        V: Clone,
    {
        self.get_tracked_at(key, Instant::now())
    }

    /// Clock-injectable tracked lookup for deterministic testing.
    pub fn get_tracked_at(&mut self, key: &K, now: Instant) -> (Option<V>, usize)
    where
        V: Clone,
    {
        let expired = self
            .entries
            .get(key)
            .is_some_and(|e| self.is_expired(e, now));
        if expired {
            if let Some(removed) = self.entries.remove(key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
            }
            return (None, 1);
        }
        let seq = self.next_seq();
        let now_ns = self.now_ns(now);
        if let Some(entry) = self.entries.get(key) {
            entry.last_access_ns.store(now_ns, Ordering::Relaxed);
            entry.access_seq.store(seq, Ordering::Relaxed);
            (Some(entry.value.clone()), 0)
        } else {
            (None, 0)
        }
    }

    /// Insert or replace `key` with `value` and estimated `byte_size`.
    /// Returns the number of entries evicted (expired purges + LRU evictions).
    pub fn insert(&mut self, key: K, value: V, byte_size: usize) -> usize {
        self.insert_at(key, value, byte_size, Instant::now())
    }

    /// Clock-injectable insert for deterministic testing.
    pub fn insert_at(&mut self, key: K, value: V, byte_size: usize, now: Instant) -> usize {
        if self.max_entries == 0 || byte_size > self.max_bytes {
            // Evict any stale entry under `key` before rejecting an oversized update.
            if let Some(old) = self.entries.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(old.byte_size);
                return 1;
            }
            return 0;
        }

        let mut evicted = self.purge_expired_at(now);

        if let Some(old) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.byte_size);
        }

        while self.entries.len() >= self.max_entries
            || self.total_bytes.saturating_add(byte_size) > self.max_bytes
        {
            let Some(victim_key) = self
                .entries
                .iter()
                .min_by_key(|(_, e)| {
                    (
                        e.last_access_ns.load(Ordering::Relaxed),
                        e.access_seq.load(Ordering::Relaxed),
                    )
                })
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&victim_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
                evicted += 1;
            }
        }

        let seq = self.next_seq();
        let now_ns = self.now_ns(now);
        self.total_bytes = self.total_bytes.saturating_add(byte_size);
        self.entries.insert(
            key,
            CacheEntry {
                value,
                created_at: now,
                last_access_ns: AtomicU64::new(now_ns),
                access_seq: AtomicU64::new(seq),
                byte_size,
            },
        );
        evicted
    }

    /// Non-mutating freshness check (does not refresh LRU recency).
    pub fn contains_fresh(&self, key: &K) -> bool {
        self.contains_fresh_at(key, Instant::now())
    }

    pub fn contains_fresh_at(&self, key: &K, now: Instant) -> bool {
        self.entries
            .get(key)
            .is_some_and(|e| !self.is_expired(e, now))
    }

    pub fn purge_expired_at(&mut self, now: Instant) -> usize {
        let expired_keys: Vec<K> = self
            .entries
            .iter()
            .filter(|(_, e)| self.is_expired(e, now))
            .map(|(k, _)| k.clone())
            .collect();
        let mut evicted = 0usize;
        for k in expired_keys {
            if let Some(removed) = self.entries.remove(&k) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
                evicted += 1;
            }
        }
        evicted
    }

    pub fn remove(&mut self, key: &K) -> Option<V> {
        let removed = self.entries.remove(key)?;
        self.total_bytes = self.total_bytes.saturating_sub(removed.byte_size);
        Some(removed.value)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[inline]
    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    #[inline]
    pub fn max_entries(&self) -> usize {
        self.max_entries
    }

    #[inline]
    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    #[inline]
    pub fn ttl(&self) -> Duration {
        self.ttl
    }
}

/// Read-lock-first lookup helper for an `RwLock<LruTtlCache<K, V>>`.
///
/// Serves both fresh hits and misses under `.read()` lock (refreshing LRU atomics lock-free on
/// hit), upgrading to `.write()` ONLY when an entry is expired and needs lazy eviction.
pub fn lookup_rwlock_cache<K, V>(lock: &RwLock<LruTtlCache<K, V>>, key: &K) -> (Option<V>, usize)
where
    K: Eq + Hash + Clone,
    V: Clone,
{
    let fresh = match lock.read() {
        Ok(guard) => guard.get_if_fresh(key),
        Err(_) => return (None, 0),
    };
    match fresh {
        FreshLookup::Hit(v) => (Some(v), 0),
        FreshLookup::Miss => (None, 0),
        FreshLookup::Expired => match lock.write() {
            Ok(mut guard) => guard.get_tracked(key),
            Err(_) => (None, 0),
        },
    }
}

/// Circuit breaker state for an upstream host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CircuitState {
    Closed,
    Open,
    HalfOpen,
}

/// Maximum number of distinct host entries retained in [`CircuitBreakerRegistry`].
pub const MAX_CIRCUIT_BREAKER_HOSTS: usize = 512;

#[derive(Debug, Clone, Default)]
struct HostCircuit {
    consecutive_failures: u32,
    open_until: Option<Instant>,
    probe_in_flight: bool,
    probe_generation: u64,
    last_activity: Option<Instant>,
}

/// RAII permit issued by [`CircuitBreakerRegistry::allow_request`].
///
/// If this permit was issued for a half-open probe and is dropped without calling
/// [`CircuitPermit::record_success`] or [`CircuitPermit::record_failure`] (e.g., if an
/// async HTTP handler is cancelled mid-flight), `Drop` clears `probe_in_flight` so the
/// circuit cannot permanently wedge in `HalfOpen`.
#[derive(Debug)]
pub struct CircuitPermit {
    registry: CircuitBreakerRegistry,
    key: String,
    probe_generation: Option<u64>,
    settled: bool,
}

impl CircuitPermit {
    /// Record a successful/reachable upstream response, resetting the host circuit to `Closed`
    /// only if this permit is still valid for the circuit's current state/generation.
    pub fn record_success(mut self) {
        self.settled = true;
        self.registry
            .record_permit_success(&self.key, self.probe_generation);
    }

    /// Record an upstream failure, enforcing state/generation checks so stale permits cannot
    /// interfere with an `Open` circuit or an active `HalfOpen` probe.
    pub fn record_failure(mut self) {
        self.settled = true;
        self.registry
            .record_permit_failure_at(&self.key, self.probe_generation, Instant::now());
    }

    /// Record an upstream failure at an explicit timestamp (primarily for deterministic tests).
    pub fn record_failure_at(mut self, now: Instant) {
        self.settled = true;
        self.registry
            .record_permit_failure_at(&self.key, self.probe_generation, now);
    }
}

impl Drop for CircuitPermit {
    fn drop(&mut self) {
        if !self.settled {
            if let Some(gen) = self.probe_generation {
                if let Ok(mut guard) = self.registry.hosts.lock() {
                    if let Some(entry) = guard.get_mut(&self.key) {
                        if entry.probe_in_flight && entry.probe_generation == gen {
                            entry.probe_in_flight = false;
                        }
                    }
                }
            }
        }
    }
}

/// Lightweight per-host circuit breaker:
/// `failure_threshold` consecutive failures -> open for `cooldown` -> single half-open probe
/// -> auto-reset on success or re-open on failure.
#[derive(Debug, Clone)]
pub struct CircuitBreakerRegistry {
    failure_threshold: u32,
    cooldown: Duration,
    max_hosts: usize,
    hosts: Arc<Mutex<HashMap<String, HostCircuit>>>,
}

impl Default for CircuitBreakerRegistry {
    fn default() -> Self {
        Self::new(DEFAULT_CB_FAILURE_THRESHOLD, DEFAULT_CB_COOLDOWN)
    }
}

impl CircuitBreakerRegistry {
    pub fn new(failure_threshold: u32, cooldown: Duration) -> Self {
        Self::with_max_hosts(failure_threshold, cooldown, MAX_CIRCUIT_BREAKER_HOSTS)
    }

    pub fn with_max_hosts(failure_threshold: u32, cooldown: Duration, max_hosts: usize) -> Self {
        Self {
            failure_threshold: failure_threshold.max(1),
            cooldown,
            max_hosts: max_hosts.max(1),
            hosts: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Number of host circuits currently tracked in memory.
    pub fn tracked_host_count(&self) -> usize {
        self.hosts.lock().map(|g| g.len()).unwrap_or(0)
    }

    /// Check whether an upstream request to `host` should be attempted right now.
    /// Transitions an elapsed open circuit into half-open and returns an RAII [`CircuitPermit`]
    /// for the single probe request (or normal request when closed).
    pub fn allow_request(&self, host: &str) -> Option<CircuitPermit> {
        self.allow_request_at(host, Instant::now())
    }

    pub fn allow_request_at(&self, host: &str, now: Instant) -> Option<CircuitPermit> {
        let key = host.trim().to_ascii_lowercase();
        let Ok(mut guard) = self.hosts.lock() else {
            return Some(CircuitPermit {
                registry: self.clone(),
                key,
                probe_generation: None,
                settled: false,
            });
        };
        let Some(entry) = guard.get_mut(&key) else {
            return Some(CircuitPermit {
                registry: self.clone(),
                key,
                probe_generation: None,
                settled: false,
            });
        };
        if let Some(until) = entry.open_until {
            if now < until {
                return None;
            }
            // Cooldown elapsed -> allow a single half-open probe at a time.
            if entry.probe_in_flight {
                return None;
            }
            entry.probe_in_flight = true;
            entry.probe_generation = entry.probe_generation.wrapping_add(1);
            let gen = entry.probe_generation;
            return Some(CircuitPermit {
                registry: self.clone(),
                key,
                probe_generation: Some(gen),
                settled: false,
            });
        }
        Some(CircuitPermit {
            registry: self.clone(),
            key,
            probe_generation: None,
            settled: false,
        })
    }

    /// Record a successful upstream response, resetting the host circuit to `Closed`.
    pub fn record_success(&self, host: &str) {
        let key = host.trim().to_ascii_lowercase();
        if let Ok(mut guard) = self.hosts.lock() {
            // A closed circuit with zero consecutive failures is identical to an absent entry;
            // removing it keeps the host table compact for healthy upstreams.
            guard.remove(&key);
        }
    }

    /// Permit-aware success settlement:
    /// - A `Closed` permit (`probe_generation == None`) must NOT reset an `Open` or `HalfOpen`
    ///   circuit tripped by another concurrent request.
    /// - A `HalfOpen` probe permit (`probe_generation == Some(gen)`) only resets the circuit if
    ///   it still owns the active probe generation.
    fn record_permit_success(&self, key: &str, probe_generation: Option<u64>) {
        if let Ok(mut guard) = self.hosts.lock() {
            match probe_generation {
                None => {
                    if let Some(entry) = guard.get(key) {
                        if entry.open_until.is_some() || entry.probe_in_flight {
                            return;
                        }
                    }
                    guard.remove(key);
                }
                Some(gen) => {
                    if let Some(entry) = guard.get(key) {
                        if entry.probe_in_flight && entry.probe_generation == gen {
                            guard.remove(key);
                        }
                    }
                }
            }
        }
    }

    /// Permit-aware failure settlement:
    /// - A stale `Closed` permit (`probe_generation == None`) must NOT abort an active `HalfOpen`
    ///   probe or extend an already-`Open` breaker.
    /// - A `HalfOpen` probe permit (`probe_generation == Some(gen)`) only re-opens the circuit if
    ///   it still owns the active probe generation.
    fn record_permit_failure_at(&self, key: &str, probe_generation: Option<u64>, now: Instant) {
        let Ok(mut guard) = self.hosts.lock() else {
            return;
        };
        match probe_generation {
            None => {
                if let Some(entry) = guard.get(key) {
                    if entry.open_until.is_some() || entry.probe_in_flight {
                        return;
                    }
                }
            }
            Some(gen) => {
                let Some(entry) = guard.get_mut(key) else {
                    return;
                };
                if !(entry.probe_in_flight && entry.probe_generation == gen) {
                    return;
                }
                entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
                entry.last_activity = Some(now);
                entry.open_until = Some(now + self.cooldown);
                entry.probe_in_flight = false;
                return;
            }
        }
        drop(guard);
        self.record_failure_at(key, now);
    }

    /// Record an upstream failure. Trips the circuit after `failure_threshold` consecutive
    /// failures, or immediately re-opens if a half-open probe fails.
    pub fn record_failure(&self, host: &str) {
        self.record_failure_at(host, Instant::now());
    }

    pub fn record_failure_at(&self, host: &str, now: Instant) {
        let key = host.trim().to_ascii_lowercase();
        let Ok(mut guard) = self.hosts.lock() else {
            return;
        };
        if !guard.contains_key(&key) && guard.len() >= self.max_hosts {
            // 1. Prune entries whose cooldown has expired (or that never opened) and have no
            //    probe in flight and have been idle for longer than 4x cooldown.
            let stale_after = self.cooldown.saturating_mul(4);
            guard.retain(|_, v| {
                if v.probe_in_flight {
                    return true;
                }
                if v.open_until.is_some_and(|until| now < until) {
                    return true;
                }
                v.last_activity
                    .is_some_and(|ts| now.saturating_duration_since(ts) < stale_after)
            });
            // 2. If still at capacity, evict the least-recently-active host entry.
            while guard.len() >= self.max_hosts {
                let oldest_key = guard
                    .iter()
                    .min_by_key(|(_, v)| v.last_activity)
                    .map(|(k, _)| k.clone());
                if let Some(k) = oldest_key {
                    guard.remove(&k);
                } else {
                    break;
                }
            }
        }
        let entry = guard.entry(key).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        entry.last_activity = Some(now);
        if entry.probe_in_flight || entry.consecutive_failures >= self.failure_threshold {
            entry.open_until = Some(now + self.cooldown);
            entry.probe_in_flight = false;
        }
    }

    /// Inspect current circuit state for `host`.
    pub fn state(&self, host: &str) -> CircuitState {
        self.state_at(host, Instant::now())
    }

    pub fn state_at(&self, host: &str, now: Instant) -> CircuitState {
        let key = host.trim().to_ascii_lowercase();
        let Ok(guard) = self.hosts.lock() else {
            return CircuitState::Closed;
        };
        let Some(entry) = guard.get(&key) else {
            return CircuitState::Closed;
        };
        match entry.open_until {
            Some(until) if now < until => CircuitState::Open,
            Some(_) => CircuitState::HalfOpen,
            None => CircuitState::Closed,
        }
    }
}

/// Extract a normalized host (lowercase, optional port stripped) from an HTTP(S) URL.
pub fn extract_url_host(url: &str) -> String {
    let without_scheme = url
        .trim()
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or_else(|| url.trim());
    let authority = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("unknown");
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    if host_port.starts_with('[') {
        if let Some(end) = host_port.find(']') {
            return host_port[..=end].to_ascii_lowercase();
        }
    }
    host_port
        .split(':')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lru_ttl_cache_eviction_order_and_active_refresh() {
        let t0 = Instant::now();
        let mut cache = LruTtlCache::new(3, 1024, Duration::from_secs(60));

        assert_eq!(cache.insert_at("a", 1usize, 10, t0), 0);
        assert_eq!(cache.insert_at("b", 2usize, 10, t0 + Duration::from_millis(1)), 0);
        assert_eq!(cache.insert_at("c", 3usize, 10, t0 + Duration::from_millis(2)), 0);

        // Actively access "a" so "b" becomes the least recently used entry.
        assert_eq!(cache.get_at(&"a", t0 + Duration::from_millis(3)), Some(&1));

        // Inserting "d" must evict "b", NEVER the actively accessed "a".
        let evicted = cache.insert_at("d", 4usize, 10, t0 + Duration::from_millis(4));
        assert_eq!(evicted, 1);
        assert_eq!(cache.len(), 3);
        assert_eq!(cache.total_bytes(), 30);
        assert!(cache.get_at(&"b", t0 + Duration::from_millis(5)).is_none());
        assert_eq!(cache.get_at(&"a", t0 + Duration::from_millis(5)), Some(&1));
        assert_eq!(cache.get_at(&"c", t0 + Duration::from_millis(5)), Some(&3));
        assert_eq!(cache.get_at(&"d", t0 + Duration::from_millis(5)), Some(&4));
    }

    #[test]
    fn test_lru_ttl_cache_ttl_expiry() {
        let t0 = Instant::now();
        let mut cache = LruTtlCache::new(8, 1024, Duration::from_secs(10));

        cache.insert_at("k1", "v1", 32, t0);
        cache.insert_at("k2", "v2", 32, t0 + Duration::from_secs(5));

        assert_eq!(cache.get_at(&"k1", t0 + Duration::from_secs(9)), Some(&"v1"));
        // Even though "k1" was accessed at t+9s, its created_at is t0, so at t+10s it expires.
        let (val, expired_evictions) = cache.get_tracked_at(&"k1", t0 + Duration::from_secs(10));
        assert!(val.is_none());
        assert_eq!(expired_evictions, 1);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache.total_bytes(), 32);

        // "k2" is still fresh at t+10s, expires at t+15s.
        assert!(cache.contains_fresh_at(&"k2", t0 + Duration::from_secs(10)));
        assert!(!cache.contains_fresh_at(&"k2", t0 + Duration::from_secs(15)));
        assert_eq!(cache.purge_expired_at(t0 + Duration::from_secs(15)), 1);
        assert!(cache.is_empty());
        assert_eq!(cache.total_bytes(), 0);
    }

    #[test]
    fn test_lru_ttl_cache_byte_budget_capping() {
        let t0 = Instant::now();
        let mut cache = LruTtlCache::new(100, 100, Duration::from_secs(60));

        assert_eq!(cache.insert_at("k1", vec![1u8; 40], 40, t0), 0);
        assert_eq!(
            cache.insert_at("k2", vec![2u8; 40], 40, t0 + Duration::from_millis(1)),
            0
        );
        assert_eq!(cache.total_bytes(), 80);

        // Touch k1 so k2 is LRU
        assert!(cache.get_at(&"k1", t0 + Duration::from_millis(2)).is_some());

        // Inserting 50 bytes needs 30 bytes freed -> evicts k2 (40 bytes), leaving k1 + k3 = 90 bytes
        let evicted = cache.insert_at("k3", vec![3u8; 50], 50, t0 + Duration::from_millis(3));
        assert_eq!(evicted, 1);
        assert_eq!(cache.total_bytes(), 90);
        assert!(cache.total_bytes() <= cache.max_bytes());
        assert!(cache.contains_fresh_at(&"k1", t0 + Duration::from_millis(4)));
        assert!(!cache.contains_fresh_at(&"k2", t0 + Duration::from_millis(4)));
        assert!(cache.contains_fresh_at(&"k3", t0 + Duration::from_millis(4)));

        // Oversize item larger than max_bytes is rejected safely without corrupting cache
        assert_eq!(
            cache.insert_at("huge", vec![9u8; 200], 200, t0 + Duration::from_millis(5)),
            0
        );
        assert_eq!(cache.total_bytes(), 90);
    }

    #[test]
    fn test_circuit_breaker_trip_cooldown_probe_and_recovery() {
        let t0 = Instant::now();
        let cb = CircuitBreakerRegistry::new(3, Duration::from_secs(60));
        let host = "huggingface.co";

        assert_eq!(cb.state_at(host, t0), CircuitState::Closed);
        assert!(cb.allow_request_at(host, t0).is_some());

        // 2 failures -> still closed
        cb.record_failure_at(host, t0);
        cb.record_failure_at(host, t0 + Duration::from_secs(1));
        assert_eq!(cb.state_at(host, t0 + Duration::from_secs(1)), CircuitState::Closed);
        assert!(cb.allow_request_at(host, t0 + Duration::from_secs(1)).is_some());

        // 3rd consecutive failure -> trips open for 60s
        cb.record_failure_at(host, t0 + Duration::from_secs(2));
        assert_eq!(cb.state_at(host, t0 + Duration::from_secs(3)), CircuitState::Open);
        assert!(cb.allow_request_at(host, t0 + Duration::from_secs(3)).is_none());
        assert!(cb.allow_request_at(host, t0 + Duration::from_secs(61)).is_none());

        // Different host remains unaffected
        assert!(cb.allow_request_at("api.github.com", t0 + Duration::from_secs(3)).is_some());

        // After 60s cooldown -> HalfOpen allows exactly one probe
        let t_probe = t0 + Duration::from_secs(62);
        assert_eq!(cb.state_at(host, t_probe), CircuitState::HalfOpen);
        let probe = cb.allow_request_at(host, t_probe).expect("first half-open probe allowed");
        assert!(cb.allow_request_at(host, t_probe).is_none()); // concurrent second probe blocked

        // Failed half-open probe immediately re-opens circuit
        probe.record_failure_at(t_probe);
        assert_eq!(cb.state_at(host, t_probe + Duration::from_secs(1)), CircuitState::Open);
        assert!(cb.allow_request_at(host, t_probe + Duration::from_secs(1)).is_none());

        // Next cooldown expiry -> probe succeeds -> auto-resets to Closed
        let t_recover = t_probe + Duration::from_secs(60);
        let recover_probe = cb.allow_request_at(host, t_recover).expect("recovery probe allowed");
        recover_probe.record_success();
        assert_eq!(cb.state_at(host, t_recover), CircuitState::Closed);
        assert!(cb.allow_request_at(host, t_recover).is_some());
    }

    #[test]
    fn test_circuit_breaker_dropped_half_open_probe_releases_slot() {
        let t0 = Instant::now();
        let cb = CircuitBreakerRegistry::new(2, Duration::from_secs(30));
        let host = "galaxies.tanmaysingh.uk";

        cb.record_failure_at(host, t0);
        cb.record_failure_at(host, t0 + Duration::from_secs(1));
        assert_eq!(cb.state_at(host, t0 + Duration::from_secs(2)), CircuitState::Open);

        let t_probe = t0 + Duration::from_secs(32);
        {
            let _cancelled_probe = cb
                .allow_request_at(host, t_probe)
                .expect("first probe should be permitted");
            // While held, a second concurrent probe is rejected.
            assert!(cb.allow_request_at(host, t_probe).is_none());
            // `_cancelled_probe` is dropped without calling record_success/record_failure.
        }

        // Circuit must NOT remain wedged: a subsequent probe is immediately permitted.
        let retry_probe = cb
            .allow_request_at(host, t_probe + Duration::from_millis(10))
            .expect("probe slot must be released when previous permit drops unsettled");
        retry_probe.record_success();
        assert_eq!(cb.state_at(host, t_probe + Duration::from_millis(20)), CircuitState::Closed);
    }

    #[test]
    fn test_extract_url_host() {
        assert_eq!(
            extract_url_host("https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json"),
            "huggingface.co"
        );
        assert_eq!(
            extract_url_host("https://api.github.com/repos/tanmay-starslab/cosmic-gas-studio/releases/latest"),
            "api.github.com"
        );
        assert_eq!(extract_url_host("http://127.0.0.1:8795/api/health"), "127.0.0.1");
        assert_eq!(extract_url_host("http://[::1]:8795/api/health"), "[::1]");
    }

    #[test]
    fn test_circuit_breaker_bounds_hosts_and_cleans_up_on_success() {
        let t0 = Instant::now();
        let cb = CircuitBreakerRegistry::with_max_hosts(2, Duration::from_secs(10), 4);

        for i in 0..10 {
            let host = format!("host-{i}.example.com");
            cb.record_failure_at(&host, t0 + Duration::from_secs(i as u64));
            assert!(
                cb.tracked_host_count() <= 4,
                "tracked host count {} exceeded cap 4",
                cb.tracked_host_count()
            );
        }
        assert_eq!(cb.tracked_host_count(), 4);

        // Most recent hosts were kept; oldest hosts were evicted.
        cb.record_success("host-9.example.com");
        assert_eq!(cb.tracked_host_count(), 3);
        assert_eq!(
            cb.state_at("host-9.example.com", t0 + Duration::from_secs(11)),
            CircuitState::Closed
        );
    }

    #[test]
    fn test_lru_ttl_cache_read_lock_fresh_lookup_and_expiry_upgrade() {
        let lock = RwLock::new(LruTtlCache::new(2, 1024, Duration::from_secs(60)));
        let t0 = Instant::now();
        {
            let mut w = lock.write().unwrap();
            w.insert_at("a".to_string(), 1u32, 10, t0);
            w.insert_at("b".to_string(), 2u32, 10, t0 + Duration::from_secs(1));
        }

        // Read-lock hit on "a" refreshes its atomic LRU recency without taking a write lock
        {
            let r = lock.read().unwrap();
            assert_eq!(
                r.get_if_fresh_at(&"a".to_string(), t0 + Duration::from_secs(2)),
                FreshLookup::Hit(1u32)
            );
            assert_eq!(
                r.get_if_fresh_at(&"missing".to_string(), t0 + Duration::from_secs(2)),
                FreshLookup::Miss
            );
            assert_eq!(
                r.get_if_fresh_at(&"a".to_string(), t0 + Duration::from_secs(61)),
                FreshLookup::Expired
            );
        }

        // Inserting "c" must evict "b" (not "a", which was touched under read lock)
        {
            let mut w = lock.write().unwrap();
            let evicted = w.insert_at("c".to_string(), 3u32, 10, t0 + Duration::from_secs(3));
            assert_eq!(evicted, 1);
            assert!(w.contains_fresh_at(&"a".to_string(), t0 + Duration::from_secs(3)));
            assert!(!w.contains_fresh_at(&"b".to_string(), t0 + Duration::from_secs(3)));
            assert!(w.contains_fresh_at(&"c".to_string(), t0 + Duration::from_secs(3)));
        }

        // lookup_rwlock_cache serves fresh hit under read lock
        let (hit, ev) = lookup_rwlock_cache(&lock, &"a".to_string());
        assert_eq!(hit, Some(1u32));
        assert_eq!(ev, 0);
    }

    #[test]
    fn test_lru_cache_evicts_stale_key_on_oversized_overwrite() {
        let mut cache: LruTtlCache<String, String> =
            LruTtlCache::new(4, 100, Duration::from_secs(60));
        let t0 = Instant::now();
        assert_eq!(cache.insert_at("k".into(), "stale".into(), 40, t0), 0);
        assert_eq!(cache.total_bytes(), 40);
        assert!(cache.contains_fresh_at(&"k".into(), t0));

        // Overwrite with an entry larger than max_bytes (100): must evict stale "k"
        let evicted = cache.insert_at("k".into(), "too-big".into(), 150, t0 + Duration::from_secs(1));
        assert_eq!(evicted, 1);
        assert_eq!(cache.total_bytes(), 0);
        assert!(
            !cache.contains_fresh_at(&"k".into(), t0 + Duration::from_secs(1)),
            "stale cached value must be evicted on oversized overwrite"
        );
    }

    #[test]
    fn test_circuit_permit_stale_closed_cannot_reset_open_or_abort_half_open_probe() {
        let cb = CircuitBreakerRegistry::new(1, Duration::from_secs(30));
        let t0 = Instant::now();

        // Two concurrent Closed permits issued before failure
        let p1 = cb.allow_request_at("api.example.org", t0).unwrap();
        let p2 = cb.allow_request_at("api.example.org", t0).unwrap();
        let p3_stale_fail = cb.allow_request_at("api.example.org", t0).unwrap();

        // p1 fails and trips the circuit to Open
        p1.record_failure_at(t0);
        assert_eq!(cb.state_at("api.example.org", t0), CircuitState::Open);

        // Stale concurrent Closed permit p2 succeeds -> must NOT reset Open circuit!
        p2.record_success();
        assert_eq!(
            cb.state_at("api.example.org", t0),
            CircuitState::Open,
            "stale Closed permit success must not reset an Open circuit"
        );

        // Advance past cooldown -> HalfOpen probe permit issued
        let t1 = t0 + Duration::from_secs(31);
        assert_eq!(cb.state_at("api.example.org", t1), CircuitState::HalfOpen);
        let probe = cb.allow_request_at("api.example.org", t1).unwrap();
        // Second probe while first is in-flight is rejected
        assert!(cb.allow_request_at("api.example.org", t1).is_none());

        // Stale Closed permit p3 fails during active HalfOpen probe -> must NOT abort probe or re-open!
        p3_stale_fail.record_failure_at(t1);
        assert_eq!(
            cb.state_at("api.example.org", t1),
            CircuitState::HalfOpen,
            "stale Closed permit failure must not abort active HalfOpen probe"
        );
        // Active probe succeeding cleanly resets the breaker to Closed
        probe.record_success();
        assert_eq!(cb.state_at("api.example.org", t1), CircuitState::Closed);
    }
}
