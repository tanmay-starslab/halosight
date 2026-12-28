//! One provenance record for every `POST /api/toolkits/<id>/run` answer.
//!
//! The record is derived in a single place (the `/run` middleware) from the fields each handler
//! already returns, and fails closed: anything not explicitly marked as upstream is a preview.
//! Labs whose `ENGINE_POLICY` row says default upstream try the real upstream package unless the request says
//! otherwise; a failed attempt is reported as a preview with the worker's own reason.

use crate::toolkit_guard::{missing_requirement, opt_in_reason, policy_for, EngineChoice};
use serde_json::{json, Value};

tokio::task_local! {
    /// Reason the last upstream attempt of this request failed (set by the worker runners).
    pub static UPSTREAM_REASON: std::cell::RefCell<Option<String>>;
}

/// Record why an upstream attempt did not produce the answer. No-op outside a `/run` request.
pub fn note_upstream_failure(msg: impl Into<String>) {
    let msg = msg.into();
    let _ = UPSTREAM_REASON.try_with(|c| *c.borrow_mut() = Some(msg));
}

/// Add `prefer_upstream: true` to the body of a verified lab unless the caller chose an engine.
/// Returns `None` when the body is left as is.
pub fn with_default_upstream(slug: &str, body: &[u8]) -> Option<Vec<u8>> {
    if !policy_for(slug).is_some_and(|p| p.2) {
        return None;
    }
    // An empty body stays empty so the handler still answers it with its 4xx (toolkits_contract_tests).
    let mut v: Value = serde_json::from_slice(body).ok()?;
    let o = v.as_object_mut()?;
    let explicit_mode = o
        .get("engine_mode")
        .and_then(Value::as_str)
        .is_some_and(|m| !m.trim().is_empty() && !m.trim().eq_ignore_ascii_case("auto"));
    if o.contains_key("prefer_upstream") || explicit_mode {
        return None;
    }
    // rbcodes has its own switch for the same choice.
    let on = o.get("prefer_python_bridge").and_then(Value::as_bool).unwrap_or(true);
    o.insert("prefer_upstream".into(), json!(on));
    serde_json::to_vec(&v).ok()
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Package that actually runs for a lab whose `engine_used` does not name it.
fn default_package(slug: &str) -> &str {
    match slug {
        "rockstar" => "pynbody",
        "galfit" => "statmorph",
        "eazy-sextractor" => "sep",
        "trident-yt" => "yt+trident",
        "pynbody-tangos" => "pynbody",
        "galpy-gala" => "galpy",
        "camb-class" => "camb",
        "radex" => "pythonradex",
        s => s,
    }
}

/// `upstream_pkg (1.2.3)` or `upstream_yt+trident (yt 4.4.4, trident 3.0)` -> (package, version).
fn split_engine_used(e: &str) -> (String, Option<String>) {
    let e = e.trim();
    let name = e.split(" (").next().unwrap_or(e).trim();
    let pkg = name.strip_prefix("upstream_").unwrap_or(name).trim().to_string();
    let ver = e
        .split_once(" (")
        .map(|(_, r)| r.trim().trim_end_matches(')').trim().to_string())
        .filter(|s| !s.is_empty() && s != "installed");
    (pkg, ver)
}

fn is_bare_abs_path(s: &str) -> bool {
    let s = s.trim_start_matches(['\'', '"', '(', '[', '{']);
    if s.starts_with('/') || s.starts_with("\\\\") {
        return true;
    }
    if s.as_bytes()
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case(b"file://"))
    {
        return true;
    }
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || (bytes[2] == b'/' && bytes.get(3) != Some(&b'/')))
}

fn is_abs_path_or_colon_value(s: &str) -> bool {
    let s = s.trim_start_matches(['\'', '"', '(', '[', '{']);
    if is_bare_abs_path(s) {
        return true;
    }
    if let Some((key, val)) = s.split_once(':') {
        if !key.is_empty() {
            let val = val.trim_start_matches(['\'', '"', '(', '[', '{']);
            if !val.starts_with("//") && is_bare_abs_path(val) {
                return true;
            }
        }
    }
    false
}

fn is_abs_path_token(word: &str) -> bool {
    if is_abs_path_or_colon_value(word) {
        return true;
    }
    let stripped = word.trim_start_matches(['\'', '"', '(', '[', '{']);
    if let Some((_, val)) = stripped.split_once('=') {
        return is_abs_path_or_colon_value(val);
    }
    false
}

fn strip_control_and_ansi(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            continue;
        }
        if !ch.is_control() {
            out.push(ch);
        }
    }
    out
}

/// Whole words only: a longer line ends in an ellipsis, not inside a word.
fn sanitize_reason_line(line: &str) -> String {
    let mut out = String::new();
    for raw_word in line.split_whitespace() {
        let cleaned = strip_control_and_ansi(raw_word);
        if cleaned.is_empty() || is_abs_path_token(&cleaned) {
            continue;
        }
        if out.is_empty() {
            out.extend(cleaned.chars().take(160));
        } else if out.chars().count() + 1 + cleaned.chars().count() < 160 {
            out.push(' ');
            out.push_str(&cleaned);
        } else {
            if out.chars().count() < 160 {
                out.push('…');
            }
            break;
        }
    }
    out
}

/// Last non-empty sanitized line, no paths of the host, at most 160 characters.
fn short(msg: &str) -> String {
    for line in msg.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let sanitized = sanitize_reason_line(trimmed);
        if !sanitized.is_empty() {
            return sanitized;
        }
    }
    String::new()
}

fn non_empty_short(msg: &str) -> Option<String> {
    let s = short(msg);
    (!s.is_empty()).then_some(s)
}

/// What the middleware knows beyond the body.
pub struct Extra {
    /// Reason a worker reported for failing.
    pub noted: Option<String>,
    /// The lab's managed env group exists and is not installed.
    pub env_missing: bool,
    /// What the request and the saved backend mode asked for.
    pub choice: EngineChoice,
}

/// Second sentence of the provenance line: results an upstream answer still takes from the built-in model.
/// Answers of `show_package_values` list them (field -> name); for the other labs the list is fixed here.
fn note(slug: &str, body: &Value) -> Option<String> {
    let Some(listed) = body.get("builtin_quantities").and_then(Value::as_object) else {
        return fixed_note(slug, body).map(str::to_string);
    };
    let mut names: Vec<&str> = listed.values().filter_map(Value::as_str).collect();
    names.sort_unstable();
    names.dedup();
    (!names.is_empty()).then(|| format!("Built-in: {}", names.join(", ")))
}

fn fixed_note(slug: &str, body: &Value) -> Option<&'static str> {
    match slug {
        "emcee-dynesty" if str_of(body, "sampler_used") == Some("dynesty") => {
            Some("Built-in: MCMC values, chains and plots")
        }
        "emcee-dynesty" => Some("Built-in: nested sampling, chains and plots"),
        "pyneb" => Some("Built-in: abundances and diagnostic curves"),
        "rbcodes" if body.get("log_n_from_rbcodes").and_then(Value::as_bool) != Some(true) => {
            Some("Built-in: column density, continuum curve and profiles")
        }
        "rbcodes" => Some("Built-in: continuum curve and profiles"),
        "camb-class" => Some("Built-in: sound horizon at recombination, growth, equality and neutrino scales"),
        "galfit" => Some("Built-in: Sersic fit, images and profile"),
        "linetools" if body.get("lines_from_linetools").and_then(Value::as_u64)
            < body.get("analyses").and_then(Value::as_array).map(|a| a.len() as u64) =>
        {
            Some("Built-in: some of the lines, velocities, profiles, limits and ion totals")
        }
        "linetools" => Some("Built-in: velocities, profiles, limits and ion totals"),
        "phoebe" => Some("Built-in: Roche geometry, masses and fit chi2"),
        "pyigm" => Some("Built-in: CGM covering fraction"),
        _ => None,
    }
}

/// Build the record. `body` is the handler's JSON object, `run_ms` the measured wall time.
pub fn build(slug: &str, body: &Value, run_ms: u128, extra: Extra) -> Value {
    let Extra { noted, env_missing, choice } = extra;
    let engine_used = str_of(body, "engine_used").unwrap_or("");
    let bridge = body.get("external_bridge");
    let exec_upstream = str_of(body, "execution_mode") == Some("upstream")
        || str_of(body, "engine_mode").is_some_and(|m| m.eq_ignore_ascii_case("upstream"));
    let named_upstream = engine_used.starts_with("upstream")
        || engine_used.starts_with("external_")
        || engine_used.starts_with("python_");
    // dsps labels `engine_used` upstream even when only cosmology and dust ran upstream,
    // and galapy does the same when only CSM+SFH ran without a full GXY SED synthesis.
    let partial_dsps = slug == "dsps" && str_of(body, "upstream_scope") != Some("sps");
    let partial_galapy =
        slug == "galapy" && str_of(body, "upstream_execution_path") != Some("galapy.Galaxy.GXY");
    // Without the FSPS tables prospector builds the model and its priors but no SED.
    let partial_prospector = slug == "prospector"
        && body
            .pointer("/upstream_prospector/fsps_sps_executed")
            .or_else(|| body.get("fsps_sps_executed"))
            .and_then(Value::as_bool)
            != Some(true);
    let partial = partial_dsps || partial_galapy || partial_prospector;
    let upstream = (named_upstream || exec_upstream) && !partial;
    let call = if !engine_used.is_empty() && engine_used != crate::TOOLKIT_ENGINE_USED_BUILTIN {
        engine_used.to_string()
    } else {
        String::new()
    };
    let run_ms_safe = u64::try_from(run_ms).unwrap_or(u64::MAX);
    if upstream {
        let (mut pkg, mut ver) = split_engine_used(&call);
        if call.is_empty()
            || pkg.is_empty()
            || pkg == "upstream"
            || pkg.starts_with("external_")
            || pkg.starts_with("python_")
        {
            pkg = default_package(slug).to_string();
            ver = bridge
                .and_then(|b| str_of(b, &format!("{slug}_version")))
                .map(str::to_string);
        }
        let ver = ver
            .or_else(|| str_of(body, "engine_version").map(str::to_string))
            .or_else(|| str_of(body, "upstream_version").map(str::to_string));
        return json!({
            "kind": "upstream", "toolkit": slug, "package": pkg, "version": ver,
            "call": if call.is_empty() { format!("upstream_{pkg}") } else { call },
            "run_ms": run_ms_safe, "reason": null, "install_group": Value::Null,
            "note": note(slug, body),
        });
    }
    let group = crate::envs::group_for_toolkit(slug);
    let env_note = group
        .filter(|_| env_missing)
        .map(|g| format!("managed env '{g}' is not installed"));
    let worker = noted.as_deref().and_then(non_empty_short);
    let default_upstream = policy_for(slug).is_some_and(|p| p.2);
    let needs = missing_requirement(slug);
    let reason = if partial_prospector && named_upstream {
        Some("prospector built the model and priors only (FSPS data not installed), the SED is the built-in model".to_string())
    } else if choice == EngineChoice::Preview && default_upstream {
        Some("the built-in model was selected for this run".to_string())
    } else if partial_dsps && named_upstream {
        Some("dsps ran only the cosmology and dust curve upstream, the SED is the built-in model".to_string())
    } else if partial_galapy && named_upstream {
        Some("galapy ran only the cosmology and SFH upstream (full GXY SED skipped), the SED is the built-in model".to_string())
    } else {
        (match (env_note, worker) {
            (Some(e), Some(w)) => Some(format!("{e}, {w}")),
            (Some(e), None) => Some(e),
            (None, Some(w)) => Some(w),
            (None, None) => None,
        })
        .or_else(|| str_of(body, "fallback_reason").and_then(non_empty_short))
        .or_else(|| str_of(body, "upstream_fallback_reason").and_then(non_empty_short))
        .or_else(|| match (needs, opt_in_reason(slug)) {
            (Some(n), Some(o)) => Some(format!("{o} and needs {n}")),
            (Some(n), None) => Some(format!("upstream needs {n}")),
            (None, Some(o)) if choice == EngineChoice::Preview => Some(o.to_string()),
            _ => None,
        })
        .or_else(|| str_of(body, "external_engine_note").and_then(non_empty_short))
        .or_else(|| {
            body.get("warnings")
                .and_then(Value::as_array)
                .and_then(|w| {
                    w.iter()
                        .filter_map(Value::as_str)
                        .filter(|s| s.contains("pstream"))
                        .find_map(non_empty_short)
                })
        })
        .or_else(|| bridge.and_then(|b| str_of(b, "install_hint")).and_then(non_empty_short))
        .or_else(|| str_of(body, "install_hint").and_then(non_empty_short))
        .or_else(|| str_of(body, "provenance_note").and_then(non_empty_short))
    };
    let reason = reason.and_then(|r| non_empty_short(&r)).unwrap_or_else(|| {
        if default_upstream {
            "the upstream attempt gave no answer and no reason".to_string()
        } else {
            "this lab's Run uses the built-in model, no upstream call is wired to it".to_string()
        }
    });
    json!({
        "kind": "preview", "toolkit": slug, "package": null, "version": null,
        "call": "built-in preview", "run_ms": run_ms_safe,
        "reason": reason,
        "install_group": if env_missing { json!(group) } else { Value::Null },
        "note": Value::Null,
    })
}

/// Error of a run that required upstream but was answered by the built-in model (`body` carries the record).
pub fn unmet_upstream(body: &[u8]) -> Option<String> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let p = v.get("engine_provenance")?;
    (p["kind"] != "upstream").then(|| {
        format!(
            "Upstream was required for {} but did not run: {}. Choose the built-in model to get a preview.",
            p["toolkit"].as_str().unwrap_or("this lab"),
            p["reason"].as_str().unwrap_or("no reason given").trim_end_matches('.')
        )
    })
}

/// Routes behind the "Run Upstream" buttons, besides `/api/toolkits/<id>/run`.
pub fn is_action_path(path: &str) -> bool {
    matches!(
        path,
        "/api/wave3d/upstream-run"
            | "/api/mcmc-sim/upstream-run"
            | "/api/upstream-sed/run"
            | "/api/upstream-dynamics/run"
            | "/api/upstream-spec/run-step"
    ) || path.strip_prefix("/api/toolkits/").is_some_and(|p| p.ends_with("/upstream"))
}

/// Lab a "Run Upstream" button answer belongs to, for the routes other than `/run`.
pub fn action_slug(path: &str, request: &Value) -> Option<String> {
    if let Some(slug) = path.strip_prefix("/api/toolkits/").and_then(|p| p.strip_suffix("/upstream")) {
        return policy_for(slug).map(|p| p.0.to_string());
    }
    let key = match path {
        "/api/wave3d/upstream-run" | "/api/mcmc-sim/upstream-run" => "toolkit",
        "/api/upstream-sed/run" | "/api/upstream-dynamics/run" => "engine",
        "/api/upstream-spec/run-step" => {
            return Some(
                match str_of(request, "step")? {
                    "aodm" => "rbcodes",
                    "voigt_fit" => "voigtfit",
                    _ => "linetools",
                }
                .to_string(),
            )
        }
        _ => return None,
    };
    let id = str_of(request, key)?.to_ascii_lowercase();
    policy_for(&id)
        .map(|p| p.0)
        .or_else(|| {
            crate::toolkit_guard::MODE_ALIASES
                .iter()
                .find(|(_, a)| a.contains(&id.as_str()))
                .map(|(s, _)| *s)
        })
        .map(str::to_string)
}

/// The record for a "Run Upstream" answer. Those routes say `engine_mode: "upstream"` only when the
/// package ran, and name it in one of several fields.
pub fn build_action(slug: &str, body: &Value, run_ms: u128) -> Value {
    let ran = str_of(body, "engine_mode") == Some("upstream")
        && body.get("ok").and_then(Value::as_bool) != Some(false)
        && !(slug == "prospector" && body.get("fsps_sps_executed").and_then(Value::as_bool) == Some(false));
    let run_ms = u64::try_from(run_ms).unwrap_or(u64::MAX);
    if !ran {
        let reason = ["fallback_reason", "error", "message"]
            .iter()
            .find_map(|k| str_of(body, k))
            .or_else(|| body.pointer("/warnings/0").and_then(Value::as_str))
            .and_then(non_empty_short)
            .or_else(|| missing_requirement(slug).map(|n| format!("upstream needs {n}")))
            .unwrap_or_else(|| "the upstream attempt gave no answer and no reason".to_string());
        return json!({
            "kind": "preview", "toolkit": slug, "package": null, "version": null,
            "call": "built-in preview", "run_ms": run_ms, "reason": reason,
            "install_group": null, "note": null,
        });
    }
    // The sampler button runs emcee, dynesty or both; its result has one block per sampler that ran.
    let samplers: Vec<&str> = ["emcee", "dynesty"]
        .into_iter()
        .filter(|s| slug == "emcee-dynesty" && body.pointer(&format!("/result/{s}")).is_some_and(Value::is_object))
        .collect();
    let samplers = samplers.join("+");
    let named = ["package", "engine_package", "engine_used"]
        .iter()
        .find_map(|k| str_of(body, k))
        .or_else(|| body.pointer("/result/engine").and_then(Value::as_str))
        .or_else(|| str_of(body, "engine"))
        .or_else(|| Some(samplers.as_str()).filter(|s| !s.is_empty()));
    let (pkg, ver) = split_engine_used(named.unwrap_or_else(|| default_package(slug)));
    let installed = |name: &str| {
        body.get("packages")?.as_array()?.iter().find(|p| {
            str_of(p, "name").is_some_and(|n| n.eq_ignore_ascii_case(name))
        }).and_then(|p| str_of(p, "version"))
    };
    let parts: Vec<&str> = pkg.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
    let ver = ver
        .or_else(|| ["version", "engine_version", "upstream_version"].iter().find_map(|k| str_of(body, k)).map(str::to_string))
        .or_else(|| match parts.as_slice() {
            [one] => installed(one).map(str::to_string),
            many => {
                let v: Vec<String> = many.iter().filter_map(|p| installed(p).map(|v| format!("{p} {v}"))).collect();
                (!v.is_empty()).then(|| v.join(", "))
            }
        });
    let builtin: Vec<String> = body
        .get("engine_steps")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|s| str_of(s, "engine_mode") == Some("builtin_preview"))
        .filter_map(|s| str_of(s, "step"))
        .map(|s| s.replace('_', " "))
        .collect();
    let note = (!builtin.is_empty()).then(|| format!("Built-in: {}", builtin.join(", ")));
    json!({
        "kind": "upstream", "toolkit": slug, "package": pkg, "version": ver,
        "call": format!("upstream_{pkg}"), "run_ms": run_ms, "reason": null,
        "install_group": null, "note": note,
    })
}

/// Splice the record of a "Run Upstream" answer in as the first key of its JSON object.
pub fn splice_action(body: &[u8], slug: &str, run_ms: u128) -> Option<Vec<u8>> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let obj = v.as_object()?;
    splice_fields(body, obj.is_empty(), &format!("\"engine_provenance\":{}", build_action(slug, &v, run_ms)))
}

fn splice_fields(body: &[u8], empty: bool, fields: &str) -> Option<Vec<u8>> {
    let open = body.iter().position(|b| !b.is_ascii_whitespace())?;
    if body.get(open) != Some(&b'{') {
        return None;
    }
    let sep = if empty { "" } else { "," };
    let mut out = Vec::with_capacity(body.len() + fields.len() + 1);
    out.extend_from_slice(&body[..=open]);
    out.extend_from_slice(fields.as_bytes());
    out.extend_from_slice(sep.as_bytes());
    out.extend_from_slice(&body[open + 1..]);
    Some(out)
}

/// Splice `"engine_provenance":{..}` (and a correct `engine_used` when the handler set none) in as
/// the first keys of a JSON object body, like the existing `engine_used` splice (no re-rounding).
pub fn splice(body: &[u8], slug: &str, run_ms: u128, extra: Extra) -> Option<Vec<u8>> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let obj = v.as_object()?;
    let prov = build(slug, &v, run_ms, extra);
    let mut fields = format!("\"engine_provenance\":{prov}");
    if !obj.contains_key("engine_used") {
        let used = if prov["kind"] == "upstream" {
            prov["call"].as_str().unwrap_or(crate::TOOLKIT_ENGINE_USED_BUILTIN).to_string()
        } else {
            crate::TOOLKIT_ENGINE_USED_BUILTIN.to_string()
        };
        fields.push_str(&format!(",\"engine_used\":{}", Value::String(used)));
    }
    splice_fields(body, obj.is_empty(), &fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ex(noted: Option<String>) -> Extra {
        Extra { noted, env_missing: false, choice: EngineChoice::TryUpstream }
    }

    #[test]
    fn default_body_prefers_upstream_for_verified_labs_only() {
        let b = with_default_upstream("dsps", b"{}").expect("injected");
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap()["prefer_upstream"], true);
        assert!(with_default_upstream("cloudy", b"{}").is_none());
        assert!(with_default_upstream("dsps", b"").is_none());
        assert!(with_default_upstream("dsps", br#"{"prefer_upstream":false}"#).is_none());
        assert!(with_default_upstream("dsps", br#"{"engine_mode":"preview"}"#).is_none());
        assert!(with_default_upstream("dsps", br#"{"engine_mode":"auto"}"#).is_some());
        let off = with_default_upstream("rbcodes", br#"{"prefer_python_bridge":false}"#).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&off).unwrap()["prefer_upstream"], false);
    }

    #[test]
    fn upstream_needs_an_explicit_marker_and_dsps_needs_sps() {
        let up = build("halox", &json!({"engine_used":"upstream_halox (2.1.1)"}), 5, ex(None));
        assert_eq!((up["kind"].as_str(), up["package"].as_str(), up["version"].as_str()),
                   (Some("upstream"), Some("halox"), Some("2.1.1")));
        let pre = build("halox", &json!({"engine_used":"builtin_rust"}), 5, ex(Some("no env".into())));
        assert_eq!(pre["kind"], "preview");
        assert_eq!(pre["reason"], "no env");
        let part = build("dsps", &json!({"engine_used":"upstream_dsps (0.4.8)","upstream_scope":"cosmology"}), 5, ex(None));
        assert_eq!(part["kind"], "preview");
        let gal_part = build(
            "galapy",
            &json!({"engine_used":"upstream_galapy (0.6.3)","upstream_execution_path":"galapy.Cosmology.CSM+StarFormationHistory.SFH"}),
            5,
            ex(None),
        );
        assert_eq!(gal_part["kind"], "preview");
        assert!(gal_part["reason"].as_str().unwrap().contains("galapy"));
        let gal_full = build(
            "galapy",
            &json!({"engine_used":"upstream_galapy (0.6.3)","upstream_execution_path":"galapy.Galaxy.GXY"}),
            5,
            ex(None),
        );
        assert_eq!(
            (gal_full["kind"].as_str(), gal_full["package"].as_str(), gal_full["version"].as_str()),
            (Some("upstream"), Some("galapy"), Some("0.6.3"))
        );
        let rb = build("rebound", &json!({"execution_mode":"upstream","external_bridge":{"rebound_version":"4.4.3"}}), 5, ex(None));
        assert_eq!(rb["kind"], "upstream");
    }

    #[test]
    fn a_partial_run_is_a_preview_and_a_required_one_is_an_error() {
        let body = |fsps: bool| json!({"engine_used":"upstream_prospector (1.4.1)","engine_mode":"upstream",
            "upstream_prospector":{"fsps_sps_executed":fsps}});
        let part = build("prospector", &body(false), 5, ex(None));
        assert_eq!(part["kind"], "preview", "{part}");
        assert!(part["reason"].as_str().unwrap().contains("FSPS"), "{part}");
        assert_eq!(build("prospector", &body(true), 5, ex(None))["kind"], "upstream");

        let quiet = splice(br#"{"engine_used":"builtin_rust","upstream_fallback_reason":"kernel does not support ufuncs"}"#,
            "galfit", 5, ex(None)).unwrap();
        let e = unmet_upstream(&quiet).expect("built-in answer to a required run");
        assert!(e.contains("galfit") && e.contains("kernel does not support ufuncs"), "{e}");
        let ran = splice(br#"{"engine_used":"upstream_statmorph (0.7.3)"}"#, "galfit", 5, ex(None)).unwrap();
        assert!(unmet_upstream(&ran).is_none());
    }

    #[test]
    fn the_reason_says_what_the_run_was_asked_to_do() {
        let reason = |slug: &str, choice| {
            let e = Extra { noted: None, env_missing: false, choice };
            build(slug, &json!({"engine_used":"builtin_rust"}), 5, e)["reason"].as_str().unwrap().to_string()
        };
        assert_eq!(reason("radex", EngineChoice::Preview), "the built-in model was selected for this run");
        assert!(reason("radex", EngineChoice::TryUpstream).contains("no reason"));
        assert!(reason("pianistpy", EngineChoice::Preview).contains("3 minutes"));
        assert!(reason("swift", EngineChoice::Preview).contains("uploaded SWIFT HDF5 snapshot"));
        assert!(reason("thor", EngineChoice::Preview).contains("no upstream call is wired"));
    }

    #[test]
    fn upstream_answers_name_the_parts_they_did_not_compute() {
        let e = build("emcee-dynesty", &json!({"engine_used":"upstream_emcee (3.1.6)","sampler_used":"emcee"}), 5, ex(None));
        assert_eq!(e["note"], "Built-in: nested sampling, chains and plots");
        assert!(build("radex", &json!({"engine_used":"upstream_pythonradex"}), 5, ex(None))["note"].is_null());
        let listed = |q: Value| build("halox", &json!({"engine_used":"upstream_halox (1)","builtin_quantities":q}), 5, ex(None))["note"].clone();
        assert_eq!(listed(json!({"a.c":"concentration","a.r":"sound horizon","b":"concentration"})), "Built-in: concentration, sound horizon");
        assert!(listed(json!({})).is_null());
        let lt = |n: u64| build("linetools", &json!({"engine_used":"upstream_linetools (0.3.2)","lines_from_linetools":n,"analyses":[1,2]}), 5, ex(None))["note"].as_str().unwrap().contains("some of the lines");
        assert!(lt(1) && !lt(2));
        let rb = |own: bool| build("rbcodes", &json!({"engine_used":"python_rbcodes_bridge","log_n_from_rbcodes":own}), 5, ex(None))["note"].as_str().unwrap().contains("column density");
        assert!(rb(false) && !rb(true));
        let p = build("pyneb", &json!({"engine_used":"external_pyneb","upstream_version":"1.1.32"}), 5, ex(None));
        assert_eq!((p["kind"].as_str(), p["package"].as_str(), p["version"].as_str()), (Some("upstream"), Some("pyneb"), Some("1.1.32")));
        let r = build("rbcodes", &json!({"engine_used":"python_rbcodes_bridge","upstream_version":"3.1.0"}), 5, ex(None));
        assert_eq!((r["package"].as_str(), r["version"].as_str()), (Some("rbcodes"), Some("3.1.0")));
    }

    #[test]
    fn run_upstream_buttons_get_a_record_from_each_route_shape() {
        let slug = |p: &str, r: Value| action_slug(p, &r);
        assert_eq!(slug("/api/wave3d/upstream-run", json!({"toolkit":"pynbody"})).as_deref(), Some("pynbody-tangos"));
        assert_eq!(slug("/api/mcmc-sim/upstream-run", json!({"toolkit":"galfit"})).as_deref(), Some("galfit"));
        assert_eq!(slug("/api/upstream-dynamics/run", json!({"engine":"halox"})).as_deref(), Some("halox"));
        assert_eq!(slug("/api/upstream-spec/run-step", json!({"step":"aodm"})).as_deref(), Some("rbcodes"));
        assert_eq!(slug("/api/toolkits/colossus/upstream", json!({})).as_deref(), Some("colossus"));
        assert!(slug("/api/toolkits/nope/upstream", json!({})).is_none());
        assert!(is_action_path("/api/upstream-sed/run") && !is_action_path("/api/upstream-sed/status"));

        let pv = |s: &str, b: Value| {
            let r = build_action(s, &b, 9);
            (r["kind"].as_str().unwrap().to_string(), r["package"].as_str().unwrap_or("").to_string(), r["version"].as_str().unwrap_or("").to_string())
        };
        let t = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
        let pk = json!([{"installed":true,"name":"yt","version":"4.4.4"},{"installed":true,"name":"trident","version":"1.4.2"}]);
        assert_eq!(pv("trident-yt", json!({"engine_mode":"upstream","packages":pk,"result":{"engine":"yt+trident"}})), t("upstream", "yt+trident", "yt 4.4.4, trident 1.4.2"));
        let sk = json!([{"name":"emcee","version":"3.1.6"},{"name":"dynesty","version":"3.2.0"}]);
        assert_eq!(pv("emcee-dynesty", json!({"engine_mode":"upstream","packages":sk,"result":{"emcee":{},"dynesty":{}}})), t("upstream", "emcee+dynesty", "emcee 3.1.6, dynesty 3.2.0"));
        assert_eq!(pv("emcee-dynesty", json!({"engine_mode":"upstream","packages":sk,"result":{"emcee":{},"dynesty":null}})), t("upstream", "emcee", "3.1.6"));
        assert_eq!(pv("colossus", json!({"engine_mode":"upstream","ok":true,"package":"colossus","version":"1.4.0"})), t("upstream", "colossus", "1.4.0"));
        assert_eq!(pv("rbcodes", json!({"engine_mode":"upstream","engine_package":"rbcodes","engine_version":"3.1.0"})), t("upstream", "rbcodes", "3.1.0"));
        assert_eq!(pv("halox", json!({"engine_mode":"upstream","engine_used":"halox","upstream_version":"2.1.1"})), t("upstream", "halox", "2.1.1"));
        assert_eq!(pv("vpfit", json!({"engine_mode":"builtin_preview","engine_package":"VoigtFit"})).0, "preview");
        let hx = build_action("halox", &json!({"engine_mode":"upstream","engine_used":"halox","engine_steps":[
            {"engine_mode":"builtin_preview","step":"potential_profile"},{"engine_mode":"upstream","step":"hmf_dn_dlog10m"}]}), 9);
        assert_eq!(hx["note"], "Built-in: potential profile");
        let sed = build_action("dsps", &json!({"engine_mode":"analytical_preview","fallback_reason":"no SSP template HDF5 file"}), 9);
        assert_eq!((sed["kind"].as_str(), sed["reason"].as_str()), (Some("preview"), Some("no SSP template HDF5 file")));
        let out = splice_action(br#"{"engine_mode":"upstream","x":0.10}"#, "galfit", 9).unwrap();
        assert!(String::from_utf8(out).unwrap().starts_with(r#"{"engine_provenance":{"#));
    }

    #[test]
    fn splice_keeps_body_bytes_and_fixes_engine_used() {
        let out = splice(br#"{"x":0.10}"#, "rebound", 7, ex(None)).unwrap();
        let s = String::from_utf8(out).unwrap();
        assert!(s.contains("\"x\":0.10"));
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["engine_used"], "builtin_rust");
        assert_eq!(v["engine_provenance"]["kind"], "preview");
    }

    #[tokio::test]
    async fn a_worker_traceback_gives_its_exception_as_the_reason() {
        // The head of the traceback was kept before, so the reason was "Error pr); ran Analytical Preview (Built-in Rust)."
        let frames = "  File \"/opt/envs/lens/lib/python3.12/site-packages/lenstronomy/Util/util.py\", line 9, in <module>\n    import numpy as np\n".repeat(4);
        let stderr = format!(
            "Traceback (most recent call last):\n{frames}ImportError: Error processing the compiled numpy modules.\n\nThey were built for another Python version, so the package cannot be imported here and the lens model cannot run in this environment.\n"
        );
        let msg = crate::cosmo_igm_upstream::sanitize_worker_stderr(&stderr);
        let warned = format!("{}upstream_lenstronomy_worker error: No module named 'numba'\n", "UserWarning: slow path\n".repeat(40));
        assert_eq!(crate::cosmo_igm_upstream::sanitize_worker_stderr(&warned), "No module named 'numba'");
        let pth = "Error processing line 1 of /opt/venv/lib/python3.12/site-packages/distutils-precedence.pth:\n\n  Traceback (most recent call last):\n    File \"<frozen site>\", line 206, in addpackage\n  ModuleNotFoundError: No module named '_distutils_hack'\n\nRemainder of file ignored\n";
        assert!(crate::cosmo_igm_upstream::sanitize_worker_stderr(pth).starts_with("ModuleNotFoundError: No module named '_distutils_hack'"));
        let (fallback, noted) = UPSTREAM_REASON
            .scope(std::cell::RefCell::new(None), async {
                let f = crate::toolkit_guard::fallback_reason("lenstronomy", axum::http::StatusCode::BAD_GATEWAY, &msg);
                (f, UPSTREAM_REASON.with(|c| c.borrow().clone()))
            })
            .await;
        assert!(fallback.starts_with("Upstream lenstronomy unavailable (ImportError: Error processing"), "{fallback}");
        let rec = build("lenstronomy", &json!({"engine_used": "builtin_rust", "fallback_reason": fallback}), 5, ex(noted));
        assert_eq!(
            rec["reason"],
            "ImportError: Error processing the compiled numpy modules. They were built for another Python version, so the package cannot be imported here and the lens…"
        );
    }

    #[test]
    fn short_redacts_quoted_keyed_and_windows_paths_and_skips_path_only_lines() {
        assert_eq!(
            short("error opening '/home/alice/data.h5': permission denied"),
            "error opening permission denied"
        );
        assert_eq!(
            short("File=\"/tmp/cgs/mod.py\" failed path=/opt/venv/bin/python"),
            "failed"
        );
        assert_eq!(
            short("missing C:\\Users\\alice\\venv\\python.exe module"),
            "missing module"
        );
        assert_eq!(
            short("import failed at C:/Users/alice/pkg.py"),
            "import failed at"
        );
        assert_eq!(
            short("rate=10 km/s url=https://example.com/api url:https://example.org/v1"),
            "rate=10 km/s url=https://example.com/api url:https://example.org/v1"
        );
        assert_eq!(
            short("cannot read file:///home/alice/data.h5 URI='file:///Users/alice/x.h5'"),
            "cannot read"
        );
        assert_eq!(
            short("path:/home/alice/venv/bin/python error:/tmp/mod.py failed"),
            "failed"
        );
        assert_eq!(
            short("err:C:\\Users\\alice\\x.py unc=\\\\server\\share\\data.h5 denied"),
            "denied"
        );
        assert_eq!(
            short("\x1b[31m/home/alice/x.py\x1b[0m failed"),
            "failed"
        );
        assert_eq!(short("real failure\n/tmp/only/path\n   \n"), "real failure");
        assert_eq!(short("/tmp/only/path\n('/opt/venv')"), "");
        assert_eq!(short(&"a".repeat(300)).chars().count(), 160);
        let boundary = format!("{} tail", "a".repeat(159));
        let bounded = short(&boundary);
        assert_eq!(bounded, format!("{}…", "a".repeat(159)));
        assert_eq!(short("résumé"), "résumé");
        assert_eq!(short("failed—timeout"), "failed—timeout");
        assert_eq!(short("αβγδ"), "αβγδ");
    }

    #[test]
    fn split_engine_used_handles_trailing_whitespace_and_empty_versions() {
        assert_eq!(
            split_engine_used("upstream_halox (2.1.1)  "),
            ("halox".into(), Some("2.1.1".into()))
        );
        assert_eq!(
            split_engine_used("upstream_halox (installed)"),
            ("halox".into(), None)
        );
        assert_eq!(
            split_engine_used("upstream_halox (   )"),
            ("halox".into(), None)
        );
        assert_eq!(split_engine_used("upstream_"), ("".into(), None));
    }

    #[test]
    fn build_handles_non_object_body_empty_upstream_pkg_and_u128_max_run_ms() {
        let non_obj = build("halox", &json!(null), u128::MAX, ex(None));
        assert_eq!(non_obj["kind"], "preview");
        assert_eq!(non_obj["run_ms"], u64::MAX);
        assert!(!non_obj["reason"].as_str().unwrap().is_empty());

        let empty_pkg = build(
            "rockstar",
            &json!({"engine_used": "upstream_ (1.2.3)"}),
            u128::MAX,
            ex(None),
        );
        assert_eq!(empty_pkg["kind"], "upstream");
        assert_eq!(empty_pkg["package"], "pynbody");
        assert_eq!(empty_pkg["run_ms"], u64::MAX);
    }

    #[test]
    fn build_never_emits_empty_reason_or_trailing_comma_for_path_only_notes() {
        let missing_env = build(
            "halox",
            &json!({"engine_used": "builtin_rust"}),
            1,
            Extra {
                choice: EngineChoice::TryUpstream,
                noted: Some("/home/alice/venv/bin/python".into()),
                env_missing: true,
            },
        );
        let reason = missing_env["reason"].as_str().unwrap();
        assert!(reason.contains("managed env 'jax' is not installed"), "{reason}");
        assert!(!reason.ends_with(", "), "{reason}");

        let fallback_chain = build(
            "halox",
            &json!({
                "engine_used": "builtin_rust",
                "fallback_reason": "/tmp/secret/path",
                "warnings": ["/opt/secret/upstream"],
                "install_hint": "install halox extra"
            }),
            2,
            ex(Some("   \n/var/tmp/only".into())),
        );
        assert_eq!(fallback_chain["reason"], "install halox extra");

        let all_blank = build(
            "halox",
            &json!({"engine_used": "builtin_rust", "fallback_reason": "/tmp/only"}),
            3,
            ex(Some("/tmp/also-only".into())),
        );
        assert_eq!(
            all_blank["reason"],
            "the upstream attempt gave no answer and no reason"
        );
    }

    #[test]
    fn splice_rejects_non_objects_and_handles_empty_object_and_whitespace() {
        assert!(splice(b"", "rebound", 1, ex(None)).is_none());
        assert!(splice(b"   ", "rebound", 1, ex(None)).is_none());
        assert!(splice(b"[]", "rebound", 1, ex(None)).is_none());
        assert!(splice(b"null", "rebound", 1, ex(None)).is_none());
        assert!(splice(b"{bad", "rebound", 1, ex(None)).is_none());

        let empty_obj = splice(b"  {}", "rebound", 4, ex(None)).unwrap();
        let parsed: Value = serde_json::from_slice(&empty_obj).unwrap();
        assert_eq!(parsed["engine_used"], "builtin_rust");
        assert_eq!(parsed["engine_provenance"]["kind"], "preview");
        assert_eq!(parsed["engine_provenance"]["run_ms"], 4);
    }

    #[test]
    fn with_default_upstream_rejects_malformed_and_non_object_bodies() {
        assert!(with_default_upstream("dsps", b"[]").is_none());
        assert!(with_default_upstream("dsps", b"null").is_none());
        assert!(with_default_upstream("dsps", b"{bad").is_none());
        assert!(with_default_upstream("../dsps", b"{}").is_none());
        assert!(with_default_upstream("dsps", br#"{"engine_mode":"  auto  "}"#).is_some());
        assert!(with_default_upstream("dsps", br#"{"engine_mode":"upstream"}"#).is_none());
    }
}

#[cfg(all(test, unix))] // stub interpreter is a shell script
mod http_tests {
    //! CI-safe: a stub interpreter stands in for the managed `jax` env, so no real package is needed.
    use crate::{build_router, AppState};
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use std::os::unix::fs::PermissionsExt;
    use tower::ServiceExt;

    fn state(tag: &str, stub: Option<&str>) -> (AppState, std::path::PathBuf) {
        let tmp = std::env::temp_dir().join(format!("cgs-prov-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let root = tmp.join("managed_envs");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
        if let Some(out) = stub {
            let name = "0123456789abcdef-0123456789abcdef";
            let group = root.join("envs").join("jax");
            let bin = group.join(name).join("venv").join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            let py = bin.join("python");
            std::fs::write(&py, format!("#!/bin/sh\ncat >/dev/null\nprintf '%s' '{out}'\n")).unwrap();
            std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::write(group.join("current"), format!("{name}\n")).unwrap();
        }
        let mut st = AppState::new(tmp.clone(), tmp.join("ui"));
        st.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(Some(root), crate::envs::bundled_groups()));
        (st, tmp)
    }

    async fn run(st: AppState, slug: &str, body: Value) -> Value {
        let resp = build_router(st)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/toolkits/{slug}/run"))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(resp.status().is_success(), "{slug}: {}", resp.status());
        serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap()
    }

    fn ambient_python_overridden() -> bool {
        std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.to_string_lossy().trim().is_empty())
    }

    #[tokio::test]
    async fn default_body_runs_upstream_when_the_env_works_and_prefer_false_is_honoured() {
        if ambient_python_overridden() {
            return;
        }
        let (st, tmp) = state("up", Some(r#"{"ok":true,"engine_mode":"upstream","package":"halox","version":"2.1.1","display":{"summary":{"bias_at_1e14":9.5}},"builtin":{"mass_points.c_primary":"concentration"},"conventions":{}}"#));
        let j = run(st.clone(), "halox", json!({})).await;
        assert_eq!(j["summary"]["bias_at_1e14"], 9.5, "the window's field holds the package's value");
        assert!(j["summary"]["e_z"].is_number(), "what the package did not send stays");
        assert_eq!(j["engine_provenance"]["note"], "Built-in: concentration");
        let p = &j["engine_provenance"];
        assert_eq!(p["kind"], "upstream", "{p}");
        assert_eq!((p["package"].as_str(), p["version"].as_str()), (Some("halox"), Some("2.1.1")));
        assert_eq!(j["engine_used"], "upstream_halox (2.1.1)");
        let j = run(st, "halox", json!({"prefer_upstream": false})).await;
        assert_eq!(j["engine_provenance"]["kind"], "preview");
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[tokio::test]
    async fn failed_upstream_is_a_preview_with_the_reason_and_an_install_offer() {
        if ambient_python_overridden() {
            return;
        }
        let (st, tmp) = state("fail", Some(r#"{"ok":false,"engine_mode":"builtin_preview","error":"halox is not importable"}"#));
        let j = run(st, "halox", json!({})).await;
        let p = &j["engine_provenance"];
        assert_eq!(p["kind"], "preview", "{p}");
        assert!(p["reason"].as_str().unwrap().contains("halox is not importable"), "{p}");
        assert_eq!(j["engine_used"], "builtin_rust");
        let _ = std::fs::remove_dir_all(tmp);
        let (st, tmp) = state("noenv", None);
        let j = run(st, "halox", json!({})).await;
        assert_eq!(j["engine_provenance"]["kind"], "preview");
        assert_eq!(j["engine_provenance"]["install_group"], "jax");
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[tokio::test]
    async fn every_run_answer_carries_the_record_and_non_verified_labs_stay_preview() {
        if ambient_python_overridden() {
            return;
        }
        let (st, tmp) = state("walk", None);
        for slug in ["cloudy", "vpfit", "skirt", "rebound", "dsps", "halox"] {
            let j = run(st.clone(), slug, json!({})).await;
            let p = &j["engine_provenance"];
            for k in ["kind", "toolkit", "call", "run_ms"] {
                assert!(!p[k].is_null(), "{slug}: missing {k} in {p}");
            }
            assert_eq!(p["kind"], "preview", "{slug}: {p}");
            assert!(j["engine_used"].is_string());
        }
        let _ = std::fs::remove_dir_all(tmp);
    }

    /// Needs the real managed envs (about 1 GB): `cargo test -p cgs-server -- --ignored real_env`.
    #[tokio::test]
    #[ignore = "needs installed managed envs and CGS_ENVS_DIR"]
    async fn real_env_default_body_returns_an_upstream_engine_for_every_verified_lab() {
        let root = std::env::var("CGS_ENVS_DIR").expect("CGS_ENVS_DIR");
        let tmp = std::env::temp_dir().join(format!("cgs-prov-real-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut st = AppState::new(tmp.clone(), tmp.join("ui"));
        st.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(Some(root.into()), crate::envs::bundled_groups()));
        let mut bad = vec![];
        for (slug, _, _) in crate::toolkit_guard::ENGINE_POLICY.iter().filter(|p| p.2) {
            let j = run(st.clone(), slug, json!({})).await;
            // dsps without its SSP templates is a preview by design, and the status says what is missing.
            if j["engine_provenance"]["kind"] != "upstream" && crate::toolkit_guard::missing_requirement(slug).is_none() {
                bad.push(format!("{slug}: {}", j["engine_provenance"]));
            }
        }
        assert!(bad.is_empty(), "{bad:#?}");
    }
}
