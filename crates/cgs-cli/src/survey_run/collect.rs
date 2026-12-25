//! Aggregation for `cgs survey run`: ray records into tables, spectra, covering fractions,
//! methods text, quick-look figure and the provenance manifest.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::Path;

use cgs_core::{kinematics::wilson_ci68, sha256_hex};
use serde_json::{json, Value};

use super::output::{write_atomic, write_npz, Col, NpyArray, Table};
use super::record::{ion_from_key, REAL, STAND_IN};
use super::spec::{ion_key, Spec};

fn jf(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN)
}
fn js(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}
fn jarr(v: &Value, k: &str) -> Vec<f64> {
    v.get(k)
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect())
        .unwrap_or_default()
}

#[derive(Debug, Default, Clone)]
pub struct Counts {
    pub real: usize,
    pub stand_in: usize,
}

/// The validity gate at table time. Rays on real cells and stand-in rays are never mixed silently.
pub fn gate(records: &[Value], allow_standin: bool) -> Result<Counts, String> {
    let mut c = Counts::default();
    for r in records {
        match r.get("provenance").and_then(Value::as_str) {
            Some(REAL) => c.real += 1,
            _ => c.stand_in += 1,
        }
    }
    if c.stand_in > 0 && !allow_standin {
        return Err(format!(
            "{} of {} rays in this results directory are procedural stand-ins, not simulation cells{}. \
             Stand-in and real-cell rays are not tabulated together unless you pass --allow-standin \
             (they are then kept in separate, labelled rows). Re-run with --allow-standin, or use a new --out.",
            c.stand_in,
            records.len(),
            if c.real > 0 { format!(" ({} are real cells)", c.real) } else { String::new() }
        ));
    }
    Ok(c)
}

pub struct Tables {
    pub rays: Table,
    pub components: Table,
    pub attribution: Option<Table>,
}

pub fn build_tables(spec: &Spec, recs: &[Value]) -> Tables {
    let mut ray_t = Table::default();
    macro_rules! cols {
        ($($n:ident),*) => { $( let mut $n = Vec::new(); )* };
    }
    cols!(
        key, obj, suite, source, prov, dprov, idx, b, az, inc, seed, b_turb, ion, lam, logn, ew, ewe, ews,
        logaod, logaode, dv90, vc, sat, fitn, chi2, fitlogn, fitst, fitlim, fitoff, fitwarn, ncell, nh, model, hisrc, cold, estim, url
    );
    let (
        mut c_key,
        mut c_obj,
        mut c_prov,
        mut c_idx,
        mut c_b,
        mut c_az,
        mut c_inc,
        mut c_ion,
        mut c_k,
        mut c_n,
        mut c_bk,
        mut c_v,
        mut c_chi,
    ) = (
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
    );
    let want = spec.ion_ids();
    for r in recs {
        for io in r["ions"].as_array().into_iter().flatten() {
            if ion_from_key(&js(io, "ion")).is_none_or(|i| !want.contains(&i)) {
                continue;
            }
            key.push(js(r, "ray_key"));
            obj.push(js(r, "object_id"));
            suite.push(js(r, "suite"));
            source.push(js(r, "source"));
            prov.push(js(r, "provenance"));
            dprov.push(js(r, "data_provenance"));
            idx.push(r["index"].as_i64().unwrap_or(-1));
            b.push(jf(r, "b_kpc"));
            az.push(jf(r, "azimuth_deg"));
            inc.push(jf(r, "inclination_deg"));
            seed.push(r["noise_seed"].as_u64().unwrap_or(0).to_string());
            b_turb.push(jf(r, "b_turb_kms"));
            ion.push(js(io, "ion"));
            lam.push(jf(io, "lambda_a"));
            logn.push(jf(io, "log_n_true"));
            let (e, ee) = (jf(io, "ew_ma"), jf(io, "ew_err_ma"));
            ew.push(e);
            ewe.push(ee);
            ews.push(if ee > 0.0 { e / ee } else { f64::NAN });
            logaod.push(jf(io, "log_n_aod"));
            logaode.push(jf(io, "log_n_aod_err"));
            dv90.push(jf(io, "dv90_kms"));
            vc.push(jf(io, "v_centroid_kms"));
            sat.push(
                io.get("saturated")
                    .and_then(Value::as_bool)
                    .map_or(-1, i64::from),
            );
            let comps = io["components"].as_array().cloned().unwrap_or_default();
            fitn.push(if io["fit_run"].as_bool() == Some(true) {
                comps.len() as f64
            } else {
                f64::NAN
            });
            chi2.push(jf(io, "fit_red_chi2"));
            fitlogn.push(jf(io, "fit_log_n"));
            fitst.push(js(io, "fit_status"));
            fitlim.push(jf(io, "fit_log_n_limit"));
            fitoff.push(jf(io, "fit_minus_gas_dex"));
            fitwarn.push(js(io, "fit_warnings"));
            ncell.push(r["num_cells"].as_i64().unwrap_or(-1));
            nh.push(jf(r, "total_nh_cm2"));
            model.push(js(r, "model"));
            hisrc.push(js(r, "hi_source"));
            cold.push(js(r, "cold_phase"));
            estim.push(js(r, "estimator"));
            url.push(js(r, "bundle_url"));
            for (i, c) in comps.iter().enumerate() {
                c_key.push(js(r, "ray_key"));
                c_obj.push(js(r, "object_id"));
                c_prov.push(js(r, "provenance"));
                c_idx.push(r["index"].as_i64().unwrap_or(-1));
                c_b.push(jf(r, "b_kpc"));
                c_az.push(jf(r, "azimuth_deg"));
                c_inc.push(jf(r, "inclination_deg"));
                c_ion.push(js(io, "ion"));
                c_k.push(i as i64);
                c_n.push(jf(c, "log_n"));
                c_bk.push(jf(c, "b_kms"));
                c_v.push(jf(c, "v_kms"));
                c_chi.push(jf(io, "fit_red_chi2"));
            }
        }
    }
    ray_t.push("ray_key", Col::Str(key));
    ray_t.push("ray_index", Col::I64(idx));
    ray_t.push("object_id", Col::Str(obj));
    ray_t.push("suite", Col::Str(suite));
    ray_t.push("source", Col::Str(source));
    ray_t.push("provenance", Col::Str(prov));
    ray_t.push("data_provenance", Col::Str(dprov));
    ray_t.push("b_kpc", Col::F64(b));
    ray_t.push("azimuth_deg", Col::F64(az));
    ray_t.push("inclination_deg", Col::F64(inc));
    ray_t.push("noise_seed", Col::Str(seed));
    ray_t.push("b_turb_kms", Col::F64(b_turb));
    ray_t.push("ion", Col::Str(ion));
    ray_t.push("lambda_a", Col::F64(lam));
    ray_t.push("log_n_true", Col::F64(logn));
    ray_t.push("ew_ma", Col::F64(ew));
    ray_t.push("ew_err_ma", Col::F64(ewe));
    ray_t.push("ew_sigma", Col::F64(ews));
    ray_t.push("log_n_aod", Col::F64(logaod));
    ray_t.push("log_n_aod_err", Col::F64(logaode));
    ray_t.push("dv90_kms", Col::F64(dv90));
    ray_t.push("v_centroid_kms", Col::F64(vc));
    ray_t.push("saturated", Col::I64(sat));
    ray_t.push("fit_n_components", Col::F64(fitn));
    ray_t.push("fit_reduced_chi2", Col::F64(chi2));
    ray_t.push("fit_log_n", Col::F64(fitlogn));
    ray_t.push("fit_column_status", Col::Str(fitst));
    ray_t.push("fit_log_n_limit", Col::F64(fitlim));
    ray_t.push("fit_minus_gas_dex", Col::F64(fitoff));
    ray_t.push("fit_warnings", Col::Str(fitwarn));
    ray_t.push("num_cells", Col::I64(ncell));
    ray_t.push("total_nh_cm2", Col::F64(nh));
    ray_t.push("ionization_model", Col::Str(model));
    ray_t.push("hi_source", Col::Str(hisrc));
    ray_t.push("cold_phase", Col::Str(cold));
    ray_t.push("estimator", Col::Str(estim));
    ray_t.push("bundle_url", Col::Str(url));

    let mut comp_t = Table::default();
    comp_t.push("ray_key", Col::Str(c_key));
    comp_t.push("ray_index", Col::I64(c_idx));
    comp_t.push("object_id", Col::Str(c_obj));
    comp_t.push("provenance", Col::Str(c_prov));
    comp_t.push("b_kpc", Col::F64(c_b));
    comp_t.push("azimuth_deg", Col::F64(c_az));
    comp_t.push("inclination_deg", Col::F64(c_inc));
    comp_t.push("ion", Col::Str(c_ion));
    comp_t.push("component", Col::I64(c_k));
    comp_t.push("log_n", Col::F64(c_n));
    comp_t.push("b_kms", Col::F64(c_bk));
    comp_t.push("v_kms", Col::F64(c_v));
    comp_t.push("fit_reduced_chi2", Col::F64(c_chi));

    let attribution = spec.attribution.as_ref().map(|_| {
        let mut t = Table::default();
        let (
            mut k,
            mut o,
            mut p,
            mut b,
            mut ion,
            mut rank,
            mut ci,
            mut s,
            mut v,
            mut lt,
            mut ln,
            mut lz,
            mut ts,
            mut fr,
        ) = (
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
        );
        let (mut tt, mut mt, mut mn, mut mz, mut ms, mut nc) =
            (vec![], vec![], vec![], vec![], vec![], vec![]);
        for r in recs {
            let Some(a) = r.get("attribution").filter(|a| !a.is_null()) else {
                continue;
            };
            for (i, c) in a["cells"].as_array().into_iter().flatten().enumerate() {
                k.push(js(r, "ray_key"));
                o.push(js(r, "object_id"));
                p.push(js(r, "provenance"));
                b.push(jf(r, "b_kpc"));
                ion.push(js(a, "ion"));
                rank.push(i as i64);
                ci.push(c["cell_index"].as_i64().unwrap_or(-1));
                s.push(jf(c, "s_kpc"));
                v.push(jf(c, "v_los_kms"));
                lt.push(jf(c, "log_t"));
                ln.push(jf(c, "log_nh"));
                lz.push(jf(c, "log_z"));
                ts.push(jf(c, "tau_sum"));
                fr.push(jf(c, "fraction"));
                tt.push(jf(a, "tau_total"));
                mt.push(jf(a, "mean_log_t"));
                mn.push(jf(a, "mean_log_nh"));
                mz.push(jf(a, "mean_log_z"));
                ms.push(jf(a, "mean_s_kpc"));
                nc.push(a["num_contributing"].as_i64().unwrap_or(-1));
            }
        }
        t.push("ray_key", Col::Str(k));
        t.push("object_id", Col::Str(o));
        t.push("provenance", Col::Str(p));
        t.push("b_kpc", Col::F64(b));
        t.push("ion", Col::Str(ion));
        t.push("cell_rank", Col::I64(rank));
        t.push("cell_index", Col::I64(ci));
        t.push("s_kpc", Col::F64(s));
        t.push("v_los_kms", Col::F64(v));
        t.push("log_t", Col::F64(lt));
        t.push("log_nh", Col::F64(ln));
        t.push("log_z", Col::F64(lz));
        t.push("cell_tau_sum", Col::F64(ts));
        t.push("cell_tau_fraction", Col::F64(fr));
        t.push("window_tau_total", Col::F64(tt));
        t.push("window_mean_log_t", Col::F64(mt));
        t.push("window_mean_log_nh", Col::F64(mn));
        t.push("window_mean_log_z", Col::F64(mz));
        t.push("window_mean_s_kpc", Col::F64(ms));
        t.push("window_num_contributing", Col::I64(nc));
        t
    });
    Tables {
        rays: ray_t,
        components: comp_t,
        attribution,
    }
}

pub fn write_spectra(path: &Path, spec: &Spec, recs: &[Value]) -> Result<usize, String> {
    let grid = recs
        .first()
        .map(|r| jarr(r, "velocity_kms"))
        .unwrap_or_default();
    for r in recs {
        if jarr(r, "velocity_kms") != grid {
            return Err(format!(
                "ray {} has a different velocity grid; cannot stack spectra",
                js(r, "ray_key")
            ));
        }
    }
    let n = recs.len();
    let mut arrays: Vec<(String, NpyArray)> = vec![
        (
            "velocity_kms".into(),
            NpyArray::F64(vec![grid.len()], grid.clone()),
        ),
        (
            "ray_key".into(),
            NpyArray::Bytes(recs.iter().map(|r| js(r, "ray_key")).collect()),
        ),
        (
            "object_id".into(),
            NpyArray::Bytes(recs.iter().map(|r| js(r, "object_id")).collect()),
        ),
        (
            "provenance".into(),
            NpyArray::Bytes(recs.iter().map(|r| js(r, "provenance")).collect()),
        ),
    ];
    for k in ["b_kpc", "azimuth_deg", "inclination_deg"] {
        arrays.push((
            k.into(),
            NpyArray::F64(vec![n], recs.iter().map(|r| jf(r, k)).collect()),
        ));
    }
    for id in spec.ion_ids() {
        let key = ion_key(id);
        for (name, field) in [
            ("flux", "flux_observed"),
            ("flux_err", "flux_err"),
            ("model_flux", "model_flux"),
        ] {
            let mut data = Vec::with_capacity(n * grid.len());
            for r in recs {
                let io = r["ions"]
                    .as_array()
                    .and_then(|a| a.iter().find(|i| js(i, "ion") == key));
                let v = io.map(|i| jarr(i, field)).unwrap_or_default();
                if v.len() == grid.len() {
                    data.extend(v);
                } else {
                    data.extend(std::iter::repeat_n(f64::NAN, grid.len()));
                }
            }
            arrays.push((
                format!("{name}__{key}"),
                NpyArray::F64(vec![n, grid.len()], data),
            ));
        }
    }
    write_npz(path, &arrays)?;
    Ok(arrays.len())
}

// ------------------------------------------------------------------ covering fraction

#[derive(Debug, Clone)]
pub struct CoverRow {
    pub provenance: String,
    pub ion: String,
    pub label: String,
    pub b_lo: f64,
    pub b_hi: f64,
    pub b_mean: f64,
    pub n_rays: usize,
    pub n_objects: usize,
    pub n_detect: usize,
    pub fc: f64,
    pub lo: f64,
    pub hi: f64,
    pub criterion: String,
    pub threshold: f64,
}

fn bins_for(spec: &Spec, recs: &[Value]) -> Vec<(f64, f64, bool)> {
    // (lo, hi, closed_upper)
    if let Some(e) = &spec.covering.b_edges_kpc {
        return e
            .windows(2)
            .enumerate()
            .map(|(i, w)| (w[0], w[1], i + 2 == e.len()))
            .collect();
    }
    if let Some(r) = &spec.sightlines.random {
        let step = (r.b_max_kpc - r.b_min_kpc) / 5.0;
        return (0..5)
            .map(|i| {
                (
                    r.b_min_kpc + step * i as f64,
                    r.b_min_kpc + step * (i + 1) as f64,
                    i == 4,
                )
            })
            .collect();
    }
    let mut bs: Vec<f64> = recs.iter().map(|r| jf(r, "b_kpc")).collect();
    bs.sort_by(|a, b| a.total_cmp(b));
    bs.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    bs.into_iter().map(|b| (b, b, true)).collect()
}

fn in_bin(b: f64, (lo, hi, closed): (f64, f64, bool)) -> bool {
    if lo == hi {
        (b - lo).abs() < 1e-9
    } else {
        b >= lo && (b < hi || (closed && b <= hi))
    }
}

pub fn covering_rows(spec: &Spec, recs: &[Value]) -> Vec<CoverRow> {
    let crit = spec.covering.criterion_name().to_string();
    let mut thr: BTreeMap<String, f64> = BTreeMap::new();
    for (k, v) in &spec.covering.log_n_min {
        if let Some(id) = super::spec::canon_ion(k) {
            thr.insert(ion_key(id), *v);
        }
    }
    let bins = bins_for(spec, recs);
    let mut rows = Vec::new();
    for prov in [REAL, STAND_IN] {
        let sub: Vec<&Value> = recs
            .iter()
            .filter(|r| (js(r, "provenance") == REAL) == (prov == REAL))
            .collect();
        if sub.is_empty() {
            continue;
        }
        for id in spec.ion_ids() {
            let key = ion_key(id);
            let threshold = if crit == "log_n" {
                *thr.get(&key).unwrap_or(&spec.covering.default_log_n_min)
            } else {
                spec.covering.min_sigma
            };
            for bin in &bins {
                let mut n = 0usize;
                let mut k = 0usize;
                let mut objs = BTreeSet::new();
                let mut bsum = 0.0;
                for r in sub.iter().filter(|r| in_bin(jf(r, "b_kpc"), *bin)) {
                    let Some(io) = r["ions"]
                        .as_array()
                        .and_then(|a| a.iter().find(|i| js(i, "ion") == key))
                    else {
                        continue;
                    };
                    n += 1;
                    objs.insert(js(r, "object_id"));
                    bsum += jf(r, "b_kpc");
                    let det = if crit == "log_n" {
                        jf(io, "log_n_true") >= threshold
                    } else {
                        let (e, ee) = (jf(io, "ew_ma"), jf(io, "ew_err_ma"));
                        ee > 0.0 && e / ee >= threshold
                    };
                    k += det as usize;
                }
                if n == 0 {
                    continue;
                }
                let (lo, hi) = wilson_ci68(k, n);
                rows.push(CoverRow {
                    provenance: prov.to_string(),
                    ion: key.clone(),
                    label: id.spec().label.to_string(),
                    b_lo: bin.0,
                    b_hi: bin.1,
                    b_mean: bsum / n as f64,
                    n_rays: n,
                    n_objects: objs.len(),
                    n_detect: k,
                    fc: k as f64 / n as f64,
                    lo,
                    hi,
                    criterion: crit.clone(),
                    threshold,
                });
            }
        }
    }
    rows
}

/// Six decimals is far below the counting error of a covering fraction and hides float noise.
fn round6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

pub fn covering_table(rows: &[CoverRow]) -> Table {
    let mut t = Table::default();
    let s = |f: fn(&CoverRow) -> String| Col::Str(rows.iter().map(f).collect());
    let x = |f: fn(&CoverRow) -> f64| Col::F64(rows.iter().map(f).collect());
    let n = |f: fn(&CoverRow) -> usize| Col::I64(rows.iter().map(|r| f(r) as i64).collect());
    t.push("provenance", s(|r| r.provenance.clone()));
    t.push("ion", s(|r| r.ion.clone()));
    t.push("criterion", s(|r| r.criterion.clone()));
    t.push("threshold", x(|r| r.threshold));
    t.push("b_lo_kpc", x(|r| r.b_lo));
    t.push("b_hi_kpc", x(|r| r.b_hi));
    t.push("b_mean_kpc", x(|r| r.b_mean));
    t.push("n_rays", n(|r| r.n_rays));
    t.push("n_objects", n(|r| r.n_objects));
    t.push("n_detect", n(|r| r.n_detect));
    t.push("f_c", x(|r| round6(r.fc)));
    t.push("f_c_lo68", x(|r| round6(r.lo)));
    t.push("f_c_hi68", x(|r| round6(r.hi)));
    t
}

fn tex_esc(s: &str) -> String {
    crate::escape_latex(s)
}

fn tex_ion(label: &str) -> String {
    // "O VI 1032" style labels: keep the text, escape specials.
    tex_esc(label)
}

pub fn covering_latex(spec: &Spec, rows: &[CoverRow]) -> String {
    let crit = spec.covering.criterion_name();
    let mut out = String::from(
        "% Generated by `cgs survey run` (covering fraction, 68% Wilson score intervals)\n",
    );
    for prov in [REAL, STAND_IN] {
        let sub: Vec<&CoverRow> = rows.iter().filter(|r| r.provenance == prov).collect();
        if sub.is_empty() {
            continue;
        }
        let tag = if prov == REAL { "real" } else { "standin" };
        let cap = if prov == REAL {
            format!(
                "Covering fraction by impact parameter for survey {}.",
                tex_esc(&spec.survey.name)
            )
        } else {
            format!(
                "STAND-IN, NOT SIMULATION DATA: covering fraction on procedural stand-in sightlines for survey {}.",
                tex_esc(&spec.survey.name)
            )
        };
        let crit_note = if crit == "log_n" {
            "$\\log N \\ge$ threshold"
        } else {
            "$W_r/\\sigma \\ge$ threshold"
        };
        let _ = writeln!(out, "\\begin{{deluxetable}}{{llcccc}}");
        let _ = writeln!(
            out,
            "\\tablecaption{{{cap} \\label{{tab:covering_{tag}_{}}}}}",
            tex_label(&spec.survey.name)
        );
        let _ = writeln!(
            out,
            "\\tablehead{{\\colhead{{Ion}} & \\colhead{{$b$ (kpc)}} & \\colhead{{{crit_note}}} & \\colhead{{$N_{{\\rm rays}}$}} & \\colhead{{$N_{{\\rm det}}$}} & \\colhead{{$f_c$ (68\\% Wilson)}}}}"
        );
        let _ = writeln!(out, "\\startdata");
        for r in sub {
            let b = if r.b_lo == r.b_hi {
                format!("{:.1}", r.b_lo)
            } else {
                format!("{:.1}--{:.1}", r.b_lo, r.b_hi)
            };
            let _ = writeln!(
                out,
                "{} & ${}$ & ${:.2}$ & {} & {} & ${:.2}^{{+{:.2}}}_{{-{:.2}}}$ \\\\",
                tex_ion(&r.label),
                b,
                r.threshold,
                r.n_rays,
                r.n_detect,
                r.fc,
                (r.hi - r.fc).max(0.0),
                (r.fc - r.lo).max(0.0)
            );
        }
        let _ = writeln!(out, "\\enddata");
        let _ = writeln!(out, "\\end{{deluxetable}}\n");
    }
    out
}

fn tex_label(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

// ------------------------------------------------------------------ quick-look figure

pub fn quicklook_svg(spec: &Spec, rows: &[CoverRow]) -> String {
    let (w, h, ml, mr, mt, mb) = (640.0, 420.0, 64.0, 150.0, 20.0, 52.0);
    let (pw, ph) = (w - ml - mr, h - mt - mb);
    let top = rows.iter().map(|r| r.b_mean).fold(1.0_f64, f64::max);
    // Axis end on a round tick step so tick labels are round numbers.
    let step = [1.0, 2.0, 5.0]
        .iter()
        .flat_map(|m| (-1..6).map(move |e| m * 10f64.powi(e)))
        .filter(|s| top / s <= 6.0)
        .fold(f64::INFINITY, f64::min);
    let bmax = (top / step).ceil().max(1.0) * step;
    let palette = [
        "#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000", "#999999",
    ];
    let x = |b: f64| ml + pw * b / bmax;
    let y = |f: f64| mt + ph * (1.0 - f);
    let mut s = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\" font-family=\"sans-serif\" font-size=\"12\">\n<rect width=\"{w}\" height=\"{h}\" fill=\"#ffffff\"/>\n"
    );
    let _ = writeln!(s, "<rect x=\"{ml}\" y=\"{mt}\" width=\"{pw}\" height=\"{ph}\" fill=\"none\" stroke=\"#333\"/>");
    for i in 0..=5 {
        let f = i as f64 / 5.0;
        let _ = writeln!(s, "<line x1=\"{ml}\" x2=\"{}\" y1=\"{}\" y2=\"{}\" stroke=\"#ddd\"/><text x=\"{}\" y=\"{}\" text-anchor=\"end\">{f:.1}</text>", ml + pw, y(f), y(f), ml - 6.0, y(f) + 4.0);
        let b = bmax * f;
        let _ = writeln!(
            s,
            "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\">{b:.0}</text>",
            x(b),
            mt + ph + 18.0
        );
    }
    let _ = writeln!(
        s,
        "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\">b (kpc)</text>",
        ml + pw / 2.0,
        h - 10.0
    );
    let _ = writeln!(
        s,
        "<text transform=\"translate(16 {}) rotate(-90)\" text-anchor=\"middle\">f_c</text>",
        mt + ph / 2.0
    );
    let ions: Vec<String> = spec.ion_ids().into_iter().map(ion_key).collect();
    for (ci, ion) in ions.iter().enumerate() {
        let col = palette[ci % palette.len()];
        for prov in [REAL, STAND_IN] {
            let pts: Vec<&CoverRow> = rows
                .iter()
                .filter(|r| &r.ion == ion && r.provenance == prov)
                .collect();
            if pts.is_empty() {
                continue;
            }
            let dash = if prov == STAND_IN {
                " stroke-dasharray=\"5 4\""
            } else {
                ""
            };
            let path: Vec<String> = pts
                .iter()
                .map(|r| format!("{:.1},{:.1}", x(r.b_mean), y(r.fc)))
                .collect();
            let _ = writeln!(s, "<polyline points=\"{}\" fill=\"none\" stroke=\"{col}\" stroke-width=\"1.6\"{dash}/>", path.join(" "));
            for r in &pts {
                let _ = writeln!(s, "<line x1=\"{0:.1}\" x2=\"{0:.1}\" y1=\"{1:.1}\" y2=\"{2:.1}\" stroke=\"{col}\"/><circle cx=\"{0:.1}\" cy=\"{3:.1}\" r=\"3\" fill=\"{col}\"/>", x(r.b_mean), y(r.lo), y(r.hi), y(r.fc));
            }
        }
        let label = rows
            .iter()
            .find(|r| &r.ion == ion)
            .map_or(ion.as_str(), |r| r.label.as_str());
        let ly = mt + 14.0 + 18.0 * ci as f64;
        let _ = writeln!(s, "<line x1=\"{}\" x2=\"{}\" y1=\"{ly}\" y2=\"{ly}\" stroke=\"{col}\" stroke-width=\"2\"/><text x=\"{}\" y=\"{}\">{}</text>", ml + pw + 12.0, ml + pw + 32.0, ml + pw + 38.0, ly + 4.0, xml_esc(label));
    }
    if rows.iter().any(|r| r.provenance == STAND_IN) {
        let _ = writeln!(s, "<text x=\"{}\" y=\"{}\" fill=\"#b00020\" font-weight=\"bold\">dashed: stand-in, not simulation data</text>", ml + 8.0, mt + 16.0);
    }
    s.push_str("</svg>\n");
    s
}

fn xml_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// ------------------------------------------------------------------ methods text

pub const REFS_BIB: &str = r#"@ARTICLE{Ferland2017RMxAA..53..385F,
       author = {{Ferland}, G.~J. and {Chatzikos}, M. and {Guzm{\'a}n}, F. and {Lykins}, M.~L. and {van Hoof}, P.~A.~M. and {Williams}, R.~J.~R. and {Abel}, N.~P. and {Badnell}, N.~R. and {Keenan}, F.~P. and {Porter}, R.~L. and {Stancil}, P.~C.},
        title = "{The 2017 Release Cloudy}",
      journal = {Revista Mexicana de Astronom{\'\i}a y Astrof{\'\i}sica},
         year = 2017,
       volume = {53},
        pages = {385-438}
}

@ARTICLE{Chatzikos2023RMxAA..59..327C,
       author = {{Chatzikos}, M. and {Bianchi}, S. and {Camilloni}, F. and {Chakraborty}, P. and {Gunasekera}, C.~M. and {Guzm{\'a}n}, F. and {Milby}, J.~S. and {Sarkar}, A. and {Shaw}, G. and {van Hoof}, P.~A.~M. and {Ferland}, G.~J.},
        title = "{The 2023 Release of Cloudy}",
      journal = {Revista Mexicana de Astronom{\'\i}a y Astrof{\'\i}sica},
         year = 2023,
       volume = {59},
        pages = {327-343},
          doi = {10.22201/ia.01851101p.2023.59.02.12}
}

@ARTICLE{FaucherGiguere2020,
  author = {{Faucher-Gigu{\`e}re}, Claude-Andr{\'e}},
  title = "{A cosmic UV/X-ray background model update}",
  journal = {\mnras},
  year = 2020,
  volume = {493},
  number = {2},
  pages = {1614-1632},
  doi = {10.1093/mnras/staa302}
}

@ARTICLE{FaucherGiguere2009,
  author = {{Faucher-Gigu{\`e}re}, Claude-Andr{\'e} and {Lidz}, Adam and {Zaldarriaga}, Matias and {Hernquist}, Lars},
  title = "{A New Calculation of the Ionizing Background Spectrum and the Effects of HeII Reionization}",
  journal = {\apj},
  year = 2009,
  volume = {703},
  pages = {1416-1443}
}

@ARTICLE{Wilson1927,
  author = {{Wilson}, Edwin B.},
  title = "{Probable Inference, the Law of Succession, and Statistical Inference}",
  journal = {Journal of the American Statistical Association},
  year = 1927,
  volume = {22},
  pages = {209-212}
}
"#;

pub struct MethodsFacts {
    pub n_objects: usize,
    pub n_rays: usize,
    pub counts: Counts,
    pub models: BTreeSet<String>,
    pub hi_sources: BTreeSet<String>,
    /// Star-forming gas rules the server reported (`GasSnapshot::cold_phase`).
    pub cold_phases: BTreeSet<String>,
    pub estimators: BTreeSet<String>,
    pub n_components: usize,
    pub version: String,
    pub commit: String,
    /// Distinct impact parameters, azimuths for grid surveys (empty for random sightlines).
    pub grid: Option<(Vec<f64>, Vec<f64>)>,
}

pub fn methods_text(spec: &Spec, f: &MethodsFacts) -> String {
    let o = &spec.observation;
    let ions = spec
        .ion_ids()
        .iter()
        .map(|i| i.spec().label.to_string())
        .collect::<Vec<_>>()
        .join(", ");
    let (cloudy, uvb) = if f.models.iter().any(|m| m.contains("c23"))
        && !f.models.iter().any(|m| m.contains("c17"))
    {
        (
            "CLOUDY c23.01 \\citep{Chatzikos2023RMxAA..59..327C}",
            "FG20 \\citep{FaucherGiguere2020}",
        )
    } else if f.models.iter().any(|m| m.contains("c23")) {
        (
            "CLOUDY c17.03 \\citep{Ferland2017RMxAA..53..385F} and c23.01 \\citep{Chatzikos2023RMxAA..59..327C}",
            "FG11 \\citep{FaucherGiguere2009} and FG20 \\citep{FaucherGiguere2020}",
        )
    } else {
        (
            "CLOUDY c17.03 \\citep{Ferland2017RMxAA..53..385F}",
            "FG11 \\citep{FaucherGiguere2009}",
        )
    };
    let geom = if let Some(r) = &spec.sightlines.random {
        format!(
            "{} sightlines per object with impact parameters drawn {} between {} and {} kpc and azimuths uniform in [0, 360) deg (seed {})",
            r.count,
            if r.b_distribution.as_deref().unwrap_or("area") == "area" { "uniformly in b$^2$" } else { "uniformly in b" },
            r.b_min_kpc,
            r.b_max_kpc,
            r.seed
        )
    } else {
        match &f.grid {
            Some((b, az)) => format!(
                "a grid of {} impact parameters from {} to {} kpc and {} azimuth{} per impact parameter",
                b.len(),
                b.first().copied().unwrap_or(0.0),
                b.last().copied().unwrap_or(0.0),
                az.len(),
                if az.len() == 1 { "" } else { "s" }
            ),
            None => "a grid of impact parameters and azimuths".to_string(),
        }
    };
    let snr = match o.snr.filter(|s| *s > 0.0) {
        Some(s) => format!("a continuum S/N of {s} per resolution element with photon noise seeded per sightline from base seed {}", o.noise_seed),
        None => "no added noise".to_string(),
    };
    let turb = if o.b_turb_kms > 0.0 {
        format!("Line widths combine the thermal width of each gas cell in quadrature with an assumed turbulent broadening of {} km s$^{{-1}}$.", o.b_turb_kms)
    } else {
        "Line widths are the thermal widths of the gas cells; no turbulent broadening was added.".to_string()
    };
    let fits = if spec.fit.enabled {
        format!(" Absorption was decomposed automatically with HaloSight's multi-component Voigt fitter, which returned {} components in total.", f.n_components)
    } else {
        String::new()
    };
    let crit = if spec.covering.criterion_name() == "log_n" {
        format!("a true column density of at least $\\log N = {}$ (per-ion thresholds are listed in the covering-fraction table)", spec.covering.default_log_n_min)
    } else {
        format!(
            "an observed equivalent width detected at $W_r/\\sigma \\ge {}$",
            spec.covering.min_sigma
        )
    };
    let hi = if f.hi_sources.is_empty() {
        "unreported".to_string()
    } else {
        f.hi_sources
            .iter()
            .map(|h| tex_esc(h))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let estimators = f
        .estimators
        .iter()
        .map(|e| match e.as_str() {
            cgs_core::kernel_ray::ESTIMATOR_KERNEL => "the line integral of each particle's smoothing kernel",
            cgs_core::kernel_ray::ESTIMATOR_GRID_CELLS => "the exact path through every grid cell",
            cgs_core::kernel_ray::ESTIMATOR_NEAREST_CELL => "the nearest gas cell at every point of the path",
            other => other,
        })
        .collect::<Vec<_>>()
        .join(" or ");
    let cold: Vec<_> = f.cold_phases.iter().map(|c| tex_esc(c)).collect();
    let cold = if cold.is_empty() { "unreported".to_string() } else { cold.join("; ") };
    let estimators = if estimators.is_empty() { "an unrecorded estimator".to_string() } else { estimators };
    let mut s = String::new();
    if f.counts.stand_in > 0 {
        let _ = writeln!(
            s,
            "% WARNING: {} of {} rays are procedural stand-ins, not simulation cells. Do not publish statements about real halos from them.",
            f.counts.stand_in, f.n_rays
        );
    }
    let _ = write!(
        s,
        "We cast {} sightlines through {} object{} ({}) using HaloSight v{} (commit {}), with {}. \
         Column densities along each path come from {}. \
         Ion abundances were taken from {} tables with the {} ultraviolet background, \
         attenuated for self-shielding as built into those tables (Rahmati et al. 2013 prescription), \
         with the neutral hydrogen fraction from the source \\texttt{{{}}}. \
         Gas on an effective equation of state was treated by the rule: {}. \
         For each sightline we synthesized Voigt-profile absorption spectra of {} over $[{}, {}]$ km s$^{{-1}}$ in {} pixels at a resolving power of $R = {}$ with {}. {}{} \
         The covering fraction $f_c$ in each impact-parameter bin is the fraction of sightlines with {}, \
         quoted with 68\\% Wilson score intervals \\citep{{Wilson1927}}.",
        f.n_rays,
        f.n_objects,
        if f.n_objects == 1 { "" } else { "s" },
        geom,
        f.version,
        f.commit,
        if f.counts.stand_in == 0 { "gas cells from hosted simulation bundles" } else if f.counts.real == 0 { "procedural stand-in objects, which are not simulation data" } else { "a mix of simulation gas cells and procedural stand-in objects (kept separate in all tables)" },
        estimators,
        cloudy,
        uvb,
        hi,
        cold,
        ions,
        o.velocity_window_kms[0],
        o.velocity_window_kms[1],
        o.num_pixels,
        o.resolving_power,
        snr,
        turb,
        fits,
        crit
    );
    s.push('\n');
    s
}

// ------------------------------------------------------------------ manifest

pub fn utc_iso(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

pub fn file_entry(out: &Path, name: &str) -> Value {
    let bytes = std::fs::read(out.join(name)).unwrap_or_default();
    json!({"file": name, "bytes": bytes.len(), "sha256": sha256_hex(&bytes)})
}

pub fn write_text(path: &Path, text: &str) -> std::io::Result<()> {
    write_atomic(path, text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::survey_run::record::build_record;
    use crate::survey_run::record::tests::{reply, SPEC};

    fn recs(spec: &Spec, logn: &[f64], prov_real: bool) -> Vec<Value> {
        let plan = spec.plan().unwrap();
        plan.iter()
            .enumerate()
            .map(|(i, p)| {
                let mut r = reply(
                    if prov_real {
                        "simulation_cells"
                    } else {
                        "procedural_stand_in"
                    },
                    !prov_real,
                );
                r["spectra"][0]["log10_n_cm2"] = json!(logn[i % logn.len()]);
                let mut spec2 = spec.clone();
                if !prov_real {
                    for o in &mut spec2.objects {
                        o.source = crate::survey_run::spec::Source::Procedural;
                    }
                }
                let mut p = p.clone();
                p.object.source = spec2.objects[0].source;
                build_record(&spec2, &p, "0.0.0", &r).unwrap()
            })
            .collect()
    }

    fn spec4() -> Spec {
        Spec::parse(&SPEC.replace(
            "impact_kpc = [20]",
            "impact_kpc = [20, 60]\nazimuth_deg = [0, 90]",
        ))
        .unwrap()
    }

    #[test]
    fn covering_fraction_counts_threshold_and_wilson() {
        let spec = spec4();
        // plan order: b=20 az0, b=20 az90, b=60 az0, b=60 az90
        let r = recs(&spec, &[14.5, 12.0, 13.5, 13.9], true);
        let rows = covering_rows(&spec, &r);
        assert_eq!(rows.len(), 2);
        let near = rows.iter().find(|x| x.b_lo == 20.0).unwrap();
        assert_eq!((near.n_rays, near.n_detect), (2, 1));
        assert!((near.fc - 0.5).abs() < 1e-12);
        let (lo, hi) = wilson_ci68(1, 2);
        assert!((near.lo - lo).abs() < 1e-12 && (near.hi - hi).abs() < 1e-12);
        let far = rows.iter().find(|x| x.b_lo == 60.0).unwrap();
        assert_eq!(far.n_detect, 2);
    }

    #[test]
    fn covering_table_prints_rounded_fractions() {
        let spec = spec4();
        let mut rows = covering_rows(&spec, &recs(&spec, &[14.5, 12.0, 13.5, 13.9], true));
        assert_eq!(rows.len(), 2);
        for (row, (k, n)) in rows.iter_mut().zip([(3, 4), (2, 3)]) {
            (row.lo, row.hi) = wilson_ci68(k, n);
            row.fc = k as f64 / n as f64;
        }
        let d = std::env::temp_dir().join(format!("cgs-cover-{}.csv", std::process::id()));
        covering_table(&rows).write_csv(&d).unwrap();
        let csv = std::fs::read_to_string(&d).unwrap();
        let _ = std::fs::remove_file(&d);
        let tails: Vec<String> = csv
            .lines()
            .skip(1)
            .map(|l| l.rsplitn(4, ',').take(3).collect::<Vec<_>>().join(","))
            .collect();
        // hi, lo, f_c; 3 of 4 used to print 0.8999999999999999,0.49999999999999994
        assert_eq!(tails, ["0.9,0.5,0.75", "0.864357,0.385643,0.666667"], "{csv}");
    }

    #[test]
    fn gate_refuses_standin_without_flag_and_separates_with_it() {
        let spec = spec4();
        let mut r = recs(&spec, &[14.0], true);
        r.extend(recs(&spec, &[14.0], false));
        let e = gate(&r, false).unwrap_err();
        assert!(
            e.contains("stand-ins") && e.contains("--allow-standin"),
            "{e}"
        );
        let c = gate(&r, true).unwrap();
        assert_eq!((c.real, c.stand_in), (4, 4));
        // With the flag, the covering rows are never pooled across provenance.
        let rows = covering_rows(&spec, &r);
        assert!(rows.iter().all(|x| x.n_rays == 2));
        assert_eq!(rows.iter().filter(|x| x.provenance == STAND_IN).count(), 2);
        let tex = covering_latex(&spec, &rows);
        assert!(tex.contains("STAND-IN, NOT SIMULATION DATA"));
        assert!(quicklook_svg(&spec, &rows).contains("stand-in, not simulation data"));
        assert!(gate(&recs(&spec, &[14.0], true), false).is_ok());
    }

    #[test]
    fn tables_have_schema_and_one_row_per_ray_ion() {
        let spec = spec4();
        let r = recs(&spec, &[14.0], true);
        let t = build_tables(&spec, &r);
        let names: Vec<&str> = t.rays.names.iter().map(String::as_str).collect();
        for want in [
            "ray_key",
            "provenance",
            "b_kpc",
            "ion",
            "log_n_true",
            "ew_sigma",
            "fit_n_components",
            "noise_seed",
            "b_turb_kms",
            "bundle_url",
        ] {
            assert!(names.contains(&want), "missing {want}");
        }
        assert_eq!(t.rays.rows(), 4);
        assert_eq!(t.components.rows(), 4);
        assert!(t.attribution.is_none());
    }

    #[test]
    fn utc_iso_known_dates() {
        assert_eq!(utc_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_iso(1_700_000_000), "2023-11-14T22:13:20Z");
    }

    #[test]
    fn spectra_npz_roundtrips_shapes() {
        let spec = spec4();
        let r = recs(&spec, &[14.0], true);
        let dir = std::env::temp_dir().join(format!("cgs-npz-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("s.npz");
        let n = write_spectra(&p, &spec, &r).unwrap();
        assert!(n >= 10);
        let mut z = zip::ZipArchive::new(std::fs::File::open(&p).unwrap()).unwrap();
        let mut names: Vec<String> = (0..z.len())
            .map(|i| z.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        names.sort();
        assert!(
            names.contains(&"flux__OVI.npy".to_string())
                && names.contains(&"velocity_kms.npy".to_string())
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
