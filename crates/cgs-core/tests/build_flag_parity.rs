//! Output parity across compiler flags (`-C target-cpu=x86-64` vs `x86-64-v2`) and for the
//! parallel `GasSnapshot::sanitize_particles`.
//!
//! `output_fingerprint` hashes the exact bits of a CGS1 round trip, the KD-tree support, a
//! voxelized cube, a 512^2 field map and 16-ion spectra (with a Voigt fit) on a deterministic
//! synthetic snapshot. CI runs it once per build flag set and compares the two files:
//!   RUSTFLAGS="-C target-cpu=x86-64" CGS_PARITY_OUT=a.json \
//!     cargo test --release -p cgs-core --test build_flag_parity -- --ignored --nocapture
//!   CGS_PARITY_EXPECT=a.json cargo test ... (same command, config default x86-64-v2)
//! The second run fails on any bit difference.
//! `CGS_PARITY_CELLS` sets the snapshot size; the test prints phase timings for benchmarking.

use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::projections::ProjectionCamera;
use cgs_core::{
    synthesize_all_16_ions, voxelize_cube, GasSnapshot, RaySpec, SpatialIndex, SynthesisConfig,
    VolumeField, VolumeRequest,
};
use std::collections::BTreeMap;
use std::time::Instant;

/// FNV-1a over raw bytes: stable across runs and builds, no dependency.
fn fnv(bytes: impl IntoIterator<Item = u8>) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}
fn fnv_f32(v: &[f32]) -> String {
    fnv(v.iter().flat_map(|x| x.to_bits().to_le_bytes()))
}
fn fnv_f64(v: &[f64]) -> String {
    fnv(v.iter().flat_map(|x| x.to_bits().to_le_bytes()))
}

#[test]
#[ignore = "release-mode cross-build check; run by the Build-Flag Output Parity CI job"]
fn output_fingerprint() {
    let n: usize = std::env::var("CGS_PARITY_CELLS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(60_000);
    let mut out = BTreeMap::<String, String>::new();
    let mut times = Vec::<(String, f64)>::new();
    let mut lap =
        |name: &str, t: Instant| times.push((name.to_string(), t.elapsed().as_secs_f64() * 1e3));

    let src = GasSnapshot::generate_synthetic_cgm(n, 42);
    let bytes = src.to_cgs1_bytes().expect("encode CGS1");

    let t = Instant::now();
    let snap = GasSnapshot::read_cgs1(&bytes[..], "parity".into()).expect("decode CGS1");
    lap("read_cgs1 (incl. sanitize)", t);
    let mut again = snap.clone();
    let t = Instant::now();
    again.sanitize_particles();
    lap("sanitize_particles", t);
    out.insert("cgs1_roundtrip".into(), fnv(snap.to_cgs1_bytes().unwrap()));

    let t = Instant::now();
    let idx = SpatialIndex::build(&snap);
    lap("SpatialIndex::build", t);
    out.insert(
        "kd_max_hsml".into(),
        format!("{:08x}", idx.max_hsml_kpc.to_bits()),
    );

    let [cx, cy, cz] = snap.effective_center_kpc();
    for field in [VolumeField::NH, VolumeField::Pth, VolumeField::Tcool] {
        let req = VolumeRequest {
            center_kpc: [cx, cy, cz],
            half_width_kpc: 150.0,
            resolution: 128,
            field,
            redshift: Some(0.0),
        };
        let t = Instant::now();
        let cube = voxelize_cube(&snap, &idx, &req);
        lap(&format!("voxelize 128^3 {}", field.canonical_name()), t);
        out.insert(
            format!("voxelize_{}", field.canonical_name()),
            fnv_f32(&cube.data),
        );
    }

    let mreq = MapRequest {
        field: MapField::from_name("T").unwrap(),
        weight: MapWeight::Mass,
        method: MapMethod::Weighted,
        camera: ProjectionCamera::from_view_name(&snap, "face"),
        half_extent_kpc: 150.0,
        box_rvir: None,
        depth_kpc: None,
        n_pix: 512,
    };
    let t = Instant::now();
    let map = render_field_map(&snap, &mreq).expect("map");
    lap("map 512^2 T mass-weighted", t);
    out.insert("map_T_512".into(), fnv_f32(&map.values));

    let ray = RaySpec {
        origin_kpc: [cx + 25.0, cy + 5.0, cz - 200.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 400.0,
        step_kpc: None,
        num_samples: None,
        redshift: Some(0.0),
        hubble_flow: false,
    };
    let t = Instant::now();
    let rc = idx.cast_ray(&snap, &ray);
    lap("cast_ray", t);
    out.insert("ray_columns".into(), fnv_f64(&rc.column_densities_cm2));
    let cfg = SynthesisConfig {
        num_pixels: 2001,
        resolving_power: Some(20_000.0),
        snr: Some(30.0),
        noise_seed: 42,
        run_voigt_fit: true,
        ..SynthesisConfig::default()
    };
    let t = Instant::now();
    let spectra = synthesize_all_16_ions(&rc.samples, &cfg);
    lap("16-ion spectra + Voigt fit", t);
    for s in &spectra {
        let mut all = Vec::new();
        for v in [&s.tau, &s.flux_true, &s.flux_lsf, &s.flux_observed] {
            all.extend_from_slice(v);
        }
        all.extend([s.log10_n_cm2, s.ew_angstrom, s.v_centroid_kms, s.dv90_kms]);
        out.insert(format!("spectrum_{}", s.name), fnv_f64(&all));
        out.insert(
            format!("fit_{}", s.name),
            fnv(format!(
                "{:?}",
                s.voigt_fit
                    .as_ref()
                    .map(|f| serde_json::to_string(f).unwrap())
            )
            .into_bytes()),
        );
    }

    eprintln!(
        "build_flag_parity: n={n} rayon_threads={}",
        rayon::current_num_threads()
    );
    for (name, ms) in &times {
        eprintln!("  {name:<32} {ms:>10.1} ms");
    }

    // Same binary, second pass: anything that differs run-to-run is excluded from the
    // cross-build comparison below rather than reported as a flag difference.
    let map2 = render_field_map(&snap, &mreq).expect("map");
    assert_eq!(
        fnv_f32(&map2.values),
        out["map_T_512"],
        "map is not run-to-run deterministic"
    );

    let json = serde_json::to_string_pretty(&out).unwrap();
    if let Ok(path) = std::env::var("CGS_PARITY_OUT") {
        std::fs::write(&path, &json).expect("write CGS_PARITY_OUT");
    }
    if let Ok(path) = std::env::var("CGS_PARITY_EXPECT") {
        let want: BTreeMap<String, String> =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("read CGS_PARITY_EXPECT"))
                .unwrap();
        let diff: Vec<_> = want
            .iter()
            .filter(|(k, v)| out.get(*k) != Some(*v))
            .map(|(k, _)| k)
            .collect();
        assert!(
            want.len() == out.len() && diff.is_empty(),
            "outputs differ from {path}: {diff:?}"
        );
    }
}

/// Serial reference of the sanitize rules, kept verbatim from the pre-rayon implementation.
fn sanitize_serial(v: &mut [f32], rule: u8, fallback: f32) {
    for x in v.iter_mut() {
        let bad = match rule {
            0 => !x.is_finite(),
            1 => !x.is_finite() || *x < 0.0,
            _ => !x.is_finite() || *x <= 0.0,
        };
        if bad {
            *x = if rule == 2 { fallback } else { 0.0 };
        }
    }
}

#[test]
fn parallel_sanitize_matches_serial_rules() {
    let mut snap = GasSnapshot::generate_synthetic_cgm(300_000, 7);
    let specials = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        -1.0,
        -0.0,
        0.0,
        2.5,
        1.0e-45,
    ];
    let poison = |v: &mut Vec<f32>| {
        for (i, x) in v.iter_mut().enumerate() {
            if i % 7 == 0 {
                *x = specials[(i / 7) % specials.len()];
            }
        }
    };
    for v in [
        &mut snap.x_kpc,
        &mut snap.y_kpc,
        &mut snap.z_kpc,
        &mut snap.vx_kms,
        &mut snap.vy_kms,
        &mut snap.vz_kms,
        &mut snap.nh_cm3,
        &mut snap.temp_k,
        &mut snap.metallicity_zsun,
        &mut snap.hsml_kpc,
        &mut snap.mass_msun,
        &mut snap.x_hi,
    ] {
        poison(v);
    }
    if let Some(st) = &mut snap.stars {
        poison(&mut st.hsml_kpc);
        poison(&mut st.age_gyr);
    }
    let raw = snap.clone();
    snap.sanitize_particles();

    let check = |name: &str, got: &[f32], src: &[f32], rule: u8, fallback: f32| {
        let mut want = src.to_vec();
        sanitize_serial(&mut want, rule, fallback);
        let same = got.len() == want.len()
            && got
                .iter()
                .zip(&want)
                .all(|(a, b)| a.to_bits() == b.to_bits());
        assert!(same, "{name} differs from the serial sanitize rule");
    };
    check("x", &snap.x_kpc, &raw.x_kpc, 0, 0.0);
    check("vz", &snap.vz_kms, &raw.vz_kms, 0, 0.0);
    check("nh", &snap.nh_cm3, &raw.nh_cm3, 2, 1.0e-12);
    check("temp", &snap.temp_k, &raw.temp_k, 2, 1.0e4);
    check(
        "metallicity",
        &snap.metallicity_zsun,
        &raw.metallicity_zsun,
        1,
        0.0,
    );
    check("hsml", &snap.hsml_kpc, &raw.hsml_kpc, 2, 1.0e-3);
    check("mass", &snap.mass_msun, &raw.mass_msun, 2, 1.0);
    let want_xhi: Vec<f32> = raw
        .x_hi
        .iter()
        .map(|v| {
            if v.is_finite() {
                v.clamp(0.0, 1.0)
            } else {
                0.0
            }
        })
        .collect();
    assert!(snap
        .x_hi
        .iter()
        .zip(&want_xhi)
        .all(|(a, b)| a.to_bits() == b.to_bits()));
    if let (Some(s), Some(r)) = (&snap.stars, &raw.stars) {
        check("star hsml", &s.hsml_kpc, &r.hsml_kpc, 2, 1.0e-3);
        check("star age", &s.age_gyr, &r.age_gyr, 1, 0.0);
    }
}
