//! Hybrid zoom: native-resolution detail bricks built on demand from a `cgs-native-pack/1`.
//!
//! `GET  /api/hybrid-zoom/{dataset}/meta`  -> pack.json + `available`, `source_kind` (404 if unset)
//! `POST /api/hybrid-zoom/{dataset}/brick` -> `n^3 x 2` RG bytes (hosted log10-u8), `x-cgs-*` headers
//!
//! Source per dataset: env `CGS_HYBRID_ZOOM_SRC_<DATASET>` = a local pack directory, or a
//! `https://huggingface.co/datasets/tanmay-starslab/...` base URL read with HTTP Range requests
//! (206 required; it never falls back to a whole-file download). Caches are memory-only.

use crate::cache::{FreshLookup, LruTtlCache};
use crate::HF_ALLOWED_PREFIX;
use axum::body::Body;
use axum::extract::Path;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::io::brick_index::BrickDirectory;
use cgs_core::native_pack::{
    build_brick, cells_in_region, decode_records, read_ranges, BrickRequest, BuildError, PackMeta,
    RECORD_BYTES,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

const GAP_BYTES: u64 = 64 * 1024;
const MAX_REGION_BYTES: u64 = 64 << 20;
const DEFAULT_BUDGET_MS: u64 = 8_000;
const MAX_BUDGET_MS: u64 = 60_000;

#[derive(Debug, Clone)]
pub enum RangeSource {
    File(std::path::PathBuf),
    Http(String),
}

pub struct Pack {
    pub meta: PackMeta,
    pub meta_json: serde_json::Value,
    pub dir: BrickDirectory,
    pub src: RangeSource,
}

type RecordCache = RwLock<LruTtlCache<(String, usize), Arc<Vec<u8>>>>;
type BrickCache = RwLock<LruTtlCache<String, Arc<(Vec<u8>, usize, u64)>>>;

fn packs() -> &'static Mutex<HashMap<String, Arc<Pack>>> {
    static P: OnceLock<Mutex<HashMap<String, Arc<Pack>>>> = OnceLock::new();
    P.get_or_init(Default::default)
}
fn record_cache() -> &'static RecordCache {
    static C: OnceLock<RecordCache> = OnceLock::new();
    C.get_or_init(|| {
        RwLock::new(LruTtlCache::new(
            65_536,
            256 << 20,
            Duration::from_secs(900),
        ))
    })
}
fn brick_cache() -> &'static BrickCache {
    static C: OnceLock<BrickCache> = OnceLock::new();
    C.get_or_init(|| RwLock::new(LruTtlCache::new(256, 128 << 20, Duration::from_secs(600))))
}
fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default()
    })
}

/// `488530` / `tng50-488530` -> env suffix; `None` for anything outside `[A-Za-z0-9_-]{1,64}`.
pub fn env_key(dataset: &str) -> Option<String> {
    let ok = !dataset.is_empty()
        && dataset.len() <= 64
        && dataset
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then(|| {
        format!(
            "CGS_HYBRID_ZOOM_SRC_{}",
            dataset.to_ascii_uppercase().replace('-', "_")
        )
    })
}

pub fn source_from(value: &str) -> Result<RangeSource, String> {
    let v = value.trim().trim_end_matches('/');
    if v.starts_with("http://") || v.starts_with("https://") {
        if !format!("{v}/").starts_with(HF_ALLOWED_PREFIX) {
            return Err(format!("remote source must start with {HF_ALLOWED_PREFIX}"));
        }
        Ok(RangeSource::Http(v.to_string()))
    } else {
        Ok(RangeSource::File(v.into()))
    }
}

async fn fetch_whole(src: &RangeSource, name: &str) -> Result<Vec<u8>, String> {
    match src {
        RangeSource::File(d) => std::fs::read(d.join(name)).map_err(|e| format!("{name}: {e}")),
        RangeSource::Http(base) => {
            let r = http()
                .get(format!("{base}/{name}"))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !r.status().is_success() {
                return Err(format!("{name}: HTTP {}", r.status()));
            }
            Ok(r.bytes().await.map_err(|e| e.to_string())?.to_vec())
        }
    }
}

/// Fetch `[a, b)` of `gas.cgsn`. HTTP requires 206 with a matching Content-Range.
pub async fn fetch_range(src: &RangeSource, a: u64, b: u64) -> Result<Vec<u8>, String> {
    match src {
        RangeSource::File(d) => {
            let mut f = std::fs::File::open(d.join("gas.cgsn")).map_err(|e| e.to_string())?;
            read_ranges(&mut f, &[(a, b)]).map_err(|e| e.to_string())
        }
        RangeSource::Http(base) => {
            let r = http()
                .get(format!("{base}/gas.cgsn"))
                .header(header::RANGE, format!("bytes={}-{}", a, b - 1))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            let cr = r
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            if r.status() != StatusCode::PARTIAL_CONTENT
                || !cr.starts_with(&format!("bytes {}-{}/", a, b - 1))
            {
                return Err(format!(
                    "range request not honoured (status {}, content-range {cr:?})",
                    r.status()
                ));
            }
            let body = r.bytes().await.map_err(|e| e.to_string())?;
            if body.len() as u64 != b - a {
                return Err(format!("short range body: {} of {}", body.len(), b - a));
            }
            Ok(body.to_vec())
        }
    }
}

pub async fn load_pack(dataset: &str) -> Result<Option<Arc<Pack>>, String> {
    let Some(key) = env_key(dataset) else {
        return Err("bad dataset name".into());
    };
    if let Some(p) = packs().lock().unwrap().get(dataset) {
        return Ok(Some(p.clone()));
    }
    let Ok(value) = std::env::var(&key) else {
        return Ok(None);
    };
    let src = source_from(&value)?;
    let meta_bytes = fetch_whole(&src, "pack.json").await?;
    let meta: PackMeta =
        serde_json::from_slice(&meta_bytes).map_err(|e| format!("pack.json: {e}"))?;
    if meta.schema != "cgs-native-pack/1" {
        return Err(format!("unsupported pack schema {:?}", meta.schema));
    }
    let meta_json: serde_json::Value =
        serde_json::from_slice(&meta_bytes).map_err(|e| e.to_string())?;
    let dir = BrickDirectory::from_bytes(&fetch_whole(&src, "gas.cgs-idx").await?)
        .map_err(|e| e.to_string())?;
    if dir.total_cells != meta.n_cells {
        return Err("gas.cgs-idx and pack.json disagree on the cell count".into());
    }
    let p = Arc::new(Pack {
        meta,
        meta_json,
        dir,
        src,
    });
    packs()
        .lock()
        .unwrap()
        .insert(dataset.to_string(), p.clone());
    Ok(Some(p))
}

/// Records of every brick overlapping `center +- half`, through the record LRU.
/// Returns (record bytes, bytes read from the source, range requests).
pub async fn region_records(
    dataset: &str,
    pack: &Pack,
    center: [f64; 3],
    half: f64,
) -> Result<(Vec<u8>, u64, usize), String> {
    let lo = center.map(|c| (c - half) as f32);
    let hi = center.map(|c| (c + half) as f32);
    let hits: Vec<usize> = pack
        .dir
        .bricks
        .iter()
        .enumerate()
        .filter(|(_, b)| b.intersects_aabb(lo, hi))
        .map(|(i, _)| i)
        .collect();
    let mut have: HashMap<usize, Arc<Vec<u8>>> = HashMap::new();
    {
        let c = record_cache().read().unwrap();
        for &i in &hits {
            if let FreshLookup::Hit(v) = c.get_if_fresh(&(dataset.to_string(), i)) {
                have.insert(i, v);
            }
        }
    }
    let missing: Vec<usize> = hits
        .iter()
        .copied()
        .filter(|i| !have.contains_key(i))
        .collect();
    let span = |i: usize| {
        let b = &pack.dir.bricks[i];
        let a = b.cell_offset * RECORD_BYTES as u64;
        (a, a + b.cell_count as u64 * RECORD_BYTES as u64)
    };
    let total: u64 = missing.iter().map(|&i| span(i).1 - span(i).0).sum();
    if total > MAX_REGION_BYTES {
        return Err(format!(
            "region needs {total} bytes, above the {MAX_REGION_BYTES} cap"
        ));
    }
    // merge missing bricks (Morton order -> mostly contiguous) into few range reads
    let mut groups: Vec<(u64, u64, Vec<usize>)> = Vec::new();
    for &i in &missing {
        let (a, b) = span(i);
        match groups.last_mut() {
            Some(g) if a <= g.1 + GAP_BYTES => {
                g.1 = g.1.max(b);
                g.2.push(i);
            }
            _ => groups.push((a, b, vec![i])),
        }
    }
    let mut read = 0u64;
    for (a, b, ids) in &groups {
        let bytes = fetch_range(&pack.src, *a, *b).await?;
        read += bytes.len() as u64;
        let mut c = record_cache().write().unwrap();
        for &i in ids {
            let (s, e) = span(i);
            let v = Arc::new(bytes[(s - a) as usize..(e - a) as usize].to_vec());
            c.insert((dataset.to_string(), i), v.clone(), v.len());
            have.insert(i, v);
        }
    }
    let mut out = Vec::new();
    for i in hits {
        out.extend_from_slice(&have[&i]);
    }
    Ok((out, read, groups.len()))
}

fn err(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": msg.into() }))).into_response()
}

pub async fn meta_handler(Path(dataset): Path<String>) -> Response {
    match load_pack(&dataset).await {
        Ok(Some(p)) => {
            let mut v = p.meta_json.clone();
            v["available"] = serde_json::json!(true);
            v["brick_boxes"] = serde_json::json!(p
                .dir
                .bricks
                .iter()
                .map(|b| [
                    b.bbox_min[0],
                    b.bbox_min[1],
                    b.bbox_min[2],
                    b.bbox_max[0],
                    b.bbox_max[1],
                    b.bbox_max[2]
                ])
                .collect::<Vec<_>>());
            v["source_kind"] = serde_json::json!(match p.src {
                RangeSource::File(_) => "file",
                RangeSource::Http(_) => "hf",
            });
            Json(v).into_response()
        }
        Ok(None) => err(
            StatusCode::NOT_FOUND,
            "no hybrid-zoom source configured for this dataset",
        ),
        Err(e) => err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct BrickBody {
    #[serde(flatten)]
    pub req: BrickRequest,
    #[serde(default)]
    pub budget_ms: Option<u64>,
}

/// Sets the flag when the handler future is dropped (client abort), so the blocking build stops
/// at its next chunk.
struct CancelOnDrop(Arc<AtomicBool>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

pub async fn brick_handler(Path(dataset): Path<String>, Json(body): Json<BrickBody>) -> Response {
    let t0 = Instant::now();
    let pack = match load_pack(&dataset).await {
        Ok(Some(p)) => p,
        Ok(None) => return err(StatusCode::NOT_FOUND, "no hybrid-zoom source configured"),
        Err(e) => return err(StatusCode::BAD_REQUEST, e),
    };
    let req = body.req;
    if !(req.n.is_power_of_two() && (8..=256).contains(&req.n))
        || !(req.half_kpc.is_finite() && req.half_kpc > 0.0 && req.half_kpc <= 100.0)
        || req
            .center_kpc
            .iter()
            .any(|c| !c.is_finite() || c.abs() > 1000.0)
    {
        return err(
            StatusCode::BAD_REQUEST,
            "n must be a power of two in [8, 256], half_kpc in (0, 100]",
        );
    }
    let budget = Duration::from_millis(
        body.budget_ms
            .unwrap_or(DEFAULT_BUDGET_MS)
            .clamp(100, MAX_BUDGET_MS),
    );
    let key = format!(
        "{dataset}|{}|{}|{}|{:?}|{}|{}",
        req.deposition.as_deref().unwrap_or("exact"),
        req.field,
        req.weight.as_deref().unwrap_or(""),
        req.center_kpc.map(|c| (c * 1e4).round() as i64),
        (req.half_kpc * 1e4).round() as i64,
        req.n
    );
    let hit = match brick_cache().read().unwrap().get_if_fresh(&key) {
        FreshLookup::Hit(v) => Some(v),
        _ => None,
    };
    let (built, read, ranges, fetch_ms) = if let Some(v) = hit {
        (v, 0, 0, 0.0)
    } else {
        let tf = Instant::now();
        let (bytes, read, ranges) =
            match region_records(&dataset, &pack, req.center_kpc, req.half_kpc).await {
                Ok(r) => r,
                Err(e) => return err(StatusCode::BAD_GATEWAY, e),
            };
        let fetch_ms = tf.elapsed().as_secs_f64() * 1e3;
        let cancel = Arc::new(AtomicBool::new(false));
        let _guard = CancelOnDrop(cancel.clone());
        // the budget bounds the build only: a cold HF range read (seconds) must not 504 the build,
        // whose records are by then cached
        let deadline = Some(Instant::now() + budget);
        let p2 = pack.clone();
        let req2 = req.clone();
        let job = tokio::task::spawn_blocking(move || {
            let cells = decode_records(&bytes).map_err(BuildError::BadRequest)?;
            let cells = cells_in_region(&cells, req2.center_kpc, req2.half_kpc);
            build_brick(&cells, &p2.meta, &req2, &cancel, deadline)
        });
        match job.await {
            Ok(Ok(b)) => {
                let v = Arc::new((b.rg, b.cells, read));
                brick_cache()
                    .write()
                    .unwrap()
                    .insert(key, v.clone(), v.0.len());
                (v, read, ranges, fetch_ms)
            }
            Ok(Err(BuildError::BadRequest(m))) => return err(StatusCode::BAD_REQUEST, m),
            Ok(Err(BuildError::Budget)) => {
                return err(StatusCode::GATEWAY_TIMEOUT, "time budget exceeded")
            }
            Ok(Err(BuildError::Cancelled)) => {
                return err(
                    StatusCode::from_u16(499).unwrap_or(StatusCode::REQUEST_TIMEOUT),
                    "cancelled",
                )
            }
            Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        }
    };
    let mut resp = Response::new(Body::from(built.0.clone()));
    let h = resp.headers_mut();
    let mut put = |k: &'static str, v: String| {
        if let Ok(v) = HeaderValue::from_str(&v) {
            h.insert(k, v);
        }
    };
    put("content-type", "application/octet-stream".into());
    put("x-cgs-n", req.n.to_string());
    put(
        "x-cgs-center",
        format!(
            "{},{},{}",
            req.center_kpc[0], req.center_kpc[1], req.center_kpc[2]
        ),
    );
    put("x-cgs-half", req.half_kpc.to_string());
    put("x-cgs-cells", built.1.to_string());
    put("x-cgs-bytes-read", read.to_string());
    put("x-cgs-ranges", ranges.to_string());
    put("x-cgs-fetch-ms", format!("{fetch_ms:.1}"));
    put(
        "x-cgs-elapsed-ms",
        format!("{:.1}", t0.elapsed().as_secs_f64() * 1e3),
    );
    put(
        "x-cgs-deposition",
        match req.deposition.as_deref() {
            Some("fast") => "fast_cubic".into(),
            _ => "exact_cubic".into(),
        },
    );
    put("access-control-expose-headers", "x-cgs-n,x-cgs-center,x-cgs-half,x-cgs-cells,x-cgs-bytes-read,x-cgs-ranges,x-cgs-fetch-ms,x-cgs-elapsed-ms,x-cgs-deposition".into());
    resp
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;

    fn fixture_dir() -> std::path::PathBuf {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../cgs-core/tests/data/native_pack")
    }

    #[test]
    fn dataset_names_are_sanitised() {
        assert_eq!(
            env_key("tng50-488530").as_deref(),
            Some("CGS_HYBRID_ZOOM_SRC_TNG50_488530")
        );
        assert!(env_key("../etc").is_none());
        assert!(env_key("a b").is_none());
        assert!(env_key("").is_none());
        assert!(source_from("https://evil.example/x").is_err());
        assert!(matches!(
            source_from("https://huggingface.co/datasets/tanmay-starslab/x/resolve/main"),
            Ok(RangeSource::Http(_))
        ));
    }

    /// Serve the fixture's gas.cgsn with Range support on a loopback port and check that the HTTP
    /// reader returns the same bytes as the file reader, and refuses a server that ignores Range.
    #[tokio::test]
    async fn http_range_reader_matches_file_reader() {
        let data = Arc::new(std::fs::read(fixture_dir().join("gas.cgsn")).unwrap());
        let d2 = data.clone();
        let app = axum::Router::new()
            .route(
                "/datasets/tanmay-starslab/t/gas.cgsn",
                get(move |headers: axum::http::HeaderMap| {
                    let data = d2.clone();
                    async move {
                        let r = headers
                            .get(header::RANGE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let (a, b) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                        let (a, b): (usize, usize) = (a.parse().unwrap(), b.parse().unwrap());
                        let mut resp = Response::new(Body::from(data[a..=b].to_vec()));
                        *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
                        resp.headers_mut().insert(
                            header::CONTENT_RANGE,
                            HeaderValue::from_str(&format!("bytes {a}-{b}/{}", data.len()))
                                .unwrap(),
                        );
                        resp
                    }
                }),
            )
            .route(
                "/datasets/tanmay-starslab/bad/gas.cgsn",
                get(|| async { "whole file" }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http_src = RangeSource::Http(format!("http://{addr}/datasets/tanmay-starslab/t"));
        let file_src = RangeSource::File(fixture_dir());
        for (a, b) in [(0u64, 56u64), (560, 5600), (55_944, 56_000)] {
            assert_eq!(
                fetch_range(&http_src, a, b).await.unwrap(),
                fetch_range(&file_src, a, b).await.unwrap()
            );
        }
        let bad = RangeSource::Http(format!("http://{addr}/datasets/tanmay-starslab/bad"));
        assert!(fetch_range(&bad, 0, 56).await.is_err());
    }

    #[tokio::test]
    async fn brick_route_builds_from_the_fixture_and_rejects_bad_requests() {
        std::env::set_var("CGS_HYBRID_ZOOM_SRC_FIXTURE_T", fixture_dir());
        let ok = |n: usize, field: &str| BrickBody {
            req: BrickRequest {
                field: field.into(),
                weight: Some("nH".into()),
                center_kpc: [60.0, -30.0, 10.0],
                half_kpc: 4.0,
                n,
                deposition: Some("fast".into()),
            },
            budget_ms: Some(30_000),
        };
        let r = brick_handler(Path("fixture-t".into()), Json(ok(16, "T"))).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()["x-cgs-n"], "16");
        let body = axum::body::to_bytes(r.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(body.len(), 2 * 16 * 16 * 16);
        assert!(
            body.iter().step_by(2).any(|q| *q > 0),
            "clump should deposit something"
        );
        let r = brick_handler(Path("fixture-t".into()), Json(ok(12, "T"))).await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        let r = brick_handler(Path("fixture-t".into()), Json(ok(16, "vx"))).await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        let r = meta_handler(Path("no-such-dataset".into())).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        let r = meta_handler(Path("fixture-t".into())).await;
        assert_eq!(r.status(), StatusCode::OK);
    }
}
