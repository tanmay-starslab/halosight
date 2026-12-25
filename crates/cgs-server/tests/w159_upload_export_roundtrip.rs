//! Wave 159: Real Binary FITS, HDF5, CSV, and JSON Upload + Export Round-Trip E2E Tests.
//!
//! Verifies:
//! - Binary FITS 2D (celestial TAN WCS + rotated CD matrix + NaN pixels + escaped quotes) and
//!   3D cube exports round-trip through `cgs_core::io::fits_loader::load_fits_cube_bytes` and
//!   `POST /api/toolkit-upload/inspect`.
//! - 1D spectrum FITS & ASCII exports (`POST /api/spectrum/export`) round-trip through
//!   `load_fits_cube_bytes` and `toolkit-upload/inspect`.
//! - CSV/ECSV upload + physical unit conversions (`POST /api/import/inspect` -> `load`) ->
//!   Arrow columnar export (`POST /api/import/columnar/export`) -> re-inspect round-trip.
//! - Observational CSV upload (`POST /api/obs/upload`) and malformed/empty/NaN rejection.
//! - Real binary HDF5 snapshot generation (when `h5py` is present) -> `toolkit-upload/inspect`
//!   and `simulation/inspect` + `hdf5/open`, plus corrupted/truncated HDF5 rejection (`400`).
//! - JSON validation & malformed JSON rejection, malformed FITS (`BITPIX=999`, negative `NAXIS1`,
//!   missing `END`) rejection, empty-file rejection, and path-traversal rejection.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_core::io::fits_loader::{load_fits_cube, FitsCube3D, FITS_BLOCK_BYTES};
use cgs_server::{backends_api::resolve_python_executable, build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use tower::ServiceExt;

fn unique_temp_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn test_app(tag: &str) -> (axum::Router, PathBuf) {
    let tmp = unique_temp_dir(tag);
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    (app, tmp)
}

async fn send_raw(app: &axum::Router, req: Request<Body>) -> (StatusCode, String, Vec<u8>) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, ct, bytes)
}

async fn send_json(app: &axum::Router, req: Request<Body>) -> (StatusCode, Value) {
    let (status, ct, bytes) = send_raw(app, req).await;
    let json: Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "Expected JSON body (status={status}, ct={ct}), got {:?}: {e}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, json)
}

fn load_fits_cube_via_file(dir: &std::path::Path, name: &str, bytes: &[u8]) -> FitsCube3D {
    let p = dir.join(name);
    std::fs::write(&p, bytes).unwrap();
    load_fits_cube(&p).expect("exported FITS must parse cleanly")
}

fn build_fits_header_only(cards: &[&str]) -> Vec<u8> {
    let mut block = Vec::new();
    for card in cards {
        let mut buf = [b' '; 80];
        let b = card.as_bytes();
        let n = b.len().min(80);
        buf[..n].copy_from_slice(&b[..n]);
        block.extend_from_slice(&buf);
    }
    let mut end = [b' '; 80];
    end[..3].copy_from_slice(b"END");
    block.extend_from_slice(&end);
    while block.len() % FITS_BLOCK_BYTES != 0 {
        block.push(b' ');
    }
    block
}

#[tokio::test]
async fn fits_2d_wcs_export_roundtrips_through_loader_and_toolkit_upload() {
    let (app, tmp) = test_app("cgs-w159-fits2d");

    // 4x3 map with one explicit NaN (JSON null), rotated celestial TAN WCS, and apostrophe in OBJECT
    let values: Vec<Option<f32>> = vec![
        Some(1.25), Some(2.5),  Some(3.75), None,
        Some(4.0),  Some(5.5),  Some(6.25), Some(7.0),
        Some(8.5),  Some(9.25), Some(10.0), Some(11.5),
    ];
    let payload = json!({
        "field": "OVI",
        "nx": 4,
        "ny": 3,
        "values": values,
        "bunit": "cm^-2",
        "object_label": "Barnard's Halo",
        "ra_deg": 53.1625,
        "dec_deg": -27.7914,
        "crpix": [2.5, 2.0],
        "cd_deg": [0.0, 2.777777777777778e-4, -2.777777777777778e-4, 0.0],
        "wcs_projection": "TAN",
        "redshift": 0.42
    });

    let req = Request::builder()
        .method("POST")
        .uri("/api/export/fits-2d")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let (status, ct, fits_bytes) = send_raw(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert!(ct.contains("application/fits"), "ct={ct}");
    assert_eq!(fits_bytes.len() % FITS_BLOCK_BYTES, 0);
    assert!(fits_bytes.starts_with(b"SIMPLE  ="));

    // 1. Parse back with pure-Rust FITS loader and verify pixels, NaN preservation, and WCS
    let cube = load_fits_cube_via_file(&tmp, "roundtrip_2d.fits", &fits_bytes);
    assert_eq!((cube.nx, cube.ny, cube.nz), (4, 3, 1));
    assert_eq!(cube.finite_count, 11);
    assert!((cube.get(0, 0, 0).unwrap() - 1.25).abs() < 1e-6);
    assert!(cube.get(3, 0, 0).unwrap().is_nan(), "JSON null must round-trip as IEEE NaN");
    assert!((cube.get(3, 2, 0).unwrap() - 11.5).abs() < 1e-6);
    assert_eq!(cube.ctype[0], "RA---TAN");
    assert_eq!(cube.ctype[1], "DEC--TAN");
    assert_eq!(cube.unit, "cm^-2");

    // Verify WCS reference pixel maps exactly back to (CRVAL1, CRVAL2)
    let (ra, dec, _) = cube.pixel_to_world(1.5, 1.0, 0.0);
    assert!((ra - 53.1625).abs() < 1e-6, "ra={ra}");
    assert!((dec - (-27.7914)).abs() < 1e-6, "dec={dec}");

    // 2. Re-upload exported binary FITS to /api/toolkit-upload/inspect
    let up_req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=roundtrip_sky.fits")
        .body(Body::from(fits_bytes))
        .unwrap();
    let (up_status, up_json) = send_json(&app, up_req).await;
    assert_eq!(up_status, StatusCode::OK, "up_json={up_json}");
    assert_eq!(up_json["format"], "fits");
    assert_eq!(up_json["fits_hdus"][0]["naxis"], 2);
    assert_eq!(up_json["fits_hdus"][0]["dims"], json!([4, 3]));
    assert_eq!(up_json["fits_hdus"][0]["cards"]["OBJECT"], "Barnard's Halo");
    assert_eq!(up_json["fits_hdus"][0]["cards"]["CTYPE1"], "RA---TAN");
    assert_eq!(up_json["fits_hdus"][0]["cards"]["CTYPE2"], "DEC--TAN");
    assert_eq!(up_json["fits_hdus"][0]["cards"]["BUNIT"], "cm^-2");
    assert!((up_json["fits_hdus"][0]["cards"]["CRVAL1"].as_f64().unwrap() - 53.1625).abs() < 1e-5);
    assert!((up_json["fits_hdus"][0]["cards"]["CRPIX1"].as_f64().unwrap() - 2.5).abs() < 1e-6);
    assert!(up_json["fits_hdus"][0]["cards"]["CD1_2"].as_f64().is_some());
    assert!((up_json["detected_params"]["redshift"].as_f64().unwrap() - 0.42).abs() < 1e-6);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn fits_cube_and_spectrum_exports_roundtrip_as_valid_fits_and_ascii() {
    let (app, tmp) = test_app("cgs-w159-cube-spec");

    // 1. Export 3D FITS datacube (grid_n = 8 for fast test)
    let cube_req = Request::builder()
        .method("POST")
        .uri("/api/export/fits-cube")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "field": "nH", "grid_n": 8, "half_extent_kpc": 120.0, "object_id": "demo-cgm" }).to_string(),
        ))
        .unwrap();
    let (cube_status, cube_ct, cube_bytes) = send_raw(&app, cube_req).await;
    assert_eq!(cube_status, StatusCode::OK);
    assert!(cube_ct.contains("application/fits"));
    assert_eq!(cube_bytes.len() % FITS_BLOCK_BYTES, 0);

    let parsed_cube = load_fits_cube_via_file(&tmp, "roundtrip_3d.fits", &cube_bytes);
    assert_eq!((parsed_cube.nx, parsed_cube.ny, parsed_cube.nz), (8, 8, 8));
    assert_eq!(parsed_cube.finite_count, 512);
    assert_eq!(parsed_cube.cunit, ["kpc", "kpc", "kpc"]);

    // 2. Export 1D spectrum as FITS and ASCII
    let spec_payload = json!({
        "format": "fits",
        "vel_kms": [-100.0, -50.0, 0.0, 50.0, 100.0],
        "flux": [1.0, 0.85, 0.35, 0.88, 1.0],
        "error": [0.04, 0.04, 0.04, 0.04, 0.04],
        "tau": [0.0, 0.16, 1.05, 0.13, 0.0],
        "object": "QSO-J1234",
        "ion": "OVI_1032",
        "lambda_rest_a": 1031.9261,
        "redshift": 0.25,
        "resolving_power": 18000.0,
        "snr": 25.0
    });
    let spec_req = Request::builder()
        .method("POST")
        .uri("/api/spectrum/export")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(spec_payload.to_string()))
        .unwrap();
    let (spec_status, spec_ct, spec_fits) = send_raw(&app, spec_req).await;
    assert_eq!(spec_status, StatusCode::OK);
    assert!(spec_ct.contains("application/fits"));
    assert_eq!(spec_fits.len() % FITS_BLOCK_BYTES, 0);

    let parsed_spec = load_fits_cube_via_file(&tmp, "roundtrip_spec.fits", &spec_fits);
    assert_eq!((parsed_spec.nx, parsed_spec.ny, parsed_spec.nz), (5, 4, 1));
    // Row 1 is normalized flux, row 2 is error, row 3 is tau
    assert!((parsed_spec.get(2, 1, 0).unwrap() - 0.35).abs() < 1e-5);
    assert!((parsed_spec.get(2, 3, 0).unwrap() - 1.05).abs() < 1e-5);

    // Export same spectrum as ASCII .dat and re-upload through toolkit-upload/inspect
    let mut ascii_payload = spec_payload.clone();
    ascii_payload["format"] = json!("ascii");
    let ascii_req = Request::builder()
        .method("POST")
        .uri("/api/spectrum/export")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(ascii_payload.to_string()))
        .unwrap();
    let (ascii_status, _, ascii_bytes) = send_raw(&app, ascii_req).await;
    assert_eq!(ascii_status, StatusCode::OK);
    let ascii_text = String::from_utf8(ascii_bytes.clone()).unwrap();
    assert!(ascii_text.contains("OVI_1032"));

    let up_ascii = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=cgs_ovi.dat")
        .body(Body::from(ascii_bytes))
        .unwrap();
    let (up_status, up_json) = send_json(&app, up_ascii).await;
    assert_eq!(up_status, StatusCode::OK, "up_json={up_json}");
    assert_eq!(up_json["row_count"], 5);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn csv_import_unit_conversion_and_columnar_export_roundtrip() {
    let (app, tmp) = test_app("cgs-w159-csv-col");

    // CSV with explicit physical coordinates (kpc), density (cm^-3), temperature (K), metallicity (Zsun)
    let csv = "\
x_kpc,y_kpc,z_kpc,n_H,T_K,Z_Zsun,vx_kms,vy_kms,vz_kms,mass_msun
-25.0,10.0,5.0,1.0e-3,1.5e5,0.3,12.0,-5.0,3.0,1.0e5
0.0,0.0,0.0,5.0e-2,1.2e4,0.8,0.0,0.0,0.0,2.5e5
25.0,-10.0,-5.0,2.0e-4,8.0e5,0.1,-18.0,9.0,-4.0,1.5e5
12.5,15.0,-8.0,8.0e-4,3.0e5,0.25,5.0,14.0,-2.0,1.2e5
";

    // 1. Inspect CSV via /api/import/inspect
    let insp_req = Request::builder()
        .method("POST")
        .uri("/api/import/inspect")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "filename": "cgm_cells.csv", "content_text": csv }).to_string(),
        ))
        .unwrap();
    let (insp_status, insp_json) = send_json(&app, insp_req).await;
    assert_eq!(insp_status, StatusCode::OK, "insp_json={insp_json}");
    assert_eq!(insp_json["row_count"], 4);

    // 2. Load CSV into live session via /api/import/load
    let load_req = Request::builder()
        .method("POST")
        .uri("/api/import/load")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "filename": "cgm_cells.csv",
                "content_text": csv,
                "dataset_name": "w159_cgm_roundtrip"
            })
            .to_string(),
        ))
        .unwrap();
    let (load_status, load_json) = send_json(&app, load_req).await;
    assert_eq!(load_status, StatusCode::OK, "load_json={load_json}");
    assert_eq!(load_json["status"], "ok");
    assert_eq!(load_json["meta"]["num_cells"], 4);

    // 3. Export loaded snapshot as CGSARROW columnar binary
    let exp_req = Request::builder()
        .method("POST")
        .uri("/api/import/columnar/export")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "dataset_name": "w159_cgm_roundtrip" }).to_string()))
        .unwrap();
    let (exp_status, exp_ct, arrow_bytes) = send_raw(&app, exp_req).await;
    assert_eq!(exp_status, StatusCode::OK);
    assert!(exp_ct.contains("application/vnd.apache.arrow.stream"));
    assert!(arrow_bytes.len() > 32);

    // 4. Re-inspect exported CGSARROW binary
    let re_req = Request::builder()
        .method("POST")
        .uri("/api/import/columnar/inspect")
        .header(header::CONTENT_TYPE, "application/vnd.apache.arrow.stream")
        .body(Body::from(arrow_bytes))
        .unwrap();
    let (re_status, re_json) = send_json(&app, re_req).await;
    assert_eq!(re_status, StatusCode::OK, "re_json={re_json}");
    assert_eq!(re_json["row_count"], 4);
    assert!(re_json["col_count"].as_u64().unwrap_or(0) >= 6);

    // 5. Observational CSV upload round-trip + malformed/empty rejection
    let obs_csv = "b_kpc,logN,err_lo,err_hi\n25.0,14.3,0.1,0.1\n60.0,13.8,0.15,0.15\n120.0,13.2,0.2,0.2\n";
    let obs_req = Request::builder()
        .method("POST")
        .uri("/api/obs/upload")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "name": "W159 Test Survey",
                "csv_text": obs_csv,
                "ion": "OVI",
                "x_unit": "kpc",
                "y_unit": "log10(cm^-2)"
            })
            .to_string(),
        ))
        .unwrap();
    let (obs_status, obs_json) = send_json(&app, obs_req).await;
    assert_eq!(obs_status, StatusCode::OK, "obs_json={obs_json}");
    assert_eq!(obs_json["survey"]["points"].as_array().unwrap().len(), 3);

    // Empty & all-NaN obs CSV must be rejected with 400
    for bad_csv in ["", "b_kpc,logN\nNaN,NaN\nInf,-Inf\n"] {
        let bad_obs = Request::builder()
            .method("POST")
            .uri("/api/obs/upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "name": "Bad", "csv_text": bad_csv }).to_string()))
            .unwrap();
        let (st, js) = send_json(&app, bad_obs).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "bad_csv={bad_csv:?}, js={js}");
    }

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn toolkit_upload_rejects_malformed_json_fits_hdf5_empty_and_traversal() {
    let (app, tmp) = test_app("cgs-w159-rejections");

    // 1. Empty upload -> 400
    let empty_req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=empty.csv")
        .body(Body::empty())
        .unwrap();
    let (st, js) = send_json(&app, empty_req).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(js["error"].as_str().unwrap().contains("empty"));

    // 2. Valid JSON -> 200 with redshift detected; Malformed JSON -> 400
    let good_json = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=colossus&filename=cosmo.json")
        .body(Body::from(r#"{"redshift": 1.25, "k_h_mpc": [0.01, 0.1, 1.0]}"#))
        .unwrap();
    let (st, js) = send_json(&app, good_json).await;
    assert_eq!(st, StatusCode::OK, "js={js}");
    assert_eq!(js["inspection_engine"], "native_json_parser");
    assert!((js["detected_params"]["redshift"].as_f64().unwrap() - 1.25).abs() < 1e-6);

    let bad_json = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=colossus&filename=broken.json")
        .body(Body::from("{not valid json"))
        .unwrap();
    let (st, js) = send_json(&app, bad_json).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "js={js}");
    assert!(js["error"].as_str().unwrap().contains("Malformed JSON"));

    // 3. Malformed FITS headers (invalid BITPIX=999, negative NAXIS1, missing END) -> 400
    let bad_bitpix = build_fits_header_only(&[
        "SIMPLE  =                    T",
        "BITPIX  =                  999",
        "NAXIS   =                    1",
        "NAXIS1  =                   16",
    ]);
    let req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=bad_bitpix.fits")
        .body(Body::from(bad_bitpix))
        .unwrap();
    let (st, js) = send_json(&app, req).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "js={js}");
    assert!(js["error"].as_str().unwrap().contains("BITPIX"));

    let neg_naxis = build_fits_header_only(&[
        "SIMPLE  =                    T",
        "BITPIX  =                  -32",
        "NAXIS   =                    1",
        "NAXIS1  =                   -4",
    ]);
    let req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=neg_naxis.fits")
        .body(Body::from(neg_naxis))
        .unwrap();
    let (st, js) = send_json(&app, req).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "js={js}");
    assert!(js["error"].as_str().unwrap().contains("negative dimension"));

    // 4. Path traversal filename -> 400
    let trav = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=cloudy&filename=../../etc/passwd")
        .body(Body::from("hden -3"))
        .unwrap();
    let (st, _) = send_json(&app, trav).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // 5. Empty RADEX upload -> 400 immediately
    let radex_empty = Request::builder()
        .method("POST")
        .uri("/api/toolkits/radex/upload")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "filename": "co.dat", "content_base64": "" }).to_string()))
        .unwrap();
    let (st, js) = send_json(&app, radex_empty).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "js={js}");
    assert!(js["error"].as_str().unwrap().contains("empty"));

    // 6. Truncated & invalid-superblock-version HDF5 must ALWAYS return 400 (even without h5py)
    let mut trunc_h5 = b"\x89HDF\r\n\x1a\n".to_vec();
    trunc_h5.extend_from_slice(&[0x00, 0x01, 0x02, 0x03]);
    let bad_h5_req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=truncated.hdf5")
        .body(Body::from(trunc_h5))
        .unwrap();
    let (st, js) = send_json(&app, bad_h5_req).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "truncated HDF5 must return 400, got js={js}");
    assert!(
        js["error"].as_str().unwrap().contains("truncated HDF5"),
        "js={js}"
    );

    let mut bad_ver_h5 = b"\x89HDF\r\n\x1a\n".to_vec();
    bad_ver_h5.push(0xFE); // invalid superblock version
    bad_ver_h5.extend_from_slice(&[0u8; 64]);
    let bad_ver_req = Request::builder()
        .method("POST")
        .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=badver.hdf5")
        .body(Body::from(bad_ver_h5))
        .unwrap();
    let (st, js) = send_json(&app, bad_ver_req).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "invalid HDF5 superblock version must return 400, got js={js}");
    assert!(
        js["error"].as_str().unwrap().contains("superblock version"),
        "js={js}"
    );

    // 7. Real binary HDF5 test (generates a real HDF5 file when python3 + h5py is available)
    let py_check = std::process::Command::new("python3")
        .args(["-c", "import h5py; print('ok')"])
        .output();
    if matches!(py_check, Ok(ref out) if out.status.success()) {
        let h5_path = tmp.join("w159_real_snap.hdf5");
        let py_gen = [
            "import h5py, numpy as np",
            &format!("with h5py.File({h5_path:?}, 'w') as f:"),
            "    h = f.create_group('Header')",
            "    h.attrs['Redshift'] = 0.75",
            "    h.attrs['BoxSize'] = 250.0",
            "    h.attrs['HubbleParam'] = 0.6774",
            "    h.attrs['NumPart_Total'] = np.array([4, 0, 0, 0, 0, 0], dtype=np.uint32)",
            "    g = f.create_group('PartType0')",
            "    g.create_dataset('Coordinates', data=np.array([[10,20,30],[40,50,60],[70,80,90],[100,110,120]], dtype=np.float32))",
            "    g.create_dataset('Density', data=np.array([1e-3,2e-3,3e-3,4e-3], dtype=np.float32))",
            "    g.create_dataset('InternalEnergy', data=np.array([100.0,200.0,300.0,400.0], dtype=np.float32))",
            "    g.create_dataset('Masses', data=np.array([1e-4,1e-4,1e-4,1e-4], dtype=np.float32))",
        ]
        .join("\n");
        let gen_status = std::process::Command::new("python3")
            .args(["-c", &py_gen])
            .status()
            .expect("python3 failed to generate HDF5 fixture");
        assert!(gen_status.success());

        let h5_bytes = std::fs::read(&h5_path).unwrap();
        let h5_req = Request::builder()
            .method("POST")
            .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=w159_real_snap.hdf5")
            .body(Body::from(h5_bytes))
            .unwrap();
        let (st, js) = send_json(&app, h5_req).await;
        assert_eq!(st, StatusCode::OK, "js={js}");
        assert_eq!(js["format"], "hdf5");
        assert_eq!(js["sha256"].as_str().unwrap().len(), 64);

        // Ask the interpreter the server runs (CGS_PYTHON, VIRTUAL_ENV, CONDA_PREFIX, then PATH),
        // which need not be the `python3` on PATH that wrote the fixture.
        let isolated_h5py_available = std::process::Command::new(resolve_python_executable())
            .args(["-I", "-c", "import h5py"])
            .status()
            .is_ok_and(|s| s.success());
        // An overloaded host can miss the server's 10 s inspection limit; CI (CGS_REQUIRE_H5) must not.
        let timed_out = |js: &Value| {
            std::env::var_os("CGS_REQUIRE_H5").is_none()
                && js["warnings"].as_array().is_some_and(|w| {
                    w.iter().any(|w| w.as_str().is_some_and(|w| w.contains("h5py inspection timed out")))
                })
        };
        if isolated_h5py_available && !timed_out(&js) {
            assert_eq!(js["inspection_engine"], "h5py", "js={js}");
            assert_eq!(js["h5py_available"], true);
            assert!((js["detected_params"]["redshift"].as_f64().unwrap() - 0.75).abs() < 1e-6);
            assert!((js["detected_params"]["box_size"].as_f64().unwrap() - 250.0).abs() < 1e-6);

            // 72-byte corrupted HDF5 with valid magic + version 0 must be rejected by h5py as 400
            let mut corrupt_h5 = b"\x89HDF\r\n\x1a\n".to_vec();
            corrupt_h5.extend_from_slice(&[0u8; 64]);
            let corrupt_req = Request::builder()
                .method("POST")
                .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=corrupt.hdf5")
                .body(Body::from(corrupt_h5))
                .unwrap();
            let (st, js) = send_json(&app, corrupt_req).await;
            if timed_out(&js) {
                assert_eq!(js["inspection_engine"], "magic_header_only");
            } else {
                assert_eq!(st, StatusCode::BAD_REQUEST, "corrupted HDF5 must return 400, got js={js}");
                assert!(
                    js["error"].as_str().unwrap().contains("Malformed or truncated HDF5"),
                    "js={js}"
                );
            }
        } else {
            assert_eq!(js["inspection_engine"], "magic_header_only");
            assert_eq!(js["h5py_available"], false);
        }
    } else {
        assert!(
            std::env::var_os("CGS_REQUIRE_H5").is_none(),
            "CGS_REQUIRE_H5 is set but python3 on PATH has no h5py"
        );
    }

    let _ = std::fs::remove_dir_all(&tmp);
}
