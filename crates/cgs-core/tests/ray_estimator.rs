//! Sightline estimators: moving-mesh and grid codes keep the cell tracing bit for bit, particle
//! codes integrate the smoothing kernel (`docs/SIGHTLINE_ESTIMATORS.md`).

use cgs_core::raycast::{cast_compound_periodic_ray, RayCastResult, RaySpec};
use cgs_core::snapshot::{GasSnapshot, SimFormat};
use cgs_core::SpatialIndex;

/// Deterministic uniform numbers in [0, 1): integer arithmetic only, so every platform agrees.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.next()
    }
}

/// `n` cells filling `[-half, half]^3` with uncorrelated fields; no trigonometry, no logarithm.
fn cloud(n: usize, half: f64, format: SimFormat, seed: u64) -> GasSnapshot {
    let mut r = Lcg(seed);
    let mut s = GasSnapshot::generate_synthetic_cgm(n, 7);
    let n = s.len();
    s.meta.format = format;
    s.meta.redshift = 0.0;
    s.meta.box_size_kpc = 2.0 * half;
    s.meta.periodic = false;
    s.meta.center_kpc = [0.0; 3];
    s.meta.crop_radius_kpc = None;
    for i in 0..n {
        s.x_kpc[i] = r.range(-half, half) as f32;
        s.y_kpc[i] = r.range(-half, half) as f32;
        s.z_kpc[i] = r.range(-half, half) as f32;
        s.vx_kms[i] = r.range(-200.0, 200.0) as f32;
        s.vy_kms[i] = r.range(-200.0, 200.0) as f32;
        s.vz_kms[i] = r.range(-200.0, 200.0) as f32;
        s.nh_cm3[i] = r.range(1e-4, 1e-2) as f32;
        s.temp_k[i] = r.range(1e4, 1e6) as f32;
        s.metallicity_zsun[i] = r.range(0.1, 1.0) as f32;
        s.hsml_kpc[i] = r.range(0.5, 6.0) as f32;
        s.mass_msun[i] = r.range(1e4, 1e6) as f32;
        s.x_hi[i] = r.range(0.0, 1.0) as f32;
    }
    s
}

/// Lattice of `m^3` cubic cells of width `dx`, as an AMR reader fills it (`hsml = dx`).
fn grid(m: usize, dx: f64) -> GasSnapshot {
    let mut s = cloud(m * m * m, 0.5 * m as f64 * dx, SimFormat::Ramses, 99);
    assert_eq!(s.len(), m * m * m);
    let at = |i: usize| ((i as f64 + 0.5 - 0.5 * m as f64) * dx) as f32;
    for i in 0..s.len() {
        s.x_kpc[i] = at(i % m);
        s.y_kpc[i] = at((i / m) % m);
        s.z_kpc[i] = at(i / (m * m));
        s.hsml_kpc[i] = dx as f32;
    }
    s
}

fn rays(half: f64, n: usize, seed: u64) -> Vec<RaySpec> {
    let mut r = Lcg(seed);
    (0..n)
        .map(|_| {
            let mut d = [r.range(-1.0, 1.0), r.range(-1.0, 1.0), r.range(-1.0, 1.0)];
            let norm = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt().max(1e-3);
            d.iter_mut().for_each(|v| *v /= norm);
            let p = [r.range(-0.6, 0.6), r.range(-0.6, 0.6), r.range(-0.6, 0.6)];
            RaySpec {
                origin_kpc: std::array::from_fn(|a| (p[a] - 2.0 * d[a]) * half),
                direction: d,
                length_kpc: 4.0 * half,
                step_kpc: None,
                num_samples: None,
                redshift: None,
                hubble_flow: false,
            }
        })
        .collect()
}

/// FNV-1a over the bits of every traced cell, path element, column and covered path.
fn digest<'a>(results: impl IntoIterator<Item = &'a RayCastResult>) -> (usize, u64) {
    let (mut h, mut n) = (0xcbf2_9ce4_8422_2325_u64, 0usize);
    let mut put = |v: u64| {
        for b in v.to_le_bytes() {
            h = (h ^ b as u64).wrapping_mul(0x0100_0000_01b3);
        }
    };
    for rc in results {
        for s in &rc.samples {
            put(s.cell_index as u64);
            put(s.s_kpc.to_bits());
            put(s.dl_kpc.to_bits());
            put(s.v_los_kms.to_bits());
            n += 1;
        }
        put(rc.total_nh_cm2.to_bits());
        put(rc.multi_messenger.covered_path_kpc.to_bits());
    }
    (n, h)
}

fn cast_all(s: &GasSnapshot, rays: &[RaySpec], periodic: bool) -> (usize, u64) {
    let index = SpatialIndex::build(s);
    let out: Vec<_> = rays
        .iter()
        .map(|r| if periodic { index.cast_ray_periodic(s, r) } else { index.cast_ray(s, r) })
        .collect();
    digest(&out)
}

/// Digests recorded from the tracer of 709840f16, before any kernel code existed.
#[test]
fn mesh_grid_and_unrecorded_data_keep_the_cell_tracing_bit_for_bit() {
    let mesh = cloud(4000, 50.0, SimFormat::ArepoTng, 12345);
    let mut boxed = mesh.clone();
    boxed.meta.periodic = true;
    boxed.meta.periodic_origin_kpc = Some([-50.0; 3]);
    let mut gizmo = mesh.clone();
    gizmo.meta.format = SimFormat::GizmoFire;
    let amr = grid(16, 5.0);
    let index = SpatialIndex::build(&boxed);
    let long = cast_compound_periodic_ray(&boxed, &index, [1.0, 2.0, 3.0], [0.6, 0.48, 0.64], 900.0, 0.0, true);
    let got = [
        ("moving mesh", cast_all(&mesh, &rays(50.0, 40, 1), false)),
        ("moving mesh, periodic", cast_all(&boxed, &rays(50.0, 40, 2), true)),
        ("grid", cast_all(&amr, &rays(40.0, 40, 3), false)),
        ("GIZMO without a kernel record", cast_all(&gizmo, &rays(50.0, 40, 1), false)),
        ("compound", (long.ray.samples.len(), long.ray.total_nh_cm2.to_bits())),
    ];
    let want: [(&str, (usize, u64)); 5] = [
        ("moving mesh", (1179, 14929889571556884406)),
        ("moving mesh, periodic", (2005, 14726888961668211761)),
        ("grid", (1232, 2738074479700192163)),
        ("GIZMO without a kernel record", (1179, 14929889571556884406)),
        ("compound", (227, 4938415290431224269)),
    ];
    assert_eq!(got, want);
}
