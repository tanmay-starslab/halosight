//! `cgs survey run SPEC.toml`: batch sightline surveys on hosted real-cell bundles.
//!
//! One spec file describes objects, sightline rules, ions and the mock observation. The runner casts
//! each sightline through the server routes, fits Voigt components, writes one record per ray
//! (the unit of resume), and then collects tables, spectra, covering fractions, a methods paragraph,
//! a quick-look figure and a provenance manifest. See `docs/BATCH_SURVEY.md`.

mod collect;
mod output;
mod record;
pub mod spec;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use cgs_core::{sha256_file_hex, sha256_hex};
use serde_json::{json, Value};

use self::output::write_atomic;
use self::record::{build_record, error_from_reply, request_for};
use self::spec::{RayPlan, Spec};
use crate::{CliError, LocalApi};

/// `git rev-parse HEAD` at build time (`unknown` outside a git checkout).
pub const GIT_COMMIT: &str = match option_env!("CGS_GIT_COMMIT") {
    Some(s) => s,
    None => "unknown",
};

#[derive(clap::Subcommand)]
pub enum SurveySub {
    /// Run a batch survey from a TOML spec: sightlines, spectra, Voigt fits, covering fractions, provenance.
    Run(Box<RunArgs>),
}

#[derive(clap::Args)]
pub struct RunArgs {
    /// Path to the survey spec (TOML). See docs/BATCH_SURVEY.md.
    pub spec: PathBuf,
    /// Results directory (default: ./<survey.name>_survey). Re-running with the same directory resumes.
    #[arg(long)]
    pub out: Option<PathBuf>,
    /// Concurrent sightlines (0 = automatic, at most 4).
    #[arg(long, default_value_t = 0)]
    pub workers: usize,
    /// Allow procedural stand-in objects. Stand-in rays are labelled and never pooled with real-cell rays.
    #[arg(long, default_value_t = false)]
    pub allow_standin: bool,
    /// Run only shard I of N (for example `3/8`): rays whose index modulo N equals I. Implies --no-collect.
    #[arg(long)]
    pub shard: Option<String>,
    /// Cast sightlines but do not build tables (run `--collect-only` once all shards finished).
    #[arg(long, default_value_t = false, conflicts_with = "collect_only")]
    pub no_collect: bool,
    /// Build tables from sightlines already on disk; cast nothing.
    #[arg(long, default_value_t = false, conflicts_with = "shard")]
    pub collect_only: bool,
    /// Write an sbatch array script to this path instead of running (it is not submitted).
    #[arg(long)]
    pub slurm: Option<PathBuf>,
    /// Array tasks in the emitted sbatch script.
    #[arg(long, default_value_t = 8, requires = "slurm")]
    pub slurm_array_tasks: usize,
    /// Slurm partition in the emitted script.
    #[arg(long, default_value = "public", requires = "slurm")]
    pub slurm_partition: String,
    /// Wall time per array task, HH:MM:SS.
    #[arg(long, default_value = "04:00:00", requires = "slurm")]
    pub slurm_time: String,
    /// Memory per array task in GB.
    #[arg(long, default_value_t = 4, requires = "slurm")]
    pub slurm_mem_gb: u32,
    /// CPUs per array task (also the worker count).
    #[arg(long, default_value_t = 2, requires = "slurm")]
    pub slurm_cpus: u32,
    /// Bearer token for `server.url` (defaults to CGS_AUTH_TOKEN). Never written to any output.
    #[arg(long)]
    pub token: Option<String>,
    /// Emit the run summary as JSON.
    #[arg(long, default_value_t = false)]
    pub json: bool,
    /// Count the planned rays, how many a run would cast and how many are done, then exit. Writes nothing.
    #[arg(long, default_value_t = false)]
    pub dry_run: bool,
}

enum Transport {
    /// One router for the whole run, shared by all workers.
    Local(LocalApi),
    Remote {
        client: reqwest::Client,
        base: String,
        token: Option<String>,
    },
}

impl Transport {
    fn new(spec: &Spec, token: Option<&str>) -> Result<Self, CliError> {
        match &spec.server.url {
            None => Ok(Transport::Local(LocalApi::new(crate::local_app_state()))),
            Some(u) => Ok(Transport::Remote {
                client: crate::build_remote_http_client(spec.server.timeout_ms)?,
                base: u.clone(),
                token: crate::resolve_remote_auth_token(token),
            }),
        }
    }

    /// Engine version of whatever does the physics: this binary, or the server behind `server.url`.
    async fn engine_version(&self) -> Result<String, CliError> {
        match self {
            Transport::Local(_) => Ok(cgs_core::ENGINE_VERSION.to_string()),
            Transport::Remote {
                client,
                base,
                token,
            } => {
                let endpoint = crate::resolve_remote_api_url(base, "/api/health")?;
                let mut req = client.get(&endpoint);
                if let Some(t) = token {
                    req = req.bearer_auth(t);
                }
                let resp = req
                    .send()
                    .await
                    .map_err(|e| CliError::Runtime(format!("Cannot reach server {base}: {e}")))?;
                let bytes = resp.bytes().await.map_err(|e| {
                    CliError::Runtime(format!("Cannot read health reply of {base}: {e}"))
                })?;
                let v: Value = serde_json::from_slice(&bytes).map_err(|e| {
                    CliError::Runtime(format!("Server {base} sent no health JSON: {e}"))
                })?;
                v.get("version")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .ok_or_else(|| {
                        CliError::Runtime(format!("Server {base} did not report its version"))
                    })
            }
        }
    }

    async fn post(&self, path: &str, body: Value) -> Result<(u16, Value), String> {
        match self {
            Transport::Local(api) => api.json("POST", path, Some(body)).await,
            Transport::Remote {
                client,
                base,
                token,
            } => {
                let endpoint =
                    crate::resolve_remote_api_url(base, path).map_err(|e| e.to_string())?;
                crate::send_hosted_raycast_http(client, &endpoint, token.as_deref(), &body)
                    .await
                    .map(|(c, v, _, _)| (c, v))
                    .map_err(|e| e.to_string())
            }
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn parse_shard(raw: &str) -> Result<(usize, usize), CliError> {
    let bad = || {
        CliError::Usage(format!(
            "Invalid --shard '{raw}': expected I/N with 0 <= I < N (for example 3/8)"
        ))
    };
    let (i, n) = raw.split_once('/').ok_or_else(bad)?;
    let (i, n): (usize, usize) = (
        i.trim().parse().map_err(|_| bad())?,
        n.trim().parse().map_err(|_| bad())?,
    );
    if n == 0 || i >= n {
        return Err(bad());
    }
    Ok((i, n))
}

fn ray_path(out: &Path, key: &str) -> PathBuf {
    out.join("rays").join(format!("{key}.json"))
}

enum Existing {
    Done,
    Missing,
    /// Present but written with different physics settings.
    Other,
}

fn inspect_existing(out: &Path, key: &str, spec: &Spec, engine: Option<&str>) -> Existing {
    let Ok(text) = std::fs::read_to_string(ray_path(out, key)) else {
        return Existing::Missing;
    };
    // A truncated or foreign file is treated as not done and rewritten.
    let Ok(v) = serde_json::from_str::<Value>(&text) else {
        return Existing::Missing;
    };
    if v.get("ray_key").and_then(Value::as_str) != Some(key) {
        return Existing::Missing;
    }
    let rec_engine = v
        .get("engine_version")
        .and_then(Value::as_str)
        .unwrap_or("");
    let same_spec = v.get("physics_hash").and_then(Value::as_str)
        == Some(spec.physics_hash(rec_engine).as_str());
    if same_spec && engine.is_none_or(|e| e == rec_engine) {
        Existing::Done
    } else {
        Existing::Other
    }
}

fn load_records(out: &Path, plan: &[RayPlan], spec: &Spec) -> Result<Vec<Value>, String> {
    let mut recs = Vec::with_capacity(plan.len());
    let mut missing = 0usize;
    for p in plan {
        match inspect_existing(out, &p.key, spec, None) {
            Existing::Done => {
                let text = std::fs::read_to_string(ray_path(out, &p.key)).map_err(|e| e.to_string())?;
                let mut rec = serde_json::from_str::<Value>(&text).map_err(|e| e.to_string())?;
                // Order and grouping come from the current plan, so extending a spec never leaves stale indices.
                rec["index"] = json!(p.index);
                rec["suite"] = json!(p.object.suite);
                recs.push(rec);
            }
            Existing::Missing => missing += 1,
            Existing::Other => {
                return Err(format!(
                    "{} was written with different settings than this spec (observation, model, fit, attribution, ray length) or by a different engine version. Use a new --out.",
                    ray_path(out, &p.key).display()
                ))
            }
        }
    }
    if missing > 0 {
        return Err(format!(
            "{missing} of {} rays are not on disk yet; run without --collect-only to finish them",
            plan.len()
        ));
    }
    Ok(recs)
}

async fn run_one(
    spec: Arc<Spec>,
    tr: Arc<Transport>,
    plan: RayPlan,
    out: PathBuf,
    engine_version: String,
) -> Result<(), String> {
    let (path, body) = request_for(&spec, &plan);
    let (code, resp) = tr.post(path, body).await?;
    if code >= 400 {
        return Err(error_from_reply(code, &resp));
    }
    let rec = build_record(&spec, &plan, &engine_version, &resp)?;
    write_atomic(&ray_path(&out, &plan.key), rec.to_string().as_bytes()).map_err(|e| e.to_string())
}

/// The command as typed, with any `--token` value removed so the manifest never holds a credential.
fn redacted_argv() -> Vec<String> {
    let mut out = Vec::new();
    let mut hide_next = false;
    for a in std::env::args() {
        if hide_next {
            out.push("<redacted>".to_string());
            hide_next = false;
        } else if a == "--token" {
            out.push(a);
            hide_next = true;
        } else if a.starts_with("--token=") {
            out.push("--token=<redacted>".to_string());
        } else {
            out.push(a);
        }
    }
    out
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn slurm_script(a: &RunArgs, spec_abs: &Path, out_abs: &Path, name: &str) -> String {
    let cmd_tail = format!(
        "survey run {} --out {}{}",
        sh_quote(&spec_abs.to_string_lossy()),
        sh_quote(&out_abs.to_string_lossy()),
        if a.allow_standin {
            " --allow-standin"
        } else {
            ""
        }
    );
    let n = a.slurm_array_tasks;
    format!(
        "#!/bin/bash\n\
         # Generated by `cgs survey run --slurm`. Not submitted. Review, then: sbatch {script}\n\
         #SBATCH --job-name=cgs-survey-{name}\n\
         #SBATCH --partition={part}\n\
         #SBATCH --array=0-{last}\n\
         #SBATCH --cpus-per-task={cpus}\n\
         #SBATCH --mem={mem}G\n\
         #SBATCH --time={time}\n\
         #SBATCH --output={logs}/%A_%a.log\n\
         set -euo pipefail\n\
         CGS=\"${{CGS:-cgs}}\"\n\
         # Each array task casts its own shard of sightlines; finished rays are skipped on resubmission.\n\
         \"$CGS\" {cmd_tail} --shard \"${{SLURM_ARRAY_TASK_ID}}/{n}\" --workers \"${{SLURM_CPUS_PER_TASK:-{cpus}}}\" --no-collect\n\
         # When every array task has finished, build the tables once (for example as a dependent job):\n\
         #   sbatch --dependency=afterok:<ARRAY_JOBID> --partition={part} --cpus-per-task=1 --mem=4G --time=00:30:00 \\\n\
         #     --wrap \"$CGS {cmd_tail} --collect-only\"\n",
        script = a.slurm.as_ref().map(|p| p.display().to_string()).unwrap_or_default(),
        part = a.slurm_partition,
        last = n.saturating_sub(1),
        cpus = a.slurm_cpus,
        mem = a.slurm_mem_gb,
        time = a.slurm_time,
        logs = sh_quote(&out_abs.join("slurm").to_string_lossy()).trim_matches('\''),
    )
}

pub async fn run(args: RunArgs) -> Result<(), CliError> {
    let started = now_secs();
    let spec_text = std::fs::read_to_string(&args.spec)
        .map_err(|e| CliError::Usage(format!("Cannot read spec {}: {e}", args.spec.display())))?;
    let spec = Spec::parse(&spec_text).map_err(CliError::Usage)?;
    if spec.covering.criterion_name() == "ew_sigma" && spec.observation.snr.is_none_or(|s| s <= 0.0)
    {
        return Err(CliError::Usage(
            "covering.criterion = \"ew_sigma\" needs observation.snr > 0 (a noiseless spectrum has no W_r/sigma)".into(),
        ));
    }
    let shard = args.shard.as_deref().map(parse_shard).transpose()?;
    if args.slurm_array_tasks == 0 {
        return Err(CliError::Usage(
            "--slurm-array-tasks must be at least 1".into(),
        ));
    }

    // Validity gate, part 1: stand-in objects need an explicit opt-in.
    let standin = spec.standin_objects();
    if !standin.is_empty() && !args.allow_standin {
        return Err(CliError::Usage(format!(
            "object(s) {} use source = \"procedural\" (a stand-in, not simulation cells). \
             Pass --allow-standin to run them; their rays are labelled and never pooled with real-cell rays.",
            standin.join(", ")
        )));
    }

    let out = args
        .out
        .clone()
        .unwrap_or_else(|| PathBuf::from(format!("{}_survey", spec.survey.name)));
    let plan = spec.plan().map_err(CliError::Usage)?;

    if args.dry_run {
        let mut done = 0usize;
        for p in &plan {
            match inspect_existing(&out, &p.key, &spec, None) {
                Existing::Done => done += 1,
                Existing::Missing => {}
                // Same refusal a real run gives. The engine version is not checked: that needs the server.
                Existing::Other => {
                    return Err(CliError::Usage(format!(
                        "{} holds rays written with different settings than this spec. A run would refuse it; use a new --out.",
                        out.display()
                    )))
                }
            }
        }
        let (n_obj, to_cast) = (spec.all_objects().len(), plan.len() - done);
        if args.json {
            println!(
                "{}",
                json!({"survey": spec.survey.name, "dry_run": true, "rays_planned": plan.len(), "rays_done": done,
                "rays_to_cast": to_cast, "objects": n_obj, "standin_objects": standin.len()})
            );
        } else {
            println!("Survey {}: {} rays planned over {n_obj} objects ({} stand-in), {done} done in {}, {to_cast} to cast. Nothing was written.",
                spec.survey.name, plan.len(), standin.len(), out.display());
        }
        return Ok(());
    }

    if let Some(script_path) = &args.slurm {
        std::fs::create_dir_all(out.join("slurm"))?;
        let spec_abs = std::fs::canonicalize(&args.spec)?;
        let out_abs = std::fs::canonicalize(&out)?;
        let text = slurm_script(&args, &spec_abs, &out_abs, &spec.survey.name);
        write_atomic(script_path, text.as_bytes())?;
        println!(
            "Wrote sbatch array script: {} ({} rays over {} tasks; not submitted)",
            script_path.display(),
            plan.len(),
            args.slurm_array_tasks
        );
        return Ok(());
    }

    std::fs::create_dir_all(out.join("rays"))?;
    write_atomic(&out.join("spec.toml"), spec_text.as_bytes())?;

    let mut ran = 0usize;
    let mut skipped = 0usize;
    let mut failures: Vec<(String, String)> = Vec::new();

    if !args.collect_only {
        let tr = Arc::new(Transport::new(&spec, args.token.as_deref())?);
        let engine = tr.engine_version().await?;
        let mut todo: Vec<RayPlan> = Vec::new();
        for p in &plan {
            if shard.is_some_and(|(i, n)| p.index % n != i) {
                continue;
            }
            match inspect_existing(&out, &p.key, &spec, Some(&engine)) {
                Existing::Done => skipped += 1,
                Existing::Missing => todo.push(p.clone()),
                Existing::Other => {
                    return Err(CliError::Usage(format!(
                        "{} holds rays written with different settings than this spec (observation, model, fit, attribution, ray length) or by a different engine version. Use a new --out.",
                        out.display()
                    )))
                }
            }
        }
        let workers = if args.workers == 0 {
            std::thread::available_parallelism()
                .map_or(2, |n| n.get())
                .min(4)
        } else {
            args.workers
        };
        let spec_arc = Arc::new(spec.clone());
        let total = todo.len();
        if !args.json {
            eprintln!(
                "survey {}: {} rays planned, {} already done, {} to run ({} workers)",
                spec.survey.name,
                plan.len(),
                skipped,
                total,
                workers
            );
        }
        let mut iter = todo.into_iter();
        let mut set = tokio::task::JoinSet::new();
        loop {
            while set.len() < workers {
                let Some(p) = iter.next() else { break };
                let (s, t, o, h) = (spec_arc.clone(), tr.clone(), out.clone(), engine.clone());
                let key = p.key.clone();
                set.spawn(async move { (key, run_one(s, t, p, o, h).await) });
            }
            match set.join_next().await {
                None => break,
                Some(Ok((_, Ok(())))) => {
                    ran += 1;
                    if !args.json && (ran.is_multiple_of(25) || ran == total) {
                        eprintln!("  {ran}/{total}");
                    }
                }
                Some(Ok((key, Err(msg)))) => failures.push((key, msg)),
                Some(Err(e)) => failures.push(("task".into(), format!("worker panicked: {e}"))),
            }
        }
        failures.sort();
        if failures.is_empty() {
            let _ = std::fs::remove_file(out.join("failures.json"));
        } else {
            let list: Vec<Value> = failures
                .iter()
                .map(|(k, m)| json!({"ray_key": k, "error": m}))
                .collect();
            write_atomic(
                &out.join("failures.json"),
                serde_json::to_string_pretty(&list)?.as_bytes(),
            )?;
        }
    }

    if args.collect_only {
        skipped = plan.len();
    }
    let mut summary = json!({
        "survey": spec.survey.name,
        "out_dir": out.display().to_string(),
        "rays_planned": plan.len(),
        "rays_skipped_already_done": skipped,
        "rays_run": ran,
        "rays_failed": failures.len(),
    });

    let want_collect = !args.no_collect && shard.is_none() && failures.is_empty();
    if want_collect {
        let files = collect_all(&spec, &spec_text, &plan, &out, args.allow_standin, started)
            .map_err(CliError::Runtime)?;
        summary["collected"] = json!(files);
    }

    if args.json {
        println!("{}", serde_json::to_string_pretty(&summary)?);
    } else {
        println!(
            "Survey {}: {} rays ({} already done, {} run, {} failed)",
            spec.survey.name,
            plan.len(),
            skipped,
            ran,
            failures.len()
        );
        if want_collect {
            println!("Results: {}", out.display());
        } else if shard.is_some() || args.no_collect {
            println!("Tables not built (--shard / --no-collect). Run with --collect-only when all rays are done.");
        }
    }
    if let Some((k, m)) = failures.first() {
        return Err(CliError::Runtime(format!(
            "{} ray(s) failed (details in {}/failures.json); first: {k}: {m}. Fix the cause and re-run to resume.",
            failures.len(),
            out.display()
        )));
    }
    Ok(())
}

fn collect_all(
    spec: &Spec,
    spec_text: &str,
    plan: &[RayPlan],
    out: &Path,
    allow_standin: bool,
    started: u64,
) -> Result<Vec<String>, String> {
    let recs = load_records(out, plan, spec)?;
    let engines: BTreeSet<&str> = recs
        .iter()
        .filter_map(|r| r["engine_version"].as_str())
        .collect();
    if engines.len() > 1 {
        return Err(format!("rays in this directory come from several engine versions ({engines:?}); use a new --out"));
    }
    let engine_version = engines
        .iter()
        .next()
        .copied()
        .unwrap_or("unknown")
        .to_string();
    let physics_hash = recs
        .first()
        .and_then(|r| r["physics_hash"].as_str())
        .unwrap_or("")
        .to_string();
    let counts = collect::gate(&recs, allow_standin)?;
    let tables = collect::build_tables(spec, &recs);
    let io = |e: std::io::Error| e.to_string();

    tables.rays.write_csv(&out.join("rays.csv")).map_err(io)?;
    tables
        .rays
        .write_parquet(&out.join("rays.parquet"))
        .map_err(io)?;
    tables
        .components
        .write_csv(&out.join("components.csv"))
        .map_err(io)?;
    tables
        .components
        .write_parquet(&out.join("components.parquet"))
        .map_err(io)?;
    let mut files: Vec<String> = [
        "rays.csv",
        "rays.parquet",
        "components.csv",
        "components.parquet",
    ]
    .map(String::from)
    .to_vec();
    if let Some(t) = &tables.attribution {
        t.write_csv(&out.join("attribution_cells.csv"))
            .map_err(io)?;
        t.write_parquet(&out.join("attribution_cells.parquet"))
            .map_err(io)?;
        files.extend(["attribution_cells.csv", "attribution_cells.parquet"].map(String::from));
    }
    collect::write_spectra(&out.join("spectra.npz"), spec, &recs)?;
    files.push("spectra.npz".into());

    let rows = collect::covering_rows(spec, &recs);
    collect::covering_table(&rows)
        .write_csv(&out.join("covering_fraction.csv"))
        .map_err(io)?;
    collect::write_text(
        &out.join("covering_fraction.tex"),
        &collect::covering_latex(spec, &rows),
    )
    .map_err(io)?;
    collect::write_text(
        &out.join("quicklook.svg"),
        &collect::quicklook_svg(spec, &rows),
    )
    .map_err(io)?;
    files.extend(
        [
            "covering_fraction.csv",
            "covering_fraction.tex",
            "quicklook.svg",
        ]
        .map(String::from),
    );

    let models: BTreeSet<String> = recs
        .iter()
        .filter_map(|r| r["model"].as_str().map(String::from))
        .collect();
    let n_components: usize = tables.components.rows();
    let objects: BTreeSet<&str> = recs
        .iter()
        .filter_map(|r| r["object_id"].as_str())
        .collect();
    let facts = collect::MethodsFacts {
        n_objects: objects.len(),
        n_rays: recs.len(),
        counts: counts.clone(),
        models: models.clone(),
        hi_sources: recs
            .iter()
            .filter_map(|r| {
                r["hi_source"]
                    .as_str()
                    .filter(|h| !h.is_empty())
                    .map(String::from)
            })
            .collect(),
        cold_phases: recs
            .iter()
            .filter_map(|r| r["cold_phase"].as_str().filter(|c| !c.is_empty()).map(String::from))
            .collect(),
        estimators: recs
            .iter()
            .filter_map(|r| r["estimator"].as_str().filter(|e| !e.is_empty()).map(String::from))
            .collect(),
        n_components,
        version: cgs_core::ENGINE_VERSION.to_string(),
        commit: GIT_COMMIT.to_string(),
        grid: spec.sightlines.random.is_none().then(|| {
            let uniq = |k: &str| {
                let mut v: Vec<f64> = recs.iter().filter_map(|r| r[k].as_f64()).collect();
                v.sort_by(f64::total_cmp);
                v.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
                v
            };
            (uniq("b_kpc"), uniq("azimuth_deg"))
        }),
    };
    collect::write_text(
        &out.join("methods.tex"),
        &collect::methods_text(spec, &facts),
    )
    .map_err(io)?;
    collect::write_text(&out.join("methods_refs.bib"), collect::REFS_BIB).map_err(io)?;
    files.extend(["methods.tex", "methods_refs.bib"].map(String::from));

    let warn = out.join("STANDIN_WARNING.txt");
    if counts.stand_in > 0 {
        collect::write_text(
            &warn,
            "This results directory contains procedural stand-in rays (not simulation cells).\nThey are labelled provenance=stand_in in every table and are never pooled with real-cell rays.\nDo not quote them as measurements of real halos.\n",
        )
        .map_err(io)?;
        files.push("STANDIN_WARNING.txt".into());
    } else {
        let _ = std::fs::remove_file(&warn);
    }

    // Data manifest per object, from what the server reported for each ray.
    let mut data: BTreeMap<String, Value> = BTreeMap::new();
    for r in &recs {
        let id = r["object_id"].as_str().unwrap_or("").to_string();
        let e = data.entry(id.clone()).or_insert_with(|| {
            json!({"object_id": id, "source": r["source"], "suite": r["suite"], "provenance": r["provenance"],
                   "data_provenance": r["data_provenance"], "bundle_urls": [], "cache_status": [], "hi_source": [], "cold_phase": [], "estimator": [],
                   "abundance_source": [], "ionization_model": [], "n_rays": 0})
        });
        for (k, f) in [
            ("bundle_urls", "bundle_url"),
            ("cache_status", "cache_status"),
            ("hi_source", "hi_source"),
            ("cold_phase", "cold_phase"),
            ("estimator", "estimator"),
            ("abundance_source", "abundance_source"),
            ("ionization_model", "model"),
        ] {
            let v = r[f].clone();
            if !v.as_str().is_none_or(str::is_empty) && !e[k].as_array().unwrap().contains(&v) {
                e[k].as_array_mut().unwrap().push(v);
            }
        }
        e["n_rays"] = json!(e["n_rays"].as_u64().unwrap_or(0) + 1);
    }
    let versions: BTreeSet<String> = recs
        .iter()
        .map(|r| {
            format!(
                "{} {}",
                r["engine_version"].as_str().unwrap_or("?"),
                r["git_commit"].as_str().unwrap_or("?")
            )
        })
        .collect();

    // Keep the history of commands across resumed runs.
    let manifest_path = out.join("manifest.json");
    let mut commands: Vec<Value> = std::fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["commands"].as_array().cloned())
        .unwrap_or_default();
    commands.push(json!({"utc": collect::utc_iso(started), "argv": redacted_argv()}));

    let outputs: Vec<Value> = files.iter().map(|f| collect::file_entry(out, f)).collect();
    let manifest = json!({
        "schema": 1,
        "survey": spec.survey.name,
        "description": spec.survey.description,
        "tool": {"name": "cgs survey run", "cgs_version": env!("CARGO_PKG_VERSION"), "git_commit": GIT_COMMIT,
                 "note": "cgs_version and git_commit describe the binary that ran this command. The physics ran in the engine below."},
        "engine": {
            "version": engine_version,
            "ran_on": spec.server.url.clone().unwrap_or_else(|| "in-process engine of the cgs binary".into()),
            "git_commit": if spec.server.url.is_some() { "not reported by the server" } else { GIT_COMMIT },
        },
        "client_builds_of_ray_records": versions,
        "commands": commands,
        "started_utc": collect::utc_iso(started),
        "finished_utc": collect::utc_iso(now_secs()),
        "spec": {"file": "spec.toml", "sha256": sha256_hex(spec_text.as_bytes()), "physics_hash": physics_hash},
        "server": spec.server.url.clone().map_or(json!("in-process engine"), |u| json!(u)),
        "seeds": {
            "noise_seed_base": spec.observation.noise_seed,
            "noise_seed_rule": "per-ray seed = first 8 bytes of sha256(\"<base>|<ray_key>\"); see column noise_seed in rays.csv",
            "random_sightline_seed": spec.sightlines.random.as_ref().map(|r| r.seed),
        },
        "settings": {
            "observation": spec.observation,
            "model_requested": spec.model,
            "ionization_models_reported": models,
            "fit": spec.fit,
            "attribution": spec.attribution,
            "sightlines": spec.sightlines,
            "covering": spec.covering,
        },
        "provenance": {
            "real_cells": counts.real,
            "stand_in": counts.stand_in,
            "allow_standin": allow_standin,
            "contains_stand_in": counts.stand_in > 0,
        },
        "data": {
            "objects": data.values().collect::<Vec<_>>(),
            "bundles": bundle_hashes(&recs, spec.server.url.is_some(), &crate::resolve_cache_dir(None)),
            "note": "The server does not return a content hash. `bundles` hashes the cached file this machine holds for each bundle URL (null with a note when it cannot).",
        },
        "counts": {"rays": recs.len(), "ray_ion_rows": tables.rays.rows(), "fitted_components": n_components},
        "outputs": outputs,
    });
    write_atomic(
        &manifest_path,
        serde_json::to_string_pretty(&manifest)
            .map_err(|e| e.to_string())?
            .as_bytes(),
    )
    .map_err(io)?;
    files.push("manifest.json".into());
    Ok(files)
}

const HF_PREFIX: &str = "https://huggingface.co/datasets/tanmay-starslab/";

/// SHA-256 and size of the cached file behind each bundle URL used by the rays. Never guessed: a
/// remote server's cache, a URL outside the hosted prefix or a missing file gives `null` and a note.
fn bundle_hashes(recs: &[Value], remote: bool, cache: &Path) -> Vec<Value> {
    let urls: BTreeSet<&str> = recs
        .iter()
        .filter_map(|r| r["bundle_url"].as_str())
        .filter(|u| !u.is_empty())
        .collect();
    urls.into_iter()
        .map(|url| {
            let path = url
                .strip_prefix(HF_PREFIX)
                .map(|s| cache.join("hf").join(s));
            let (sha, bytes, note) = match (&path, remote) {
                (_, true) => (
                    None,
                    None,
                    "read by a remote server; its cache is not visible here",
                ),
                (Some(p), false) if p.is_file() => match sha256_file_hex(p) {
                    Ok(h) => (Some(h), std::fs::metadata(p).ok().map(|m| m.len()), ""),
                    Err(_) => (None, None, "cached bundle could not be read"),
                },
                _ => (None, None, "bundle is not in this machine's cache"),
            };
            json!({"url": url, "sha256": sha, "bytes": bytes, "note": note})
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shard_parsing() {
        assert_eq!(parse_shard("3/8").unwrap(), (3, 8));
        assert!(
            parse_shard("8/8").is_err()
                && parse_shard("a/b").is_err()
                && parse_shard("1").is_err()
                && parse_shard("0/0").is_err()
        );
    }

    #[test]
    fn slurm_script_has_array_shard_collect_and_no_node_pin() {
        let args = RunArgs {
            spec: "s.toml".into(),
            out: None,
            workers: 0,
            allow_standin: false,
            shard: None,
            no_collect: false,
            collect_only: false,
            slurm: Some("run.sbatch".into()),
            slurm_array_tasks: 6,
            slurm_partition: "public".into(),
            slurm_time: "02:00:00".into(),
            slurm_mem_gb: 4,
            slurm_cpus: 2,
            token: None,
            json: false,
            dry_run: false,
        };
        let s = slurm_script(&args, Path::new("/a/s.toml"), Path::new("/a/out"), "demo");
        assert!(s.contains("#SBATCH --array=0-5") && s.contains("#SBATCH --partition=public"));
        assert!(s.contains("--shard \"${SLURM_ARRAY_TASK_ID}/6\"") && s.contains("--no-collect"));
        assert!(s.contains("--collect-only") && !s.contains("nodelist") && !s.contains("--nodes"));
        // Path separators differ by platform; compare against the same join the script uses.
        let logs = Path::new("/a/out").join("slurm");
        assert!(s.contains(&format!("#SBATCH --output={}/%A_%a.log", logs.display())));
    }

    #[test]
    fn bundle_hash_is_the_sha256_of_the_cached_file_and_null_when_unknown() {
        let dir = std::env::temp_dir().join(format!("cgs-bundle-hash-{}", std::process::id()));
        let f = dir.join("hf/tng50-x/resolve/main/gas.cgs1");
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, b"abc").unwrap();
        let url = format!("{HF_PREFIX}tng50-x/resolve/main/gas.cgs1");
        let rec = |u: &str| json!({"bundle_url": u});
        let h = bundle_hashes(&[rec(&url), rec(&url), rec("")], false, &dir);
        assert_eq!(h.len(), 1);
        assert_eq!(
            h[0]["sha256"],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(h[0]["bytes"], 3);
        // Remote server, a file we do not hold, and a URL outside the hosted prefix are never guessed.
        assert!(bundle_hashes(&[rec(&url)], true, &dir)[0]["sha256"].is_null());
        assert!(
            bundle_hashes(&[rec(&format!("{HF_PREFIX}other/gas.cgs1"))], false, &dir)[0]["sha256"]
                .is_null()
        );
        assert!(
            bundle_hashes(&[rec("https://example.org/gas.cgs1")], false, &dir)[0]["sha256"]
                .is_null()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
