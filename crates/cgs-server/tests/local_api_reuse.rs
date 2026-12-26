//! A reused [`LocalApi`] must answer exactly like a router built fresh for every request, whatever
//! ran on it before: other rays, rejected requests, or requests dropped half way.

use std::time::Duration;

use cgs_server::{AppState, LocalApi};
use serde_json::{json, Value};

fn state(dir: &std::path::Path) -> AppState {
    AppState::new(dir.join("no-ui"), dir.to_path_buf()).without_http_rate_limit()
}

fn ray(i: usize) -> Value {
    let b = 10.0 + 7.0 * i as f64;
    json!({
        "object_id": "demo-cgm",
        "ray": {
            "origin_kpc": [b, 0.0, -100.0], "direction": [0.0, 0.0, 1.0], "length_kpc": 200.0,
            "num_samples": 64, "step_kpc": null, "redshift": null, "hubble_flow": false
        },
        "synthesis": {
            "v_min_kms": -400.0, "v_max_kms": 400.0, "num_pixels": 128, "b_turb_kms": 5.0,
            "resolving_power": 20000.0, "snr": 10.0 + i as f64, "noise_seed": 1000 + i, "run_voigt_fit": false
        }
    })
}

/// Reply with wall-clock fields removed; everything physical stays.
fn strip(mut v: Value) -> Value {
    fn walk(v: &mut Value) {
        match v {
            Value::Object(m) => {
                m.retain(|k, _| !k.contains("elapsed") && !k.ends_with("_ms") && !k.ends_with("_us"));
                m.values_mut().for_each(walk);
            }
            Value::Array(a) => a.iter_mut().for_each(walk),
            _ => {}
        }
    }
    walk(&mut v);
    v
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reused_handle_answers_like_a_fresh_router_for_every_request() {
    let dir = std::env::temp_dir().join(format!("cgs-local-api-reuse-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let n = 12;
    let mut fresh = Vec::new();
    for i in 0..n {
        let (code, v) = LocalApi::new(state(&dir)).json("POST", "/api/raycast", Some(ray(i))).await.unwrap();
        assert_eq!(code, 200, "{v}");
        fresh.push(strip(v));
    }
    assert_ne!(fresh[0], fresh[3], "the rays must differ or the comparison proves nothing");

    let api = LocalApi::new(state(&dir));
    // Two rounds, so the second one meets whatever the first left behind.
    for round in 0..2 {
        let mut set = tokio::task::JoinSet::new();
        for i in (0..n).rev() {
            let api = api.clone();
            set.spawn(async move {
                // Abandon the same ray part way, then send a request that must be refused.
                let _ = tokio::time::timeout(Duration::from_micros(200), api.json("POST", "/api/raycast", Some(ray(i)))).await;
                let (bad, _) = api.json("POST", "/api/raycast", Some(json!({"ray": 7}))).await.unwrap();
                assert!((400..500).contains(&bad), "{bad}");
                (i, api.json("POST", "/api/raycast", Some(ray(i))).await.unwrap())
            });
        }
        while let Some(r) = set.join_next().await {
            let (i, (code, v)) = r.unwrap();
            assert_eq!(code, 200, "round {round} ray {i}: {v}");
            assert_eq!(strip(v), fresh[i], "round {round} ray {i} differs from a fresh router");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_reused_handle_sends_the_bearer_token_on_every_call() {
    let dir = std::env::temp_dir().join(format!("cgs-local-api-token-{}", std::process::id()));
    let api = LocalApi::new(state(&dir).with_auth_token("local-api-reuse-token"));
    for _ in 0..3 {
        assert_eq!(api.json("GET", "/api/cluster/status", None).await.unwrap().0, 200);
    }
}
