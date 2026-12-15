//! Real cells for objects too big for one in-memory CGS1 (ICM clusters, IGM boxes, the oversize
//! CGM objects): `POST /api/hosted/raycast` falls back here when no `gas.cgs1` is usable and a
//! `cgs-bricked/1` pack (`gas.cgsb`, `gas.cgsb-idx`, `gas.cgsb.json`, see `cgs_core::bricked`)
//! sits in the object's folder. Only the bricks the sightline can touch are range-read from
//! Hugging Face (206 required, merged ranges, retry on 429/5xx, memory LRU), assembled and run
//! through the same `cast_ray` pipeline. The corridor is certified (see `cgs_core::bricked`), so
//! the result equals the full-bundle result.

use crate::cache::{FreshLookup, LruTtlCache};
use crate::hosted_raycast::{build_hosted_ray_spec, HostedRayCastRequest};
use crate::{AppState, LoadedSnapshot};
use axum::http::header;
use cgs_core::bricked::{BrickedPack, DATA_FILE, INDEX_FILE, META_FILE};
use cgs_core::snapshot::HiModel;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

const GAP_BYTES: u64 = 64 * 1024;
const MAX_ATTEMPTS: u32 = 5;
/// One request may pull at most this many bytes of bricks (a ray through a huge dense cluster).
pub(crate) const MAX_REQUEST_BYTES: u64 = 1 << 30;

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_default()
    })
}

/// A pack and the SHA-256 of its metadata and index (the identity shown in map provenance).
#[derive(Clone)]
pub struct PackEntry {
    pub pack: Arc<BrickedPack>,
    pub sha256: String,
}

fn packs() -> &'static Mutex<HashMap<String, PackEntry>> {
    static P: OnceLock<Mutex<HashMap<String, PackEntry>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

type BrickCache = RwLock<LruTtlCache<(String, usize), Arc<Vec<u8>>>>;
fn brick_cache() -> &'static BrickCache {
    static C: OnceLock<BrickCache> = OnceLock::new();
    C.get_or_init(|| RwLock::new(LruTtlCache::new(65_536, 1 << 30, Duration::from_secs(1800))))
}

#[derive(Default, Debug, Clone, serde::Serialize)]
pub struct BrickedStats {
    pub bricks_used: usize,
    pub bricks_total: usize,
    pub bricks_downloaded: usize,
    pub bytes_downloaded: u64,
    pub range_requests: usize,
    pub fetch_ms: f64,
    pub corridor_radius_kpc: f64,
    pub passes: u32,
    pub cells_loaded: usize,
}

pub struct BrickedLoad {
    pub loaded: Arc<LoadedSnapshot>,
    pub url: String,
    pub stats: BrickedStats,
}

/// GET `base/name` (whole file) or a byte range `[a, b)`; retries 429 / 5xx / network errors.
async fn get(url: &str, range: Option<(u64, u64)>) -> Result<Option<Vec<u8>>, String> {
    let mut last = String::new();
    for attempt in 0..MAX_ATTEMPTS {
        let mut rq = http().get(url);
        if let Some((a, b)) = range {
            rq = rq.header(header::RANGE, format!("bytes={}-{}", a, b - 1));
        }
        match rq.send().await {
            Ok(r) => {
                let st = r.status();
                if st == reqwest::StatusCode::NOT_FOUND && range.is_none() {
                    return Ok(None);
                }
                if st.is_success() {
                    if let Some((a, b)) = range {
                        let cr = r
                            .headers()
                            .get(header::CONTENT_RANGE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        if st != reqwest::StatusCode::PARTIAL_CONTENT
                            || !cr.starts_with(&format!("bytes {}-{}/", a, b - 1))
                        {
                            return Err(format!("range not honoured (status {st}, content-range {cr:?})"));
                        }
                    }
                    match r.bytes().await {
                        Ok(b) => {
                            if let Some((x, y)) = range {
                                if b.len() as u64 != y - x {
                                    last = format!("short range body {} of {}", b.len(), y - x);
                                    continue;
                                }
                            }
                            return Ok(Some(b.to_vec()));
                        }
                        Err(e) => last = e.to_string(),
                    }
                } else if st == reqwest::StatusCode::TOO_MANY_REQUESTS || st.is_server_error() {
                    let wait = r
                        .headers()
                        .get(header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    last = format!("HTTP {st}");
                    tokio::time::sleep(Duration::from_millis(wait.min(30) * 1000)).await;
                } else {
                    return Err(format!("{url}: HTTP {st}"));
                }
            }
            Err(e) => last = e.to_string(),
        }
        tokio::time::sleep(Duration::from_millis(400 * (1 << attempt))).await;
    }
    Err(format!("{url}: {last}"))
}

/// The pack in `base` (a folder URL), or `None` when it has none.
pub async fn load_pack(base: &str) -> Result<Option<Arc<BrickedPack>>, String> {
    Ok(load_pack_entry(base).await?.map(|e| e.pack))
}

pub async fn load_pack_entry(base: &str) -> Result<Option<PackEntry>, String> {
    if let Some(p) = packs().lock().unwrap().get(base) {
        return Ok(Some(p.clone()));
    }
    let Some(meta) = get(&format!("{base}/{META_FILE}"), None).await? else {
        return Ok(None);
    };
    let idx = get(&format!("{base}/{INDEX_FILE}"), None)
        .await?
        .ok_or_else(|| format!("{base}: {META_FILE} present but {INDEX_FILE} missing"))?;
    let p = Arc::new(BrickedPack::parse(&meta, &idx)?);
    let mut both = meta;
    both.extend_from_slice(&idx);
    let e = PackEntry { pack: p, sha256: cgs_core::derived_cache::sha256_hex(&both) };
    packs().lock().unwrap().insert(base.to_string(), e.clone());
    Ok(Some(e))
}

/// Bricks `ids` of `base`, through the LRU, as merged range reads. Updates `st`.
pub(crate) async fn fetch_bricks(
    base: &str,
    pack: &BrickedPack,
    ids: &[usize],
    st: &Mutex<BrickedStats>,
) -> Result<cgs_core::bricked::Fetched, String> {
    let t0 = Instant::now();
    let mut out: cgs_core::bricked::Fetched = Vec::new();
    let mut missing: Vec<usize> = Vec::new();
    {
        let c = brick_cache().read().unwrap();
        for &i in ids {
            match c.get_if_fresh(&(base.to_string(), i)) {
                FreshLookup::Hit(v) => out.push((i, v)),
                _ => missing.push(i),
            }
        }
    }
    missing.sort_unstable();
    let total: u64 = missing.iter().map(|&i| pack.span(i).1 - pack.span(i).0).sum();
    if total > MAX_REQUEST_BYTES {
        return Err(format!("sightline needs {total} bytes of bricks, above the {MAX_REQUEST_BYTES} cap"));
    }
    let mut groups: Vec<(u64, u64, Vec<usize>)> = Vec::new();
    for &i in &missing {
        let (a, b) = pack.span(i);
        match groups.last_mut() {
            Some(g) if a <= g.1 + GAP_BYTES => {
                g.1 = g.1.max(b);
                g.2.push(i);
            }
            _ => groups.push((a, b, vec![i])),
        }
    }
    let url = format!("{base}/{DATA_FILE}");
    let mut downloaded = 0u64;
    for chunk in groups.chunks(8) {
        let mut set = tokio::task::JoinSet::new();
        for (k, (a, b, _)) in chunk.iter().enumerate() {
            let (url, a, b) = (url.clone(), *a, *b);
            set.spawn(async move { (k, get(&url, Some((a, b))).await) });
        }
        while let Some(r) = set.join_next().await {
            let (k, res) = r.map_err(|e| e.to_string())?;
            let bytes = res?.ok_or_else(|| "data file missing".to_string())?;
            let (a, b, ids) = &chunk[k];
            downloaded += bytes.len() as u64;
            let _ = b;
            let mut c = brick_cache().write().unwrap();
            for &i in ids {
                let (s, e) = pack.span(i);
                let v = Arc::new(bytes[(s - a) as usize..(e - a) as usize].to_vec());
                c.insert((base.to_string(), i), v.clone(), v.len());
                out.push((i, v));
            }
        }
    }
    let mut s = st.lock().unwrap();
    s.bricks_downloaded += missing.len();
    s.bytes_downloaded += downloaded;
    s.range_requests += groups.len();
    s.fetch_ms += t0.elapsed().as_secs_f64() * 1000.0;
    Ok(out)
}

/// Try each candidate folder for a bricked pack and resolve the request's sightline on it.
/// `Ok(None)` when no folder has a pack.
pub async fn try_load(
    state: &AppState,
    req: &HostedRayCastRequest,
    candidates: &[String],
    hi_model: HiModel,
) -> Result<Option<BrickedLoad>, String> {
    let mut bases: Vec<String> = Vec::new();
    for c in candidates {
        if let Some((b, _)) = c.rsplit_once('/') {
            if !bases.iter().any(|x| x == b) {
                bases.push(b.to_string());
            }
        }
    }
    for base in bases {
        // Same trust boundary as the CGS1 path: only the allowed Hugging Face prefix.
        if !base.starts_with(crate::hosted_raycast::allowed_hf_prefix(state)) {
            continue;
        }
        // A folder without a readable pack (404, 401 for a missing repo, network error) is
        // simply not bricked; only a pack that exists but cannot be read is an error.
        let pack = match load_pack(&base).await {
            Ok(Some(p)) => p,
            Ok(None) => continue,
            Err(e) => {
                tracing::warn!("bricked pack at {base} unreadable: {e}");
                continue;
            }
        };
        let empty = pack.assemble(&BTreeMap::new())?;
        let spec = build_hosted_ray_spec(req, &empty)?;
        let st = Arc::new(Mutex::new(BrickedStats::default()));
        let (p2, st2, base2) = (pack.clone(), st.clone(), base.clone());
        let handle = tokio::runtime::Handle::current();
        let res = tokio::task::spawn_blocking(move || {
            let mut fetch = |ids: &[usize]| handle.block_on(fetch_bricks(&base2, &p2, ids, &st2));
            p2.resolve_ray(&spec, hi_model, &mut fetch)
        })
        .await
        .map_err(|e| format!("bricked worker failed: {e}"))??;
        let mut stats = st.lock().unwrap().clone();
        stats.bricks_used = res.bricks_used;
        stats.bricks_total = res.bricks_total;
        stats.corridor_radius_kpc = res.radius_kpc;
        stats.passes = res.passes;
        stats.cells_loaded = res.snapshot.len();
        let url = format!("{base}/{DATA_FILE}");
        let loaded = Arc::new(LoadedSnapshot {
            snapshot: res.snapshot,
            index: res.index,
            source: format!("hf-bricked:{url}"),
            version: 0,
        });
        return Ok(Some(BrickedLoad { loaded, url, stats }));
    }
    Ok(None)
}
