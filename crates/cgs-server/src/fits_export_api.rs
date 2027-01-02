//! Wave 65A (Issue #288): Pure-Rust Standard FITS 4.0 WCS 2D/3D Export API (`cgs-server`).
//!
//! Endpoints:
//! - `POST /api/export/fits-2d`: Renders a 2D projected physical map (`nx × ny`, default `128×128`,
//!   max `512×512`) of any supported gas/ion/X-ray field (`nH`, `T`, `Z`, `OVI`, `MgII`, `HI`,
//!   `CIV`, `Xray`, TEMET thermodynamic fields, or client-inspected 2D observatory arrays) along
//!   axis (`x`, `y`, `z`) on the active `GasSnapshot`, serializes a standards-compliant FITS 4.0
//!   Primary HDU with physical kpc WCS headers, and streams `application/fits`.
//! - `POST /api/export/fits-cube`: Voxelizes a 3D datacube (`grid_n^3`, default `48`, max `128`)
//!   on the active `GasSnapshot`, serializes a standards-compliant 3D FITS 4.0 (`NAXIS = 3`) cube
//!   with physical kpc WCS headers, and streams `application/fits`.

use crate::{
    api_helpers::demo_prefix, binary_payload::MapBody, hosted_raycast, maps_hosted,
    routes_spectra::resolve_snapshot_for_request, AppState, LoadedSnapshot,
};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    fits_export::{
        fits_simcode_label, project_snapshot_2d_fits_field, write_fits_2d, write_fits_3d,
        Fits2DField, FitsProjectionAxis, FitsWcsMetadata, FITS_BLOCK_BYTES,
    },
    volume::{voxelize_cube, VolumeField, VolumeRequest},
};
use serde::{de, Deserialize, Deserializer};
use std::marker::PhantomData;
use std::sync::Arc;

/// Maximum pixel count for direct 2D FITS exports (`4096 × 4096`).
pub const MAX_DIRECT_FITS_2D_VALUES: usize = 4096 * 4096;

/// Maximum HTTP body size for `POST /api/export/fits-2d` (256 MiB) so valid
/// `4096 × 4096` JSON pixel arrays from `Observatory2DInspector` are accepted
/// while [`deserialize_bounded_optional_vec`] bounds decoded element count.
pub const MAX_FITS_2D_BODY_BYTES: usize = 256 * 1024 * 1024;

/// Streaming serde deserializer for map pixels (`null` for no value) that rejects
/// arrays exceeding [`MAX_DIRECT_FITS_2D_VALUES`] before full allocation.
pub(crate) fn deserialize_bounded_optional_vec<'de, D, T>(
    deserializer: D,
) -> Result<Option<Vec<Option<T>>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct BoundedOptVecVisitor<T>(PhantomData<T>);

    impl<'de, T: Deserialize<'de>> de::Visitor<'de> for BoundedOptVecVisitor<T> {
        type Value = Option<Vec<Option<T>>>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                formatter,
                "null or a JSON array of at most {MAX_DIRECT_FITS_2D_VALUES} optional floats"
            )
        }

        fn visit_none<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_some<D2>(self, deserializer: D2) -> Result<Self::Value, D2::Error>
        where
            D2: Deserializer<'de>,
        {
            deserializer.deserialize_seq(BoundedSeqVisitor(PhantomData)).map(Some)
        }

        fn visit_seq<A>(self, seq: A) -> Result<Self::Value, A::Error>
        where
            A: de::SeqAccess<'de>,
        {
            BoundedSeqVisitor(PhantomData).visit_seq(seq).map(Some)
        }
    }

    struct BoundedSeqVisitor<T>(PhantomData<T>);

    impl<'de, T: Deserialize<'de>> de::Visitor<'de> for BoundedSeqVisitor<T> {
        type Value = Vec<Option<T>>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                formatter,
                "a JSON array of at most {MAX_DIRECT_FITS_2D_VALUES} optional floats"
            )
        }

        fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
        where
            A: de::SeqAccess<'de>,
        {
            let cap = seq
                .size_hint()
                .unwrap_or(0)
                .min(MAX_DIRECT_FITS_2D_VALUES)
                .min(65_536);
            let mut out = Vec::with_capacity(cap);
            while let Some(elem) = seq.next_element::<Option<T>>()? {
                if out.len() >= MAX_DIRECT_FITS_2D_VALUES {
                    return Err(de::Error::custom(format!(
                        "values array exceeds maximum allowed length ({MAX_DIRECT_FITS_2D_VALUES})"
                    )));
                }
                out.push(elem);
            }
            Ok(out)
        }
    }

    deserializer.deserialize_option(BoundedOptVecVisitor(PhantomData))
}

fn sanitize_slug(raw: &str) -> String {
    let slug: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let trimmed = slug.trim_matches('_');
    if trimmed.is_empty() {
        "map".to_string()
    } else {
        trimmed.chars().take(32).collect()
    }
}

/// Maximum characters retained when sanitizing untrusted FITS header strings.
const MAX_FITS_HEADER_INPUT_CHARS: usize = 256;

fn sanitize_fits_ascii(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_FITS_HEADER_INPUT_CHARS));
    for ch in raw.chars() {
        if out.len() >= MAX_FITS_HEADER_INPUT_CHARS {
            break;
        }
        match ch {
            '₀' => out.push('0'),
            '₁' => out.push('1'),
            '₂' => out.push('2'),
            '₃' => out.push('3'),
            '₄' => out.push('4'),
            '₅' => out.push('5'),
            '₆' => out.push('6'),
            '₇' => out.push('7'),
            '₈' => out.push('8'),
            '₉' => out.push('9'),
            '⁰' => out.push_str("^0"),
            '¹' => out.push_str("^1"),
            '²' => out.push_str("^2"),
            '³' => out.push_str("^3"),
            '⁴' => out.push_str("^4"),
            '⁵' => out.push_str("^5"),
            '⁶' => out.push_str("^6"),
            '⁷' => out.push_str("^7"),
            '⁸' => out.push_str("^8"),
            '⁹' => out.push_str("^9"),
            '⁻' => out.push_str("^-"),
            '⁺' => out.push_str("^+"),
            '☉' => out.push_str("sun"),
            'σ' => out.push_str("sigma"),
            '°' => out.push_str("deg"),
            '×' => out.push('x'),
            '−' | '–' | '—' => out.push('-'),
            '\t' | '\n' | '\r' => out.push(' '),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            _ => {}
        }
    }
    // Collapse consecutive `^-^2` -> `^-2` when both sign and digit were superscripts
    out.replace("^-^", "^-")
        .replace("^+^", "^+")
        .trim()
        .to_string()
}

fn direct_axis_ctypes(axis: Option<&str>) -> [&'static str; 2] {
    match axis.map(|a| a.trim().to_ascii_lowercase()).as_deref() {
        Some("xz") | Some("y") => ["X-KPC", "Z-KPC"],
        Some("yz") | Some("x") => ["Y-KPC", "Z-KPC"],
        _ => ["X-KPC", "Y-KPC"],
    }
}

fn default_ra_increases_with_x() -> bool {
    true
}

/// Request payload for `POST /api/export/fits-2d`.
#[derive(Debug, Deserialize)]
pub struct FitsExport2DRequest {
    /// Physical field name (`nH`, `T`, `Z`, `OVI`, `MgII`, `HI`, `CIV`, `Xray`, etc.).
    #[serde(default, alias = "layer")]
    pub field: Option<String>,
    /// Projection line-of-sight axis (`"x"`, `"y"`, `"z"`, `"xy"`, `"xz"`, `"yz"`; default `"z"`).
    #[serde(default)]
    pub axis: Option<String>,
    /// Image width (`NAXIS1`, default `128`, clamped `16..=512`).
    #[serde(default)]
    pub nx: Option<usize>,
    /// Image height (`NAXIS2`, default `128`, clamped `16..=512`).
    #[serde(default)]
    pub ny: Option<usize>,
    /// Optional square size fallback when `nx`/`ny` are omitted.
    #[serde(default)]
    pub size: Option<usize>,
    /// Optional physical half-extent in kpc (defaults to active snapshot half-box).
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Optional projection center in kpc.
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional redshift override.
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Optional catalog object parameters.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional direct 2D pixel array supplied by `Observatory2DInspector` (length `nx * ny`).
    #[serde(default, deserialize_with = "deserialize_bounded_optional_vec")]
    pub values: Option<Vec<Option<f32>>>,
    /// Optional explicit physical unit (`BUNIT`) when exporting client-supplied 2D arrays.
    #[serde(default)]
    pub bunit: Option<String>,
    /// Optional explicit object / map title (`OBJECT`) when exporting client-supplied 2D arrays.
    #[serde(default)]
    pub object_label: Option<String>,
    /// Simulation code or suite (`SIMCODE`) of client-supplied 2D arrays; no card when absent.
    #[serde(default)]
    pub simcode: Option<String>,
    /// How a client-supplied 2D array was made (method, depth, width, ...), one `COMMENT` each.
    #[serde(default)]
    pub notes: Vec<String>,
    /// Optional celestial Right Ascension [deg] for TAN WCS export of client-supplied 2D arrays.
    #[serde(default)]
    pub ra_deg: Option<f64>,
    /// Optional celestial Declination [deg] for TAN WCS export of client-supplied 2D arrays.
    #[serde(default)]
    pub dec_deg: Option<f64>,
    /// Write `CDELT1 > 0` (RA grows with pixel x) for the extent-based celestial WCS route.
    /// Defaults to `true` to match the `+los` receding (observer at `-los`) convention used by
    /// right-handed `ProjectionCamera` views and `ppv_cube_fits`; pass `false` for left-handed
    /// cameras or East-left maps. Ignored when `cd_deg` or `cdelt_deg` is supplied.
    #[serde(default = "default_ra_increases_with_x")]
    pub ra_increases_with_x: bool,
    /// Local fallback distance [Mpc] that sets the angular scale of a celestial WCS built from
    /// `half_extent_kpc` when `redshift` is absent or `<= 1e-4` (matching
    /// `wcs_kpc_per_arcsec_or_distance` and the UI `planck18KpcPerArcsec` scale bar).
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    /// Source-image 1-indexed FITS reference pixel `[CRPIX1, CRPIX2]`. When omitted, defaults
    /// to the image center `[(nx + 1) / 2, (ny + 1) / 2]`.
    #[serde(default)]
    pub crpix: Option<[f64; 2]>,
    /// Source-image 2x2 WCS `CD` matrix `[CD1_1, CD1_2, CD2_1, CD2_2]` in deg/px. With
    /// `ra_deg`/`dec_deg`, written verbatim as `CD1_1`..`CD2_2` (preserving rotation, shear,
    /// and parity), taking precedence over `cdelt_deg` and the extent route.
    #[serde(default)]
    pub cd_deg: Option<[f64; 4]>,
    /// Optional WCS spherical projection code (`"TAN"`, `"SIN"`, `"CAR"`, `"ARC"`, `"ZEA"`,
    /// `"STG"`, `"AIT"`). Defaults to `"TAN"` when omitted.
    #[serde(default)]
    pub wcs_projection: Option<String>,
    /// Source-image pixel scale [deg/px] (`CDELT1`, `CDELT2`). With `ra_deg`/`dec_deg` (and no
    /// `cd_deg`) it is written as given, so a loaded sky image keeps its own scale and parity.
    #[serde(default)]
    pub cdelt_deg: Option<[f64; 2]>,
}

/// Request payload for `POST /api/export/fits-cube`.
#[derive(Debug, Deserialize)]
pub struct FitsExportCubeRequest {
    /// Physical field name (`nH`, `T`, `Z`, `OVI`, `MgII`, `HI`, `CIV`, `Xray`, etc.).
    #[serde(default, alias = "layer")]
    pub field: Option<String>,
    /// Cubic voxel resolution `N` (`NAXIS1 = NAXIS2 = NAXIS3 = N`, default `48`, clamped `8..=128`).
    #[serde(default, alias = "resolution")]
    pub grid_n: Option<usize>,
    /// Optional physical half-extent in kpc (defaults to active snapshot half-box).
    #[serde(default, alias = "half_width_kpc")]
    pub half_extent_kpc: Option<f64>,
    /// Optional cube center in kpc.
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional redshift override.
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Optional catalog object parameters.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

fn build_fits_response(fits_bytes: Vec<u8>, filename: &str, shape_header: &str) -> Response {
    let blocks = fits_bytes.len() / FITS_BLOCK_BYTES;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/fits"),
    );
    if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, val);
    }
    if let Ok(val) = HeaderValue::from_str(shape_header) {
        headers.insert("x-cgs-fits-shape", val);
    }
    if let Ok(val) = HeaderValue::from_str(&blocks.to_string()) {
        headers.insert("x-cgs-fits-blocks", val);
    }
    (StatusCode::OK, headers, fits_bytes).into_response()
}

/// Route-scoped middleware that acquires a concurrency permit BEFORE Axum buffers up to 256 MiB
/// of request body or deserializes `FitsExport2DRequest` JSON, preventing multi-gigabyte RSS spikes.
pub async fn fits_2d_concurrency_guard_middleware(
    State(sem): State<Arc<tokio::sync::Semaphore>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let permit = match Arc::clone(&sem).try_acquire_owned() {
        Ok(p) => p,
        Err(_) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "error": "Too many concurrent direct 2D FITS exports in progress; retry shortly"
                })),
            )
                .into_response();
        }
    };
    let response = next.run(request).await;
    drop(permit);
    response
}

/// The gas to write and its source: the open file or a demo, else the published gas cells of a hosted object,
/// whose id comes back too (the bundle itself is only called `gas.cgs1`).
async fn resolve_gas(
    state: &AppState,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String, Option<String>), Box<Response>> {
    let hosted = object_id.as_deref().map(str::trim).and_then(|id| {
        let raw_id = hosted_raycast::normalize_hosted_object_id(id).ok()?;
        Some(maps_hosted::Selection { object_id: id.to_string(), raw_id, requested: "hosted_cells" })
    });
    match (resolve_snapshot_for_request(state, object_id, scale, suite, box_size).await, hosted) {
        (Err(resp), Some(sel)) if resp.status() == StatusCode::NOT_FOUND => {
            let bundle = maps_hosted::get_bundle(state, &sel, None, None).await.map_err(|e| e.into_response())?;
            Ok((bundle.loaded, sel.requested.to_string(), Some(sel.object_id)))
        }
        (res, _) => res.map(|(loaded, source)| (loaded, source, None)),
    }
}

/// `POST /api/export/fits-2d` — Render 2D projected map (or wrap inspected 2D map) as FITS 4.0 WCS.
pub async fn export_fits_2d_handler(
    State(state): State<AppState>,
    MapBody(mut req, block): MapBody<FitsExport2DRequest, MAX_FITS_2D_BODY_BYTES>,
) -> Response {
    if let Some(block) = block {
        if block.len() > MAX_DIRECT_FITS_2D_VALUES {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Map of {} pixels exceeds the limit of {MAX_DIRECT_FITS_2D_VALUES}", block.len())
                })),
            )
                .into_response();
        }
        req.values = Some((0..block.len()).map(|i| Some(block.get(i) as f32)).collect());
    }
    // Fast path: Observatory2DInspector exporting an inspected 2D array directly with WCS metadata
    if let Some(mut raw_vals) = req.values {
        let nx = req.nx.or(req.size).unwrap_or(0);
        let ny = req.ny.or(req.size).unwrap_or(0);
        if nx == 0 || ny == 0 || nx > 4096 || ny > 4096 || nx.checked_mul(ny) != Some(raw_vals.len())
        {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Invalid 2D array dimensions ({nx}x{ny}) for {} values",
                        raw_vals.len()
                    )
                })),
            )
                .into_response();
        }
        let layer_raw = req
            .field
            .as_deref()
            .map(sanitize_fits_ascii)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "observatory_2d".to_string());
        let object_label = req
            .object_label
            .as_deref()
            .map(sanitize_fits_ascii)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| layer_raw.clone());
        // A dimensionless quantity has BUNIT = '' in FITS; astropy rejects 'dimensionless'.
        let bunit = sanitize_fits_ascii(req.bunit.as_deref().unwrap_or(""));
        let bunit = if bunit.eq_ignore_ascii_case("dimensionless") {
            String::new()
        } else {
            bunit
        };
        if let Some(h) = req.half_extent_kpc {
            if !h.is_finite() || h <= 0.0 {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("half_extent_kpc must be a finite positive number, got {h}")
                    })),
                )
                    .into_response();
            }
            if !(2.0 * h).is_finite() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("half_extent_kpc overflows FITS span (2 * h), got {h:e}")
                    })),
                )
                    .into_response();
            }
            let max_n = nx.max(ny) as f64;
            let half_x = h * (nx as f64) / max_n;
            let half_y = h * (ny as f64) / max_n;
            if !half_x.is_finite()
                || half_x <= 0.0
                || !(2.0 * half_x).is_finite()
                || !half_y.is_finite()
                || half_y <= 0.0
                || !(2.0 * half_y).is_finite()
            {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("half_extent_kpc underflows or overflows pixel extent for {nx}x{ny}, got {h:e}")
                    })),
                )
                    .into_response();
            }
        }
        if let Some(z) = req.redshift {
            if !z.is_finite() || z < 0.0 {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("redshift must be a finite non-negative number, got {z}")
                    })),
                )
                    .into_response();
            }
        }
        let celestial_wcs = match (req.ra_deg, req.dec_deg) {
            (Some(ra), Some(dec)) => {
                if !ra.is_finite() || !(-360.0..=360.0).contains(&ra) {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!("ra_deg must be a finite number in [-360, 360], got {ra}")
                        })),
                    )
                        .into_response();
                }
                if !dec.is_finite() || !(-90.0..=90.0).contains(&dec) {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!("dec_deg must be a finite number in [-90, 90], got {dec}")
                        })),
                    )
                        .into_response();
                }
                Some((ra, dec))
            }
            (Some(_), None) | (None, Some(_)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": "Both ra_deg and dec_deg must be provided together for celestial TAN WCS"
                    })),
                )
                    .into_response();
            }
            (None, None) => None,
        };
        // No hidden geometry: a sky WCS needs the source pixel scale, or an extent plus a
        // distance or redshift; without either a physical extent the WCS is pixel-only.
        let half_kpc = req.half_extent_kpc;
        let redshift = req.redshift;
        let bad = |msg: String| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response()
        };
        if let Some(d) = req.distance_mpc {
            if !d.is_finite() || d <= 0.0 {
                return bad(format!(
                    "distance_mpc must be a finite positive number, got {d}"
                ));
            }
        }
        if let Some([px, py]) = req.crpix {
            if !px.is_finite() || !py.is_finite() {
                return bad(format!(
                    "crpix must be two finite numbers, got [{px}, {py}]"
                ));
            }
        }
        enum DirectSkyTransform {
            Cd([f64; 4]),
            Cdelt([f64; 2]),
        }
        // Linear celestial transform (deg/px) plus a COMMENT naming where the scale came from.
        let sky_scale: Option<(DirectSkyTransform, String)> =
            match (celestial_wcs, req.cd_deg, req.cdelt_deg) {
                (None, _, _) => None,
                (Some(_), Some(cd @ [c11, c12, c21, c22]), _) => {
                    let det = c11 * c22 - c12 * c21;
                    if !c11.is_finite()
                        || !c12.is_finite()
                        || !c21.is_finite()
                        || !c22.is_finite()
                        || !det.is_finite()
                        || det == 0.0
                    {
                        return bad(format!(
                            "cd_deg must be a finite non-singular 2x2 matrix, got {cd:?}"
                        ));
                    }
                    Some((
                        DirectSkyTransform::Cd(cd),
                        "Angular WCS CD matrix taken from the source image WCS".to_string(),
                    ))
                }
                (Some(_), None, Some([c1, c2])) => {
                    if !c1.is_finite() || !c2.is_finite() || c1 == 0.0 || c2 == 0.0 {
                        return bad(format!(
                            "cdelt_deg must be two finite non-zero numbers, got [{c1}, {c2}]"
                        ));
                    }
                    Some((
                        DirectSkyTransform::Cdelt([c1, c2]),
                        "Angular pixel scale taken from the source image WCS".to_string(),
                    ))
                }
                (Some(_), None, None) => {
                    let Some(h) = half_kpc else {
                        return bad(
                            "A celestial WCS needs cd_deg, cdelt_deg, or half_extent_kpc plus redshift > 1e-4 or distance_mpc"
                                .to_string(),
                        );
                    };
                    // Match `wcs_kpc_per_arcsec_or_distance(z, D)` and UI `planck18KpcPerArcsec(z, D)`:
                    // Planck18 D_A(z) wins when z > 1e-4; distance_mpc is the local fallback.
                    let (kpc_per_arcsec, note) = match (redshift, req.distance_mpc) {
                        (Some(z), _) if z > 1e-4 => (
                            cgs_core::regions::wcs_kpc_per_arcsec_or_distance(z, f64::NAN),
                            format!("Angular scale: z = {z} (Planck18 angular-diameter distance)"),
                        ),
                        (_, Some(d)) => (
                            cgs_core::regions::wcs_kpc_per_arcsec_or_distance(0.0, d),
                            format!("Angular scale: D = {d} Mpc (supplied distance)"),
                        ),
                        _ => {
                            return bad(
                                "A celestial WCS from half_extent_kpc needs redshift > 1e-4 or distance_mpc"
                                    .to_string(),
                            );
                        }
                    };
                    if !kpc_per_arcsec.is_finite() || kpc_per_arcsec <= 0.0 {
                        return bad(
                            "Celestial angular scale could not be computed cleanly from the supplied redshift/distance"
                                .to_string(),
                        );
                    }
                    let sign_x = if req.ra_increases_with_x { 1.0 } else { -1.0 };
                    // half_extent_kpc spans the longest axis max(nx, ny), so pixels stay square
                    // on non-square maps (matching FitsWorkspace and IfuViewerModal).
                    let max_n = nx.max(ny) as f64;
                    let pix_deg = ((2.0 * h) / max_n) / kpc_per_arcsec / 3600.0;
                    if !pix_deg.is_finite() || pix_deg <= 0.0 {
                        return bad(
                            "Celestial pixel scale overflows or underflows representable finite range"
                                .to_string(),
                        );
                    }
                    Some((
                        DirectSkyTransform::Cdelt([sign_x * pix_deg, pix_deg]),
                        format!("{note}, half_extent = {h} kpc"),
                    ))
                }
            };
        let wcs_proj_code: String = match req
            .wcs_projection
            .as_deref()
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
        {
            None => "TAN".to_string(),
            Some(ref p)
                if matches!(
                    p.as_str(),
                    "TAN" | "SIN" | "CAR" | "ARC" | "ZEA" | "STG" | "AIT"
                ) =>
            {
                p.clone()
            }
            Some(other) => {
                let safe_other = crate::api_helpers::truncate_error_value(&other, 64);
                return bad(format!(
                    "Unsupported wcs_projection '{safe_other}' (expected TAN, SIN, CAR, ARC, ZEA, STG, or AIT)"
                ));
            }
        };
        let crpix_req = req.crpix;
        let axis_ctypes = direct_axis_ctypes(req.axis.as_deref());
        let axis_label = req
            .axis
            .as_deref()
            .map(sanitize_fits_ascii)
            .filter(|s| !s.trim().is_empty());
        let slug = sanitize_slug(&layer_raw);
        let simcode = req
            .simcode
            .as_deref()
            .map(sanitize_fits_ascii)
            .filter(|s| !s.trim().is_empty());
        let notes: Vec<String> = req.notes.iter().take(32).map(|n| sanitize_fits_ascii(n)).collect();

        let res = tokio::task::spawn_blocking(move || {
            let mut pixels = Vec::with_capacity(raw_vals.len());
            for opt in raw_vals.drain(..) {
                pixels.push(opt.filter(|v| v.is_finite()).unwrap_or(f32::NAN));
            }
            drop(raw_vals);
            let max_n = nx.max(ny) as f64;
            let h_base = half_kpc.unwrap_or(1.0);
            let half_x = h_base * (nx as f64) / max_n;
            let half_y = h_base * (ny as f64) / max_n;
            let mut meta = FitsWcsMetadata::physical_kpc_2d(
                object_label,
                layer_raw,
                bunit,
                "",
                nx,
                ny,
                half_x,
                half_y,
                [0.0, 0.0],
                axis_ctypes,
                redshift.unwrap_or(0.0),
            );
            // REDSHIFT and SIMCODE are written only when the caller knows them.
            meta.redshift = redshift;
            meta.simcode = simcode;
            meta.comments.extend(notes);
            if let (Some((ra_deg, dec_deg)), Some((transform, note))) = (celestial_wcs, sky_scale) {
                meta.ctype = [
                    format!("RA---{wcs_proj_code}"),
                    format!("DEC--{wcs_proj_code}"),
                    "Z-KPC".to_string(),
                ];
                if let Some([px, py]) = crpix_req {
                    meta.crpix = [px, py, 1.0];
                }
                meta.crval = [ra_deg, dec_deg, 0.0];
                match transform {
                    DirectSkyTransform::Cd(cd) => {
                        meta.cd = Some(cd);
                    }
                    DirectSkyTransform::Cdelt(cdelt) => {
                        meta.cdelt = [cdelt[0], cdelt[1], 1.0];
                    }
                }
                meta.cunit = ["deg".to_string(), "deg".to_string(), "kpc".to_string()];
                meta.comments.push(format!(
                    "Celestial {wcs_proj_code} WCS centered at RA={ra_deg:.6} deg Dec={dec_deg:.6} deg"
                ));
                meta.comments.push(note);
            } else if half_kpc.is_none() {
                meta.ctype = [
                    "PIXEL".to_string(),
                    "PIXEL".to_string(),
                    "PIXEL".to_string(),
                ];
                meta.crpix = [1.0, 1.0, 1.0];
                meta.crval = [1.0, 1.0, 1.0];
                meta.cdelt = [1.0, 1.0, 1.0];
                meta.cunit = ["pix".to_string(), "pix".to_string(), "pix".to_string()];
                meta.comments
                    .push("No physical extent supplied: pixel-only WCS".to_string());
            } else if let Some([px, py]) = crpix_req {
                meta.crpix = [px, py, 1.0];
            }
            if let Some(ax) = axis_label {
                meta.comments.push(format!(
                    "Projection axis: {} ({} / {})",
                    ax.to_ascii_uppercase(),
                    axis_ctypes[0],
                    axis_ctypes[1]
                ));
            }
            meta.comments
                .push("Exported from HaloSight 2D Observatory Inspector".to_string());
            meta.history
                .push("FITS 4.0 Primary HDU generated by cgs-core::fits_export".to_string());
            write_fits_2d(&pixels, nx, ny, &meta)
        })
        .await;

        return match res {
            Ok(Ok(bytes)) => {
                build_fits_response(bytes, &format!("cgs_{slug}_2d.fits"), &format!("{nx}x{ny}"))
            }
            Ok(Err(msg)) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("FITS 2D export worker failed: {e}") })),
            )
                .into_response(),
        };
    }

    let field_raw = req.field.as_deref().unwrap_or("nH");
    let Some(field) = Fits2DField::from_name(field_raw) else {
        let safe_field = crate::api_helpers::truncate_error_value(field_raw, 64);
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported 2D FITS field '{safe_field}'. Supported: nH, T, Z, OVI, MgII, HI, CIV, Xray, and TEMET/ion fields."
                )
            })),
        )
            .into_response();
    };

    let axis = match FitsProjectionAxis::from_name(req.axis.as_deref()) {
        Ok(a) => a,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    if let Some(s) = req.size {
        if !(16..=512).contains(&s) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("size must be in 16..=512, got {s}")
                })),
            )
                .into_response();
        }
    }
    if let Some(v) = req.nx {
        if !(16..=512).contains(&v) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("nx must be in 16..=512, got {v}")
                })),
            )
                .into_response();
        }
    }
    if let Some(v) = req.ny {
        if !(16..=512).contains(&v) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("ny must be in 16..=512, got {v}")
                })),
            )
                .into_response();
        }
    }
    if let Some(h) = req.half_extent_kpc {
        if !h.is_finite() || h <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("half_extent_kpc must be a finite positive number, got {h}")
                })),
            )
                .into_response();
        }
        if !(2.0 * h).is_finite() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("half_extent_kpc overflows FITS span (2 * h), got {h:e}")
                })),
            )
                .into_response();
        }
    }
    if let Some(z) = req.redshift {
        if !z.is_finite() || z < 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("redshift must be a finite non-negative number, got {z}")
                })),
            )
                .into_response();
        }
    }
    if let Some(center) = req.center_kpc {
        if !center.iter().all(|v| v.is_finite()) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "center_kpc must contain finite coordinates"
                })),
            )
                .into_response();
        }
    }

    let default_n = req.size.unwrap_or(128);
    let nx = req.nx.unwrap_or(default_n);
    let ny = req.ny.unwrap_or(default_n);

    let (loaded, source, hosted_id) = match resolve_gas(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if let Fits2DField::Derived(f) = field {
        if let Err(e) = crate::api_helpers::need_field(&loaded.snapshot, f) {
            return e.into_response();
        }
    }
    let demo = demo_prefix(&loaded.snapshot);
    let load_sampling = state.load_sampling_of(&loaded, false);
    let sfr_estimate = if let Fits2DField::Derived(f) = field { f.sfr_estimate(&loaded.snapshot) } else { None };

    let half_req = req.half_extent_kpc;
    let center_req = req.center_kpc;
    let redshift_req = req.redshift;
    let layer_name = field.layer_name();
    let slug = sanitize_slug(&layer_name) + sfr_estimate.map_or("", |_| cgs_core::SFR_ESTIMATE_FILE);

    let res = tokio::task::spawn_blocking(move || {
        let snap = &loaded.snapshot;
        let half_extent_kpc = half_req
            .filter(|h| h.is_finite() && *h > 0.0)
            .unwrap_or_else(|| (snap.meta.view_extent_kpc() * 0.5).max(snap.meta.rvir_kpc).max(1.0));
        let center = center_req.unwrap_or_else(|| snap.effective_center_kpc());
        let redshift = redshift_req
            .filter(|z| z.is_finite())
            .unwrap_or(snap.meta.redshift);

        let pixels = project_snapshot_2d_fits_field(
            snap,
            field,
            axis,
            nx,
            ny,
            half_extent_kpc,
            center,
            redshift,
        );

        let center_xy = match axis {
            FitsProjectionAxis::Z => [center[0], center[1]],
            FitsProjectionAxis::Y => [center[0], center[2]],
            FitsProjectionAxis::X => [center[1], center[2]],
        };
        let mut meta = FitsWcsMetadata::physical_kpc_2d(
            hosted_id.unwrap_or_else(|| snap.meta.name.clone()),
            layer_name,
            field.bunit(),
            fits_simcode_label(snap.meta.format),
            nx,
            ny,
            half_extent_kpc,
            half_extent_kpc,
            center_xy,
            axis.ctypes(),
            redshift,
        );
        let how = if snap.meta.gas_kernel.as_ref().is_some_and(|g| g.has_map_boxes()) {
            "projection of grid cells as their own boxes (grid_cells_exact)"
        } else {
            "M4 cubic-spline projection"
        };
        meta.comments.push(format!("2D {how} along {}-axis (source: {source})", axis.label()));
        meta.comments.extend(load_sampling.iter().map(crate::LoadSampling::comment));
        meta.comments.extend(sfr_estimate.map(String::from));
        let box_center = snap.meta.center_kpc;
        if box_center.iter().all(|v| v.is_finite())
            && (0..3).any(|k| (box_center[k] - center[k]).abs() > 1.0e-6)
        {
            meta.comments.push(format!(
                "BOXCENTER_KPC: [{:.2}, {:.2}, {:.2}] (meta.center_kpc)",
                box_center[0], box_center[1], box_center[2]
            ));
        }
        meta.history
            .push("Exported via HaloSight POST /api/export/fits-2d".to_string());

        write_fits_2d(&pixels, nx, ny, &meta)
    })
    .await;

    match res {
        Ok(Ok(bytes)) => {
            build_fits_response(bytes, &format!("{demo}cgs_{slug}_2d.fits"), &format!("{nx}x{ny}"))
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("FITS 2D export worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// Resolve a 3D cube field name, allowing `"Xray"` as an alias for X-ray emission measure (`EM`).
fn resolve_cube_field(raw: &str) -> Option<(VolumeField, String)> {
    let trimmed = raw.trim();
    let compact: String = trimmed
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '-'))
        .collect();
    if matches!(compact.as_str(), "xray" | "xraysoft" | "xraysoftsb") {
        return Some((VolumeField::EM, "Xray".to_string()));
    }
    let vf = VolumeField::from_name(trimmed)?;
    if vf == VolumeField::StarsGri {
        return None;
    }
    Some((vf, vf.canonical_name()))
}

/// `POST /api/export/fits-cube` — Voxelize 3D datacube (`NAXIS = 3`) and return FITS 4.0 WCS.
pub async fn export_fits_cube_handler(
    State(state): State<AppState>,
    Json(req): Json<FitsExportCubeRequest>,
) -> Response {
    let field_raw = req.field.as_deref().unwrap_or("nH");
    let Some((vfield, layer_name)) = resolve_cube_field(field_raw) else {
        let safe_field = crate::api_helpers::truncate_error_value(field_raw, 64);
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported 3D FITS cube field '{safe_field}'. Supported: nH, T, Z, OVI, MgII, HI, CIV, Xray, Pth, K, EM, tcool, Mach, SB_<line>."
                )
            })),
        )
            .into_response();
    };

    if let Some(n) = req.grid_n {
        if !(8..=128).contains(&n) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("grid_n must be in 8..=128, got {n}")
                })),
            )
                .into_response();
        }
    }
    if let Some(h) = req.half_extent_kpc {
        if !h.is_finite() || h <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("half_extent_kpc must be a finite positive number, got {h}")
                })),
            )
                .into_response();
        }
        if !(2.0 * h).is_finite() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("half_extent_kpc overflows FITS span (2 * h), got {h:e}")
                })),
            )
                .into_response();
        }
    }
    if let Some(z) = req.redshift {
        if !z.is_finite() || z < 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("redshift must be a finite non-negative number, got {z}")
                })),
            )
                .into_response();
        }
    }
    if let Some(center) = req.center_kpc {
        if !center.iter().all(|v| v.is_finite()) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "center_kpc must contain finite coordinates"
                })),
            )
                .into_response();
        }
    }

    let grid_n = req.grid_n.unwrap_or(48);
    let (loaded, source, hosted_id) = match resolve_gas(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if let Err(e) = crate::api_helpers::need_field(&loaded.snapshot, vfield) {
        return e.into_response();
    }
    let demo = demo_prefix(&loaded.snapshot);
    let load_sampling = state.load_sampling_of(&loaded, false);
    let sfr_estimate = vfield.sfr_estimate(&loaded.snapshot);

    let half_req = req.half_extent_kpc;
    let center_req = req.center_kpc;
    let redshift_req = req.redshift;
    let slug = sanitize_slug(&layer_name) + sfr_estimate.map_or("", |_| cgs_core::SFR_ESTIMATE_FILE);

    let res = tokio::task::spawn_blocking(move || {
        let snap = &loaded.snapshot;
        let half_width_kpc = half_req
            .filter(|h| h.is_finite() && *h > 0.0)
            .unwrap_or_else(|| (snap.meta.view_extent_kpc() * 0.5).max(1e-3));
        let center = center_req.unwrap_or_else(|| snap.effective_center_kpc());
        let redshift = redshift_req
            .filter(|z| z.is_finite())
            .unwrap_or(snap.meta.redshift);

        let vreq = VolumeRequest {
            center_kpc: center,
            half_width_kpc,
            resolution: grid_n,
            field: vfield,
            redshift: Some(redshift),
            model: Default::default(),
        };
        let cube = voxelize_cube(snap, &loaded.index, &vreq);

        let mut meta = FitsWcsMetadata::physical_kpc_3d(
            hosted_id.unwrap_or_else(|| snap.meta.name.clone()),
            layer_name,
            cube.units.clone(),
            fits_simcode_label(snap.meta.format),
            cube.resolution,
            cube.resolution,
            cube.resolution,
            half_width_kpc,
            center,
            redshift,
        );
        meta.comments.push(format!(
            "3D N^3 voxelized datacube (source: {source}, cells: {})",
            cube.active_cells_used
        ));
        meta.comments.extend(load_sampling.iter().map(crate::LoadSampling::comment));
        meta.comments.extend(sfr_estimate.map(String::from));
        let box_center = snap.meta.center_kpc;
        if box_center.iter().all(|v| v.is_finite())
            && (0..3).any(|k| (box_center[k] - center[k]).abs() > 1.0e-6)
        {
            meta.comments.push(format!(
                "BOXCENTER_KPC: [{:.2}, {:.2}, {:.2}] (meta.center_kpc)",
                box_center[0], box_center[1], box_center[2]
            ));
        }
        meta.history
            .push("Exported via HaloSight POST /api/export/fits-cube".to_string());

        write_fits_3d(
            &cube.data,
            cube.resolution,
            cube.resolution,
            cube.resolution,
            &meta,
        )
    })
    .await;

    match res {
        Ok(Ok(bytes)) => build_fits_response(
            bytes,
            &format!("{demo}cgs_{slug}_3d.fits"),
            &format!("{grid_n}x{grid_n}x{grid_n}"),
        ),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("FITS 3D cube export worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use cgs_core::fits_export::{inspect_fits_header, read_fits_f32_pixels, FITS_BLOCK_BYTES};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w65a-fits-test"),
        )
    }

    fn test_router() -> axum::Router {
        build_router(test_state())
    }

    #[tokio::test]
    async fn test_api_export_fits_2d_roundtrip() {
        let app = build_router(test_state().with_demo());
        let body = serde_json::json!({
            "field": "OVI",
            "axis": "z",
            "nx": 64,
            "ny": 48
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/fits")
        );
        assert_eq!(
            resp.headers()
                .get("x-cgs-fits-shape")
                .and_then(|v| v.to_str().ok()),
            Some("64x48")
        );
        let blocks_hdr: usize = resp
            .headers()
            .get("x-cgs-fits-blocks")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .parse()
            .unwrap();

        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        assert_eq!(bytes.len() / FITS_BLOCK_BYTES, blocks_hdr);
        assert!(bytes.starts_with(b"SIMPLE  =                    T"));

        let (summary, pixels) = read_fits_f32_pixels(&bytes).expect("valid 2D FITS round-trip");
        assert_eq!(summary.naxis, 2);
        assert_eq!(summary.axes, vec![64, 48]);
        assert_eq!(summary.layer, "OVI");
        assert_eq!(summary.bunit, "cm^-2");
        assert_eq!(summary.ctype, vec!["X-KPC", "Y-KPC"]);
        assert_eq!(pixels.len(), 64 * 48);
        assert!(pixels.iter().all(|v| v.is_finite()));
    }

    #[tokio::test]
    async fn test_api_export_fits_2d_xray_and_direct_values() {
        let app = test_router();
        let raw_values: Vec<Option<f32>> = (0..16 * 12).map(|i| Some(i as f32 * 0.5)).collect();
        let body = serde_json::json!({
            "field": "ComptonY",
            "object_label": "Cluster-SZ-Map",
            "bunit": "dimensionless",
            "nx": 16,
            "ny": 12,
            "half_extent_kpc": 500.0,
            "redshift": 0.15,
            "values": raw_values
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        let (summary, pixels) = read_fits_f32_pixels(&bytes).unwrap();
        assert_eq!(summary.axes, vec![16, 12]);
        assert_eq!(summary.object, "Cluster-SZ-Map");
        assert!((pixels[10] - 5.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn test_api_export_fits_cube_roundtrip() {
        let app = build_router(test_state().with_demo());
        let body = serde_json::json!({
            "field": "nH",
            "grid_n": 24
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-cube")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/fits")
        );
        assert_eq!(
            resp.headers()
                .get("x-cgs-fits-shape")
                .and_then(|v| v.to_str().ok()),
            Some("24x24x24")
        );

        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        assert!(bytes.starts_with(b"SIMPLE  =                    T"));

        let summary = inspect_fits_header(&bytes).expect("valid 3D FITS round-trip");
        assert_eq!(summary.naxis, 3);
        assert_eq!(summary.axes, vec![24, 24, 24]);
        assert_eq!(summary.ctype, vec!["X-KPC", "Y-KPC", "Z-KPC"]);
        assert_eq!(summary.cunit, vec!["kpc", "kpc", "kpc"]);
        assert_eq!(summary.layer, "nH");
        assert_eq!(summary.origin, "HaloSight");
    }

    #[tokio::test]
    async fn test_api_export_fits_bridge_records_box_center_provenance() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-i335-fits-bridge-test"),
        );
        let mut snap = cgs_core::snapshot::GasSnapshot::generate_synthetic_cgm(512, 19);
        snap.meta.center_kpc = [25_000.0, 12_000.0, 31_000.0];
        state.load_snapshot_blocking(snap, "bridge-test.cgs1".into());
        let app = build_router(state);

        // 2D FITS export
        let resp_2d = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "nH", "axis": "z", "nx": 32, "ny": 32 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_2d.status(), StatusCode::OK);
        let bytes_2d = resp_2d.into_body().collect().await.unwrap().to_bytes();
        let hdr_2d = inspect_fits_header(&bytes_2d).expect("valid 2D FITS");
        assert!(hdr_2d.crval.iter().all(|v| v.abs() < 1e-6));
        let raw_2d = String::from_utf8_lossy(&bytes_2d[..FITS_BLOCK_BYTES * 2]);
        assert!(
            raw_2d.contains("BOXCENTER_KPC: [25000.00, 12000.00, 31000.00] (meta.center_kpc)"),
            "2D FITS header should preserve bridge meta.center_kpc provenance on a single card"
        );

        // 3D FITS cube export
        let resp_3d = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-cube")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "nH", "grid_n": 16 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_3d.status(), StatusCode::OK);
        let bytes_3d = resp_3d.into_body().collect().await.unwrap().to_bytes();
        let hdr_3d = inspect_fits_header(&bytes_3d).expect("valid 3D FITS");
        assert!(hdr_3d.crval.iter().all(|v| v.abs() < 1e-6));
        let raw_3d = String::from_utf8_lossy(&bytes_3d[..FITS_BLOCK_BYTES * 2]);
        assert!(
            raw_3d.contains("BOXCENTER_KPC: [25000.00, 12000.00, 31000.00] (meta.center_kpc)"),
            "3D FITS header should preserve bridge meta.center_kpc provenance on a single card"
        );
    }

    #[tokio::test]
    async fn test_api_export_fits_rejects_unknown_field() {
        let app = test_router();
        let body = serde_json::json!({
            "field": "not_a_real_astrophysical_field",
            "nx": 32,
            "ny": 32
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_export_fits_2d_direct_ascii_axis_and_celestial_wcs() {
        let app = test_router();
        let vals: Vec<f32> = (0..64).map(|i| i as f32).collect();

        // 1. XZ projection with Unicode BUNIT must sanitize to 7-bit ASCII and set X-KPC / Z-KPC
        let resp_xz = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "field": "OVI",
                            "object_label": "Halo 0",
                            "bunit": "log₁₀(cm⁻²)",
                            "axis": "xz",
                            "nx": 8,
                            "ny": 8,
                            "half_extent_kpc": 150.0,
                            "redshift": 0.2,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_xz.status(), StatusCode::OK);
        let bytes_xz = resp_xz.into_body().collect().await.unwrap().to_bytes();
        let hdr_xz = inspect_fits_header(&bytes_xz).expect("valid XZ direct FITS");
        assert!(hdr_xz.bunit.is_ascii(), "BUNIT must be 7-bit ASCII");
        assert_eq!(hdr_xz.bunit, "log10(cm^-2)");
        let cards_xz = String::from_utf8_lossy(&bytes_xz[..5760]).to_string();
        assert!(!cards_xz.contains("SIMCODE") && !cards_xz.contains("CosmicGasStudio"), "no code was stated, so none is written");
        assert_eq!(hdr_xz.ctype[0], "X-KPC");
        assert_eq!(hdr_xz.ctype[1], "Z-KPC");

        // 2. Celestial RA/Dec must emit RA---TAN / DEC--TAN WCS
        let resp_sky = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "field": "NGC 4258",
                            "object_label": "NGC 4258",
                            "simcode": "GIZMO/FIRE",
                            "notes": ["Method Density-Weighted", "Depth 20 kpc"],
                            "bunit": "log₁₀(Z/Z☉)",
                            "nx": 8,
                            "ny": 8,
                            "half_extent_kpc": 50.0,
                            "redshift": 0.01,
                            "ra_deg": 184.7396,
                            "dec_deg": 47.3037,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_sky.status(), StatusCode::OK);
        let bytes_sky = resp_sky.into_body().collect().await.unwrap().to_bytes();
        let hdr_sky = inspect_fits_header(&bytes_sky).expect("valid celestial direct FITS");
        assert_eq!(hdr_sky.bunit, "log10(Z/Zsun)");
        let cards_sky = String::from_utf8_lossy(&bytes_sky[..5760]).to_string();
        for want in ["SIMCODE = 'GIZMO/FIRE'", "COMMENT Method Density-Weighted", "COMMENT Depth 20 kpc"] {
            assert!(cards_sky.contains(want), "{want}");
        }
        assert_eq!(hdr_sky.ctype[0], "RA---TAN");
        assert_eq!(hdr_sky.ctype[1], "DEC--TAN");
        assert!((hdr_sky.crval[0] - 184.7396).abs() < 1e-4);
        assert!((hdr_sky.crval[1] - 47.3037).abs() < 1e-4);
        // Issue #1524: default matches +los receding (observer at -los) right-handed camera parity.
        assert!(hdr_sky.cdelt[0] > 0.0, "default +los receding parity (CDELT1 > 0)");
        // z = 0.01 > 1e-4: the scale is the Planck18 D_A one, not a fallback distance.
        let want = (100.0 / 8.0) / cgs_core::regions::wcs_kpc_per_arcsec(0.01) / 3600.0;
        assert!(
            (hdr_sky.cdelt[1] / want - 1.0).abs() < 1e-6,
            "{:?}",
            hdr_sky.cdelt
        );
        assert!((hdr_sky.cdelt[0] / want - 1.0).abs() < 1e-6);

        // 3. Explicit ra_increases_with_x: false emits East-left CDELT1 < 0.
        let resp_lh = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "nx": 8,
                            "ny": 8,
                            "half_extent_kpc": 50.0,
                            "redshift": 0.01,
                            "ra_deg": 0.0,
                            "dec_deg": 0.0,
                            "ra_increases_with_x": false,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_lh.status(), StatusCode::OK);
        let bytes_lh = resp_lh.into_body().collect().await.unwrap().to_bytes();
        let hdr_lh = inspect_fits_header(&bytes_lh).expect("valid celestial direct FITS");
        assert!(hdr_lh.cdelt[0] < 0.0, "ra_increases_with_x=false must emit CDELT1 < 0");
        assert!((hdr_lh.cdelt[0] + hdr_sky.cdelt[0]).abs() < 1e-15, "{:?}", hdr_lh.cdelt);
    }

    #[tokio::test]
    async fn direct_2d_fits_rejects_invalid_celestial_wcs_and_limits_concurrency() {
        let tmp = crate::test_temp::unique_test_dir("cgs-fits-sem");
        let state = AppState::new(&tmp, &tmp);
        let app = crate::build_router(state.clone());
        let vals: Vec<f32> = vec![1.0; 16];

        // Partial RA/Dec must return 400
        let partial = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "nx": 4,
                            "ny": 4,
                            "ra_deg": 180.0,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(partial.status(), StatusCode::BAD_REQUEST);

        // Dec out of [-90, 90] must return 400
        let bad_dec = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "nx": 4,
                            "ny": 4,
                            "ra_deg": 180.0,
                            "dec_deg": 95.0,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_dec.status(), StatusCode::BAD_REQUEST);

        // RA out of [-360, 360] must return 400
        let bad_ra = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "nx": 4,
                            "ny": 4,
                            "ra_deg": 400.0,
                            "dec_deg": 10.0,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_ra.status(), StatusCode::BAD_REQUEST);

        // Exhaust semaphore permits -> 429 TOO_MANY_REQUESTS BEFORE JSON body parsing
        let sem = std::sync::Arc::clone(&state.fits_2d_export_sem);
        let p1 = sem.clone().try_acquire_owned().unwrap();
        let p2 = sem.clone().try_acquire_owned().unwrap();
        let throttled = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "nx": 4,
                            "ny": 4,
                            "values": vals
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(throttled.status(), StatusCode::TOO_MANY_REQUESTS);

        // AUDIT53B-05: Even malformed JSON must be rejected with 429 (not 400) because the
        // concurrency middleware acquires the permit BEFORE buffering/deserializing the body.
        let throttled_before_parse = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{not-valid-json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            throttled_before_parse.status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        drop(p1);
        drop(p2);
    }

    async fn post_direct_2d(app: &axum::Router, body: serde_json::Value) -> (StatusCode, Vec<u8>) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        (status, bytes)
    }

    fn header_text(bytes: &[u8]) -> String {
        let end = bytes
            .chunks(80)
            .position(|c| c.starts_with(b"END     "))
            .map(|i| (i + 1) * 80)
            .unwrap_or(bytes.len().min(FITS_BLOCK_BYTES));
        String::from_utf8_lossy(&bytes[..end]).into_owned()
    }

    #[tokio::test]
    async fn direct_2d_without_extent_or_redshift_writes_pixel_wcs_and_no_redshift() {
        let app = test_router();
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({ "nx": 4, "ny": 4, "bunit": "dimensionless", "values": vec![1.0f32; 16] }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let hdr = header_text(&bytes);
        assert!(hdr.contains("CTYPE1  = 'PIXEL"), "{hdr}");
        assert!(hdr.contains("CUNIT1  = 'pix"), "{hdr}");
        assert!(!hdr.contains("kpc"), "no invented physical scale: {hdr}");
        assert!(
            !hdr.contains("REDSHIFT="),
            "unknown redshift must not be written: {hdr}"
        );
        // FITS spells a dimensionless unit as the empty string
        let summary = inspect_fits_header(&bytes).unwrap();
        assert_eq!(summary.bunit, "");
        assert!(!hdr.contains("dimensionless"), "{hdr}");
    }

    #[tokio::test]
    async fn direct_2d_celestial_wcs_requires_a_stated_scale() {
        let app = test_router();
        let vals = vec![1.0f32; 16];
        let base = |extra: serde_json::Value| {
            let mut b = serde_json::json!({
                "nx": 4, "ny": 4, "ra_deg": 150.0, "dec_deg": 2.0, "values": vals
            });
            b.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            b
        };
        for extra in [
            serde_json::json!({}),
            serde_json::json!({ "redshift": 0.1 }),
            serde_json::json!({ "half_extent_kpc": 50.0 }),
            serde_json::json!({ "half_extent_kpc": 50.0, "redshift": 0.0 }),
            serde_json::json!({ "half_extent_kpc": 50.0, "distance_mpc": -3.0 }),
            serde_json::json!({ "cdelt_deg": [0.0, 1e-4] }),
        ] {
            let (status, body) = post_direct_2d(&app, base(extra.clone())).await;
            assert_eq!(
                status,
                StatusCode::BAD_REQUEST,
                "{extra}: {}",
                String::from_utf8_lossy(&body)
            );
        }

        // A supplied distance sets the scale and is recorded in the header.
        let (status, bytes) = post_direct_2d(
            &app,
            base(serde_json::json!({ "half_extent_kpc": 50.0, "distance_mpc": 16.5 })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        // small-angle scale: kpc/arcsec = D[kpc] / 206264.806 arcsec per radian
        let kpc_per_arcsec = 16.5e3 / (180.0 * 3600.0 / std::f64::consts::PI);
        let want = (100.0 / 4.0) / kpc_per_arcsec / 3600.0;
        assert!(
            (summary.cdelt[0] - want).abs() < 1e-6 * want,
            "{:?} vs {want}",
            summary.cdelt
        );
        assert!((summary.cdelt[1] - want).abs() < 1e-6 * want);
        let hdr = header_text(&bytes);
        assert!(hdr.contains("D = 16.5 Mpc"), "{hdr}");
        assert!(!hdr.contains("REDSHIFT="), "{hdr}");

        // The source image's own scale is written as given, parity included.
        let (status, bytes) = post_direct_2d(
            &app,
            base(serde_json::json!({ "cdelt_deg": [2.5e-4, 3.0e-4] })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        assert!(
            (summary.cdelt[0] - 2.5e-4).abs() < 1e-12,
            "{:?}",
            summary.cdelt
        );
        assert!((summary.cdelt[1] - 3.0e-4).abs() < 1e-12);
        assert_eq!(summary.ctype[0], "RA---TAN");
    }

    #[tokio::test]
    async fn direct_2d_preserves_crpix_rotation_nonsquare_extent_and_z_precedence() {
        let app = test_router();

        // 1. Source CRPIX + rotated CD matrix must round-trip without CDELT1/CDELT2.
        let scale = 2.5e-4_f64;
        let theta = 30.0_f64.to_radians();
        let (s, c) = theta.sin_cos();
        let cd = [-scale * c, scale * s, scale * s, scale * c];
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 8,
                "ny": 6,
                "ra_deg": 150.0,
                "dec_deg": 2.0,
                "crpix": [2.25, 5.75],
                "cd_deg": cd,
                "values": vec![1.0f32; 48]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        assert!((summary.crpix[0] - 2.25).abs() < 1e-12);
        assert!((summary.crpix[1] - 5.75).abs() < 1e-12);
        let parsed_cd = summary.cd.expect("rotated CD matrix must be written");
        for (got, want) in parsed_cd.iter().zip(cd.iter()) {
            assert!((got - want).abs() < 1e-12, "{got} vs {want}");
        }
        let hdr = header_text(&bytes);
        assert!(hdr.contains("CD1_1   ="), "{hdr}");
        assert!(!hdr.contains("CDELT1  ="), "CDELT1 must not accompany CDi_j");

        // Singular CD matrix must be rejected with 400.
        let (bad_status, _) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 4,
                "ny": 4,
                "ra_deg": 150.0,
                "dec_deg": 2.0,
                "cd_deg": [1e-4, 2e-4, 2e-4, 4e-4],
                "values": vec![1.0f32; 16]
            }),
        )
        .await;
        assert_eq!(bad_status, StatusCode::BAD_REQUEST);

        // 2. Non-square extent route (nx=16, ny=8): square pixels from max(nx, ny), not 2h/ny.
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 16,
                "ny": 8,
                "half_extent_kpc": 50.0,
                "redshift": 0.01,
                "ra_deg": 150.0,
                "dec_deg": 2.0,
                "values": vec![1.0f32; 128]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        let want_deg = (100.0 / 16.0) / cgs_core::regions::wcs_kpc_per_arcsec(0.01) / 3600.0;
        assert!(
            (summary.cdelt[0] - want_deg).abs() < 1e-9 * want_deg,
            "{:?} vs {want_deg}",
            summary.cdelt
        );
        assert!(
            (summary.cdelt[1] - want_deg).abs() < 1e-9 * want_deg,
            "shorter axis must keep square pixel scale: {:?} vs {want_deg}",
            summary.cdelt
        );

        // Non-square physical kpc export also keeps square pixels.
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 16,
                "ny": 8,
                "half_extent_kpc": 50.0,
                "values": vec![1.0f32; 128]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        assert!((summary.cdelt[0] - 6.25).abs() < 1e-12);
        assert!((summary.cdelt[1] - 6.25).abs() < 1e-12);

        // 3. Distance vs redshift precedence: z > 1e-4 wins over distance_mpc, matching
        // wcs_kpc_per_arcsec_or_distance(z, D) and UI planck18KpcPerArcsec(z, D).
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 8,
                "ny": 8,
                "half_extent_kpc": 50.0,
                "redshift": 0.05,
                "distance_mpc": 16.5,
                "ra_deg": 150.0,
                "dec_deg": 2.0,
                "values": vec![1.0f32; 64]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let summary = inspect_fits_header(&bytes).unwrap();
        let want_z =
            (100.0 / 8.0) / cgs_core::regions::wcs_kpc_per_arcsec_or_distance(0.05, 16.5) / 3600.0;
        assert!(
            (summary.cdelt[1] - want_z).abs() < 1e-9 * want_z,
            "z > 1e-4 must win over distance_mpc: {:?} vs {want_z}",
            summary.cdelt
        );
    }

    #[test]
    fn fits_2d_values_deserializer_accepts_valid_and_null_and_bounds_body_limit() {
        let parsed_null: super::FitsExport2DRequest =
            serde_json::from_str(r#"{"nx":4,"ny":4,"values":null}"#).unwrap();
        assert!(parsed_null.values.is_none());

        let parsed_vals: super::FitsExport2DRequest =
            serde_json::from_str(r#"{"nx":2,"ny":2,"values":[1.0,null,2.5,3.0]}"#).unwrap();
        assert_eq!(
            parsed_vals.values.as_deref(),
            Some(&[Some(1.0), None, Some(2.5), Some(3.0)][..])
        );
        assert_eq!(super::MAX_FITS_2D_BODY_BYTES, 256 * 1024 * 1024);
        assert_eq!(super::MAX_DIRECT_FITS_2D_VALUES, 4096 * 4096);
    }

    #[tokio::test]
    async fn direct_2d_export_preserves_sin_projection_cd_matrix_and_nan() {
        let app = test_router();
        let cd = [-0.0005, 0.0002, 0.0002, 0.0005];
        let (status, bytes) = post_direct_2d(
            &app,
            serde_json::json!({
                "nx": 2,
                "ny": 2,
                "ra_deg": 202.469,
                "dec_deg": 47.195,
                "wcs_projection": "SIN",
                "cd_deg": cd,
                "values": [1.25, null, -3.5, 4.0]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (summary, pixels) = cgs_core::fits_export::read_fits_f32_pixels(&bytes).unwrap();
        assert_eq!(summary.ctype, vec!["RA---SIN", "DEC--SIN"]);
        let got_cd = summary.cd.expect("rotated CD matrix must round-trip");
        for (a, b) in got_cd.iter().zip(cd.iter()) {
            assert!((a - b).abs() < 1e-12);
        }
        assert!((pixels[0] - 1.25).abs() < 1e-6);
        assert!(pixels[1].is_nan(), "null pixel must export as IEEE NaN");
        assert!((pixels[2] - (-3.5)).abs() < 1e-6);
        assert!((pixels[3] - 4.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn test_api_export_fits_cube_small_grid_n_8_to_16_and_mach_xray_sb() {
        let app = build_router(test_state().with_demo());

        // 1. Regression for issue #1985: grid_n in 8..=15 must succeed with matching NAXIS1..3.
        for grid_n in [8usize, 15, 16] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/export/fits-cube")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "field": "nH", "grid_n": grid_n }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "grid_n={grid_n}");
            assert_eq!(
                resp.headers()
                    .get("x-cgs-fits-shape")
                    .and_then(|v| v.to_str().ok()),
                Some(format!("{grid_n}x{grid_n}x{grid_n}").as_str())
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let (summary, voxels) = read_fits_f32_pixels(&bytes).unwrap();
            assert_eq!(summary.naxis, 3);
            assert_eq!(summary.axes, vec![grid_n, grid_n, grid_n]);
            assert_eq!(voxels.len(), grid_n * grid_n * grid_n);
        }

        // 2. Mach 3D cube must emit BUNIT = '' (never 'dimensionless').
        let resp_mach_3d = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-cube")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "Mach", "grid_n": 8 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mach_3d.status(), StatusCode::OK);
        let bytes_mach_3d = resp_mach_3d.into_body().collect().await.unwrap().to_bytes();
        let hdr_mach_3d = inspect_fits_header(&bytes_mach_3d).unwrap();
        assert_eq!(hdr_mach_3d.layer, "Mach");
        assert_eq!(hdr_mach_3d.bunit, "");
        assert!(!header_text(&bytes_mach_3d).contains("dimensionless"));

        // 3. Xray & SB_Ha_6563 3D cubes must succeed with 200 OK.
        for (field, want_layer) in [("Xray", "Xray"), ("SB_Ha_6563", "SB_Ha_6563")] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/export/fits-cube")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "field": field, "grid_n": 8 }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "field={field}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let summary = inspect_fits_header(&bytes).unwrap();
            assert_eq!(summary.layer, want_layer);
            assert_eq!(summary.axes, vec![8, 8, 8]);
        }
    }

    #[tokio::test]
    async fn test_api_export_fits_cube_validation_errors_and_2d_mach_xray_invalid_axis() {
        let app = build_router(test_state().with_demo());

        // Cube 400 validation paths
        for bad_body in [
            serde_json::json!({ "field": "nH", "grid_n": 7 }),
            serde_json::json!({ "field": "nH", "grid_n": 129 }),
            serde_json::json!({ "field": "nH", "grid_n": 16, "half_extent_kpc": -5.0 }),
            serde_json::json!({ "field": "nH", "grid_n": 16, "redshift": -0.1 }),
            serde_json::json!({ "field": "not_a_cube_field", "grid_n": 16 }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/export/fits-cube")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "body={bad_body}");
        }

        // Non-finite center_kpc rejected (raw JSON since serde_json::json! serializes NaN as null)
        let bad_center = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-cube")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"field":"nH","grid_n":16,"center_kpc":[0.0,0.0,1e400]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_center.status(), StatusCode::BAD_REQUEST);

        // Snapshot-rendered 2D Mach must emit BUNIT = '' (never 'dimensionless').
        let resp_mach_2d = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "Mach", "axis": "x", "nx": 16, "ny": 16 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mach_2d.status(), StatusCode::OK);
        let bytes_mach_2d = resp_mach_2d.into_body().collect().await.unwrap().to_bytes();
        let hdr_mach_2d = inspect_fits_header(&bytes_mach_2d).unwrap();
        assert_eq!(hdr_mach_2d.layer, "Mach");
        assert_eq!(hdr_mach_2d.bunit, "");
        assert_eq!(hdr_mach_2d.ctype, vec!["Y-KPC", "Z-KPC"]);
        assert!(!header_text(&bytes_mach_2d).contains("dimensionless"));

        // Snapshot-rendered 2D Xray succeeds along Y axis
        let resp_xray_2d = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "Xray", "axis": "y", "nx": 16, "ny": 16 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_xray_2d.status(), StatusCode::OK);
        let bytes_xray_2d = resp_xray_2d.into_body().collect().await.unwrap().to_bytes();
        let hdr_xray_2d = inspect_fits_header(&bytes_xray_2d).unwrap();
        assert_eq!(hdr_xray_2d.layer, "Xray");
        assert_eq!(hdr_xray_2d.bunit, "erg s^-1 cm^-2 arcmin^-2");
        assert_eq!(hdr_xray_2d.ctype, vec!["X-KPC", "Z-KPC"]);

        // Invalid projection axis on 2D FITS returns 400
        let resp_bad_axis = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "field": "nH", "axis": "w", "nx": 16, "ny": 16 })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad_axis.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn fits_2d_values_deserializer_rejects_over_limit_without_allocating() {
        use serde::de::{self, Deserializer, SeqAccess, Visitor};

        struct OptF32De(f32);
        impl<'de> Deserializer<'de> for OptF32De {
            type Error = de::value::Error;
            fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
                visitor.visit_f32(self.0)
            }
            fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
                visitor.visit_some(self)
            }
            serde::forward_to_deserialize_any! {
                bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string
                bytes byte_buf unit unit_struct newtype_struct seq tuple tuple_struct map
                struct enum identifier ignored_any
            }
        }
        struct InfiniteFloatSeq {
            remaining: usize,
        }
        impl<'de> SeqAccess<'de> for InfiniteFloatSeq {
            type Error = de::value::Error;
            fn next_element_seed<T>(&mut self, seed: T) -> Result<Option<T::Value>, Self::Error>
            where
                T: de::DeserializeSeed<'de>,
            {
                if self.remaining == 0 {
                    return Ok(None);
                }
                self.remaining -= 1;
                seed.deserialize(OptF32De(1.0)).map(Some)
            }
        }
        struct InfiniteOptArrayDe(usize);
        impl<'de> Deserializer<'de> for InfiniteOptArrayDe {
            type Error = de::value::Error;
            fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
                visitor.visit_seq(InfiniteFloatSeq { remaining: self.0 })
            }
            fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
                visitor.visit_some(self)
            }
            fn deserialize_seq<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
                visitor.visit_seq(InfiniteFloatSeq { remaining: self.0 })
            }
            serde::forward_to_deserialize_any! {
                bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string
                bytes byte_buf unit unit_struct newtype_struct tuple tuple_struct map
                struct enum identifier ignored_any
            }
        }

        let err = super::deserialize_bounded_optional_vec::<_, f32>(InfiniteOptArrayDe(
            super::MAX_DIRECT_FITS_2D_VALUES + 1,
        ))
        .unwrap_err();
        assert!(
            err.to_string().contains("exceeds maximum allowed length"),
            "{err}"
        );
    }

    #[tokio::test]
    async fn direct_2d_handles_empty_mismatched_nonfinite_and_header_injection() {
        let app = test_router();

        // 1. Empty array, mismatched dims, zero dims, oversized dims, and omitted dims -> 400
        for bad in [
            serde_json::json!({ "nx": 0, "ny": 0, "values": [] }),
            serde_json::json!({ "nx": 4, "ny": 4, "values": [] }),
            serde_json::json!({ "nx": 4, "ny": 4, "values": [1.0, 2.0] }),
            serde_json::json!({ "nx": 4097, "ny": 1, "values": [1.0] }),
            serde_json::json!({ "values": [1.0] }),
        ] {
            let (st, _) = post_direct_2d(&app, bad.clone()).await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "expected 400 for {bad}");
        }

        // 2. Overflowing and underflowing half_extent_kpc / distance_mpc -> 400
        for bad in [
            serde_json::json!({ "nx": 2, "ny": 2, "half_extent_kpc": f64::MAX, "values": [1.0, 2.0, 3.0, 4.0] }),
            serde_json::json!({ "nx": 1, "ny": 4096, "half_extent_kpc": 1e-323_f64, "values": vec![1.0f32; 4096] }),
            serde_json::json!({
                "nx": 2, "ny": 2,
                "half_extent_kpc": 1.0,
                "distance_mpc": 1e-308_f64,
                "ra_deg": 10.0, "dec_deg": 20.0,
                "values": [1.0, 2.0, 3.0, 4.0]
            }),
            serde_json::json!({
                "nx": 2, "ny": 2,
                "half_extent_kpc": 5e307_f64,
                "redshift": 0.0002,
                "ra_deg": 10.0, "dec_deg": 20.0,
                "values": [1.0, 2.0, 3.0, 4.0]
            }),
        ] {
            let (st, body) = post_direct_2d(&app, bad.clone()).await;
            assert_eq!(
                st,
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad}, got {}",
                String::from_utf8_lossy(&body)
            );
        }

        // 3. Direct handler invocation with NaN, +Inf, -Inf, and all-null values
        let tmp = crate::test_temp::unique_test_dir("cgs-r8-fits-nonfinite");
        let state = AppState::new(&tmp, &tmp);
        let req = super::FitsExport2DRequest {
            field: Some("\x07\x1b".into()),
            axis: Some("z\r\nEND     ".into()),
            nx: Some(2),
            ny: Some(2),
            size: None,
            half_extent_kpc: None,
            center_kpc: None,
            redshift: None,
            object_id: None,
            scale: None,
            suite: None,
            box_size: None,
            values: Some(vec![
                Some(f32::NAN),
                Some(f32::INFINITY),
                Some(f32::NEG_INFINITY),
                None,
            ]),
            bunit: Some("erg's\r\nNAXIS   = 0".into()),
            object_label: Some("Halo'0\r\nEND     \0\x1b".into()),
            simcode: Some("\x07".into()),
            notes: vec!["Method\r\nEND     ".into(); 40],
            ra_deg: None,
            dec_deg: None,
            ra_increases_with_x: true,
            distance_mpc: None,
            crpix: None,
            cd_deg: None,
            wcs_projection: None,
            cdelt_deg: None,
        };
        let resp = super::export_fits_2d_handler(axum::extract::State(state), super::MapBody(req, None)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let disp = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert_eq!(disp, "attachment; filename=\"cgs_observatory_2d_2d.fits\"");
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let (summary, pixels) = read_fits_f32_pixels(&bytes).expect("valid FITS despite NaN/Inf/injection");
        // Control-char-only field falls back to observatory_2d; quotes escaped; no injected cards
        assert_eq!(summary.layer, "observatory_2d");
        assert_eq!(summary.naxis, 2);
        assert_eq!(summary.axes, vec![2, 2]);
        assert!(summary.datamin.is_none() && summary.datamax.is_none());
        assert!(pixels.iter().all(|p| p.is_nan()), "NaN/±Inf/null must serialize as IEEE NaN");
        let hdr = header_text(&bytes);
        assert!(hdr.bytes().all(|b| (0x20..=0x7E).contains(&b)), "header must stay printable ASCII");
        assert_eq!(
            bytes.chunks(80).filter(|c| c.starts_with(b"END     ")).count(),
            1,
            "only real END card permitted: {hdr}"
        );
        let _ = std::fs::remove_dir_all(&tmp);

        // 4. Path-traversal & oversized field/object_label sanitize safely; error echo is truncated
        let long_name = format!("../../{}", "X".repeat(500));
        let resp_slug = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/fits-2d")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "field": long_name,
                            "object_label": "O".repeat(5000),
                            "nx": 2,
                            "ny": 2,
                            "values": [1.0, 2.0, 3.0, 4.0]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_slug.status(), StatusCode::OK);
        let disp_slug = resp_slug
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(
            !disp_slug.contains("..") && !disp_slug.contains('/') && disp_slug.len() <= 70,
            "unexpected filename: {disp_slug}"
        );
        let bytes_slug = resp_slug.into_body().collect().await.unwrap().to_bytes();
        assert!(inspect_fits_header(&bytes_slug).is_ok());

        // Oversized invalid wcs_projection, 2D field, and 3D cube field are truncated in 400 JSON
        let huge_bad = format!("BAD\r\n{}", "Q".repeat(500));
        for (uri, payload) in [
            (
                "/api/export/fits-2d",
                serde_json::json!({
                    "nx": 2, "ny": 2,
                    "ra_deg": 10.0, "dec_deg": 20.0,
                    "cdelt_deg": [1e-4, 1e-4],
                    "wcs_projection": huge_bad,
                    "values": [1.0, 2.0, 3.0, 4.0]
                }),
            ),
            (
                "/api/export/fits-2d",
                serde_json::json!({ "field": huge_bad, "nx": 16, "ny": 16 }),
            ),
            (
                "/api/export/fits-cube",
                serde_json::json!({ "field": huge_bad, "grid_n": 8 }),
            ),
            (
                "/api/export/fits-2d",
                serde_json::json!({ "field": "nH", "nx": 16, "ny": 16, "half_extent_kpc": f64::MAX }),
            ),
            (
                "/api/export/fits-cube",
                serde_json::json!({ "field": "nH", "grid_n": 8, "half_extent_kpc": f64::MAX }),
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{uri}: {payload}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let err_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let msg = err_json["error"].as_str().unwrap_or("");
            assert!(!msg.contains('\r') && !msg.contains('\n'), "control chars in error: {msg}");
            assert!(msg.len() < 260, "error message not truncated: {msg}");
        }
    }
}
