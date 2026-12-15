//! `cgs survey run spec.toml`: batch sightline surveys with fits, resume, a data-validity gate and provenance.
//!
//! One record per ray (`rays/<key>.json`, written last and atomically) is the unit of resume. All tables are
//! rebuilt from the records, in plan order, so the outputs do not depend on worker count, sharding or on which
//! machine produced a ray.

use crate::survey_out::{
    covering_edges, covering_latex, covering_table, quicklook_svg, write_atomic, write_npz, Cell,
    CoverPoint, LogNPoint, Table, Ty,
};
use crate::survey_spec::{
    build_plan, expand_targets, parse_spec, RayJob, SurveySpec, Target, TargetKind, SPEC_SCHEMA,
};
use crate::CliError;
use cgs_core::{sha256_file_hex, sha256_hex, CitationContext, GasSnapshot, ENGINE_VERSION};
use cgs_server::{invoke_local_api_json, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub const RECORD_SCHEMA: &str = "cgs-survey-ray/1";
pub const REAL: &str = "real_cells";
pub const STAND_IN: &str = "stand_in";

#[derive(Debug, Clone)]
pub struct RunOptions {
    pub spec_path: PathBuf,
    pub out: PathBuf,
    pub workers: usize,
    pub url: Option<String>,
    pub token: Option<String>,
    pub timeout_ms: u64,
    pub allow_standin: bool,
    pub shard: Option<(usize, usize)>,
    pub aggregate_only: bool,
    pub slurm_script: bool,
    pub dry_run: bool,
    pub json: bool,
}

pub fn parse_shard(raw: &str) -> Result<(usize, usize), String> {
    let (i, n) = raw
        .split_once('/')
        .ok_or_else(|| format!("--shard expects I/N (for example 0/4), got '{raw}'"))?;
    let i: usize = i
        .trim()
        .parse()
        .map_err(|_| format!("--shard index '{i}' is not a number"))?;
    let n: usize = n
        .trim()
        .parse()
        .map_err(|_| format!("--shard count '{n}' is not a number"))?;
    if n == 0 || i >= n {
        return Err(format!("--shard needs 0 <= I < N, got {i}/{n}"));
    }
    Ok((i, n))
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FitComponent {
    pub log_n: f64,
    pub b_kms: f64,
    pub v_kms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct IonRecord {
    pub name: String,
    pub label: String,
    pub lambda_a: f64,
    pub log_n_true: Option<f64>,
    pub ew_ma: f64,
    pub ew_err_ma: f64,
    pub dv90_kms: f64,
    pub v_centroid_kms: f64,
    pub log_n_aod: f64,
    pub log_n_aod_err: f64,
    pub saturated: bool,
    pub fitted: bool,
    pub fit_reduced_chi2: Option<f64>,
    pub components: Vec<FitComponent>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RayRecord {
    pub schema: String,
    pub key: String,
    pub target: String,
    pub validity: String,
    pub source: String,
    pub data_provenance: String,
    pub b_value: f64,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub inclination_deg: f64,
    pub noise_seed: u64,
    pub bundle_url: Option<String>,
    pub snapshot_source: String,
    pub ionization_model: String,
    pub hi_source: String,
    pub abundance_source: String,
    pub num_cells: u64,
    pub total_nh_cm2: f64,
    pub anomalies: usize,
    pub ions: Vec<IonRecord>,
    pub attribution: Option<Value>,
}

/// What a response says it was cast on. Fails closed: a response without the provenance fields is refused.
pub fn classify_validity(body: &Value) -> Result<&'static str, String> {
    let prov = body.get("data_provenance").and_then(Value::as_str);
    let synthetic = body.get("synthetic").and_then(Value::as_bool);
    match (prov, synthetic) {
        (Some("simulation_cells"), Some(true)) => Err(
            "response claims data_provenance simulation_cells but synthetic true; refusing to classify".to_string(),
        ),
        (Some("simulation_cells"), Some(false)) => Ok(REAL),
        (Some("procedural_stand_in"), _) | (Some(_), Some(true)) => Ok(STAND_IN),
        _ => Err(
            "response lacks data_provenance or synthetic, so the validity of the cells cannot be established; refusing to record this ray"
                .to_string(),
        ),
    }
}

fn opt_f(v: &Value) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite())
}

/// Named float64 vectors of one ray's spectra, destined for its `.npz`.
pub type NpzArrays = Vec<(String, Vec<f64>)>;

pub fn record_from_response(
    job: &RayJob,
    target: &Target,
    body: &Value,
    ions: &[String],
    ionization: &str,
) -> Result<(RayRecord, NpzArrays), String> {
    let validity = classify_validity(body)?;
    let spectra = body
        .get("spectra")
        .and_then(Value::as_array)
        .ok_or("response has no spectra array")?;
    let mut ion_records = Vec::new();
    let mut arrays: Vec<(String, Vec<f64>)> = Vec::new();
    for want in ions {
        let s = spectra
            .iter()
            .find(|s| s.get("name").and_then(Value::as_str) == Some(want.as_str()))
            .ok_or_else(|| format!("response is missing the spectrum of {want}"))?;
        let k = s
            .get("kinematics")
            .ok_or_else(|| format!("{want}: response has no kinematics"))?;
        let num = |v: &Value, f: &str| -> Result<f64, String> {
            v.get(f)
                .and_then(Value::as_f64)
                .ok_or_else(|| format!("{want}: field {f} missing or not finite"))
        };
        let fit = s.get("voigt_fit").filter(|f| !f.is_null());
        let components: Vec<FitComponent> = fit
            .and_then(|f| f.get("components"))
            .and_then(Value::as_array)
            .map(|cs| {
                cs.iter()
                    .filter_map(|c| {
                        Some(FitComponent {
                            log_n: c.get("log10_n_cm2")?.as_f64()?,
                            b_kms: c.get("b_kms")?.as_f64()?,
                            v_kms: c.get("v_center_kms")?.as_f64()?,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        ion_records.push(IonRecord {
            name: want.clone(),
            label: s
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            lambda_a: num(s, "lambda_a")?,
            log_n_true: s.get("log10_n_cm2").and_then(opt_f),
            ew_ma: num(k, "ew_ma")?,
            ew_err_ma: num(k, "ew_err_ma")?,
            dv90_kms: num(k, "dv90_kms")?,
            v_centroid_kms: num(k, "v_centroid_kms")?,
            log_n_aod: num(k, "log_n_aod")?,
            log_n_aod_err: k
                .get("log_n_aod_err")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            saturated: k.get("saturated").and_then(Value::as_bool).unwrap_or(false),
            fitted: fit.is_some(),
            fit_reduced_chi2: fit.and_then(|f| f.get("reduced_chi2")).and_then(opt_f),
            components,
        });
        let arr = |field: &str| -> Option<Vec<f64>> {
            let a = s.get(field)?.as_array()?;
            if a.is_empty() {
                return None;
            }
            Some(a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect())
        };
        for (field, suffix) in [
            ("velocity_kms", "velocity_kms"),
            ("flux_observed", "flux_observed"),
            ("flux_err", "flux_err"),
            ("flux_lsf", "flux_lsf"),
        ] {
            if let Some(v) = arr(field) {
                arrays.push((format!("{want}_{suffix}"), v));
            }
        }
        if let Some(v) = fit
            .and_then(|f| f.get("model_flux"))
            .and_then(Value::as_array)
        {
            if !v.is_empty() {
                arrays.push((
                    format!("{want}_fit_model"),
                    v.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect(),
                ));
            }
        }
    }
    let text = |f: &str| {
        body.get(f)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let record = RayRecord {
        schema: RECORD_SCHEMA.to_string(),
        key: job.key.clone(),
        target: target.id.clone(),
        validity: validity.to_string(),
        source: text("source"),
        data_provenance: text("data_provenance"),
        b_value: job.b_value,
        b_kpc: job.b_kpc,
        azimuth_deg: job.azimuth_deg,
        inclination_deg: job.inclination_deg,
        noise_seed: job.noise_seed,
        bundle_url: body
            .get("bundle_url")
            .and_then(Value::as_str)
            .map(str::to_string),
        snapshot_source: text("snapshot_source"),
        ionization_model: ionization.to_string(),
        hi_source: text("hi_source"),
        abundance_source: text("abundance_source"),
        num_cells: body
            .get("num_cells_intersected")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        total_nh_cm2: body
            .get("total_nh_cm2")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        anomalies: body
            .get("anomalies")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        ions: ion_records,
        attribution: body.get("attribution").filter(|a| !a.is_null()).cloned(),
    };
    Ok((record, arrays))
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

fn synthesis_json(spec: &SurveySpec, job: &RayJob) -> Value {
    let o = &spec.observation;
    json!({
        "v_min_kms": o.v_min_kms,
        "v_max_kms": o.v_max_kms,
        "num_pixels": o.num_pixels,
        "b_turb_kms": o.b_turb_kms,
        "resolving_power": o.resolving_power,
        "resolving_power_euv": o.resolving_power_euv,
        "resolving_power_xray": o.resolving_power_xray,
        "snr": o.snr,
        "noise_seed": job.noise_seed,
        "run_voigt_fit": spec.fit.voigt,
    })
}

fn attribution_json(spec: &SurveySpec) -> Value {
    spec.attribution.as_ref().map_or(Value::Null, |a| {
        json!({"ion": a.ion, "v_lo_kms": a.v_lo_kms, "v_hi_kms": a.v_hi_kms, "cell_profiles": a.cell_profiles})
    })
}

pub fn hosted_request(spec: &SurveySpec, target: &Target, job: &RayJob) -> Value {
    let TargetKind::Hosted {
        object_id,
        base_url,
        bundle_url,
        scale,
        prefer_local,
    } = &target.kind
    else {
        unreachable!("hosted_request on a local target");
    };
    let (p0, p1) = crate::hosted_endpoints_from_b_kpc(
        job.b_kpc,
        spec.sightlines.length_kpc,
        job.azimuth_deg,
        job.inclination_deg,
    );
    let mut body = json!({
        "object_id": object_id,
        "p0": p0,
        "p1": p1,
        "num_samples": spec.sightlines.num_samples,
        "ions": spec.observation.ions,
        "synthesis": synthesis_json(spec, job),
        "model": spec.model.ionization,
        "hi_model": spec.model.hi_model,
        "include_samples": false,
        "include_flux_true": false,
        "include_flux_lsf": true,
        "include_absorbers": false,
        "prefer_local": prefer_local,
    });
    let m = body.as_object_mut().expect("object");
    for (k, v) in [
        ("base_url", base_url),
        ("bundle_url", bundle_url),
        ("scale", scale),
    ] {
        if let Some(v) = v {
            m.insert(k.to_string(), json!(v));
        }
    }
    let attr = attribution_json(spec);
    if !attr.is_null() {
        m.insert("attribution".to_string(), attr);
    }
    body
}

pub fn local_request(spec: &SurveySpec, job: &RayJob) -> Value {
    let (p0, p1) = crate::hosted_endpoints_from_b_kpc(
        job.b_kpc,
        spec.sightlines.length_kpc,
        job.azimuth_deg,
        job.inclination_deg,
    );
    let d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    let mut body = json!({
        "ray": {
            "origin_kpc": p0,
            "direction": [d[0] / len, d[1] / len, d[2] / len],
            "length_kpc": len,
            "num_samples": spec.sightlines.num_samples,
            "step_kpc": null,
            "redshift": null,
            "hubble_flow": false,
        },
        "synthesis": synthesis_json(spec, job),
        "model": spec.model.ionization,
        "hi_model": spec.model.hi_model,
        "include_samples": false,
        "include_flux_true": false,
        "include_flux_lsf": true,
    });
    let attr = attribution_json(spec);
    if !attr.is_null() {
        body.as_object_mut()
            .expect("object")
            .insert("attribution".to_string(), attr);
    }
    body
}

// ---------------------------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------------------------

struct Ctx {
    spec: SurveySpec,
    targets: Vec<Target>,
    out: PathBuf,
    allow_standin: bool,
    remote: Option<(reqwest::Client, String, Option<String>)>,
    /// Per local-snapshot target: the loaded engine state.
    local_states: BTreeMap<usize, AppState>,
    state_for_hosted: AppState,
    stop: std::sync::atomic::AtomicBool,
}

enum Outcome {
    Done,
    Unavailable(String),
    Refused(String),
    Failed(String),
}

fn record_path(out: &Path, key: &str) -> PathBuf {
    out.join("rays").join(format!("{key}.json"))
}

fn load_record(out: &Path, key: &str) -> Option<RayRecord> {
    let text = std::fs::read_to_string(record_path(out, key)).ok()?;
    let rec: RayRecord = serde_json::from_str(&text).ok()?;
    (rec.schema == RECORD_SCHEMA && rec.key == key).then_some(rec)
}

async fn run_one(ctx: Arc<Ctx>, job: RayJob) -> Outcome {
    let target = &ctx.targets[job.target];
    let (code, body) = match &target.kind {
        TargetKind::Hosted { .. } => {
            let req = hosted_request(&ctx.spec, target, &job);
            match &ctx.remote {
                Some((client, endpoint, token)) => {
                    match crate::send_hosted_raycast_http(client, endpoint, token.as_deref(), &req)
                        .await
                    {
                        Ok((c, b, _, _)) => (c, b),
                        Err(e) => return Outcome::Failed(e.to_string()),
                    }
                }
                None => match invoke_local_api_json(
                    ctx.state_for_hosted.clone(),
                    "POST",
                    "/api/hosted/raycast",
                    Some(req),
                )
                .await
                {
                    Ok(r) => r,
                    Err(e) => return Outcome::Failed(e),
                },
            }
        }
        TargetKind::Local { .. } => {
            let state = ctx
                .local_states
                .get(&job.target)
                .expect("local state loaded")
                .clone();
            match invoke_local_api_json(
                state,
                "POST",
                "/api/raycast",
                Some(local_request(&ctx.spec, &job)),
            )
            .await
            {
                Ok(r) => r,
                Err(e) => return Outcome::Failed(e),
            }
        }
    };
    if matches!(target.kind, TargetKind::Hosted { .. })
        && crate::is_hosted_raycast_unavailable(&body)
    {
        let why = body
            .get("fallback_reason")
            .or_else(|| body.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("no real-cell bundle available")
            .to_string();
        return Outcome::Unavailable(format!("{}: {why}", job.key));
    }
    if code >= 400 {
        let msg = body
            .get("error")
            .and_then(Value::as_str)
            .map_or_else(|| body.to_string(), str::to_string);
        // 4xx means the request itself is wrong, so every other ray would fail the same way.
        return if code < 500 {
            Outcome::Refused(format!("{}: HTTP {code}: {msg}", job.key))
        } else {
            Outcome::Failed(format!("{}: HTTP {code}: {msg}", job.key))
        };
    }
    let (record, arrays) = match record_from_response(
        &job,
        target,
        &body,
        &ctx.spec.observation.ions,
        &ctx.spec.model.ionization,
    ) {
        Ok(r) => r,
        Err(e) => return Outcome::Refused(format!("{}: {e}", job.key)),
    };
    if record.validity == STAND_IN && !ctx.allow_standin {
        return Outcome::Refused(format!(
            "{}: the cells are a procedural stand-in, not simulation data; nothing was recorded. Pass --allow-standin to keep stand-in rays, labelled and never pooled with real cells",
            job.key
        ));
    }
    if ctx.spec.output.spectra == "npz" {
        let p = ctx.out.join("spectra").join(format!("{}.npz", job.key));
        if let Err(e) = write_npz(&p, &arrays) {
            return Outcome::Failed(format!("{}: {e}", job.key));
        }
    }
    let text = match serde_json::to_string(&record) {
        Ok(t) => t,
        Err(e) => return Outcome::Failed(format!("{}: {e}", job.key)),
    };
    // The record is written last: a ray without it is simply done again on resume.
    match write_atomic(&record_path(&ctx.out, &job.key), text.as_bytes()) {
        Ok(()) => Outcome::Done,
        Err(e) => Outcome::Failed(format!("{}: {e}", job.key)),
    }
}

#[derive(Default)]
struct RunTally {
    done: usize,
    skipped: usize,
    unavailable: Vec<String>,
    failed: Vec<String>,
    refused: Option<String>,
}

async fn execute(ctx: &Arc<Ctx>, pending: Vec<RayJob>, workers: usize, tally: &mut RunTally) {
    use std::sync::atomic::Ordering;
    let sem = Arc::new(tokio::sync::Semaphore::new(workers.max(1)));
    // Group by target so that each bundle is fetched and indexed once, by a single ray, before the fan-out.
    let mut by_target: BTreeMap<usize, Vec<RayJob>> = BTreeMap::new();
    for j in pending {
        by_target.entry(j.target).or_default().push(j);
    }
    for (_, jobs) in by_target {
        let mut jobs = jobs.into_iter();
        let mut set = tokio::task::JoinSet::new();
        let mut first = true;
        loop {
            if ctx.stop.load(Ordering::SeqCst) {
                break;
            }
            let Some(job) = jobs.next() else { break };
            if first {
                first = false;
                let r = run_one(ctx.clone(), job).await;
                absorb(ctx, r, tally);
                continue;
            }
            let permit = sem.clone().acquire_owned().await.expect("semaphore open");
            let ctx2 = ctx.clone();
            set.spawn(async move {
                let r = run_one(ctx2, job).await;
                drop(permit);
                r
            });
            // Collect finished tasks promptly so a refusal stops dispatch early.
            while let Some(done) = set.try_join_next() {
                absorb(
                    ctx,
                    done.unwrap_or_else(|e| Outcome::Failed(format!("worker panicked: {e}"))),
                    tally,
                );
            }
        }
        while let Some(done) = set.join_next().await {
            absorb(
                ctx,
                done.unwrap_or_else(|e| Outcome::Failed(format!("worker panicked: {e}"))),
                tally,
            );
        }
        if ctx.stop.load(Ordering::SeqCst) {
            break;
        }
    }
}

fn absorb(ctx: &Ctx, outcome: Outcome, tally: &mut RunTally) {
    match outcome {
        Outcome::Done => tally.done += 1,
        Outcome::Unavailable(m) => tally.unavailable.push(m),
        Outcome::Failed(m) => tally.failed.push(m),
        Outcome::Refused(m) => {
            ctx.stop.store(true, std::sync::atomic::Ordering::SeqCst);
            tally.refused.get_or_insert(m);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

const RAYS_SCHEMA: &[(&str, Ty)] = &[
    ("ray_key", Ty::Str),
    ("target", Ty::Str),
    ("validity", Ty::Str),
    ("b_value", Ty::F64),
    ("b_kpc", Ty::F64),
    ("azimuth_deg", Ty::F64),
    ("inclination_deg", Ty::F64),
    ("noise_seed", Ty::Str),
    ("ion", Ty::Str),
    ("lambda_a", Ty::F64),
    ("log_n_true", Ty::F64),
    ("ew_ma", Ty::F64),
    ("ew_err_ma", Ty::F64),
    ("dv90_kms", Ty::F64),
    ("v_centroid_kms", Ty::F64),
    ("log_n_aod", Ty::F64),
    ("log_n_aod_err", Ty::F64),
    ("saturated", Ty::Bool),
    ("detected", Ty::Bool),
    ("n_fit_components", Ty::I64),
    ("fit_reduced_chi2", Ty::F64),
    ("num_cells", Ty::I64),
    ("total_nh_cm2", Ty::F64),
    ("anomalies", Ty::I64),
    ("bundle_url", Ty::Str),
];

const COMPONENTS_SCHEMA: &[(&str, Ty)] = &[
    ("ray_key", Ty::Str),
    ("target", Ty::Str),
    ("validity", Ty::Str),
    ("b_kpc", Ty::F64),
    ("ion", Ty::Str),
    ("component", Ty::I64),
    ("log_n", Ty::F64),
    ("b_kms", Ty::F64),
    ("v_kms", Ty::F64),
    ("fit_reduced_chi2", Ty::F64),
];

/// Observational detection: significant equivalent width (when noisy) and an AOD column above the threshold.
pub fn is_detected(ion: &IonRecord, log_n_min: f64, sigma: f64, noisy: bool) -> bool {
    let significant = !noisy || (ion.ew_err_ma > 0.0 && ion.ew_ma / ion.ew_err_ma >= sigma);
    significant && ion.log_n_aod.is_finite() && ion.log_n_aod != 0.0 && ion.log_n_aod >= log_n_min
}

pub struct Tables {
    pub rays: Table,
    pub components: Table,
    pub covering: Table,
    pub logn_points: Vec<LogNPoint>,
}

pub fn build_tables(spec: &SurveySpec, records: &[RayRecord]) -> Tables {
    let noisy = spec.observation.snr.is_some();
    let c = &spec.covering;
    let mut rays = Table::new(RAYS_SCHEMA);
    let mut comps = Table::new(COMPONENTS_SCHEMA);
    let mut cover_points = Vec::new();
    let mut logn_points = Vec::new();
    for r in records {
        let validity: &'static str = if r.validity == STAND_IN {
            STAND_IN
        } else {
            REAL
        };
        for ion in &r.ions {
            let detected = is_detected(ion, c.log_n_min, c.sigma, noisy);
            cover_points.push(CoverPoint {
                validity,
                ion: ion.name.clone(),
                b_value: r.b_value,
                detected,
            });
            logn_points.push(LogNPoint {
                ion: ion.name.clone(),
                b_value: r.b_value,
                log_n: ion.log_n_aod,
                detected,
                stand_in: validity == STAND_IN,
            });
            rays.push(vec![
                Cell::s(r.key.clone()),
                Cell::s(r.target.clone()),
                Cell::s(r.validity.clone()),
                Cell::f(r.b_value),
                Cell::f(r.b_kpc),
                Cell::f(r.azimuth_deg),
                Cell::f(r.inclination_deg),
                Cell::s(r.noise_seed.to_string()),
                Cell::s(ion.name.clone()),
                Cell::f(ion.lambda_a),
                Cell::of(ion.log_n_true),
                Cell::f(ion.ew_ma),
                Cell::f(ion.ew_err_ma),
                Cell::f(ion.dv90_kms),
                Cell::f(ion.v_centroid_kms),
                // The engine reports 0.0 when the AOD integral is empty; that is "no measurement", not 1 cm^-2.
                if ion.log_n_aod == 0.0 {
                    Cell::Null
                } else {
                    Cell::f(ion.log_n_aod)
                },
                Cell::f(ion.log_n_aod_err),
                Cell::B(ion.saturated),
                Cell::B(detected),
                if ion.fitted {
                    Cell::I(ion.components.len() as i64)
                } else {
                    Cell::Null
                },
                Cell::of(ion.fit_reduced_chi2),
                Cell::I(r.num_cells as i64),
                Cell::f(r.total_nh_cm2),
                Cell::I(r.anomalies as i64),
                r.bundle_url.clone().map_or(Cell::Null, Cell::S),
            ]);
            for (ci, comp) in ion.components.iter().enumerate() {
                comps.push(vec![
                    Cell::s(r.key.clone()),
                    Cell::s(r.target.clone()),
                    Cell::s(r.validity.clone()),
                    Cell::f(r.b_kpc),
                    Cell::s(ion.name.clone()),
                    Cell::I(ci as i64),
                    Cell::f(comp.log_n),
                    Cell::f(comp.b_kms),
                    Cell::f(comp.v_kms),
                    Cell::of(ion.fit_reduced_chi2),
                ]);
            }
        }
    }
    let b_values: Vec<f64> = records.iter().map(|r| r.b_value).collect();
    let edges = covering_edges(&c.bins, c.n_bins, &b_values);
    let covering = covering_table(&cover_points, &edges, &spec.sightlines.b_unit);
    Tables {
        rays,
        components: comps,
        covering,
        logn_points,
    }
}

// ---------------------------------------------------------------------------------------------
// Methods paragraph
// ---------------------------------------------------------------------------------------------

pub fn methods_text(
    spec: &SurveySpec,
    targets: &[Target],
    records: &[RayRecord],
    allow_standin: bool,
) -> (String, String) {
    let o = &spec.observation;
    let n_stand = records.iter().filter(|r| r.validity == STAND_IN).count();
    let n_real = records.len() - n_stand;
    let suites: Vec<String> = {
        let mut s: Vec<String> = targets.iter().filter_map(|t| t.suite.clone()).collect();
        s.sort();
        s.dedup();
        s
    };
    let ctx = CitationContext {
        suite: suites.join(" "),
        scale: "CGM".to_string(),
        galaxy_label: targets.first().map(|t| t.id.clone()).unwrap_or_default(),
        redshift: 0.0,
        cloudy_model: spec.model.ionization.clone(),
        render_mode: "sightline_survey".to_string(),
        active_overlays: Vec::new(),
        active_modules: vec!["voronoi".to_string()],
        include_vo_interop: false,
    };
    let cites = cgs_core::generate_citations(&ctx);
    let sightlines = match (&spec.sightlines.b, &spec.sightlines.b_range, &spec.sightlines.random) {
        (_, _, Some(r)) => format!(
            "{} random impact parameters per object drawn uniformly in projected area between {} and {} {}",
            r.count,
            r.b_min,
            r.b_max,
            spec.sightlines.b_unit
        ),
        _ => format!(
            "a grid of impact parameters in {} (azimuths {:?} deg, inclinations {:?} deg)",
            spec.sightlines.b_unit, spec.sightlines.azimuth_deg, spec.sightlines.inclination_deg
        ),
    };
    let snr = o.snr.map_or("noiseless".to_string(), |s| {
        format!("S/N = {s} per resolution element")
    });
    let inst = o
        .instrument
        .as_deref()
        .map(|i| format!(" ({i})"))
        .unwrap_or_default();
    let fit = if spec.fit.voigt {
        "Each spectrum was fitted with the automatic multi-component Voigt fitter of the HaloSight engine; the fitted $\\log N$, $b$ and $v$ of every component are tabulated."
    } else {
        "No profile fits were made."
    };
    let mut p = String::new();
    p.push_str("% Generated by cgs survey run. Check every statement against the spec before submission.\n");
    if n_stand > 0 {
        p.push_str(&format!(
            "% WARNING: {n_stand} of {} rays were cast on a procedural stand-in, not simulation cells (allow_standin = {allow_standin}). Do not publish those rays as simulation results.\n",
            records.len()
        ));
    }
    p.push_str(&format!(
        "We cast {} sightlines ({n_real} through simulation gas cells{}) through {} object{} with {sightlines}. ",
        records.len(),
        if n_stand > 0 { format!(", {n_stand} through a procedural stand-in") } else { String::new() },
        targets.len(),
        if targets.len() == 1 { "" } else { "s" },
    ));
    p.push_str(&format!(
        "Absorption spectra of {} were synthesised with Voigt profiles over $[{}, {}]$ km s$^{{-1}}$, convolved with a Gaussian line-spread function of resolving power $R = {}${inst}, with {snr} and photon noise seeded per sightline from the survey seed {}. ",
        o.ions.join(", "),
        o.v_min_kms,
        o.v_max_kms,
        o.resolving_power,
        spec.survey.seed,
    ));
    p.push_str(&format!(
        "Ionisation states used the {} table with the H\\,\\textsc{{i}} fraction taken from `{}'. {fit} ",
        spec.model.ionization, spec.model.hi_model
    ));
    p.push_str(&format!(
        "An ion counts as detected when $\\log N_{{\\rm AOD}} \\ge {}${}, and covering fractions carry 68\\% Wilson intervals.\n\n",
        spec.covering.log_n_min,
        if o.snr.is_some() {
            format!(" and $W_r/\\sigma(W_r) \\ge {}$", spec.covering.sigma)
        } else {
            String::new()
        },
    ));
    if suites.is_empty() {
        p.push_str("% No simulation name was given for these targets (set target.simulation), so no simulation citation was added.\n");
    }
    p.push_str(
        "% Citations below come from the HaloSight registry for the settings of this run.\n",
    );
    p.push_str(&cites.methods_latex);
    p.push('\n');
    (p, cites.bibtex)
}

// ---------------------------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------------------------

/// The command line with any bearer token removed.
pub fn redact_command(args: &[String]) -> String {
    let mut out = Vec::with_capacity(args.len());
    let mut skip = false;
    for a in args {
        if skip {
            out.push("<redacted>".to_string());
            skip = false;
        } else if a == "--token" {
            out.push(a.clone());
            skip = true;
        } else if a.starts_with("--token=") {
            out.push("--token=<redacted>".to_string());
        } else {
            out.push(a.clone());
        }
    }
    out.join(" ")
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn git_commit() -> &'static str {
    option_env!("CGS_BUILD_GIT_SHA").unwrap_or("unknown")
}

const HF_PREFIX: &str = "https://huggingface.co/datasets/tanmay-starslab/";

fn data_manifest(targets: &[Target], records: &[RayRecord], remote: bool) -> Vec<Value> {
    let mut out = Vec::new();
    for t in targets {
        let recs: Vec<&RayRecord> = records.iter().filter(|r| r.target == t.id).collect();
        if recs.is_empty() {
            continue;
        }
        match &t.kind {
            TargetKind::Hosted { object_id, .. } => {
                let mut urls: Vec<String> =
                    recs.iter().filter_map(|r| r.bundle_url.clone()).collect();
                urls.sort();
                urls.dedup();
                for url in urls {
                    let local = url
                        .strip_prefix(HF_PREFIX)
                        .map(|suffix| crate::resolve_cache_dir(None).join("hf").join(suffix));
                    let (sha, bytes, note) = match (&local, remote) {
                        (_, true) => (None, None, "bundle was read by a remote server; its cache is not visible here"),
                        (Some(p), false) if p.is_file() => match sha256_file_hex(p) {
                            Ok(h) => (Some(h), std::fs::metadata(p).ok().map(|m| m.len()), ""),
                            Err(_) => (None, None, "cached bundle could not be read"),
                        },
                        _ => (None, None, "bundle is not in the local cache (bricked pack, or aggregated on another machine)"),
                    };
                    out.push(
                        json!({"target": t.id, "kind": "hosted_bundle", "object_id": object_id,
                        "url": url, "sha256": sha, "bytes": bytes, "note": note}),
                    );
                }
            }
            TargetKind::Local {
                snapshot,
                demo_cells,
            } => {
                let p = Path::new(snapshot);
                if p.is_file() {
                    out.push(json!({"target": t.id, "kind": "local_file", "path": snapshot,
                        "sha256": sha256_file_hex(p).ok(), "bytes": std::fs::metadata(p).ok().map(|m| m.len())}));
                } else {
                    out.push(
                        json!({"target": t.id, "kind": "procedural_preset", "preset": snapshot,
                        "demo_cells": demo_cells, "sha256": null,
                        "note": "generated by the engine, not a data file"}),
                    );
                }
            }
        }
    }
    out
}

fn file_entry(out: &Path, rel: &str) -> Value {
    let p = out.join(rel);
    match std::fs::read(&p) {
        Ok(b) => json!({"file": rel, "sha256": sha256_hex(&b), "bytes": b.len()}),
        Err(_) => json!({"file": rel, "sha256": null, "bytes": null}),
    }
}

// ---------------------------------------------------------------------------------------------
// SLURM
// ---------------------------------------------------------------------------------------------

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Two scripts: an array that runs one shard per task, and a merge that builds the tables. Never submitted.
pub fn slurm_scripts(
    spec: &SurveySpec,
    opts: &RunOptions,
    n_rays: usize,
) -> Result<(String, String), String> {
    let s = &spec.slurm;
    let spec_abs = std::fs::canonicalize(&opts.spec_path).map_err(|e| format!("spec path: {e}"))?;
    std::fs::create_dir_all(&opts.out).map_err(|e| format!("out dir: {e}"))?;
    let out_abs = std::fs::canonicalize(&opts.out).map_err(|e| format!("out dir: {e}"))?;
    for p in [&spec_abs, &out_abs] {
        if p.to_string_lossy().contains(['\n', '\r']) {
            return Err("paths with line breaks cannot be written into a batch script".to_string());
        }
    }
    let tasks = s
        .array_tasks
        .unwrap_or_else(|| n_rays.div_ceil(50).clamp(1, 20))
        .min(n_rays.max(1));
    let mut extra = String::new();
    if opts.allow_standin {
        extra.push_str(" --allow-standin");
    }
    if let Some(u) = &opts.url {
        extra.push_str(&format!(" --url {}", sh_quote(u)));
    }
    let name = &spec.survey.name;
    let common = format!(
        "#SBATCH --partition={}\n#SBATCH --qos={}\n#SBATCH --time={}\n",
        s.partition, s.qos, s.time
    );
    let slurm_dir = out_abs.join("slurm");
    let array = format!(
        "#!/usr/bin/env bash\n# Written by `cgs survey run --slurm-script`; review, then: sbatch {array_path}\n# Each task casts rays with index % {tasks} == its array index and resumes where an earlier task stopped.\n#SBATCH --job-name=cgs-survey-{name}\n{common}#SBATCH --cpus-per-task={cpus}\n#SBATCH --mem={mem}G\n#SBATCH --array=0-{last}\n#SBATCH --output={slurm_dir}/%x_%A_%a.out\nset -euo pipefail\ncgs survey run {spec} --out {out} --workers {cpus} --shard \"${{SLURM_ARRAY_TASK_ID}}/{tasks}\"{extra}\n",
        array_path = slurm_dir.join("survey_array.sbatch").display(),
        cpus = s.cpus,
        mem = s.mem_gb,
        last = tasks - 1,
        slurm_dir = slurm_dir.display(),
        spec = sh_quote(&spec_abs.to_string_lossy()),
        out = sh_quote(&out_abs.to_string_lossy()),
    );
    let merge = format!(
        "#!/usr/bin/env bash\n# Builds the tables, spectra index, methods text and provenance once every shard has finished:\n#   sbatch --dependency=afterok:<array job id> {merge_path}\n#SBATCH --job-name=cgs-survey-{name}-merge\n{common}#SBATCH --cpus-per-task=1\n#SBATCH --mem=4G\n#SBATCH --output={slurm_dir}/%x_%j.out\nset -euo pipefail\ncgs survey run {spec} --out {out} --aggregate-only{extra}\n",
        merge_path = slurm_dir.join("survey_merge.sbatch").display(),
        slurm_dir = slurm_dir.display(),
        spec = sh_quote(&spec_abs.to_string_lossy()),
        out = sh_quote(&out_abs.to_string_lossy()),
    );
    Ok((array, merge))
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

fn usage(msg: impl Into<String>) -> CliError {
    CliError::Usage(msg.into())
}

fn is_procedural_preset(name: &str) -> bool {
    GasSnapshot::load_preset(name, Some(8)).is_some()
}

pub async fn run_survey_spec(opts: RunOptions) -> Result<(), CliError> {
    let started = now_unix();
    let spec_text = std::fs::read_to_string(&opts.spec_path).map_err(|e| {
        usage(format!(
            "cannot read spec '{}': {e}",
            opts.spec_path.display()
        ))
    })?;
    let spec = parse_spec(&spec_text).map_err(usage)?;
    let targets = expand_targets(&spec).map_err(usage)?;
    let plan = build_plan(&spec, &targets).map_err(usage)?;

    // Gate, part one: a target that is a procedural preset by construction is refused before any work.
    if !opts.allow_standin {
        for t in &targets {
            if let TargetKind::Local { snapshot, .. } = &t.kind {
                if is_procedural_preset(snapshot) {
                    return Err(usage(format!(
                        "target '{}' is the procedural preset '{snapshot}', a stand-in rather than simulation data; refusing. Pass --allow-standin to run it, labelled and never pooled with real cells",
                        t.id
                    )));
                }
            }
        }
    }
    if opts.url.is_some()
        && targets
            .iter()
            .any(|t| matches!(t.kind, TargetKind::Local { .. }))
    {
        return Err(usage(
            "snapshot targets are cast in-process and cannot be combined with --url",
        ));
    }

    if opts.dry_run {
        let mut per: BTreeMap<&str, usize> = BTreeMap::new();
        for j in &plan {
            *per.entry(targets[j.target].id.as_str()).or_default() += 1;
        }
        if opts.json {
            println!(
                "{}",
                serde_json::to_string_pretty(
                    &json!({"rays": plan.len(), "targets": per, "first_keys": plan.iter().take(5).map(|j| &j.key).collect::<Vec<_>>()})
                )?
            );
        } else {
            println!(
                "Survey '{}': {} rays over {} targets (dry run, nothing cast)",
                spec.survey.name,
                plan.len(),
                targets.len()
            );
            for (t, n) in per {
                println!("  {t}: {n}");
            }
        }
        return Ok(());
    }
    if opts.slurm_script {
        let (array, merge) = slurm_scripts(&spec, &opts, plan.len()).map_err(usage)?;
        let dir = opts.out.join("slurm");
        std::fs::create_dir_all(&dir).map_err(|e| CliError::Runtime(format!("{e}")))?;
        write_atomic(&dir.join("survey_array.sbatch"), array.as_bytes())
            .map_err(CliError::Runtime)?;
        write_atomic(&dir.join("survey_merge.sbatch"), merge.as_bytes())
            .map_err(CliError::Runtime)?;
        println!(
            "Wrote {} and {} (not submitted)",
            dir.join("survey_array.sbatch").display(),
            dir.join("survey_merge.sbatch").display()
        );
        return Ok(());
    }

    for sub in ["rays", "spectra"] {
        std::fs::create_dir_all(opts.out.join(sub))
            .map_err(|e| CliError::Runtime(format!("{e}")))?;
    }
    write_atomic(&opts.out.join("spec.toml"), spec_text.as_bytes()).map_err(CliError::Runtime)?;

    // ---- cast ----
    let mut tally = RunTally::default();
    if !opts.aggregate_only {
        let mut pending: Vec<RayJob> = Vec::new();
        for j in &plan {
            if let Some((i, n)) = opts.shard {
                if j.index % n != i {
                    continue;
                }
            }
            if load_record(&opts.out, &j.key).is_some() {
                tally.skipped += 1;
            } else {
                pending.push(j.clone());
            }
        }
        let remote = match &opts.url {
            Some(u) => {
                let endpoint = crate::resolve_hosted_raycast_endpoint(u)?;
                let client = crate::build_remote_http_client(opts.timeout_ms)?;
                Some((
                    client,
                    endpoint,
                    crate::resolve_remote_auth_token(opts.token.as_deref()),
                ))
            }
            None => None,
        };
        let state_for_hosted = crate::local_app_state();
        let mut local_states = BTreeMap::new();
        for (ti, t) in targets.iter().enumerate() {
            if let TargetKind::Local {
                snapshot,
                demo_cells,
            } = &t.kind
            {
                if pending.iter().any(|j| j.target == ti) {
                    let snap = crate::load_snap(snapshot, *demo_cells)
                        .map_err(|e| usage(format!("cannot load snapshot '{snapshot}': {e}")))?;
                    let st = crate::local_app_state();
                    let _ = st.load_snapshot_blocking(snap, snapshot.clone());
                    local_states.insert(ti, st);
                }
            }
        }
        let ctx = Arc::new(Ctx {
            spec: spec.clone(),
            targets: targets.clone(),
            out: opts.out.clone(),
            allow_standin: opts.allow_standin,
            remote,
            local_states,
            state_for_hosted,
            stop: std::sync::atomic::AtomicBool::new(false),
        });
        execute(&ctx, pending, opts.workers, &mut tally).await;
        if let Some(msg) = &tally.refused {
            return Err(usage(format!("survey stopped: {msg}")));
        }
        if let Some((i, n)) = opts.shard {
            // A shard only fills the ray store; the merge step builds the tables.
            return finish_shard(&opts, i, n, &tally, plan.len());
        }
    } else if opts.shard.is_some() {
        return Err(usage("--aggregate-only cannot be combined with --shard"));
    }

    // ---- aggregate ----
    let mut records: Vec<RayRecord> = Vec::with_capacity(plan.len());
    let mut missing = 0usize;
    for j in &plan {
        match load_record(&opts.out, &j.key) {
            Some(r) => records.push(r),
            None => missing += 1,
        }
    }
    if missing > 0 {
        let mut msg = format!(
            "{missing} of {} rays have no record, so no tables were written (a partial table would bias the covering fractions). Re-run the same command to resume",
            plan.len()
        );
        for m in tally.unavailable.iter().chain(tally.failed.iter()).take(5) {
            msg.push_str(&format!("\n  {m}"));
        }
        return Err(CliError::Runtime(msg));
    }
    // Gate, part two: records made earlier (another run, another shard) are checked too.
    let n_stand = records.iter().filter(|r| r.validity == STAND_IN).count();
    if n_stand > 0 && !opts.allow_standin {
        return Err(usage(format!(
            "{n_stand} stored rays are stand-in rays; refusing to put them in tables. Pass --allow-standin to include them, labelled and never pooled with real cells"
        )));
    }
    let tables = build_tables(&spec, &records);
    let out = &opts.out;
    tables
        .rays
        .write_csv(&out.join("rays.csv"))
        .map_err(CliError::Runtime)?;
    tables
        .components
        .write_csv(&out.join("components.csv"))
        .map_err(CliError::Runtime)?;
    tables
        .covering
        .write_csv(&out.join("covering_fraction.csv"))
        .map_err(CliError::Runtime)?;
    if spec.output.parquet {
        tables
            .rays
            .write_parquet(&out.join("rays.parquet"))
            .map_err(CliError::Runtime)?;
        tables
            .components
            .write_parquet(&out.join("components.parquet"))
            .map_err(CliError::Runtime)?;
        tables
            .covering
            .write_parquet(&out.join("covering_fraction.parquet"))
            .map_err(CliError::Runtime)?;
    }
    let criterion = format!(
        "detected when $\\log N_{{\\rm AOD}} \\geq {}$",
        spec.covering.log_n_min
    );
    write_atomic(
        &out.join("covering_fraction.tex"),
        covering_latex(&tables.covering, &spec.survey.name, &criterion).as_bytes(),
    )
    .map_err(CliError::Runtime)?;
    write_atomic(
        &out.join("quicklook.svg"),
        quicklook_svg(
            &tables.covering,
            &tables.logn_points,
            &spec.sightlines.b_unit,
            &format!("{} ({} rays)", spec.survey.name, records.len()),
        )
        .as_bytes(),
    )
    .map_err(CliError::Runtime)?;
    let (methods, bib) = methods_text(&spec, &targets, &records, opts.allow_standin);
    write_atomic(&out.join("methods.tex"), methods.as_bytes()).map_err(CliError::Runtime)?;
    write_atomic(&out.join("references.bib"), bib.as_bytes()).map_err(CliError::Runtime)?;

    let mut outputs: Vec<Value> = [
        "rays.csv",
        "components.csv",
        "covering_fraction.csv",
        "covering_fraction.tex",
        "quicklook.svg",
        "methods.tex",
        "references.bib",
        "spec.toml",
    ]
    .iter()
    .map(|f| file_entry(out, f))
    .collect();
    if spec.output.parquet {
        for f in [
            "rays.parquet",
            "components.parquet",
            "covering_fraction.parquet",
        ] {
            outputs.push(file_entry(out, f));
        }
    }
    let args: Vec<String> = std::env::args().collect();
    let provenance = json!({
        "schema": "cgs-survey-provenance/1",
        "software": {"name": "cgs", "version": ENGINE_VERSION, "git_commit": git_commit()},
        "command": redact_command(&args),
        "survey": {"name": spec.survey.name, "description": spec.survey.description},
        "spec": {"path": opts.spec_path.display().to_string(), "sha256": sha256_hex(spec_text.as_bytes()), "schema": SPEC_SCHEMA},
        "run": {"started_unix": started, "finished_unix": now_unix(), "workers": opts.workers,
                "mode": if opts.url.is_some() { "remote" } else { "in_process" },
                "server_host": opts.url.as_deref().map(host_of)},
        "plan": {"rays": plan.len(), "targets": targets.iter().map(|t| &t.id).collect::<Vec<_>>(),
                 "resumed_from_existing_records": tally.skipped},
        "seeds": {"survey_seed": spec.survey.seed,
                  "noise": "per ray: sha256 of the ray identity and settings, xor survey seed; listed in rays.csv as noise_seed"},
        "settings": {
            "observation": {"ions": spec.observation.ions, "instrument_label": spec.observation.instrument,
                "resolving_power": spec.observation.resolving_power, "snr_per_resolution_element": spec.observation.snr,
                "velocity_window_kms": [spec.observation.v_min_kms, spec.observation.v_max_kms],
                "num_pixels": spec.observation.num_pixels, "b_turb_kms": spec.observation.b_turb_kms},
            "ionization_model": spec.model.ionization, "hi_model": spec.model.hi_model,
            "voigt_fit": spec.fit.voigt, "attribution": spec.attribution.as_ref().map(|a| &a.ion),
            "covering": {"log_n_min": spec.covering.log_n_min, "sigma": spec.covering.sigma, "ci": "68% Wilson"},
            "sightlines": {"b_unit": spec.sightlines.b_unit, "length_kpc": spec.sightlines.length_kpc, "num_samples": spec.sightlines.num_samples},
        },
        "validity": {"real_cells": records.len() - n_stand, "stand_in": n_stand, "allow_standin": opts.allow_standin,
                     "rule": "a ray is real_cells only when the response says data_provenance=simulation_cells and synthetic=false"},
        "data": data_manifest(&targets, &records, opts.url.is_some()),
        "outputs": outputs,
    });
    write_atomic(
        &out.join("provenance.json"),
        serde_json::to_string_pretty(&provenance)?.as_bytes(),
    )
    .map_err(CliError::Runtime)?;

    if opts.json {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "out": out.display().to_string(), "rays": records.len(), "real_cells": records.len() - n_stand,
                "stand_in": n_stand, "cast_now": tally.done, "resumed": tally.skipped,
            }))?
        );
    } else {
        println!(
            "Survey '{}': {} rays ({} real cells, {n_stand} stand-in), {} cast now, {} resumed. Wrote {}",
            spec.survey.name,
            records.len(),
            records.len() - n_stand,
            tally.done,
            tally.skipped,
            out.display()
        );
    }
    Ok(())
}

fn finish_shard(
    opts: &RunOptions,
    i: usize,
    n: usize,
    t: &RunTally,
    total: usize,
) -> Result<(), CliError> {
    if opts.json {
        println!(
            "{}",
            serde_json::to_string_pretty(
                &json!({"shard": format!("{i}/{n}"), "cast": t.done, "resumed": t.skipped,
            "unavailable": t.unavailable, "failed": t.failed, "plan_rays": total})
            )?
        );
    } else {
        println!(
            "Shard {i}/{n}: {} cast, {} already done, {} unavailable, {} failed",
            t.done,
            t.skipped,
            t.unavailable.len(),
            t.failed.len()
        );
    }
    if t.unavailable.is_empty() && t.failed.is_empty() {
        Ok(())
    } else {
        let mut msg = format!("shard {i}/{n} is incomplete; re-run it to resume");
        for m in t.unavailable.iter().chain(t.failed.iter()).take(5) {
            msg.push_str(&format!("\n  {m}"));
        }
        Err(CliError::Runtime(msg))
    }
}

fn host_of(url: &str) -> String {
    url.split("//")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or("")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shard_parsing() {
        assert_eq!(parse_shard("2/5").unwrap(), (2, 5));
        for bad in ["5/5", "0/0", "a/2", "3", "-1/2"] {
            assert!(parse_shard(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn validity_gate_fails_closed() {
        let real = json!({"data_provenance": "simulation_cells", "synthetic": false});
        let stand = json!({"data_provenance": "procedural_stand_in", "synthetic": true});
        assert_eq!(classify_validity(&real), Ok(REAL));
        assert_eq!(classify_validity(&stand), Ok(STAND_IN));
        // A response that says real data but is flagged synthetic is contradictory, not "probably real".
        assert!(classify_validity(
            &json!({"data_provenance": "simulation_cells", "synthetic": true})
        )
        .is_err());
        // Missing or unknown provenance never defaults to real.
        assert!(classify_validity(&json!({})).is_err());
        assert!(classify_validity(&json!({"synthetic": false})).is_err());
        assert!(classify_validity(&json!({"data_provenance": "simulation_cells"})).is_err());
        assert_eq!(
            classify_validity(&json!({"data_provenance": "weird", "synthetic": true})),
            Ok(STAND_IN)
        );
        assert!(
            classify_validity(&json!({"data_provenance": "weird", "synthetic": false})).is_err()
        );
    }

    #[test]
    fn token_is_redacted_from_the_recorded_command() {
        let a: Vec<String> = [
            "cgs", "survey", "run", "s.toml", "--token", "SECRET", "--url", "http://h",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let r = redact_command(&a);
        assert!(
            !r.contains("SECRET") && r.contains("--token <redacted>"),
            "{r}"
        );
        let b: Vec<String> = ["cgs", "--token=SECRET"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(!redact_command(&b).contains("SECRET"));
    }

    fn ion(ew: f64, err: f64, log_n_aod: f64) -> IonRecord {
        IonRecord {
            name: "OVI".into(),
            label: String::new(),
            lambda_a: 1031.9,
            log_n_true: Some(14.0),
            ew_ma: ew,
            ew_err_ma: err,
            dv90_kms: 0.0,
            v_centroid_kms: 0.0,
            log_n_aod,
            log_n_aod_err: 0.0,
            saturated: false,
            fitted: false,
            fit_reduced_chi2: None,
            components: vec![],
        }
    }

    #[test]
    fn detection_needs_column_and_significance() {
        assert!(is_detected(&ion(30.0, 5.0, 14.0), 13.5, 3.0, true));
        assert!(
            !is_detected(&ion(30.0, 5.0, 13.0), 13.5, 3.0, true),
            "column below threshold"
        );
        assert!(
            !is_detected(&ion(10.0, 5.0, 14.0), 13.5, 3.0, true),
            "2 sigma is not 3 sigma"
        );
        assert!(
            is_detected(&ion(10.0, 0.0, 14.0), 13.5, 3.0, false),
            "noiseless ignores sigma"
        );
        assert!(
            !is_detected(&ion(0.0, 0.0, 0.0), 13.5, 3.0, false),
            "0.0 is the engine's no-absorption sentinel"
        );
    }

    #[test]
    fn requests_carry_the_science_settings_and_seed() {
        let spec = parse_spec(crate::survey_spec::TEST_MINIMAL).unwrap();
        let targets = expand_targets(&spec).unwrap();
        let plan = build_plan(&spec, &targets).unwrap();
        let req = local_request(&spec, &plan[0]);
        assert_eq!(req["synthesis"]["noise_seed"], json!(plan[0].noise_seed));
        assert_eq!(req["synthesis"]["run_voigt_fit"], json!(true));
        assert_eq!(req["synthesis"]["resolving_power"], json!(20000.0));
        assert_eq!(req["model"], json!("c17-fg11"));
        let len = req["ray"]["length_kpc"].as_f64().unwrap();
        assert!((len - 400.0).abs() < 1e-9);
        assert_ne!(
            local_request(&spec, &plan[0])["synthesis"]["noise_seed"],
            local_request(&spec, &plan[1])["synthesis"]["noise_seed"]
        );
    }

    #[test]
    fn slurm_scripts_have_array_shards_no_nodelist_and_quote_paths() {
        let dir = std::env::temp_dir().join(format!("cgs-slurm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let spec_path = dir.join("it's.toml");
        std::fs::write(&spec_path, crate::survey_spec::TEST_MINIMAL).unwrap();
        let spec = parse_spec(crate::survey_spec::TEST_MINIMAL).unwrap();
        let opts = RunOptions {
            spec_path,
            out: dir.join("out"),
            workers: 1,
            url: None,
            token: None,
            timeout_ms: 1000,
            allow_standin: true,
            shard: None,
            aggregate_only: false,
            slurm_script: true,
            dry_run: false,
            json: false,
        };
        let (array, merge) = slurm_scripts(&spec, &opts, 120).unwrap();
        assert!(array.contains("#SBATCH --array=0-2\n"), "{array}");
        assert!(array.contains("--shard \"${SLURM_ARRAY_TASK_ID}/3\""));
        assert!(
            array.contains("#SBATCH --partition=public")
                && array.contains("#SBATCH --cpus-per-task=4")
        );
        assert!(
            array.contains("'\\''"),
            "single quote in the spec path must be escaped: {array}"
        );
        assert!(array.contains("--allow-standin"));
        for s in [&array, &merge] {
            assert!(
                !s.to_lowercase().contains("nodelist")
                    && !s.contains("--nodes")
                    && !s.contains("-w ")
            );
        }
        assert!(merge.contains("--aggregate-only") && merge.contains("afterok"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
