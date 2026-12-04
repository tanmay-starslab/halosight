//! Lossless binary transport for the large float arrays in spectrum and map responses.
//!
//! Chosen by `Accept: application/x-cgs-bin`; every other client gets the JSON it gets today.
//!
//! Layout (all little-endian):
//! - `CGSBIN01` (8 bytes), then `u32` header length `H`.
//! - `H` bytes of JSON, padded with spaces so the data section starts on an 8-byte boundary.
//! - The data section.
//!
//! The header is the JSON response. Each array of 16 or more elements that are all floats or
//! `null` (at least one float) is replaced by `{"$cgsbin": [dtype, byte_offset, len]}`, which
//! points into the data section. `dtype` is `"f32"` when every value is exactly representable in
//! f32, otherwise `"f64"`. JSON cannot carry NaN (serde_json writes non-finite floats as `null`),
//! so a NaN in a block always means `null`. Integer arrays and short arrays stay in the header,
//! so decoding gives back exactly the `serde_json::Value` the JSON path would have serialised.

use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::Value;

pub(crate) const MIME: &str = "application/x-cgs-bin";
const MAGIC: &[u8; 8] = b"CGSBIN01";
const MIN_LEN: usize = 16;
const KEY: &str = "$cgsbin";

pub(crate) fn wants_binary(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|m| {
            m.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case(MIME)
        })
}

/// `Json(payload)` unless the client asked for [`MIME`].
pub(crate) fn respond<T: Serialize>(headers: &HeaderMap, payload: T) -> Response {
    let mut resp = if wants_binary(headers) {
        match serde_json::to_value(&payload) {
            Ok(v) => (
                [(header::CONTENT_TYPE, HeaderValue::from_static(MIME))],
                encode(v),
            )
                .into_response(),
            Err(_) => Json(payload).into_response(),
        }
    } else {
        Json(payload).into_response()
    };
    resp.headers_mut()
        .append(header::VARY, HeaderValue::from_static("accept"));
    resp
}

pub(crate) fn encode(mut v: Value) -> Vec<u8> {
    let mut data = Vec::new();
    lift(&mut v, &mut data);
    let mut head = serde_json::to_vec(&v).unwrap_or_else(|_| b"null".to_vec());
    while !(12 + head.len()).is_multiple_of(8) {
        head.push(b' ');
    }
    let mut out = Vec::with_capacity(12 + head.len() + data.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(&data);
    out
}

fn lift(v: &mut Value, data: &mut Vec<u8>) {
    match v {
        Value::Array(a) => match float_array(a) {
            Some(fits_f32) => {
                let off = data.len();
                for x in a.iter() {
                    let f = x.as_f64().unwrap_or(f64::NAN);
                    if fits_f32 {
                        data.extend_from_slice(&(f as f32).to_le_bytes());
                    } else {
                        data.extend_from_slice(&f.to_le_bytes());
                    }
                }
                while !data.len().is_multiple_of(8) {
                    data.push(0);
                }
                let dtype = if fits_f32 { "f32" } else { "f64" };
                *v = serde_json::json!({ KEY: [dtype, off, a.len()] });
            }
            None => a.iter_mut().for_each(|x| lift(x, data)),
        },
        Value::Object(m) => m.values_mut().for_each(|x| lift(x, data)),
        _ => {}
    }
}

/// `Some(fits_f32)` for a long array of floats and nulls with at least one float.
fn float_array(a: &[Value]) -> Option<bool> {
    if a.len() < MIN_LEN {
        return None;
    }
    let (mut any, mut fits_f32) = (false, true);
    for x in a {
        match x {
            Value::Null => {}
            Value::Number(n) if n.is_f64() => {
                let f = n.as_f64()?;
                any = true;
                fits_f32 &= f64::from(f as f32) == f;
            }
            _ => return None,
        }
    }
    any.then_some(fits_f32)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Reference decoder; the UI (`ui/src/api/binaryPayload.ts`) and the Python SDK mirror it.
    pub(crate) fn decode(buf: &[u8]) -> Value {
        assert_eq!(&buf[..8], MAGIC);
        let h = u32::from_le_bytes(buf[8..12].try_into().unwrap()) as usize;
        let data = &buf[12 + h..];
        let mut v: Value = serde_json::from_slice(&buf[12..12 + h]).unwrap();
        fn walk(v: &mut Value, data: &[u8]) {
            if let Some(r) = v.as_object().and_then(|m| m.get(KEY)).cloned() {
                let (dt, off, n) = (
                    r[0].as_str().unwrap(),
                    r[1].as_u64().unwrap() as usize,
                    r[2].as_u64().unwrap() as usize,
                );
                let w = if dt == "f32" { 4 } else { 8 };
                *v = Value::Array(
                    data[off..off + n * w]
                        .chunks_exact(w)
                        .map(|c| {
                            let f = if w == 4 {
                                f64::from(f32::from_le_bytes(c.try_into().unwrap()))
                            } else {
                                f64::from_le_bytes(c.try_into().unwrap())
                            };
                            serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number)
                        })
                        .collect(),
                );
                return;
            }
            match v {
                Value::Array(a) => a.iter_mut().for_each(|x| walk(x, data)),
                Value::Object(m) => m.values_mut().for_each(|x| walk(x, data)),
                _ => {}
            }
        }
        walk(&mut v, data);
        v
    }

    /// Same value tree, with every number bit-equal (`to_bits`).
    pub(crate) fn assert_bit_equal(a: &Value, b: &Value, path: &str) {
        match (a, b) {
            (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
                let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
                assert_eq!(x.to_bits(), y.to_bits(), "{path}: {x} vs {y}");
            }
            (Value::Array(x), Value::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}: length");
                for (i, (p, q)) in x.iter().zip(y).enumerate() {
                    assert_bit_equal(p, q, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(x), Value::Object(y)) => {
                assert_eq!(
                    x.keys().collect::<Vec<_>>(),
                    y.keys().collect::<Vec<_>>(),
                    "{path}: keys"
                );
                for (k, p) in x {
                    assert_bit_equal(p, &y[k], &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(a, b, "{path}"),
        }
    }

    const FIXTURE_JSON: &str = include_str!("../tests/fixtures/binary_payload/payload.json");
    const FIXTURE_BIN: &[u8] = include_bytes!("../tests/fixtures/binary_payload/payload.bin");

    #[test]
    fn round_trip_is_bit_exact_and_matches_the_golden_fixture() {
        let v: Value = serde_json::from_str(FIXTURE_JSON).unwrap();
        let bin = encode(v.clone());
        if std::env::var_os("CGS_REGEN_FIXTURES").is_some() {
            std::fs::write(
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/tests/fixtures/binary_payload/payload.bin"
                ),
                &bin,
            )
            .unwrap();
        }
        assert_eq!(
            bin, FIXTURE_BIN,
            "encoder output drifted from the fixture the UI and SDK tests decode"
        );
        assert_bit_equal(&decode(&bin), &v, "$");
        let head = std::str::from_utf8(
            &bin[12..12 + u32::from_le_bytes(bin[8..12].try_into().unwrap()) as usize],
        )
        .unwrap();
        // f64 block, f32 block (with a null), and the integer / short / mixed arrays left inline.
        assert!(head.contains(r#""flux":{"$cgsbin":["f64","#), "{head}");
        assert!(head.contains(r#""values":{"$cgsbin":["f32","#), "{head}");
        assert!(
            head.contains(r#""counts":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]"#),
            "{head}"
        );
        assert!(head.contains(r#""origin_kpc":[0.1,0.2,0.3]"#), "{head}");
        assert!((12 + head.len()).is_multiple_of(8));
    }

    #[test]
    fn f32_values_survive_exactly_and_negative_zero_keeps_its_sign() {
        let mut xs: Vec<f32> = (0..20).map(|i| i as f32 * 0.1).collect();
        xs[0] = -0.0;
        xs[1] = f32::MAX;
        xs[2] = f32::MIN_POSITIVE / 4.0; // subnormal
        xs[3] = f32::NAN;
        let v = serde_json::to_value(serde_json::json!({ "a": xs })).unwrap();
        let back = decode(&encode(v.clone()));
        assert_bit_equal(&back, &v, "$");
        assert!(back["a"][3].is_null());
        assert_eq!(
            back["a"][0].as_f64().unwrap().to_bits(),
            (-0.0f64).to_bits()
        );
    }

    #[test]
    fn accept_negotiation() {
        let mut h = HeaderMap::new();
        assert!(!wants_binary(&h));
        h.insert(header::ACCEPT, HeaderValue::from_static("application/json"));
        assert!(!wants_binary(&h));
        h.insert(
            header::ACCEPT,
            HeaderValue::from_static("Application/X-CGS-Bin;q=1, application/json;q=0.5"),
        );
        assert!(wants_binary(&h));
    }

    /// JSON text writes an f32 as its shortest f32 decimal, which parses to a different double
    /// than the widened f32 the binary block carries. Those numbers must agree once rounded to
    /// f32; every other number must be bit-equal.
    fn assert_wire_equal(json: &Value, bin: &Value, path: &str) {
        match (json, bin) {
            (Value::Number(a), Value::Number(b)) if a.is_f64() || b.is_f64() => {
                let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                let same_f32 = f64::from(b as f32).to_bits() == b.to_bits()
                    && (a as f32).to_bits() == (b as f32).to_bits();
                assert!(a.to_bits() == b.to_bits() || same_f32, "{path}: {a} vs {b}");
            }
            (Value::Array(x), Value::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}: length");
                for (i, (p, q)) in x.iter().zip(y).enumerate() {
                    assert_wire_equal(p, q, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(x), Value::Object(y)) => {
                assert_eq!(
                    x.keys().collect::<Vec<_>>(),
                    y.keys().collect::<Vec<_>>(),
                    "{path}: keys"
                );
                for (k, p) in x {
                    assert_wire_equal(p, &y[k], &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(json, bin, "{path}"),
        }
    }

    /// Wall-clock timings differ between two requests.
    fn mask_timings(v: &mut Value) {
        match v {
            Value::Object(m) => {
                m.retain(|k, _| !k.ends_with("_ms"));
                m.values_mut().for_each(mask_timings);
            }
            Value::Array(a) => a.iter_mut().for_each(mask_timings),
            _ => {}
        }
    }

    #[tokio::test]
    async fn every_negotiated_endpoint_returns_the_same_values_as_json() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let app = crate::build_router(crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-binary-payload"),
        ));
        let ray = serde_json::json!({
            "origin_kpc": [20.0, 5.0, -200.0], "direction": [0.0, 0.0, 1.0],
            "length_kpc": 400.0, "num_samples": 256
        });
        let synthesis = serde_json::json!({
            "v_min_kms": -500.0, "v_max_kms": 500.0, "num_pixels": 401, "b_turb_kms": 5.0,
            "resolving_power": 20000.0, "snr": 30.0, "noise_seed": 42, "run_voigt_fit": false
        });
        let object = serde_json::json!({ "object_id": "cgm-488530", "scale": "CGM" });
        let with_object = |mut b: Value| {
            b.as_object_mut()
                .unwrap()
                .extend(object.as_object().unwrap().clone());
            b
        };
        let cases: Vec<(&str, &str, Option<Value>)> = vec![
            (
                "POST",
                "/api/ray/cast",
                Some(with_object(
                    serde_json::json!({ "ray": ray, "synthesis": synthesis }),
                )),
            ),
            (
                "POST",
                "/api/spectrum",
                Some(with_object(
                    serde_json::json!({ "ray": ray, "synthesis": synthesis }),
                )),
            ),
            (
                "GET",
                "/api/spectrum?object_id=cgm-488530&scale=CGM&impact_b=30&num_pixels=256",
                None,
            ),
            (
                "POST",
                "/api/ray/bundle",
                Some(with_object(serde_json::json!({
                    "roi": { "x0_kpc": -40.0, "y0_kpc": -40.0, "x1_kpc": 40.0, "y1_kpc": 40.0,
                             "depth_start_frac": 0.1, "depth_end_frac": 0.9 },
                    "grid_n": 2, "ion": "OVI", "log_n_thresh": 13.5
                }))),
            ),
            (
                "POST",
                "/api/maps/render",
                Some(
                    serde_json::json!({ "field": "T", "weight": "mass", "method": "weighted", "n_pix": 64, "demo_scale": "cgm" }),
                ),
            ),
            (
                "POST",
                "/api/projections/map",
                Some(serde_json::json!({
                    "maps": ["xray_soft", "compton_y", "frb_dm", "faraday_rm"], "size": 64, "view": "face", "demo_scale": "icm"
                })),
            ),
        ];
        for (method, uri, body) in cases {
            let call = |accept: &'static str| {
                let app = app.clone();
                let body = body.clone();
                async move {
                    let mut req = Request::builder()
                        .method(method)
                        .uri(uri)
                        .header(header::ACCEPT, accept);
                    if body.is_some() {
                        req = req.header(header::CONTENT_TYPE, "application/json");
                    }
                    let req = req
                        .body(body.map_or(Body::empty(), |b| Body::from(b.to_string())))
                        .unwrap();
                    let resp = app.oneshot(req).await.unwrap();
                    assert_eq!(resp.status(), axum::http::StatusCode::OK, "{uri}");
                    let ct = resp.headers()[header::CONTENT_TYPE]
                        .to_str()
                        .unwrap()
                        .to_string();
                    let vary = resp
                        .headers()
                        .get(header::VARY)
                        .map(|v| v.to_str().unwrap().to_string());
                    assert_eq!(vary.as_deref(), Some("accept"), "{uri}");
                    (ct, resp.into_body().collect().await.unwrap().to_bytes())
                }
            };
            let (ct1, j1) = call("application/json").await;
            let (_, j2) = call("application/json").await;
            let (ct3, b) = call(MIME).await;
            assert!(ct1.starts_with("application/json"), "{uri}: {ct1}");
            assert_eq!(ct3, MIME, "{uri}");
            let mut j1: Value = serde_json::from_slice(&j1).unwrap();
            let mut j2: Value = serde_json::from_slice(&j2).unwrap();
            let mut bv = decode(&b);
            mask_timings(&mut j1);
            mask_timings(&mut j2);
            mask_timings(&mut bv);
            // The endpoint must be deterministic first, so a failure below is the encoder's.
            assert_bit_equal(&j1, &j2, uri);
            assert_wire_equal(&j1, &bv, uri);
            let json_len = serde_json::to_vec(&j1).unwrap().len();
            assert!(
                b.len() < json_len,
                "{uri}: binary {} B is not smaller than JSON {json_len} B",
                b.len()
            );
        }
    }

    /// `cargo test -p cgs-server --release --lib binary_payload::tests::report -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "size and timing report, not a check"]
    async fn report_sizes_and_encode_times() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let app = crate::build_router(crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-binary-payload-report"),
        ));
        let cases = [
            (
                "/api/ray/cast",
                serde_json::json!({
                    "object_id": "cgm-488530", "scale": "CGM",
                    "ray": { "origin_kpc": [20.0, 5.0, -200.0], "direction": [0.0, 0.0, 1.0], "length_kpc": 400.0, "num_samples": 256 },
                    "synthesis": { "v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 2001, "b_turb_kms": 5.0,
                                   "resolving_power": 20000.0, "snr": 30.0, "noise_seed": 42, "run_voigt_fit": false }
                }),
            ),
            (
                "/api/projections/map",
                serde_json::json!({
                    "maps": ["xray_soft", "compton_y", "frb_dm", "faraday_rm"], "size": 512, "view": "face", "demo_scale": "icm"
                }),
            ),
        ];
        for (uri, body) in cases {
            let req = Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let text = app
                .clone()
                .oneshot(req)
                .await
                .unwrap()
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes();
            let v: Value = serde_json::from_slice(&text).unwrap();
            let n = 5;
            let t = std::time::Instant::now();
            for _ in 0..n {
                std::hint::black_box(serde_json::to_vec(&v).unwrap());
            }
            let json_ms = t.elapsed().as_secs_f64() * 1e3 / n as f64;
            let t = std::time::Instant::now();
            let mut bin = Vec::new();
            for _ in 0..n {
                bin = encode(v.clone());
            }
            let bin_ms = t.elapsed().as_secs_f64() * 1e3 / n as f64;
            eprintln!(
                "{uri}: JSON {} B, binary {} B ({:.2}x); serialise from Value: JSON {json_ms:.1} ms, binary {bin_ms:.1} ms (incl. clone)",
                text.len(), bin.len(), text.len() as f64 / bin.len() as f64
            );
        }
    }
}
