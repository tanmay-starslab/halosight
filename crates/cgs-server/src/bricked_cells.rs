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
/// Cap on non-range pack metadata/index downloads (`gas.cgsb.json`, `gas.cgsb-idx`).
const MAX_META_OR_INDEX_BYTES: u64 = 128 * 1024 * 1024;

fn http() -> Result<&'static reqwest::Client, String> {
    static C: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    C.get_or_init(|| {
        let b = reqwest::Client::builder()
            .user_agent(format!("halosight/{}", cgs_core::ENGINE_VERSION))
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(120));
        // Unit tests serve mock bricked packs from http://127.0.0.1:<port>.
        #[cfg(not(test))]
        let b = b
            .redirect(crate::routes_hosted::build_hosted_redirect_policy())
            .dns_resolver(crate::security::global_ip_dns_resolver());
        b.build()
            .map_err(|e| format!("failed to build bricked HTTP client: {e}"))
    })
    .as_ref()
    .map_err(Clone::clone)
}

fn validate_pack_base_url(base: &str) -> Result<String, String> {
    if base.is_empty() || base != base.trim() {
        return Err("pack base URL must be non-empty without surrounding whitespace".to_string());
    }
    let normalized = base.trim_end_matches('/');
    if normalized.is_empty()
        || normalized.contains(['?', '#', '%', '\0', '\r', '\n', '\\'])
        || normalized.chars().any(char::is_control)
    {
        return Err("pack base URL contains disallowed characters".to_string());
    }
    let parsed = reqwest::Url::parse(normalized)
        .map_err(|e| format!("invalid pack base URL: {e}"))?;
    let allowed_scheme = if cfg!(test) {
        matches!(parsed.scheme(), "https" | "http")
    } else {
        parsed.scheme() == "https"
    };
    if !allowed_scheme {
        return Err(format!("disallowed pack base URL scheme {:?}", parsed.scheme()));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return Err("pack base URL must have a host and no embedded credentials".to_string());
    }
    if parsed.as_str().trim_end_matches('/') != normalized {
        return Err("pack base URL must be in canonical form".to_string());
    }
    if parsed
        .path()
        .trim_start_matches('/')
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err("pack base URL contains empty or dot path segments".to_string());
    }
    Ok(normalized.to_string())
}

fn validate_byte_range(range: (u64, u64)) -> Result<u64, String> {
    let (a, b) = range;
    if b <= a {
        return Err(format!("invalid byte range [{a}, {b})"));
    }
    Ok(b - a)
}

fn content_range_matches(cr: &str, a: u64, b: u64) -> bool {
    if b <= a {
        return false;
    }
    let expected_end = b - 1;
    let Some(rest) = cr.trim().strip_prefix(&format!("bytes {a}-{expected_end}/")) else {
        return false;
    };
    let rest = rest.trim();
    if rest == "*" {
        return true;
    }
    !rest.is_empty()
        && rest.bytes().all(|b| b.is_ascii_digit())
        && rest.parse::<u64>().is_ok_and(|total| total >= b)
}

fn retry_delay_ms(attempt: u32, retry_after_secs: Option<u64>) -> u64 {
    if let Some(wait) = retry_after_secs.filter(|&w| w > 0) {
        return wait.min(30).saturating_mul(1000);
    }
    400u64.saturating_mul(1u64 << attempt.min(6))
}

async fn read_body_capped(
    mut resp: reqwest::Response,
    max_bytes: u64,
    exact_len: Option<u64>,
) -> Result<Vec<u8>, String> {
    if let Some(cl) = resp.content_length() {
        if let Some(expected) = exact_len {
            if cl != expected {
                return Err(format!("unexpected body length {cl} of {expected}"));
            }
        }
        if cl > max_bytes {
            return Err(format!("body length {cl} exceeds cap {max_bytes}"));
        }
    }
    let cap = exact_len
        .or_else(|| resp.content_length())
        .unwrap_or(0)
        .min(max_bytes)
        .min(16 * 1024 * 1024) as usize;
    let mut out = Vec::with_capacity(cap);
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        let next_len = (out.len() as u64)
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| "body length overflow".to_string())?;
        if next_len > max_bytes {
            return Err(format!("body exceeded cap {max_bytes} bytes"));
        }
        out.extend_from_slice(&chunk);
    }
    if let Some(expected) = exact_len {
        if out.len() as u64 != expected {
            return Err(format!("short range body {} of {expected}", out.len()));
        }
    }
    Ok(out)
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
    let expected_len = match range {
        Some(r) => Some(validate_byte_range(r)?),
        None => None,
    };
    let max_bytes = expected_len.unwrap_or(MAX_META_OR_INDEX_BYTES);
    let client = http()?;
    let mut last = String::new();
    for attempt in 0..MAX_ATTEMPTS {
        let mut rq = client.get(url);
        if let Some((a, b)) = range {
            rq = rq.header(header::RANGE, format!("bytes={}-{}", a, b - 1));
        }
        let mut wait_ms = retry_delay_ms(attempt, None);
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
                            .unwrap_or("");
                        if st != reqwest::StatusCode::PARTIAL_CONTENT
                            || !content_range_matches(cr, a, b)
                        {
                            return Err(format!(
                                "range not honoured (status {st}, content-range {cr:?})"
                            ));
                        }
                    }
                    match read_body_capped(r, max_bytes, expected_len).await {
                        Ok(b) => return Ok(Some(b)),
                        Err(e) => {
                            if e.contains("exceed") || e.contains("unexpected body length") {
                                return Err(format!("{url}: {e}"));
                            }
                            last = e;
                        }
                    }
                } else if st == reqwest::StatusCode::TOO_MANY_REQUESTS || st.is_server_error() {
                    let retry_after = r
                        .headers()
                        .get(header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok());
                    wait_ms = retry_delay_ms(attempt, retry_after);
                    last = format!("HTTP {st}");
                } else {
                    return Err(format!("{url}: HTTP {st}"));
                }
            }
            Err(e) => last = e.to_string(),
        }
        if attempt + 1 < MAX_ATTEMPTS {
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
        }
    }
    Err(format!("{url}: {last}"))
}

/// The pack in `base` (a folder URL), or `None` when it has none.
pub async fn load_pack(base: &str) -> Result<Option<Arc<BrickedPack>>, String> {
    Ok(load_pack_entry(base).await?.map(|e| e.pack))
}

pub async fn load_pack_entry(base: &str) -> Result<Option<PackEntry>, String> {
    let base = validate_pack_base_url(base)?;
    if let Some(p) = packs()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(&base)
    {
        return Ok(Some(p.clone()));
    }
    let Some(meta) = get(&format!("{base}/{META_FILE}"), None).await? else {
        return Ok(None);
    };
    let idx = get(&format!("{base}/{INDEX_FILE}"), None)
        .await?
        .ok_or_else(|| format!("{base}: {META_FILE} present but {INDEX_FILE} missing"))?;
    let mut p = BrickedPack::parse(&meta, &idx)?;
    let snap_meta = &mut p.meta.snapshot;
    let record = crate::hosted_raycast::hosted_gas_record(&base);
    snap_meta.gas_kernel = snap_meta.gas_kernel.take().or(record.gas_kernel);
    snap_meta.sf_gas = snap_meta.sf_gas.take().or(record.sf_gas);
    let p = Arc::new(p);
    let mut both = meta;
    both.extend_from_slice(&idx);
    let e = PackEntry {
        pack: p,
        sha256: cgs_core::derived_cache::sha256_hex(&both),
    };
    packs()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert(base, e.clone());
    Ok(Some(e))
}

/// Bricks `ids` of `base`, through the LRU, as merged range reads. Updates `st`.
type BrickSpan = (u64, u64, usize);
type RangeGroup = (u64, u64, Vec<BrickSpan>);

pub(crate) async fn fetch_bricks(
    base: &str,
    pack: &BrickedPack,
    ids: &[usize],
    st: &Mutex<BrickedStats>,
) -> Result<cgs_core::bricked::Fetched, String> {
    let base = validate_pack_base_url(base)?;
    let t0 = Instant::now();
    let mut out: cgs_core::bricked::Fetched = Vec::new();
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    let mut missing: Vec<BrickSpan> = Vec::new();
    {
        let c = brick_cache().read().unwrap_or_else(|p| p.into_inner());
        for &i in ids {
            if !seen.insert(i) {
                continue;
            }
            let (s, e) = pack
                .checked_span(i)
                .ok_or_else(|| format!("brick {i} span is out of range or overflows u64"))?;
            if e < s {
                return Err(format!("brick {i} has inverted byte span [{s}, {e})"));
            }
            if e == s {
                out.push((i, Arc::new(Vec::new())));
                continue;
            }
            match c.get_if_fresh(&(base.clone(), i)) {
                FreshLookup::Hit(v) => out.push((i, v)),
                _ => missing.push((s, e, i)),
            }
        }
    }
    // Sort by byte offset so merged ranges always satisfy `s >= g.0`.
    missing.sort_unstable();
    let mut total = 0u64;
    for &(s, e, _) in &missing {
        total = total
            .checked_add(e - s)
            .ok_or_else(|| "sightline brick byte total overflows u64".to_string())?;
    }
    if total > MAX_REQUEST_BYTES {
        return Err(format!(
            "sightline needs {total} bytes of bricks, above the {MAX_REQUEST_BYTES} cap"
        ));
    }
    let mut groups: Vec<RangeGroup> = Vec::new();
    for (a, b, i) in missing.iter().copied() {
        let can_merge = groups.last().is_some_and(|g| {
            a <= g.1.saturating_add(GAP_BYTES)
                && g.1
                    .max(b)
                    .checked_sub(g.0)
                    .is_some_and(|len| len <= MAX_REQUEST_BYTES)
        });
        if can_merge {
            if let Some(g) = groups.last_mut() {
                g.1 = g.1.max(b);
                g.2.push((a, b, i));
            }
        } else {
            groups.push((a, b, vec![(a, b, i)]));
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
            let (a, b, group_items) = &chunk[k];
            let expected = b
                .checked_sub(*a)
                .ok_or_else(|| format!("inverted merged range [{a}, {b})"))?;
            if bytes.len() as u64 != expected {
                return Err(format!(
                    "merged range [{a}, {b}) returned {} of {expected} bytes",
                    bytes.len()
                ));
            }
            downloaded = downloaded.saturating_add(bytes.len() as u64);
            let mut c = brick_cache().write().unwrap_or_else(|p| p.into_inner());
            for &(s, e, i) in group_items {
                let start = s
                    .checked_sub(*a)
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or_else(|| format!("brick {i} start offset {s} out of range [{a}, {b})"))?;
                let end = e
                    .checked_sub(*a)
                    .and_then(|v| usize::try_from(v).ok())
                    .ok_or_else(|| format!("brick {i} end offset {e} out of range [{a}, {b})"))?;
                let slice = bytes.get(start..end).ok_or_else(|| {
                    format!(
                        "brick {i} slice [{start}, {end}) exceeds {} bytes",
                        bytes.len()
                    )
                })?;
                let v = Arc::new(slice.to_vec());
                c.insert((base.clone(), i), v.clone(), v.len());
                out.push((i, v));
            }
        }
    }
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let mut s = st.lock().unwrap_or_else(|p| p.into_inner());
    s.bricks_downloaded = s.bricks_downloaded.saturating_add(missing.len());
    s.bytes_downloaded = s.bytes_downloaded.saturating_add(downloaded);
    s.range_requests = s.range_requests.saturating_add(groups.len());
    if elapsed_ms.is_finite() && elapsed_ms >= 0.0 {
        s.fetch_ms += elapsed_ms;
    }
    Ok(out)
}

/// Try each candidate folder for a bricked pack and resolve the request's sightline on it.
/// `Ok(None)` when no folder has a pack.
pub async fn try_load(
    state: &AppState,
    req: &HostedRayCastRequest,
    candidates: &[String],
    hi_model: HiModel,
    estimator: cgs_core::kernel_ray::RayEstimator,
) -> Result<Option<BrickedLoad>, String> {
    let prefix = crate::hosted_raycast::allowed_hf_prefix(state);
    let mut bases: Vec<String> = Vec::new();
    for c in candidates {
        if let Some((b, _)) = c.rsplit_once('/') {
            // Same trust boundary as the CGS1 path: canonical URL strictly under the allowed HF prefix.
            let Some(confined) = crate::routes_hosted::confined_upstream_url(b, prefix) else {
                continue;
            };
            if !bases.iter().any(|x| x == &confined) {
                bases.push(confined);
            }
        }
    }
    for base in bases {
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
            p2.resolve_ray(&spec, hi_model, estimator, &mut fetch)
        })
        .await
        .map_err(|e| format!("bricked worker failed: {e}"))??;
        let mut stats = st.lock().unwrap_or_else(|p| p.into_inner()).clone();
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::{HeaderMap, StatusCode, Uri},
        response::IntoResponse,
        Router,
    };
    use cgs_core::io::brick_index::{BrickDirectory, SpatialBrick};
    use cgs_core::snapshot::{GasSnapshot, SimFormat};

    #[test]
    fn validate_pack_base_url_enforces_url_hygiene() {
        assert_eq!(
            validate_pack_base_url("https://huggingface.co/datasets/tanmay-starslab/repo/resolve/main/p/").unwrap(),
            "https://huggingface.co/datasets/tanmay-starslab/repo/resolve/main/p"
        );
        assert!(validate_pack_base_url("http://127.0.0.1:8080/datasets/tanmay-starslab/p").is_ok());

        for bad in [
            "",
            "   ",
            "https://huggingface.co/datasets/tanmay-starslab/p ",
            "ftp://huggingface.co/datasets/tanmay-starslab/p",
            "https://user:pass@huggingface.co/datasets/tanmay-starslab/p",
            "https://huggingface.co/datasets/tanmay-starslab/p?token=secret",
            "https://huggingface.co/datasets/tanmay-starslab/p#frag",
            "https://huggingface.co/datasets/tanmay-starslab/%2e%2e/other",
            "https://huggingface.co/datasets/tanmay-starslab/../other",
            "https://huggingface.co/datasets/tanmay-starslab/./p",
            "https://huggingface.co/datasets/tanmay-starslab//p",
            "https://huggingface.co/datasets/tanmay-starslab\\p",
            "https://huggingface.co/datasets/tanmay-starslab/p\n",
        ] {
            assert!(
                validate_pack_base_url(bad).is_err(),
                "expected validate_pack_base_url to reject {bad:?}"
            );
        }
    }

    #[test]
    fn validate_byte_range_and_content_range_reject_bad_bounds() {
        assert_eq!(validate_byte_range((0, 1)).unwrap(), 1);
        assert_eq!(validate_byte_range((10, 20)).unwrap(), 10);
        assert!(validate_byte_range((0, 0)).is_err());
        assert!(validate_byte_range((10, 10)).is_err());
        assert!(validate_byte_range((20, 10)).is_err());

        assert!(content_range_matches("bytes 10-19/100", 10, 20));
        assert!(content_range_matches("bytes 10-19/20", 10, 20));
        assert!(content_range_matches("bytes 10-19/*", 10, 20));
        assert!(!content_range_matches("bytes 10-19/19", 10, 20));
        assert!(!content_range_matches("bytes 10-18/100", 10, 20));
        assert!(!content_range_matches("bytes 9-19/100", 10, 20));
        assert!(!content_range_matches("bytes 10-19/abc", 10, 20));
        assert!(!content_range_matches("bytes 10-19/+20", 10, 20));
        assert!(!content_range_matches("bytes 0-0/10", 0, 0));
    }

    #[test]
    fn retry_delay_ms_caps_retry_after_and_avoids_shift_overflow() {
        assert_eq!(retry_delay_ms(0, Some(5)), 5_000);
        assert_eq!(retry_delay_ms(0, Some(999)), 30_000);
        assert_eq!(retry_delay_ms(0, Some(0)), 400);
        assert_eq!(retry_delay_ms(2, None), 1_600);
        assert_eq!(retry_delay_ms(100, None), 400 * 64);
    }

    #[tokio::test]
    async fn fetch_bricks_dedups_ids_checks_spans_and_rejects_bad_ranges() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(256, 7);
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "bricked_unit_fixture".to_string();
        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-unit");
        let packdir = tmp.join("pack");
        cgs_core::bricked::write_pack(&snap, &packdir, 64).unwrap();
        let meta = std::fs::read(packdir.join(META_FILE)).unwrap();
        let idx = std::fs::read(packdir.join(INDEX_FILE)).unwrap();
        let data = Arc::new(std::fs::read(packdir.join(DATA_FILE)).unwrap());
        let pack = BrickedPack::parse(&meta, &idx).unwrap();
        assert!(pack.dir.bricks.len() >= 2);

        let data_srv = Arc::clone(&data);
        let mock = Router::new().fallback(move |uri: Uri, h: HeaderMap| {
            let data = Arc::clone(&data_srv);
            async move {
                match uri.path() {
                    "/ok/gas.cgsb" | "/reordered/gas.cgsb" => {
                        let Some(r) = h.get(header::RANGE).and_then(|v| v.to_str().ok()) else {
                            return (StatusCode::OK, (*data).clone()).into_response();
                        };
                        let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                        let (a, e): (usize, usize) = (a.parse().unwrap(), e.parse().unwrap());
                        (
                            StatusCode::PARTIAL_CONTENT,
                            [(header::CONTENT_RANGE, format!("bytes {a}-{e}/{}", data.len()))],
                            data[a..=e].to_vec(),
                        )
                            .into_response()
                    }
                    "/no206/gas.cgsb" => (StatusCode::OK, (*data).clone()).into_response(),
                    "/badcr/gas.cgsb" => (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, "bytes 0-1/2".to_string())],
                        vec![0u8; 2],
                    )
                        .into_response(),
                    "/stream32" => (StatusCode::OK, vec![7u8; 32]).into_response(),
                    _ => StatusCode::NOT_FOUND.into_response(),
                }
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let ok_base = format!("http://{addr}/ok");
        let st = Mutex::new(BrickedStats::default());
        let fetched = fetch_bricks(&ok_base, &pack, &[1, 0, 1, 0], &st)
            .await
            .unwrap();
        assert_eq!(fetched.len(), 2, "duplicate brick IDs must be deduplicated");
        let stats1 = st.lock().unwrap().clone();
        assert_eq!(stats1.bricks_downloaded, 2);
        assert!(stats1.bytes_downloaded > 0);
        // Second call serves purely from cache
        let st2 = Mutex::new(BrickedStats::default());
        let fetched2 = fetch_bricks(&ok_base, &pack, &[0, 1], &st2).await.unwrap();
        assert_eq!(fetched2.len(), 2);
        assert_eq!(st2.lock().unwrap().bytes_downloaded, 0);

        // Out-of-bounds brick index returns Err instead of panicking on span (0, 0)
        let oob = pack.dir.bricks.len() + 5;
        let err = fetch_bricks(&ok_base, &pack, &[oob], &Mutex::new(BrickedStats::default()))
            .await
            .unwrap_err();
        assert!(err.contains("out of range"), "unexpected err: {err}");

        // 200 OK instead of 206 Partial Content is rejected
        let no206_err = fetch_bricks(
            &format!("http://{addr}/no206"),
            &pack,
            &[0],
            &Mutex::new(BrickedStats::default()),
        )
        .await
        .unwrap_err();
        assert!(no206_err.contains("range not honoured"), "{no206_err}");

        // Mismatched Content-Range is rejected
        let badcr_err = fetch_bricks(
            &format!("http://{addr}/badcr"),
            &pack,
            &[0],
            &Mutex::new(BrickedStats::default()),
        )
        .await
        .unwrap_err();
        assert!(badcr_err.contains("range not honoured"), "{badcr_err}");

        // Oversized metadata/index Content-Length is rejected cleanly before buffering body
        let raw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let raw_addr = raw_listener.local_addr().unwrap();
        let raw_srv = tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            if let Ok((mut sock, _)) = raw_listener.accept().await {
                let mut buf = [0u8; 512];
                let _ = sock.read(&mut buf).await;
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    MAX_META_OR_INDEX_BYTES + 1
                );
                let _ = sock.write_all(hdr.as_bytes()).await;
            }
        });
        let huge_err = get(&format!("http://{raw_addr}/huge"), None)
            .await
            .unwrap_err();
        assert!(huge_err.contains("exceeds cap"), "{huge_err}");
        raw_srv.abort();

        // Streaming body cap rejects bodies exceeding max_bytes even without oversized Content-Length
        let resp32 = http()
            .unwrap()
            .get(format!("http://{addr}/stream32"))
            .send()
            .await
            .unwrap();
        let cap_err = read_body_capped(resp32, 16, None).await.unwrap_err();
        assert!(cap_err.contains("exceed"), "{cap_err}");

        // Out-of-order brick spans are sorted by byte offset before range merging
        let mut reordered_meta = pack.meta.clone();
        reordered_meta.n_cells = 4;
        reordered_meta.brick_max_size_kpc = vec![1.0, 1.0];
        reordered_meta.brick_max_map_h_kpc = vec![1.0, 1.0];
        let rb = reordered_meta.record_bytes;
        let reordered_dir = BrickDirectory::new(
            [0.0; 3],
            [1.0; 3],
            1,
            vec![
                SpatialBrick {
                    key: 0,
                    shard_idx: 0,
                    cell_offset: 2,
                    cell_count: 2,
                    bbox_min: [0.0; 3],
                    bbox_max: [1.0; 3],
                },
                SpatialBrick {
                    key: 1,
                    shard_idx: 0,
                    cell_offset: 0,
                    cell_count: 2,
                    bbox_min: [0.0; 3],
                    bbox_max: [1.0; 3],
                },
            ],
        );
        let reordered_pack = BrickedPack {
            meta: reordered_meta,
            dir: reordered_dir,
        };
        let reordered_base = format!("http://{addr}/ok-reordered");
        let got = fetch_bricks(
            &reordered_base,
            &reordered_pack,
            &[0, 1],
            &Mutex::new(BrickedStats::default()),
        )
        .await;
        assert!(got.is_err(), "404 path should error cleanly without panic");
        // Verify valid reordered fetch against a distinct cached base (/reordered) so it does not hit /ok's cache
        let reordered_ok = format!("http://{addr}/reordered");
        let got_ok = fetch_bricks(
            &reordered_ok,
            &reordered_pack,
            &[0, 1],
            &Mutex::new(BrickedStats::default()),
        )
        .await
        .unwrap();
        let map: BTreeMap<usize, Arc<Vec<u8>>> = got_ok.into_iter().collect();
        assert_eq!(map[&0].as_slice(), &data[2 * rb..4 * rb]);
        assert_eq!(map[&1].as_slice(), &data[0..2 * rb]);

        srv.abort();
    }

    #[tokio::test]
    async fn try_load_rejects_traversal_and_query_candidates_under_allowed_prefix() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let tmp = crate::test_temp::unique_test_dir("cgs-bricked-confinement");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = Arc::clone(&hits);
        let srv = tokio::spawn(async move {
            while let Ok((_sock, _)) = listener.accept().await {
                hits_srv.fetch_add(1, Ordering::SeqCst);
            }
        });
        let prefix = format!("http://{addr}/datasets/tanmay-starslab/");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_hosted_raycast_prefix(&prefix);
        let req = HostedRayCastRequest {
            object_id: "cgm-1".to_string(),
            base_url: None,
            bundle_url: None,
            p0: Some([-10.0, 0.0, 0.0]),
            p1: Some([10.0, 0.0, 0.0]),
            ray: None,
            impact_b: None,
            azimuth_deg: None,
            inclination_deg: None,
            num_samples: None,
            scale: None,
            suite: None,
            box_size: None,
            ions: None,
            instrument: None,
            snr: None,
            b_turb_kms: None,
            synthesis: None,
            model: None,
            hi_model: None,
            estimator: None,
            lines: None,
            line_list: None,
            include_samples: false,
            include_flux_true: false,
            include_flux_lsf: false,
            include_absorbers: false,
            spice: None,
            attribution: None,
            prefer_local: None,
        };
        let bad_candidates = vec![
            format!("{prefix}../other-org/repo/gas.cgs1"),
            format!("{prefix}repo/resolve/main/1?token=x/gas.cgs1"),
            format!("{prefix}repo/resolve/main/1#frag/gas.cgs1"),
            format!("{prefix}repo/resolve/main/%2e%2e/gas.cgs1"),
        ];
        // All candidates are skipped before any network request is issued.
        let res = try_load(&state, &req, &bad_candidates, HiModel::Snapshot, Default::default()).await;
        assert!(res.unwrap().is_none());
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        srv.abort();
    }
}
