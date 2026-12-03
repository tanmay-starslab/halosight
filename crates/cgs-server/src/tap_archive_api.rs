//! Axum HTTP handlers for Wave 47A (Live IVOA TAP / ADQL Observational Archive Collector
//! & Galaxy-QSO Cross-Match Studio — GitHub Issue #189):
//! - `GET  /api/archive/providers`: List curated C5-allowlisted TAP archives, 6 presets & cached datasets
//! - `POST /api/archive/cone-search`: Execute sanitized ADQL cone search with SHA-256 disk cache + offline mirror fallback
//! - `POST /api/archive/adql`: Execute validated read-only ADQL SELECT query with SHA-256 disk cache + fallback
//! - `POST /api/archive/crossmatch-pairs`: Compute Planck18 Galaxy-QSO impact parameter rho, rho/R200 & dv
//! - `POST /api/archive/ingest`: Register queried observational table / pairs into CGS surveys + VOTable/CSV/BibTeX export

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::derived_cache::sha256_hex;
use cgs_core::obs_benchmarks::{ObsDomain, ObsLimitFlag, ObsPoint, ObsSurvey};
use cgs_core::tap_archive::{
    build_cone_search_adql, builtin_tap_presets, builtin_tap_providers,
    crossmatch_galaxy_qso_pairs, find_tap_preset, find_tap_provider, format_tap_table_csv,
    format_tap_table_votable, offline_mirror_rows, parse_tap_response_body, sanitize_adql_query,
    split_table_into_galaxies_and_qsos, validate_tap_endpoint_url, GalaxyQsoCrossmatchResult,
    GalaxyQsoPairMatch, GalaxyTargetInput, QsoSightlineInput, TapPresetSpec, TapProviderSpec,
    TapTableResult, DEFAULT_TAP_MAX_ROWS, MAX_CROSSMATCH_DV_KMS, MAX_CROSSMATCH_GALAXIES,
    MAX_CROSSMATCH_QSOS, MAX_CROSSMATCH_RHO_KPC, MAX_CROSSMATCH_ROWS, MAX_TAP_ROWS,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_LIVE_TAP_BYTES: usize = 8 * 1024 * 1024;
const MAX_CACHED_LIST_ITEMS: usize = 40;
const MAX_CUSTOM_SURVEYS: usize = 32;
const LIVE_TAP_TIMEOUT: Duration = Duration::from_secs(7);

static TAP_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static TAP_CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Build a redirect-safe HTTP client for IVOA TAP POST queries (`Policy::none()`)
/// so allowlisted TAP endpoints cannot redirect requests to arbitrary or internal hosts.
pub(crate) fn build_tap_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("cosmic-gas-studio/{}", cgs_core::ENGINE_VERSION))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(crate::security::global_ip_dns_resolver())
        .timeout(LIVE_TAP_TIMEOUT)
        .build()
        .expect("failed to build redirect-safe TAP HTTP client")
}

fn tap_http_client() -> &'static reqwest::Client {
    TAP_HTTP_CLIENT.get_or_init(build_tap_http_client)
}

fn tap_cache_dir(state: &AppState) -> PathBuf {
    state.cache.root().join("tap")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedTapDatasetSummary {
    pub cache_key: String,
    pub title: String,
    pub provider_id: String,
    pub preset_id: Option<String>,
    pub source_mode: String,
    pub row_count: usize,
    pub updated_at_ms: u64,
    pub adql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedTapEnvelope {
    pub updated_at_ms: u64,
    pub result: TapTableResult,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_cached_tap_result(cache_dir: &std::path::Path, cache_key: &str) -> Option<TapTableResult> {
    let path = cache_dir.join(format!("{cache_key}.json"));
    let raw = std::fs::read_to_string(path).ok()?;
    let env: CachedTapEnvelope = serde_json::from_str(&raw).ok()?;
    if env.result.source_mode != "live_tap" {
        return None;
    }
    Some(env.result)
}

fn write_cached_tap_result(cache_dir: &std::path::Path, cache_key: &str, result: &TapTableResult) {
    // Only persist genuine live TAP responses so synthetic offline mirrors never poison disk cache.
    if result.source_mode != "live_tap" {
        return;
    }
    if std::fs::create_dir_all(cache_dir).is_err() {
        return;
    }
    let env = CachedTapEnvelope {
        updated_at_ms: now_unix_ms(),
        result: result.clone(),
    };
    if let Ok(json) = serde_json::to_string(&env) {
        let seq = TAP_CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = cache_dir.join(format!("{cache_key}.{}.{seq}.json.tmp", std::process::id()));
        let final_path = cache_dir.join(format!("{cache_key}.json"));
        if std::fs::write(&tmp_path, json).is_ok()
            && std::fs::rename(&tmp_path, &final_path).is_err()
        {
            let _ = std::fs::remove_file(&tmp_path);
        }
    }
}

fn list_cached_tap_datasets(cache_dir: &std::path::Path) -> Vec<CachedTapDatasetSummary> {
    let mut items = Vec::new();
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return items;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(env) = serde_json::from_str::<CachedTapEnvelope>(&raw) {
                if env.result.source_mode != "live_tap" {
                    continue;
                }
                items.push(CachedTapDatasetSummary {
                    cache_key: env.result.cache_key,
                    title: env.result.title,
                    provider_id: env.result.provider_id,
                    preset_id: env.result.preset_id,
                    source_mode: env.result.source_mode,
                    row_count: env.result.row_count,
                    updated_at_ms: env.updated_at_ms,
                    adql: env.result.adql,
                });
            }
        }
    }
    items.sort_by_key(|a| std::cmp::Reverse(a.updated_at_ms));
    items.truncate(MAX_CACHED_LIST_ITEMS);
    items
}

#[derive(Debug, Serialize)]
pub struct ArchiveProvidersResponse {
    pub providers: Vec<TapProviderSpec>,
    pub presets: Vec<TapPresetSpec>,
    pub cached_datasets: Vec<CachedTapDatasetSummary>,
    pub cache_dir: String,
    pub ingested_survey_count: usize,
}

#[derive(Debug, PartialEq, Eq)]
enum TapBodyReadError {
    TooLarge,
    Transport(String),
}

/// Incrementally stream an upstream TAP response body up to `max_bytes`.
/// Rejects upfront if `Content-Length > max_bytes`, and aborts mid-stream as soon
/// as accumulated bytes would exceed `max_bytes` without buffering the full payload.
async fn read_bounded_tap_body(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, TapBodyReadError> {
    if let Some(content_len) = resp.content_length() {
        if content_len > max_bytes as u64 {
            return Err(TapBodyReadError::TooLarge);
        }
    }

    let initial_cap = resp
        .content_length()
        .map(|n| (n as usize).min(max_bytes).min(64 * 1024))
        .unwrap_or(8 * 1024);
    let mut buf = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| TapBodyReadError::Transport(e.to_string()))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(TapBodyReadError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn write_cached_tap_result_async(
    cache_dir: PathBuf,
    cache_key: String,
    result: TapTableResult,
) {
    let _ = tokio::task::spawn_blocking(move || {
        write_cached_tap_result(&cache_dir, &cache_key, &result);
    })
    .await;
}

/// `GET /api/archive/providers`
pub async fn archive_providers_handler(State(state): State<AppState>) -> Json<ArchiveProvidersResponse> {
    let cache_dir = tap_cache_dir(&state);
    let cache_dir_for_list = cache_dir.clone();
    let cached_datasets =
        tokio::task::spawn_blocking(move || list_cached_tap_datasets(&cache_dir_for_list))
            .await
            .unwrap_or_default();
    let ingested_survey_count = state
        .custom_obs_surveys
        .read()
        .map(|g| g.len())
        .unwrap_or(0);

    let cache_label = cache_dir
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("tap_archive")
        .to_string();

    Json(ArchiveProvidersResponse {
        providers: builtin_tap_providers(),
        presets: builtin_tap_presets(),
        cached_datasets,
        cache_dir: cache_label,
        ingested_survey_count,
    })
}

#[derive(Debug, Deserialize)]
pub struct ArchiveConeSearchRequest {
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub table: Option<String>,
    #[serde(default)]
    pub ra_deg: Option<f64>,
    #[serde(default)]
    pub dec_deg: Option<f64>,
    #[serde(default)]
    pub radius_arcmin: Option<f64>,
    #[serde(default)]
    pub max_rows: Option<usize>,
    #[serde(default)]
    pub prefer_offline: bool,
    #[serde(default)]
    pub bypass_cache: bool,
}

#[derive(Debug, Deserialize)]
pub struct ArchiveAdqlRequest {
    pub provider_id: String,
    pub adql: String,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub max_rows: Option<usize>,
    #[serde(default)]
    pub prefer_offline: bool,
    #[serde(default)]
    pub bypass_cache: bool,
}

struct TapExecParams<'a> {
    provider: &'a TapProviderSpec,
    adql: String,
    preset: Option<&'a TapPresetSpec>,
    title: String,
    max_rows: usize,
    center_ra_deg: Option<f64>,
    center_dec_deg: Option<f64>,
    prefer_offline: bool,
    bypass_cache: bool,
}

fn compute_tap_cache_key(
    provider_id: &str,
    validated_url: &str,
    capped_rows: usize,
    sanitized_adql: &str,
) -> String {
    sha256_hex(
        format!("v2|{provider_id}|{validated_url}|{capped_rows}|{sanitized_adql}").as_bytes(),
    )
}

#[allow(clippy::too_many_arguments)]
fn build_live_tap_result_from_body(
    body_text: &str,
    capped_rows: usize,
    cache_key: &str,
    provider: &TapProviderSpec,
    preset: Option<&TapPresetSpec>,
    title: String,
    sanitized_adql: String,
    citation: String,
    bibcode: String,
    bibtex: String,
    elapsed_ms: f64,
) -> Result<TapTableResult, String> {
    let (columns, rows) = parse_tap_response_body(body_text, capped_rows)?;
    let row_count = rows.len();
    let notice = if row_count == 0 {
        Some(format!(
            "Live {} TAP query succeeded and returned 0 matching rows.",
            provider.short_name
        ))
    } else {
        None
    };
    Ok(TapTableResult {
        query_id: format!("tap-{}", cache_key.get(..12).unwrap_or(cache_key)),
        provider_id: provider.id.clone(),
        provider_name: provider.name.clone(),
        preset_id: preset.map(|p| p.id.clone()),
        title,
        adql: sanitized_adql,
        source_mode: "live_tap".to_string(),
        cache_hit: false,
        cache_key: cache_key.to_string(),
        columns,
        rows,
        row_count,
        citation,
        bibcode,
        bibtex,
        notice,
        elapsed_ms,
    })
}

async fn execute_tap_query_with_cache(
    state: &AppState,
    params: TapExecParams<'_>,
) -> Result<TapTableResult, String> {
    let TapExecParams {
        provider,
        adql,
        preset,
        title,
        max_rows,
        center_ra_deg,
        center_dec_deg,
        prefer_offline,
        bypass_cache,
    } = params;
    let t0 = Instant::now();
    // Double-enforce strict C5 endpoint allowlist + read-only ADQL sanitization
    let validated_url = validate_tap_endpoint_url(&provider.tap_sync_url)?;
    let sanitized_adql = sanitize_adql_query(&adql)?;
    let capped_rows = max_rows.clamp(1, MAX_TAP_ROWS);

    let cache_key = compute_tap_cache_key(&provider.id, &validated_url, capped_rows, &sanitized_adql);
    let cache_dir = tap_cache_dir(state);

    if !bypass_cache && !prefer_offline {
        let cache_dir_for_read = cache_dir.clone();
        let cache_key_for_read = cache_key.clone();
        let cached_opt = tokio::task::spawn_blocking(move || {
            read_cached_tap_result(&cache_dir_for_read, &cache_key_for_read)
        })
        .await
        .ok()
        .flatten();
        if let Some(mut cached) = cached_opt {
            cached.cache_hit = true;
            cached.source_mode = "disk_cache".to_string();
            cached.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            return Ok(cached);
        }
    }

    let citation = preset
        .map(|p| p.citation.clone())
        .unwrap_or_else(|| provider.citation.clone());
    let bibcode = preset
        .map(|p| p.bibcode.clone())
        .unwrap_or_else(|| provider.bibcode.clone());
    let bibtex = preset
        .map(|p| p.bibtex.clone())
        .unwrap_or_else(|| provider.bibtex.clone());

    // Live HTTPS IVOA TAP sync execution (unless prefer_offline or offline environment)
    let fallback_reason: Option<String>;
    if !prefer_offline && std::env::var("CGS_TAP_OFFLINE_ONLY").ok().as_deref() != Some("1") {
        let form_params = [
            ("REQUEST", "doQuery"),
            ("LANG", "ADQL"),
            ("FORMAT", "csv"),
            ("MAXREC", &capped_rows.to_string()),
            ("QUERY", sanitized_adql.as_str()),
        ];

        let resp_res = tap_http_client()
            .post(&validated_url)
            .form(&form_params)
            .timeout(LIVE_TAP_TIMEOUT)
            .send()
            .await;

        match resp_res {
            Ok(resp) if resp.status().is_success() => {
                match read_bounded_tap_body(resp, MAX_LIVE_TAP_BYTES).await {
                    Ok(bytes) => {
                        let body_text = String::from_utf8_lossy(&bytes);
                        match build_live_tap_result_from_body(
                            &body_text,
                            capped_rows,
                            &cache_key,
                            provider,
                            preset,
                            title.clone(),
                            sanitized_adql.clone(),
                            citation.clone(),
                            bibcode.clone(),
                            bibtex.clone(),
                            t0.elapsed().as_secs_f64() * 1000.0,
                        ) {
                            Ok(res) => {
                                write_cached_tap_result_async(
                                    cache_dir.clone(),
                                    cache_key.clone(),
                                    res.clone(),
                                )
                                .await;
                                return Ok(res);
                            }
                            Err(parse_err) => {
                                fallback_reason = Some(format!(
                                    "Live TAP response parse fallback ({parse_err}); serving deterministic curated mirror."
                                ));
                            }
                        }
                    }
                    Err(TapBodyReadError::TooLarge) => {
                        fallback_reason = Some(
                            "Live TAP payload exceeded 8 MiB bound; serving curated offline mirror."
                                .to_string(),
                        );
                    }
                    Err(TapBodyReadError::Transport(_)) => {
                        fallback_reason = Some(format!(
                            "Live {} TAP stream interrupted; serving deterministic curated observational mirror.",
                            provider.short_name
                        ));
                    }
                }
            }
            Ok(resp) => {
                fallback_reason = Some(format!(
                    "Live {} TAP service returned HTTP {}; serving deterministic curated observational mirror.",
                    provider.short_name,
                    resp.status()
                ));
            }
            Err(_) => {
                fallback_reason = Some(format!(
                    "Live {} TAP unreachable (offline / air-gapped HPC node); serving deterministic curated observational mirror.",
                    provider.short_name
                ));
            }
        }
    } else {
        fallback_reason = Some(format!(
            "Offline mirror mode enabled — serving curated deterministic {} dataset.",
            provider.short_name
        ));
    }

    let (columns, mut rows) = offline_mirror_rows(
        &provider.id,
        preset.map(|p| p.id.as_str()),
        center_ra_deg,
        center_dec_deg,
    );
    rows.truncate(capped_rows);
    let row_count = rows.len();

    let res = TapTableResult {
        query_id: format!("tap-{}", cache_key.get(..12).unwrap_or(&cache_key)),
        provider_id: provider.id.clone(),
        provider_name: provider.name.clone(),
        preset_id: preset.map(|p| p.id.clone()),
        title,
        adql: sanitized_adql,
        source_mode: "offline_mirror".to_string(),
        cache_hit: false,
        cache_key: cache_key.clone(),
        columns,
        rows,
        row_count,
        citation,
        bibcode,
        bibtex,
        notice: fallback_reason,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };
    // Never write synthetic `offline_mirror` fallback results to the live TAP disk cache.
    Ok(res)
}

/// `POST /api/archive/cone-search`
pub async fn archive_cone_search_handler(
    State(state): State<AppState>,
    Json(req): Json<ArchiveConeSearchRequest>,
) -> Response {
    let preset = req
        .preset_id
        .as_deref()
        .and_then(find_tap_preset);

    let provider_id = req
        .provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| preset.as_ref().map(|p| p.provider_id.as_str()))
        .unwrap_or("vizier");

    let Some(provider) = find_tap_provider(provider_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown or disallowed TAP provider '{provider_id}' (allowed: simbad, vizier, mast, gaia, ned)")
            })),
        )
            .into_response();
    };

    let ra_deg = req
        .ra_deg
        .or_else(|| preset.as_ref().map(|p| p.ra_deg))
        .unwrap_or(142.154);
    let dec_deg = req
        .dec_deg
        .or_else(|| preset.as_ref().map(|p| p.dec_deg))
        .unwrap_or(40.021);
    let radius_arcmin = req
        .radius_arcmin
        .or_else(|| preset.as_ref().map(|p| p.radius_arcmin))
        .unwrap_or(15.0);
    let max_rows = req
        .max_rows
        .or_else(|| preset.as_ref().map(|p| p.max_rows))
        .unwrap_or(DEFAULT_TAP_MAX_ROWS);

    let table_override = req
        .table
        .as_deref()
        .or_else(|| preset.as_ref().map(|p| p.table_name.as_str()));

    let adql = match build_cone_search_adql(
        &provider,
        table_override,
        ra_deg,
        dec_deg,
        radius_arcmin,
        max_rows,
    ) {
        Ok(q) => q,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
    };

    let title = preset
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_else(|| {
            format!(
                "{} Cone ({:.3} deg, {:+.3} deg, r={:.1}')",
                provider.short_name, ra_deg, dec_deg, radius_arcmin
            )
        });

    match execute_tap_query_with_cache(
        &state,
        TapExecParams {
            provider: &provider,
            adql,
            preset: preset.as_ref(),
            title,
            max_rows,
            center_ra_deg: Some(ra_deg),
            center_dec_deg: Some(dec_deg),
            prefer_offline: req.prefer_offline,
            bypass_cache: req.bypass_cache,
        },
    )
    .await
    {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

/// `POST /api/archive/adql`
pub async fn archive_adql_handler(
    State(state): State<AppState>,
    Json(req): Json<ArchiveAdqlRequest>,
) -> Response {
    let Some(provider) = find_tap_provider(&req.provider_id) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unknown or disallowed TAP provider '{}' (allowed: simbad, vizier, mast, gaia, ned)", req.provider_id)
            })),
        )
            .into_response();
    };

    let sanitized = match sanitize_adql_query(&req.adql) {
        Ok(q) => q,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
    };

    let preset = req.preset_id.as_deref().and_then(find_tap_preset);
    let max_rows = req.max_rows.unwrap_or(DEFAULT_TAP_MAX_ROWS);
    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| preset.as_ref().map(|p| p.name.clone()))
        .unwrap_or_else(|| format!("{} Custom ADQL Query", provider.short_name));

    match execute_tap_query_with_cache(
        &state,
        TapExecParams {
            provider: &provider,
            adql: sanitized,
            preset: preset.as_ref(),
            title,
            max_rows,
            center_ra_deg: None,
            center_dec_deg: None,
            prefer_offline: req.prefer_offline,
            bypass_cache: req.bypass_cache,
        },
    )
    .await
    {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ArchiveCrossmatchPairsRequest {
    #[serde(default)]
    pub galaxies: Option<Vec<GalaxyTargetInput>>,
    #[serde(default)]
    pub qsos: Option<Vec<QsoSightlineInput>>,
    #[serde(default)]
    pub rows: Option<Vec<Map<String, Value>>>,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default = "default_max_rho_kpc")]
    pub max_rho_kpc: f64,
    #[serde(default = "default_max_dv_kms")]
    pub max_dv_kms: f64,
    #[serde(default)]
    pub allow_associated: bool,
}

fn default_max_rho_kpc() -> f64 {
    300.0
}

fn default_max_dv_kms() -> f64 {
    500.0
}

/// `POST /api/archive/crossmatch-pairs`
pub async fn archive_crossmatch_pairs_handler(
    Json(req): Json<ArchiveCrossmatchPairsRequest>,
) -> Response {
    if !req.max_rho_kpc.is_finite()
        || req.max_rho_kpc <= 0.0
        || req.max_rho_kpc > MAX_CROSSMATCH_RHO_KPC
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "max_rho_kpc must be finite and in (0, {MAX_CROSSMATCH_RHO_KPC}] kpc"
                )
            })),
        )
            .into_response();
    }
    if !req.max_dv_kms.is_finite()
        || req.max_dv_kms <= 0.0
        || req.max_dv_kms > MAX_CROSSMATCH_DV_KMS
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "max_dv_kms must be finite and in (0, {MAX_CROSSMATCH_DV_KMS}] km/s"
                )
            })),
        )
            .into_response();
    }
    if let Some(ref rows) = req.rows {
        if rows.len() > MAX_CROSSMATCH_ROWS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Too many cross-match rows ({}, maximum allowed is {MAX_CROSSMATCH_ROWS})",
                        rows.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let Some(ref g) = req.galaxies {
        if g.len() > MAX_CROSSMATCH_GALAXIES {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Too many galaxies ({}, maximum allowed is {MAX_CROSSMATCH_GALAXIES})",
                        g.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let Some(ref q) = req.qsos {
        if q.len() > MAX_CROSSMATCH_QSOS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Too many QSO sightlines ({}, maximum allowed is {MAX_CROSSMATCH_QSOS})",
                        q.len()
                    )
                })),
            )
                .into_response();
        }
    }

    let (galaxies, qsos) = match (req.galaxies, req.qsos) {
        (Some(g), Some(q)) => (g, q),
        _ => {
            if let Some(ref rows) = req.rows {
                split_table_into_galaxies_and_qsos(rows)
            } else {
                let preset_id = req.preset_id.as_deref().unwrap_or("cos_halos_pairs");
                let (_, mirror_rows) = offline_mirror_rows("vizier", Some(preset_id), None, None);
                split_table_into_galaxies_and_qsos(&mirror_rows)
            }
        }
    };

    if galaxies.len() > MAX_CROSSMATCH_GALAXIES || qsos.len() > MAX_CROSSMATCH_QSOS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Cross-match input exceeds limits (galaxies={}, max={MAX_CROSSMATCH_GALAXIES}; qsos={}, max={MAX_CROSSMATCH_QSOS})",
                    galaxies.len(),
                    qsos.len()
                )
            })),
        )
            .into_response();
    }

    if galaxies.is_empty() || qsos.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Cross-matching requires at least 1 galaxy (got {}) and 1 background QSO (got {})",
                    galaxies.len(),
                    qsos.len()
                )
            })),
        )
            .into_response();
    }

    let max_rho = req.max_rho_kpc;
    let max_dv = req.max_dv_kms;
    let allow_assoc = req.allow_associated;

    let res = tokio::task::spawn_blocking(move || -> GalaxyQsoCrossmatchResult {
        crossmatch_galaxy_qso_pairs(&galaxies, &qsos, max_rho, max_dv, allow_assoc)
    })
    .await;

    match res {
        Ok(xm) => (StatusCode::OK, Json(xm)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Cross-match task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ArchiveIngestRequest {
    pub name: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub citation: Option<String>,
    #[serde(default)]
    pub bibcode: Option<String>,
    #[serde(default)]
    pub bibtex: Option<String>,
    #[serde(default)]
    pub ion: Option<String>,
    #[serde(default)]
    pub pairs: Option<Vec<GalaxyQsoPairMatch>>,
    #[serde(default)]
    pub table: Option<TapTableResult>,
}

#[derive(Debug, Serialize)]
pub struct ArchiveIngestResponse {
    pub status: String,
    pub survey_id: String,
    pub survey_name: String,
    pub points_ingested: usize,
    pub total_custom_surveys: usize,
    pub csv: String,
    pub votable_xml: String,
    pub bibtex: String,
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
    }
    let clean = out.trim_matches('_');
    if clean.is_empty() {
        "tap_archive_dataset".to_string()
    } else {
        clean.chars().take(48).collect()
    }
}

/// `POST /api/archive/ingest`
pub async fn archive_ingest_handler(
    State(state): State<AppState>,
    Json(req): Json<ArchiveIngestRequest>,
) -> Response {
    let clean_name = req.name.trim().to_string();
    if clean_name.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Dataset name is required for ingestion" })),
        )
            .into_response();
    }
    if req.pairs.is_none() && req.table.is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Provide either `pairs` or `table` to ingest into Cosmic Gas Studio"
            })),
        )
            .into_response();
    }

    let computed = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let provider = req
            .provider_id
            .as_deref()
            .and_then(find_tap_provider)
            .or_else(|| find_tap_provider("vizier"))
            .ok_or_else(|| "Default TAP provider 'vizier' unavailable".to_string())?;

        let ion_tag = req
            .ion
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OVI")
            .to_string();

        let mut points: Vec<ObsPoint> = Vec::new();
        let mut export_rows: Vec<Map<String, Value>> = Vec::new();

        if let Some(ref pairs) = req.pairs {
            for p in pairs {
                let y_val = match ion_tag.to_ascii_uppercase().as_str() {
                    "HI" => p.log_n_hi,
                    "MGII" => p.log_n_mgii,
                    "CIV" => p.log_n_civ,
                    _ => p.log_n_ovi.or(p.log_n_hi),
                };
                if let Some(y) = y_val.filter(|v| v.is_finite()) {
                    points.push(ObsPoint {
                        x: p.rho_over_r200,
                        x_alt: Some(p.rho_kpc),
                        y,
                        y_err_lo: 0.12,
                        y_err_hi: 0.12,
                        limit_flag: ObsLimitFlag::Detection,
                        ion: Some(ion_tag.clone()),
                        sub_sample: Some(p.regime_label.clone()),
                        label: Some(p.pair_id.clone()),
                    });
                }
                if let Ok(Value::Object(m)) = serde_json::to_value(p) {
                    export_rows.push(m);
                }
            }
        } else if let Some(ref tbl) = req.table {
            export_rows = tbl.rows.clone();
            // Auto-crossmatch if table contains both galaxies & QSOs, else ingest numeric columns
            let (gals, qsos) = split_table_into_galaxies_and_qsos(&tbl.rows);
            if !gals.is_empty() && !qsos.is_empty() {
                let xm = crossmatch_galaxy_qso_pairs(&gals, &qsos, 300.0, 500.0, false);
                for p in &xm.pairs {
                    if let Some(y) = p.log_n_ovi.or(p.log_n_hi) {
                        points.push(ObsPoint {
                            x: p.rho_over_r200,
                            x_alt: Some(p.rho_kpc),
                            y,
                            y_err_lo: 0.12,
                            y_err_hi: 0.12,
                            limit_flag: ObsLimitFlag::Detection,
                            ion: Some(ion_tag.clone()),
                            sub_sample: Some(p.regime_label.clone()),
                            label: Some(p.pair_id.clone()),
                        });
                    }
                }
            }
            // Fallback: ingest generic rows (e.g., Gaia / JWST) as (ra_deg or z, phot/log_mstar)
            if points.is_empty() {
                for (idx, row) in tbl.rows.iter().enumerate() {
                    let x = row
                        .get("rho_kpc")
                        .or_else(|| row.get("redshift"))
                        .or_else(|| row.get("ra_deg"))
                        .and_then(Value::as_f64)
                        .unwrap_or(idx as f64);
                    let y = row
                        .get("log_n_ovi")
                        .or_else(|| row.get("log_n_hi"))
                        .or_else(|| row.get("log_mstar"))
                        .or_else(|| row.get("phot_g_mean_mag"))
                        .or_else(|| row.get("dec_deg"))
                        .and_then(Value::as_f64);
                    if let Some(yv) = y.filter(|v| v.is_finite()) {
                        points.push(ObsPoint {
                            x,
                            x_alt: None,
                            y: yv,
                            y_err_lo: 0.1,
                            y_err_hi: 0.1,
                            limit_flag: ObsLimitFlag::Detection,
                            ion: Some(ion_tag.clone()),
                            sub_sample: Some(provider.short_name.clone()),
                            label: row.get("id").and_then(Value::as_str).map(str::to_string),
                        });
                    }
                }
            }
        }

        let citation = req
            .citation
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| req.table.as_ref().map(|t| t.citation.clone()))
            .unwrap_or_else(|| provider.citation.clone());
        let bibcode = req
            .bibcode
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| req.table.as_ref().map(|t| t.bibcode.clone()))
            .unwrap_or_else(|| provider.bibcode.clone());
        let bibtex = req
            .bibtex
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| req.table.as_ref().map(|t| t.bibtex.clone()))
            .unwrap_or_else(|| provider.bibtex.clone());

        let survey_id = format!("tap_{}", sanitize_slug(&clean_name));
        let points_ingested = points.len();
        let survey = ObsSurvey {
            id: survey_id.clone(),
            name: clean_name.clone(),
            short_label: clean_name.chars().take(24).collect(),
            citation: citation.clone(),
            bibcode: bibcode.clone(),
            doi: None,
            bibtex: bibtex.clone(),
            redshift_range: "TAP Archive Query".to_string(),
            domain: ObsDomain::CgmRadial,
            x_label: "rho / R200".to_string(),
            y_label: format!("log10 N({ion_tag})"),
            x_unit: "R200".to_string(),
            x_alt_unit: Some("kpc".to_string()),
            y_unit: "cm^-2".to_string(),
            ions: vec![ion_tag],
            sub_samples: vec![provider.short_name.clone()],
            is_custom: true,
            points,
            bands: Vec::new(),
        };

        // Build CSV + VOTable XML exports
        let export_table = if let Some(tbl) = req.table {
            tbl
        } else {
            let cols: Vec<cgs_core::tap_archive::TapColumnMeta> = export_rows
                .first()
                .map(|r| {
                    r.keys()
                        .map(|k| cgs_core::tap_archive::TapColumnMeta {
                            name: k.clone(),
                            dtype: if r[k].is_number() {
                                "double".to_string()
                            } else {
                                "char".to_string()
                            },
                            unit: None,
                            ucd: None,
                        })
                        .collect()
                })
                .unwrap_or_default();
            TapTableResult {
                query_id: survey_id.clone(),
                provider_id: provider.id,
                provider_name: provider.name,
                preset_id: None,
                title: clean_name.clone(),
                adql: String::new(),
                source_mode: "ingested".to_string(),
                cache_hit: false,
                cache_key: String::new(),
                columns: cols,
                row_count: export_rows.len(),
                rows: export_rows,
                citation,
                bibcode,
                bibtex: bibtex.clone(),
                notice: None,
                elapsed_ms: 0.0,
            }
        };

        let csv = format_tap_table_csv(&export_table);
        let votable_xml = format_tap_table_votable(&export_table);
        Ok((
            survey,
            survey_id,
            clean_name,
            points_ingested,
            csv,
            votable_xml,
            bibtex,
        ))
    })
    .await;

    let (survey, survey_id, survey_name, points_ingested, csv, votable_xml, bibtex) = match computed
    {
        Ok(Ok(res)) => res,
        Ok(Err(err)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": err
                })),
            )
                .into_response();
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Archive ingestion worker failed: {err}")
                })),
            )
                .into_response();
        }
    };

    let total_custom_surveys = if let Ok(mut guard) = state.custom_obs_surveys.write() {
        if let Some(pos) = guard.iter().position(|s| s.id == survey.id) {
            guard[pos] = survey;
        } else {
            if guard.len() >= MAX_CUSTOM_SURVEYS {
                guard.remove(0);
            }
            guard.push(survey);
        }
        guard.len()
    } else {
        0
    };

    (
        StatusCode::OK,
        Json(ArchiveIngestResponse {
            status: "ok".to_string(),
            survey_id,
            survey_name,
            points_ingested,
            total_custom_surveys,
            csv,
            votable_xml,
            bibtex,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::{read_bounded_tap_body, TapBodyReadError, MAX_LIVE_TAP_BYTES};
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    async fn read_http_request_head(stream: &mut tokio::net::TcpStream) {
        let mut req_buf = [0u8; 4096];
        let mut total = 0usize;
        while total < req_buf.len() {
            match stream.read(&mut req_buf[total..]).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    total += n;
                    if req_buf[..total].windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn read_bounded_tap_body_accepts_payload_within_cap() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = b"id,ra,dec\ngal1,142.15,40.02\n".to_vec();
        let payload_srv = payload.clone();

        let srv = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_http_request_head(&mut stream).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload_srv.len()
            );
            let _ = stream.write_all(header.as_bytes()).await;
            let _ = stream.write_all(&payload_srv).await;
            let _ = stream.flush().await;
        });

        let client = reqwest::Client::new();
        let resp = client.get(format!("http://{addr}/tap")).send().await.unwrap();
        let bytes = read_bounded_tap_body(resp, MAX_LIVE_TAP_BYTES).await.unwrap();
        assert_eq!(bytes, payload);
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn read_bounded_tap_body_rejects_oversized_content_length_upfront() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let declared_len = MAX_LIVE_TAP_BYTES + 1;

        let srv = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_http_request_head(&mut stream).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nContent-Length: {declared_len}\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(header.as_bytes()).await;
            let _ = stream.flush().await;
            // Client rejects upfront from Content-Length without reading body.
            let mut drain = [0u8; 16];
            let _ = stream.read(&mut drain).await;
        });

        let client = reqwest::Client::new();
        let resp = client.get(format!("http://{addr}/tap")).send().await.unwrap();
        let err = read_bounded_tap_body(resp, MAX_LIVE_TAP_BYTES).await.unwrap_err();
        assert_eq!(err, TapBodyReadError::TooLarge);
        srv.await.unwrap();
    }

    #[tokio::test]
    async fn read_bounded_tap_body_aborts_chunked_stream_over_8mib_without_buffering_full_payload() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let bytes_sent = Arc::new(AtomicUsize::new(0));
        let bytes_sent_srv = Arc::clone(&bytes_sent);

        // Attempt to stream 64 MiB in 64 KiB chunked-encoding frames (no Content-Length).
        let total_chunks = 1024usize;
        let chunk_size = 64 * 1024usize;

        let srv = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_http_request_head(&mut stream).await;
            let header = "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            if stream.write_all(header.as_bytes()).await.is_err() {
                return;
            }
            let chunk_header = format!("{chunk_size:x}\r\n");
            let chunk_body = vec![b'x'; chunk_size];
            for _ in 0..total_chunks {
                if stream.write_all(chunk_header.as_bytes()).await.is_err()
                    || stream.write_all(&chunk_body).await.is_err()
                    || stream.write_all(b"\r\n").await.is_err()
                {
                    break;
                }
                bytes_sent_srv.fetch_add(chunk_size, Ordering::Relaxed);
            }
            let _ = stream.write_all(b"0\r\n\r\n").await;
        });

        let client = reqwest::Client::new();
        let resp = client.get(format!("http://{addr}/tap")).send().await.unwrap();
        let err = read_bounded_tap_body(resp, MAX_LIVE_TAP_BYTES).await.unwrap_err();
        assert_eq!(err, TapBodyReadError::TooLarge);
        srv.await.unwrap();

        // Must abort mid-stream well before the full 64 MiB payload is transmitted.
        let sent = bytes_sent.load(Ordering::Relaxed);
        assert!(
            sent < 32 * 1024 * 1024,
            "expected stream to abort well before 32 MiB, but mock upstream wrote {sent} bytes"
        );
    }

    #[tokio::test]
    async fn api_archive_all_five_routes_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-tap-archive-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. GET /api/archive/providers
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/archive/providers")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&r1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j1["providers"].as_array().unwrap().len(), 5);
        assert_eq!(j1["presets"].as_array().unwrap().len(), 6);
        let cache_dir_str = j1["cache_dir"].as_str().unwrap();
        assert_eq!(cache_dir_str, "tap");
        assert!(
            !cache_dir_str.contains('/') && !cache_dir_str.contains('\\'),
            "cache_dir must not leak host filesystem path: {cache_dir_str}"
        );

        // 2. POST /api/archive/cone-search (offline mirror + SHA-256 disk cache round-trip)
        let cone_req = serde_json::json!({
            "provider_id": "vizier",
            "preset_id": "cos_halos_pairs",
            "ra_deg": 142.154,
            "dec_deg": 40.021,
            "radius_arcmin": 18.0,
            "prefer_offline": true
        });
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/cone-search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(cone_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&r2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j2["source_mode"], "offline_mirror");
        assert_eq!(j2["cache_hit"], false);
        assert!(j2["row_count"].as_u64().unwrap() >= 8);

        // Repeat same prefer_offline query -> must NOT poison or hit disk_cache!
        let r2_repeat = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/cone-search")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(cone_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2_repeat.status(), StatusCode::OK);
        let j2r: serde_json::Value =
            serde_json::from_slice(&r2_repeat.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(j2r["cache_hit"], false);
        assert_eq!(j2r["source_mode"], "offline_mirror");

        // 3. POST /api/archive/adql — valid SELECT succeeds, mutating DROP blocked with 400
        let adql_bad = serde_json::json!({
            "provider_id": "simbad",
            "adql": "SELECT * FROM basic; DROP TABLE basic",
            "prefer_offline": true
        });
        let r3_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/adql")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(adql_bad.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3_bad.status(), StatusCode::BAD_REQUEST);

        let adql_ok = serde_json::json!({
            "provider_id": "mast",
            "preset_id": "jwst_nirspec_highz",
            "adql": "SELECT TOP 50 obs_id, target_name, s_ra, s_dec FROM dbo.ObsPointing WHERE obs_collection = 'JWST'",
            "prefer_offline": true
        });
        let r3_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/adql")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(adql_ok.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3_ok.status(), StatusCode::OK);
        let j3: serde_json::Value =
            serde_json::from_slice(&r3_ok.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j3["row_count"].as_u64().unwrap() >= 4);

        // 4. POST /api/archive/crossmatch-pairs
        let xm_req = serde_json::json!({
            "rows": j2["rows"],
            "max_rho_kpc": 300.0,
            "max_dv_kms": 500.0
        });
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/crossmatch-pairs")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(xm_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        let j4: serde_json::Value =
            serde_json::from_slice(&r4.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j4["pair_count"].as_u64().unwrap() >= 5);
        assert!(j4["median_rho_kpc"].as_f64().unwrap() > 0.0);

        // 5. POST /api/archive/ingest
        let ingest_req = serde_json::json!({
            "name": "COS-Halos TAP Sample",
            "provider_id": "vizier",
            "ion": "OVI",
            "pairs": j4["pairs"]
        });
        let r5 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/archive/ingest")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ingest_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r5.status(), StatusCode::OK);
        let j5: serde_json::Value =
            serde_json::from_slice(&r5.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j5["status"], "ok");
        assert!(j5["points_ingested"].as_u64().unwrap() >= 5);
        assert!(j5["votable_xml"].as_str().unwrap().contains("<VOTABLE"));
        assert!(j5["bibtex"].as_str().unwrap().contains("@ARTICLE"));

        // Verify ingested survey appears in GET /api/obs/surveys!
        let r6 = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/obs/surveys")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r6.status(), StatusCode::OK);
        let j6: serde_json::Value =
            serde_json::from_slice(&r6.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j6["custom_count"].as_u64().unwrap(), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn tap_http_client_refuses_ssrf_redirects() {
        use axum::routing::{get, post};
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };

        let secret_hit = Arc::new(AtomicBool::new(false));
        let secret_hit_get = secret_hit.clone();
        let secret_hit_post = secret_hit.clone();

        let mock_tap = axum::Router::new()
            .route(
                "/tap/sync",
                post(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/internal-secret")],
                        "redirecting",
                    )
                }),
            )
            .route(
                "/internal-secret",
                get(move || {
                    let hit = secret_hit_get.clone();
                    async move {
                        hit.store(true, Ordering::SeqCst);
                        (StatusCode::OK, "secret-data")
                    }
                })
                .post(move || {
                    let hit = secret_hit_post.clone();
                    async move {
                        hit.store(true, Ordering::SeqCst);
                        (StatusCode::OK, "secret-data")
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_tap).await;
        });

        let client = super::build_tap_http_client();
        let resp = client
            .post(format!("http://{addr}/tap/sync"))
            .form(&[("REQUEST", "doQuery"), ("LANG", "ADQL")])
            .send()
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::FOUND);
        assert!(
            !secret_hit.load(Ordering::SeqCst),
            "TAP client with Policy::none() must not follow 3xx redirects"
        );
        server_handle.abort();
    }

    #[test]
    fn tap_disk_cache_rejects_offline_mirror_and_keys_by_capped_rows() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-w72g-tap-cache-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let provider = cgs_core::tap_archive::find_tap_provider("vizier").unwrap();
        let adql = "SELECT TOP 10 Field, RAJ2000, DEJ2000 FROM \"J/ApJ/777/59/table1\"";
        let key_10 = super::compute_tap_cache_key(&provider.id, &provider.tap_sync_url, 10, adql);
        let key_50 = super::compute_tap_cache_key(&provider.id, &provider.tap_sync_url, 50, adql);
        assert_ne!(
            key_10, key_50,
            "cache_key must include capped_rows to prevent small max_rows from poisoning larger queries"
        );

        // 1. write_cached_tap_result ignores offline_mirror
        let mut offline_res = super::build_live_tap_result_from_body(
            "Field,RAJ2000,DEJ2000\nJ0910,137.6,10.2\n",
            10,
            &key_10,
            &provider,
            None,
            "Test".to_string(),
            adql.to_string(),
            provider.citation.clone(),
            provider.bibcode.clone(),
            provider.bibtex.clone(),
            1.0,
        )
        .unwrap();
        offline_res.source_mode = "offline_mirror".to_string();
        super::write_cached_tap_result(&tmp, &key_10, &offline_res);
        assert!(
            super::read_cached_tap_result(&tmp, &key_10).is_none(),
            "offline_mirror results must never be written to or read from TAP disk cache"
        );

        // 2. Even if an offline_mirror envelope already exists on disk, read_cached_tap_result rejects it
        let poisoned_env = super::CachedTapEnvelope {
            updated_at_ms: 12345,
            result: offline_res,
        };
        std::fs::write(
            tmp.join(format!("{key_10}.json")),
            serde_json::to_string(&poisoned_env).unwrap(),
        )
        .unwrap();
        assert!(super::read_cached_tap_result(&tmp, &key_10).is_none());
        assert!(super::list_cached_tap_datasets(&tmp).is_empty());

        // 3. Genuine live_tap result (including 0-row result) is preserved and cached
        let empty_live = super::build_live_tap_result_from_body(
            "Field,RAJ2000,DEJ2000\n",
            50,
            &key_50,
            &provider,
            None,
            "Empty Cone".to_string(),
            adql.to_string(),
            provider.citation.clone(),
            provider.bibcode.clone(),
            provider.bibtex.clone(),
            2.5,
        )
        .unwrap();
        assert_eq!(empty_live.source_mode, "live_tap");
        assert_eq!(empty_live.row_count, 0);
        assert!(empty_live.rows.is_empty());
        assert!(
            empty_live
                .notice
                .as_deref()
                .unwrap_or("")
                .contains("0 matching rows"),
            "0-row live TAP result must include informative notice"
        );
        super::write_cached_tap_result(&tmp, &key_50, &empty_live);
        let roundtrip = super::read_cached_tap_result(&tmp, &key_50)
            .expect("genuine live_tap entry must be read back from cache");
        assert_eq!(roundtrip.source_mode, "live_tap");
        assert_eq!(roundtrip.row_count, 0);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
