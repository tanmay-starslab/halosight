//! `cgs survey run`: the TOML spec grammar, its validation, and expansion into a deterministic ray plan.
//!
//! Every table uses `deny_unknown_fields`, so a mistyped or unsupported key is an error rather than a
//! silently ignored setting that would later be recorded as "applied" in the provenance file.

use cgs_core::{sha256_hex, ALL_IONS};
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub const SPEC_SCHEMA: &str = "cgs-survey-spec/1";
/// Hard cap on the number of rays one spec may expand to.
pub const MAX_PLAN_RAYS: usize = 200_000;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SurveySpec {
    pub survey: SurveyMeta,
    #[serde(rename = "target")]
    pub targets: Vec<TargetSpec>,
    pub sightlines: SightlineSpec,
    pub observation: ObservationSpec,
    #[serde(default)]
    pub model: ModelSpec,
    #[serde(default)]
    pub fit: FitSpec,
    pub attribution: Option<AttributionSpec>,
    #[serde(default)]
    pub covering: CoveringSpec,
    #[serde(default)]
    pub output: OutputSpec,
    #[serde(default)]
    pub slurm: SlurmSpec,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SurveyMeta {
    pub name: String,
    #[serde(default = "default_master_seed")]
    pub seed: u64,
    #[serde(default)]
    pub description: String,
}

fn default_master_seed() -> u64 {
    2026
}

/// One object, one local snapshot, or a suite selection that expands to many objects.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TargetSpec {
    /// Hosted real-cell object (`cgm-488530`), cast through `/api/hosted/raycast`.
    pub object_id: Option<String>,
    pub base_url: Option<String>,
    pub bundle_url: Option<String>,
    /// Atlas scale hint for hosted objects (default `CGM`).
    pub scale: Option<String>,
    /// Use only the local cache for hosted bundles; never touch the network.
    #[serde(default)]
    pub prefer_local: bool,
    /// Suite name from the catalog (e.g. `TNG50-1`); expands to every matching object.
    pub suite: Option<String>,
    /// Catalog JSON (`ui/src/data/catalog_901.json` in the repository).
    pub catalog: Option<PathBuf>,
    pub m200c_min: Option<f64>,
    pub m200c_max: Option<f64>,
    /// Keep the first N objects after sorting by catalog id.
    pub limit: Option<usize>,
    /// Local snapshot (file or `demo-*` preset), cast in-process through `/api/raycast`.
    pub snapshot: Option<String>,
    pub demo_cells: Option<usize>,
    /// Virial radius for `b_unit = "r200c"` when the target has no catalog entry.
    pub r200c_kpc: Option<f64>,
    pub label: Option<String>,
    /// Simulation name for the methods citations of an explicitly named object (e.g. `TNG50-1`); suite targets
    /// take it from the suite.
    pub simulation: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BRange {
    pub min: f64,
    pub max: f64,
    pub n: usize,
    #[serde(default = "default_spacing")]
    pub spacing: String,
}

fn default_spacing() -> String {
    "linear".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RandomRays {
    pub count: usize,
    pub b_min: f64,
    pub b_max: f64,
    /// Defaults to `survey.seed`; mixed with the target id so targets draw independent rays.
    pub seed: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SightlineSpec {
    #[serde(default = "default_b_unit")]
    pub b_unit: String,
    pub b: Option<Vec<f64>>,
    pub b_range: Option<BRange>,
    pub random: Option<RandomRays>,
    #[serde(default = "default_azimuth")]
    pub azimuth_deg: Vec<f64>,
    #[serde(default = "default_inclination")]
    pub inclination_deg: Vec<f64>,
    #[serde(default = "default_length")]
    pub length_kpc: f64,
    #[serde(default = "default_num_samples")]
    pub num_samples: usize,
}

fn default_b_unit() -> String {
    "kpc".to_string()
}
fn default_azimuth() -> Vec<f64> {
    vec![0.0]
}
fn default_inclination() -> Vec<f64> {
    vec![60.0]
}
fn default_length() -> f64 {
    400.0
}
fn default_num_samples() -> usize {
    256
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObservationSpec {
    pub ions: Vec<String>,
    /// Free-text instrument label recorded in the provenance (the resolving power below is what is applied).
    pub instrument: Option<String>,
    pub resolving_power: f64,
    pub resolving_power_euv: Option<f64>,
    pub resolving_power_xray: Option<f64>,
    /// Continuum S/N per resolution element; omit for noiseless spectra.
    pub snr: Option<f64>,
    #[serde(default = "default_v_min")]
    pub v_min_kms: f64,
    #[serde(default = "default_v_max")]
    pub v_max_kms: f64,
    #[serde(default = "default_pixels")]
    pub num_pixels: usize,
    #[serde(default = "default_b_turb")]
    pub b_turb_kms: f64,
}

fn default_v_min() -> f64 {
    -300.0
}
fn default_v_max() -> f64 {
    300.0
}
fn default_pixels() -> usize {
    601
}
fn default_b_turb() -> f64 {
    5.0
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelSpec {
    #[serde(default = "default_ionization")]
    pub ionization: String,
    /// H I neutral-fraction source, which sets how self-shielding enters: `snapshot` (the simulation's own
    /// x_HI), `cloudy` (table only) or `eeos` (cold-phase correction for star-forming cells).
    #[serde(default = "default_hi_model")]
    pub hi_model: String,
}

impl Default for ModelSpec {
    fn default() -> Self {
        Self {
            ionization: default_ionization(),
            hi_model: default_hi_model(),
        }
    }
}

fn default_ionization() -> String {
    "c17-fg11".to_string()
}
fn default_hi_model() -> String {
    "snapshot".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FitSpec {
    #[serde(default = "default_true")]
    pub voigt: bool,
}

impl Default for FitSpec {
    fn default() -> Self {
        Self { voigt: true }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttributionSpec {
    pub ion: String,
    pub v_lo_kms: f64,
    pub v_hi_kms: f64,
    #[serde(default)]
    pub cell_profiles: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoveringSpec {
    /// An ion counts as detected when log N_AOD of the observed spectrum is at least this.
    #[serde(default = "default_log_n_min")]
    pub log_n_min: f64,
    /// ... and W_r / sigma(W_r) is at least this (ignored for noiseless spectra).
    #[serde(default = "default_sigma")]
    pub sigma: f64,
    /// Bin edges in the sightline unit; default is `n_bins` equal bins over the sampled range.
    pub bins: Option<Vec<f64>>,
    #[serde(default = "default_n_bins")]
    pub n_bins: usize,
}

impl Default for CoveringSpec {
    fn default() -> Self {
        Self {
            log_n_min: default_log_n_min(),
            sigma: default_sigma(),
            bins: None,
            n_bins: default_n_bins(),
        }
    }
}

fn default_log_n_min() -> f64 {
    13.5
}
fn default_sigma() -> f64 {
    3.0
}
fn default_n_bins() -> usize {
    4
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutputSpec {
    #[serde(default = "default_true")]
    pub parquet: bool,
    /// `npz` writes one `spectra/<ray>.npz` per ray; `none` skips spectra.
    #[serde(default = "default_spectra")]
    pub spectra: String,
}

impl Default for OutputSpec {
    fn default() -> Self {
        Self {
            parquet: true,
            spectra: default_spectra(),
        }
    }
}

fn default_spectra() -> String {
    "npz".to_string()
}

/// Resources for the emitted sbatch array. Only cores, memory, time and partition: never a node list.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlurmSpec {
    #[serde(default = "default_partition")]
    pub partition: String,
    #[serde(default = "default_partition")]
    pub qos: String,
    #[serde(default = "default_cpus")]
    pub cpus: usize,
    #[serde(default = "default_mem_gb")]
    pub mem_gb: usize,
    #[serde(default = "default_time")]
    pub time: String,
    /// Number of array tasks (shards); default is one per 50 rays, at most 20.
    pub array_tasks: Option<usize>,
}

impl Default for SlurmSpec {
    fn default() -> Self {
        Self {
            partition: default_partition(),
            qos: default_partition(),
            cpus: default_cpus(),
            mem_gb: default_mem_gb(),
            time: default_time(),
            array_tasks: None,
        }
    }
}

fn default_partition() -> String {
    "public".to_string()
}
fn default_cpus() -> usize {
    4
}
fn default_mem_gb() -> usize {
    16
}
fn default_time() -> String {
    "02:00:00".to_string()
}

// ---------------------------------------------------------------------------------------------
// Parsing and validation
// ---------------------------------------------------------------------------------------------

/// Parse spec text and validate every field that does not need a catalog or the network.
pub fn parse_spec(text: &str) -> Result<SurveySpec, String> {
    let spec: SurveySpec = toml::from_str(text).map_err(|e| format!("spec error: {e}"))?;
    validate_spec(&spec)?;
    Ok(spec)
}

fn finite_pos(label: &str, v: f64) -> Result<(), String> {
    if v.is_finite() && v > 0.0 {
        Ok(())
    } else {
        Err(format!(
            "spec error: {label} must be a finite number > 0, got {v}"
        ))
    }
}

fn finite_nonneg_list(label: &str, vals: &[f64]) -> Result<(), String> {
    if vals.is_empty() {
        return Err(format!("spec error: {label} must not be empty"));
    }
    for v in vals {
        if !v.is_finite() || *v < 0.0 {
            return Err(format!(
                "spec error: {label} values must be finite and >= 0, got {v}"
            ));
        }
    }
    Ok(())
}

pub fn ion_names() -> Vec<&'static str> {
    ALL_IONS.iter().map(|i| i.spec().name).collect()
}

fn validate_spec(spec: &SurveySpec) -> Result<(), String> {
    let name = &spec.survey.name;
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!(
            "spec error: survey.name must be 1-64 characters of A-Z a-z 0-9 - _, got '{name}'"
        ));
    }
    if spec.targets.is_empty() {
        return Err("spec error: at least one [[target]] is required".to_string());
    }
    for (i, t) in spec.targets.iter().enumerate() {
        let kinds = [
            t.object_id.is_some(),
            t.suite.is_some(),
            t.snapshot.is_some(),
        ];
        if kinds.iter().filter(|k| **k).count() != 1 {
            return Err(format!(
                "spec error: target #{} needs exactly one of object_id, suite or snapshot",
                i + 1
            ));
        }
        if t.suite.is_none()
            && (t.catalog.is_some()
                || t.m200c_min.is_some()
                || t.m200c_max.is_some()
                || t.limit.is_some())
        {
            return Err(format!(
                "spec error: target #{}: catalog, m200c_min, m200c_max and limit apply only to suite targets",
                i + 1
            ));
        }
        if t.snapshot.is_some()
            && (t.base_url.is_some()
                || t.bundle_url.is_some()
                || t.scale.is_some()
                || t.prefer_local)
        {
            return Err(format!(
                "spec error: target #{}: base_url, bundle_url, scale and prefer_local apply only to hosted targets",
                i + 1
            ));
        }
        if t.object_id.is_none()
            && t.suite.is_none()
            && t.demo_cells.is_some()
            && t.snapshot.is_none()
        {
            return Err(format!(
                "spec error: target #{}: demo_cells needs a snapshot",
                i + 1
            ));
        }
        if let Some(r) = t.r200c_kpc {
            finite_pos(&format!("target #{} r200c_kpc", i + 1), r)?;
        }
        if t.suite.is_some() && t.limit == Some(0) {
            return Err(format!("spec error: target #{}: limit must be >= 1", i + 1));
        }
    }

    let s = &spec.sightlines;
    if s.b_unit != "kpc" && s.b_unit != "r200c" {
        return Err(format!(
            "spec error: sightlines.b_unit must be 'kpc' or 'r200c', got '{}'",
            s.b_unit
        ));
    }
    let modes = [s.b.is_some(), s.b_range.is_some(), s.random.is_some()];
    if modes.iter().filter(|m| **m).count() != 1 {
        return Err(
            "spec error: sightlines needs exactly one of b (list), b_range or random".to_string(),
        );
    }
    if let Some(b) = &s.b {
        finite_nonneg_list("sightlines.b", b)?;
    }
    if let Some(r) = &s.b_range {
        if !r.min.is_finite() || !r.max.is_finite() || r.min < 0.0 || r.max < r.min {
            return Err("spec error: sightlines.b_range needs finite 0 <= min <= max".to_string());
        }
        if r.n == 0 {
            return Err("spec error: sightlines.b_range.n must be >= 1".to_string());
        }
        if r.n == 1 && r.max != r.min {
            return Err("spec error: sightlines.b_range.n = 1 needs min == max".to_string());
        }
        match r.spacing.as_str() {
            "linear" => {}
            "log" => finite_pos("sightlines.b_range.min (log spacing)", r.min)?,
            other => return Err(format!(
                "spec error: sightlines.b_range.spacing must be 'linear' or 'log', got '{other}'"
            )),
        }
    }
    if let Some(r) = &s.random {
        if r.count == 0 {
            return Err("spec error: sightlines.random.count must be >= 1".to_string());
        }
        if !r.b_min.is_finite() || !r.b_max.is_finite() || r.b_min < 0.0 || r.b_max <= r.b_min {
            return Err(
                "spec error: sightlines.random needs finite 0 <= b_min < b_max".to_string(),
            );
        }
    }
    for (label, vals) in [
        ("azimuth_deg", &s.azimuth_deg),
        ("inclination_deg", &s.inclination_deg),
    ] {
        if vals.is_empty() || vals.iter().any(|v| !v.is_finite()) {
            return Err(format!(
                "spec error: sightlines.{label} must be a non-empty list of finite numbers"
            ));
        }
    }
    finite_pos("sightlines.length_kpc", s.length_kpc)?;
    if !(32..=2048).contains(&s.num_samples) {
        return Err(format!(
            "spec error: sightlines.num_samples must be 32..=2048, got {}",
            s.num_samples
        ));
    }

    let o = &spec.observation;
    if o.ions.is_empty() {
        return Err("spec error: observation.ions must name at least one ion".to_string());
    }
    let known = ion_names();
    for ion in &o.ions {
        if !known.iter().any(|k| k == ion) {
            return Err(format!(
                "spec error: unknown ion '{ion}' in observation.ions (known: {})",
                known.join(", ")
            ));
        }
    }
    let mut sorted = o.ions.clone();
    sorted.sort();
    sorted.dedup();
    if sorted.len() != o.ions.len() {
        return Err("spec error: observation.ions lists an ion twice".to_string());
    }
    finite_pos("observation.resolving_power", o.resolving_power)?;
    for (label, v) in [
        ("observation.resolving_power_euv", o.resolving_power_euv),
        ("observation.resolving_power_xray", o.resolving_power_xray),
    ] {
        if let Some(v) = v {
            finite_pos(label, v)?;
        }
    }
    if let Some(snr) = o.snr {
        finite_pos("observation.snr", snr)?;
    }
    if !o.v_min_kms.is_finite() || !o.v_max_kms.is_finite() || o.v_max_kms <= o.v_min_kms {
        return Err("spec error: observation needs finite v_min_kms < v_max_kms".to_string());
    }
    if !(16..=16_384).contains(&o.num_pixels) {
        return Err(format!(
            "spec error: observation.num_pixels must be 16..=16384, got {}",
            o.num_pixels
        ));
    }
    if !o.b_turb_kms.is_finite() || o.b_turb_kms < 0.0 {
        return Err("spec error: observation.b_turb_kms must be finite and >= 0".to_string());
    }

    spec.model
        .ionization
        .parse::<cgs_core::IonizationModel>()
        .map_err(|e| format!("spec error: model.ionization: {e}"))?;
    if !matches!(spec.model.hi_model.as_str(), "snapshot" | "cloudy" | "eeos") {
        return Err(format!(
            "spec error: model.hi_model must be 'snapshot', 'cloudy' or 'eeos', got '{}'",
            spec.model.hi_model
        ));
    }

    if let Some(a) = &spec.attribution {
        if !known.iter().any(|k| *k == a.ion) {
            return Err(format!(
                "spec error: attribution.ion '{}' is not a known ion",
                a.ion
            ));
        }
        if !spec.observation.ions.contains(&a.ion) {
            return Err(format!(
                "spec error: attribution.ion '{}' must also be listed in observation.ions",
                a.ion
            ));
        }
        if !a.v_lo_kms.is_finite() || !a.v_hi_kms.is_finite() || a.v_hi_kms <= a.v_lo_kms {
            return Err("spec error: attribution needs finite v_lo_kms < v_hi_kms".to_string());
        }
    }

    let c = &spec.covering;
    if !c.log_n_min.is_finite() || !c.sigma.is_finite() || c.sigma < 0.0 {
        return Err(
            "spec error: covering.log_n_min and covering.sigma must be finite, sigma >= 0"
                .to_string(),
        );
    }
    if let Some(edges) = &c.bins {
        if edges.len() < 2
            || edges.iter().any(|e| !e.is_finite())
            || edges.windows(2).any(|w| w[1] <= w[0])
        {
            return Err(
                "spec error: covering.bins needs >= 2 finite, strictly increasing edges"
                    .to_string(),
            );
        }
    } else if c.n_bins == 0 || c.n_bins > 64 {
        return Err("spec error: covering.n_bins must be 1..=64".to_string());
    }

    if spec.output.spectra != "npz" && spec.output.spectra != "none" {
        return Err(format!(
            "spec error: output.spectra must be 'npz' or 'none', got '{}'",
            spec.output.spectra
        ));
    }

    let sl = &spec.slurm;
    if sl.cpus == 0 || sl.cpus > 128 || sl.mem_gb == 0 || sl.mem_gb > 2048 {
        return Err("spec error: slurm.cpus must be 1..=128 and slurm.mem_gb 1..=2048".to_string());
    }
    if sl.array_tasks == Some(0) {
        return Err("spec error: slurm.array_tasks must be >= 1".to_string());
    }
    for (label, v) in [
        ("partition", &sl.partition),
        ("qos", &sl.qos),
        ("time", &sl.time),
    ] {
        if v.is_empty()
            || !v
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_:".contains(c))
        {
            return Err(format!(
                "spec error: slurm.{label} must be letters, digits, '-', '_' or ':', got '{v}'"
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Plan expansion
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum TargetKind {
    Hosted {
        object_id: String,
        base_url: Option<String>,
        bundle_url: Option<String>,
        scale: Option<String>,
        prefer_local: bool,
    },
    Local {
        snapshot: String,
        demo_cells: usize,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    /// Stable identifier used in file names and tables.
    pub id: String,
    pub kind: TargetKind,
    /// Simulation or suite name, used only for the methods citations.
    pub suite: Option<String>,
    pub r200c_kpc: Option<f64>,
    pub m200c: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RayJob {
    pub target: usize,
    /// Position in the plan; fixes row order in every table.
    pub index: usize,
    pub b_value: f64,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub inclination_deg: f64,
    pub key: String,
    pub noise_seed: u64,
}

fn slug(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Resolve `suite` targets against the catalog and number everything. Pure given the spec and catalog file.
pub fn expand_targets(spec: &SurveySpec) -> Result<Vec<Target>, String> {
    let mut out: Vec<Target> = Vec::new();
    for t in &spec.targets {
        if let Some(id) = &t.object_id {
            out.push(Target {
                id: slug(t.label.as_deref().unwrap_or(id)),
                kind: TargetKind::Hosted {
                    object_id: id.clone(),
                    base_url: t.base_url.clone(),
                    bundle_url: t.bundle_url.clone(),
                    scale: t.scale.clone(),
                    prefer_local: t.prefer_local,
                },
                suite: t.simulation.clone(),
                r200c_kpc: t.r200c_kpc,
                m200c: None,
            });
        } else if let Some(snap) = &t.snapshot {
            out.push(Target {
                id: slug(t.label.as_deref().unwrap_or(snap)),
                kind: TargetKind::Local {
                    snapshot: snap.clone(),
                    demo_cells: t.demo_cells.unwrap_or(20_000),
                },
                suite: t.simulation.clone(),
                r200c_kpc: t.r200c_kpc,
                m200c: None,
            });
        } else if let Some(suite) = &t.suite {
            let path = t
                .catalog
                .clone()
                .unwrap_or_else(|| PathBuf::from("ui/src/data/catalog_901.json"));
            let mut found = suite_from_catalog(&path, suite, t)?;
            if found.is_empty() {
                return Err(format!(
                    "spec error: suite '{suite}' matched no catalog objects in {}",
                    path.display()
                ));
            }
            out.append(&mut found);
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    for t in &out {
        if !seen.insert(t.id.clone()) {
            return Err(format!(
                "spec error: target id '{}' appears twice; give one a distinct label",
                t.id
            ));
        }
    }
    Ok(out)
}

fn suite_from_catalog(path: &Path, suite: &str, t: &TargetSpec) -> Result<Vec<Target>, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| {
        format!(
            "spec error: cannot read catalog '{}' for suite '{suite}': {e} (set target.catalog)",
            path.display()
        )
    })?;
    let catalog: Vec<serde_json::Value> = serde_json::from_str(&raw).map_err(|e| {
        format!(
            "spec error: catalog '{}' is not a JSON array: {e}",
            path.display()
        )
    })?;
    let scale = t.scale.as_deref().unwrap_or("CGM");
    let mut rows: Vec<&serde_json::Value> = catalog
        .iter()
        .filter(|o| o["suite"].as_str() == Some(suite) && o["scale"].as_str() == Some(scale))
        .filter(|o| {
            let m = o["m200c"].as_f64();
            t.m200c_min.is_none_or(|lo| m.is_some_and(|m| m >= lo))
                && t.m200c_max.is_none_or(|hi| m.is_some_and(|m| m <= hi))
        })
        .collect();
    rows.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    if let Some(n) = t.limit {
        rows.truncate(n);
    }
    rows.into_iter()
        .map(|o| {
            let id = o["id"]
                .as_str()
                .ok_or_else(|| "spec error: catalog entry without a string id".to_string())?;
            Ok(Target {
                id: slug(id),
                kind: TargetKind::Hosted {
                    object_id: id.to_string(),
                    base_url: o["baseUrl"].as_str().map(str::to_string),
                    bundle_url: None,
                    scale: Some(scale.to_string()),
                    prefer_local: t.prefer_local,
                },
                suite: Some(suite.to_string()),
                r200c_kpc: o["r200c"].as_f64().filter(|r| *r > 0.0),
                m200c: o["m200c"].as_f64(),
            })
        })
        .collect()
}

/// SplitMix64: tiny, fully specified, stable across platforms and releases.
pub struct SplitMix64(pub u64);

impl SplitMix64 {
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in [0, 1) with 53 bits.
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Round away floating-point noise (a log grid would otherwise print 10.000000000000002).
fn tidy(x: f64) -> f64 {
    (x * 1e9).round() / 1e9
}

fn grid_b(spec: &SightlineSpec) -> Vec<f64> {
    if let Some(b) = &spec.b {
        return b.clone();
    }
    let r = spec.b_range.as_ref().expect("validated: one b mode");
    if r.n == 1 {
        return vec![r.min];
    }
    (0..r.n)
        .map(|i| {
            let f = i as f64 / (r.n - 1) as f64;
            tidy(if r.spacing == "log" {
                (r.min.ln() + f * (r.max.ln() - r.min.ln())).exp()
            } else {
                r.min + f * (r.max - r.min)
            })
        })
        .collect()
}

/// Canonical text of every setting that changes what a ray contains. Hashed into the ray key, so an edited
/// spec can never reuse records made with other settings. Output-only settings (covering, parquet, slurm,
/// description) are deliberately left out.
pub fn science_fingerprint(spec: &SurveySpec) -> String {
    let o = &spec.observation;
    let s = &spec.sightlines;
    let a = spec
        .attribution
        .as_ref()
        .map(|a| {
            format!(
                "{}:{}:{}:{}",
                a.ion, a.v_lo_kms, a.v_hi_kms, a.cell_profiles
            )
        })
        .unwrap_or_default();
    format!(
        "schema={SPEC_SCHEMA};seed={};ions={};R={};Reuv={:?};Rxray={:?};snr={:?};v={}..{};npix={};bturb={};\
         ion_model={};hi={};fit={};attr={a};len={};nsamp={}",
        spec.survey.seed,
        o.ions.join(","),
        o.resolving_power,
        o.resolving_power_euv,
        o.resolving_power_xray,
        o.snr,
        o.v_min_kms,
        o.v_max_kms,
        o.num_pixels,
        o.b_turb_kms,
        spec.model.ionization,
        spec.model.hi_model,
        spec.fit.voigt,
        s.length_kpc,
        s.num_samples,
    )
}

fn target_identity(t: &Target) -> String {
    match &t.kind {
        TargetKind::Hosted {
            object_id,
            base_url,
            bundle_url,
            scale,
            ..
        } => format!("hosted:{object_id}:{base_url:?}:{bundle_url:?}:{scale:?}"),
        TargetKind::Local {
            snapshot,
            demo_cells,
        } => format!("local:{snapshot}:{demo_cells}"),
    }
}

/// Expand the spec into the full, ordered list of rays. Deterministic: same spec and catalog give the same
/// plan, keys and noise seeds on every machine and at any worker count.
pub fn build_plan(spec: &SurveySpec, targets: &[Target]) -> Result<Vec<RayJob>, String> {
    let s = &spec.sightlines;
    let fp = science_fingerprint(spec);
    let mut jobs: Vec<RayJob> = Vec::new();
    for (ti, t) in targets.iter().enumerate() {
        let scale_kpc = if s.b_unit == "r200c" {
            Some(t.r200c_kpc.ok_or_else(|| {
                format!(
                    "spec error: b_unit = 'r200c' needs r200c for target '{}' (catalog entry or target.r200c_kpc)",
                    t.id
                )
            })?)
        } else {
            None
        };
        // (b in the spec unit, azimuth, inclination)
        let mut rays: Vec<(f64, f64, f64)> = Vec::new();
        if let Some(r) = &s.random {
            let seed = r.seed.unwrap_or(spec.survey.seed);
            let mut rng = SplitMix64(seed ^ fnv1a64(target_identity(t).as_bytes()));
            for _ in 0..r.count {
                // Uniform in projected area: b^2 uniform between b_min^2 and b_max^2.
                let u = rng.next_f64();
                let b = (r.b_min * r.b_min + u * (r.b_max * r.b_max - r.b_min * r.b_min)).sqrt();
                let az = rng.next_f64() * 360.0;
                let inc =
                    s.inclination_deg[(rng.next_u64() % s.inclination_deg.len() as u64) as usize];
                rays.push((tidy(b), tidy(az), inc));
            }
        } else {
            for b in grid_b(s) {
                for az in &s.azimuth_deg {
                    for inc in &s.inclination_deg {
                        rays.push((b, *az, *inc));
                    }
                }
            }
        }
        for (b, az, inc) in rays {
            let b_kpc = scale_kpc.map_or(b, |r| b * r);
            let ident = format!(
                "{fp};target={};b={:?};az={:?};inc={:?};unit={}",
                target_identity(t),
                b_kpc,
                az,
                inc,
                s.b_unit
            );
            let digest = sha256_hex(ident.as_bytes());
            let noise_seed =
                u64::from_str_radix(&digest[16..32], 16).expect("hex") ^ spec.survey.seed;
            jobs.push(RayJob {
                target: ti,
                index: 0,
                b_value: b,
                b_kpc,
                azimuth_deg: az,
                inclination_deg: inc,
                key: format!("{}-{}", t.id, &digest[..12]),
                noise_seed,
            });
        }
    }
    if jobs.len() > MAX_PLAN_RAYS {
        return Err(format!(
            "spec error: the spec expands to {} rays; the limit is {MAX_PLAN_RAYS}",
            jobs.len()
        ));
    }
    let mut keys = std::collections::BTreeSet::new();
    for (i, j) in jobs.iter_mut().enumerate() {
        j.index = i;
        if !keys.insert(j.key.clone()) {
            return Err(format!(
                "spec error: two rays are identical ({}); remove the duplicate sightline",
                j.key
            ));
        }
    }
    Ok(jobs)
}

/// Smallest valid spec; shared by the tests of the spec and run modules.
#[cfg(test)]
pub const TEST_MINIMAL: &str = r#"
[survey]
name = "t"
[[target]]
snapshot = "demo-cgm"
demo_cells = 800
[sightlines]
b = [20.0, 60.0]
[observation]
ions = ["HI", "OVI"]
resolving_power = 20000
snr = 20
"#;

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMAL: &str = TEST_MINIMAL;

    fn with(extra_replace: (&str, &str)) -> String {
        MINIMAL.replace(extra_replace.0, extra_replace.1)
    }

    #[test]
    fn minimal_spec_parses_with_documented_defaults() {
        let s = parse_spec(MINIMAL).unwrap();
        assert_eq!(s.survey.seed, 2026);
        assert_eq!(s.sightlines.azimuth_deg, vec![0.0]);
        assert_eq!(s.sightlines.inclination_deg, vec![60.0]);
        assert_eq!(s.model.ionization, "c17-fg11");
        assert_eq!(s.model.hi_model, "snapshot");
        assert!(s.fit.voigt && s.output.parquet);
        assert_eq!(s.covering.log_n_min, 13.5);
    }

    #[test]
    fn validation_errors_name_the_offending_field() {
        let cases: Vec<(String, &str)> = vec![
            (with(("name = \"t\"", "name = \"bad name\"")), "survey.name"),
            (
                with(("resolving_power = 20000", "resolving_power = -1")),
                "resolving_power",
            ),
            (
                with(("[\"HI\", \"OVI\"]", "[\"HI\", \"Xx\"]")),
                "unknown ion 'Xx'",
            ),
            (with(("[\"HI\", \"OVI\"]", "[\"HI\", \"HI\"]")), "twice"),
            (with(("b = [20.0, 60.0]", "b = [-1.0]")), "sightlines.b"),
            (
                with((
                    "b = [20.0, 60.0]",
                    "b = [1.0]\nb_range = {min = 1.0, max = 2.0, n = 2}",
                )),
                "exactly one of b",
            ),
            (with(("snr = 20", "snr = 20\nbogus = 1")), "bogus"),
            (
                with(("[sightlines]", "[sightlines]\nb_unit = \"mpc\"")),
                "b_unit",
            ),
            (
                with((
                    "snapshot = \"demo-cgm\"",
                    "snapshot = \"demo-cgm\"\nobject_id = \"cgm-1\"",
                )),
                "exactly one of",
            ),
            (
                with(("[survey]", "[model]\nhi_model = \"x\"\n[survey]")),
                "hi_model",
            ),
            (
                with(("[survey]", "[covering]\nbins = [3.0, 1.0]\n[survey]")),
                "increasing",
            ),
        ];
        for (text, needle) in cases {
            let err = parse_spec(&text).expect_err(needle);
            assert!(err.contains(needle), "expected '{needle}' in: {err}");
        }
        assert!(parse_spec("not = [valid")
            .unwrap_err()
            .starts_with("spec error:"));
        assert!(parse_spec("[survey]\nname = \"x\"")
            .unwrap_err()
            .contains("target"));
    }

    #[test]
    fn plan_is_deterministic_and_keys_track_settings() {
        let spec = parse_spec(MINIMAL).unwrap();
        let t = expand_targets(&spec).unwrap();
        let a = build_plan(&spec, &t).unwrap();
        let b = build_plan(&spec, &t).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.len(), 2);
        let spec2 = parse_spec(&with(("snr = 20", "snr = 21"))).unwrap();
        let c = build_plan(&spec2, &t).unwrap();
        assert_ne!(a[0].key, c[0].key, "S/N change must change the ray key");
        let spec3 = parse_spec(&with((
            "snr = 20",
            "snr = 20\n[covering]\nlog_n_min = 12.0",
        )))
        .unwrap();
        assert_eq!(
            a[0].key,
            build_plan(&spec3, &t).unwrap()[0].key,
            "output-only setting must not"
        );
        assert_ne!(a[0].noise_seed, a[1].noise_seed);
    }

    #[test]
    fn random_rays_are_seeded_and_inside_the_requested_annulus() {
        let text = MINIMAL.replace(
            "b = [20.0, 60.0]",
            "random = {count = 200, b_min = 10.0, b_max = 100.0, seed = 7}",
        );
        let spec = parse_spec(&text).unwrap();
        let t = expand_targets(&spec).unwrap();
        let a = build_plan(&spec, &t).unwrap();
        assert_eq!(a, build_plan(&spec, &t).unwrap());
        assert_eq!(a.len(), 200);
        assert!(a.iter().all(|r| (10.0..=100.0).contains(&r.b_kpc)));
        assert!(a.iter().all(|r| (0.0..360.0).contains(&r.azimuth_deg)));
        let other = parse_spec(&text.replace("seed = 7", "seed = 8")).unwrap();
        assert_ne!(a[0].key, build_plan(&other, &t).unwrap()[0].key);
    }

    #[test]
    fn b_range_log_and_r200c_scaling() {
        let text = MINIMAL
            .replace(
                "b = [20.0, 60.0]",
                "b_unit = \"r200c\"\nb_range = {min = 0.1, max = 1.0, n = 3, spacing = \"log\"}",
            )
            .replace("demo_cells = 800", "demo_cells = 800\nr200c_kpc = 200.0");
        let spec = parse_spec(&text).unwrap();
        let t = expand_targets(&spec).unwrap();
        let p = build_plan(&spec, &t).unwrap();
        let bs: Vec<f64> = p.iter().map(|r| r.b_kpc).collect();
        assert!((bs[0] - 20.0).abs() < 1e-9 && (bs[2] - 200.0).abs() < 1e-9);
        assert!(
            (bs[1] - 63.245_553).abs() < 1e-4,
            "log spacing midpoint {}",
            bs[1]
        );
        let no_r = MINIMAL.replace("b = [20.0, 60.0]", "b_unit = \"r200c\"\nb = [0.5]");
        let spec = parse_spec(&no_r).unwrap();
        let t = expand_targets(&spec).unwrap();
        assert!(build_plan(&spec, &t).unwrap_err().contains("r200c"));
    }

    #[test]
    fn suite_targets_expand_from_a_catalog_with_mass_cuts() {
        let dir = std::env::temp_dir().join(format!("cgs-spec-cat-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cat = dir.join("cat.json");
        std::fs::write(
            &cat,
            r#"[{"id":"cgm-2","suite":"S","scale":"CGM","m200c":1e12,"r200c":200,"baseUrl":"https://huggingface.co/datasets/tanmay-starslab/x/resolve/main/2/"},
                {"id":"cgm-1","suite":"S","scale":"CGM","m200c":1e11,"r200c":100},
                {"id":"cgm-3","suite":"S","scale":"CGM","m200c":1e13,"r200c":300},
                {"id":"igm-9","suite":"S","scale":"IGM","m200c":1e12,"r200c":1}]"#,
        )
        .unwrap();
        let text = format!(
            "[survey]\nname=\"s\"\n[[target]]\nsuite=\"S\"\ncatalog=\"{}\"\nm200c_min=5e11\n[sightlines]\nb=[10.0]\n[observation]\nions=[\"HI\"]\nresolving_power=20000\n",
            cat.display()
        );
        let spec = parse_spec(&text).unwrap();
        let t = expand_targets(&spec).unwrap();
        assert_eq!(
            t.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(),
            ["cgm-2", "cgm-3"]
        );
        assert_eq!(t[0].r200c_kpc, Some(200.0));
        let limited = parse_spec(&text.replace("m200c_min=5e11", "limit=1")).unwrap();
        assert_eq!(expand_targets(&limited).unwrap().len(), 1);
        let missing =
            parse_spec(&text.replace(&cat.display().to_string(), "/nonexistent/cat.json")).unwrap();
        assert!(expand_targets(&missing)
            .unwrap_err()
            .contains("cannot read catalog"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shipped_example_specs_are_valid() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/survey");
        let mut n = 0;
        for entry in std::fs::read_dir(&dir).expect("examples/survey exists") {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "toml") {
                let spec = parse_spec(&std::fs::read_to_string(&path).unwrap())
                    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
                let targets = expand_targets(&spec).unwrap();
                assert!(
                    !build_plan(&spec, &targets).unwrap().is_empty(),
                    "{}",
                    path.display()
                );
                n += 1;
            }
        }
        assert!(n >= 2, "expected the shipped examples, found {n}");
    }
}
