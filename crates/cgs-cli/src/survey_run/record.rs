//! One ray: request construction, the real-cells versus stand-in gate, and the per-ray record
//! that is written to `rays/<key>.json` (the unit of resume).

use cgs_core::IonId;
use serde_json::{json, Value};

use super::spec::{ion_key, RayPlan, Source, Spec};

pub const RECORD_SCHEMA: u64 = 1;
pub const REAL: &str = "real_cells";
pub const STAND_IN: &str = "stand_in";

pub fn synthesis_json(spec: &Spec, noise_seed: u64) -> Value {
    let o = &spec.observation;
    let snr = o.snr.filter(|s| *s > 0.0);
    json!({
        "v_min_kms": o.velocity_window_kms[0],
        "v_max_kms": o.velocity_window_kms[1],
        "num_pixels": o.num_pixels,
        "b_turb_kms": o.b_turb_kms,
        "resolving_power": o.resolving_power,
        "resolving_power_euv": o.resolving_power_euv,
        "resolving_power_xray": o.resolving_power_xray,
        "snr": snr,
        "noise_seed": noise_seed,
        "run_voigt_fit": spec.fit.enabled,
    })
}

fn attribution_json(spec: &Spec) -> Option<Value> {
    let a = spec.attribution.as_ref()?;
    let [lo, hi] = a.window_kms.unwrap_or(spec.observation.velocity_window_kms);
    let id = super::spec::canon_ion(&a.ion)?;
    Some(json!({ "ion": ion_key(id), "v_lo_kms": lo, "v_hi_kms": hi, "cell_profiles": false }))
}

/// `(path, body)` for the route that serves this ray.
pub fn request_for(spec: &Spec, plan: &RayPlan) -> (&'static str, Value) {
    let noise_seed = spec.ray_noise_seed(&plan.key);
    let ions: Vec<String> = spec.ion_ids().into_iter().map(ion_key).collect();
    let (p0, p1) = crate::hosted_endpoints_from_b_kpc(
        plan.b_kpc,
        spec.sightlines.length_kpc,
        plan.azimuth_deg,
        plan.inclination_deg,
    );
    let mut body = serde_json::Map::new();
    body.insert("synthesis".into(), synthesis_json(spec, noise_seed));
    body.insert("include_samples".into(), json!(false));
    body.insert("include_flux_true".into(), json!(false));
    body.insert("include_flux_lsf".into(), json!(false));
    if let Some(m) = &spec.model.ionization {
        body.insert("model".into(), json!(m));
    }
    if let Some(m) = &spec.model.hi_model {
        body.insert("hi_model".into(), json!(m));
    }
    if let Some(e) = &spec.model.estimator {
        body.insert("estimator".into(), json!(e));
    }
    if let Some(a) = attribution_json(spec) {
        body.insert("attribution".into(), a);
    }
    match plan.object.source {
        Source::Hosted => {
            body.insert("object_id".into(), json!(plan.object.id));
            body.insert("p0".into(), json!(p0));
            body.insert("p1".into(), json!(p1));
            body.insert("ions".into(), json!(ions));
            body.insert("include_absorbers".into(), json!(false));
            if let Some(n) = spec.sightlines.num_samples {
                body.insert("num_samples".into(), json!(n));
            }
            if let Some(u) = &plan.object.base_url {
                body.insert("base_url".into(), json!(u));
            }
            if let Some(u) = &plan.object.bundle_url {
                body.insert("bundle_url".into(), json!(u));
            }
            ("/api/hosted/raycast", Value::Object(body))
        }
        Source::Procedural => {
            let d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
            // the server makes gas only for an id that asks for the demo
            body.insert("object_id".into(), json!(format!("demo-{}", plan.object.id)));
            body.insert(
                "ray".into(),
                json!({
                    "origin_kpc": p0,
                    "direction": [d[0] / len, d[1] / len, d[2] / len],
                    "length_kpc": len,
                    "num_samples": spec.sightlines.num_samples.unwrap_or(256),
                    "step_kpc": null,
                    "redshift": null,
                    "hubble_flow": false,
                }),
            );
            ("/api/raycast", Value::Object(body))
        }
    }
}

/// Real simulation cells only when the server says so: judged from the response, never from the request.
pub fn classify(resp: &Value) -> (&'static str, String) {
    let dp = resp
        .get("data_provenance")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let synthetic = resp
        .get("synthetic")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if dp == "simulation_cells" && !synthetic {
        (REAL, dp)
    } else {
        (
            STAND_IN,
            if dp.is_empty() {
                "unreported".to_string()
            } else {
                dp
            },
        )
    }
}

fn f(v: &Value, k: &str) -> Value {
    v.get(k)
        .cloned()
        .filter(Value::is_number)
        .unwrap_or(Value::Null)
}

fn farr(v: &Value, k: &str) -> Value {
    v.get(k)
        .cloned()
        .filter(Value::is_array)
        .unwrap_or_else(|| json!([]))
}

/// Failure reason for a non-success reply (hosted "no bundle" replies are reported as unavailable).
pub fn error_from_reply(code: u16, body: &Value) -> String {
    if body.get("available").and_then(Value::as_bool) == Some(false) {
        let why = body
            .get("fallback_reason")
            .and_then(Value::as_str)
            .unwrap_or("no hosted bundle");
        return format!("unavailable (HTTP {code}): {why}");
    }
    let msg = body
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("request failed");
    format!("HTTP {code}: {msg}")
}

/// Build the per-ray record from a server reply. Fails (and writes nothing) when the reply does not
/// match what the spec declared, so a stand-in can never be filed as a real-cell ray.
pub fn build_record(
    spec: &Spec,
    plan: &RayPlan,
    engine_version: &str,
    resp: &Value,
) -> Result<Value, String> {
    if resp.get("available").and_then(Value::as_bool) == Some(false) {
        return Err(error_from_reply(404, resp));
    }
    let (prov, dp) = classify(resp);
    if plan.object.source == Source::Hosted && prov != REAL {
        return Err(format!(
            "provenance mismatch: object '{}' is declared hosted (real cells) but the server reported data_provenance '{dp}'",
            plan.object.id
        ));
    }
    let want = spec.ion_ids();
    let spectra = resp
        .get("spectra")
        .and_then(Value::as_array)
        .ok_or("reply has no spectra")?;
    let mut velocity: Value = json!([]);
    let mut ions = Vec::new();
    for id in want {
        let key = ion_key(id);
        let s = spectra
            .iter()
            .find(|s| s.get("ion").and_then(Value::as_str) == Some(key.as_str()))
            .ok_or_else(|| format!("reply has no spectrum for ion {key}"))?;
        if velocity.as_array().is_some_and(Vec::is_empty) {
            velocity = farr(s, "velocity_kms");
        }
        let kin = s.get("kinematics").cloned().unwrap_or(Value::Null);
        let fit = s.get("voigt_fit").filter(|v| !v.is_null());
        let comps: Vec<Value> = fit
            .and_then(|v| v.get("components"))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|c| json!({"log_n": f(c, "log10_n_cm2"), "b_kms": f(c, "b_kms"), "v_kms": f(c, "v_center_kms")}))
                    .collect()
            })
            .unwrap_or_default();
        ions.push(json!({
            "ion": key,
            "label": s.get("label").cloned().unwrap_or(Value::Null),
            "lambda_a": f(s, "lambda_a"),
            "log_n_true": f(s, "log10_n_cm2"),
            "ew_ma": f(&kin, "ew_ma"),
            "ew_err_ma": f(&kin, "ew_err_ma"),
            "log_n_aod": f(&kin, "log_n_aod"),
            "log_n_aod_err": f(&kin, "log_n_aod_err"),
            "dv90_kms": f(&kin, "dv90_kms"),
            "v_centroid_kms": f(&kin, "v_centroid_kms"),
            "saturated": kin.get("saturated").and_then(Value::as_bool),
            "fit_run": spec.fit.enabled,
            "fit_red_chi2": fit.map(|v| f(v, "reduced_chi2")).unwrap_or(Value::Null),
            "fit_log_n": fit.map(|v| f(&v["column"], "log10_n_fit")).unwrap_or(Value::Null),
            "fit_status": fit.map(|v| v["column"]["status"].clone()).unwrap_or(Value::Null),
            "fit_log_n_limit": fit.map(|v| f(&v["column"], "log10_n_limit")).unwrap_or(Value::Null),
            "fit_minus_gas_dex": fit.map(|v| f(&v["gas"], "offset_dex")).unwrap_or(Value::Null),
            "fit_warnings": fit.and_then(|v| v["warnings"].as_array()).map(|w| w.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")),
            "components": comps,
            "flux_observed": farr(s, "flux_observed"),
            "flux_err": farr(s, "flux_err"),
            "model_flux": fit.map(|v| farr(v, "model_flux")).unwrap_or_else(|| json!([])),
        }));
    }
    let attribution = resp.get("attribution").filter(|v| !v.is_null()).map(|a| {
        let top = spec
            .attribution
            .as_ref()
            .and_then(|x| x.top_cells)
            .unwrap_or(5);
        let cells: Vec<Value> = a
            .get("cells")
            .and_then(Value::as_array)
            .map(|c| c.iter().take(top).cloned().collect())
            .unwrap_or_default();
        json!({
            "ion": a.get("ion").cloned().unwrap_or(Value::Null),
            "v_lo_kms": f(a, "v_lo_kms"),
            "v_hi_kms": f(a, "v_hi_kms"),
            "tau_total": f(a, "tau_total"),
            "mean_log_t": f(a, "mean_log_t"),
            "mean_log_nh": f(a, "mean_log_nh"),
            "mean_log_z": f(a, "mean_log_z"),
            "mean_s_kpc": f(a, "mean_s_kpc"),
            "num_contributing": f(a, "num_contributing"),
            "cells": cells,
        })
    });
    if spec.attribution.is_some() && attribution.is_none() {
        return Err("attribution was requested but the reply has none".into());
    }
    let s = |k: &str| {
        resp.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    Ok(json!({
        "schema": RECORD_SCHEMA,
        "ray_key": plan.key,
        "physics_hash": spec.physics_hash(engine_version),
        "engine_version": engine_version,
        "git_commit": crate::survey_run::GIT_COMMIT,
        "index": plan.index,
        "object_id": plan.object.id,
        "suite": plan.object.suite,
        "source": plan.object.source.as_str(),
        "b_kpc": plan.b_kpc,
        "azimuth_deg": plan.azimuth_deg,
        "inclination_deg": plan.inclination_deg,
        "length_kpc": spec.sightlines.length_kpc,
        "noise_seed": spec.ray_noise_seed(&plan.key),
        "b_turb_kms": spec.observation.b_turb_kms,
        "provenance": prov,
        "data_provenance": dp,
        "server_source": s("source"),
        "bundle_url": s("bundle_url"),
        "cache_status": s("cache_status"),
        "model": s("model"),
        "hi_source": s("hi_source"),
        "cold_phase": s("cold_phase"),
        "estimator": resp["estimator"]["id"].as_str().unwrap_or(""),
        "estimator_kernel": resp["estimator"]["gas_kernel"].clone(),
        "abundance_source": s("abundance_source"),
        "num_cells": resp.get("num_cells_intersected").cloned().unwrap_or(Value::Null),
        "total_nh_cm2": f(resp, "total_nh_cm2"),
        "anomalies": resp.get("anomalies").and_then(Value::as_array).map_or(0, Vec::len),
        "velocity_kms": velocity,
        "ions": ions,
        "attribution": attribution,
    }))
}

pub fn ion_from_key(k: &str) -> Option<IonId> {
    super::spec::canon_ion(k)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::survey_run::spec::Spec;

    pub const SPEC: &str = r#"
[survey]
name = "t"
[[object]]
id = "cgm-1"
[sightlines]
impact_kpc = [20]
[observation]
ions = ["OVI"]
resolving_power = 20000
snr = 20
"#;

    /// A reply with the same shape the server sends (one ion, four pixels).
    pub fn reply(dp: &str, synthetic: bool) -> Value {
        json!({
            "available": true, "source": "hosted_option_b", "synthetic": synthetic, "data_provenance": dp,
            "bundle_url": "https://huggingface.co/x/gas.cgs1", "cache_status": "disk_hit",
            "model": "c17-fg11", "hi_source": "snapshot_x_HI", "cold_phase": "none: test", "abundance_source": "a",
            "estimator": {"id": "kernel_integral", "reason": "r", "gas_kernel": {"kernel": "cubic_spline"}},
            "num_cells_intersected": 12, "total_nh_cm2": 1.0e19,
            "spectra": [{
                "ion": "OVI", "label": "O VI 1032", "lambda_a": 1031.9,
                "velocity_kms": [-30.0, -10.0, 10.0, 30.0],
                "flux_observed": [1.0, 0.5, 0.4, 1.0], "flux_err": [0.05, 0.05, 0.05, 0.05],
                "log10_n_cm2": 14.2,
                "voigt_fit": {"components": [{"log10_n_cm2": 14.1, "b_kms": 20.0, "v_center_kms": 0.0}],
                              "model_flux": [1.0, 0.5, 0.45, 1.0], "reduced_chi2": 1.1,
                              "column": {"status": "lower_limit", "log10_n_fit": 14.1, "log10_n_limit": 13.9, "reasons": ["Saturated, narrow."]},
                              "gas": {"log10_n_gas": 14.2, "offset_dex": -0.1, "disagrees": false}, "warnings": ["Saturated, narrow."]},
                "kinematics": {"ew_ma": 120.0, "ew_err_ma": 10.0, "log_n_aod": 14.0, "log_n_aod_err": 0.05,
                               "dv90_kms": 40.0, "v_centroid_kms": 1.0, "saturated": false}
            }]
        })
    }

    #[test]
    fn real_reply_is_classified_real_and_record_has_fit_and_spectrum() {
        let spec = Spec::parse(SPEC).unwrap();
        let plan = &spec.plan().unwrap()[0];
        let rec = build_record(&spec, plan, "0.0.0", &reply("simulation_cells", false)).unwrap();
        assert_eq!(rec["provenance"], REAL);
        assert_eq!(rec["estimator"], "kernel_integral");
        assert_eq!(rec["estimator_kernel"]["kernel"], "cubic_spline");
        assert_eq!(rec["ions"][0]["components"][0]["b_kms"], 20.0);
        let io = &rec["ions"][0];
        assert_eq!((io["fit_status"].as_str(), io["fit_log_n_limit"].as_f64(), io["fit_minus_gas_dex"].as_f64()), (Some("lower_limit"), Some(13.9), Some(-0.1)));
        let table = super::super::collect::build_tables(&spec, std::slice::from_ref(&rec)).rays.to_csv();
        assert!(table.contains(",lower_limit,13.9,-0.1,\"Saturated, narrow.\","), "{table}");
        assert_eq!(rec["ions"][0]["flux_observed"].as_array().unwrap().len(), 4);
        assert_eq!(rec["velocity_kms"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn hosted_object_refuses_a_stand_in_reply() {
        let spec = Spec::parse(SPEC).unwrap();
        let plan = &spec.plan().unwrap()[0];
        let e =
            build_record(&spec, plan, "0.0.0", &reply("procedural_stand_in", true)).unwrap_err();
        assert!(e.contains("provenance mismatch"), "{e}");
        // A reply that says nothing about its provenance is not trusted either.
        let mut r = reply("simulation_cells", false);
        r.as_object_mut().unwrap().remove("data_provenance");
        assert!(build_record(&spec, plan, "0.0.0", &r).is_err());
        // Synthetic wins over a simulation_cells label.
        assert_eq!(classify(&reply("simulation_cells", true)).0, STAND_IN);
    }

    #[test]
    fn procedural_object_is_filed_as_stand_in() {
        let spec =
            Spec::parse(&SPEC.replace("id = \"cgm-1\"", "id = \"cgm-1\"\nsource = \"procedural\""))
                .unwrap();
        let plan = &spec.plan().unwrap()[0];
        let rec = build_record(&spec, plan, "0.0.0", &reply("procedural_stand_in", true)).unwrap();
        assert_eq!(rec["provenance"], STAND_IN);
        assert_eq!(request_for(&spec, plan).0, "/api/raycast");
    }

    #[test]
    fn missing_ion_and_unavailable_replies_fail_loudly() {
        let spec = Spec::parse(SPEC).unwrap();
        let plan = &spec.plan().unwrap()[0];
        let mut r = reply("simulation_cells", false);
        r["spectra"][0]["ion"] = json!("HI");
        assert!(build_record(&spec, plan, "0.0.0", &r)
            .unwrap_err()
            .contains("no spectrum for ion OVI"));
        let un = json!({"available": false, "fallback_reason": "No Option B CGS1 gas bundle"});
        assert!(build_record(&spec, plan, "0.0.0", &un)
            .unwrap_err()
            .starts_with("unavailable"));
    }

    #[test]
    fn hosted_request_carries_two_point_ray_synthesis_and_fit_flag() {
        let spec = Spec::parse(SPEC).unwrap();
        let plan = &spec.plan().unwrap()[0];
        let (path, b) = request_for(&spec, plan);
        assert_eq!(path, "/api/hosted/raycast");
        assert_eq!(b["synthesis"]["run_voigt_fit"], true);
        assert_eq!(b["synthesis"]["noise_seed"], spec.ray_noise_seed(&plan.key));
        assert_eq!(b["ions"][0], "OVI");
        let p0 = b["p0"].as_array().unwrap();
        let p1 = b["p1"].as_array().unwrap();
        // Impact parameter of the segment about the origin equals b.
        let d: Vec<f64> = (0..3)
            .map(|i| p1[i].as_f64().unwrap() - p0[i].as_f64().unwrap())
            .collect();
        let n = d.iter().map(|x| x * x).sum::<f64>().sqrt();
        let cross = [
            p0[1].as_f64().unwrap() * d[2] - p0[2].as_f64().unwrap() * d[1],
            p0[2].as_f64().unwrap() * d[0] - p0[0].as_f64().unwrap() * d[2],
            p0[0].as_f64().unwrap() * d[1] - p0[1].as_f64().unwrap() * d[0],
        ];
        let bimp = cross.iter().map(|x| x * x).sum::<f64>().sqrt() / n;
        assert!((bimp - 20.0).abs() < 1e-9, "{bimp}");
    }
}
