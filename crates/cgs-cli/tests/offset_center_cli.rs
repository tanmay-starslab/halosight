use cgs_core::GasSnapshot;
use std::process::Command;

fn translate_snapshot(base: &GasSnapshot, offset: [f64; 3]) -> GasSnapshot {
    let mut s = base.clone();
    let [dx, dy, dz] = [offset[0] as f32, offset[1] as f32, offset[2] as f32];
    for x in &mut s.x_kpc {
        *x += dx;
    }
    for y in &mut s.y_kpc {
        *y += dy;
    }
    for z in &mut s.z_kpc {
        *z += dz;
    }
    s.meta.center_kpc = offset;
    s
}

#[test]
fn test_cli_offset_center_radial_stats_and_raycast_latex() {
    let offset = [125.0_f64, -80.0_f64, 42.0_f64];
    let snap_origin = GasSnapshot::generate_synthetic_cgm(1500, 42);
    let snap_offset = translate_snapshot(&snap_origin, offset);
    assert_eq!(snap_offset.effective_center_kpc(), offset);

    let tmp_dir = std::env::temp_dir().join(format!(
        "cgs-cli-issue457-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&tmp_dir).expect("create temp dir");
    let origin_path = tmp_dir.join("origin.cgs-snap");
    let offset_path = tmp_dir.join("offset.cgs-snap");
    std::fs::write(&origin_path, snap_origin.to_cgs1_bytes().expect("cgs1 origin"))
        .expect("write origin snap");
    std::fs::write(&offset_path, snap_offset.to_cgs1_bytes().expect("cgs1 offset"))
        .expect("write offset snap");

    let bin = env!("CARGO_BIN_EXE_cgs");

    // 1. Verify `cgs raycast --latex` computes impact parameter relative to effective_center_kpc().
    // Ray passes at b = 25.0 kpc from [125, -80, 42] (whereas distance from [0, 0, 0] is ~170 kpc).
    let ray_origin = format!("{},{},{}", offset[0] + 25.0, offset[1], offset[2] - 200.0);
    let ray_out = Command::new(bin)
        .args([
            "raycast",
            "--snapshot",
            offset_path.to_str().unwrap(),
            "--origin",
            &ray_origin,
            "--direction",
            "0,0,1",
            "--length",
            "400",
            "--latex",
        ])
        .output()
        .expect("run cgs raycast --latex");
    assert!(
        ray_out.status.success(),
        "cgs raycast --latex failed: {}",
        String::from_utf8_lossy(&ray_out.stderr)
    );
    let ray_stdout = String::from_utf8_lossy(&ray_out.stdout);
    assert!(
        ray_stdout.contains("$b = 25.0\\,\\mathrm{kpc}$"),
        "Expected LaTeX caption with true offset impact parameter b=25.0 kpc, got:\n{ray_stdout}"
    );

    // 2. Verify `cgs radial-stats --json` matches between origin-centered and offset-centered snapshots.
    let rs_origin_out = Command::new(bin)
        .args([
            "radial-stats",
            "--snapshot",
            origin_path.to_str().unwrap(),
            "--ion",
            "OVI",
            "--threshold",
            "13.5",
            "--bins",
            "0,50,100,150",
            "--rays-per-bin",
            "4",
            "--length",
            "300",
            "--json",
        ])
        .output()
        .expect("run cgs radial-stats origin");
    assert!(
        rs_origin_out.status.success(),
        "cgs radial-stats origin failed: {}",
        String::from_utf8_lossy(&rs_origin_out.stderr)
    );

    let rs_offset_out = Command::new(bin)
        .args([
            "radial-stats",
            "--snapshot",
            offset_path.to_str().unwrap(),
            "--ion",
            "OVI",
            "--threshold",
            "13.5",
            "--bins",
            "0,50,100,150",
            "--rays-per-bin",
            "4",
            "--length",
            "300",
            "--json",
        ])
        .output()
        .expect("run cgs radial-stats offset");
    assert!(
        rs_offset_out.status.success(),
        "cgs radial-stats offset failed: {}",
        String::from_utf8_lossy(&rs_offset_out.stderr)
    );

    let v_orig: serde_json::Value =
        serde_json::from_slice(&rs_origin_out.stdout).expect("parse origin json");
    let v_off: serde_json::Value =
        serde_json::from_slice(&rs_offset_out.stdout).expect("parse offset json");

    let bins_orig = v_orig["bins"].as_array().expect("origin bins array");
    let bins_off = v_off["bins"].as_array().expect("offset bins array");
    assert_eq!(bins_orig.len(), 3);
    assert_eq!(bins_off.len(), 3);

    for (bo, bf) in bins_orig.iter().zip(bins_off.iter()) {
        let med_o = bo["median_log_n"].as_f64().expect("origin median_log_n");
        let med_f = bf["median_log_n"].as_f64().expect("offset median_log_n");
        assert!(
            med_f > 10.0,
            "offset radial-stats must hit the offset halo, got median_log_n={med_f}"
        );
        assert!(
            (med_f - med_o).abs() < 0.05,
            "median_log_n mismatch: origin={med_o}, offset={med_f}"
        );
        let fc_o = bo["covering_fraction"].as_f64().expect("origin fc");
        let fc_f = bf["covering_fraction"].as_f64().expect("offset fc");
        assert!(
            (fc_f - fc_o).abs() < 1e-9,
            "covering_fraction mismatch: origin={fc_o}, offset={fc_f}"
        );
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}
