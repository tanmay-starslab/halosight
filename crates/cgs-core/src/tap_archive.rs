//! IVOA TAP / ADQL Observational Archive Collector & Galaxy-QSO Cross-Match Engine
//! (`cgs-core::tap_archive`, Wave 47A — GitHub Issue #189).
//!
//! Provides:
//! - Strict C5 HTTPS TAP endpoint allowlist (`simbad.cds.unistra.fr`, `tapvizier.cds.unistra.fr`,
//!   `gea.esac.esa.int`, `mast.stsci.edu`, `ned.ipac.caltech.edu`) blocking arbitrary URLs,
//!   private/loopback/cloud-metadata IPs, non-HTTPS schemes, and embedded credentials.
//! - Read-only ADQL sanitizer rejecting mutating SQL verbs (`INSERT`, `UPDATE`, `DELETE`,
//!   `DROP`, `ALTER`, `COPY`, `CREATE`, etc.), comments, and multi-statement `;` injection.
//! - ADQL cone-search query builder + 6 curated CGM/ISM/ICM observational presets.
//! - Pure-Rust VOTable XML and RFC-4180 CSV parser + deterministic curated offline
//!   observational mirror datasets for air-gapped HPC compute nodes and CI.
//! - Planck18 angular-diameter distance $D_A(z)$ and Galaxy-QSO impact-parameter
//!   cross-matcher ($\theta$, $\rho = D_A(z)\theta$, $\rho/R_{200}$, $\Delta v$).

use crate::regions::planck18_angular_diameter_distance_mpc;
use crate::vo_interop::{build_dynamic_catalog_votable, parse_votable_xml, write_votable_xml};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

/// Speed of light in km/s (IAU exact).
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Arcseconds per radian.
pub const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
/// Default maximum rows per TAP query.
pub const DEFAULT_TAP_MAX_ROWS: usize = 250;
/// Hard upper bound on rows returned by a single TAP query.
pub const MAX_TAP_ROWS: usize = 2_000;
/// Maximum accepted TAP HTTP response body size (8 MiB).
pub const MAX_TAP_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum number of columns accepted when parsing a TAP CSV response.
pub const MAX_TAP_COLUMNS: usize = 512;
/// Maximum ADQL query length in bytes.
pub const MAX_ADQL_LEN: usize = 8_192;

/// Strict C5 allowlisted public IVOA TAP archive hosts.
pub const TAP_ALLOWED_HOSTS: &[&str] = &[
    "simbad.cds.unistra.fr",
    "tapvizier.cds.unistra.fr",
    "gea.esac.esa.int",
    "mast.stsci.edu",
    "ned.ipac.caltech.edu",
];

/// Forbidden mutating or control SQL keywords in read-only ADQL queries.
const FORBIDDEN_ADQL_KEYWORDS: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "DROP",
    "ALTER",
    "COPY",
    "CREATE",
    "TRUNCATE",
    "MERGE",
    "REPLACE",
    "GRANT",
    "REVOKE",
    "EXEC",
    "EXECUTE",
    "CALL",
    "ATTACH",
    "DETACH",
    "PRAGMA",
    "INTO",
    "VACUUM",
    "SHUTDOWN",
    "WAITFOR",
    "SLEEP",
    "PG_SLEEP",
];

/// Metadata describing an allowlisted public IVOA TAP observational archive provider.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapProviderSpec {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub host: String,
    pub tap_sync_url: String,
    pub default_table: String,
    pub ra_column: String,
    pub dec_column: String,
    pub default_columns: Vec<String>,
    pub description: String,
    pub bibcode: String,
    pub citation: String,
    pub bibtex: String,
}

/// Curated observational TAP preset for one-click scientific archive queries.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapPresetSpec {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub category: String,
    pub description: String,
    pub table_name: String,
    pub ra_deg: f64,
    pub dec_deg: f64,
    pub radius_arcmin: f64,
    pub max_rows: usize,
    pub adql: String,
    pub bibcode: String,
    pub citation: String,
    pub bibtex: String,
}

/// Column schema entry in a parsed TAP observational table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapColumnMeta {
    pub name: String,
    pub dtype: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ucd: Option<String>,
}

/// Unified table payload returned by cone search, ADQL query, or offline mirror.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapTableResult {
    pub query_id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub preset_id: Option<String>,
    pub title: String,
    pub adql: String,
    /// `"live_tap"`, `"disk_cache"`, or `"offline_mirror"`.
    pub source_mode: String,
    pub cache_hit: bool,
    pub cache_key: String,
    pub columns: Vec<TapColumnMeta>,
    pub rows: Vec<Map<String, Value>>,
    pub row_count: usize,
    pub citation: String,
    pub bibcode: String,
    pub bibtex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    pub elapsed_ms: f64,
}

/// Input galaxy record for Galaxy-QSO impact-parameter cross-matching.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxyTargetInput {
    pub id: String,
    pub ra_deg: f64,
    pub dec_deg: f64,
    pub redshift: f64,
    #[serde(default)]
    pub log_mstar: Option<f64>,
    #[serde(default)]
    pub r200_kpc: Option<f64>,
    #[serde(default)]
    pub sfr_msun_yr: Option<f64>,
    #[serde(default)]
    pub galaxy_type: Option<String>,
}

/// Input background QSO / absorber sightline record for cross-matching.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QsoSightlineInput {
    pub id: String,
    pub ra_deg: f64,
    pub dec_deg: f64,
    pub z_qso: f64,
    #[serde(default)]
    pub z_abs: Option<f64>,
    #[serde(default)]
    pub log_n_hi: Option<f64>,
    #[serde(default)]
    pub log_n_ovi: Option<f64>,
    #[serde(default)]
    pub log_n_mgii: Option<f64>,
    #[serde(default)]
    pub log_n_civ: Option<f64>,
    #[serde(default)]
    pub instrument: Option<String>,
}

/// A matched Galaxy-QSO pair with Planck18 physical impact parameter and velocity offset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxyQsoPairMatch {
    pub pair_id: String,
    pub galaxy_id: String,
    pub qso_id: String,
    pub gal_ra_deg: f64,
    pub gal_dec_deg: f64,
    pub qso_ra_deg: f64,
    pub qso_dec_deg: f64,
    pub z_gal: f64,
    pub z_qso: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z_abs: Option<f64>,
    pub theta_arcsec: f64,
    pub da_mpc: f64,
    pub rho_kpc: f64,
    pub r200_kpc: f64,
    pub rho_over_r200: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dv_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_mstar: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_n_hi: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_n_ovi: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_n_mgii: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_n_civ: Option<f64>,
    pub regime_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instrument: Option<String>,
}

/// Aggregate summary and matched pairs from `crossmatch_galaxy_qso_pairs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxyQsoCrossmatchResult {
    pub galaxy_count: usize,
    pub qso_count: usize,
    pub pair_count: usize,
    #[serde(default)]
    pub total_matched_pairs: usize,
    #[serde(default)]
    pub truncated: bool,
    pub inner_cgm_count: usize,
    pub median_rho_kpc: Option<f64>,
    pub median_rho_over_r200: Option<f64>,
    pub median_abs_dv_kms: Option<f64>,
    pub max_rho_kpc: f64,
    pub max_dv_kms: f64,
    pub cosmology: String,
    pub pairs: Vec<GalaxyQsoPairMatch>,
}

// ── Strict C5 Security Validators ──────────────────────────────────────────

/// Validate an IVOA TAP endpoint URL against the strict C5 HTTPS allowlist.
///
/// Only `https://` URLs targeting one of the 5 curated hosts in [`TAP_ALLOWED_HOSTS`] are
/// accepted. Rejects `http://`, `file://`, embedded `user:pass@`, path traversal `..`,
/// query/fragment smuggling, private IPs, and lookalike subdomains.
pub fn validate_tap_endpoint_url(raw: &str) -> Result<String, String> {
    if raw
        .chars()
        .any(|c| c.is_control() || (c.is_whitespace() && !matches!(c, ' ' | '\t')))
    {
        return Err("TAP endpoint URL contains invalid whitespace or control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("TAP endpoint URL cannot be empty".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("TAP endpoint URL contains invalid whitespace or control characters".to_string());
    }
    if trimmed.contains('\\') || trimmed.contains('?') || trimmed.contains('#') {
        return Err("TAP endpoint URL must not contain backslashes, query strings, or fragments".to_string());
    }

    let rest = trimmed.strip_prefix("https://").ok_or_else(|| {
        "Only HTTPS IVOA TAP endpoints on curated astronomical archives are permitted".to_string()
    })?;

    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };

    if authority.is_empty() {
        return Err("TAP endpoint URL is missing a host".to_string());
    }
    if authority.contains('@') {
        return Err("Embedded credentials (user:pass@) are forbidden in TAP URLs".to_string());
    }
    let path_lower = path.to_ascii_lowercase();
    if path.contains("..")
        || path.contains("//")
        || path_lower.contains("%2e")
        || path_lower.contains("%2f")
        || path_lower.contains("%5c")
        || path_lower.contains("%00")
    {
        return Err("Path traversal sequences are forbidden in TAP endpoint URLs".to_string());
    }

    // Extract host and allow either omitted port or explicit :443
    let host_raw = if let Some((h, port_s)) = authority.rsplit_once(':') {
        if port_s != "443" {
            return Err(format!(
                "Non-standard port ':{port_s}' rejected for HTTPS TAP endpoint"
            ));
        }
        h
    } else {
        authority
    };

    let host_lower = host_raw.to_ascii_lowercase();
    if !TAP_ALLOWED_HOSTS.contains(&host_lower.as_str()) {
        return Err(format!(
            "TAP host '{host_raw}' is not in the C5 public IVOA archive allowlist"
        ));
    }

    Ok(trimmed.to_string())
}

/// Strictly sanitize and validate a read-only IVOA ADQL `SELECT` query.
///
/// Rejects:
/// - Empty or oversized (`> MAX_ADQL_LEN`) queries
/// - SQL comments (`--`, `/*`, `*/`) and multi-statement `;`
/// - Any query not starting with `SELECT`
/// - Any forbidden mutating or system SQL keyword outside single-quoted string literals
pub fn sanitize_adql_query(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("ADQL query cannot be empty".to_string());
    }
    if trimmed.len() > MAX_ADQL_LEN {
        return Err(format!(
            "ADQL query length {} exceeds maximum allowed ({MAX_ADQL_LEN} bytes)",
            trimmed.len()
        ));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err("ADQL query contains disallowed control characters".to_string());
    }

    // Disallow comments, statement terminators, and backslashes to prevent smuggling or
    // backslash-quote parser differentials against non-standard SQL backends.
    if trimmed.contains('\\') {
        return Err("Backslashes (\\) are forbidden in read-only ADQL queries".to_string());
    }
    if trimmed.contains(';') {
        return Err("Multi-statement semicolons (;) are forbidden in read-only ADQL queries".to_string());
    }
    if trimmed.contains("--") || trimmed.contains("/*") || trimmed.contains("*/") {
        return Err("SQL comment tokens (--, /*, */) are forbidden in read-only ADQL queries".to_string());
    }

    // Strip single-quoted string literals while checking balanced single & double quotes
    let mut unquoted = String::with_capacity(trimmed.len());
    let mut in_single_quote = false;
    let mut in_double_quote = false;
    let mut chars = trimmed.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_single_quote {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next(); // escaped '' inside literal
                    continue;
                }
                in_single_quote = false;
                unquoted.push(' ');
            }
            continue;
        }
        if in_double_quote {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next(); // escaped "" inside delimited identifier
                    continue;
                }
                in_double_quote = false;
                unquoted.push(' ');
                continue;
            }
            unquoted.push(ch);
            continue;
        }
        if ch == '\'' {
            in_single_quote = true;
            unquoted.push(' ');
            continue;
        }
        if ch == '"' {
            in_double_quote = true;
            unquoted.push(' ');
            continue;
        }
        unquoted.push(ch);
    }
    if in_single_quote {
        return Err("Unterminated single-quoted string literal in ADQL query".to_string());
    }
    if in_double_quote {
        return Err("Unterminated double-quoted identifier in ADQL query".to_string());
    }

    // Tokenize ASCII identifier words outside string literals
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in unquoted.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            cur.push(ch.to_ascii_uppercase());
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }

    let first = words.first().map(String::as_str).unwrap_or("");
    if first != "SELECT" {
        return Err("Only read-only SELECT ADQL queries are permitted".to_string());
    }
    if !words.iter().any(|w| w == "FROM") {
        return Err("ADQL query must contain a FROM clause".to_string());
    }

    for word in &words {
        if FORBIDDEN_ADQL_KEYWORDS.contains(&word.as_str()) {
            return Err(format!(
                "Forbidden SQL/ADQL keyword '{word}' blocked by read-only sanitizer"
            ));
        }
    }

    Ok(trimmed.to_string())
}

fn validate_adql_ident(ident: &str, label: &str) -> Result<String, String> {
    let trimmed = ident.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(format!("Invalid {label} identifier length"));
    }
    if label == "column" && trimmed == "*" {
        return Ok("*".to_string());
    }
    if let Some(inner) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        if inner.trim().is_empty() || inner.contains('"') || inner.contains("..") {
            return Err(format!("Disallowed characters in {label} identifier '{trimmed}'"));
        }
        let ok = inner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b'-' | b'+' | b'*'));
        if !ok {
            return Err(format!("Disallowed characters in {label} identifier '{trimmed}'"));
        }
        return Ok(trimmed.to_string());
    }
    let ok = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.'));
    if !ok || trimmed.contains("..") || trimmed.starts_with('.') || trimmed.ends_with('.') {
        return Err(format!("Disallowed characters in {label} identifier '{trimmed}'"));
    }
    Ok(trimmed.to_string())
}

/// Build a sanitized IVOA ADQL cone-search query using `CONTAINS(POINT(...), CIRCLE(...)) = 1`.
pub fn build_cone_search_adql(
    provider: &TapProviderSpec,
    table_override: Option<&str>,
    ra_deg: f64,
    dec_deg: f64,
    radius_arcmin: f64,
    max_rows: usize,
) -> Result<String, String> {
    if !ra_deg.is_finite() || !(0.0..=360.0).contains(&ra_deg) {
        return Err("Right Ascension (ra_deg) must be finite in [0, 360]".to_string());
    }
    if !dec_deg.is_finite() || !(-90.0..=90.0).contains(&dec_deg) {
        return Err("Declination (dec_deg) must be finite in [-90, 90]".to_string());
    }
    if !radius_arcmin.is_finite() || radius_arcmin <= 0.0 || radius_arcmin > 120.0 {
        return Err("Search radius_arcmin must be finite in (0, 120]".to_string());
    }

    let capped_rows = max_rows.clamp(1, MAX_TAP_ROWS);
    let table_raw = table_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(provider.default_table.as_str());
    let table = validate_adql_ident(table_raw, "table")?;
    let ra_col = validate_adql_ident(&provider.ra_column, "ra_column")?;
    let dec_col = validate_adql_ident(&provider.dec_column, "dec_column")?;
    let cols = if provider.default_columns.is_empty() {
        "*".to_string()
    } else {
        let mut validated = Vec::with_capacity(provider.default_columns.len());
        for col in &provider.default_columns {
            validated.push(validate_adql_ident(col, "column")?);
        }
        validated.join(", ")
    };

    let r_deg = radius_arcmin / 60.0;
    let query = format!(
        "SELECT TOP {capped_rows} {cols} FROM {table} WHERE 1 = CONTAINS(POINT('ICRS', {ra_col}, {dec_col}), CIRCLE('ICRS', {ra_deg:.6}, {dec_deg:.6}, {r_deg:.6}))"
    );
    sanitize_adql_query(&query)
}

// ── Curated TAP Provider Registry & Presets ────────────────────────────────

/// Return the 5 allowlisted public IVOA TAP archive providers.
pub fn builtin_tap_providers() -> Vec<TapProviderSpec> {
    vec![
        TapProviderSpec {
            id: "simbad".to_string(),
            name: "SIMBAD Astronomical Database (CDS)".to_string(),
            short_name: "SIMBAD".to_string(),
            host: "simbad.cds.unistra.fr".to_string(),
            tap_sync_url: "https://simbad.cds.unistra.fr/simbad/sim-tap/sync".to_string(),
            default_table: "basic".to_string(),
            ra_column: "ra".to_string(),
            dec_column: "dec".to_string(),
            default_columns: vec![
                "main_id".to_string(),
                "ra".to_string(),
                "dec".to_string(),
                "otype".to_string(),
                "rvz_redshift".to_string(),
                "sp_type".to_string(),
            ],
            description: "CDS object identifiers, ICRS coordinates, object classes, and spectroscopic redshifts for galaxies, QSOs, and stars.".to_string(),
            bibcode: "2000A&AS..143....9W".to_string(),
            citation: "Wenger et al. (2000, A&AS, 143, 9)".to_string(),
            bibtex: "@ARTICLE{2000A&AS..143....9W,\n  author = {{Wenger}, M. and {Ochsenbein}, F. and {Egret}, D. and {Dubois}, P. and {Bonnarel}, F. and {Borde}, S. and {Genova}, F. and {Jasniewicz}, G. and {Lalo{\\\"e}}, S. and {Lesteven}, S. and {Monier}, R.},\n  title = \"{The SIMBAD astronomical database}\",\n  journal = {\\aaps},\n  year = 2000,\n  volume = {143},\n  pages = {9-22},\n  doi = {10.1051/aas:2000332}\n}".to_string(),
        },
        TapProviderSpec {
            id: "vizier".to_string(),
            name: "VizieR Catalogue Service (CDS)".to_string(),
            short_name: "VizieR".to_string(),
            host: "tapvizier.cds.unistra.fr".to_string(),
            tap_sync_url: "https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync".to_string(),
            default_table: "\"J/ApJ/777/59/table1\"".to_string(),
            ra_column: "RAJ2000".to_string(),
            dec_column: "DEJ2000".to_string(),
            default_columns: vec![
                "Field".to_string(),
                "RAJ2000".to_string(),
                "DEJ2000".to_string(),
                "zgal".to_string(),
                "rho".to_string(),
                "\"logM*\"".to_string(),
            ],
            description: "Published ApJ/MNRAS/A&A journal tables including COS-Halos, COS-Dwarfs, CUBS, and CGM absorption-line catalogs.".to_string(),
            bibcode: "2000A&AS..143...23O".to_string(),
            citation: "Ochsenbein et al. (2000, A&AS, 143, 23)".to_string(),
            bibtex: "@ARTICLE{2000A&AS..143...23O,\n  author = {{Ochsenbein}, F. and {Bauer}, P. and {Marcout}, J.},\n  title = \"{The VizieR database of astronomical catalogues}\",\n  journal = {\\aaps},\n  year = 2000,\n  volume = {143},\n  pages = {23-32},\n  doi = {10.1051/aas:2000169}\n}".to_string(),
        },
        TapProviderSpec {
            id: "mast".to_string(),
            name: "MAST Archive (HST/COS & JWST, STScI)".to_string(),
            short_name: "MAST".to_string(),
            host: "mast.stsci.edu".to_string(),
            tap_sync_url: "https://mast.stsci.edu/vo-tap/api/v0.1/caom/sync".to_string(),
            default_table: "dbo.ObsPointing".to_string(),
            ra_column: "s_ra".to_string(),
            dec_column: "s_dec".to_string(),
            default_columns: vec![
                "obs_id".to_string(),
                "target_name".to_string(),
                "s_ra".to_string(),
                "s_dec".to_string(),
                "obs_collection".to_string(),
                "instrument_name".to_string(),
                "filters".to_string(),
                "t_exptime".to_string(),
            ],
            description: "Space Telescope Science Institute CAOM TAP archive for HST/COS UV QSO spectroscopy and JWST NIRSpec/NIRCam observations.".to_string(),
            bibcode: "2011ASPC..442..619C".to_string(),
            citation: "MAST / STScI Archive (Conti et al. 2011)".to_string(),
            bibtex: "@INPROCEEDINGS{2011ASPC..442..619C,\n  author = {{Conti}, A. and {Rogers}, A. and {Donaldson}, T. and {Shiao}, B. and {Christian}, C. and {Levay}, K.},\n  title = \"{Mikulski Archive for Space Telescopes (MAST) Virtual Observatory Services}\",\n  booktitle = {ADASS XX},\n  year = 2011,\n  volume = {442},\n  pages = {619}\n}".to_string(),
        },
        TapProviderSpec {
            id: "gaia".to_string(),
            name: "Gaia DR3 Archive (ESA)".to_string(),
            short_name: "Gaia DR3".to_string(),
            host: "gea.esac.esa.int".to_string(),
            tap_sync_url: "https://gea.esac.esa.int/tap-server/tap/sync".to_string(),
            default_table: "gaiadr3.gaia_source".to_string(),
            ra_column: "ra".to_string(),
            dec_column: "dec".to_string(),
            default_columns: vec![
                "source_id".to_string(),
                "ra".to_string(),
                "dec".to_string(),
                "parallax".to_string(),
                "pmra".to_string(),
                "pmdec".to_string(),
                "phot_g_mean_mag".to_string(),
                "bp_rp".to_string(),
            ],
            description: "ESA Gaia Data Release 3 precision astrometry, proper motions, parallaxes, and G/BP/RP photometry for field calibration.".to_string(),
            bibcode: "2023A&A...674A...1G".to_string(),
            citation: "Gaia Collaboration et al. (2023, A&A, 674, A1)".to_string(),
            bibtex: "@ARTICLE{2023A&A...674A...1G,\n  author = {{Gaia Collaboration} and {Vallenari}, A. and {Brown}, A.~G.~A. and {Prusti}, T.},\n  title = \"{Gaia Data Release 3: Summary of the content and survey properties}\",\n  journal = {\\aap},\n  year = 2023,\n  volume = {674},\n  eid = {A1},\n  doi = {10.1051/0004-6361/202243940}\n}".to_string(),
        },
        TapProviderSpec {
            id: "ned".to_string(),
            name: "NASA/IPAC Extragalactic Database (NED)".to_string(),
            short_name: "NED".to_string(),
            host: "ned.ipac.caltech.edu".to_string(),
            tap_sync_url: "https://ned.ipac.caltech.edu/tap/sync".to_string(),
            default_table: "objdir".to_string(),
            ra_column: "ra".to_string(),
            dec_column: "dec".to_string(),
            default_columns: vec![
                "prefname".to_string(),
                "ra".to_string(),
                "dec".to_string(),
                "pretype".to_string(),
                "z".to_string(),
            ],
            description: "NASA/IPAC extragalactic catalog of galaxy groups, clusters, host redshifts, and multiwavelength cross-identifications.".to_string(),
            bibcode: "1991ASSL..171...89H".to_string(),
            citation: "Helou et al. (1991, NED / NASA-IPAC)".to_string(),
            bibtex: "@INPROCEEDINGS{1991ASSL..171...89H,\n  author = {{Helou}, G. and {Madore}, B.~F. and {Schmitz}, M. and {Bicay}, M.~D. and {Wu}, X. and {Bennett}, J.},\n  title = \"{The NASA/IPAC Extragalactic Database}\",\n  booktitle = {Databases and On-line Data in Astronomy},\n  year = 1991,\n  volume = {171},\n  pages = {89-106}\n}".to_string(),
        },
    ]
}

/// Find an allowlisted provider specification by ID.
pub fn find_tap_provider(id: &str) -> Option<TapProviderSpec> {
    let target = id.trim().to_ascii_lowercase();
    builtin_tap_providers()
        .into_iter()
        .find(|p| p.id == target)
}

/// Return the 6 curated observational TAP presets.
pub fn builtin_tap_presets() -> Vec<TapPresetSpec> {
    vec![
        TapPresetSpec {
            id: "cos_halos_pairs".to_string(),
            name: "COS-Halos QSO–Galaxy Pairs".to_string(),
            provider_id: "vizier".to_string(),
            category: "CGM Absorption".to_string(),
            description: "HST/COS z ~ 0.2 L* galaxy–QSO sightline pairs with HI, O VI, Mg II, C IV columns and impact parameters rho < 160 kpc (Tumlinson+13, Werk+13).".to_string(),
            table_name: "\"J/ApJ/777/59/table1\"".to_string(),
            ra_deg: 142.154,
            dec_deg: 40.021,
            radius_arcmin: 18.0,
            max_rows: 100,
            adql: "SELECT TOP 100 Field, RAJ2000, DEJ2000, zgal, rho, \"logM*\" FROM \"J/ApJ/777/59/table1\" WHERE 1 = CONTAINS(POINT('ICRS', RAJ2000, DEJ2000), CIRCLE('ICRS', 142.154000, 40.021000, 0.300000))".to_string(),
            bibcode: "2013ApJ...777...59T".to_string(),
            citation: "Tumlinson et al. (2013, ApJ, 777, 59); Werk et al. (2013, ApJS, 204, 17)".to_string(),
            bibtex: "@ARTICLE{2013ApJ...777...59T,\n  author = {{Tumlinson}, J. and {Thom}, C. and {Werk}, J.~K. and {Prochaska}, J.~X. and {Tripp}, T.~M. and {Katz}, N. and {Dav{\\'e}}, R. and {Oppenheimer}, B.~D. and {Meiring}, J.~D. and {Ford}, A.~B. and {O'Meara}, J.~M. and {Peeples}, M.~S. and {Sembach}, K.~R. and {Weinberg}, D.~H.},\n  title = \"{The COS-Halos Survey: Rationale, Design, and a Census of Circumgalactic Neutral Hydrogen}\",\n  journal = {\\apj},\n  year = 2013,\n  volume = {777},\n  eid = {59},\n  doi = {10.1088/0004-637X/777/1/59}\n}".to_string(),
        },
        TapPresetSpec {
            id: "vizier_cgm_absorbers".to_string(),
            name: "VizieR CGM Absorption Catalogs".to_string(),
            provider_id: "vizier".to_string(),
            category: "CGM Absorption".to_string(),
            description: "Multi-survey VizieR compilation of z = 0.05–0.8 CGM absorption systems (CUBS, COS-Dwarfs, COS-GASS) with HI, C IV, and O VI columns.".to_string(),
            table_name: "\"J/MNRAS/497/498/table1\"".to_string(),
            ra_deg: 214.825,
            dec_deg: 52.783,
            radius_arcmin: 20.0,
            max_rows: 120,
            adql: "SELECT TOP 120 Name, RAJ2000, DEJ2000, zabs, logNHI, logNOVI FROM \"J/MNRAS/497/498/table1\" WHERE 1 = CONTAINS(POINT('ICRS', RAJ2000, DEJ2000), CIRCLE('ICRS', 214.825000, 52.783000, 0.333333))".to_string(),
            bibcode: "2020MNRAS.497..498C".to_string(),
            citation: "Chen et al. (2020, MNRAS, 497, 498 — CUBS); Bordoloi et al. (2014, ApJ, 796, 136)".to_string(),
            bibtex: "@ARTICLE{2020MNRAS.497..498C,\n  author = {{Chen}, H.-W. and {Zahedy}, F.~S. and {Boettcher}, E. and {Cooper}, T.~M. and {Johnson}, S.~D. and {Rudie}, G.~C. and {Chen}, M.~C. and {Cantalupo}, S. and {Cooksey}, K.~L. and {Faucher-Gigu{\\`e}re}, C.-A. and {Greene}, J.~E. and {Lopez}, S. and {Mulchaey}, J.~S. and {Penton}, S.~V. and {Petitjean}, P. and {Putman}, M. and {Rafelski}, M. and {Rauch}, M. and {Schaye}, J. and {Simcoe}, R.~A. and {Walth}, G.},\n  title = \"{The Cosmic Ultraviolet Baryon Survey (CUBS) - I. Overview and the diverse environments of Lyman limit systems at z < 1}\",\n  journal = {\\mnras},\n  year = 2020,\n  volume = {497},\n  pages = {498-516},\n  doi = {10.1093/mnras/staa1773}\n}".to_string(),
        },
        TapPresetSpec {
            id: "mast_hst_cos_qso".to_string(),
            name: "MAST HST/COS UV QSO Spectra".to_string(),
            provider_id: "mast".to_string(),
            category: "UV Spectroscopy".to_string(),
            description: "Archival HST/COS G130M and G160M FUV QSO observations from STScI MAST CAOM with exposure times and S/N estimates.".to_string(),
            table_name: "dbo.ObsPointing".to_string(),
            ra_deg: 185.052,
            dec_deg: 12.405,
            radius_arcmin: 30.0,
            max_rows: 100,
            adql: "SELECT TOP 100 obs_id, target_name, s_ra, s_dec, obs_collection, instrument_name, filters, t_exptime FROM dbo.ObsPointing WHERE obs_collection = 'HST' AND instrument_name = 'COS/FUV' AND 1 = CONTAINS(POINT('ICRS', s_ra, s_dec), CIRCLE('ICRS', 185.052000, 12.405000, 0.500000))".to_string(),
            bibcode: "2012ApJ...744...60G".to_string(),
            citation: "Green et al. (2012, ApJ, 744, 60 — HST/COS); STScI MAST Archive".to_string(),
            bibtex: "@ARTICLE{2012ApJ...744...60G,\n  author = {{Green}, J.~C. and {Froning}, C.~S. and {Osterman}, S. and {Ebbets}, D. and {Heap}, S.~H. and {Leitherer}, C. and {Linsky}, J.~L. and {Savage}, B.~D. and {Sembach}, K. and {Shull}, J.~M. and {Siegmund}, O.~H.~W. and {Snow}, T.~P. and {Spencer}, J. and {Stern}, S.~A. and {Stocke}, J. and {Welsh}, B. and {B{\\'e}land}, S. and {Burgh}, E.~B. and {Danforth}, C. and {France}, K. and {Keeney}, B. and {McPhate}, J. and {Penton}, S.~V. and {Andrews}, J. and {Brownsberger}, K. and {Morse}, J. and {Wilkinson}, E.},\n  title = \"{The Cosmic Origins Spectrograph}\",\n  journal = {\\apj},\n  year = 2012,\n  volume = {744},\n  eid = {60},\n  doi = {10.1088/0004-637X/744/1/60}\n}".to_string(),
        },
        TapPresetSpec {
            id: "jwst_nirspec_highz".to_string(),
            name: "JWST NIRSpec High-z Galaxies".to_string(),
            provider_id: "mast".to_string(),
            category: "High-z JWST".to_string(),
            description: "GOODS-S / JADES JWST NIRSpec spectroscopic galaxies at z = 2.5–9.4 with [O III]/H-beta and rest-UV nebular diagnostics.".to_string(),
            table_name: "dbo.ObsPointing".to_string(),
            ra_deg: 53.162,
            dec_deg: -27.791,
            radius_arcmin: 8.0,
            max_rows: 100,
            adql: "SELECT TOP 100 obs_id, target_name, s_ra, s_dec, obs_collection, instrument_name, filters, t_exptime FROM dbo.ObsPointing WHERE obs_collection = 'JWST' AND instrument_name = 'NIRSPEC/MSA' AND 1 = CONTAINS(POINT('ICRS', s_ra, s_dec), CIRCLE('ICRS', 53.162000, -27.791000, 0.133333))".to_string(),
            bibcode: "2023arXiv230602465E".to_string(),
            citation: "Eisenstein et al. (2023, JADES / JWST NIRSpec); Bunker et al. (2024, A&A, 690, A288)".to_string(),
            bibtex: "@ARTICLE{2024A&A...690A.288B,\n  author = {{Bunker}, A.~J. and {Cameron}, A.~J. and {Curtis-Lake}, E. and {Jakobsen}, P. and {Carniani}, S. and {Curti}, M. and {Witstok}, J. and {Maiolino}, R. and {D'Eugenio}, F. and {Looser}, T.~J. and {Willott}, C. and {Bonaventura}, N. and {Hainline}, K. and {{\\\"U}bler}, H. and {Willmer}, C.~N.~A. and {Saxena}, A. and {Smit}, R. and {Alberts}, S. and {Arribas}, S. and {Baker}, W.~M. and {Baum}, S. and {Bhatawdekar}, R. and {Bowler}, R.~A.~A. and {Boyett}, K. and {Charlot}, S. and {Chen}, Z. and {Chevallard}, J. and {Circosta}, C. and {DeCoursey}, C. and {de Graaff}, A. and {Egami}, E. and {Eisenstein}, D.~J.},\n  title = \"{JADES NIRSpec Initial Data Release for the Hubble Ultra Deep Field}\",\n  journal = {\\aap},\n  year = 2024,\n  volume = {690},\n  eid = {A288},\n  doi = {10.1051/0004-6361/202347094}\n}".to_string(),
        },
        TapPresetSpec {
            id: "gaia_dr3_reference".to_string(),
            name: "Gaia DR3 Bright Reference Stars".to_string(),
            provider_id: "gaia".to_string(),
            category: "Astrometry".to_string(),
            description: "Gaia DR3 bright astrometric & photometric field stars (G < 16 mag) for WCS registration and foreground Milky Way ISM sightline calibration.".to_string(),
            table_name: "gaiadr3.gaia_source".to_string(),
            ra_deg: 142.154,
            dec_deg: 40.021,
            radius_arcmin: 10.0,
            max_rows: 100,
            adql: "SELECT TOP 100 source_id, ra, dec, parallax, pmra, pmdec, phot_g_mean_mag, bp_rp FROM gaiadr3.gaia_source WHERE phot_g_mean_mag < 16.5 AND 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 142.154000, 40.021000, 0.166667))".to_string(),
            bibcode: "2023A&A...674A...1G".to_string(),
            citation: "Gaia Collaboration et al. (2023, A&A, 674, A1)".to_string(),
            bibtex: "@ARTICLE{2023A&A...674A...1G,\n  author = {{Gaia Collaboration} and {Vallenari}, A. and {Brown}, A.~G.~A.},\n  title = \"{Gaia Data Release 3: Summary of the content and survey properties}\",\n  journal = {\\aap},\n  year = 2023,\n  volume = {674},\n  eid = {A1},\n  doi = {10.1051/0004-6361/202243940}\n}".to_string(),
        },
        TapPresetSpec {
            id: "ned_galaxy_groups".to_string(),
            name: "NED Nearby Galaxy Groups".to_string(),
            provider_id: "ned".to_string(),
            category: "Galaxy Groups & ICM".to_string(),
            description: "Nearby Virgo/Leo/Coma group galaxies and background QSOs from NED for IGrM/ICM and multiphase CGM cross-matching.".to_string(),
            table_name: "objdir".to_string(),
            ra_deg: 187.706,
            dec_deg: 12.391,
            radius_arcmin: 25.0,
            max_rows: 100,
            adql: "SELECT TOP 100 prefname, ra, dec, pretype, z FROM objdir WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 187.706000, 12.391000, 0.416667))".to_string(),
            bibcode: "1991ASSL..171...89H".to_string(),
            citation: "NASA/IPAC Extragalactic Database (NED, Helou et al. 1991)".to_string(),
            bibtex: "@INPROCEEDINGS{1991ASSL..171...89H,\n  author = {{Helou}, G. and {Madore}, B.~F. and {Schmitz}, M. and {Bicay}, M.~D.},\n  title = \"{The NASA/IPAC Extragalactic Database}\",\n  booktitle = {Databases and On-line Data in Astronomy},\n  year = 1991,\n  volume = {171},\n  pages = {89-106}\n}".to_string(),
        },
    ]
}

/// Find a curated preset by ID.
pub fn find_tap_preset(id: &str) -> Option<TapPresetSpec> {
    let target = id.trim().to_ascii_lowercase();
    builtin_tap_presets()
        .into_iter()
        .find(|p| p.id == target)
}

// ── Pure-Rust VOTable XML & CSV Parsers ────────────────────────────────────

fn parse_cell_value(raw: &str) -> Value {
    let s = raw.trim();
    if s.is_empty()
        || s.eq_ignore_ascii_case("null")
        || s.eq_ignore_ascii_case("nan")
        || s.eq_ignore_ascii_case("inf")
        || s.eq_ignore_ascii_case("+inf")
        || s.eq_ignore_ascii_case("-inf")
        || s.eq_ignore_ascii_case("infinity")
        || s.eq_ignore_ascii_case("+infinity")
        || s.eq_ignore_ascii_case("-infinity")
    {
        return Value::Null;
    }
    if let Ok(i) = s.parse::<i64>() {
        return Value::Number(i.into());
    }
    if let Ok(f) = s.parse::<f64>() {
        if f.is_finite() {
            if let Some(n) = serde_json::Number::from_f64(f) {
                return Value::Number(n);
            }
        } else {
            return Value::Null;
        }
    }
    Value::String(s.to_string())
}

/// Parse a single RFC-4180 CSV line supporting quoted values and doubled `""` quotes.
fn split_csv_line(line: &str) -> Result<Vec<String>, String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            fields.push(std::mem::take(&mut current));
        } else {
            current.push(ch);
        }
    }
    if in_quotes {
        return Err("Unterminated quoted field in CSV response".to_string());
    }
    fields.push(current);
    Ok(fields)
}

/// Parsed column metadata and JSON rows returned by CSV or VOTable TAP parsers.
pub type ParsedTapTable = (Vec<TapColumnMeta>, Vec<Map<String, Value>>);

/// Parse an IVOA TAP CSV payload into column metadata and typed JSON rows.
pub fn parse_tap_csv(csv: &str, max_rows: usize) -> Result<ParsedTapTable, String> {
    if csv.len() > MAX_TAP_RESPONSE_BYTES {
        return Err(format!(
            "TAP CSV response ({} bytes) exceeds maximum allowed {MAX_TAP_RESPONSE_BYTES} bytes",
            csv.len()
        ));
    }
    if is_html_payload(csv) {
        return Err(
            "Upstream TAP service returned an HTML error or maintenance page instead of CSV"
                .to_string(),
        );
    }
    let mut lines = csv
        .lines()
        .map(str::trim_end_matches_cr)
        .filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'));

    let header_line = lines
        .next()
        .ok_or_else(|| "Empty CSV response from TAP archive".to_string())?;
    let raw_headers = split_csv_line(header_line)?;
    if raw_headers.len() > MAX_TAP_COLUMNS {
        return Err(format!(
            "TAP CSV column count ({}) exceeds maximum allowed {MAX_TAP_COLUMNS}",
            raw_headers.len()
        ));
    }
    let headers: Vec<String> = raw_headers
        .into_iter()
        .enumerate()
        .map(|(i, h)| {
            let clean = h.trim().trim_matches('"');
            if clean.is_empty() {
                format!("col_{i}")
            } else {
                clean.to_string()
            }
        })
        .collect();
    if headers.is_empty() {
        return Err("CSV response has no columns".to_string());
    }

    let row_cap = max_rows.clamp(1, MAX_TAP_ROWS);
    let n_cols = headers.len();
    let mut rows = Vec::with_capacity(row_cap.min(256));
    let mut col_has_num = vec![false; n_cols];
    let mut col_has_non_num = vec![false; n_cols];

    for line in lines.take(row_cap) {
        let mut obj = Map::with_capacity(n_cols);
        if !line.as_bytes().contains(&b'"') {
            // Fast zero-allocation split for standard unquoted TAP CSV rows
            let mut split = line.split(',');
            for (i, col) in headers.iter().enumerate() {
                let val = split.next().map(parse_cell_value).unwrap_or(Value::Null);
                if !val.is_null() {
                    if val.is_number() {
                        col_has_num[i] = true;
                    } else {
                        col_has_non_num[i] = true;
                    }
                }
                obj.insert(col.clone(), val);
            }
        } else {
            let cells = split_csv_line(line)?;
            for (i, col) in headers.iter().enumerate() {
                let val = cells.get(i).map(|s| parse_cell_value(s)).unwrap_or(Value::Null);
                if !val.is_null() {
                    if val.is_number() {
                        col_has_num[i] = true;
                    } else {
                        col_has_non_num[i] = true;
                    }
                }
                obj.insert(col.clone(), val);
            }
        }
        rows.push(obj);
    }

    let columns: Vec<TapColumnMeta> = headers
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let is_num = col_has_num[i] && !col_has_non_num[i];
            TapColumnMeta {
                name: name.clone(),
                dtype: if is_num { "double".to_string() } else { "char".to_string() },
                unit: infer_unit_for_column(name),
                ucd: infer_ucd_for_column(name),
            }
        })
        .collect();

    Ok((columns, rows))
}

trait StrTrimCr {
    fn trim_end_matches_cr(&self) -> &str;
}
impl StrTrimCr for str {
    fn trim_end_matches_cr(&self) -> &str {
        self.strip_suffix('\r').unwrap_or(self)
    }
}

fn is_html_payload(body: &str) -> bool {
    let trimmed = body.trim_start_matches('\u{feff}').trim_start();
    let prefix: String = trimmed.chars().take(64).collect();
    let lower = prefix.to_ascii_lowercase();
    lower.starts_with("<!doctype html")
        || lower.starts_with("<!doctype")
        || lower.starts_with("<html")
        || lower.starts_with("<head")
        || lower.starts_with("<body")
}

fn extract_tag_attr_ci(tag: &str, attr_name: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let needle = attr_name.as_bytes();
    let mut i = 0usize;
    if bytes.first() == Some(&b'<') {
        i = 1;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
    }
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'>' || bytes[i] == b'/' {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if i == name_start {
            i += 1;
            continue;
        }
        let name_slice = &bytes[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || (bytes[i] != b'"' && bytes[i] != b'\'') {
            continue;
        }
        let quote = bytes[i];
        let val_start = i + 1;
        let end_rel = tag[val_start..].find(quote as char)?;
        let val_end = val_start + end_rel;
        if name_slice.eq_ignore_ascii_case(needle) {
            return Some(crate::vo_interop::unescape_xml(&tag[val_start..val_end]));
        }
        i = val_end + 1;
    }
    None
}

/// Inspect VOTable XML for an IVOA `<INFO name="QUERY_STATUS" value="ERROR">` element and
/// return its upstream error message if present.
fn extract_votable_query_status_error(xml: &str) -> Option<String> {
    let bytes = xml.as_bytes();
    let mut search_start = 0usize;
    while let Some(rel) = xml[search_start..].find('<') {
        let tag_start = search_start + rel;
        let name_start = tag_start + 1;
        let name_end = name_start + 4;
        if name_end > bytes.len() || !bytes[name_start..name_end].eq_ignore_ascii_case(b"info") {
            search_start = name_start;
            continue;
        }
        let next_ch = bytes.get(name_end).copied();
        if !matches!(next_ch, Some(b) if b.is_ascii_whitespace() || b == b'>' || b == b'/') {
            search_start = name_end;
            continue;
        }
        // Quote-aware scan for '>'
        let mut quote: Option<u8> = None;
        let mut tag_end_opt = None;
        for (off, &b) in bytes[tag_start..].iter().enumerate() {
            match quote {
                Some(q) => {
                    if b == q {
                        quote = None;
                    }
                }
                None => match b {
                    b'"' | b'\'' => quote = Some(b),
                    b'>' => {
                        tag_end_opt = Some(tag_start + off);
                        break;
                    }
                    _ => {}
                },
            }
        }
        let tag_end = tag_end_opt?;
        let tag = &xml[tag_start..=tag_end];
        let is_query_status = extract_tag_attr_ci(tag, "name")
            .is_some_and(|v| v.eq_ignore_ascii_case("QUERY_STATUS"));
        let is_error =
            extract_tag_attr_ci(tag, "value").is_some_and(|v| v.eq_ignore_ascii_case("ERROR"));
        if is_query_status && is_error {
            if tag.ends_with("/>") {
                return Some("TAP service reported QUERY_STATUS=ERROR".to_string());
            }
            let content_start = tag_end + 1;
            let tail = &xml[content_start..];
            let msg = if let Some(close_rel) = tail
                .as_bytes()
                .windows(7)
                .position(|w| w.eq_ignore_ascii_case(b"</info>"))
            {
                crate::vo_interop::unescape_xml(tail[..close_rel].trim())
            } else {
                String::new()
            };
            return Some(if msg.is_empty() {
                "TAP service reported QUERY_STATUS=ERROR".to_string()
            } else {
                msg
            });
        }
        search_start = tag_end + 1;
    }
    None
}

/// Parse an IVOA TAP response body (auto-detecting VOTable XML or RFC-4180 CSV).
pub fn parse_tap_response_body(
    body: &str,
    max_rows: usize,
) -> Result<ParsedTapTable, String> {
    if body.len() > MAX_TAP_RESPONSE_BYTES {
        return Err(format!(
            "TAP response body ({} bytes) exceeds maximum allowed {MAX_TAP_RESPONSE_BYTES} bytes",
            body.len()
        ));
    }
    if is_html_payload(body) {
        return Err(
            "Upstream TAP service returned an HTML error or maintenance page instead of VOTable/CSV"
                .to_string(),
        );
    }
    let trimmed = body.trim_start_matches('\u{feff}').trim_start();
    if trimmed.contains("<VOTABLE") || trimmed.starts_with("<?xml") {
        if let Some(err_msg) = extract_votable_query_status_error(body) {
            return Err(format!("Upstream TAP QUERY_STATUS=ERROR: {err_msg}"));
        }
        let doc = parse_votable_xml(body)?;
        let columns: Vec<TapColumnMeta> = doc
            .fields
            .iter()
            .map(|f| TapColumnMeta {
                name: f.name.clone(),
                dtype: f.datatype.as_xml_str().to_string(),
                unit: f.unit.clone().or_else(|| infer_unit_for_column(&f.name)),
                ucd: f.ucd.clone().or_else(|| infer_ucd_for_column(&f.name)),
            })
            .collect();
        let mut rows = Vec::with_capacity(doc.rows.len().min(max_rows));
        for raw_row in doc.rows.into_iter().take(max_rows.clamp(1, MAX_TAP_ROWS)) {
            let mut obj = Map::new();
            for (i, col) in columns.iter().enumerate() {
                let val = raw_row
                    .get(i)
                    .map(|s| parse_cell_value(s))
                    .unwrap_or(Value::Null);
                obj.insert(col.name.clone(), val);
            }
            rows.push(obj);
        }
        return Ok((columns, rows));
    }
    parse_tap_csv(body, max_rows)
}

fn infer_unit_for_column(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    if matches!(lower.as_str(), "ra" | "dec" | "raj2000" | "dej2000" | "s_ra" | "s_dec" | "ra_deg" | "dec_deg") {
        return Some("deg".to_string());
    }
    if lower.contains("rho") || lower.contains("r200") || lower.contains("kpc") {
        return Some("kpc".to_string());
    }
    if lower.contains("dv") || lower.contains("vel") || lower.contains("kms") {
        return Some("km/s".to_string());
    }
    if lower.contains("log_n") || lower.contains("logn") {
        return Some("log(cm-2)".to_string());
    }
    if lower.contains("mstar") || lower.contains("logm") {
        return Some("log(Msun)".to_string());
    }
    if lower.contains("exptime") {
        return Some("s".to_string());
    }
    if lower.contains("mag") {
        return Some("mag".to_string());
    }
    if lower.contains("parallax") {
        return Some("mas".to_string());
    }
    None
}

fn infer_ucd_for_column(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    if matches!(lower.as_str(), "ra" | "raj2000" | "s_ra" | "ra_deg") {
        return Some("pos.eq.ra;meta.main".to_string());
    }
    if matches!(lower.as_str(), "dec" | "dej2000" | "s_dec" | "dec_deg") {
        return Some("pos.eq.dec;meta.main".to_string());
    }
    if matches!(lower.as_str(), "z" | "redshift" | "zgal" | "z_gal" | "z_qso" | "z_abs" | "rvz_redshift") {
        return Some("src.redshift".to_string());
    }
    if lower.contains("mstar") || lower.contains("logm") {
        return Some("phys.mass".to_string());
    }
    if lower.contains("log_n") || lower.contains("logn") {
        return Some("phys.columnDensity".to_string());
    }
    None
}

// ── Curated Deterministic Offline Observational Mirror Datasets ────────────

fn make_row(pairs: &[(&str, Value)]) -> Map<String, Value> {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert((*k).to_string(), v.clone());
    }
    m
}

fn columns_from_rows(rows: &[Map<String, Value>]) -> Vec<TapColumnMeta> {
    let mut seen = BTreeSet::new();
    let mut names = Vec::new();
    for r in rows {
        for k in r.keys() {
            if seen.insert(k.clone()) {
                names.push(k.clone());
            }
        }
    }
    names
        .into_iter()
        .map(|name| {
            let is_num = rows
                .iter()
                .filter_map(|r| r.get(&name))
                .filter(|v| !v.is_null())
                .all(|v| v.is_number())
                && rows.iter().any(|r| r.get(&name).is_some_and(Value::is_number));
            TapColumnMeta {
                unit: infer_unit_for_column(&name),
                ucd: infer_ucd_for_column(&name),
                name,
                dtype: if is_num { "double".to_string() } else { "char".to_string() },
            }
        })
        .collect()
}

/// Curated deterministic offline mirror rows for a preset or provider.
/// Ensures CI and air-gapped HPC compute nodes always receive authentic, realistic
/// observational Galaxy + QSO catalogs even when outbound HTTPS is unavailable.
pub fn offline_mirror_rows(
    provider_id: &str,
    preset_id: Option<&str>,
    center_ra_deg: Option<f64>,
    center_dec_deg: Option<f64>,
) -> (Vec<TapColumnMeta>, Vec<Map<String, Value>>) {
    let key = preset_id
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| provider_id.trim().to_ascii_lowercase());

    let mut rows: Vec<Map<String, Value>> = match key.as_str() {
        "cos_halos_pairs" | "vizier" => vec![
            // Real-style COS-Halos galaxies + paired background HST/COS QSO sightlines
            make_row(&[
                ("id", Value::from("J0928+4001_G1")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(142.1540)),
                ("dec_deg", Value::from(40.0210)),
                ("redshift", Value::from(0.2041)),
                ("log_mstar", Value::from(10.65)),
                ("r200_kpc", Value::from(245.0)),
                ("sfr_msun_yr", Value::from(2.8)),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0928+4001_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(142.1602)),
                ("dec_deg", Value::from(40.0241)),
                ("redshift", Value::from(0.684)),
                ("z_abs", Value::from(0.2044)),
                ("log_n_hi", Value::from(16.45)),
                ("log_n_ovi", Value::from(14.58)),
                ("log_n_mgii", Value::from(13.12)),
                ("log_n_civ", Value::from(14.05)),
                ("instrument", Value::from("HST/COS G130M+G160M")),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0929+4006_G2")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(142.2120)),
                ("dec_deg", Value::from(40.0950)),
                ("redshift", Value::from(0.1632)),
                ("log_mstar", Value::from(10.32)),
                ("r200_kpc", Value::from(195.0)),
                ("sfr_msun_yr", Value::from(1.4)),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0929+4006_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(142.2215)),
                ("dec_deg", Value::from(40.1022)),
                ("redshift", Value::from(0.512)),
                ("z_abs", Value::from(0.1628)),
                ("log_n_hi", Value::from(15.22)),
                ("log_n_ovi", Value::from(14.41)),
                ("log_n_mgii", Value::from(12.48)),
                ("log_n_civ", Value::from(13.84)),
                ("instrument", Value::from("HST/COS G130M")),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0927+3958_G3")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(142.0880)),
                ("dec_deg", Value::from(39.9680)),
                ("redshift", Value::from(0.2478)),
                ("log_mstar", Value::from(11.02)),
                ("r200_kpc", Value::from(315.0)),
                ("sfr_msun_yr", Value::from(0.12)),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0927+3958_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(142.0992)),
                ("dec_deg", Value::from(39.9745)),
                ("redshift", Value::from(0.892)),
                ("z_abs", Value::from(0.2485)),
                ("log_n_hi", Value::from(14.18)),
                ("log_n_ovi", Value::from(13.62)),
                ("log_n_mgii", Value::from(12.05)),
                ("log_n_civ", Value::from(13.45)),
                ("instrument", Value::from("HST/COS G160M")),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0928+4012_G4")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(142.1380)),
                ("dec_deg", Value::from(40.1410)),
                ("redshift", Value::from(0.1845)),
                ("log_mstar", Value::from(10.48)),
                ("r200_kpc", Value::from(218.0)),
                ("sfr_msun_yr", Value::from(3.6)),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0928+4012_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(142.1422)),
                ("dec_deg", Value::from(40.1455)),
                ("redshift", Value::from(0.745)),
                ("z_abs", Value::from(0.1842)),
                ("log_n_hi", Value::from(17.15)),
                ("log_n_ovi", Value::from(14.79)),
                ("log_n_mgii", Value::from(13.54)),
                ("log_n_civ", Value::from(14.22)),
                ("instrument", Value::from("HST/COS G130M+G160M")),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0929+3954_G5")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(142.2410)),
                ("dec_deg", Value::from(39.9220)),
                ("redshift", Value::from(0.2210)),
                ("log_mstar", Value::from(9.95)),
                ("r200_kpc", Value::from(162.0)),
                ("sfr_msun_yr", Value::from(0.95)),
                ("survey", Value::from("COS-Halos")),
            ]),
            make_row(&[
                ("id", Value::from("J0929+3954_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(142.2535)),
                ("dec_deg", Value::from(39.9295)),
                ("redshift", Value::from(0.618)),
                ("z_abs", Value::from(0.2216)),
                ("log_n_hi", Value::from(14.90)),
                ("log_n_ovi", Value::from(14.12)),
                ("log_n_mgii", Value::from(12.22)),
                ("log_n_civ", Value::from(13.71)),
                ("instrument", Value::from("HST/COS G130M")),
                ("survey", Value::from("COS-Halos")),
            ]),
        ],
        "vizier_cgm_absorbers" => vec![
            make_row(&[
                ("id", Value::from("CUBS_J1419+5247_G1")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(214.8250)),
                ("dec_deg", Value::from(52.7830)),
                ("redshift", Value::from(0.4125)),
                ("log_mstar", Value::from(10.72)),
                ("r200_kpc", Value::from(230.0)),
                ("survey", Value::from("CUBS")),
            ]),
            make_row(&[
                ("id", Value::from("CUBS_J1419+5247_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(214.8325)),
                ("dec_deg", Value::from(52.7862)),
                ("redshift", Value::from(1.045)),
                ("z_abs", Value::from(0.4129)),
                ("log_n_hi", Value::from(17.85)),
                ("log_n_ovi", Value::from(14.64)),
                ("log_n_mgii", Value::from(13.42)),
                ("log_n_civ", Value::from(14.18)),
                ("instrument", Value::from("HST/COS + Magellan/MIKE")),
                ("survey", Value::from("CUBS")),
            ]),
            make_row(&[
                ("id", Value::from("CUBS_J1420+5251_G2")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(214.9010)),
                ("dec_deg", Value::from(52.8420)),
                ("redshift", Value::from(0.5620)),
                ("log_mstar", Value::from(10.18)),
                ("r200_kpc", Value::from(168.0)),
                ("survey", Value::from("CUBS")),
            ]),
            make_row(&[
                ("id", Value::from("CUBS_J1420+5251_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(214.9102)),
                ("dec_deg", Value::from(52.8468)),
                ("redshift", Value::from(1.210)),
                ("z_abs", Value::from(0.5614)),
                ("log_n_hi", Value::from(15.65)),
                ("log_n_ovi", Value::from(14.31)),
                ("log_n_mgii", Value::from(12.60)),
                ("log_n_civ", Value::from(13.92)),
                ("instrument", Value::from("HST/COS G160M")),
                ("survey", Value::from("CUBS")),
            ]),
            make_row(&[
                ("id", Value::from("COSD_J1418+5241_G3")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(214.7420)),
                ("dec_deg", Value::from(52.7120)),
                ("redshift", Value::from(0.0684)),
                ("log_mstar", Value::from(9.12)),
                ("r200_kpc", Value::from(112.0)),
                ("survey", Value::from("COS-Dwarfs")),
            ]),
            make_row(&[
                ("id", Value::from("COSD_J1418+5241_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(214.7565)),
                ("dec_deg", Value::from(52.7204)),
                ("redshift", Value::from(0.415)),
                ("z_abs", Value::from(0.0686)),
                ("log_n_hi", Value::from(15.40)),
                ("log_n_ovi", Value::from(13.85)),
                ("log_n_civ", Value::from(13.78)),
                ("instrument", Value::from("HST/COS G130M")),
                ("survey", Value::from("COS-Dwarfs")),
            ]),
        ],
        "mast_hst_cos_qso" | "mast" => vec![
            make_row(&[
                ("obs_id", Value::from("ld2q01010")),
                ("id", Value::from("PG1216+069")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(184.8372)),
                ("dec_deg", Value::from(12.4180)),
                ("redshift", Value::from(0.3313)),
                ("z_abs", Value::from(0.1236)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("COS/FUV")),
                ("filters", Value::from("G130M;G160M")),
                ("t_exptime", Value::from(14820.0)),
                ("log_n_hi", Value::from(19.32)),
                ("log_n_ovi", Value::from(14.48)),
            ]),
            make_row(&[
                ("obs_id", Value::from("lb4c05020")),
                ("id", Value::from("SDSS_J1220+1224_G1")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(184.8448)),
                ("dec_deg", Value::from(12.4235)),
                ("redshift", Value::from(0.1235)),
                ("log_mstar", Value::from(10.55)),
                ("r200_kpc", Value::from(225.0)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("ACS/WFC")),
                ("filters", Value::from("F814W")),
                ("t_exptime", Value::from(2400.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("lc8m02010")),
                ("id", Value::from("QSO_J1221+1230")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(185.1840)),
                ("dec_deg", Value::from(12.5020)),
                ("redshift", Value::from(0.578)),
                ("z_abs", Value::from(0.1912)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("COS/FUV")),
                ("filters", Value::from("G130M")),
                ("t_exptime", Value::from(8640.0)),
                ("log_n_hi", Value::from(15.88)),
                ("log_n_ovi", Value::from(14.34)),
            ]),
            make_row(&[
                ("obs_id", Value::from("lc8m02040")),
                ("id", Value::from("SDSS_J1221+1230_G2")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(185.1762)),
                ("dec_deg", Value::from(12.4958)),
                ("redshift", Value::from(0.1910)),
                ("log_mstar", Value::from(10.42)),
                ("r200_kpc", Value::from(210.0)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("WFC3/UVIS")),
                ("filters", Value::from("F606W")),
                ("t_exptime", Value::from(1850.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("le1x09010")),
                ("id", Value::from("3C273_FIELD_QSO")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(185.2910)),
                ("dec_deg", Value::from(12.2810)),
                ("redshift", Value::from(0.462)),
                ("z_abs", Value::from(0.1581)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("COS/FUV")),
                ("filters", Value::from("G130M;G160M")),
                ("t_exptime", Value::from(11200.0)),
                ("log_n_hi", Value::from(14.95)),
                ("log_n_ovi", Value::from(14.08)),
            ]),
            make_row(&[
                ("obs_id", Value::from("le1x09020")),
                ("id", Value::from("SDSS_J1221+1216_G3")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(185.2795)),
                ("dec_deg", Value::from(12.2735)),
                ("redshift", Value::from(0.1578)),
                ("log_mstar", Value::from(10.81)),
                ("r200_kpc", Value::from(265.0)),
                ("obs_collection", Value::from("HST")),
                ("instrument", Value::from("ACS/WFC")),
                ("filters", Value::from("F814W")),
                ("t_exptime", Value::from(2200.0)),
            ]),
        ],
        "jwst_nirspec_highz" => vec![
            make_row(&[
                ("obs_id", Value::from("jw01210-o001_nirspec")),
                ("id", Value::from("JADES-GS-z7-01")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(53.1624)),
                ("dec_deg", Value::from(-27.7912)),
                ("redshift", Value::from(7.243)),
                ("log_mstar", Value::from(8.85)),
                ("r200_kpc", Value::from(34.0)),
                ("instrument", Value::from("JWST/NIRSpec PRISM")),
                ("filters", Value::from("CLEAR/PRISM")),
                ("t_exptime", Value::from(28800.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("jw01210-o002_nirspec")),
                ("id", Value::from("JADES-GS-z5-14")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(53.1581)),
                ("dec_deg", Value::from(-27.7865)),
                ("redshift", Value::from(5.442)),
                ("log_mstar", Value::from(9.35)),
                ("r200_kpc", Value::from(52.0)),
                ("instrument", Value::from("JWST/NIRSpec G395M")),
                ("filters", Value::from("F290LP/G395M")),
                ("t_exptime", Value::from(14400.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("jw01210-o003_nirspec")),
                ("id", Value::from("JADES-GS-z3-22")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(53.1705)),
                ("dec_deg", Value::from(-27.7984)),
                ("redshift", Value::from(3.418)),
                ("log_mstar", Value::from(9.88)),
                ("r200_kpc", Value::from(86.0)),
                ("instrument", Value::from("JWST/NIRSpec G235M")),
                ("filters", Value::from("F170LP/G235M")),
                ("t_exptime", Value::from(10800.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("jw01210-o004_nirspec")),
                ("id", Value::from("JADES-GS-QSO-09")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(53.1731)),
                ("dec_deg", Value::from(-27.8002)),
                ("redshift", Value::from(4.120)),
                ("z_abs", Value::from(3.419)),
                ("log_n_hi", Value::from(20.45)),
                ("log_n_civ", Value::from(14.52)),
                ("instrument", Value::from("JWST/NIRSpec G395H")),
                ("filters", Value::from("F290LP/G395H")),
                ("t_exptime", Value::from(21600.0)),
            ]),
            make_row(&[
                ("obs_id", Value::from("jw01210-o005_nirspec")),
                ("id", Value::from("JADES-GS-z8-04")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(53.1492)),
                ("dec_deg", Value::from(-27.7819)),
                ("redshift", Value::from(8.485)),
                ("log_mstar", Value::from(8.62)),
                ("r200_kpc", Value::from(26.0)),
                ("instrument", Value::from("JWST/NIRSpec PRISM")),
                ("filters", Value::from("CLEAR/PRISM")),
                ("t_exptime", Value::from(32400.0)),
            ]),
        ],
        "gaia_dr3_reference" | "gaia" => vec![
            make_row(&[
                ("id", Value::from("Gaia_DR3_8129441029384")),
                ("otype", Value::from("STAR")),
                ("ra_deg", Value::from(142.1502)),
                ("dec_deg", Value::from(40.0185)),
                ("parallax", Value::from(2.418)),
                ("pmra", Value::from(-12.45)),
                ("pmdec", Value::from(-8.92)),
                ("phot_g_mean_mag", Value::from(11.84)),
                ("bp_rp", Value::from(0.76)),
            ]),
            make_row(&[
                ("id", Value::from("Gaia_DR3_8129441081920")),
                ("otype", Value::from("STAR")),
                ("ra_deg", Value::from(142.1645)),
                ("dec_deg", Value::from(40.0294)),
                ("parallax", Value::from(1.105)),
                ("pmra", Value::from(4.22)),
                ("pmdec", Value::from(-15.10)),
                ("phot_g_mean_mag", Value::from(13.12)),
                ("bp_rp", Value::from(1.04)),
            ]),
            make_row(&[
                ("id", Value::from("Gaia_DR3_8129441145024")),
                ("otype", Value::from("STAR")),
                ("ra_deg", Value::from(142.1421)),
                ("dec_deg", Value::from(40.0321)),
                ("parallax", Value::from(0.684)),
                ("pmra", Value::from(-6.18)),
                ("pmdec", Value::from(-3.44)),
                ("phot_g_mean_mag", Value::from(14.55)),
                ("bp_rp", Value::from(0.62)),
            ]),
            make_row(&[
                ("id", Value::from("Gaia_DR3_8129441209856")),
                ("otype", Value::from("STAR")),
                ("ra_deg", Value::from(142.1788)),
                ("dec_deg", Value::from(40.0089)),
                ("parallax", Value::from(3.842)),
                ("pmra", Value::from(-22.15)),
                ("pmdec", Value::from(7.30)),
                ("phot_g_mean_mag", Value::from(10.92)),
                ("bp_rp", Value::from(0.89)),
            ]),
            make_row(&[
                ("id", Value::from("Gaia_DR3_8129441278208")),
                ("otype", Value::from("STAR")),
                ("ra_deg", Value::from(142.1310)),
                ("dec_deg", Value::from(40.0112)),
                ("parallax", Value::from(0.412)),
                ("pmra", Value::from(-2.85)),
                ("pmdec", Value::from(-4.12)),
                ("phot_g_mean_mag", Value::from(15.38)),
                ("bp_rp", Value::from(1.28)),
            ]),
        ],
        _ => vec![
            make_row(&[
                ("id", Value::from("M87_NGC4486")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(187.7059)),
                ("dec_deg", Value::from(12.3911)),
                ("redshift", Value::from(0.00428)),
                ("log_mstar", Value::from(11.62)),
                ("r200_kpc", Value::from(1150.0)),
                ("survey", Value::from("NED")),
            ]),
            make_row(&[
                ("id", Value::from("NGC4478")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(187.5725)),
                ("dec_deg", Value::from(12.3286)),
                ("redshift", Value::from(0.00450)),
                ("log_mstar", Value::from(10.35)),
                ("r200_kpc", Value::from(210.0)),
                ("survey", Value::from("NED")),
            ]),
            make_row(&[
                ("id", Value::from("VIRGO_BG_QSO_1")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(187.7950)),
                ("dec_deg", Value::from(12.4610)),
                ("redshift", Value::from(0.482)),
                ("z_abs", Value::from(0.00442)),
                ("log_n_hi", Value::from(14.62)),
                ("log_n_ovi", Value::from(14.15)),
                ("instrument", Value::from("HST/COS G130M")),
                ("survey", Value::from("NED")),
            ]),
            make_row(&[
                ("id", Value::from("NGC4476")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(187.4962)),
                ("dec_deg", Value::from(12.3486)),
                ("redshift", Value::from(0.00656)),
                ("log_mstar", Value::from(10.12)),
                ("r200_kpc", Value::from(175.0)),
                ("survey", Value::from("NED")),
            ]),
            make_row(&[
                ("id", Value::from("VIRGO_BG_QSO_2")),
                ("otype", Value::from("QSO")),
                ("ra_deg", Value::from(187.6120)),
                ("dec_deg", Value::from(12.3712)),
                ("redshift", Value::from(0.715)),
                ("z_abs", Value::from(0.00462)),
                ("log_n_hi", Value::from(15.10)),
                ("log_n_ovi", Value::from(14.28)),
                ("instrument", Value::from("HST/COS G130M")),
                ("survey", Value::from("NED")),
            ]),
            make_row(&[
                ("id", Value::from("IC3443")),
                ("otype", Value::from("GALAXY")),
                ("ra_deg", Value::from(187.8124)),
                ("dec_deg", Value::from(12.3315)),
                ("redshift", Value::from(0.00560)),
                ("log_mstar", Value::from(9.45)),
                ("r200_kpc", Value::from(128.0)),
                ("survey", Value::from("NED")),
            ]),
        ],
    };

    // If caller requested a custom sky cone far from the mirror's default center, shift the
    // mirror coordinates smoothly onto the requested cone so sky-plot visuals remain coherent.
    if let (Some(req_ra), Some(req_dec)) = (center_ra_deg, center_dec_deg) {
        if req_ra.is_finite() && req_dec.is_finite() {
            if let Some(first) = rows.first() {
                if let (Some(f_ra), Some(f_dec)) = (
                    first.get("ra_deg").and_then(Value::as_f64),
                    first.get("dec_deg").and_then(Value::as_f64),
                ) {
                    let sep = angular_separation_arcsec(f_ra, f_dec, req_ra, req_dec);
                    if sep.is_finite() && sep > 3600.0 {
                        let dra = req_ra - f_ra;
                        let ddec = req_dec - f_dec;
                        for row in &mut rows {
                            if let Some(r) = row.get("ra_deg").and_then(Value::as_f64) {
                                let shifted_ra = (r + dra).rem_euclid(360.0);
                                row.insert(
                                    "ra_deg".to_string(),
                                    Value::from((shifted_ra * 1e6).round() / 1e6),
                                );
                            }
                            if let Some(d) = row.get("dec_deg").and_then(Value::as_f64) {
                                let shifted_dec = (d + ddec).clamp(-89.99, 89.99);
                                row.insert(
                                    "dec_deg".to_string(),
                                    Value::from((shifted_dec * 1e6).round() / 1e6),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    let columns = columns_from_rows(&rows);
    (columns, rows)
}

// ── Planck18 Angular-Diameter Distance & Galaxy-QSO Cross-Matcher ──────────

/// Great-circle angular separation $\theta$ in arcseconds via the Haversine formula.
pub fn angular_separation_arcsec(ra1_deg: f64, dec1_deg: f64, ra2_deg: f64, dec2_deg: f64) -> f64 {
    let ra1 = ra1_deg.to_radians();
    let dec1 = dec1_deg.to_radians();
    let ra2 = ra2_deg.to_radians();
    let dec2 = dec2_deg.to_radians();
    let d_ra = ra2 - ra1;
    let d_dec = dec2 - dec1;
    let sin_ddec = (0.5 * d_dec).sin();
    let sin_dra = (0.5 * d_ra).sin();
    let a = sin_ddec * sin_ddec + dec1.cos() * dec2.cos() * sin_dra * sin_dra;
    let theta_rad = 2.0 * a.clamp(0.0, 1.0).sqrt().asin();
    theta_rad * ARCSEC_PER_RAD
}

/// Compute proper transverse impact parameter $\rho = D_A(z)\,\theta$ in kpc under Planck18.
pub fn proper_impact_parameter_kpc(theta_arcsec: f64, redshift: f64) -> (f64, f64) {
    let da_mpc = planck18_angular_diameter_distance_mpc(redshift);
    let rho_kpc = (da_mpc * 1000.0) * (theta_arcsec / ARCSEC_PER_RAD);
    (da_mpc, rho_kpc)
}

/// Spectroscopic line-of-sight velocity offset $\Delta v = c (z_{\rm abs} - z_{\rm gal}) / (1 + z_{\rm gal})$ in km/s.
pub fn velocity_offset_kms(z_abs: f64, z_gal: f64) -> f64 {
    if !z_abs.is_finite() || !z_gal.is_finite() || 1.0 + z_gal <= 0.0 {
        return f64::NAN;
    }
    C_LIGHT_KMS * (z_abs - z_gal) / (1.0 + z_gal)
}

/// Estimate virial radius $R_{200}$ [kpc] from stellar mass $\log_{10}(M_\star / M_\odot)$ and $z$
/// using a smooth Moster+13-inspired SMHM scaling when `r200_kpc` is not explicitly provided.
pub fn estimate_r200_kpc(log_mstar: Option<f64>, redshift: f64) -> f64 {
    let lm = log_mstar
        .filter(|v| v.is_finite())
        .unwrap_or(10.5)
        .clamp(7.5, 12.2);
    // Approximate log10(M200 / Msun) from stellar mass around the knee log M* ~ 10.6 -> log M200 ~ 12.1
    let log_m200 = if lm <= 10.6 {
        12.1 + 0.52 * (lm - 10.6)
    } else {
        12.1 + 1.45 * (lm - 10.6)
    };
    let m200 = 10.0_f64.powf(log_m200);
    // Planck18 E(z)
    let z_safe = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    let rho_crit_z = crate::cosmology::planck18_rho_crit_msun_kpc3(z_safe);
    let r200_3 = (3.0 * m200) / (4.0 * std::f64::consts::PI * 200.0 * rho_crit_z);
    r200_3.cbrt().clamp(25.0, 2500.0)
}

fn median_f64(vals: &[f64]) -> Option<f64> {
    let n = vals.len();
    if n == 0 {
        return None;
    }
    let mut s = vals.to_vec();
    let mid = n / 2;
    let (lower, &mut hi, _) = s.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    if n % 2 == 1 {
        Some(hi)
    } else {
        let lo = lower
            .iter()
            .copied()
            .max_by(|a, b| a.total_cmp(b))
            .unwrap_or(hi);
        Some(0.5 * (lo + hi))
    }
}

/// Hard upper bounds on Galaxy-QSO cross-matching to prevent O(N*M) CPU/RAM DoS.
pub const MAX_CROSSMATCH_GALAXIES: usize = 1_000;
pub const MAX_CROSSMATCH_QSOS: usize = 1_000;
pub const MAX_CROSSMATCH_ROWS: usize = 2_000;
pub const MAX_CROSSMATCH_PAIRS: usize = 5_000;
pub const MAX_CROSSMATCH_RHO_KPC: f64 = 10_000.0;
pub const MAX_CROSSMATCH_DV_KMS: f64 = 10_000.0;

/// Cross-match foreground galaxies against background QSO sightlines using Planck18 cosmology.
///
/// Retains up to [`MAX_CROSSMATCH_PAIRS`] pairs with the globally smallest impact parameters
/// (`rho_kpc`) using a bounded max-heap so memory stays O(`MAX_CROSSMATCH_PAIRS`) even for dense
/// catalogs. When inputs or matched pairs exceed hard caps, `truncated` is set to `true` and
/// `total_matched_pairs` records the full count of matching pairs within the evaluated inputs.
pub fn crossmatch_galaxy_qso_pairs(
    galaxies: &[GalaxyTargetInput],
    qsos: &[QsoSightlineInput],
    max_rho_kpc: f64,
    max_dv_kms: f64,
    allow_associated: bool,
) -> GalaxyQsoCrossmatchResult {
    struct MaxRhoPair(GalaxyQsoPairMatch);
    impl PartialEq for MaxRhoPair {
        fn eq(&self, other: &Self) -> bool {
            self.0.rho_kpc.total_cmp(&other.0.rho_kpc) == std::cmp::Ordering::Equal
                && self.0.pair_id == other.0.pair_id
        }
    }
    impl Eq for MaxRhoPair {}
    impl PartialOrd for MaxRhoPair {
        fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
            Some(self.cmp(other))
        }
    }
    impl Ord for MaxRhoPair {
        fn cmp(&self, other: &Self) -> std::cmp::Ordering {
            self.0
                .rho_kpc
                .total_cmp(&other.0.rho_kpc)
                .then_with(|| self.0.pair_id.cmp(&other.0.pair_id))
        }
    }

    let rho_cap = if max_rho_kpc.is_finite() && max_rho_kpc > 0.0 {
        max_rho_kpc.min(MAX_CROSSMATCH_RHO_KPC)
    } else {
        300.0
    };
    let dv_cap = if max_dv_kms.is_finite() && max_dv_kms > 0.0 {
        max_dv_kms.min(MAX_CROSSMATCH_DV_KMS)
    } else {
        500.0
    };

    let bounded_galaxies = &galaxies[..galaxies.len().min(MAX_CROSSMATCH_GALAXIES)];
    let bounded_qsos = &qsos[..qsos.len().min(MAX_CROSSMATCH_QSOS)];
    let inputs_truncated =
        galaxies.len() > MAX_CROSSMATCH_GALAXIES || qsos.len() > MAX_CROSSMATCH_QSOS;

    // Precompute QSO trig quantities once (eliminates N_gal * N_qso redundant to_radians/cos calls)
    struct PreparedQso<'a> {
        qso: &'a QsoSightlineInput,
        ra_rad: f64,
        dec_rad: f64,
        cos_dec: f64,
        z_abs_valid: Option<f64>,
    }
    let prepared_qsos: Vec<PreparedQso<'_>> = bounded_qsos
        .iter()
        .filter(|q| {
            q.ra_deg.is_finite()
                && q.dec_deg.is_finite()
                && (-90.0..=90.0).contains(&q.dec_deg)
                && q.z_qso.is_finite()
        })
        .map(|q| {
            let dec_rad = q.dec_deg.to_radians();
            PreparedQso {
                qso: q,
                ra_rad: q.ra_deg.to_radians(),
                dec_rad,
                cos_dec: dec_rad.cos(),
                z_abs_valid: q.z_abs.filter(|z| z.is_finite() && *z > 0.0),
            }
        })
        .collect();

    let mut top_pairs: std::collections::BinaryHeap<MaxRhoPair> =
        std::collections::BinaryHeap::new();
    let mut total_matched_pairs: usize = 0;

    for gal in bounded_galaxies {
        if !gal.ra_deg.is_finite()
            || !gal.dec_deg.is_finite()
            || !(-90.0..=90.0).contains(&gal.dec_deg)
            || !gal.redshift.is_finite()
            || gal.redshift <= 1e-5
        {
            continue;
        }
        let r200 = gal
            .r200_kpc
            .filter(|r| r.is_finite() && *r > 1.0)
            .unwrap_or_else(|| estimate_r200_kpc(gal.log_mstar, gal.redshift));
        let inv_r200 = 1.0 / r200;
        // Hoist Planck18 angular diameter distance D_A(z) out of the inner QSO loop
        let da_mpc = planck18_angular_diameter_distance_mpc(gal.redshift);
        let da_kpc = da_mpc * 1000.0;
        if !da_kpc.is_finite() || da_kpc <= 0.0 {
            continue;
        }
        let max_ddec_rad = (rho_cap / da_kpc) + 1e-12;
        let gal_ra_rad = gal.ra_deg.to_radians();
        let gal_dec_rad = gal.dec_deg.to_radians();
        let cos_gal_dec = gal_dec_rad.cos();
        let vel_scale = C_LIGHT_KMS / (1.0 + gal.redshift);
        let min_qso_z = gal.redshift + 0.003;

        for pq in &prepared_qsos {
            let qso = pq.qso;
            // Background QSO check
            if !allow_associated && qso.z_qso <= min_qso_z {
                continue;
            }
            // Exact declination pre-filter: theta_rad >= |d_dec|, so pairs outside cannot pass rho_cap
            let d_dec = pq.dec_rad - gal_dec_rad;
            if d_dec.abs() > max_ddec_rad {
                continue;
            }

            let d_ra = pq.ra_rad - gal_ra_rad;
            let sin_ddec = (0.5 * d_dec).sin();
            let sin_dra = (0.5 * d_ra).sin();
            let a = (cos_gal_dec * pq.cos_dec * sin_dra).mul_add(sin_dra, sin_ddec * sin_ddec);
            let theta_rad = 2.0 * a.clamp(0.0, 1.0).sqrt().asin();
            let theta_arcsec = theta_rad * ARCSEC_PER_RAD;
            let rho_kpc = da_kpc * (theta_arcsec / ARCSEC_PER_RAD);
            if !rho_kpc.is_finite() || rho_kpc > rho_cap {
                continue;
            }

            let dv_kms = pq.z_abs_valid.map(|z_abs| (z_abs - gal.redshift) * vel_scale);

            if let Some(dv) = dv_kms {
                if dv.abs() > dv_cap {
                    continue;
                }
            }

            total_matched_pairs += 1;
            if top_pairs.len() >= MAX_CROSSMATCH_PAIRS {
                if let Some(worst) = top_pairs.peek() {
                    if rho_kpc.total_cmp(&worst.0.rho_kpc) == std::cmp::Ordering::Greater {
                        continue;
                    }
                }
            }

            let rho_over_r200 = rho_kpc * inv_r200;
            let regime_label = if rho_over_r200 <= 0.25 {
                "Inner CGM / Disk-Halo".to_string()
            } else if rho_over_r200 <= 0.65 {
                "Core CGM".to_string()
            } else if rho_over_r200 <= 1.0 {
                "Outer Virial CGM".to_string()
            } else {
                "Circum-Virial / IGM".to_string()
            };

            let candidate = MaxRhoPair(GalaxyQsoPairMatch {
                pair_id: format!("{}::{}", gal.id, qso.id),
                galaxy_id: gal.id.clone(),
                qso_id: qso.id.clone(),
                gal_ra_deg: gal.ra_deg,
                gal_dec_deg: gal.dec_deg,
                qso_ra_deg: qso.ra_deg,
                qso_dec_deg: qso.dec_deg,
                z_gal: gal.redshift,
                z_qso: qso.z_qso,
                z_abs: qso.z_abs,
                theta_arcsec,
                da_mpc,
                rho_kpc,
                r200_kpc: r200,
                rho_over_r200,
                dv_kms,
                log_mstar: gal.log_mstar,
                log_n_hi: qso.log_n_hi,
                log_n_ovi: qso.log_n_ovi,
                log_n_mgii: qso.log_n_mgii,
                log_n_civ: qso.log_n_civ,
                regime_label,
                instrument: qso.instrument.clone(),
            });

            if top_pairs.len() < MAX_CROSSMATCH_PAIRS {
                top_pairs.push(candidate);
            } else if let Some(worst) = top_pairs.peek() {
                if candidate < *worst {
                    top_pairs.pop();
                    top_pairs.push(candidate);
                }
            }
        }
    }

    let mut pairs: Vec<GalaxyQsoPairMatch> = top_pairs.into_iter().map(|p| p.0).collect();
    pairs.sort_by(|a, b| {
        a.rho_kpc
            .total_cmp(&b.rho_kpc)
            .then_with(|| a.pair_id.cmp(&b.pair_id))
    });

    // `pairs` is already sorted ascending by `rho_kpc` — compute median directly in O(1)
    let median_rho_kpc = if pairs.is_empty() {
        None
    } else {
        let mid = pairs.len() / 2;
        if pairs.len() % 2 == 1 {
            Some(pairs[mid].rho_kpc)
        } else {
            Some(0.5 * (pairs[mid - 1].rho_kpc + pairs[mid].rho_kpc))
        }
    };
    let mut r_norms = Vec::with_capacity(pairs.len());
    let mut abs_dvs = Vec::with_capacity(pairs.len());
    let mut inner_cgm_count = 0usize;
    for p in &pairs {
        r_norms.push(p.rho_over_r200);
        if let Some(dv) = p.dv_kms {
            abs_dvs.push(dv.abs());
        }
        if p.rho_over_r200 <= 1.0 {
            inner_cgm_count += 1;
        }
    }
    let truncated = inputs_truncated || total_matched_pairs > MAX_CROSSMATCH_PAIRS;

    GalaxyQsoCrossmatchResult {
        galaxy_count: bounded_galaxies.len(),
        qso_count: bounded_qsos.len(),
        pair_count: pairs.len(),
        total_matched_pairs,
        truncated,
        inner_cgm_count,
        median_rho_kpc,
        median_rho_over_r200: median_f64(&r_norms),
        median_abs_dv_kms: median_f64(&abs_dvs),
        max_rho_kpc: rho_cap,
        max_dv_kms: dv_cap,
        cosmology: "Planck18 (H0=67.4 km/s/Mpc, Om=0.315, OL=0.685)".to_string(),
        pairs,
    }
}

/// Extract galaxy and QSO lists automatically from a queried `TapTableResult` rows vector.
pub fn split_table_into_galaxies_and_qsos(
    rows: &[Map<String, Value>],
) -> (Vec<GalaxyTargetInput>, Vec<QsoSightlineInput>) {
    let mut galaxies = Vec::new();
    let mut qsos = Vec::new();

    for (idx, row) in rows.iter().enumerate() {
        let id = row
            .get("id")
            .or_else(|| row.get("main_id"))
            .or_else(|| row.get("prefname"))
            .or_else(|| row.get("target_name"))
            .or_else(|| row.get("Field"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("OBJ_{idx}"));

        let ra = row
            .get("ra_deg")
            .or_else(|| row.get("ra"))
            .or_else(|| row.get("RAJ2000"))
            .or_else(|| row.get("s_ra"))
            .and_then(Value::as_f64);
        let dec = row
            .get("dec_deg")
            .or_else(|| row.get("dec"))
            .or_else(|| row.get("DEJ2000"))
            .or_else(|| row.get("s_dec"))
            .and_then(Value::as_f64);
        let z = row
            .get("redshift")
            .or_else(|| row.get("z"))
            .or_else(|| row.get("zgal"))
            .or_else(|| row.get("rvz_redshift"))
            .and_then(Value::as_f64);

        let (Some(ra_deg), Some(dec_deg), Some(redshift)) = (ra, dec, z) else {
            continue;
        };

        let otype = row
            .get("otype")
            .or_else(|| row.get("pretype"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();

        let is_qso = otype.contains("QSO")
            || otype.contains("QUASAR")
            || id.to_ascii_uppercase().contains("QSO")
            || row.contains_key("z_abs");

        if is_qso {
            qsos.push(QsoSightlineInput {
                id,
                ra_deg,
                dec_deg,
                z_qso: redshift,
                z_abs: row.get("z_abs").or_else(|| row.get("zabs")).and_then(Value::as_f64),
                log_n_hi: row.get("log_n_hi").or_else(|| row.get("logNHI")).and_then(Value::as_f64),
                log_n_ovi: row.get("log_n_ovi").or_else(|| row.get("logNOVI")).and_then(Value::as_f64),
                log_n_mgii: row.get("log_n_mgii").and_then(Value::as_f64),
                log_n_civ: row.get("log_n_civ").and_then(Value::as_f64),
                instrument: row.get("instrument").or_else(|| row.get("instrument_name")).and_then(Value::as_str).map(str::to_string),
            });
        } else if !otype.contains("STAR") {
            galaxies.push(GalaxyTargetInput {
                id,
                ra_deg,
                dec_deg,
                redshift,
                log_mstar: row.get("log_mstar").or_else(|| row.get("logM*")).and_then(Value::as_f64),
                r200_kpc: row.get("r200_kpc").and_then(Value::as_f64),
                sfr_msun_yr: row.get("sfr_msun_yr").and_then(Value::as_f64),
                galaxy_type: if otype.is_empty() { None } else { Some(otype) },
            });
        }
    }

    (galaxies, qsos)
}

fn quote_csv_field(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Export a [`TapTableResult`] to RFC-4180 CSV text.
pub fn format_tap_table_csv(table: &TapTableResult) -> String {
    let mut out = String::new();
    let cols: Vec<&str> = table.columns.iter().map(|c| c.name.as_str()).collect();
    let quoted_hdrs: Vec<String> = cols.iter().map(|c| quote_csv_field(c)).collect();
    out.push_str(&quoted_hdrs.join(","));
    out.push('\n');
    for row in &table.rows {
        let cells: Vec<String> = cols
            .iter()
            .map(|c| match row.get(*c) {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(s)) => quote_csv_field(s),
                Some(v) => v.to_string(),
            })
            .collect();
        out.push_str(&cells.join(","));
        out.push('\n');
    }
    out
}

/// Export a [`TapTableResult`] to standards-compliant IVOA VOTable XML.
pub fn format_tap_table_votable(table: &TapTableResult) -> String {
    let doc = build_dynamic_catalog_votable(&table.title, &table.citation, &table.rows);
    write_votable_xml(&doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn c5_tap_endpoint_allowlist_blocks_ssrf_and_invalid_schemes() {
        for p in builtin_tap_providers() {
            assert!(
                validate_tap_endpoint_url(&p.tap_sync_url).is_ok(),
                "Built-in provider '{}' URL failed allowlist",
                p.id
            );
        }

        let blocked = [
            "",
            "http://simbad.cds.unistra.fr/simbad/sim-tap/sync", // non-HTTPS
            "https://simbad.u-strasbg.fr/simbad/sim-tap/sync",  // legacy redirect host
            "https://vizier.cds.unistra.fr/tap-bin/tap/sync",   // stale 404 host
            "file:///etc/passwd",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.1/tap/sync",
            "https://127.0.0.1:8888/tap/sync",
            "https://evil.example/tap/sync",
            "https://simbad.cds.unistra.fr.evil.com/tap/sync",
            "https://user:pass@simbad.cds.unistra.fr/simbad/sim-tap/sync",
            "https://mast.stsci.edu:8443/vo-tap/api/v0.1/caom/sync",
            "https://ned.ipac.caltech.edu/tap/../../etc/passwd",
            "https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync?query=1",
        ];
        for url in blocked {
            assert!(
                validate_tap_endpoint_url(url).is_err(),
                "Expected TAP URL '{url}' to be rejected"
            );
        }
    }

    #[test]
    fn adql_sanitizer_accepts_readonly_and_blocks_injection() {
        let valid = "SELECT TOP 50 main_id, ra, dec FROM basic WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 142.15, 40.02, 0.25))";
        assert!(sanitize_adql_query(valid).is_ok());

        // Keyword inside a string literal should be allowed
        let literal_ok = "SELECT TOP 10 main_id FROM basic WHERE main_id = 'DROP-TEST'";
        assert!(sanitize_adql_query(literal_ok).is_ok());

        let malicious = [
            "",
            "DROP TABLE basic",
            "DELETE FROM basic WHERE 1=1",
            "INSERT INTO basic VALUES (1,2)",
            "UPDATE basic SET ra=0",
            "SELECT * FROM basic; DROP TABLE basic",
            "SELECT * FROM basic -- comment bypass",
            "SELECT * FROM basic /* comment */",
            "SELECT * FROM basic UNION SELECT * FROM pg_sleep(5)",
            "COPY basic TO '/tmp/out'",
            "ALTER TABLE basic ADD COLUMN x INT",
            "CREATE TABLE evil (id INT)",
            "SELECT 'unterminated FROM basic",
        ];
        for bad in malicious {
            assert!(
                sanitize_adql_query(bad).is_err(),
                "Expected malicious ADQL '{bad}' to be blocked"
            );
        }
    }

    #[test]
    fn planck18_angular_diameter_distance_and_impact_parameter_accuracy() {
        // Reference Planck18 (H0=67.36, Om=0.3153, OL=0.6847) flat-LCDM values:
        // z=0.20: D_A ≈ 705.7 Mpc (3.421 kpc/arcsec)
        // z=0.50: D_A ≈ 1304.2 Mpc (6.323 kpc/arcsec)
        // z=1.00: D_A ≈ 1701.3 Mpc (8.248 kpc/arcsec)
        let checks = [
            (0.20, 705.7),
            (0.50, 1304.2),
            (1.00, 1701.3),
        ];
        for (z, expected_da_mpc) in checks {
            let (da_mpc, rho_10arcsec) = proper_impact_parameter_kpc(10.0, z);
            let rel_err = (da_mpc - expected_da_mpc).abs() / expected_da_mpc;
            assert!(
                rel_err < 0.005,
                "z={z}: D_A={da_mpc:.2} Mpc vs expected {expected_da_mpc:.2} Mpc (rel_err={rel_err:.4})"
            );
            let expected_rho = (expected_da_mpc * 1000.0) * (10.0 / ARCSEC_PER_RAD);
            let rho_err = (rho_10arcsec - expected_rho).abs() / expected_rho;
            assert!(rho_err < 0.005);
        }
    }

    #[test]
    fn votable_xml_and_csv_parsers_work_accurately() {
        let csv = "# TAP export\nid,ra_deg,dec_deg,redshift\n\"QSO, 1\",142.16,40.02,0.684\nGAL_1,142.15,40.02,0.204\n";
        let (cols, rows) = parse_tap_response_body(csv, 100).unwrap();
        assert_eq!(cols.len(), 4);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], Value::from("QSO, 1"));
        assert!((rows[0]["redshift"].as_f64().unwrap() - 0.684).abs() < 1e-9);

        let votable = r#"<?xml version="1.0" encoding="UTF-8"?>
<VOTABLE version="1.4" xmlns="http://www.ivoa.net/xml/VOTable/v1.3">
  <RESOURCE name="SIMBAD">
    <TABLE ID="simbad_cone" name="SIMBAD Cone">
      <FIELD name="main_id" datatype="char" arraysize="*" ucd="meta.id;meta.main"/>
      <FIELD name="ra" datatype="double" unit="deg" ucd="pos.eq.ra;meta.main"/>
      <FIELD name="dec" datatype="double" unit="deg" ucd="pos.eq.dec;meta.main"/>
      <FIELD name="rvz_redshift" datatype="double" ucd="src.redshift"/>
      <DATA><TABLEDATA>
        <TR><TD>M87</TD><TD>187.7059</TD><TD>12.3911</TD><TD>0.00428</TD></TR>
        <TR><TD>3C273</TD><TD>187.2779</TD><TD>2.0524</TD><TD>0.1583</TD></TR>
      </TABLEDATA></DATA>
    </TABLE>
  </RESOURCE>
</VOTABLE>"#;
        let (vcols, vrows) = parse_tap_response_body(votable, 100).unwrap();
        assert_eq!(vcols.len(), 4);
        assert_eq!(vrows.len(), 2);
        assert_eq!(vrows[0]["main_id"], Value::from("M87"));
        assert!((vrows[1]["rvz_redshift"].as_f64().unwrap() - 0.1583).abs() < 1e-6);
    }

    #[test]
    fn galaxy_qso_pair_crossmatcher_computes_rho_and_dv() {
        let (_, mirror_rows) = offline_mirror_rows("vizier", Some("cos_halos_pairs"), None, None);
        let (gals, qsos) = split_table_into_galaxies_and_qsos(&mirror_rows);
        assert_eq!(gals.len(), 5);
        assert_eq!(qsos.len(), 5);

        let xm = crossmatch_galaxy_qso_pairs(&gals, &qsos, 300.0, 500.0, false);
        assert!(xm.pair_count >= 5);
        assert!(xm.inner_cgm_count >= 4);
        for pair in &xm.pairs {
            assert!(pair.rho_kpc > 0.0 && pair.rho_kpc <= 300.0);
            assert!(pair.rho_over_r200 > 0.0);
            assert!(pair.z_qso > pair.z_gal);
            if let Some(dv) = pair.dv_kms {
                assert!(dv.abs() <= 500.0);
            }
        }

        // Exact analytical check on velocity offset: z_gal=0.2, z_abs=0.2004 -> dv = c*0.0004/1.2 ≈ 99.93 km/s
        let dv = velocity_offset_kms(0.2004, 0.2000);
        assert!((dv - 99.9308).abs() < 0.05);
    }

    #[test]
    fn estimate_r200_kpc_guards_non_finite_log_mstar_and_redshift() {
        let fiducial = estimate_r200_kpc(None, 0.0);
        assert!(fiducial.is_finite() && (25.0..=2500.0).contains(&fiducial));

        for bad_lm in [Some(f64::NAN), Some(f64::INFINITY), Some(f64::NEG_INFINITY)] {
            let r = estimate_r200_kpc(bad_lm, 0.0);
            assert!(
                (r - fiducial).abs() < 1e-12,
                "non-finite log_mstar {:?} should fall back to default 10.5 -> {}, got {}",
                bad_lm,
                fiducial,
                r
            );
        }

        for bad_z in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let r = estimate_r200_kpc(Some(10.5), bad_z);
            assert!(
                (r - fiducial).abs() < 1e-12,
                "non-finite redshift {:?} should fall back to z=0 -> {}, got {}",
                bad_z,
                fiducial,
                r
            );
        }
    }

    #[test]
    fn cds_simbad_vizier_endpoints_and_quoted_logm_adql_are_valid() {
        let simbad = find_tap_provider("simbad").unwrap();
        assert_eq!(simbad.host, "simbad.cds.unistra.fr");
        assert_eq!(
            simbad.tap_sync_url,
            "https://simbad.cds.unistra.fr/simbad/sim-tap/sync"
        );

        let vizier = find_tap_provider("vizier").unwrap();
        assert_eq!(vizier.host, "tapvizier.cds.unistra.fr");
        assert_eq!(
            vizier.tap_sync_url,
            "https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync"
        );
        assert!(vizier.default_columns.iter().any(|c| c == "\"logM*\""));

        let preset = find_tap_preset("cos_halos_pairs").unwrap();
        assert!(preset.adql.contains("\"logM*\""));
        assert!(!preset.adql.contains(", logM* "));

        let cone = build_cone_search_adql(&vizier, None, 142.154, 40.021, 15.0, 50).unwrap();
        assert!(cone.contains("\"logM*\""));
    }

    #[test]
    fn parse_tap_response_body_rejects_html_and_votable_query_status_error() {
        let html = "<!DOCTYPE html><html><head><title>503 Maintenance</title></head><body>Busy</body></html>";
        let err = parse_tap_response_body(html, 100).expect_err("HTML must be rejected");
        assert!(err.contains("HTML"), "unexpected error: {err}");

        let html_no_doctype = "<html><body>Gateway Timeout</body></html>";
        assert!(parse_tap_response_body(html_no_doctype, 100).is_err());
        assert!(parse_tap_csv(html_no_doctype, 100).is_err());

        let vot_err = r#"<?xml version="1.0" encoding="UTF-8"?>
<VOTABLE version="1.3">
  <RESOURCE type="results">
    <INFO name="QUERY_STATUS" value="ERROR">Syntax error near token logM*</INFO>
  </RESOURCE>
</VOTABLE>"#;
        let err = parse_tap_response_body(vot_err, 100)
            .expect_err("VOTable QUERY_STATUS=ERROR must be rejected");
        assert!(
            err.contains("QUERY_STATUS=ERROR") && err.contains("Syntax error near token logM*"),
            "unexpected error: {err}"
        );

        // Also catch reversed attribute order and self-closing INFO
        let vot_err_rev = r#"<VOTABLE version="1.3"><RESOURCE><INFO value='ERROR' name='QUERY_STATUS'/></RESOURCE></VOTABLE>"#;
        assert!(parse_tap_response_body(vot_err_rev, 100).is_err());
    }

    #[test]
    fn wave111d_tap_archive_golden_parity() {
        // 1. parse_tap_csv parity on both unquoted fast-path and quoted RFC-4180 lines
        let csv = "id,ra,dec,z,label\n\
                   G1,150.10,2.20,0.25,spiral\n\
                   \"G2\",150.12,2.21,0.26,\"edge-on, \"\"bright\"\"\"\n\
                   G3,150.15,2.25,null,elliptical\n";
        let (cols, rows) = parse_tap_csv(csv, 100).expect("parse_tap_csv");
        assert_eq!(cols.len(), 5);
        assert_eq!(cols[0].dtype, "char");
        assert_eq!(cols[1].dtype, "double");
        assert_eq!(cols[2].dtype, "double");
        assert_eq!(cols[3].dtype, "double");
        assert_eq!(cols[4].dtype, "char");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1].get("label").and_then(Value::as_str), Some("edge-on, \"bright\""));
        assert!(rows[2].get("z").is_some_and(Value::is_null));

        // 2. crossmatch_galaxy_qso_pairs parity against direct angular_separation + proper_impact_parameter
        let galaxies = vec![
            GalaxyTargetInput {
                id: "GAL-A".into(),
                ra_deg: 150.000,
                dec_deg: 2.000,
                redshift: 0.20,
                log_mstar: Some(10.5),
                r200_kpc: Some(210.0),
                sfr_msun_yr: None,
                galaxy_type: None,
            },
            GalaxyTargetInput {
                id: "GAL-B".into(),
                ra_deg: 150.050,
                dec_deg: 2.040,
                redshift: 0.35,
                log_mstar: Some(10.8),
                r200_kpc: None,
                sfr_msun_yr: None,
                galaxy_type: None,
            },
        ];
        let qsos = vec![
            QsoSightlineInput {
                id: "QSO-1".into(),
                ra_deg: 150.010,
                dec_deg: 2.008,
                z_qso: 0.90,
                z_abs: Some(0.2004),
                log_n_hi: Some(16.2),
                log_n_ovi: Some(14.5),
                log_n_mgii: None,
                log_n_civ: None,
                instrument: Some("HST-COS".into()),
            },
            QsoSightlineInput {
                id: "QSO-2".into(),
                ra_deg: 150.055,
                dec_deg: 2.046,
                z_qso: 1.25,
                z_abs: Some(0.3502),
                log_n_hi: Some(15.8),
                log_n_ovi: None,
                log_n_mgii: Some(13.1),
                log_n_civ: None,
                instrument: Some("Keck-HIRES".into()),
            },
            QsoSightlineInput {
                id: "QSO-FAR".into(),
                ra_deg: 180.000,
                dec_deg: 45.000,
                z_qso: 1.50,
                z_abs: None,
                log_n_hi: None,
                log_n_ovi: None,
                log_n_mgii: None,
                log_n_civ: None,
                instrument: None,
            },
        ];

        let res = crossmatch_galaxy_qso_pairs(&galaxies, &qsos, 300.0, 500.0, false);
        assert_eq!(res.pair_count, 2);
        for p in &res.pairs {
            let ref_theta = angular_separation_arcsec(
                p.gal_ra_deg,
                p.gal_dec_deg,
                p.qso_ra_deg,
                p.qso_dec_deg,
            );
            let (ref_da, ref_rho) = proper_impact_parameter_kpc(ref_theta, p.z_gal);
            assert!((p.theta_arcsec - ref_theta).abs() < 1e-11);
            assert!((p.da_mpc - ref_da).abs() < 1e-12);
            assert!((p.rho_kpc - ref_rho).abs() < 1e-11);
            if let (Some(dv), Some(z_abs)) = (p.dv_kms, p.z_abs) {
                let ref_dv = velocity_offset_kms(z_abs, p.z_gal);
                assert!((dv - ref_dv).abs() < 1e-10);
            }
        }
        // Median parity on even & odd lengths
        assert_eq!(median_f64(&[9.0, 1.0, 5.0, 3.0]), Some(4.0));
        assert_eq!(median_f64(&[9.0, 1.0, 5.0, 3.0, 7.0]), Some(5.0));
    }

    #[test]
    fn r8_tap_url_adql_and_ident_hardening() {
        for bad_url in [
            "https://simbad.cds.unistra.fr/simbad/sim-tap/%2fetc",
            "https://simbad.cds.unistra.fr/simbad/%5cbad",
            "https://simbad.cds.unistra.fr/simbad/%00sync",
            "https://simbad.cds.unistra.fr/simbad/sync\u{00a0}",
            "https://simbad.cds.unistra.fr/simbad/sync\u{0085}",
        ] {
            assert!(
                validate_tap_endpoint_url(bad_url).is_err(),
                "Expected URL '{bad_url:?}' to be rejected"
            );
        }

        // Backslash-quote parser differential, unterminated double quote, and DEL control char
        for bad_adql in [
            "SELECT * FROM basic WHERE a = 'x\\' AND b = ' INSERT INTO t VALUES (1) '",
            "SELECT \"unterminated FROM basic",
            "SELECT * FROM basic\x7f",
        ] {
            assert!(
                sanitize_adql_query(bad_adql).is_err(),
                "Expected ADQL '{bad_adql:?}' to be rejected"
            );
        }
        assert!(sanitize_adql_query("SELECT \"logM*\" FROM \"J/ApJ/777/59/table1\"").is_ok());

        // Malicious default_columns and unquoted operators in table_override must fail
        let mut custom = find_tap_provider("simbad").unwrap();
        custom.default_columns = vec!["ra + 1".into()];
        assert!(build_cone_search_adql(&custom, None, 10.0, 10.0, 5.0, 10).is_err());
        let simbad = find_tap_provider("simbad").unwrap();
        assert!(build_cone_search_adql(&simbad, Some("basic/other"), 10.0, 10.0, 5.0, 10).is_err());
        assert!(build_cone_search_adql(&simbad, Some("\"\""), 10.0, 10.0, 5.0, 10).is_err());
    }

    #[test]
    fn r8_tap_parser_bounds_non_finite_csv_and_info_attr_boundaries() {
        // Non-finite float sentinels become Null and preserve numeric dtype
        let csv = "id,ra,dec,z\nG1,10.0,20.0,inf\nG2,11.0,21.0,-Infinity\nG3,12.0,22.0,0.2\n";
        let (cols, rows) = parse_tap_csv(csv, 100).expect("csv with inf sentinels");
        assert_eq!(cols[3].dtype, "double");
        assert!(rows[0]["z"].is_null());
        assert!(rows[1]["z"].is_null());
        assert_eq!(rows[2]["z"].as_f64(), Some(0.2));

        // Unterminated quote, excessive columns, and oversized payload return honest errors
        assert!(parse_tap_csv("id,ra\n\"unterminated,10.0\n", 10).is_err());
        let wide_hdr = (0..=MAX_TAP_COLUMNS)
            .map(|i| format!("c{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert!(parse_tap_csv(&format!("{wide_hdr}\n"), 10).is_err());
        let huge = "a".repeat(MAX_TAP_RESPONSE_BYTES + 1);
        assert!(parse_tap_response_body(&huge, 10).is_err());

        // <INFO> with spaces around '=' and XML entities reported; spoofed attribute ignored
        let vot_err = r#"<VOTABLE version="1.4"><RESOURCE><INFO name = "QUERY_STATUS" value = "ERROR">bad &lt;col&gt;</INFO></RESOURCE></VOTABLE>"#;
        let err = parse_tap_response_body(vot_err, 10).unwrap_err();
        assert!(err.contains("bad <col>"), "unexpected err: {err}");

        let vot_ok = r#"<VOTABLE version="1.4"><RESOURCE><INFO othername="QUERY_STATUS" desc="value='ERROR'" name="OK" value="OK"/><TABLE><FIELD name="x" datatype="double"/><DATA><TABLEDATA><TR><TD>1.5</TD></TR></TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>"#;
        let (_, ok_rows) = parse_tap_response_body(vot_ok, 10).expect("spoofed INFO must not fail");
        assert_eq!(ok_rows.len(), 1);

        // RFC-4180 CSV exporter quotes CR and special headers
        let mut row = Map::new();
        row.insert("a,b".into(), Value::from("line1\rline2"));
        let tbl = TapTableResult {
            query_id: "q".into(),
            provider_id: "simbad".into(),
            provider_name: "SIMBAD".into(),
            preset_id: None,
            title: "T".into(),
            adql: "SELECT a FROM b".into(),
            source_mode: "offline_mirror".into(),
            cache_hit: false,
            cache_key: "k".into(),
            columns: vec![TapColumnMeta {
                name: "a,b".into(),
                dtype: "char".into(),
                unit: None,
                ucd: None,
            }],
            rows: vec![row],
            row_count: 1,
            citation: "c".into(),
            bibcode: "b".into(),
            bibtex: "bx".into(),
            notice: None,
            elapsed_ms: 0.0,
        };
        let exported = format_tap_table_csv(&tbl);
        assert_eq!(exported, "\"a,b\"\n\"line1\rline2\"\n");
    }

    #[test]
    fn r8_tap_geometry_guards_degenerate_redshift_and_declination() {
        assert!(velocity_offset_kms(0.2, -1.0).is_nan());
        assert!(velocity_offset_kms(f64::NAN, 0.2).is_nan());
        assert!(velocity_offset_kms(0.2, -1.5).is_nan());

        // NaN/Inf center coords leave mirror rows finite and unshifted
        let (_, base_rows) = offline_mirror_rows("vizier", Some("cos_halos_pairs"), None, None);
        let (_, nan_rows) = offline_mirror_rows("vizier", Some("cos_halos_pairs"), Some(f64::NAN), Some(f64::INFINITY));
        assert_eq!(base_rows[0]["ra_deg"], nan_rows[0]["ra_deg"]);

        // Invalid declinations outside [-90, 90] are skipped cleanly
        let gals = vec![GalaxyTargetInput {
            id: "BAD_DEC".into(),
            ra_deg: 10.0,
            dec_deg: 95.0,
            redshift: 0.2,
            log_mstar: Some(10.5),
            r200_kpc: Some(200.0),
            sfr_msun_yr: None,
            galaxy_type: None,
        }];
        let qsos = vec![QsoSightlineInput {
            id: "Q1".into(),
            ra_deg: 10.0,
            dec_deg: 89.0,
            z_qso: 0.8,
            z_abs: None,
            log_n_hi: None,
            log_n_ovi: None,
            log_n_mgii: None,
            log_n_civ: None,
            instrument: None,
        }];
        assert_eq!(crossmatch_galaxy_qso_pairs(&gals, &qsos, 500.0, 500.0, false).pair_count, 0);
    }
}
