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
        let expired = self.is_expired(self.entries.get(key)?, now);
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
        let expired = match self.entries.get(key) {
            None => return (None, 0),
            Some(e) => self.is_expired(e, now),
        };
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
        self.total_bytes = self.total_bytes.saturating_add(byte_size);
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

    /// Record an upstream failure that came with a wait time (`429`, `Retry-After`): the circuit
    /// opens at once and stays open for at least that long, up to one hour.
    pub fn record_retry_after(mut self, wait: Duration) {
        self.settled = true;
        let now = Instant::now();
        self.registry
            .record_permit_failure_at(&self.key, self.probe_generation, now);
        if let Ok(mut guard) = self.registry.hosts.lock() {
            if let Some(entry) = guard.get_mut(&self.key) {
                let until = now + wait.min(Duration::from_secs(3600));
                entry.open_until = Some(entry.open_until.map_or(until, |t| t.max(until)));
            }
        }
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

    #[inline]
    fn checked_open_until(&self, now: Instant) -> Instant {
        now.checked_add(self.cooldown)
            .or_else(|| now.checked_add(Duration::from_secs(365 * 86_400)))
            .unwrap_or(now)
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
            entry.last_activity = Some(now);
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
                entry.open_until = Some(self.checked_open_until(now));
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
            // 2. If still at capacity, evict the least-recently-active host entry,
            //    preferring entries without an active half-open probe.
            while guard.len() >= self.max_hosts {
                let oldest_key = guard
                    .iter()
                    .filter(|(_, v)| !v.probe_in_flight)
                    .min_by_key(|(_, v)| v.last_activity)
                    .or_else(|| guard.iter().min_by_key(|(_, v)| v.last_activity))
                    .map(|(k, _)| k.clone());
                if let Some(k) = oldest_key {
                    guard.remove(&k);
                } else {
                    break;
                }
            }
        }
        let open_until = self.checked_open_until(now);
        let entry = guard.entry(key).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        entry.last_activity = Some(now);
        if entry.probe_in_flight || entry.consecutive_failures >= self.failure_threshold {
            entry.open_until = Some(open_until);
            entry.probe_in_flight = false;
        }
    }

    /// How long the circuit of `host` stays open from now on; `None` when it is not open.
    pub fn open_for(&self, host: &str) -> Option<Duration> {
        let key = host.trim().to_ascii_lowercase();
        let until = self.hosts.lock().ok()?.get(&key)?.open_until?;
        until.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())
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
        .split(['/', '?', '#', '\\'])
        .next()
        .unwrap_or("unknown");
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    if host_port.starts_with('[') {
        return match host_port.find(']') {
            Some(end) if end > 1 => host_port[..=end].to_ascii_lowercase(),
            _ => "unknown".to_string(),
        };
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
            extract_url_host("https://api.github.com/repos/tanmay-starslab/halosight/releases/latest"),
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

    #[test]
    fn test_lru_ttl_cache_boundaries_zero_cap_zero_ttl_and_poisoned_rwlock() {
        let t0 = Instant::now();

        // max_entries == 0 rejects inserts safely
        let mut zero_entries = LruTtlCache::new(0, 1024, Duration::from_secs(60));
        assert_eq!(zero_entries.insert_at("k", 1u8, 1, t0), 0);
        assert!(zero_entries.is_empty());
        assert_eq!(zero_entries.total_bytes(), 0);

        // max_bytes == 0 accepts only zero-byte entries and rejects non-zero entries
        let mut zero_bytes = LruTtlCache::new(2, 0, Duration::from_secs(60));
        assert_eq!(zero_bytes.insert_at("z", (), 0, t0), 0);
        assert_eq!(zero_bytes.len(), 1);
        assert_eq!(zero_bytes.insert_at("nz", (), 1, t0), 0);
        assert_eq!(zero_bytes.len(), 1);

        // ttl == Duration::ZERO expires immediately on lookup
        let mut zero_ttl = LruTtlCache::new(2, 1024, Duration::ZERO);
        zero_ttl.insert_at("e", 7u8, 4, t0);
        assert_eq!(zero_ttl.get_tracked_at(&"e", t0), (None, 1));
        assert!(zero_ttl.is_empty());
        assert_eq!(zero_ttl.total_bytes(), 0);

        // Lookup misses must not advance seq counter unnecessarily
        let mut cache: LruTtlCache<&str, u8> =
            LruTtlCache::new(4, 1024, Duration::from_secs(60));
        let seq_before = cache.seq.load(Ordering::Relaxed);
        assert!(cache.get_at(&"missing", t0).is_none());
        assert_eq!(cache.get_tracked_at(&"missing", t0), (None, 0));
        assert_eq!(cache.seq.load(Ordering::Relaxed), seq_before);

        // Poisoned RwLock degrades safely to (None, 0) without panicking
        let lock = Arc::new(RwLock::new(LruTtlCache::new(2, 1024, Duration::from_secs(60))));
        lock.write().unwrap().insert("k".to_string(), 9u32, 4);
        let lock_poison = Arc::clone(&lock);
        let _ = std::thread::spawn(move || {
            let _guard = lock_poison.write().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert_eq!(lookup_rwlock_cache(&lock, &"k".to_string()), (None, 0));

        // Expired entry upgrade path in lookup_rwlock_cache evicts entry and reports 1 eviction
        let exp_lock = RwLock::new(LruTtlCache::new(2, 1024, Duration::ZERO));
        exp_lock.write().unwrap().insert("old".to_string(), 5u32, 4);
        assert_eq!(lookup_rwlock_cache(&exp_lock, &"old".to_string()), (None, 1));
        assert!(exp_lock.read().unwrap().is_empty());
    }

    #[test]
    fn test_circuit_breaker_huge_cooldown_eviction_and_poisoned_mutex() {
        let t0 = Instant::now();

        // Duration::MAX cooldown must not panic on Instant arithmetic overflow
        let huge_cb = CircuitBreakerRegistry::with_max_hosts(0, Duration::MAX, 0);
        huge_cb.record_failure_at("  API.Example.COM ", t0);
        assert_eq!(huge_cb.tracked_host_count(), 1);
        assert_eq!(huge_cb.state_at("api.example.com", t0), CircuitState::Open);
        assert!(huge_cb.allow_request_at("api.example.com", t0).is_none());

        // Eviction prefers idle non-probe entries over an active HalfOpen probe
        let cb = CircuitBreakerRegistry::with_max_hosts(1, Duration::from_secs(10), 2);
        cb.record_failure_at("probe.example.com", t0);
        cb.record_failure_at("idle.example.com", t0 + Duration::from_secs(1));
        let t_probe = t0 + Duration::from_secs(11);
        let _probe = cb
            .allow_request_at("probe.example.com", t_probe)
            .expect("probe slot should open");
        // Adding a 3rd host must evict idle.example.com, keeping active probe.example.com
        cb.record_failure_at("third.example.com", t_probe);
        assert_eq!(cb.tracked_host_count(), 2);
        assert_eq!(cb.state_at("probe.example.com", t_probe), CircuitState::HalfOpen);
        assert_eq!(cb.state_at("third.example.com", t_probe), CircuitState::Open);
        assert_eq!(cb.state_at("idle.example.com", t_probe), CircuitState::Closed);

        // Poisoned mutex fails safe without panicking
        let poisoned = CircuitBreakerRegistry::new(1, Duration::from_secs(10));
        let hosts_clone = Arc::clone(&poisoned.hosts);
        let _ = std::thread::spawn(move || {
            let _guard = hosts_clone.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert_eq!(poisoned.tracked_host_count(), 0);
        assert_eq!(poisoned.state_at("example.com", t0), CircuitState::Closed);
        poisoned.record_failure_at("example.com", t0);
        poisoned.record_success("example.com");
        assert!(poisoned.allow_request_at("example.com", t0).is_some());
    }

    #[test]
    fn test_extract_url_host_malformed_and_delimiters() {
        assert_eq!(extract_url_host("https://[::1/path"), "unknown");
        assert_eq!(extract_url_host("https://[]/path"), "unknown");
        assert_eq!(extract_url_host("https://good.com\\@evil.com/path"), "good.com");
        assert_eq!(extract_url_host("https://user@/path"), "unknown");
        assert_eq!(extract_url_host("https://user:pass@:8080/"), "unknown");
        assert_eq!(extract_url_host("https://EXAMPLE.ORG:443/x"), "example.org");
        assert_eq!(extract_url_host(""), "unknown");
        assert_eq!(extract_url_host("://"), "unknown");
    }
}


pub mod status_cache {
    //! Bounded, thread-safe TTL cache for server backend & toolkit status probes.
    //!
    //! Caches `GET /api/toolkits/<id>/status` responses (and coordinates invalidation with
    //! `GET /api/backends/status`) using `std::sync::RwLock` and `std::time::Instant` with
    //! zero additional Cargo dependencies.
    //!
    //! Features:
    //! - Bounded entry count (`DEFAULT_STATUS_CACHE_MAX_ENTRIES = 128`) with expired-first,
    //!   oldest-next eviction.
    //! - Configurable TTL (`DEFAULT_STATUS_CACHE_TTL = 60s`).
    //! - Bypass & refresh via `?refresh=true` / `?refresh=1` / `?nocache=1` / `?nocache=true`.
    //! - Automatic invalidation on environment mutations (`/api/envs/*`, `/api/backends/install`,
    //!   `/api/cache/clear`) via both explicit `invalidate_all()` and an environment fingerprint
    //!   (`EnvsManager::generation()` + `EnvsManager::installed_envs()` + resolved Python path).
    //! - Exposes `x-cgs-cache: HIT` / `MISS` response header for direct latency observability.

    use std::collections::HashMap;
    use std::sync::RwLock;
    use std::time::{Duration, Instant};

    use axum::{
        body::{Body, Bytes},
        extract::{Request, State},
        http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri},
        middleware::Next,
        response::Response,
    };

    use crate::backends_api::resolve_python_executable;
    use crate::AppState;

    /// Default TTL for cached toolkit & backend status probe responses.
    pub const DEFAULT_STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

    /// Maximum number of distinct status endpoints stored in `StatusProbeCache`.
    pub const DEFAULT_STATUS_CACHE_MAX_ENTRIES: usize = 128;

    /// Maximum response payload size (512 KiB) eligible for caching.
    pub const MAX_CACHED_STATUS_BODY_BYTES: usize = 512 * 1024;

    /// Response header indicating cache hit or miss (`HIT` / `MISS`).
    pub const X_CGS_CACHE_HEADER: HeaderName = HeaderName::from_static("x-cgs-cache");

    /// Snapshot of the environment state that affects Python/binary probe outcomes.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct StatusEnvFingerprint {
        pub env_gen: u64,
        pub installed_envs: Vec<(&'static str, String)>,
        pub python_exe: String,
    }

    impl StatusEnvFingerprint {
        /// Capture the current environment fingerprint without spawning subprocesses.
        pub fn capture(state: &AppState) -> Self {
            Self {
                env_gen: state.envs.generation(),
                installed_envs: state.envs.installed_envs(),
                python_exe: resolve_python_executable(),
            }
        }
    }

    #[derive(Debug, Clone)]
    struct CachedStatusEntry {
        body: Bytes,
        headers: HeaderMap,
        captured_at: Instant,
        fingerprint: StatusEnvFingerprint,
    }

    #[derive(Debug, Default)]
    struct StatusCacheInner {
        epoch: u64,
        entries: HashMap<String, CachedStatusEntry>,
    }

    /// Thread-safe, bounded TTL cache for status probe HTTP responses.
    #[derive(Debug)]
    pub struct StatusProbeCache {
        inner: RwLock<StatusCacheInner>,
        ttl: Duration,
        max_entries: usize,
    }

    impl Default for StatusProbeCache {
        fn default() -> Self {
            Self::new()
        }
    }

    impl StatusProbeCache {
        /// Create a cache with the default 60s TTL and 128-entry bound.
        pub fn new() -> Self {
            Self::with_ttl_and_capacity(DEFAULT_STATUS_CACHE_TTL, DEFAULT_STATUS_CACHE_MAX_ENTRIES)
        }

        /// Create a cache with a custom TTL and the default 128-entry bound.
        pub fn with_ttl(ttl: Duration) -> Self {
            Self::with_ttl_and_capacity(ttl, DEFAULT_STATUS_CACHE_MAX_ENTRIES)
        }

        /// Create a cache with custom TTL and capacity bound (minimum 1).
        pub fn with_ttl_and_capacity(ttl: Duration, max_entries: usize) -> Self {
            Self {
                inner: RwLock::new(StatusCacheInner::default()),
                ttl,
                max_entries: max_entries.max(1),
            }
        }

        /// Configured TTL duration.
        pub fn ttl(&self) -> Duration {
            self.ttl
        }

        /// Current invalidation epoch, incremented atomically on every `invalidate_all()`.
        pub fn epoch(&self) -> u64 {
            self.inner.read().map(|g| g.epoch).unwrap_or(0)
        }

        /// Look up a cached response if present, unexpired, and matching `fingerprint`.
        pub fn get(
            &self,
            key: &str,
            fingerprint: &StatusEnvFingerprint,
        ) -> Option<(Bytes, HeaderMap)> {
            let guard = self.inner.read().ok()?;
            let entry = guard.entries.get(key)?;
            if entry.captured_at.elapsed() < self.ttl && entry.fingerprint == *fingerprint {
                Some((entry.body.clone(), entry.headers.clone()))
            } else {
                None
            }
        }

        /// Insert or refresh a cached response, enforcing the capacity bound.
        pub fn insert(
            &self,
            key: String,
            body: Bytes,
            headers: HeaderMap,
            fingerprint: StatusEnvFingerprint,
        ) {
            let epoch = self.epoch();
            let _ = self.insert_if_epoch(epoch, key, body, headers, fingerprint);
        }

        /// Atomically insert a cached response only if no `invalidate_all()` occurred since
        /// `expected_epoch` was captured before the probe started. Returns `true` if stored.
        pub fn insert_if_epoch(
            &self,
            expected_epoch: u64,
            key: String,
            body: Bytes,
            headers: HeaderMap,
            fingerprint: StatusEnvFingerprint,
        ) -> bool {
            let Ok(mut guard) = self.inner.write() else {
                return false;
            };
            if guard.epoch != expected_epoch {
                return false;
            }
            if !guard.entries.contains_key(&key) && guard.entries.len() >= self.max_entries {
                let ttl = self.ttl;
                guard
                    .entries
                    .retain(|_, entry| entry.captured_at.elapsed() < ttl);
                while guard.entries.len() >= self.max_entries {
                    if let Some(oldest_key) = guard
                        .entries
                        .iter()
                        .min_by_key(|(_, entry)| entry.captured_at)
                        .map(|(k, _)| k.clone())
                    {
                        guard.entries.remove(&oldest_key);
                    } else {
                        break;
                    }
                }
            }
            guard.entries.insert(
                key,
                CachedStatusEntry {
                    body,
                    headers,
                    captured_at: Instant::now(),
                    fingerprint,
                },
            );
            true
        }

        /// Remove all cached entries and bump the invalidation epoch atomically so in-flight
        /// probes started before this clear cannot repopulate stale entries.
        pub fn invalidate_all(&self) {
            if let Ok(mut guard) = self.inner.write() {
                guard.epoch = guard.epoch.wrapping_add(1);
                guard.entries.clear();
            }
        }

        /// Make every entry `by` older, so TTL tests do not depend on how fast the host runs.
        #[cfg(test)]
        fn age_entries(&self, by: Duration) {
            for entry in self.inner.write().unwrap().entries.values_mut() {
                entry.captured_at = entry.captured_at.checked_sub(by).expect("host up longer than the TTL");
            }
        }

        /// Current number of stored entries (including any not yet pruned).
        pub fn len(&self) -> usize {
            self.inner.read().map(|g| g.entries.len()).unwrap_or(0)
        }

        /// Returns `true` when no entries are stored.
        pub fn is_empty(&self) -> bool {
            self.len() == 0
        }
    }

    /// Returns `true` for canonical per-toolkit status paths (`/api/toolkits/<id>/status`).
    pub fn is_toolkit_status_path(path: &str) -> bool {
        let Some(rest) = path.strip_prefix("/api/toolkits/") else {
            return false;
        };
        let Some(toolkit_id) = rest.strip_suffix("/status") else {
            return false;
        };
        !toolkit_id.is_empty()
            && toolkit_id != "."
            && toolkit_id != ".."
            && !toolkit_id.contains(['/', '\\', '%', '\0'])
            && !toolkit_id.chars().any(char::is_control)
    }

    fn is_truthy_flag(val: &str) -> bool {
        let trimmed = val.trim();
        trimmed == "1"
            || trimmed.eq_ignore_ascii_case("true")
            || trimmed.eq_ignore_ascii_case("yes")
    }

    /// Parse query string and return `(refresh_truthy, nocache_truthy)`.
    fn parse_cache_bypass_flags(query: Option<&str>) -> (bool, bool) {
        let Some(q) = query else {
            return (false, false);
        };
        let mut refresh = false;
        let mut nocache = false;
        for pair in q.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k.eq_ignore_ascii_case("refresh") && is_truthy_flag(v) {
                    refresh = true;
                } else if k.eq_ignore_ascii_case("nocache") && is_truthy_flag(v) {
                    nocache = true;
                }
            }
        }
        (refresh, nocache)
    }

    /// Returns `true` when `?refresh=true|1|yes` or `?nocache=1|true|yes` is present.
    pub fn is_refresh_query(query: Option<&str>) -> bool {
        let (refresh, nocache) = parse_cache_bypass_flags(query);
        refresh || nocache
    }

    /// Returns `true` when `refresh` or `nocache` Option string is truthy (`1`, `true`, `yes`).
    pub fn is_truthy_query_option(val: Option<&str>) -> bool {
        val.is_some_and(is_truthy_flag)
    }

    fn rewrite_refresh_query(uri: &Uri) -> Option<Uri> {
        let path = uri.path();
        let mut kept: Vec<&str> = Vec::new();
        if let Some(q) = uri.query() {
            for pair in q.split('&') {
                if pair.is_empty() {
                    continue;
                }
                let key = pair.split_once('=').map_or(pair, |(k, _)| k);
                if key.eq_ignore_ascii_case("refresh") {
                    continue;
                }
                kept.push(pair);
            }
        }
        kept.push("refresh=true");
        let next_pq = format!("{path}?{}", kept.join("&"));
        let mut parts = uri.clone().into_parts();
        parts.path_and_query = next_pq.parse().ok();
        Uri::from_parts(parts).ok()
    }

    /// Axum middleware providing bounded TTL caching and `x-cgs-cache: HIT|MISS` headers
    /// for all `GET /api/toolkits/<id>/status` endpoints.
    pub async fn status_probe_cache_middleware(
        State(state): State<AppState>,
        mut req: Request,
        next: Next,
    ) -> Response {
        if req.method() != Method::GET || !is_toolkit_status_path(req.uri().path()) {
            return next.run(req).await;
        }

        let path_key = req.uri().path().to_string();
        let (refresh_flag, nocache_flag) = parse_cache_bypass_flags(req.uri().query());
        let force_refresh = refresh_flag || nocache_flag;
        let cache_epoch = state.status_probe_cache.epoch();
        let fingerprint = StatusEnvFingerprint::capture(&state);
        let mut inm_headers = HeaderMap::new();
        for val in req.headers().get_all(header::IF_NONE_MATCH) {
            inm_headers.append(header::IF_NONE_MATCH, val.clone());
        }

        if !force_refresh {
            if let Some((body, mut headers)) = state.status_probe_cache.get(&path_key, &fingerprint) {
                let etag = headers
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string)
                    .unwrap_or_else(|| crate::compute_sha256_etag(&body));
                if crate::if_none_match_matches(&inm_headers, &etag) {
                    return crate::not_modified_response(&etag, "private, no-cache");
                }
                headers.insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("HIT"));
                headers
                    .entry(header::CACHE_CONTROL)
                    .or_insert_with(|| HeaderValue::from_static("private, no-cache"));
                if let Ok(val) = HeaderValue::from_str(&etag) {
                    headers.insert(header::ETAG, val);
                }
                let mut resp = Response::new(Body::from(body));
                *resp.status_mut() = StatusCode::OK;
                *resp.headers_mut() = headers;
                return resp;
            }
        } else if nocache_flag && !refresh_flag {
            // Ensure inner toolkit handlers that only check `?refresh=...` also bypass any
            // module-local cache when the caller passed `?nocache=1`, without duplicating `refresh`.
            if let Some(rewritten) = rewrite_refresh_query(req.uri()) {
                *req.uri_mut() = rewritten;
            }
        }

        let mut resp = next.run(req).await;

        if resp.status() != StatusCode::OK {
            resp.headers_mut()
                .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
            return resp;
        }

        let content_type = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .cloned()
            .unwrap_or_else(|| HeaderValue::from_static("application/json"));
        let is_json = content_type.to_str().is_ok_and(|ct| {
            ct.split(';')
                .next()
                .map(str::trim)
                .is_some_and(|mt| mt.eq_ignore_ascii_case("application/json"))
        });
        let exceeds_hint = resp
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<usize>().ok())
            .is_some_and(|len| len > MAX_CACHED_STATUS_BODY_BYTES);

        if !is_json || exceeds_hint {
            resp.headers_mut()
                .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
            return resp;
        }

        let (mut parts, body) = resp.into_parts();
        match axum::body::to_bytes(body, MAX_CACHED_STATUS_BODY_BYTES).await {
            Ok(bytes) => {
                let etag = parts
                    .headers
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string)
                    .unwrap_or_else(|| crate::compute_sha256_etag(&bytes));
                parts
                    .headers
                    .entry(header::CACHE_CONTROL)
                    .or_insert_with(|| HeaderValue::from_static("private, no-cache"));
                if let Ok(val) = HeaderValue::from_str(&etag) {
                    parts.headers.insert(header::ETAG, val);
                }
                // Only populate the cache if neither an env mutation nor an explicit
                // invalidation (`invalidate_status_probe_caches`) raced with the in-flight probe.
                if state.envs.generation() == fingerprint.env_gen {
                    let mut cached_headers = parts.headers.clone();
                    cached_headers.remove(X_CGS_CACHE_HEADER);
                    cached_headers.remove(header::CONTENT_LENGTH);
                    state.status_probe_cache.insert_if_epoch(
                        cache_epoch,
                        path_key,
                        bytes.clone(),
                        cached_headers,
                        fingerprint,
                    );
                }
                if crate::if_none_match_matches(&inm_headers, &etag) {
                    let mut not_mod = crate::not_modified_response(&etag, "private, no-cache");
                    not_mod
                        .headers_mut()
                        .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
                    return not_mod;
                }
                parts
                    .headers
                    .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
                Response::from_parts(parts, Body::from(bytes))
            }
            Err(_) => {
                let mut err_resp = Response::new(Body::from(
                    r#"{"error":"Status response exceeded cacheable size limit"}"#,
                ));
                *err_resp.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
                err_resp.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json"),
                );
                err_resp
                    .headers_mut()
                    .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
                err_resp
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        use axum::{routing::get, Json, Router};
        use tower::ServiceExt;

        fn sample_fingerprint(env_gen: u64) -> StatusEnvFingerprint {
            StatusEnvFingerprint {
                env_gen,
                installed_envs: Vec::new(),
                python_exe: "python3".to_string(),
            }
        }

        #[test]
        fn unit_path_and_query_matchers() {
            assert!(is_toolkit_status_path("/api/toolkits/rebound/status"));
            assert!(is_toolkit_status_path("/api/toolkits/emcee-dynesty/status"));
            assert!(!is_toolkit_status_path("/api/toolkits//status"));
            assert!(!is_toolkit_status_path("/api/toolkits/rebound/run"));
            assert!(!is_toolkit_status_path("/api/toolkits/a/b/status"));
            assert!(!is_toolkit_status_path("/api/toolkits/./status"));
            assert!(!is_toolkit_status_path("/api/toolkits/../status"));
            assert!(!is_toolkit_status_path("/api/toolkits/a%2fb/status"));
            assert!(!is_toolkit_status_path("/api/toolkits/a\\b/status"));
            assert!(!is_toolkit_status_path("/api/toolkits/a\0b/status"));
            assert!(!is_toolkit_status_path("/api/toolkits/a\nb/status"));
            assert!(!is_toolkit_status_path("/api/backends/status"));

            assert!(is_refresh_query(Some("refresh=true")));
            assert!(is_refresh_query(Some("refresh=1")));
            assert!(is_refresh_query(Some("refresh=YES")));
            assert!(is_refresh_query(Some("nocache=1")));
            assert!(is_refresh_query(Some("foo=bar&nocache=true")));
            assert!(!is_refresh_query(None));
            assert!(!is_refresh_query(Some("refresh=0")));
            assert!(!is_refresh_query(Some("refresh=false")));
            assert!(!is_refresh_query(Some("nocache=0")));
        }

        fn json_headers() -> HeaderMap {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            h
        }

        #[test]
        fn unit_cache_hit_miss_bounded_eviction_and_invalidate() {
            let cache = StatusProbeCache::with_ttl_and_capacity(Duration::from_secs(60), 2);
            let fp = sample_fingerprint(0);
            let headers = json_headers();

            assert!(cache.get("/api/toolkits/a/status", &fp).is_none());

            cache.insert(
                "/api/toolkits/a/status".into(),
                Bytes::from_static(br#"{"id":"a"}"#),
                headers.clone(),
                fp.clone(),
            );
            std::thread::sleep(Duration::from_millis(5));
            cache.insert(
                "/api/toolkits/b/status".into(),
                Bytes::from_static(br#"{"id":"b"}"#),
                headers.clone(),
                fp.clone(),
            );
            assert_eq!(cache.len(), 2);

            // Inserting a 3rd entry evicts the oldest ("a") to honor the 2-entry cap.
            std::thread::sleep(Duration::from_millis(5));
            cache.insert(
                "/api/toolkits/c/status".into(),
                Bytes::from_static(br#"{"id":"c"}"#),
                headers,
                fp.clone(),
            );
            assert_eq!(cache.len(), 2);
            assert!(cache.get("/api/toolkits/a/status", &fp).is_none());
            assert_eq!(
                cache.get("/api/toolkits/b/status", &fp).unwrap().0,
                Bytes::from_static(br#"{"id":"b"}"#)
            );
            assert_eq!(
                cache.get("/api/toolkits/c/status", &fp).unwrap().0,
                Bytes::from_static(br#"{"id":"c"}"#)
            );

            // Fingerprint mismatch behaves as a miss.
            assert!(cache
                .get("/api/toolkits/b/status", &sample_fingerprint(1))
                .is_none());

            cache.invalidate_all();
            assert!(cache.is_empty());
        }

        #[test]
        fn unit_in_flight_insert_rejected_after_invalidate() {
            let cache = StatusProbeCache::new();
            let fp = sample_fingerprint(0);
            let pre_probe_epoch = cache.epoch();

            // Explicit invalidation (e.g. POST /api/backends/install or /api/cache/clear)
            // happens while the probe is in flight.
            cache.invalidate_all();

            let stored = cache.insert_if_epoch(
                pre_probe_epoch,
                "/api/toolkits/rebound/status".into(),
                Bytes::from_static(br#"{"stale":true}"#),
                json_headers(),
                fp.clone(),
            );
            assert!(!stored, "stale in-flight probe must not repopulate cache");
            assert!(cache.get("/api/toolkits/rebound/status", &fp).is_none());
        }

        #[test]
        fn unit_cache_ttl_expiry() {
            let ttl = Duration::from_secs(60);
            let cache = StatusProbeCache::with_ttl(ttl);
            let fp = sample_fingerprint(0);
            cache.insert(
                "/api/toolkits/a/status".into(),
                Bytes::from_static(br#"{"ok":true}"#),
                json_headers(),
                fp.clone(),
            );
            assert!(cache.get("/api/toolkits/a/status", &fp).is_some());
            cache.age_entries(ttl / 2);
            assert!(cache.get("/api/toolkits/a/status", &fp).is_some());
            cache.age_entries(ttl / 2);
            assert!(cache.get("/api/toolkits/a/status", &fp).is_none());
        }

        fn build_mock_status_router(
            state: AppState,
            counter: Arc<AtomicUsize>,
        ) -> Router {
            let counter_for_handler = counter;
            Router::new()
                .route(
                    "/api/toolkits/mock-probe/status",
                    get(move || {
                        let c = Arc::clone(&counter_for_handler);
                        async move {
                            let n = c.fetch_add(1, Ordering::SeqCst) + 1;
                            Json(serde_json::json!({
                                "toolkit_id": "mock-probe",
                                "probe_run": n,
                            }))
                        }
                    }),
                )
                .layer(axum::middleware::from_fn_with_state(
                    state,
                    status_probe_cache_middleware,
                ))
        }

        #[tokio::test]
        async fn middleware_cache_hit_avoids_rerunning_probe_and_returns_identical_payload() {
            let tmp = crate::test_temp::unique_test_dir("status_cache_hit");
            let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
            let counter = Arc::new(AtomicUsize::new(0));
            let app = build_mock_status_router(state, Arc::clone(&counter));

            // 1st call: MISS, executes probe once.
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let b1 = axum::body::to_bytes(r1.into_body(), 64 * 1024).await.unwrap();
            assert_eq!(counter.load(Ordering::SeqCst), 1);

            // 2nd call: HIT, does NOT re-run probe, returns identical payload.
            let r2 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let b2 = axum::body::to_bytes(r2.into_body(), 64 * 1024).await.unwrap();
            assert_eq!(counter.load(Ordering::SeqCst), 1);
            assert_eq!(b1, b2);
        }

        #[tokio::test]
        async fn middleware_ttl_expiry_triggers_fresh_probe() {
            let tmp = crate::test_temp::unique_test_dir("status_cache_ttl");
            let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"));
            let ttl = Duration::from_secs(60);
            let cache = Arc::new(StatusProbeCache::with_ttl(ttl));
            state.status_probe_cache = Arc::clone(&cache);
            let counter = Arc::new(AtomicUsize::new(0));
            let app = build_mock_status_router(state, Arc::clone(&counter));

            // 1st call: MISS -> probe_run = 1
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            assert_eq!(counter.load(Ordering::SeqCst), 1);

            // Immediate 2nd call: HIT -> probe_run still 1
            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            assert_eq!(counter.load(Ordering::SeqCst), 1);

            // TTL expiry -> 3rd call: MISS -> probe_run = 2
            cache.age_entries(ttl);
            let r3 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let v3: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v3["probe_run"], 2);
            assert_eq!(counter.load(Ordering::SeqCst), 2);
        }

        #[tokio::test]
        async fn middleware_refresh_and_nocache_bypass_and_update_cache() {
            let tmp = crate::test_temp::unique_test_dir("status_cache_refresh");
            let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
            let counter = Arc::new(AtomicUsize::new(0));
            let app = build_mock_status_router(state, Arc::clone(&counter));

            // Seed cache (probe_run = 1)
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

            // ?refresh=true bypasses cache and updates it (probe_run = 2)
            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status?refresh=true")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let v2: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r2.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v2["probe_run"], 2);

            // Plain GET now hits the updated entry (probe_run = 2)
            let r3 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let v3: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v3["probe_run"], 2);

            // ?nocache=1 also bypasses cache and updates it (probe_run = 3)
            let r4 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status?nocache=1")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let v4: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r4.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v4["probe_run"], 3);

            // Subsequent plain GET hits probe_run = 3
            let r5 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r5.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let v5: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r5.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v5["probe_run"], 3);
            assert_eq!(counter.load(Ordering::SeqCst), 3);
        }

        #[tokio::test]
        async fn middleware_env_mutation_invalidates_cache() {
            let tmp = crate::test_temp::unique_test_dir("status_cache_env_inv");
            let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
            let counter = Arc::new(AtomicUsize::new(0));
            let app = build_mock_status_router(state.clone(), Arc::clone(&counter));

            // 1st call: MISS -> probe_run = 1
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

            // 2nd call: HIT -> probe_run = 1
            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            assert_eq!(counter.load(Ordering::SeqCst), 1);

            // Simulate env mutation (as triggered by EnvsManager::commit/remove/clear_cache)
            state.envs.bump_generation();

            // 3rd call: MISS -> probe_run = 2
            let r3 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let v3: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                    .unwrap();
            assert_eq!(v3["probe_run"], 2);

            // Explicit invalidation via AppState::invalidate_status_probe_caches
            state.invalidate_status_probe_caches();
            let r4 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/mock-probe/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            assert_eq!(counter.load(Ordering::SeqCst), 3);
        }

        #[tokio::test]
        async fn backends_status_emits_cache_headers_and_respects_refresh_and_env_invalidation() {
            let tmp = crate::test_temp::unique_test_dir("backends_status_cache_e2e");
            let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
            let app = crate::build_router(state.clone());

            // 1. Cold GET /api/backends/status -> MISS
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/backends/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let b1 = axum::body::to_bytes(r1.into_body(), 1024 * 1024)
                .await
                .unwrap();
            let s1: crate::backends_api::BackendsStatusResponse = serde_json::from_slice(&b1).unwrap();
            assert!(!s1.probe_cached);

            // 2. Warm GET /api/backends/status -> HIT
            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/backends/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::OK);
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let b2 = axum::body::to_bytes(r2.into_body(), 1024 * 1024)
                .await
                .unwrap();
            let s2: crate::backends_api::BackendsStatusResponse = serde_json::from_slice(&b2).unwrap();
            assert!(s2.probe_cached);
            assert_eq!(s1.packages.len(), s2.packages.len());

            // 3. ?refresh=true -> MISS
            let r3 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/backends/status?refresh=true")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::OK);
            assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

            // 4. ?nocache=1 -> MISS
            let r4 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/backends/status?nocache=1")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::OK);
            assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

            // 5. Env mutation invalidates cache -> next plain GET is MISS
            state.envs.bump_generation();
            let r5 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/backends/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r5.status(), StatusCode::OK);
            assert_eq!(r5.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        }

        #[tokio::test]
        async fn test_status_probe_cache_etag_304() {
            let tmp = crate::test_temp::TestTempDir::new("cgs-status-probe-etag-304");
            let state = AppState::new("ui/dist", tmp.path());
            let calls = Arc::new(AtomicUsize::new(0));
            let calls_clone = Arc::clone(&calls);

            let app = Router::new()
                .route(
                    "/api/toolkits/testkit/status",
                    get(move || {
                        let c = Arc::clone(&calls_clone);
                        async move {
                            let n = c.fetch_add(1, Ordering::SeqCst) + 1;
                            Json(serde_json::json!({ "ok": true, "probe_call": n }))
                        }
                    }),
                )
                .layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    status_probe_cache_middleware,
                ));

            // 1. Cold GET -> 200 OK, MISS, ETag, Cache-Control
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/testkit/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r1.status(), StatusCode::OK);
            assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            let etag = r1
                .headers()
                .get(header::ETAG)
                .expect("status middleware must emit ETag")
                .to_str()
                .unwrap()
                .to_string();
            assert_eq!(
                r1.headers().get(header::CACHE_CONTROL).unwrap(),
                "private, no-cache"
            );
            assert_eq!(calls.load(Ordering::SeqCst), 1);

            // 2. Warm GET with matching If-None-Match -> 304 Not Modified, empty body, HIT, no extra probe
            let r2 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/testkit/status")
                        .header(header::IF_NONE_MATCH, &etag)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(r2.headers().get(header::ETAG).unwrap(), etag.as_str());
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let b2 = axum::body::to_bytes(r2.into_body(), 1024 * 1024)
                .await
                .unwrap();
            assert!(b2.is_empty());
            assert_eq!(calls.load(Ordering::SeqCst), 1);

            // 3. Warm GET with weak comma-separated If-None-Match -> 304 Not Modified
            let r3 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/testkit/status")
                        .header(header::IF_NONE_MATCH, format!("\"other\", W/{etag}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r3.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(calls.load(Ordering::SeqCst), 1);

            // 4. Warm GET with mismatched If-None-Match -> 200 OK with full body, HIT
            let r4 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/testkit/status")
                        .header(header::IF_NONE_MATCH, "\"stale\"")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r4.status(), StatusCode::OK);
            assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
            let b4 = axum::body::to_bytes(r4.into_body(), 1024 * 1024)
                .await
                .unwrap();
            assert!(!b4.is_empty());
            assert_eq!(calls.load(Ordering::SeqCst), 1);

            // 5. ?refresh=true with mismatched If-None-Match -> 200 OK, MISS (probe ran!)
            let r5 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/testkit/status?refresh=true")
                        .header(header::IF_NONE_MATCH, "\"stale\"")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r5.status(), StatusCode::OK);
            assert_eq!(r5.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            assert_eq!(calls.load(Ordering::SeqCst), 2);
        }

        #[test]
        fn unit_rewrite_refresh_query_deduplicates_refresh_and_preserves_other_params() {
            let u1: Uri = "/api/toolkits/agama/status?refresh=false&nocache=1"
                .parse()
                .unwrap();
            assert_eq!(
                rewrite_refresh_query(&u1).unwrap().to_string(),
                "/api/toolkits/agama/status?nocache=1&refresh=true"
            );
            let u2: Uri = "/api/toolkits/agama/status?foo=bar&REFRESH=0&nocache=1"
                .parse()
                .unwrap();
            assert_eq!(
                rewrite_refresh_query(&u2).unwrap().to_string(),
                "/api/toolkits/agama/status?foo=bar&nocache=1&refresh=true"
            );
            let u3: Uri = "/api/toolkits/agama/status".parse().unwrap();
            assert_eq!(
                rewrite_refresh_query(&u3).unwrap().to_string(),
                "/api/toolkits/agama/status?refresh=true"
            );
        }

        #[test]
        fn unit_status_probe_cache_poisoned_rwlock_degrades_safely() {
            let cache = Arc::new(StatusProbeCache::new());
            let fp = sample_fingerprint(0);
            cache.insert(
                "/api/toolkits/a/status".into(),
                Bytes::from_static(br#"{"ok":true}"#),
                json_headers(),
                fp.clone(),
            );
            let inner_clone = Arc::clone(&cache);
            let _ = std::thread::spawn(move || {
                let _guard = inner_clone.inner.write().unwrap();
                panic!("intentional poison");
            })
            .join();
            assert_eq!(cache.epoch(), 0);
            assert_eq!(cache.len(), 0);
            assert!(cache.is_empty());
            assert!(cache.get("/api/toolkits/a/status", &fp).is_none());
            assert!(!cache.insert_if_epoch(
                0,
                "/api/toolkits/b/status".into(),
                Bytes::from_static(br#"{"ok":true}"#),
                json_headers(),
                fp,
            ));
            cache.invalidate_all();
        }

        #[tokio::test]
        async fn middleware_skips_non_json_content_type_and_reports_miss_on_refresh_304() {
            let tmp = crate::test_temp::TestTempDir::new("cgs-status-cache-hardening");
            let state = AppState::new("ui/dist", tmp.path());
            let jsonl_calls = Arc::new(AtomicUsize::new(0));
            let jsonl_calls_c = Arc::clone(&jsonl_calls);
            let stable_calls = Arc::new(AtomicUsize::new(0));
            let stable_calls_c = Arc::clone(&stable_calls);

            let app = Router::new()
                .route(
                    "/api/toolkits/streamkit/status",
                    get(move || {
                        let c = Arc::clone(&jsonl_calls_c);
                        async move {
                            let n = c.fetch_add(1, Ordering::SeqCst) + 1;
                            (
                                [(header::CONTENT_TYPE, "application/jsonl")],
                                format!("{{\"n\":{n}}}\n"),
                            )
                        }
                    }),
                )
                .route(
                    "/api/toolkits/stablekit/status",
                    get(move || {
                        let c = Arc::clone(&stable_calls_c);
                        async move {
                            c.fetch_add(1, Ordering::SeqCst);
                            Json(serde_json::json!({ "ok": true }))
                        }
                    }),
                )
                .layer(axum::middleware::from_fn_with_state(
                    state,
                    status_probe_cache_middleware,
                ));

            // application/jsonl must NOT be cached as application/json
            for expected in [1usize, 2usize] {
                let r = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/toolkits/streamkit/status")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::OK);
                assert_eq!(r.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
                assert_eq!(jsonl_calls.load(Ordering::SeqCst), expected);
            }

            // Warm stablekit to capture its ETag, then force-refresh with matching If-None-Match
            let r1 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/stablekit/status")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            let etag = r1
                .headers()
                .get(header::ETAG)
                .unwrap()
                .to_str()
                .unwrap()
                .to_string();
            let r2 = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/stablekit/status?refresh=true")
                        .header(header::IF_NONE_MATCH, &etag)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
            assert_eq!(stable_calls.load(Ordering::SeqCst), 2);
        }

        #[tokio::test]
        async fn middleware_nocache_with_refresh_false_does_not_duplicate_refresh_param() {
            let tmp = crate::test_temp::TestTempDir::new("cgs-status-cache-dedup-refresh");
            let state = AppState::new("ui/dist", tmp.path());
            let app = Router::new()
                .route(
                    "/api/toolkits/agama/status",
                    get(crate::agama_toolkit_api::agama_status_handler),
                )
                .layer(axum::middleware::from_fn_with_state(
                    state,
                    status_probe_cache_middleware,
                ));
            let resp = app
                .oneshot(
                    Request::builder()
                        .uri("/api/toolkits/agama/status?refresh=false&nocache=1")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_ne!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "rewritten refresh query must not trigger duplicate-field 400"
            );
            assert_eq!(resp.status(), StatusCode::OK);
            assert_eq!(resp.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        }
    }
}
