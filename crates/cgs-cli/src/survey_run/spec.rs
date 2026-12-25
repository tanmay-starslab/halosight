//! Spec grammar for `cgs survey run`: parsing, validation and deterministic sightline planning.
//! The grammar is documented in `docs/BATCH_SURVEY.md`.

use std::collections::{BTreeMap, BTreeSet};

use cgs_core::{sha256_hex, IonId};
use serde::{Deserialize, Serialize};

pub const MAX_RAYS: usize = 1_000_000;
pub const MAX_NUM_PIXELS: usize = 4096;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    pub survey: SurveyMeta,
    #[serde(default)]
    pub server: ServerCfg,
    #[serde(default, rename = "object")]
    pub objects: Vec<ObjectSpec>,
    #[serde(default, rename = "suite")]
    pub suites: Vec<SuiteSpec>,
    pub sightlines: SightlineSpec,
    pub observation: ObservationSpec,
    #[serde(default)]
    pub model: ModelSpec,
    #[serde(default)]
    pub fit: FitSpec,
    #[serde(default)]
    pub attribution: Option<AttributionSpec>,
    #[serde(default)]
    pub covering: CoveringSpec,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SurveyMeta {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ServerCfg {
    /// Base URL of a running `cgs serve`; in-process engine when omitted.
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

impl Default for ServerCfg {
    fn default() -> Self {
        Self {
            url: None,
            timeout_ms: default_timeout_ms(),
        }
    }
}

fn default_timeout_ms() -> u64 {
    120_000
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// Real simulation cells from a hosted Option B bundle (`POST /api/hosted/raycast`).
    #[default]
    Hosted,
    /// Procedural demo object (`POST /api/raycast` with `object_id`): a stand-in, not simulation data.
    Procedural,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Hosted => "hosted",
            Source::Procedural => "procedural",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectSpec {
    pub id: String,
    #[serde(default)]
    pub source: Source,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub bundle_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SuiteSpec {
    pub name: String,
    pub ids: Vec<String>,
    #[serde(default)]
    pub source: Source,
}

/// A list `[1, 2]`, a scalar, or a range table `{ min, max, step | count, spacing, endpoint }`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Values {
    Scalar(f64),
    List(Vec<f64>),
    Range(RangeSpec),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RangeSpec {
    pub min: f64,
    pub max: f64,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub count: Option<usize>,
    /// `linear` (default) or `log` (only with `count`).
    #[serde(default)]
    pub spacing: Option<String>,
    /// Include `max` (default true). `false` gives `count` points on `[min, max)`, e.g. azimuths.
    #[serde(default = "default_true")]
    pub endpoint: bool,
}

fn default_true() -> bool {
    true
}

impl Values {
    pub fn expand(&self, name: &str) -> Result<Vec<f64>, String> {
        let out = match self {
            Values::Scalar(v) => vec![*v],
            Values::List(l) => l.clone(),
            Values::Range(r) => {
                if !(r.min.is_finite() && r.max.is_finite()) || r.max < r.min {
                    return Err(format!("{name}: range needs finite min <= max"));
                }
                match (r.step, r.count) {
                    (Some(_), Some(_)) | (None, None) => {
                        return Err(format!("{name}: range needs exactly one of step or count"))
                    }
                    (Some(step), None) => {
                        if !(step.is_finite() && step > 0.0) {
                            return Err(format!("{name}: step must be positive"));
                        }
                        let n = ((r.max - r.min) / step + 1e-9).floor() as usize + 1;
                        if n > MAX_RAYS {
                            return Err(format!(
                                "{name}: range expands to more than {MAX_RAYS} values"
                            ));
                        }
                        let mut v: Vec<f64> = (0..n).map(|i| r.min + step * i as f64).collect();
                        if !r.endpoint && v.last().is_some_and(|l| (l - r.max).abs() < 1e-9) {
                            v.pop();
                        }
                        v
                    }
                    (None, Some(count)) => {
                        if count == 0 || count > MAX_RAYS {
                            return Err(format!("{name}: count must be in 1..={MAX_RAYS}"));
                        }
                        let denom = if r.endpoint {
                            count.saturating_sub(1).max(1)
                        } else {
                            count
                        } as f64;
                        let log = match r.spacing.as_deref() {
                            None | Some("linear") => false,
                            Some("log") => true,
                            Some(o) => {
                                return Err(format!(
                                    "{name}: spacing must be linear or log, got {o}"
                                ))
                            }
                        };
                        if log && r.min <= 0.0 {
                            return Err(format!("{name}: log spacing needs min > 0"));
                        }
                        (0..count)
                            .map(|i| {
                                let t = if count == 1 { 0.0 } else { i as f64 / denom };
                                if log {
                                    (r.min.ln() + t * (r.max.ln() - r.min.ln())).exp()
                                } else {
                                    r.min + t * (r.max - r.min)
                                }
                            })
                            .collect()
                    }
                }
            }
        };
        if out.is_empty() {
            return Err(format!("{name}: must not be empty"));
        }
        if out.iter().any(|v| !v.is_finite()) {
            return Err(format!("{name}: values must be finite"));
        }
        Ok(out)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SightlineSpec {
    #[serde(default)]
    pub impact_kpc: Option<Values>,
    #[serde(default)]
    pub azimuth_deg: Option<Values>,
    #[serde(default)]
    pub inclination_deg: Option<Values>,
    #[serde(default = "default_length")]
    pub length_kpc: f64,
    #[serde(default)]
    pub num_samples: Option<usize>,
    #[serde(default)]
    pub random: Option<RandomSpec>,
}

fn default_length() -> f64 {
    400.0
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RandomSpec {
    /// Sightlines drawn per object.
    pub count: usize,
    #[serde(default)]
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub seed: u64,
    /// `area` (default: uniform in b^2, i.e. uniform on the sky) or `uniform` (uniform in b).
    #[serde(default)]
    pub b_distribution: Option<String>,
    /// Fixed inclination in degrees (default 60); ignored when `isotropic_inclination`.
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub isotropic_inclination: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObservationSpec {
    pub ions: Vec<String>,
    /// Free-text label recorded in the provenance (for example `COS-G130M`); R below is what is used.
    #[serde(default)]
    pub instrument: Option<String>,
    pub resolving_power: f64,
    #[serde(default)]
    pub resolving_power_euv: Option<f64>,
    #[serde(default)]
    pub resolving_power_xray: Option<f64>,
    /// Continuum S/N per resolution element; omitted or 0 means noiseless.
    #[serde(default)]
    pub snr: Option<f64>,
    /// Base noise seed; each ray draws its own seed derived from this and its key.
    #[serde(default = "default_noise_seed")]
    pub noise_seed: u64,
    #[serde(default = "default_window")]
    pub velocity_window_kms: [f64; 2],
    #[serde(default = "default_pixels")]
    pub num_pixels: usize,
    /// Turbulent broadening [km/s]; the engine default when absent.
    #[serde(default = "default_b_turb")]
    pub b_turb_kms: f64,
}

fn default_noise_seed() -> u64 {
    2026
}
fn default_window() -> [f64; 2] {
    [-300.0, 300.0]
}
fn default_pixels() -> usize {
    601
}
fn default_b_turb() -> f64 {
    cgs_core::voigt::DEFAULT_B_TURB_KMS
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ModelSpec {
    /// `c23-fg20` (server default) or `c17-fg11`.
    #[serde(default)]
    pub ionization: Option<String>,
    /// `snapshot`, `cloudy` or `eeos`.
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimator: Option<cgs_core::kernel_ray::RayEstimator>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FitSpec {
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl Default for FitSpec {
    fn default() -> Self {
        Self { enabled: true }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AttributionSpec {
    /// Ion whose optical depth is traced back to ray cells (must be listed in `observation.ions`).
    pub ion: String,
    /// Velocity window; defaults to the observation window.
    #[serde(default)]
    pub window_kms: Option<[f64; 2]>,
    /// Cells kept per ray in `attribution_cells.csv` (default 5, at most 64).
    #[serde(default)]
    pub top_cells: Option<usize>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CoveringSpec {
    /// `log_n` (true column density at or above a threshold) or `ew_sigma` (observed W_r / sigma at or above `min_sigma`).
    #[serde(default)]
    pub criterion: Option<String>,
    #[serde(default = "default_log_n_min")]
    pub default_log_n_min: f64,
    /// Per-ion override of the log N threshold, keyed by ion name (for example `OVI = 14.0`).
    #[serde(default)]
    pub log_n_min: BTreeMap<String, f64>,
    #[serde(default = "default_min_sigma")]
    pub min_sigma: f64,
    /// Impact-parameter bin edges in kpc. Default: one bin per distinct b (grid) or five equal bins (random).
    #[serde(default)]
    pub b_edges_kpc: Option<Vec<f64>>,
}

impl Default for CoveringSpec {
    fn default() -> Self {
        Self {
            criterion: None,
            default_log_n_min: default_log_n_min(),
            log_n_min: BTreeMap::new(),
            min_sigma: default_min_sigma(),
            b_edges_kpc: None,
        }
    }
}

fn default_log_n_min() -> f64 {
    13.0
}
fn default_min_sigma() -> f64 {
    3.0
}

impl CoveringSpec {
    pub fn criterion_name(&self) -> &str {
        self.criterion.as_deref().unwrap_or("log_n")
    }
}

/// Canonical ion identifier sent to the server and written to tables (`OVI`, `MgII`, ...).
pub fn canon_ion(raw: &str) -> Option<IonId> {
    IonId::from_name(raw)
}

pub fn ion_key(id: IonId) -> String {
    format!("{id:?}")
}

impl Spec {
    pub fn parse(text: &str) -> Result<Spec, String> {
        let spec: Spec = toml::from_str(text).map_err(|e| format!("Invalid spec: {e}"))?;
        let errs = spec.validate();
        if errs.is_empty() {
            Ok(spec)
        } else {
            Err(format!(
                "Invalid spec ({} problem{}):\n  - {}",
                errs.len(),
                if errs.len() == 1 { "" } else { "s" },
                errs.join("\n  - ")
            ))
        }
    }

    pub fn ion_ids(&self) -> Vec<IonId> {
        self.observation
            .ions
            .iter()
            .filter_map(|s| canon_ion(s))
            .collect()
    }

    /// Objects after suite expansion, in declaration order.
    pub fn all_objects(&self) -> Vec<PlanObject> {
        let mut out = Vec::new();
        for o in &self.objects {
            out.push(PlanObject {
                id: o.id.trim().to_string(),
                suite: String::new(),
                source: o.source,
                base_url: o.base_url.clone(),
                bundle_url: o.bundle_url.clone(),
            });
        }
        for s in &self.suites {
            for id in &s.ids {
                out.push(PlanObject {
                    id: id.trim().to_string(),
                    suite: s.name.clone(),
                    source: s.source,
                    base_url: None,
                    bundle_url: None,
                });
            }
        }
        out
    }

    pub fn standin_objects(&self) -> Vec<String> {
        self.all_objects()
            .into_iter()
            .filter(|o| o.source == Source::Procedural)
            .map(|o| o.id)
            .collect()
    }

    /// Every problem found, so a user fixes the spec in one pass.
    pub fn validate(&self) -> Vec<String> {
        let mut e: Vec<String> = Vec::new();
        let name_ok = |s: &str| {
            !s.is_empty()
                && s.len() <= 64
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        };
        if !name_ok(&self.survey.name) {
            e.push("survey.name must be 1-64 characters of letters, digits, '_' or '-'".into());
        }
        if let Some(u) = &self.server.url {
            if !(u.starts_with("http://") || u.starts_with("https://")) {
                e.push(format!(
                    "server.url '{u}' must start with http:// or https://"
                ));
            }
        }
        if !(100..=3_600_000).contains(&self.server.timeout_ms) {
            e.push("server.timeout_ms must be in 100..=3600000".into());
        }

        let objs = self.all_objects();
        if objs.is_empty() {
            e.push("no objects: add at least one [[object]] or [[suite]]".into());
        }
        let mut seen = BTreeSet::new();
        for o in &objs {
            let id = &o.id;
            if id.is_empty()
                || id.len() > 128
                || id.contains(['/', '\\', '\0', '?', '#', '\r', '\n'])
                || id.contains("..")
                || id.chars().any(char::is_whitespace)
            {
                e.push(format!(
                    "object id '{id}' is empty or contains disallowed characters"
                ));
            } else if !seen.insert((id.clone(), o.source)) {
                e.push(format!(
                    "object '{id}' ({}) is listed twice",
                    o.source.as_str()
                ));
            }
        }
        for s in &self.suites {
            if s.name.trim().is_empty() || s.ids.is_empty() {
                e.push(format!(
                    "suite '{}' needs a name and at least one id",
                    s.name
                ));
            }
        }

        // Observation.
        let ob = &self.observation;
        if ob.ions.is_empty() {
            e.push("observation.ions must list at least one ion".into());
        }
        let mut ion_seen = BTreeSet::new();
        for raw in &ob.ions {
            match canon_ion(raw) {
                None => e.push(format!("observation.ions: unknown ion '{raw}'")),
                Some(id) => {
                    if !ion_seen.insert(id as usize) {
                        e.push(format!("observation.ions: '{raw}' is listed twice"));
                    }
                }
            }
        }
        for (label, r) in [
            ("resolving_power", Some(ob.resolving_power)),
            ("resolving_power_euv", ob.resolving_power_euv),
            ("resolving_power_xray", ob.resolving_power_xray),
        ] {
            if let Some(r) = r {
                if !(r.is_finite() && (10.0..=1.0e6).contains(&r)) {
                    e.push(format!("observation.{label} must be in 10..=1e6, got {r}"));
                }
            }
        }
        if let Some(s) = ob.snr {
            if !(s.is_finite() && (0.0..=1.0e4).contains(&s)) {
                e.push(format!("observation.snr must be in 0..=1e4, got {s}"));
            }
        }
        let [vlo, vhi] = ob.velocity_window_kms;
        if !(vlo.is_finite() && vhi.is_finite() && vlo < vhi && vhi - vlo <= 20_000.0) {
            e.push("observation.velocity_window_kms must be [lo, hi] with lo < hi and a span of at most 20000".into());
        }
        if !(16..=MAX_NUM_PIXELS).contains(&ob.num_pixels) {
            e.push(format!(
                "observation.num_pixels must be in 16..={MAX_NUM_PIXELS}"
            ));
        }
        if !(ob.b_turb_kms.is_finite() && ob.b_turb_kms >= 0.0) {
            e.push("observation.b_turb_kms must be a finite non-negative number".into());
        }

        // Models.
        if let Some(m) = &self.model.ionization {
            if !matches!(m.as_str(), "c17-fg11" | "c23-fg20") {
                e.push(format!(
                    "model.ionization must be c17-fg11 or c23-fg20, got '{m}'"
                ));
            }
        }
        if let Some(m) = &self.model.hi_model {
            if !matches!(m.as_str(), "snapshot" | "cloudy" | "eeos") {
                e.push(format!(
                    "model.hi_model must be snapshot, cloudy or eeos, got '{m}'"
                ));
            }
        }

        // Sightlines.
        let sl = &self.sightlines;
        if !(sl.length_kpc.is_finite() && sl.length_kpc > 0.0) {
            e.push("sightlines.length_kpc must be a positive number".into());
        }
        if let Some(n) = sl.num_samples {
            if !(32..=2048).contains(&n) {
                e.push("sightlines.num_samples must be in 32..=2048".into());
            }
        }
        match (&sl.impact_kpc, &sl.random) {
            (Some(_), Some(_)) => e.push(
                "sightlines: give either impact_kpc (grid) or [sightlines.random], not both".into(),
            ),
            (None, None) => {
                e.push("sightlines: give impact_kpc (grid) or [sightlines.random]".into())
            }
            (Some(b), None) => {
                match b.expand("sightlines.impact_kpc") {
                    Ok(v) => {
                        if v.iter().any(|x| *x < 0.0) {
                            e.push("sightlines.impact_kpc must be non-negative".into());
                        }
                    }
                    Err(m) => e.push(m),
                }
                for (nm, v, lo, hi) in [
                    (
                        "azimuth_deg",
                        &sl.azimuth_deg,
                        f64::NEG_INFINITY,
                        f64::INFINITY,
                    ),
                    ("inclination_deg", &sl.inclination_deg, 0.0, 180.0),
                ] {
                    if let Some(v) = v {
                        match v.expand(&format!("sightlines.{nm}")) {
                            Ok(x) => {
                                if x.iter().any(|a| *a < lo || *a > hi) {
                                    e.push(format!("sightlines.{nm} must lie in [{lo}, {hi}]"));
                                }
                            }
                            Err(m) => e.push(m),
                        }
                    }
                }
            }
            (None, Some(r)) => {
                if sl.azimuth_deg.is_some() || sl.inclination_deg.is_some() {
                    e.push("sightlines.azimuth_deg and inclination_deg apply to grids; random sightlines draw azimuth uniformly (see [sightlines.random].inclination_deg)".into());
                }
                if !(1..=MAX_RAYS).contains(&r.count) {
                    e.push(format!("sightlines.random.count must be in 1..={MAX_RAYS}"));
                }
                if !(r.b_min_kpc.is_finite()
                    && r.b_max_kpc.is_finite()
                    && r.b_min_kpc >= 0.0
                    && r.b_max_kpc > r.b_min_kpc)
                {
                    e.push("sightlines.random needs 0 <= b_min_kpc < b_max_kpc".into());
                }
                if !matches!(
                    r.b_distribution.as_deref(),
                    None | Some("area") | Some("uniform")
                ) {
                    e.push("sightlines.random.b_distribution must be area or uniform".into());
                }
                if let Some(i) = r.inclination_deg {
                    if !(0.0..=180.0).contains(&i) {
                        e.push("sightlines.random.inclination_deg must lie in [0, 180]".into());
                    }
                }
            }
        }
        if e.is_empty() {
            match self.plan_len() {
                Ok(n) if n > MAX_RAYS => e.push(format!(
                    "the spec expands to {n} rays; the limit is {MAX_RAYS}"
                )),
                Ok(_) => {
                    if let Err(m) = self.plan() {
                        e.push(m);
                    }
                }
                Err(m) => e.push(m),
            }
        }

        // Attribution.
        if let Some(a) = &self.attribution {
            match canon_ion(&a.ion) {
                None => e.push(format!("attribution.ion: unknown ion '{}'", a.ion)),
                Some(id) => {
                    if !self.ion_ids().contains(&id) {
                        e.push(format!(
                            "attribution.ion '{}' must also be listed in observation.ions",
                            a.ion
                        ));
                    }
                }
            }
            if let Some([lo, hi]) = a.window_kms {
                if !(lo.is_finite() && hi.is_finite() && lo < hi) {
                    e.push("attribution.window_kms must be [lo, hi] with lo < hi".into());
                }
            }
            if let Some(n) = a.top_cells {
                if !(1..=64).contains(&n) {
                    e.push("attribution.top_cells must be in 1..=64".into());
                }
            }
        }

        // Covering.
        let c = &self.covering;
        if !matches!(
            c.criterion.as_deref(),
            None | Some("log_n") | Some("ew_sigma")
        ) {
            e.push("covering.criterion must be log_n or ew_sigma".into());
        }
        if !c.default_log_n_min.is_finite() || !c.min_sigma.is_finite() || c.min_sigma <= 0.0 {
            e.push(
                "covering.default_log_n_min and covering.min_sigma must be finite (min_sigma > 0)"
                    .into(),
            );
        }
        for (k, v) in &c.log_n_min {
            match canon_ion(k) {
                None => e.push(format!("covering.log_n_min: unknown ion '{k}'")),
                Some(id) => {
                    if !self.ion_ids().contains(&id) {
                        e.push(format!(
                            "covering.log_n_min: '{k}' is not in observation.ions"
                        ));
                    }
                }
            }
            if !v.is_finite() {
                e.push(format!("covering.log_n_min.{k} must be finite"));
            }
        }
        if let Some(edges) = &c.b_edges_kpc {
            if edges.len() < 2
                || edges
                    .windows(2)
                    .any(|w| w[0].partial_cmp(&w[1]) != Some(std::cmp::Ordering::Less))
                || edges.iter().any(|x| !x.is_finite() || *x < 0.0)
            {
                e.push(
                    "covering.b_edges_kpc needs at least two increasing non-negative edges".into(),
                );
            }
        }
        e
    }

    fn plan_len(&self) -> Result<usize, String> {
        let n_obj = self.all_objects().len();
        let per = match (&self.sightlines.impact_kpc, &self.sightlines.random) {
            (_, Some(r)) => r.count,
            (Some(b), None) => {
                let nb = b.expand("sightlines.impact_kpc")?.len();
                let na = match &self.sightlines.azimuth_deg {
                    Some(v) => v.expand("sightlines.azimuth_deg")?.len(),
                    None => 1,
                };
                let ni = match &self.sightlines.inclination_deg {
                    Some(v) => v.expand("sightlines.inclination_deg")?.len(),
                    None => 1,
                };
                nb.saturating_mul(na).saturating_mul(ni)
            }
            _ => 0,
        };
        Ok(n_obj.saturating_mul(per))
    }

    /// Hash of everything that changes a ray's physics or observation. A results directory is only
    /// resumed with a spec that has the same hash, so rays from different settings never mix.
    pub fn physics_hash(&self, engine_version: &str) -> String {
        let canon = serde_json::json!({
            "engine": engine_version,
            // hosted cells cast before the cold-phase rule reached them must not be resumed into new ones
            "hosted_gas_state": "cold-phase-at-load",
            "observation": self.observation,
            "model": self.model,
            "fit": self.fit,
            "attribution": self.attribution,
            "length_kpc": self.sightlines.length_kpc,
            "num_samples": self.sightlines.num_samples,
        });
        sha256_hex(canon.to_string().as_bytes())
    }
}

#[derive(Debug, Clone)]
pub struct PlanObject {
    pub id: String,
    pub suite: String,
    pub source: Source,
    pub base_url: Option<String>,
    pub bundle_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RayPlan {
    pub key: String,
    pub index: usize,
    pub object: PlanObject,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub inclination_deg: f64,
}

/// SplitMix64 stream seeded from a string tag, so every ray is reproducible on its own,
/// independent of how many other rays or objects the spec holds.
pub struct SplitMix(u64);

impl SplitMix {
    pub fn from_tag(tag: &str) -> Self {
        SplitMix(hash_u64(tag))
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in [0, 1).
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

pub fn hash_u64(tag: &str) -> u64 {
    let h = sha256_hex(tag.as_bytes());
    u64::from_str_radix(&h[..16], 16).unwrap_or(0)
}

impl Spec {
    /// Deterministic ray list. Same spec, same list, in the same order.
    pub fn plan(&self) -> Result<Vec<RayPlan>, String> {
        let objs = self.all_objects();
        let mut out: Vec<RayPlan> = Vec::new();
        let mut keys = BTreeSet::new();
        let sl = &self.sightlines;
        let mut push = |o: &PlanObject,
                        b: f64,
                        az: f64,
                        inc: f64,
                        draw: usize,
                        mode: &str|
         -> Result<(), String> {
            // A different bundle is a different ray; the extra parts are absent (key unchanged) when unset.
            let bundle = [("base", &o.base_url), ("bundle", &o.bundle_url)]
                .iter()
                .filter_map(|(k, v)| v.as_ref().map(|v| format!("|{k}={v}")))
                .collect::<String>();
            let tag = format!(
                "{}|{}|{mode}|{b:.9}|{az:.9}|{inc:.9}|{:.6}|{draw}{bundle}",
                o.id,
                o.source.as_str(),
                sl.length_kpc
            );
            let key = sha256_hex(tag.as_bytes())[..20].to_string();
            if !keys.insert(key.clone()) {
                return Err(format!(
                    "duplicate sightline for object '{}' (b={b}, azimuth={az}, inclination={inc}); remove repeated values",
                    o.id
                ));
            }
            let index = out.len();
            out.push(RayPlan {
                key,
                index,
                object: o.clone(),
                b_kpc: b,
                azimuth_deg: az,
                inclination_deg: inc,
            });
            Ok(())
        };
        if let Some(r) = &sl.random {
            let area = r.b_distribution.as_deref().unwrap_or("area") == "area";
            for o in &objs {
                for d in 0..r.count {
                    let mut g = SplitMix::from_tag(&format!(
                        "{}|{}|{}|{d}",
                        r.seed,
                        o.id,
                        o.source.as_str()
                    ));
                    let u = g.unit();
                    let b = if area {
                        (r.b_min_kpc.powi(2) + u * (r.b_max_kpc.powi(2) - r.b_min_kpc.powi(2)))
                            .sqrt()
                    } else {
                        r.b_min_kpc + u * (r.b_max_kpc - r.b_min_kpc)
                    };
                    let az = g.unit() * 360.0;
                    let inc = if r.isotropic_inclination {
                        (1.0 - 2.0 * g.unit()).acos().to_degrees()
                    } else {
                        r.inclination_deg.unwrap_or(60.0)
                    };
                    push(o, b, az, inc, d, "random")?;
                }
            }
        } else if let Some(bv) = &sl.impact_kpc {
            let bs = bv.expand("sightlines.impact_kpc")?;
            let azs = match &sl.azimuth_deg {
                Some(v) => v.expand("sightlines.azimuth_deg")?,
                None => vec![0.0],
            };
            let incs = match &sl.inclination_deg {
                Some(v) => v.expand("sightlines.inclination_deg")?,
                None => vec![60.0],
            };
            for o in &objs {
                for &b in &bs {
                    for &az in &azs {
                        for &inc in &incs {
                            push(o, b, az, inc, 0, "grid")?;
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// Per-ray noise seed: independent of other rays, reproducible from the spec alone.
    pub fn ray_noise_seed(&self, ray_key: &str) -> u64 {
        hash_u64(&format!("{}|{ray_key}", self.observation.noise_seed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub const GOOD: &str = r#"
[survey]
name = "t"
[[object]]
id = "cgm-1"
[sightlines]
impact_kpc = [20, 50]
azimuth_deg = { min = 0, max = 360, count = 4, endpoint = false }
[observation]
ions = ["HI", "OVI"]
resolving_power = 20000
"#;

    #[test]
    fn good_spec_parses_and_plans_grid() {
        let s = Spec::parse(GOOD).unwrap();
        let p = s.plan().unwrap();
        assert_eq!(p.len(), 2 * 4);
        let az: Vec<f64> = p.iter().take(4).map(|r| r.azimuth_deg).collect();
        assert_eq!(az, vec![0.0, 90.0, 180.0, 270.0]);
    }

    #[test]
    fn errors_are_aggregated_and_specific() {
        let bad = GOOD
            .replace("\"OVI\"", "\"Zz\"")
            .replace("resolving_power = 20000", "resolving_power = -3\nsnr = -1");
        let m = Spec::parse(&bad).unwrap_err();
        assert!(m.contains("unknown ion 'Zz'"), "{m}");
        assert!(m.contains("resolving_power must be in"), "{m}");
        assert!(m.contains("snr must be in"), "{m}");
        assert!(m.contains("3 problems"), "{m}");
    }

    #[test]
    fn unknown_keys_and_missing_sections_are_rejected() {
        let m = Spec::parse(&GOOD.replace("[observation]", "[observation]\nfoo = 1")).unwrap_err();
        assert!(m.contains("foo"), "{m}");
        let m = Spec::parse("[survey]\nname = \"t\"").unwrap_err();
        assert!(m.contains("sightlines"), "{m}");
    }

    #[test]
    fn grid_and_random_are_exclusive_and_one_is_required() {
        let both =
            GOOD.to_string() + "\n[sightlines.random]\ncount = 3\nb_max_kpc = 100\nseed = 1\n";
        assert!(Spec::parse(&both).unwrap_err().contains("not both"));
        let neither = GOOD.replace("impact_kpc = [20, 50]\n", "");
        assert!(Spec::parse(&neither)
            .unwrap_err()
            .contains("give impact_kpc"));
    }

    #[test]
    fn duplicate_values_and_objects_are_rejected() {
        let dup = GOOD.replace("[20, 50]", "[20, 20]");
        assert!(Spec::parse(&dup)
            .unwrap_err()
            .contains("duplicate sightline"));
        let dup = GOOD.replace(
            "[[object]]\nid = \"cgm-1\"",
            "[[object]]\nid = \"cgm-1\"\n[[object]]\nid = \"cgm-1\"",
        );
        assert!(Spec::parse(&dup).unwrap_err().contains("listed twice"));
    }

    #[test]
    fn ranges_expand_inclusively_and_log() {
        let r = Values::Range(RangeSpec {
            min: 10.0,
            max: 50.0,
            step: Some(10.0),
            count: None,
            spacing: None,
            endpoint: true,
        });
        assert_eq!(r.expand("x").unwrap(), vec![10.0, 20.0, 30.0, 40.0, 50.0]);
        let l = Values::Range(RangeSpec {
            min: 10.0,
            max: 1000.0,
            step: None,
            count: Some(3),
            spacing: Some("log".into()),
            endpoint: true,
        });
        let v = l.expand("x").unwrap();
        assert!((v[1] - 100.0).abs() < 1e-9 && (v[2] - 1000.0).abs() < 1e-6);
        let bad = Values::Range(RangeSpec {
            min: 1.0,
            max: 2.0,
            step: Some(1.0),
            count: Some(2),
            spacing: None,
            endpoint: true,
        });
        assert!(bad.expand("x").is_err());
    }

    #[test]
    fn random_rays_are_deterministic_and_independent_of_other_objects() {
        let txt = r#"
[survey]
name = "r"
[[object]]
id = "cgm-1"
[[object]]
id = "cgm-2"
[sightlines.random]
count = 5
b_max_kpc = 200
seed = 7
[observation]
ions = ["OVI"]
resolving_power = 20000
"#;
        let a = Spec::parse(txt).unwrap().plan().unwrap();
        let b = Spec::parse(txt).unwrap().plan().unwrap();
        assert_eq!(
            a.iter().map(|r| (&r.key, r.b_kpc)).collect::<Vec<_>>(),
            b.iter().map(|r| (&r.key, r.b_kpc)).collect::<Vec<_>>()
        );
        // Dropping the second object leaves the first object's rays untouched.
        let one = Spec::parse(&txt.replace("[[object]]\nid = \"cgm-2\"\n", ""))
            .unwrap()
            .plan()
            .unwrap();
        assert_eq!(one.len(), 5);
        for (x, y) in one.iter().zip(a.iter()) {
            assert_eq!(
                (x.key.as_str(), x.b_kpc, x.azimuth_deg),
                (y.key.as_str(), y.b_kpc, y.azimuth_deg)
            );
        }
        // A different seed changes the sightlines.
        let c = Spec::parse(&txt.replace("seed = 7", "seed = 8"))
            .unwrap()
            .plan()
            .unwrap();
        assert_ne!(a[0].b_kpc, c[0].b_kpc);
        assert!(a
            .iter()
            .all(|r| r.b_kpc >= 0.0 && r.b_kpc < 200.0 && r.azimuth_deg < 360.0));
    }

    #[test]
    fn noise_seed_is_per_ray_and_stable() {
        let s = Spec::parse(GOOD).unwrap();
        let p = s.plan().unwrap();
        assert_eq!(s.ray_noise_seed(&p[0].key), s.ray_noise_seed(&p[0].key));
        assert_ne!(s.ray_noise_seed(&p[0].key), s.ray_noise_seed(&p[1].key));
        let mut s2 = s.clone();
        s2.observation.noise_seed = 1;
        assert_ne!(s.ray_noise_seed(&p[0].key), s2.ray_noise_seed(&p[0].key));
    }

    #[test]
    fn physics_hash_ignores_sightlines_but_not_observation() {
        let a = Spec::parse(GOOD).unwrap();
        let b = Spec::parse(&GOOD.replace("[20, 50]", "[20, 50, 80]")).unwrap();
        assert_eq!(a.physics_hash("1"), b.physics_hash("1"));
        let c = Spec::parse(&GOOD.replace("20000", "30000")).unwrap();
        assert_ne!(a.physics_hash("1"), c.physics_hash("1"));
        assert_ne!(a.physics_hash("1"), a.physics_hash("2"));
        // the hash this spec had before hosted cells followed the cold-phase rule
        let before = serde_json::json!({
            "engine": "1", "observation": a.observation, "model": a.model, "fit": a.fit, "attribution": a.attribution,
            "length_kpc": a.sightlines.length_kpc, "num_samples": a.sightlines.num_samples,
        });
        assert_ne!(a.physics_hash("1"), sha256_hex(before.to_string().as_bytes()));
    }

    /// A run started with an explicit or an older default turbulence never resumes with another: its
    /// rays carry a different hash, so they are cast again rather than mixed.
    #[test]
    fn b_turb_default_is_the_engines_and_is_part_of_the_resume_hash() {
        let absent = Spec::parse(GOOD).unwrap();
        assert_eq!(absent.observation.b_turb_kms, cgs_core::voigt::DEFAULT_B_TURB_KMS);
        let with = |b: &str| {
            Spec::parse(&GOOD.replace("[observation]", &format!("[observation]\nb_turb_kms = {b}"))).unwrap()
        };
        assert_eq!(with("5").observation.b_turb_kms, 5.0);
        assert_eq!(absent.physics_hash("1"), with("0").physics_hash("1"));
        assert_ne!(absent.physics_hash("1"), with("5").physics_hash("1"));
        assert_eq!(crate::survey_run::record::synthesis_json(&with("5"), 1)["b_turb_kms"], 5.0);
    }

    #[test]
    fn standin_objects_are_listed() {
        let t = GOOD.replace("id = \"cgm-1\"", "id = \"cgm-1\"\nsource = \"procedural\"");
        assert_eq!(
            Spec::parse(&t).unwrap().standin_objects(),
            vec!["cgm-1".to_string()]
        );
    }
}
