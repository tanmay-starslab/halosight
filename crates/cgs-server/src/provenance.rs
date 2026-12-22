//! One provenance record for every `POST /api/toolkits/<id>/run` answer.
//!
//! The record is derived in a single place (the `/run` middleware) from the fields each handler
//! already returns, and fails closed: anything not explicitly marked as upstream is a preview.
//! Labs whose `ENGINE_POLICY` row says default upstream try the real upstream package unless the request says
//! otherwise; a failed attempt is reported as a preview with the worker's own reason.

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
    if !crate::toolkit_guard::policy_for(slug).is_some_and(|p| p.2) {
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
    o.insert("prefer_upstream".into(), json!(true));
    serde_json::to_vec(&v).ok()
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Package that actually runs for a lab whose `engine_used` does not name it.
fn default_package(slug: &str) -> &str {
    match slug {
        "rockstar" => "ytree",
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

fn sanitize_reason_line(line: &str) -> String {
    let mut out = String::new();
    let mut out_chars = 0usize;
    for raw_word in line.split_whitespace() {
        let cleaned = strip_control_and_ansi(raw_word);
        if cleaned.is_empty() || is_abs_path_token(&cleaned) {
            continue;
        }
        if !out.is_empty() {
            if out_chars >= 159 {
                break;
            }
            out.push(' ');
            out_chars += 1;
        }
        let remaining = 160 - out_chars;
        for ch in cleaned.chars().take(remaining) {
            out.push(ch);
            out_chars += 1;
        }
        if out_chars >= 160 {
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
}

/// Build the record. `body` is the handler's JSON object, `run_ms` the measured wall time.
pub fn build(slug: &str, body: &Value, run_ms: u128, extra: Extra) -> Value {
    let Extra { noted, env_missing } = extra;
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
    let partial = partial_dsps || partial_galapy;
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
        });
    }
    let group = crate::envs::group_for_toolkit(slug);
    let env_note = group
        .filter(|_| env_missing)
        .map(|g| format!("managed env '{g}' is not installed"));
    let worker = noted.as_deref().and_then(non_empty_short);
    let reason = if partial_dsps && named_upstream {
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
        if crate::toolkit_guard::policy_for(slug).is_some_and(|p| p.2) {
            "the upstream worker ran but reported no reason".to_string()
        } else {
            "this lab's Run uses the built-in model, no upstream call is wired to it".to_string()
        }
    });
    json!({
        "kind": "preview", "toolkit": slug, "package": null, "version": null,
        "call": "built-in preview", "run_ms": run_ms_safe,
        "reason": reason,
        "install_group": if env_missing { json!(group) } else { Value::Null },
    })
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
    let open = body.iter().position(|b| !b.is_ascii_whitespace())?;
    if body.get(open) != Some(&b'{') {
        return None;
    }
    let sep = if obj.is_empty() { "" } else { "," };
    let mut out = Vec::with_capacity(body.len() + fields.len() + 1);
    out.extend_from_slice(&body[..=open]);
    out.extend_from_slice(fields.as_bytes());
    out.extend_from_slice(sep.as_bytes());
    out.extend_from_slice(&body[open + 1..]);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ex(noted: Option<String>) -> Extra {
        Extra { noted, env_missing: false }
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
    fn splice_keeps_body_bytes_and_fixes_engine_used() {
        let out = splice(br#"{"x":0.10}"#, "rebound", 7, ex(None)).unwrap();
        let s = String::from_utf8(out).unwrap();
        assert!(s.contains("\"x\":0.10"));
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["engine_used"], "builtin_rust");
        assert_eq!(v["engine_provenance"]["kind"], "preview");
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
        assert_eq!(bounded.chars().count(), 159);
        assert!(!bounded.ends_with(' '));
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
        assert_eq!(empty_pkg["package"], "ytree");
        assert_eq!(empty_pkg["run_ms"], u64::MAX);
    }

    #[test]
    fn build_never_emits_empty_reason_or_trailing_comma_for_path_only_notes() {
        let missing_env = build(
            "halox",
            &json!({"engine_used": "builtin_rust"}),
            1,
            Extra {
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
            "the upstream worker ran but reported no reason"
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
        let (st, tmp) = state("up", Some(r#"{"ok":true,"engine_mode":"upstream","upstream_version":"2.1.1"}"#));
        let j = run(st.clone(), "halox", json!({})).await;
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
            if j["engine_provenance"]["kind"] != "upstream" {
                bad.push(format!("{slug}: {}", j["engine_provenance"]));
            }
        }
        assert!(bad.is_empty(), "{bad:#?}");
    }
}
