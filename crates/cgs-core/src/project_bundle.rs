//! Wave 60C (Issue #258) — Studio Project Bundler (`.cgsproj.json`), Deterministic
//! Integrity Fingerprinting, Compact Shareable Deep-Link URLs, Starter Templates,
//! and JOSS / ApJ Reproducibility Citation Generator.
//!
//! 100% pure Rust (zero external C/Python dependencies).

use crate::{derived_cache::sha256_hex, ENGINE_VERSION};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// Current `.cgsproj.json` schema version.
pub const PROJECT_BUNDLE_SCHEMA_VERSION: &str = "1.0";

/// Allowed UI modes.
pub const VALID_UI_MODES: &[&str] = &["explorer", "research"];

/// Allowed visual themes.
pub const VALID_THEMES: &[&str] = &["dark", "light"];

/// Allowed 3D volume color palettes.
pub const VALID_PALETTES: &[&str] = &[
    "inferno",
    "viridis",
    "plasma",
    "magma",
    "cividis",
    "tng_dusk",
    "ice",
    "coolwarm",
    "grayscale",
];

/// Allowed transfer-function / image stretch modes.
pub const VALID_STRETCHES: &[&str] = &["log", "asinh", "sqrt", "linear", "zscale"];

/// Allowed 3D volume layers (Research FieldIds + Explorer plain-English layers).
pub const VALID_LAYERS: &[&str] = &[
    "nH",
    "T",
    "Z",
    "Pth",
    "K",
    "EM",
    "tcool",
    "Mach",
    "HI",
    "MgII",
    "CIV",
    "OVI",
    "NeVIII",
    "OVII",
    "OVIII",
    "density",
    "temperature",
    "starlight",
    "metals",
    "velocity",
    "magnetic",
];

/// Active dataset specification within a `.cgsproj.json` project bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectDatasetSpec {
    #[serde(default = "default_dataset_id")]
    pub id: String,
    #[serde(default = "default_sim_code")]
    pub simulation_code: String,
    #[serde(default = "default_halo_id")]
    pub halo_id: String,
    #[serde(default)]
    pub redshift: f64,
}

fn default_dataset_id() -> String {
    "cgm-488530".to_string()
}

fn default_sim_code() -> String {
    "IllustrisTNG / TNG50-1".to_string()
}

fn default_halo_id() -> String {
    "Subhalo 488530".to_string()
}

impl Default for ProjectDatasetSpec {
    fn default() -> Self {
        Self {
            id: default_dataset_id(),
            simulation_code: default_sim_code(),
            halo_id: default_halo_id(),
            redshift: 0.0,
        }
    }
}

/// 3D viewport & volume rendering configuration within a `.cgsproj.json` project bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectViewportSpec {
    #[serde(default = "default_layer")]
    pub layer: String,
    #[serde(default = "default_palette")]
    pub palette: String,
    #[serde(default = "default_stretch")]
    pub stretch: String,
    #[serde(default = "default_azimuth_deg")]
    pub azimuth_deg: f64,
    #[serde(default = "default_elevation_deg")]
    pub elevation_deg: f64,
    #[serde(default = "default_zoom_kpc")]
    pub zoom_kpc: f64,
    #[serde(default)]
    pub adaptive_svo_enabled: bool,
}

fn default_layer() -> String {
    "OVI".to_string()
}

fn default_palette() -> String {
    "inferno".to_string()
}

fn default_stretch() -> String {
    "log".to_string()
}

fn default_azimuth_deg() -> f64 {
    38.0
}

fn default_elevation_deg() -> f64 {
    24.0
}

fn default_zoom_kpc() -> f64 {
    246.0
}

impl Default for ProjectViewportSpec {
    fn default() -> Self {
        Self {
            layer: default_layer(),
            palette: default_palette(),
            stretch: default_stretch(),
            azimuth_deg: default_azimuth_deg(),
            elevation_deg: default_elevation_deg(),
            zoom_kpc: default_zoom_kpc(),
            adaptive_svo_enabled: false,
        }
    }
}

/// Sightline spectroscopy configuration within a `.cgsproj.json` project bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectSightlineSpec {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_impact_kpc")]
    pub impact_kpc: f64,
    #[serde(default = "default_angle_deg")]
    pub angle_deg: f64,
    #[serde(default = "default_ions")]
    pub ions: Vec<String>,
}

fn default_true() -> bool {
    true
}

fn default_impact_kpc() -> f64 {
    50.0
}

fn default_angle_deg() -> f64 {
    38.0
}

fn default_ions() -> Vec<String> {
    vec!["HI".to_string(), "MgII".to_string(), "OVI".to_string()]
}

impl Default for ProjectSightlineSpec {
    fn default() -> Self {
        Self {
            enabled: true,
            impact_kpc: default_impact_kpc(),
            angle_deg: default_angle_deg(),
            ions: default_ions(),
        }
    }
}

/// Optional active science lab modal & preset state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectActiveLabSpec {
    pub lab_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
}

/// Versioned `.cgsproj.json` Studio Project Bundle (Schema v1.0).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CgsProjectBundle {
    #[serde(default = "default_schema_version")]
    pub schema_version: String,
    #[serde(default = "default_app_version")]
    pub app_version: String,
    #[serde(default = "default_title")]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_created_utc")]
    pub created_utc: String,
    #[serde(default = "default_ui_mode")]
    pub ui_mode: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub dataset: ProjectDatasetSpec,
    #[serde(default)]
    pub viewport: ProjectViewportSpec,
    #[serde(default)]
    pub sightline: ProjectSightlineSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_lab: Option<ProjectActiveLabSpec>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub fingerprint: String,
}

fn default_schema_version() -> String {
    PROJECT_BUNDLE_SCHEMA_VERSION.to_string()
}

fn default_app_version() -> String {
    ENGINE_VERSION.to_string()
}

fn default_title() -> String {
    "Untitled Cosmic Gas Studio Project".to_string()
}

fn default_created_utc() -> String {
    "2026-01-01T00:00:00Z".to_string()
}

fn default_ui_mode() -> String {
    "research".to_string()
}

fn default_theme() -> String {
    "dark".to_string()
}

impl Default for CgsProjectBundle {
    fn default() -> Self {
        let mut b = Self {
            schema_version: default_schema_version(),
            app_version: default_app_version(),
            title: default_title(),
            author: String::new(),
            notes: String::new(),
            created_utc: default_created_utc(),
            ui_mode: default_ui_mode(),
            theme: default_theme(),
            dataset: ProjectDatasetSpec::default(),
            viewport: ProjectViewportSpec::default(),
            sightline: ProjectSightlineSpec::default(),
            active_lab: None,
            tags: Vec::new(),
            fingerprint: String::new(),
        };
        b.fingerprint = compute_bundle_fingerprint(&b);
        b
    }
}

/// Parsed compact deep-link query parameters.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DeepLinkParams {
    pub mode: Option<String>,
    pub theme: Option<String>,
    pub layer: Option<String>,
    pub palette: Option<String>,
    pub dataset: Option<String>,
    pub lab: Option<String>,
    pub preset: Option<String>,
}

/// Citation & reproducibility output generated for a project bundle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectReproducibilityCard {
    pub fingerprint: String,
    pub short_fnv1a: String,
    pub methods_text: String,
    pub bibtex: String,
    pub markdown: String,
    pub suite_citation_key: String,
}

/// Validation & normalization report returned by [`validate_and_normalize_bundle`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectValidationReport {
    pub valid: bool,
    pub schema_compatible: bool,
    pub fingerprint_verified: bool,
    pub fingerprint_status: String,
    pub tamper_detected: bool,
    pub computed_fingerprint: String,
    pub short_fnv1a: String,
    pub deep_link_query: String,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub normalized: CgsProjectBundle,
    pub reproducibility: ProjectReproducibilityCard,
}

/// Curated reproducible starter project template entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectTemplateEntry {
    pub template_id: String,
    pub name: String,
    pub category: String,
    pub scale_badge: String,
    pub summary: String,
    pub deep_link_query: String,
    pub bundle: CgsProjectBundle,
}

/// Deterministic 64-bit FNV-1a hex digest (`16` lowercase hex characters).
pub fn fnv1a_64_hex(bytes: &[u8]) -> String {
    const FNV_OFFSET_BASIS: u64 = 0xcbf29ce484222325;
    const FNV_PRIME: u64 = 0x00000100000001b3;
    let mut hash = FNV_OFFSET_BASIS;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:016x}")
}

fn push_len_prefixed(buf: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    buf.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    buf.extend_from_slice(bytes);
}

fn canonical_float_str(v: f64) -> String {
    if !v.is_finite() {
        return "0.000000".to_string();
    }
    let clean = if v == 0.0 { 0.0 } else { v };
    format!("{clean:.6}")
}

/// Build the canonical byte representation of a bundle's semantic fields
/// (excluding the `fingerprint` field itself) for deterministic hashing.
fn canonical_semantic_bytes(bundle: &CgsProjectBundle) -> Vec<u8> {
    let mut buf = Vec::with_capacity(512);
    buf.extend_from_slice(b"cgsproj-canonical-v1\0");
    push_len_prefixed(&mut buf, bundle.schema_version.trim());
    push_len_prefixed(&mut buf, bundle.app_version.trim());
    push_len_prefixed(&mut buf, bundle.title.trim());
    push_len_prefixed(&mut buf, bundle.author.trim());
    push_len_prefixed(&mut buf, bundle.notes.trim());
    push_len_prefixed(&mut buf, bundle.created_utc.trim());
    push_len_prefixed(&mut buf, &bundle.ui_mode.trim().to_ascii_lowercase());
    push_len_prefixed(&mut buf, &bundle.theme.trim().to_ascii_lowercase());

    // Dataset
    push_len_prefixed(&mut buf, bundle.dataset.id.trim());
    push_len_prefixed(&mut buf, bundle.dataset.simulation_code.trim());
    push_len_prefixed(&mut buf, bundle.dataset.halo_id.trim());
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.dataset.redshift));

    // Viewport
    push_len_prefixed(&mut buf, bundle.viewport.layer.trim());
    push_len_prefixed(&mut buf, &bundle.viewport.palette.trim().to_ascii_lowercase());
    push_len_prefixed(&mut buf, &bundle.viewport.stretch.trim().to_ascii_lowercase());
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.viewport.azimuth_deg));
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.viewport.elevation_deg));
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.viewport.zoom_kpc));
    buf.push(u8::from(bundle.viewport.adaptive_svo_enabled));

    // Sightline
    buf.push(u8::from(bundle.sightline.enabled));
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.sightline.impact_kpc));
    push_len_prefixed(&mut buf, &canonical_float_str(bundle.sightline.angle_deg));
    buf.extend_from_slice(&(bundle.sightline.ions.len() as u32).to_le_bytes());
    for ion in &bundle.sightline.ions {
        push_len_prefixed(&mut buf, ion.trim());
    }

    // Active lab
    match &bundle.active_lab {
        Some(lab) => {
            buf.push(1);
            push_len_prefixed(&mut buf, lab.lab_id.trim());
            push_len_prefixed(&mut buf, lab.preset_id.as_deref().unwrap_or("").trim());
        }
        None => {
            buf.push(0);
        }
    }

    // Tags (canonical sorted order)
    let sorted_tags: BTreeSet<&str> = bundle
        .tags
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .collect();
    buf.extend_from_slice(&(sorted_tags.len() as u32).to_le_bytes());
    for tag in sorted_tags {
        push_len_prefixed(&mut buf, tag);
    }

    buf
}

/// Compute the deterministic canonical SHA-256 hex digest over all semantic fields
/// of a [`CgsProjectBundle`].
pub fn compute_bundle_fingerprint(bundle: &CgsProjectBundle) -> String {
    let payload = canonical_semantic_bytes(bundle);
    sha256_hex(&payload)
}

/// Compute the deterministic 64-bit FNV-1a short checksum over all semantic fields.
pub fn compute_bundle_fnv1a_hex(bundle: &CgsProjectBundle) -> String {
    let payload = canonical_semantic_bytes(bundle);
    fnv1a_64_hex(&payload)
}

fn percent_encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_decode_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Build a compact shareable deep-link query string (`?mode=...&theme=...&layer=...&palette=...&dataset=...&lab=...`).
pub fn build_deeplink_query(bundle: &CgsProjectBundle) -> String {
    let mut pairs: Vec<(&str, String)> = vec![
        ("mode", bundle.ui_mode.clone()),
        ("theme", bundle.theme.clone()),
        ("layer", bundle.viewport.layer.clone()),
        ("palette", bundle.viewport.palette.clone()),
    ];
    if !bundle.dataset.id.trim().is_empty() {
        pairs.push(("dataset", bundle.dataset.id.trim().to_string()));
    }
    if let Some(lab) = &bundle.active_lab {
        let lid = lab.lab_id.trim();
        if !lid.is_empty() {
            pairs.push(("lab", lid.to_string()));
        }
        if let Some(pid) = &lab.preset_id {
            let p = pid.trim();
            if !p.is_empty() {
                pairs.push(("preset", p.to_string()));
            }
        }
    }

    let joined = pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={}", percent_encode_component(&v)))
        .collect::<Vec<_>>()
        .join("&");
    format!("?{joined}")
}

/// Parse a compact deep-link query string back into [`DeepLinkParams`].
pub fn parse_deeplink_query(query: &str) -> DeepLinkParams {
    let cleaned = query
        .trim()
        .split('#')
        .next()
        .unwrap_or("")
        .split('?')
        .next_back()
        .unwrap_or("");
    let mut out = DeepLinkParams::default();
    for part in cleaned.split('&') {
        if part.is_empty() {
            continue;
        }
        let mut iter = part.splitn(2, '=');
        let key = iter.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = percent_decode_component(iter.next().unwrap_or("").trim());
        if val.is_empty() {
            continue;
        }
        match key.as_str() {
            "mode" | "uimode" => out.mode = Some(val),
            "theme" => out.theme = Some(val),
            "layer" | "field" => out.layer = Some(val),
            "palette" | "colormap" => out.palette = Some(val),
            "dataset" | "obj" | "object" => out.dataset = Some(val),
            "lab" | "modal" => out.lab = Some(val),
            "preset" => out.preset = Some(val),
            _ => {}
        }
    }
    out
}

fn wrap_deg_360(v: f64) -> f64 {
    let m = v.rem_euclid(360.0);
    if (m - 360.0).abs() < 1e-9 || m.abs() < 1e-12 {
        0.0
    } else {
        m
    }
}

fn normalize_layer_name(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    for &valid in VALID_LAYERS {
        if valid.eq_ignore_ascii_case(trimmed) {
            return Some(valid);
        }
    }
    // Common friendly aliases
    match trimmed.to_ascii_lowercase().as_str() {
        "nh" | "gas_density" | "gas-density" => Some("nH"),
        "temp" | "t_gas" => Some("T"),
        "metallicity" | "heavy_elements" => Some("Z"),
        "pressure" => Some("Pth"),
        "entropy" => Some("K"),
        "o_vi" | "o6" => Some("OVI"),
        "mg_ii" | "mg2" => Some("MgII"),
        "h_i" | "h1" => Some("HI"),
        "c_iv" | "c4" => Some("CIV"),
        _ => None,
    }
}

struct SuiteCitationSpec {
    key: &'static str,
    inline_cite: &'static str,
    bibtex: &'static str,
}

fn resolve_suite_citation(sim_code: &str, active_lab: Option<&ProjectActiveLabSpec>) -> SuiteCitationSpec {
    let hay = format!(
        "{} {}",
        sim_code.to_ascii_lowercase(),
        active_lab
            .map(|l| format!(
                "{} {}",
                l.lab_id.to_ascii_lowercase(),
                l.preset_id.as_deref().unwrap_or("").to_ascii_lowercase()
            ))
            .unwrap_or_default()
    );

    if hay.contains("starforge") || hay.contains("gmc") {
        SuiteCitationSpec {
            key: "Grudic2021_STARFORGE",
            inline_cite: "Grudic et al. (2021, MNRAS, 506, 2199)",
            bibtex: r#"@article{Grudic2021_STARFORGE,
  author  = {{Grudi{\'c}}, Michael Y. and {Guszejnov}, D{\'a}vid and {Hopkins}, Philip F. and {Offner}, Stella S. R. and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e}},
  title   = "{STARFORGE: toward a comprehensive numerical model of star cluster formation and feedback}",
  journal = {\mnras},
  year    = 2021,
  volume  = {506},
  number  = {2},
  pages   = {2199-2231},
  doi     = {10.1093/mnras/stab1347}
}"#,
        }
    } else if hay.contains("fire") || hay.contains("m12") {
        SuiteCitationSpec {
            key: "Hopkins2018_FIRE2",
            inline_cite: "Hopkins et al. (2018, MNRAS, 480, 800)",
            bibtex: r#"@article{Hopkins2018_FIRE2,
  author  = {{Hopkins}, Philip F. and {Wetzel}, Andrew and {Kere{\v{s}}}, Du{\v{s}}an and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e} and {Quataert}, Eliot and {Boylan-Kolchin}, Michael and {Murray}, Norman and {Hayward}, Christopher C. and {Garrison-Kimmel}, Shea and {Hummels}, Cameron},
  title   = "{FIRE-2 simulations: physics versus numerics in galaxy formation}",
  journal = {\mnras},
  year    = 2018,
  volume  = {480},
  number  = {1},
  pages   = {800-863},
  doi     = {10.1093/mnras/sty1690}
}"#,
        }
    } else if hay.contains("exoplanet") || hay.contains("wasp") || hay.contains("k2-18") || hay.contains("trappist") {
        SuiteCitationSpec {
            key: "Rustamkulov2023_WASP39b",
            inline_cite: "JWST Transiting Exoplanet Community ERS Team / Rustamkulov et al. (2023, Nature, 614, 659)",
            bibtex: r#"@article{Rustamkulov2023_WASP39b,
  author  = {{Rustamkulov}, Zafar and {Sing}, David K. and {Mukherjee}, Sagnick and {May}, Erin M. and {Kirk}, James and {Schlawin}, Everett and {Line}, Michael R. and {Piaulet}, Caroline and {Carter}, Aarynn L. and {Batalha}, Natalie E.},
  title   = "{Early Release Science of the exoplanet WASP-39b with JWST NIRSpec PRISM}",
  journal = {\nat},
  year    = 2023,
  volume  = {614},
  number  = {7949},
  pages   = {659-663},
  doi     = {10.1038/s41586-022-05677-y}
}"#,
        }
    } else if hay.contains("desi") || hay.contains("lss") || hay.contains("reionization") || hay.contains("thesan") {
        SuiteCitationSpec {
            key: "DESI2024_Y1_BAO",
            inline_cite: "DESI Collaboration et al. (2024, arXiv:2404.03002) and Robertson et al. (2015, ApJL, 802, L19)",
            bibtex: r#"@article{DESI2024_Y1_BAO,
  author  = {{DESI Collaboration} and {Adame}, A. G. and {Aguilar}, J. and {Ahlen}, S. and {Alam}, S. and {Alexander}, D. M. and {Alvarez}, M. and {Alves}, O. and {Anand}, A.},
  title   = "{DESI 2024 VI: Cosmological Constraints from the Measurements of Baryon Acoustic Oscillations}",
  journal = {arXiv e-prints},
  year    = 2024,
  eprint  = {2404.03002},
  archivePrefix = {arXiv}
}

@article{Robertson2015_Reionization,
  author  = {{Robertson}, Brant E. and {Ellis}, Richard S. and {Furlanetto}, Steven R. and {Dunlop}, James S.},
  title   = "{Cosmic Reionization and Early Star-forming Galaxies: A Joint Analysis of New Constraints from Planck and the Hubble Space Telescope}",
  journal = {\apjl},
  year    = 2015,
  volume  = {802},
  number  = {2},
  pages   = {L19},
  doi     = {10.1088/2041-8205/802/2/L19}
}"#,
        }
    } else if hay.contains("simba") {
        SuiteCitationSpec {
            key: "Dave2019_SIMBA",
            inline_cite: "Dave et al. (2019, MNRAS, 486, 2827)",
            bibtex: r#"@article{Dave2019_SIMBA,
  author  = {{Dav{\'e}}, Romeel and {Angl{\'e}s-Alc{\'a}zar}, Daniel and {Narayanan}, Desika and {Li}, Qi and {Rafieferantsoa}, Mika H. and {Appleby}, Sarah},
  title   = "{SIMBA: Cosmological simulations with black hole growth and feedback}",
  journal = {\mnras},
  year    = 2019,
  volume  = {486},
  number  = {2},
  pages   = {2827-2849},
  doi     = {10.1093/mnras/stz937}
}"#,
        }
    } else if hay.contains("eagle") {
        SuiteCitationSpec {
            key: "Schaye2015_EAGLE",
            inline_cite: "Schaye et al. (2015, MNRAS, 446, 521)",
            bibtex: r#"@article{Schaye2015_EAGLE,
  author  = {{Schaye}, Joop and {Crain}, Robert A. and {Bower}, Richard G. and {Furlong}, Michelle and {Schaller}, Matthieu and {Theuns}, Tom and {Dalla Vecchia}, Claudio and {Frenk}, Carlos S.},
  title   = "{The EAGLE project: simulating the evolution and assembly of galaxies and their galaxies}",
  journal = {\mnras},
  year    = 2015,
  volume  = {446},
  number  = {1},
  pages   = {521-554},
  doi     = {10.1093/mnras/stu2058}
}"#,
        }
    } else {
        SuiteCitationSpec {
            key: "Nelson2019_TNG50",
            inline_cite: "Nelson et al. (2019, MNRAS, 490, 3234) and Pillepich et al. (2019, MNRAS, 490, 3196)",
            bibtex: r#"@article{Nelson2019_TNG50,
  author  = {{Nelson}, Dylan and {Pillepich}, Annalisa and {Springel}, Volker and {Pakmor}, R{\"u}diger and {Weinberger}, Rainer and {Genel}, Shy and {Torrey}, Paul and {Vogelsberger}, Mark and {Marinacci}, Federico and {Hernquist}, Lars},
  title   = "{First results from the TNG50 simulation: galactic outflows driven by supernovae and black holes}",
  journal = {\mnras},
  year    = 2019,
  volume  = {490},
  number  = {3},
  pages   = {3234-3261},
  doi     = {10.1093/mnras/stz2306}
}"#,
        }
    }
}

/// Return up to `max_chars` Unicode scalar values from `s` without slicing mid-codepoint.
fn truncate_chars(s: &str, max_chars: usize) -> &str {
    match s.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => &s[..byte_idx],
        None => s,
    }
}

/// Generate a JOSS / ApJ Methods reproducibility card (plain-text Methods paragraph,
/// ADS-formatted BibTeX, and complete Markdown reproducibility report).
pub fn build_reproducibility_card(
    normalized: &CgsProjectBundle,
    fingerprint: &str,
    short_fnv1a: &str,
    deep_link_query: &str,
) -> ProjectReproducibilityCard {
    let suite_cit = resolve_suite_citation(
        &normalized.dataset.simulation_code,
        normalized.active_lab.as_ref(),
    );

    let ions_clause = if normalized.sightline.enabled && !normalized.sightline.ions.is_empty() {
        format!(
            " Synthetic absorption spectroscopy was extracted along a sightline at impact parameter b = {:.1} kpc (position angle {:.1} deg) targeting {} using CLOUDY c17.03 ionization equilibrium tables (Ferland et al. 2017).",
            normalized.sightline.impact_kpc,
            normalized.sightline.angle_deg,
            normalized.sightline.ions.join(", ")
        )
    } else {
        String::new()
    };

    let lab_clause = match &normalized.active_lab {
        Some(lab) => match &lab.preset_id {
            Some(preset) if !preset.is_empty() => format!(
                " Interactive astrophysical diagnostics were reproduced in the '{}' lab (preset '{}').",
                lab.lab_id, preset
            ),
            _ => format!(
                " Interactive astrophysical diagnostics were reproduced in the '{}' lab.",
                lab.lab_id
            ),
        },
        None => String::new(),
    };

    let svo_clause = if normalized.viewport.adaptive_svo_enabled {
        " with adaptive sparse voxel octree (SVO) brick streaming enabled"
    } else {
        ""
    };

    let methods_text = format!(
        "Interactive 3D volume inspection and synthetic diagnostics for \"{}\" were performed with Cosmic Gas Studio v{} (Singh et al., JOSS in prep.; project schema v{}, SHA-256 fingerprint {}, FNV-1a {}). The workspace targets dataset {} ({}, halo {}, z = {:.3}) rendered in the {} layer using the {} colormap ({} stretch, azimuth {:.1} deg, elevation {:.1} deg, half-extent {:.1} kpc){}. Simulation and benchmark data follow {}.{}{} The exact session configuration is archived as a versioned .cgsproj.json bundle and shareable deep-link query ({}).",
        normalized.title,
        normalized.app_version,
        normalized.schema_version,
        truncate_chars(fingerprint, 16),
        short_fnv1a,
        normalized.dataset.id,
        normalized.dataset.simulation_code,
        normalized.dataset.halo_id,
        normalized.dataset.redshift,
        normalized.viewport.layer,
        normalized.viewport.palette,
        normalized.viewport.stretch,
        normalized.viewport.azimuth_deg,
        normalized.viewport.elevation_deg,
        normalized.viewport.zoom_kpc,
        svo_clause,
        suite_cit.inline_cite,
        ions_clause,
        lab_clause,
        deep_link_query,
    );

    let cgs_bibtex = format!(
        r#"@software{{HaloSight_v{ver_key},
  author  = {{Singh, Tanmay}},
  title   = "{{HaloSight: Interactive Multi-Scale Astrophysical Volume Visualization and Synthetic Spectroscopy Workstation}}",
  version = {{{ver}}},
  year    = 2026,
  url     = {{https://github.com/tanmay-starslab/halosight}},
  note    = {{Reproducible project bundle fingerprint: {fp}}}
}}"#,
        ver_key = normalized.app_version.replace('.', "_"),
        ver = normalized.app_version,
        fp = truncate_chars(fingerprint, 16),
    );

    let cloudy_bibtex = if normalized.sightline.enabled {
        r#"

@article{Ferland2017_CLOUDY,
  author  = {{Ferland}, G. J. and {Chatzikos}, M. and {Guzm{\'a}n}, F. and {Lykins}, M. L. and {van Hoof}, P. A. M. and {Williams}, R. J. R. and {Abel}, N. P. and {Badnell}, N. R. and {Keenan}, F. P. and {Porter}, R. L. and {Stancil}, P. C.},
  title   = "{The 2017 Release Cloudy}",
  journal = {\rmxaa},
  year    = 2017,
  volume  = {53},
  pages   = {385-438}
}"#
    } else {
        ""
    };

    let bibtex = format!("{cgs_bibtex}\n\n{}{cloudy_bibtex}", suite_cit.bibtex);

    let author_line = if normalized.author.is_empty() {
        "Unspecified".to_string()
    } else {
        normalized.author.clone()
    };

    let markdown = format!(
        "# Cosmic Gas Studio Reproducibility Card\n\n\
         - **Project Title:** {title}\n\
         - **Author:** {author}\n\
         - **Created (UTC):** {created}\n\
         - **Schema / App Version:** v{schema} / Cosmic Gas Studio v{app}\n\
         - **Integrity Fingerprint (SHA-256):** `{fp}`\n\
         - **Short Checksum (FNV-1a 64-bit):** `{fnv}`\n\
         - **Dataset:** `{ds_id}` ({sim}, {halo}, `z = {z:.3}`)\n\
         - **Viewport:** Layer `{layer}`, Palette `{palette}`, Stretch `{stretch}`, Azimuth `{az:.1} deg`, Elevation `{el:.1} deg`, Extent `{zoom:.1} kpc`, Adaptive SVO `{svo}`\n\
         - **Shareable Deep-Link Query:** `{link}`\n\n\
         ## JOSS / ApJ Methods Paragraph\n\n\
         {methods}\n\n\
         ## BibTeX Citations\n\n\
         ```bibtex\n{bib}\n```\n",
        title = normalized.title,
        author = author_line,
        created = normalized.created_utc,
        schema = normalized.schema_version,
        app = normalized.app_version,
        fp = fingerprint,
        fnv = short_fnv1a,
        ds_id = normalized.dataset.id,
        sim = normalized.dataset.simulation_code,
        halo = normalized.dataset.halo_id,
        z = normalized.dataset.redshift,
        layer = normalized.viewport.layer,
        palette = normalized.viewport.palette,
        stretch = normalized.viewport.stretch,
        az = normalized.viewport.azimuth_deg,
        el = normalized.viewport.elevation_deg,
        zoom = normalized.viewport.zoom_kpc,
        svo = normalized.viewport.adaptive_svo_enabled,
        link = deep_link_query,
        methods = methods_text,
        bib = bibtex,
    );

    ProjectReproducibilityCard {
        fingerprint: fingerprint.to_string(),
        short_fnv1a: short_fnv1a.to_string(),
        methods_text,
        bibtex,
        markdown,
        suite_citation_key: suite_cit.key.to_string(),
    }
}

/// Validate and normalize a [`CgsProjectBundle`], rejecting non-finite numeric fields
/// (`NaN`/`Inf`), incompatible major schema versions, or tampered integrity fingerprints,
/// while clamping out-of-range finite numbers and returning a shareable deep-link query
/// plus JOSS/ApJ reproducibility snippets.
pub fn validate_and_normalize_bundle(bundle: CgsProjectBundle) -> ProjectValidationReport {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    // 1. Schema version compatibility check
    let raw_schema = bundle.schema_version.trim();
    let schema_compatible = matches!(raw_schema, "1.0" | "1" | "1.0.0" | "");
    let norm_schema = if raw_schema.is_empty() {
        warnings.push("Missing schema_version; defaulted to 1.0.".to_string());
        PROJECT_BUNDLE_SCHEMA_VERSION.to_string()
    } else if schema_compatible {
        PROJECT_BUNDLE_SCHEMA_VERSION.to_string()
    } else {
        errors.push(format!(
            "Unsupported project bundle schema_version '{raw_schema}' (supported: '{PROJECT_BUNDLE_SCHEMA_VERSION}')."
        ));
        raw_schema.to_string()
    };

    let norm_app_version = if bundle.app_version.trim().is_empty() {
        ENGINE_VERSION.to_string()
    } else {
        bundle.app_version.trim().to_string()
    };

    let norm_title = if bundle.title.trim().is_empty() {
        warnings.push("Empty project title; defaulted to 'Untitled Cosmic Gas Studio Project'.".to_string());
        default_title()
    } else {
        bundle.title.trim().chars().take(160).collect()
    };

    let norm_author: String = bundle.author.trim().chars().take(120).collect();
    let norm_notes: String = bundle.notes.trim().chars().take(4000).collect();
    let norm_created = if bundle.created_utc.trim().is_empty() {
        default_created_utc()
    } else {
        bundle.created_utc.trim().to_string()
    };

    // 2. UI Mode & Theme
    let raw_mode = bundle.ui_mode.trim().to_ascii_lowercase();
    let norm_ui_mode = if VALID_UI_MODES.contains(&raw_mode.as_str()) {
        raw_mode
    } else {
        warnings.push(format!(
            "Unrecognized ui_mode '{}'; normalized to 'research'.",
            bundle.ui_mode
        ));
        "research".to_string()
    };

    let raw_theme = bundle.theme.trim().to_ascii_lowercase();
    let norm_theme = if VALID_THEMES.contains(&raw_theme.as_str()) {
        raw_theme
    } else {
        warnings.push(format!(
            "Unrecognized theme '{}'; normalized to 'dark'.",
            bundle.theme
        ));
        "dark".to_string()
    };

    // 3. Dataset validation & clamping
    let norm_dataset_id = if bundle.dataset.id.trim().is_empty() {
        warnings.push("Empty dataset.id; defaulted to 'cgm-488530'.".to_string());
        default_dataset_id()
    } else {
        bundle.dataset.id.trim().to_string()
    };
    let norm_sim_code = if bundle.dataset.simulation_code.trim().is_empty() {
        default_sim_code()
    } else {
        bundle.dataset.simulation_code.trim().to_string()
    };
    let norm_halo_id = if bundle.dataset.halo_id.trim().is_empty() {
        norm_dataset_id.clone()
    } else {
        bundle.dataset.halo_id.trim().to_string()
    };

    let norm_redshift = if !bundle.dataset.redshift.is_finite() {
        errors.push("Non-finite dataset.redshift (NaN/Inf) rejected; reset to 0.0.".to_string());
        0.0
    } else if !(0.0..=30.0).contains(&bundle.dataset.redshift) {
        let clamped = bundle.dataset.redshift.clamp(0.0, 30.0);
        warnings.push(format!(
            "dataset.redshift ({:.3}) clamped to [{:.1}, {:.1}] -> {:.3}.",
            bundle.dataset.redshift, 0.0, 30.0, clamped
        ));
        clamped
    } else {
        bundle.dataset.redshift
    };

    // 4. Viewport validation & clamping
    let norm_layer = match normalize_layer_name(&bundle.viewport.layer) {
        Some(l) => l.to_string(),
        None => {
            warnings.push(format!(
                "Unrecognized viewport.layer '{}'; defaulted to 'OVI'.",
                bundle.viewport.layer
            ));
            "OVI".to_string()
        }
    };

    let raw_palette = bundle.viewport.palette.trim().to_ascii_lowercase();
    let norm_palette = if VALID_PALETTES.contains(&raw_palette.as_str()) {
        raw_palette
    } else {
        warnings.push(format!(
            "Unrecognized viewport.palette '{}'; defaulted to 'inferno'.",
            bundle.viewport.palette
        ));
        "inferno".to_string()
    };

    let raw_stretch = bundle.viewport.stretch.trim().to_ascii_lowercase();
    let norm_stretch = if VALID_STRETCHES.contains(&raw_stretch.as_str()) {
        raw_stretch
    } else {
        warnings.push(format!(
            "Unrecognized viewport.stretch '{}'; defaulted to 'log'.",
            bundle.viewport.stretch
        ));
        "log".to_string()
    };

    let norm_azimuth = if !bundle.viewport.azimuth_deg.is_finite() {
        errors.push("Non-finite viewport.azimuth_deg (NaN/Inf) rejected; reset to 38.0.".to_string());
        default_azimuth_deg()
    } else {
        let wrapped = wrap_deg_360(bundle.viewport.azimuth_deg);
        if (wrapped - bundle.viewport.azimuth_deg).abs() > 1e-6 {
            warnings.push(format!(
                "viewport.azimuth_deg ({:.2}) wrapped into [0, 360) -> {:.2}.",
                bundle.viewport.azimuth_deg, wrapped
            ));
        }
        wrapped
    };

    let norm_elevation = if !bundle.viewport.elevation_deg.is_finite() {
        errors.push("Non-finite viewport.elevation_deg (NaN/Inf) rejected; reset to 24.0.".to_string());
        default_elevation_deg()
    } else if !(-90.0..=90.0).contains(&bundle.viewport.elevation_deg) {
        let clamped = bundle.viewport.elevation_deg.clamp(-90.0, 90.0);
        warnings.push(format!(
            "viewport.elevation_deg ({:.2}) clamped to [-90, 90] -> {:.2}.",
            bundle.viewport.elevation_deg, clamped
        ));
        clamped
    } else {
        bundle.viewport.elevation_deg
    };

    let norm_zoom_kpc = if !bundle.viewport.zoom_kpc.is_finite() {
        errors.push("Non-finite viewport.zoom_kpc (NaN/Inf) rejected; reset to 246.0.".to_string());
        default_zoom_kpc()
    } else if !(1e-6..=1e6).contains(&bundle.viewport.zoom_kpc) {
        let clamped = bundle.viewport.zoom_kpc.clamp(1e-6, 1e6);
        warnings.push(format!(
            "viewport.zoom_kpc ({:.4}) clamped to [1e-6, 1e6] -> {:.4}.",
            bundle.viewport.zoom_kpc, clamped
        ));
        clamped
    } else {
        bundle.viewport.zoom_kpc
    };

    // 5. Sightline validation & clamping
    let norm_impact_kpc = if !bundle.sightline.impact_kpc.is_finite() {
        errors.push("Non-finite sightline.impact_kpc (NaN/Inf) rejected; reset to 50.0.".to_string());
        default_impact_kpc()
    } else if !(0.0..=50_000.0).contains(&bundle.sightline.impact_kpc) {
        let clamped = bundle.sightline.impact_kpc.clamp(0.0, 50_000.0);
        warnings.push(format!(
            "sightline.impact_kpc ({:.2}) clamped to [0, 50000] -> {:.2}.",
            bundle.sightline.impact_kpc, clamped
        ));
        clamped
    } else {
        bundle.sightline.impact_kpc
    };

    let norm_angle_deg = if !bundle.sightline.angle_deg.is_finite() {
        errors.push("Non-finite sightline.angle_deg (NaN/Inf) rejected; reset to 38.0.".to_string());
        default_angle_deg()
    } else {
        let wrapped = wrap_deg_360(bundle.sightline.angle_deg);
        if (wrapped - bundle.sightline.angle_deg).abs() > 1e-6 {
            warnings.push(format!(
                "sightline.angle_deg ({:.2}) wrapped into [0, 360) -> {:.2}.",
                bundle.sightline.angle_deg, wrapped
            ));
        }
        wrapped
    };

    let mut seen_ions = BTreeSet::new();
    let mut norm_ions = Vec::new();
    for ion in &bundle.sightline.ions {
        let clean = ion.trim();
        if !clean.is_empty() && seen_ions.insert(clean.to_string()) {
            norm_ions.push(clean.to_string());
        }
    }
    if bundle.sightline.enabled && norm_ions.is_empty() {
        norm_ions = default_ions();
    }

    // 6. Active lab & tags normalization
    let norm_active_lab = bundle.active_lab.and_then(|lab| {
        let lid = lab.lab_id.trim().to_string();
        if lid.is_empty() {
            None
        } else {
            let pid = lab
                .preset_id
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty());
            Some(ProjectActiveLabSpec {
                lab_id: lid,
                preset_id: pid,
            })
        }
    });

    let norm_tags: Vec<String> = bundle
        .tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    let mut normalized = CgsProjectBundle {
        schema_version: norm_schema,
        app_version: norm_app_version,
        title: norm_title,
        author: norm_author,
        notes: norm_notes,
        created_utc: norm_created,
        ui_mode: norm_ui_mode,
        theme: norm_theme,
        dataset: ProjectDatasetSpec {
            id: norm_dataset_id,
            simulation_code: norm_sim_code,
            halo_id: norm_halo_id,
            redshift: norm_redshift,
        },
        viewport: ProjectViewportSpec {
            layer: norm_layer,
            palette: norm_palette,
            stretch: norm_stretch,
            azimuth_deg: norm_azimuth,
            elevation_deg: norm_elevation,
            zoom_kpc: norm_zoom_kpc,
            adaptive_svo_enabled: bundle.viewport.adaptive_svo_enabled,
        },
        sightline: ProjectSightlineSpec {
            enabled: bundle.sightline.enabled,
            impact_kpc: norm_impact_kpc,
            angle_deg: norm_angle_deg,
            ions: norm_ions,
        },
        active_lab: norm_active_lab,
        tags: norm_tags,
        fingerprint: String::new(),
    };

    // 7. Deterministic fingerprint verification / tamper detection
    let computed_fingerprint = compute_bundle_fingerprint(&normalized);
    let short_fnv1a = compute_bundle_fnv1a_hex(&normalized);
    let supplied_fp = bundle.fingerprint.trim().to_ascii_lowercase();

    let (fingerprint_verified, fingerprint_status, tamper_detected) = if supplied_fp.is_empty() {
        (true, "generated".to_string(), false)
    } else if supplied_fp == computed_fingerprint {
        (true, "verified".to_string(), false)
    } else {
        errors.push(format!(
            "Integrity fingerprint mismatch: bundle contents do not match recorded digest (expected {}, got {}).",
            truncate_chars(&computed_fingerprint, 16),
            truncate_chars(&supplied_fp, 16)
        ));
        (false, "mismatch".to_string(), true)
    };

    normalized.fingerprint = computed_fingerprint.clone();

    let deep_link_query = build_deeplink_query(&normalized);
    let reproducibility = build_reproducibility_card(
        &normalized,
        &computed_fingerprint,
        &short_fnv1a,
        &deep_link_query,
    );

    let valid = schema_compatible && errors.is_empty();

    ProjectValidationReport {
        valid,
        schema_compatible,
        fingerprint_verified,
        fingerprint_status,
        tamper_detected,
        computed_fingerprint,
        short_fnv1a,
        deep_link_query,
        errors,
        warnings,
        normalized,
        reproducibility,
    }
}

fn stamp_template_bundle(mut bundle: CgsProjectBundle) -> CgsProjectBundle {
    let report = validate_and_normalize_bundle({
        bundle.fingerprint.clear();
        bundle
    });
    report.normalized
}

/// Return the 5 curated reproducible Starter Project Templates spanning Cosmic Gas Studio's
/// full 16-order-of-magnitude astrophysical scale ladder.
pub fn builtin_project_templates() -> Vec<ProjectTemplateEntry> {
    let specs: Vec<(&str, &str, &str, &str, &str, CgsProjectBundle)> = vec![
        (
            "cgm_tng50_qso",
            "TNG50-1 Milky Way CGM QSO Sightline",
            "CGM Spectroscopy",
            "CGM Halo (50 kpc)",
            "Milky Way analog halo (Subhalo 488530) probed by a 50 kpc QSO sightline targeting O VI, Mg II, and H I in CLOUDY ionization equilibrium.",
            CgsProjectBundle {
                schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
                app_version: ENGINE_VERSION.to_string(),
                title: "TNG50-1 Milky Way CGM QSO Sightline".to_string(),
                author: "Cosmic Gas Studio Curated Team".to_string(),
                notes: "Fiducial COS-Halos / TNG50-1 comparison sightline at b = 50 kpc tracing multiphase warm-hot O VI and cool Mg II / H I gas.".to_string(),
                created_utc: "2026-06-01T00:00:00Z".to_string(),
                ui_mode: "research".to_string(),
                theme: "dark".to_string(),
                dataset: ProjectDatasetSpec {
                    id: "cgm-488530".to_string(),
                    simulation_code: "IllustrisTNG / TNG50-1".to_string(),
                    halo_id: "Subhalo 488530".to_string(),
                    redshift: 0.0,
                },
                viewport: ProjectViewportSpec {
                    layer: "OVI".to_string(),
                    palette: "inferno".to_string(),
                    stretch: "log".to_string(),
                    azimuth_deg: 38.0,
                    elevation_deg: 24.0,
                    zoom_kpc: 246.0,
                    adaptive_svo_enabled: false,
                },
                sightline: ProjectSightlineSpec {
                    enabled: true,
                    impact_kpc: 50.0,
                    angle_deg: 38.0,
                    ions: vec!["OVI".to_string(), "MgII".to_string(), "HI".to_string()],
                },
                active_lab: None,
                tags: vec!["cgm".to_string(), "tng50".to_string(), "qso".to_string(), "ovi".to_string()],
                fingerprint: String::new(),
            },
        ),
        (
            "fire2_outflows_m12i",
            "FIRE-2 m12i Multiphase Outflows & Adaptive SVO LOD",
            "Galactic Winds & LOD",
            "Galactic Halo (120 kpc)",
            "FIRE-2 Milky Way-mass spiral (m12i) showcasing supernova-driven multiphase outflows with simulation-driven Adaptive SVO brick streaming.",
            CgsProjectBundle {
                schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
                app_version: ENGINE_VERSION.to_string(),
                title: "FIRE-2 m12i Multiphase Outflows & Adaptive SVO LOD".to_string(),
                author: "Cosmic Gas Studio Curated Team".to_string(),
                notes: "Supernova-driven galactic fountain and hot wind entrainment in FIRE-2 m12i with Adaptive Spatial LOD (SVO) refinement enabled.".to_string(),
                created_utc: "2026-06-01T00:00:00Z".to_string(),
                ui_mode: "research".to_string(),
                theme: "dark".to_string(),
                dataset: ProjectDatasetSpec {
                    id: "cgm-m12f".to_string(),
                    simulation_code: "FIRE-2 / GIZMO MFM".to_string(),
                    halo_id: "m12i".to_string(),
                    redshift: 0.0,
                },
                viewport: ProjectViewportSpec {
                    layer: "T".to_string(),
                    palette: "plasma".to_string(),
                    stretch: "asinh".to_string(),
                    azimuth_deg: 112.0,
                    elevation_deg: 18.0,
                    zoom_kpc: 180.0,
                    adaptive_svo_enabled: true,
                },
                sightline: ProjectSightlineSpec {
                    enabled: true,
                    impact_kpc: 32.0,
                    angle_deg: 112.0,
                    ions: vec!["MgII".to_string(), "CIV".to_string(), "OVI".to_string()],
                },
                active_lab: Some(ProjectActiveLabSpec {
                    lab_id: "outflows-lab".to_string(),
                    preset_id: Some("fire2_m12i".to_string()),
                }),
                tags: vec!["fire2".to_string(), "outflows".to_string(), "svo".to_string(), "m12i".to_string()],
                fingerprint: String::new(),
            },
        ),
        (
            "starforge_gmc_jets",
            "STARFORGE Sub-pc Protostellar Jets & Dust Polarization",
            "Star Formation & MHD",
            "GMC Core (20 pc)",
            "Sub-parsec STARFORGE radiation-MHD giant molecular cloud tracking PartType5 protostellar sinks, bipolar jets, and thermal dust polarimetry.",
            CgsProjectBundle {
                schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
                app_version: ENGINE_VERSION.to_string(),
                title: "STARFORGE Sub-pc Protostellar Jets & Dust Polarization".to_string(),
                author: "Cosmic Gas Studio Curated Team".to_string(),
                notes: "M2e4 turbulent giant molecular cloud benchmark comparing Chabrier/Kroupa IMF assembly, column-density N-PDF, and ALMA/Planck magnetic drapery.".to_string(),
                created_utc: "2026-06-01T00:00:00Z".to_string(),
                ui_mode: "research".to_string(),
                theme: "dark".to_string(),
                dataset: ProjectDatasetSpec {
                    id: "ism-Superbubble_500pc".to_string(),
                    simulation_code: "STARFORGE / GIZMO MHD".to_string(),
                    halo_id: "M2e4_R10_S0_T1_B0.01".to_string(),
                    redshift: 0.0,
                },
                viewport: ProjectViewportSpec {
                    layer: "nH".to_string(),
                    palette: "magma".to_string(),
                    stretch: "log".to_string(),
                    azimuth_deg: 215.0,
                    elevation_deg: 31.0,
                    zoom_kpc: 0.02,
                    adaptive_svo_enabled: true,
                },
                sightline: ProjectSightlineSpec {
                    enabled: false,
                    impact_kpc: 0.005,
                    angle_deg: 45.0,
                    ions: vec!["HI".to_string()],
                },
                active_lab: Some(ProjectActiveLabSpec {
                    lab_id: "starforge-gmc".to_string(),
                    preset_id: Some("m2e4_fiducial".to_string()),
                }),
                tags: vec!["starforge".to_string(), "gmc".to_string(), "jets".to_string(), "mhd".to_string()],
                fingerprint: String::new(),
            },
        ),
        (
            "jwst_exoplanet_wasp39b",
            "JWST NIRSpec PRISM WASP-39b CO2 + SO2 Atmospheric Retrieval",
            "Exoplanet Spectroscopy",
            "Exoplanet (10^4 km)",
            "JWST ERS NIRSpec PRISM transmission and secondary eclipse modeling of hot Saturn WASP-39b resolving the 4.3 micron CO2 and 4.05 micron photochemical SO2 features.",
            CgsProjectBundle {
                schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
                app_version: ENGINE_VERSION.to_string(),
                title: "JWST NIRSpec PRISM WASP-39b CO2 + SO2 Atmospheric Retrieval".to_string(),
                author: "Cosmic Gas Studio Curated Team".to_string(),
                notes: "1D Guillot radiative-convective T(P) profile and molecular transit depth breakdown calibrated to JWST ERS NIRSpec PRISM observations of WASP-39b.".to_string(),
                created_utc: "2026-06-01T00:00:00Z".to_string(),
                ui_mode: "research".to_string(),
                theme: "light".to_string(),
                dataset: ProjectDatasetSpec {
                    id: "cgm-488530".to_string(),
                    simulation_code: "JWST ERS / Guillot 1D RT".to_string(),
                    halo_id: "WASP-39b".to_string(),
                    redshift: 0.0,
                },
                viewport: ProjectViewportSpec {
                    layer: "T".to_string(),
                    palette: "cividis".to_string(),
                    stretch: "linear".to_string(),
                    azimuth_deg: 28.0,
                    elevation_deg: 15.0,
                    zoom_kpc: 0.001,
                    adaptive_svo_enabled: false,
                },
                sightline: ProjectSightlineSpec {
                    enabled: false,
                    impact_kpc: 0.0,
                    angle_deg: 0.0,
                    ions: vec![],
                },
                active_lab: Some(ProjectActiveLabSpec {
                    lab_id: "exoplanet-spec".to_string(),
                    preset_id: Some("wasp39b".to_string()),
                }),
                tags: vec!["jwst".to_string(), "exoplanet".to_string(), "wasp39b".to_string(), "nirspec".to_string()],
                fingerprint: String::new(),
            },
        ),
        (
            "desi_lss_reionization",
            "DESI Y1 BAO / RSD & JWST Cosmic Dawn Reionization",
            "Cosmology & Cosmic Dawn",
            "IGM / LSS (100 Mpc)",
            "Large-scale structure cosmic web paired with JWST high-z UVLF, Madau+99 reionization history x_HI(z), Planck 2018 tau_e, and DESI Y1 BAO benchmarks.",
            CgsProjectBundle {
                schema_version: PROJECT_BUNDLE_SCHEMA_VERSION.to_string(),
                app_version: ENGINE_VERSION.to_string(),
                title: "DESI Y1 BAO / RSD & JWST Cosmic Dawn Reionization".to_string(),
                author: "Cosmic Gas Studio Curated Team".to_string(),
                notes: "Joint cosmology and reionization workspace linking TNG100 intergalactic cosmic-web filaments with JWST z = 6 to 14 UVLF and DESI Y1 BAO sound-horizon constraints.".to_string(),
                created_utc: "2026-06-01T00:00:00Z".to_string(),
                ui_mode: "research".to_string(),
                theme: "dark".to_string(),
                dataset: ProjectDatasetSpec {
                    id: "igm-tng100_cosmic_web".to_string(),
                    simulation_code: "DESI Y1 / JWST / TNG100 IGM".to_string(),
                    halo_id: "TNG100 Cosmic Web".to_string(),
                    redshift: 7.5,
                },
                viewport: ProjectViewportSpec {
                    layer: "nH".to_string(),
                    palette: "viridis".to_string(),
                    stretch: "log".to_string(),
                    azimuth_deg: 64.0,
                    elevation_deg: 28.0,
                    zoom_kpc: 55_000.0,
                    adaptive_svo_enabled: false,
                },
                sightline: ProjectSightlineSpec {
                    enabled: true,
                    impact_kpc: 1200.0,
                    angle_deg: 64.0,
                    ions: vec!["HI".to_string(), "CIV".to_string()],
                },
                active_lab: Some(ProjectActiveLabSpec {
                    lab_id: "reionization".to_string(),
                    preset_id: Some("fiducial_jwst_planck".to_string()),
                }),
                tags: vec!["desi".to_string(), "bao".to_string(), "jwst".to_string(), "reionization".to_string()],
                fingerprint: String::new(),
            },
        ),
    ];

    specs
        .into_iter()
        .map(|(tid, name, category, scale_badge, summary, raw_bundle)| {
            let stamped = stamp_template_bundle(raw_bundle);
            let deep_link_query = build_deeplink_query(&stamped);
            ProjectTemplateEntry {
                template_id: tid.to_string(),
                name: name.to_string(),
                category: category.to_string(),
                scale_badge: scale_badge.to_string(),
                summary: summary.to_string(),
                deep_link_query,
                bundle: stamped,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_deterministic_fingerprint_stable_across_calls() {
        let a = CgsProjectBundle {
            title: "TNG50 O VI Audit".to_string(),
            tags: vec!["z_tag".to_string(), "a_tag".to_string()],
            fingerprint: String::new(),
            ..Default::default()
        };

        let b = CgsProjectBundle {
            tags: vec!["a_tag".to_string(), "z_tag".to_string()],
            ..a.clone()
        };

        let rep_a = validate_and_normalize_bundle(a);
        let rep_b = validate_and_normalize_bundle(b);

        assert!(rep_a.valid);
        assert!(rep_b.valid);
        assert_eq!(rep_a.computed_fingerprint.len(), 64);
        assert_eq!(rep_a.computed_fingerprint, rep_b.computed_fingerprint);
        assert_eq!(rep_a.short_fnv1a.len(), 16);
        assert_eq!(rep_a.short_fnv1a, rep_b.short_fnv1a);

        // Re-validating the stamped bundle must verify cleanly
        let rep_verify = validate_and_normalize_bundle(rep_a.normalized.clone());
        assert!(rep_verify.valid);
        assert!(rep_verify.fingerprint_verified);
        assert_eq!(rep_verify.fingerprint_status, "verified");
        assert!(!rep_verify.tamper_detected);
    }

    #[test]
    fn test_tamper_detection_flags_modified_bundle() {
        let stamped = validate_and_normalize_bundle(CgsProjectBundle::default()).normalized;
        let mut tampered = stamped.clone();
        tampered.sightline.impact_kpc = 123.4; // Mutate semantic field without updating fingerprint

        let rep = validate_and_normalize_bundle(tampered);
        assert!(!rep.valid, "tampered bundle must be rejected");
        assert!(rep.tamper_detected);
        assert!(!rep.fingerprint_verified);
        assert_eq!(rep.fingerprint_status, "mismatch");
        assert!(rep
            .errors
            .iter()
            .any(|e| e.to_ascii_lowercase().contains("fingerprint mismatch")));
        // Normalized bundle gets the newly computed canonical fingerprint
        assert_ne!(rep.computed_fingerprint, stamped.fingerprint);
    }

    #[test]
    fn test_nan_inf_rejection_and_safe_clamping() {
        let mut bad = CgsProjectBundle::default();
        bad.fingerprint.clear();
        bad.dataset.redshift = f64::NAN;
        bad.viewport.azimuth_deg = f64::INFINITY;
        bad.viewport.elevation_deg = 145.0; // out of range finite -> clamp to 90
        bad.viewport.zoom_kpc = -5.0; // out of range finite -> clamp to 1e-6
        bad.sightline.impact_kpc = f64::NEG_INFINITY;
        bad.sightline.angle_deg = 725.0; // finite -> wrap to 5.0

        let rep = validate_and_normalize_bundle(bad);
        assert!(!rep.valid, "NaN/Inf fields must cause valid == false");
        assert!(rep.errors.len() >= 3);
        assert!(!rep.warnings.is_empty());

        // Normalized output must remain strictly finite and safely clamped
        assert!(rep.normalized.dataset.redshift.is_finite());
        assert!(rep.normalized.viewport.azimuth_deg.is_finite());
        assert_eq!(rep.normalized.viewport.elevation_deg, 90.0);
        assert!((rep.normalized.viewport.zoom_kpc - 1e-6).abs() < 1e-12);
        assert!(rep.normalized.sightline.impact_kpc.is_finite());
        assert!((rep.normalized.sightline.angle_deg - 5.0).abs() < 1e-6);

        // Pure out-of-range finite values (no NaN/Inf) should clamp with warnings and stay valid
        let mut clamp_only = CgsProjectBundle::default();
        clamp_only.fingerprint.clear();
        clamp_only.dataset.redshift = 42.0;
        clamp_only.viewport.elevation_deg = -120.0;
        clamp_only.sightline.impact_kpc = -10.0;
        let rep_clamp = validate_and_normalize_bundle(clamp_only);
        assert!(rep_clamp.valid);
        assert_eq!(rep_clamp.normalized.dataset.redshift, 30.0);
        assert_eq!(rep_clamp.normalized.viewport.elevation_deg, -90.0);
        assert_eq!(rep_clamp.normalized.sightline.impact_kpc, 0.0);
        assert!(rep_clamp.warnings.len() >= 3);
    }

    #[test]
    fn test_deeplink_roundtrip_serialization() {
        let mut b = CgsProjectBundle::default();
        b.fingerprint.clear();
        b.ui_mode = "explorer".to_string();
        b.theme = "light".to_string();
        b.dataset.id = "cgm-488530".to_string();
        b.viewport.layer = "temperature".to_string();
        b.viewport.palette = "cividis".to_string();
        b.active_lab = Some(ProjectActiveLabSpec {
            lab_id: "scale-ladder".to_string(),
            preset_id: Some("cgm".to_string()),
        });

        let rep = validate_and_normalize_bundle(b);
        assert!(rep.valid);
        assert!(rep.deep_link_query.starts_with("?mode=explorer"));
        assert!(rep.deep_link_query.contains("theme=light"));
        assert!(rep.deep_link_query.contains("layer=temperature"));
        assert!(rep.deep_link_query.contains("palette=cividis"));
        assert!(rep.deep_link_query.contains("lab=scale-ladder"));

        let parsed = parse_deeplink_query(&rep.deep_link_query);
        assert_eq!(parsed.mode.as_deref(), Some("explorer"));
        assert_eq!(parsed.theme.as_deref(), Some("light"));
        assert_eq!(parsed.layer.as_deref(), Some("temperature"));
        assert_eq!(parsed.palette.as_deref(), Some("cividis"));
        assert_eq!(parsed.dataset.as_deref(), Some("cgm-488530"));
        assert_eq!(parsed.lab.as_deref(), Some("scale-ladder"));
        assert_eq!(parsed.preset.as_deref(), Some("cgm"));
    }

    #[test]
    fn test_all_five_starter_templates_valid_and_stamped() {
        let templates = builtin_project_templates();
        assert_eq!(templates.len(), 5);

        let expected_ids = [
            "cgm_tng50_qso",
            "fire2_outflows_m12i",
            "starforge_gmc_jets",
            "jwst_exoplanet_wasp39b",
            "desi_lss_reionization",
        ];
        for (tpl, exp_id) in templates.iter().zip(expected_ids.iter()) {
            assert_eq!(tpl.template_id, *exp_id);
            assert!(!tpl.deep_link_query.is_empty());
            assert_eq!(tpl.bundle.fingerprint.len(), 64);

            let rep = validate_and_normalize_bundle(tpl.bundle.clone());
            assert!(
                rep.valid,
                "starter template {} failed validation: {:?}",
                tpl.template_id, rep.errors
            );
            assert!(rep.fingerprint_verified);
            assert!(!rep.tamper_detected);
            assert_eq!(rep.fingerprint_status, "verified");
        }
    }

    #[test]
    fn test_reproducibility_citation_and_markdown_generation() {
        let templates = builtin_project_templates();
        // Verify each suite produces its specific release-paper citation + Cosmic Gas Studio software citation
        let expected_cite_keys = [
            ("cgm_tng50_qso", "Nelson2019_TNG50"),
            ("fire2_outflows_m12i", "Hopkins2018_FIRE2"),
            ("starforge_gmc_jets", "Grudic2021_STARFORGE"),
            ("jwst_exoplanet_wasp39b", "Rustamkulov2023_WASP39b"),
            ("desi_lss_reionization", "DESI2024_Y1_BAO"),
        ];

        for (tpl_id, exp_key) in expected_cite_keys {
            let tpl = templates
                .iter()
                .find(|t| t.template_id == tpl_id)
                .expect("missing starter template");
            let rep = validate_and_normalize_bundle(tpl.bundle.clone());
            assert_eq!(rep.reproducibility.suite_citation_key, exp_key);
            assert!(rep.reproducibility.bibtex.contains("@software{HaloSight_v"));
            assert!(rep
                .reproducibility
                .bibtex
                .contains("https://github.com/tanmay-starslab/halosight"));
            assert!(rep.reproducibility.bibtex.contains(exp_key));
            assert!(rep.reproducibility.methods_text.contains("Cosmic Gas Studio"));
            assert!(rep.reproducibility.markdown.contains("# Cosmic Gas Studio Reproducibility Card"));
            assert!(rep.reproducibility.markdown.contains(&rep.computed_fingerprint));
        }
    }

    #[test]
    fn test_incompatible_schema_version_rejected() {
        let b = CgsProjectBundle {
            schema_version: "9.9".to_string(),
            fingerprint: String::new(),
            ..Default::default()
        };
        let rep = validate_and_normalize_bundle(b);
        assert!(!rep.valid);
        assert!(!rep.schema_compatible);
        assert!(rep.errors.iter().any(|e| e.contains("schema_version")));
    }

    #[test]
    fn test_multibyte_utf8_fingerprint_no_panic() {
        // Multi-byte UTF-8 character straddling byte offset 16 (15 ASCII bytes + 2-byte 'é')
        let multibyte_fp = "0123456789abcdeé_extra_bytes".to_string();
        let b = CgsProjectBundle {
            fingerprint: multibyte_fp.clone(),
            ..Default::default()
        };
        let rep = validate_and_normalize_bundle(b);
        assert!(!rep.valid);
        assert!(rep.tamper_detected);
        assert_eq!(rep.fingerprint_status, "mismatch");
        assert!(rep
            .errors
            .iter()
            .any(|e| e.contains("0123456789abcdeé")));

        // Also verify build_reproducibility_card handles non-ASCII fingerprints safely
        let card = build_reproducibility_card(&rep.normalized, &multibyte_fp, "deadbeef", "?q=1");
        assert!(card.methods_text.contains("0123456789abcdeé"));
        assert!(card.bibtex.contains("0123456789abcdeé"));
    }
}
