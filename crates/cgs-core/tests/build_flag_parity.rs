//! Output parity across compiler flags (`-C target-cpu=x86-64` vs `x86-64-v2`) and for the
//! parallel `GasSnapshot::sanitize_particles`.
//!
//! `output_fingerprint` hashes the exact bits of a CGS1 round trip, the KD-tree max smoothing length, a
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
            model: Default::default(),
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
        deposition: Default::default(),
        model: Default::default(),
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

/// Serial reference of the sanitize rules, as in the pre-rayon implementation.
/// rule 0: non-finite -> 0; 1: non-finite or < 0 -> 0; 2: non-finite or <= 0 -> fallback;
/// 3: non-finite -> 0, else clamp to [0, 1].
fn sanitize_serial(src: &[f32], rule: u8, fallback: f32) -> Vec<f32> {
    src.iter()
        .map(|&x| match rule {
            0 if !x.is_finite() => 0.0,
            1 if !x.is_finite() || x < 0.0 => 0.0,
            2 if !x.is_finite() || x <= 0.0 => fallback,
            3 if !x.is_finite() => 0.0,
            3 => x.clamp(0.0, 1.0),
            _ => x,
        })
        .collect()
}

fn poisoned(n: usize, seed: usize) -> Vec<f32> {
    let specials = [
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        -1.0,
        -0.0,
        0.0,
        2.5,
        1.0e-45,
        0.7,
    ];
    (0..n)
        .map(|i| specials[(i * 7 + seed) % specials.len()])
        .collect()
}

#[test]
fn parallel_sanitize_matches_serial_rules() {
    use cgs_core::snapshot::{BlackHoleParticles, StarParticles};
    let n = 200_000;
    let mut snap = GasSnapshot::generate_synthetic_cgm(n, 7);
    let mut k = 0;
    let mut p = |v: &mut Vec<f32>| {
        k += 1;
        *v = poisoned(v.len().max(1000), k);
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
        &mut snap.bx_ug,
        &mut snap.by_ug,
        &mut snap.bz_ug,
        &mut snap.ne_cm3,
        &mut snap.sfr_msun_yr,
        &mut snap.dust_msun,
    ] {
        p(v);
    }
    let mut st = StarParticles::default();
    for v in [
        &mut st.x_kpc,
        &mut st.y_kpc,
        &mut st.z_kpc,
        &mut st.hsml_kpc,
        &mut st.lum_g,
        &mut st.lum_r,
        &mut st.lum_i,
        &mut st.vx_kms,
        &mut st.vy_kms,
        &mut st.vz_kms,
        &mut st.mass_msun,
        &mut st.age_gyr,
        &mut st.metallicity_zsun,
    ] {
        p(v);
    }
    let mut bh = BlackHoleParticles::default();
    for v in [
        &mut bh.x_kpc,
        &mut bh.y_kpc,
        &mut bh.z_kpc,
        &mut bh.vx_kms,
        &mut bh.vy_kms,
        &mut bh.vz_kms,
        &mut bh.mass_msun,
        &mut bh.mdot_msun_yr,
        &mut bh.cum_egy_therm,
        &mut bh.cum_egy_kin,
        &mut bh.eddington_ratio,
    ] {
        p(v);
    }
    snap.stars = Some(st);
    snap.black_holes = Some(bh);
    let raw = snap.clone();
    snap.sanitize_particles();

    let check = |name: &str, got: &[f32], src: &[f32], rule: u8, fallback: f32| {
        let want = sanitize_serial(src, rule, fallback);
        let same = got.len() == want.len()
            && got
                .iter()
                .zip(&want)
                .all(|(a, b)| a.to_bits() == b.to_bits());
        assert!(same, "{name} differs from the serial sanitize rule");
    };
    let (g, r) = (&snap, &raw);
    for (name, got, src, rule, fb) in [
        ("x", &g.x_kpc, &r.x_kpc, 0, 0.0),
        ("y", &g.y_kpc, &r.y_kpc, 0, 0.0),
        ("z", &g.z_kpc, &r.z_kpc, 0, 0.0),
        ("vx", &g.vx_kms, &r.vx_kms, 0, 0.0),
        ("vy", &g.vy_kms, &r.vy_kms, 0, 0.0),
        ("vz", &g.vz_kms, &r.vz_kms, 0, 0.0),
        ("nh", &g.nh_cm3, &r.nh_cm3, 2, 1.0e-12),
        ("temp", &g.temp_k, &r.temp_k, 2, 1.0e4),
        (
            "metallicity",
            &g.metallicity_zsun,
            &r.metallicity_zsun,
            1,
            0.0,
        ),
        ("hsml", &g.hsml_kpc, &r.hsml_kpc, 2, 1.0e-3),
        ("mass", &g.mass_msun, &r.mass_msun, 2, 1.0),
        ("x_hi", &g.x_hi, &r.x_hi, 3, 0.0),
        ("bx", &g.bx_ug, &r.bx_ug, 0, 0.0),
        ("by", &g.by_ug, &r.by_ug, 0, 0.0),
        ("bz", &g.bz_ug, &r.bz_ug, 0, 0.0),
        ("ne", &g.ne_cm3, &r.ne_cm3, 1, 0.0),
        ("sfr", &g.sfr_msun_yr, &r.sfr_msun_yr, 1, 0.0),
        ("dust", &g.dust_msun, &r.dust_msun, 1, 0.0),
    ] {
        check(name, got, src, rule, fb);
    }
    let (gs, rs) = (g.stars.as_ref().unwrap(), r.stars.as_ref().unwrap());
    for (name, got, src, rule, fb) in [
        ("star x", &gs.x_kpc, &rs.x_kpc, 0, 0.0),
        ("star y", &gs.y_kpc, &rs.y_kpc, 0, 0.0),
        ("star z", &gs.z_kpc, &rs.z_kpc, 0, 0.0),
        ("star hsml", &gs.hsml_kpc, &rs.hsml_kpc, 2, 1.0e-3),
        ("star lum_g", &gs.lum_g, &rs.lum_g, 1, 0.0),
        ("star lum_r", &gs.lum_r, &rs.lum_r, 1, 0.0),
        ("star lum_i", &gs.lum_i, &rs.lum_i, 1, 0.0),
        ("star vx", &gs.vx_kms, &rs.vx_kms, 0, 0.0),
        ("star vy", &gs.vy_kms, &rs.vy_kms, 0, 0.0),
        ("star vz", &gs.vz_kms, &rs.vz_kms, 0, 0.0),
        ("star mass", &gs.mass_msun, &rs.mass_msun, 1, 0.0),
        ("star age", &gs.age_gyr, &rs.age_gyr, 1, 0.0),
        (
            "star metallicity",
            &gs.metallicity_zsun,
            &rs.metallicity_zsun,
            1,
            0.0,
        ),
    ] {
        check(name, got, src, rule, fb);
    }
    let (gb, rb) = (
        g.black_holes.as_ref().unwrap(),
        r.black_holes.as_ref().unwrap(),
    );
    for (name, got, src, rule, fb) in [
        ("bh x", &gb.x_kpc, &rb.x_kpc, 0, 0.0),
        ("bh y", &gb.y_kpc, &rb.y_kpc, 0, 0.0),
        ("bh z", &gb.z_kpc, &rb.z_kpc, 0, 0.0),
        ("bh vx", &gb.vx_kms, &rb.vx_kms, 0, 0.0),
        ("bh vy", &gb.vy_kms, &rb.vy_kms, 0, 0.0),
        ("bh vz", &gb.vz_kms, &rb.vz_kms, 0, 0.0),
        ("bh mass", &gb.mass_msun, &rb.mass_msun, 1, 0.0),
        ("bh mdot", &gb.mdot_msun_yr, &rb.mdot_msun_yr, 1, 0.0),
        ("bh egy_therm", &gb.cum_egy_therm, &rb.cum_egy_therm, 1, 0.0),
        ("bh egy_kin", &gb.cum_egy_kin, &rb.cum_egy_kin, 1, 0.0),
        (
            "bh eddington",
            &gb.eddington_ratio,
            &rb.eddington_ratio,
            1,
            0.0,
        ),
    ] {
        check(name, got, src, rule, fb);
    }
}
