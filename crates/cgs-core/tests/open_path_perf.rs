//! Parity and benchmark tests for Issue #1520 open-path performance follow-ups:
//! 1. Parallel spatially partitioned KD-tree build vs single serial `ImmutableKdTree`
//!    (`within_radius` ID sets, `nearest_cell`, `nearest_k`, and 100 random rays).
//! 2. Fused sanitize in `GasSnapshot::read_cgs1` vs `GasSnapshot::sanitize_particles`,
//!    plus per-field replacement counts in `SnapshotMeta::sanitized_counts` (CONTRIBUTING invariant 5).
//! 3. Release-mode open-path & x86-64-v2 A/B benchmark (supports `CGS_BENCH_CGS1_PATH`
//!    for real TNG50 cutouts with stars and black holes).

use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::projections::ProjectionCamera;
use cgs_core::snapshot::{BlackHoleParticles, StarParticles};
use cgs_core::{
    synthesize_all_16_ions, voxelize_cube, GasSnapshot, RaySpec, SpatialIndex, SynthesisConfig,
    VolumeField, VolumeRequest,
};
use std::collections::BTreeMap;
use std::time::Instant;

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }
}

fn make_100_random_rays(center: [f64; 3], rvir: f64, seed: u64) -> Vec<RaySpec> {
    let mut rng = SplitMix64::new(seed);
    let mut rays = Vec::with_capacity(100);
    for _ in 0..100 {
        // Random unit direction via isotropic sphere sampling.
        let z = 2.0 * rng.next_f64() - 1.0;
        let phi = 2.0 * std::f64::consts::PI * rng.next_f64();
        let r_xy = (1.0 - z * z).max(0.0).sqrt();
        let dir = [r_xy * phi.cos(), r_xy * phi.sin(), z];

        // Random impact point within [-1.2*rvir, +1.2*rvir]^3, shifted back along -dir.
        let half_len = 1.5 * rvir.max(100.0);
        let impact = [
            center[0] + (2.0 * rng.next_f64() - 1.0) * 1.1 * rvir,
            center[1] + (2.0 * rng.next_f64() - 1.0) * 1.1 * rvir,
            center[2] + (2.0 * rng.next_f64() - 1.0) * 1.1 * rvir,
        ];
        let origin_kpc = [
            impact[0] - dir[0] * half_len,
            impact[1] - dir[1] * half_len,
            impact[2] - dir[2] * half_len,
        ];
        rays.push(RaySpec {
            origin_kpc,
            direction: dir,
            length_kpc: 2.0 * half_len,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        });
    }
    rays
}

#[test]
fn parallel_kd_parity_within_radius_and_100_rays() {
    let snap = GasSnapshot::generate_synthetic_cgm(40_000, 1520);
    let idx_par = SpatialIndex::build(&snap);
    let idx_ser = SpatialIndex::build_serial_for_parity(&snap);

    assert!(
        idx_par.shard_count() >= 2,
        "expected partitioned parallel KD build for 40k cells, got {} shard(s)",
        idx_par.shard_count()
    );
    assert_eq!(idx_ser.shard_count(), 1);
    assert_eq!(idx_par.num_cells, idx_ser.num_cells);
    assert_eq!(idx_par.max_hsml_kpc.to_bits(), idx_ser.max_hsml_kpc.to_bits());
    assert_eq!(
        idx_par.max_kernel_kpc.to_bits(),
        idx_ser.max_kernel_kpc.to_bits()
    );
    assert_eq!(idx_par.center_kpc, idx_ser.center_kpc);

    let center = snap.effective_center_kpc();
    let rvir = snap.meta.rvir_kpc.max(100.0);
    let mut rng = SplitMix64::new(0x1520_cafe);

    // 1. Exact `within_radius` ID sets across 50 random points and varied radii.
    let radii = [5.0_f32, 20.0, 50.0, 120.0, 250.0];
    for i in 0..50 {
        let q = [
            (center[0] + (2.0 * rng.next_f64() - 1.0) * 1.2 * rvir) as f32,
            (center[1] + (2.0 * rng.next_f64() - 1.0) * 1.2 * rvir) as f32,
            (center[2] + (2.0 * rng.next_f64() - 1.0) * 1.2 * rvir) as f32,
        ];
        let r = radii[i % radii.len()];
        let mut a = idx_par.within_radius(q, r);
        let mut b = idx_ser.within_radius(q, r);
        a.sort_unstable();
        b.sort_unstable();
        assert_eq!(
            a, b,
            "within_radius ID set mismatch at query {i} q={q:?} r={r}"
        );
    }

    // 2. Exact `nearest_cell` and `nearest_k` (k = 1, 8, 32) across 100 random points.
    for i in 0..100 {
        let q = [
            (center[0] + (2.0 * rng.next_f64() - 1.0) * 1.3 * rvir) as f32,
            (center[1] + (2.0 * rng.next_f64() - 1.0) * 1.3 * rvir) as f32,
            (center[2] + (2.0 * rng.next_f64() - 1.0) * 1.3 * rvir) as f32,
        ];
        let (id_p, d_p) = idx_par.nearest_cell(q);
        let (id_s, d_s) = idx_ser.nearest_cell(q);
        assert_eq!(
            d_p.to_bits(),
            d_s.to_bits(),
            "nearest_cell distance mismatch at query {i}"
        );
        if id_p != id_s {
            // Only possible on exact equidistant tie; verify both have identical f32 dist2.
            let dist2 = |id: usize| {
                let dx = snap.x_kpc[id] - q[0];
                let dy = snap.y_kpc[id] - q[1];
                let dz = snap.z_kpc[id] - q[2];
                dx * dx + dy * dy + dz * dz
            };
            assert_eq!(dist2(id_p), dist2(id_s));
        }

        for k in [1usize, 8, 32] {
            let kp = idx_par.nearest_k(q, k);
            let ks = idx_ser.nearest_k(q, k);
            assert_eq!(kp.len(), ks.len());
            for (j, (&(idp, dp), &(ids, ds))) in kp.iter().zip(&ks).enumerate() {
                assert_eq!(
                    dp.to_bits(),
                    ds.to_bits(),
                    "nearest_k(k={k}) distance mismatch at query {i} rank {j}"
                );
                if idp != ids {
                    let dist2 = |id: usize| {
                        let dx = snap.x_kpc[id] - q[0];
                        let dy = snap.y_kpc[id] - q[1];
                        let dz = snap.z_kpc[id] - q[2];
                        dx * dx + dy * dy + dz * dz
                    };
                    assert_eq!(dist2(idp), dist2(ids));
                }
            }
        }
    }

    // 3. Exact ray-cast samples for 100 random rays.
    let rays = make_100_random_rays(center, rvir, 0x1520_babe);
    let mut total_samples = 0usize;
    for (ri, ray) in rays.iter().enumerate() {
        let rp = idx_par.cast_ray(&snap, ray);
        let rs = idx_ser.cast_ray(&snap, ray);
        assert_eq!(
            rp.samples.len(),
            rs.samples.len(),
            "ray {ri} sample count mismatch"
        );
        total_samples += rp.samples.len();
        for (si, (sp, ss)) in rp.samples.iter().zip(&rs.samples).enumerate() {
            assert_eq!(sp.cell_index, ss.cell_index, "ray {ri} sample {si} cell_index");
            assert_eq!(
                sp.s_kpc.to_bits(),
                ss.s_kpc.to_bits(),
                "ray {ri} sample {si} s_kpc"
            );
            assert_eq!(
                sp.dl_kpc.to_bits(),
                ss.dl_kpc.to_bits(),
                "ray {ri} sample {si} dl_kpc"
            );
            assert_eq!(
                sp.nh_cm3.to_bits(),
                ss.nh_cm3.to_bits(),
                "ray {ri} sample {si} nh_cm3"
            );
            assert_eq!(
                sp.temp_k.to_bits(),
                ss.temp_k.to_bits(),
                "ray {ri} sample {si} temp_k"
            );
            assert_eq!(
                sp.v_los_kms.to_bits(),
                ss.v_los_kms.to_bits(),
                "ray {ri} sample {si} v_los_kms"
            );
            assert_eq!(
                sp.z_zsun.to_bits(),
                ss.z_zsun.to_bits(),
                "ray {ri} sample {si} z_zsun"
            );
        }
        assert_eq!(
            rp.column_densities_cm2
                .iter()
                .map(|x| x.to_bits())
                .collect::<Vec<_>>(),
            rs.column_densities_cm2
                .iter()
                .map(|x| x.to_bits())
                .collect::<Vec<_>>(),
            "ray {ri} column densities mismatch"
        );
    }
    assert!(
        total_samples > 1000,
        "100 random rays should traverse >1000 cell samples, got {total_samples}"
    );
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

fn expected_replaced(src: &[f32], rule: u8) -> usize {
    src.iter()
        .filter(|&&v| match rule {
            0 => !v.is_finite(),
            1 => !v.is_finite() || v < 0.0,
            2 => !v.is_finite() || v <= 0.0,
            3 => !v.is_finite() || !(0.0..=1.0).contains(&v),
            _ => unreachable!(),
        })
        .count()
}

#[test]
fn fused_read_cgs1_sanitize_and_meta_counts() {
    // Clean snapshot must report zero replacements and omit `sanitized_counts` from JSON.
    let clean = GasSnapshot::generate_synthetic_cgm(2_000, 11);
    let clean_bytes = clean.to_cgs1_bytes().expect("encode clean CGS1");
    let clean_dec = GasSnapshot::read_cgs1(&clean_bytes[..], "clean".into()).expect("decode clean");
    assert!(
        clean_dec.meta.sanitized_counts.is_empty(),
        "clean snapshot should have empty sanitized_counts, got {:?}",
        clean_dec.meta.sanitized_counts
    );
    let clean_json = serde_json::to_string(&clean_dec.meta).unwrap();
    assert!(
        !clean_json.contains("sanitized_counts"),
        "empty sanitized_counts should be omitted from JSON"
    );

    // Poison every gas, optional gas, star, and BH array.
    let n_gas = 25_000;
    let n_stars = 3_000;
    let n_bhs = 200;
    let mut raw = GasSnapshot::generate_synthetic_cgm(n_gas, 17);
    let mut seed = 0usize;
    let mut fill = |v: &mut Vec<f32>, len: usize| {
        seed += 1;
        *v = poisoned(len, seed);
    };
    for v in [
        &mut raw.x_kpc,
        &mut raw.y_kpc,
        &mut raw.z_kpc,
        &mut raw.vx_kms,
        &mut raw.vy_kms,
        &mut raw.vz_kms,
        &mut raw.nh_cm3,
        &mut raw.temp_k,
        &mut raw.metallicity_zsun,
        &mut raw.hsml_kpc,
        &mut raw.mass_msun,
        &mut raw.x_hi,
        &mut raw.bx_ug,
        &mut raw.by_ug,
        &mut raw.bz_ug,
        &mut raw.ne_cm3,
        &mut raw.sfr_msun_yr,
        &mut raw.dust_msun,
    ] {
        fill(v, n_gas);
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
        fill(v, n_stars);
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
        fill(v, n_bhs);
    }
    raw.stars = Some(st);
    raw.black_holes = Some(bh);

    // Build expected replacement counts from raw poisoned arrays.
    let mut expected_counts = BTreeMap::<String, usize>::new();
    let rs = raw.stars.as_ref().unwrap();
    let rb = raw.black_holes.as_ref().unwrap();
    for (name, slice, rule) in [
        ("x_kpc", raw.x_kpc.as_slice(), 0u8),
        ("y_kpc", &raw.y_kpc, 0),
        ("z_kpc", &raw.z_kpc, 0),
        ("vx_kms", &raw.vx_kms, 0),
        ("vy_kms", &raw.vy_kms, 0),
        ("vz_kms", &raw.vz_kms, 0),
        ("nh_cm3", &raw.nh_cm3, 2),
        ("temp_k", &raw.temp_k, 2),
        ("metallicity_zsun", &raw.metallicity_zsun, 1),
        ("hsml_kpc", &raw.hsml_kpc, 2),
        ("mass_msun", &raw.mass_msun, 2),
        ("x_hi", &raw.x_hi, 3),
        ("bx_ug", &raw.bx_ug, 0),
        ("by_ug", &raw.by_ug, 0),
        ("bz_ug", &raw.bz_ug, 0),
        ("ne_cm3", &raw.ne_cm3, 1),
        ("sfr_msun_yr", &raw.sfr_msun_yr, 1),
        ("dust_msun", &raw.dust_msun, 1),
        ("stars.x_kpc", &rs.x_kpc, 0),
        ("stars.y_kpc", &rs.y_kpc, 0),
        ("stars.z_kpc", &rs.z_kpc, 0),
        ("stars.hsml_kpc", &rs.hsml_kpc, 2),
        ("stars.lum_g", &rs.lum_g, 1),
        ("stars.lum_r", &rs.lum_r, 1),
        ("stars.lum_i", &rs.lum_i, 1),
        ("stars.vx_kms", &rs.vx_kms, 0),
        ("stars.vy_kms", &rs.vy_kms, 0),
        ("stars.vz_kms", &rs.vz_kms, 0),
        ("stars.mass_msun", &rs.mass_msun, 1),
        ("stars.age_gyr", &rs.age_gyr, 1),
        ("stars.metallicity_zsun", &rs.metallicity_zsun, 1),
        ("black_holes.x_kpc", &rb.x_kpc, 0),
        ("black_holes.y_kpc", &rb.y_kpc, 0),
        ("black_holes.z_kpc", &rb.z_kpc, 0),
        ("black_holes.vx_kms", &rb.vx_kms, 0),
        ("black_holes.vy_kms", &rb.vy_kms, 0),
        ("black_holes.vz_kms", &rb.vz_kms, 0),
        ("black_holes.mass_msun", &rb.mass_msun, 1),
        ("black_holes.mdot_msun_yr", &rb.mdot_msun_yr, 1),
        ("black_holes.cum_egy_therm", &rb.cum_egy_therm, 1),
        ("black_holes.cum_egy_kin", &rb.cum_egy_kin, 1),
        ("black_holes.eddington_ratio", &rb.eddington_ratio, 1),
    ] {
        let c = expected_replaced(slice, rule);
        assert!(c > 0, "poisoned array {name} should have replacements");
        expected_counts.insert(name.to_string(), c);
    }

    // Path A: encode raw poisoned snapshot to CGS1, decode with fused sanitize.
    let bytes = raw.to_cgs1_bytes().expect("encode poisoned CGS1");
    let mut fused = GasSnapshot::read_cgs1(&bytes[..], "poisoned".into()).expect("decode CGS1");

    // Path B: sanitize raw in place via `sanitize_particles`.
    let mut separate = raw.clone();
    separate.sanitize_particles();

    // Verify exact per-field replacement counts on both paths.
    assert_eq!(fused.meta.sanitized_counts, expected_counts);
    assert_eq!(separate.meta.sanitized_counts, expected_counts);
    let meta_json = serde_json::to_string(&fused.meta).unwrap();
    assert!(meta_json.contains("\"sanitized_counts\""));

    // Verify bitwise parity across every array.
    let assert_bits = |name: &str, a: &[f32], b: &[f32]| {
        assert_eq!(a.len(), b.len(), "{name} length mismatch");
        assert!(
            a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()),
            "{name} differs bitwise between fused read_cgs1 and sanitize_particles"
        );
    };
    for (name, a, b) in [
        ("x_kpc", &fused.x_kpc, &separate.x_kpc),
        ("y_kpc", &fused.y_kpc, &separate.y_kpc),
        ("z_kpc", &fused.z_kpc, &separate.z_kpc),
        ("vx_kms", &fused.vx_kms, &separate.vx_kms),
        ("vy_kms", &fused.vy_kms, &separate.vy_kms),
        ("vz_kms", &fused.vz_kms, &separate.vz_kms),
        ("nh_cm3", &fused.nh_cm3, &separate.nh_cm3),
        ("temp_k", &fused.temp_k, &separate.temp_k),
        ("metallicity_zsun", &fused.metallicity_zsun, &separate.metallicity_zsun),
        ("hsml_kpc", &fused.hsml_kpc, &separate.hsml_kpc),
        ("mass_msun", &fused.mass_msun, &separate.mass_msun),
        ("x_hi", &fused.x_hi, &separate.x_hi),
        ("bx_ug", &fused.bx_ug, &separate.bx_ug),
        ("by_ug", &fused.by_ug, &separate.by_ug),
        ("bz_ug", &fused.bz_ug, &separate.bz_ug),
        ("ne_cm3", &fused.ne_cm3, &separate.ne_cm3),
        ("sfr_msun_yr", &fused.sfr_msun_yr, &separate.sfr_msun_yr),
        ("dust_msun", &fused.dust_msun, &separate.dust_msun),
    ] {
        assert_bits(name, a, b);
    }
    let (fs, ss) = (fused.stars.as_ref().unwrap(), separate.stars.as_ref().unwrap());
    for (name, a, b) in [
        ("stars.x_kpc", &fs.x_kpc, &ss.x_kpc),
        ("stars.y_kpc", &fs.y_kpc, &ss.y_kpc),
        ("stars.z_kpc", &fs.z_kpc, &ss.z_kpc),
        ("stars.hsml_kpc", &fs.hsml_kpc, &ss.hsml_kpc),
        ("stars.lum_g", &fs.lum_g, &ss.lum_g),
        ("stars.lum_r", &fs.lum_r, &ss.lum_r),
        ("stars.lum_i", &fs.lum_i, &ss.lum_i),
        ("stars.vx_kms", &fs.vx_kms, &ss.vx_kms),
        ("stars.vy_kms", &fs.vy_kms, &ss.vy_kms),
        ("stars.vz_kms", &fs.vz_kms, &ss.vz_kms),
        ("stars.mass_msun", &fs.mass_msun, &ss.mass_msun),
        ("stars.age_gyr", &fs.age_gyr, &ss.age_gyr),
        ("stars.metallicity_zsun", &fs.metallicity_zsun, &ss.metallicity_zsun),
    ] {
        assert_bits(name, a, b);
    }
    let (fb, sb) = (
        fused.black_holes.as_ref().unwrap(),
        separate.black_holes.as_ref().unwrap(),
    );
    for (name, a, b) in [
        ("black_holes.x_kpc", &fb.x_kpc, &sb.x_kpc),
        ("black_holes.y_kpc", &fb.y_kpc, &sb.y_kpc),
        ("black_holes.z_kpc", &fb.z_kpc, &sb.z_kpc),
        ("black_holes.vx_kms", &fb.vx_kms, &sb.vx_kms),
        ("black_holes.vy_kms", &fb.vy_kms, &sb.vy_kms),
        ("black_holes.vz_kms", &fb.vz_kms, &sb.vz_kms),
        ("black_holes.mass_msun", &fb.mass_msun, &sb.mass_msun),
        ("black_holes.mdot_msun_yr", &fb.mdot_msun_yr, &sb.mdot_msun_yr),
        ("black_holes.cum_egy_therm", &fb.cum_egy_therm, &sb.cum_egy_therm),
        ("black_holes.cum_egy_kin", &fb.cum_egy_kin, &sb.cum_egy_kin),
        ("black_holes.eddington_ratio", &fb.eddington_ratio, &sb.eddington_ratio),
    ] {
        assert_bits(name, a, b);
    }

    // Re-running `sanitize_particles` on an already-sanitized snapshot is a no-op.
    fused.sanitize_particles();
    assert_eq!(fused.meta.sanitized_counts, expected_counts);
}

#[test]
#[ignore = "release-mode benchmark; run with --release -- --ignored --nocapture"]
fn bench_open_path_kd_and_cgs1() {
    let bytes = if let Ok(path) = std::env::var("CGS_BENCH_CGS1_PATH") {
        std::fs::read(&path).unwrap_or_else(|e| panic!("failed to read {path}: {e}"))
    } else {
        let n: usize = std::env::var("CGS_BENCH_CELLS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(200_000);
        GasSnapshot::generate_synthetic_cgm(n, 42)
            .to_cgs1_bytes()
            .expect("encode CGS1")
    };

    let t = Instant::now();
    let snap = GasSnapshot::read_cgs1(&bytes[..], "bench".into()).expect("decode CGS1");
    let read_ms = t.elapsed().as_secs_f64() * 1e3;

    let t = Instant::now();
    let idx_par = SpatialIndex::build(&snap);
    let kd_par_ms = t.elapsed().as_secs_f64() * 1e3;

    let t = Instant::now();
    let idx_ser = SpatialIndex::build_serial_for_parity(&snap);
    let kd_ser_ms = t.elapsed().as_secs_f64() * 1e3;

    let center = snap.effective_center_kpc();
    let rvir = snap.meta.rvir_kpc.max(100.0);
    let rays = make_100_random_rays(center, rvir, 0x1520_babe);

    let t = Instant::now();
    let par_samples: usize = rays.iter().map(|r| idx_par.cast_ray(&snap, r).samples.len()).sum();
    let rays_par_ms = t.elapsed().as_secs_f64() * 1e3;

    let t = Instant::now();
    let ser_samples: usize = rays.iter().map(|r| idx_ser.cast_ray(&snap, r).samples.len()).sum();
    let rays_ser_ms = t.elapsed().as_secs_f64() * 1e3;
    assert_eq!(par_samples, ser_samples);

    let req = VolumeRequest {
        center_kpc: center,
        half_width_kpc: rvir.min(150.0),
        resolution: 128,
        field: VolumeField::NH,
        redshift: Some(snap.meta.redshift),
        model: Default::default(),
    };
    let t = Instant::now();
    let _cube = voxelize_cube(&snap, &idx_par, &req);
    let vox_ms = t.elapsed().as_secs_f64() * 1e3;

    let mreq = MapRequest {
        field: MapField::from_name("T").unwrap(),
        weight: MapWeight::Mass,
        method: MapMethod::Weighted,
        camera: ProjectionCamera::from_view_name(&snap, "face"),
        half_extent_kpc: rvir.min(150.0),
        box_rvir: None,
        depth_kpc: None,
        n_pix: 512,
        deposition: Default::default(),
        model: Default::default(),
    };
    let t = Instant::now();
    let _map = render_field_map(&snap, &mreq).expect("map");
    let map_ms = t.elapsed().as_secs_f64() * 1e3;

    let t = Instant::now();
    let rc = idx_par.cast_ray(&snap, &rays[0]);
    let cfg = SynthesisConfig {
        num_pixels: 2001,
        resolving_power: Some(20_000.0),
        snr: Some(30.0),
        noise_seed: 42,
        run_voigt_fit: true,
        ..SynthesisConfig::default()
    };
    let _spectra = synthesize_all_16_ions(&rc.samples, &cfg);
    let spec_ms = t.elapsed().as_secs_f64() * 1e3;

    let n_stars = snap.stars.as_ref().map(|s| s.len()).unwrap_or(0);
    let n_bhs = snap.black_holes.as_ref().map(|b| b.len()).unwrap_or(0);
    eprintln!(
        "open_path_bench: cells={} stars={} bhs={} shards={} rayon_threads={}",
        snap.len(),
        n_stars,
        n_bhs,
        idx_par.shard_count(),
        rayon::current_num_threads()
    );
    eprintln!("  read_cgs1 (fused sanitize) : {read_ms:>8.1} ms");
    eprintln!("  SpatialIndex::build (par)  : {kd_par_ms:>8.1} ms");
    eprintln!("  SpatialIndex::build (ser)  : {kd_ser_ms:>8.1} ms  (speedup {:.2}x)", kd_ser_ms / kd_par_ms.max(0.001));
    eprintln!("  100 rays (par KD)          : {rays_par_ms:>8.1} ms");
    eprintln!("  100 rays (ser KD)          : {rays_ser_ms:>8.1} ms");
    eprintln!("  voxelize 128^3 nH          : {vox_ms:>8.1} ms");
    eprintln!("  map 512^2 T mass-weighted  : {map_ms:>8.1} ms");
    eprintln!("  16-ion spectra + Voigt     : {spec_ms:>8.1} ms");
    eprintln!("  sanitized_counts           : {:?}", snap.meta.sanitized_counts);
}
