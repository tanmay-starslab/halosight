//! Sightline estimators: moving-mesh and grid codes keep the cell tracing bit for bit, particle
//! codes integrate the smoothing kernel (`docs/SIGHTLINE_ESTIMATORS.md`).

use cgs_core::kernel_ray::{CellLattice, EstimatorRecord, GasKernel, KernelRadius, RayEstimator, SmoothingKernel};
use cgs_core::maps::{
    render_field_map, render_field_map_opts, render_panel_grid, MapField, MapMethod, MapOpts, MapRequest, MapWeight,
    PanelGridItem, PanelGridRequest, PanelKind,
};
use cgs_core::maps_support::SupportRule;
use cgs_core::projections::ProjectionCamera;
use cgs_core::raycast::{cast_compound_periodic_ray, RayCastResult, RaySpec};
use cgs_core::snapshot::{ElementAbundances, GasSnapshot, HiModel, SimFormat};
use cgs_core::sph_deposit::{Deposition, SphKernel};
use cgs_core::voigt::{synthesize_ion_spectrum, voigt_profile_scalar, SynthesisConfig, AMU_G, SQRT_PI_E2_OVER_MEC};
use cgs_core::volume::VolumeField;
use cgs_core::{IonId, SpatialIndex};
use std::f64::consts::PI;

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

const KPC_CM: f64 = 3.085677581491367e21;
const MSUN_G: f64 = 1.98841e33;
const M_P_G: f64 = 1.67262192369e-24;

fn gas_kernel(kernel: SmoothingKernel, radius: KernelRadius, n: Option<f64>) -> GasKernel {
    GasKernel {
        code: "test".into(),
        kernel,
        radius,
        neighbour_number: n,
        sampling_factor: 1.0,
        lattice: None,
        source: "test".into(),
    }
}

/// Particles whose stored kernel radius holds 32 neighbours, over a factor 1000 in volume.
fn particles(n: usize, half: f64, kernel: SmoothingKernel, seed: u64) -> GasSnapshot {
    let mut s = cloud(n, half, SimFormat::GizmoFire, seed);
    let mut r = Lcg(seed ^ 0xabcd);
    for i in 0..s.len() {
        let v = (2.0 * half).powi(3) / n as f64 * 10f64.powf(r.range(-2.0, 1.0));
        let m_h_g = s.nh_cm3[i] as f64 * M_P_G * v * KPC_CM.powi(3);
        s.mass_msun[i] = (m_h_g / 0.76 / MSUN_G) as f32;
        s.hsml_kpc[i] = (32.0 * v / (4.0 / 3.0 * PI)).cbrt() as f32;
    }
    s.meta.gas_kernel = Some(gas_kernel(kernel, KernelRadius::Stored, None));
    s
}

fn along(origin: [f64; 3], d: [f64; 3], len: f64) -> RaySpec {
    let mut r = rays(1.0, 1, 1).remove(0);
    let n = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    r.origin_kpc = origin;
    r.direction = d.map(|v| v / n);
    r.length_kpc = len;
    r
}

/// Hydrogen column by direct sum over every particle and every image: no index, and the kernel
/// integrated along the ray step by step.
fn brute_force(s: &GasSnapshot, spec: &RaySpec, box_kpc: Option<f64>) -> f64 {
    let g = s.meta.gas_kernel.as_ref().unwrap();
    let (o, d, len) = (spec.origin_kpc, spec.direction, spec.length_kpc);
    let images = box_kpc.map_or(0, |l| (len / l).ceil() as i64 + 1);
    let l = box_kpc.unwrap_or(0.0);
    let mut sum = 0.0;
    for i in 0..s.len() {
        let (h, v) = g.radius_and_volume(s, i).unwrap();
        for k in 0..(2 * images + 1).pow(3) {
            let m = 2 * images + 1;
            let im = [k % m - images, k / m % m - images, k / (m * m) - images];
            let p = [s.x_kpc[i], s.y_kpc[i], s.z_kpc[i]];
            let r: [f64; 3] = std::array::from_fn(|a| p[a] as f64 + im[a] as f64 * l - o[a]);
            let t = r[0] * d[0] + r[1] * d[1] + r[2] * d[2];
            let b2: f64 = (0..3).map(|a| (r[a] - t * d[a]).powi(2)).sum();
            if b2 >= h * h {
                continue;
            }
            let half = (h * h - b2).sqrt();
            let (a, b) = ((t - half).max(0.0), (t + half).min(len));
            if b > a {
                let f = g.kernel.partial_column(b2.sqrt() / h, (a - t) / h, (b - t) / h);
                sum += s.nh_cm3[i] as f64 * v * f / (h * h) * KPC_CM;
            }
        }
    }
    sum
}

fn rel(a: f64, b: f64) -> f64 {
    (a / b - 1.0).abs()
}

/// The tree must not lose a particle: large diffuse kernels far from the ray, rays that start or
/// end inside kernels, every kernel shape.
#[test]
fn kernel_rays_equal_the_direct_sum_over_all_particles() {
    for (k, kernel) in [
        SmoothingKernel::CubicSpline,
        SmoothingKernel::QuarticSpline,
        SmoothingKernel::QuinticSpline,
        SmoothingKernel::WendlandC2,
        SmoothingKernel::WendlandC4,
        SmoothingKernel::WendlandC6,
    ]
    .into_iter()
    .enumerate()
    {
        let s = particles(3000, 50.0, kernel, 7 + k as u64);
        let index = SpatialIndex::build(&s);
        let mut specs = rays(50.0, 12, 5 + k as u64);
        specs.push(along([3.0, -4.0, 1.0], [0.2, 0.3, -0.9], 7.5));
        specs.push(along([-45.0, 0.0, 0.0], [1.0, 0.0, 0.0], 60.0));
        for spec in &specs {
            let rc = index.cast_ray(&s, spec);
            assert_eq!(rc.estimator.id, "kernel_integral");
            let want = brute_force(&s, spec, None);
            assert!(rel(rc.total_nh_cm2, want) < 1e-6, "{kernel:?}: {} vs {want}", rc.total_nh_cm2);
            assert!(rc.multi_messenger.covered_path_kpc <= spec.length_kpc * (1.0 + 1e-12));
            assert!(rc.samples.windows(2).all(|w| w[0].s_kpc <= w[1].s_kpc));
        }
    }
}

/// Splitting a ray splits the column: a ray that ends inside kernels takes only its part of them.
#[test]
fn a_ray_cut_in_two_carries_the_same_column() {
    let s = particles(3000, 50.0, SmoothingKernel::CubicSpline, 3);
    let index = SpatialIndex::build(&s);
    let whole = index.cast_ray(&s, &along([-60.0, 1.0, 2.0], [1.0, 0.0, 0.0], 120.0));
    let a = index.cast_ray(&s, &along([-60.0, 1.0, 2.0], [1.0, 0.0, 0.0], 71.3));
    let b = index.cast_ray(&s, &along([11.3, 1.0, 2.0], [1.0, 0.0, 0.0], 48.7));
    assert!(rel(a.total_nh_cm2 + b.total_nh_cm2, whole.total_nh_cm2) < 1e-6);
    for k in 0..16 {
        let (x, y, z) = (a.column_densities_cm2[k], b.column_densities_cm2[k], whole.column_densities_cm2[k]);
        assert!((x + y - z).abs() <= 1e-6 * z.max(1.0));
    }
}

/// The kernel spreads the gas and loses none: mean column times area equals the mass in the beam.
#[test]
fn mean_column_over_a_ray_grid_equals_the_mass() {
    let mut s = particles(800, 20.0, SmoothingKernel::CubicSpline, 11);
    s.nh_cm3.iter_mut().for_each(|v| *v = 1e-3);
    let mass_h = |s: &GasSnapshot| -> f64 {
        let g = s.meta.gas_kernel.as_ref().unwrap();
        (0..s.len()).map(|i| 1e-3_f32 as f64 * g.radius_and_volume(s, i).unwrap().1).sum()
    };
    let index = SpatialIndex::build(&s);
    let half = 45.0; // beyond every support radius
    let n = 180;
    let da = (2.0 * half / n as f64).powi(2);
    let mut sum = 0.0;
    for k in 0..n * n {
        let y = ((k % n) as f64 + 0.5) / n as f64 * 2.0 * half - half;
        let z = ((k / n) as f64 + 0.5) / n as f64 * 2.0 * half - half;
        sum += index.cast_ray(&s, &along([-60.0, y, z], [1.0, 0.0, 0.0], 120.0)).total_nh_cm2;
    }
    let got = sum * da / KPC_CM;
    assert!(rel(got, mass_h(&s)) < 2e-3, "{got} vs {}", mass_h(&s));
}

/// Every particle a kernel ray meets is one line. With no turbulence those lines are far narrower than a
/// pixel: the optical depth over the spectrum must still give the ion column of the ray, and the
/// equivalent width that of the same lines summed on a grid that resolves them.
#[test]
fn kernel_ray_spectra_keep_their_column_and_equivalent_width_below_the_pixel() {
    let ion = IonId::FeII;
    let atom = ion.spec();
    let lam = atom.lambda_a * 1e-8;
    let s = particles(3000, 50.0, SmoothingKernel::CubicSpline, 11);
    let index = SpatialIndex::build(&s);
    let mut worst = (0.0_f64, 0.0_f64);
    for (r, spec) in rays(50.0, 3, 21).iter().enumerate() {
        let rc = index.cast_ray(&s, spec);
        assert!(rc.estimator.is_kernel() && rc.samples.len() > 30, "{}", rc.samples.len());
        for b in [0.5, 1.7, 3.0, 5.0, 10.0] {
            for log_n in [13.0, 15.5] {
                // The path elements of the ray, with gas whose thermal width is b and whose Fe II column is given.
                let mut gas = rc.samples.clone();
                for g in &mut gas {
                    g.temp_k = atom.mass_amu * AMU_G * (b * 1e5_f64).powi(2) / (2.0 * 1.380649e-16);
                    g.ion_densities[ion.index()] = g.nh_cm3 / rc.total_nh_cm2 * 10f64.powf(log_n);
                }
                // Reference: every line, with its whole damping wing, on a grid of b / 8.
                let (half, dv) = (400.0, b / 8.0);
                assert!(gas.iter().all(|g| g.v_los_kms.abs() < half - 20.0));
                let mut tau = vec![0.0; (2.0 * half / dv) as usize];
                let v_of = |i: usize| -half + (i as f64 + 0.5) * dv;
                let a = atom.gamma_s * lam / (4.0 * PI * b * 1e5);
                for g in &gas {
                    let tau0 = SQRT_PI_E2_OVER_MEC * atom.f_osc * lam * g.ion_densities[ion.index()] * g.dl_kpc * KPC_CM / (b * 1e5);
                    for (i, t) in tau.iter_mut().enumerate() {
                        *t += tau0 * voigt_profile_scalar((v_of(i) - g.v_los_kms) / b, a);
                    }
                }
                let want = tau.iter().map(|t| -(-t).exp_m1()).sum::<f64>() * dv;
                for (half, n) in [(600.0, 241), (600.0, 601), (1500.0, 241), (5000.0, 4096)] {
                    let cfg = SynthesisConfig {
                        v_min_kms: -half, v_max_kms: half, num_pixels: n, resolving_power: None, snr: None, ..SynthesisConfig::default()
                    };
                    let sp = synthesize_ion_spectrum(ion, &gas, &cfg);
                    let at = format!("ray {r}, b = {b}, log N = {log_n}, {n} px over +-{half} km/s");
                    let dv = 2.0 * half / (n - 1) as f64;
                    let column = sp.tau.iter().sum::<f64>() * dv * 1e5 / (SQRT_PI_E2_OVER_MEC * PI.sqrt() * atom.f_osc * lam);
                    assert!(rel(column, 10f64.powf(log_n)) < 2e-4, "{at}: log N {}", column.log10());
                    let ew = sp.ew_angstrom * 299_792.458 / atom.lambda_a;
                    assert!(rel(ew, want) < 1e-3, "{at}: EW {ew} against {want} km/s");
                    worst = (worst.0.max(rel(column, 10f64.powf(log_n))), worst.1.max(rel(ew, want)));
                }
            }
        }
    }
    println!("largest relative deviation: column {:.1e}, equivalent width {:.1e}", worst.0, worst.1);
}

/// Periodic box: images across the faces contribute, whether or not the ray itself wraps, and the
/// compound ray gives the same columns.
#[test]
fn periodic_kernel_rays_equal_the_direct_sum_over_images() {
    let l = 40.0;
    let mut s = particles(600, 0.5 * l, SmoothingKernel::CubicSpline, 21);
    s.meta.periodic = true;
    s.meta.box_size_kpc = l;
    s.meta.periodic_origin_kpc = Some([-0.5 * l; 3]);
    let index = SpatialIndex::build(&s);
    for d in [[1.0, 0.0, 0.0], [0.6, 0.48, 0.64], [-0.3, 0.9, 0.1]] {
        let spec = along([-19.9, 19.0, -7.0], d, 95.0);
        let want = brute_force(&s, &spec, Some(l));
        let rc = index.cast_ray_periodic(&s, &spec);
        assert!(rel(rc.total_nh_cm2, want) < 1e-6, "{d:?}: {} vs {want}", rc.total_nh_cm2);
        let long = cast_compound_periodic_ray(&s, &index, spec.origin_kpc, d, 95.0, 0.0, false);
        assert_eq!(long.ray.estimator.id, "kernel_integral");
        assert!(rel(long.ray.total_nh_cm2, want) < 1e-6);
        assert!(long.covered_length_kpc.is_finite());
    }
    // Not wrapped: only the part inside the box, but with the neighbours across the faces.
    let spec = along([-19.9, 19.0, -7.0], [1.0, 0.0, 0.0], 95.0);
    let inside = along([-19.9, 19.0, -7.0], [1.0, 0.0, 0.0], 39.9);
    let want = brute_force(&s, &inside, Some(l));
    assert!(rel(index.cast_ray(&s, &spec).total_nh_cm2, want) < 1e-6);
}

/// A map pixel and a ray see the same kernel: the exact map converges to the ray through the
/// pixel centre as the pixel shrinks.
#[test]
fn ray_column_equals_the_map_column_of_a_small_pixel() {
    // With 32 neighbours the stored H exceeds 2 r_eq, so the map uses the same support radius.
    let s = particles(1500, 30.0, SmoothingKernel::CubicSpline, 31);
    let index = SpatialIndex::build(&s);
    let camera = ProjectionCamera {
        right: [0.0, 1.0, 0.0],
        up: [0.0, 0.0, 1.0],
        los: [1.0, 0.0, 0.0],
        view_label: "test",
    };
    let worst = |pixel_kpc: f64| {
        let n = 65;
        (0..12)
            .map(|k| {
                let (y, z) = (-15.0 + 2.7 * k as f64, 9.0 - 1.9 * k as f64);
                let req = MapRequest {
                    field: MapField::Cell(VolumeField::NH),
                    weight: MapWeight::Mass,
                    method: MapMethod::Column,
                    camera,
                    half_extent_kpc: 0.5 * n as f64 * pixel_kpc,
                    box_rvir: None,
                    depth_kpc: None,
                    n_pix: n,
                    deposition: Deposition::Exact(SphKernel::CubicSpline),
                    model: Default::default(),
                };
                let opts = MapOpts { center_kpc: Some([0.0, y, z]), ..MapOpts::default() };
                let map = render_field_map_opts(&s, &req, &opts).unwrap();
                assert_eq!((map.width, map.height), (n, n));
                let log_n = map.values[(n / 2) * n + n / 2] as f64;
                let ray = index.cast_ray(&s, &along([-200.0, y, z], [1.0, 0.0, 0.0], 400.0));
                (log_n - ray.total_nh_cm2.log10()).abs()
            })
            .fold(0.0, f64::max)
    };
    let (coarse, fine) = (worst(2.0), worst(0.05));
    assert!(fine < 5e-4 && fine < coarse, "coarse {coarse} dex, fine {fine} dex");
}

/// Every kernel record of the hosted particle suites, stored as those bundles store it (twice the
/// volume-equivalent radius), with and without the data's own hydrogen fraction: a small map pixel
/// holds the column of the ray through its centre, and the whole map holds the hydrogen of the gas.
#[test]
fn a_map_pixel_and_a_ray_agree_to_a_hundredth_of_a_dex_on_particle_data() {
    let camera = ProjectionCamera { right: [0.0, 1.0, 0.0], up: [0.0, 0.0, 1.0], los: [1.0, 0.0, 0.0], view_label: "test" };
    let mut worst_cell_rule = 0.0_f64;
    for (k, (kernel, n_ngb)) in [
        (SmoothingKernel::CubicSpline, 32.0),
        (SmoothingKernel::CubicSpline, 64.0),
        (SmoothingKernel::WendlandC4, 120.0),
        (SmoothingKernel::QuinticSpline, 113.1),
        (SmoothingKernel::WendlandC2, 57.27),
    ]
    .into_iter()
    .enumerate()
    {
        let mut s = particles(1500, 30.0, kernel, 60 + k as u64);
        if k % 2 == 1 {
            let x_h: Vec<f32> = (0..s.len()).map(|i| 0.55 + 0.2 * (i % 7) as f32 / 6.0).collect();
            for (m, x) in s.mass_msun.iter_mut().zip(&x_h) {
                *m *= 0.76 / x; // same n_H and V, less hydrogen per unit mass
            }
            let none = vec![0.0; s.len()];
            s.element_abundances = Some(ElementAbundances {
                c_frac: none.clone(), n_frac: none.clone(), o_frac: none.clone(), ne_frac: none.clone(),
                mg_frac: none.clone(), si_frac: none.clone(), fe_frac: none, h_frac: x_h,
            });
        }
        for h in &mut s.hsml_kpc {
            *h = (2.0 * *h as f64 / 32f64.cbrt()) as f32;
        }
        s.meta.gas_kernel = Some(gas_kernel(kernel, KernelRadius::FromVolume, Some(n_ngb)));
        let index = SpatialIndex::build(&s);
        let request = |half_extent_kpc: f64, n_pix: usize| MapRequest {
            field: MapField::Cell(VolumeField::NH),
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera,
            half_extent_kpc,
            box_rvir: None,
            depth_kpc: None,
            n_pix,
            deposition: Deposition::Fast,
            model: Default::default(),
        };
        for q in 0..10 {
            let (y, z) = (-15.0 + 2.7 * q as f64, 9.0 - 1.9 * q as f64);
            let ray = index.cast_ray(&s, &along([-200.0, y, z], [1.0, 0.0, 0.0], 400.0)).total_nh_cm2.log10();
            let pixel = |support: SupportRule| {
                let opts = MapOpts { center_kpc: Some([0.0, y, z]), support, ..MapOpts::default() };
                render_field_map_opts(&s, &request(0.85, 17), &opts).unwrap().values[8 * 17 + 8] as f64
            };
            let d = pixel(SupportRule::Auto) - ray;
            assert!(d.abs() < 0.01, "{kernel:?} {n_ngb}: map minus ray {d} dex at ({y}, {z})");
            worst_cell_rule = worst_cell_rule.max((pixel(SupportRule::Cell) - ray).abs());
        }
        let req = request(90.0, 256);
        let map = render_field_map(&s, &req).unwrap();
        let panel = PanelGridRequest {
            panels: vec![PanelKind::Field { field: req.field, weight: req.weight, method: req.method }],
            camera, half_extent_kpc: 90.0, box_rvir: None, depth_kpc: None, resolution: 256,
            deposition: req.deposition, model: req.model,
        };
        let grid = render_panel_grid(&s, &panel).unwrap();
        let PanelGridItem::Field(panel) = &grid.panels[0] else { panic!("a field panel") };
        let apart = map.values.iter().zip(&panel.values).filter(|(a, _)| a.is_finite()).map(|(a, b)| (a - b).abs());
        assert!(apart.fold(0.0, f32::max) < 1e-3, "{kernel:?}: the panel grid uses the kernel of the map");
        let area = (180.0 * KPC_CM / 256.0).powi(2);
        let mapped: f64 = map.values.iter().filter(|v| v.is_finite()).map(|&v| 10f64.powf(v as f64) * area).sum();
        let gas: f64 = (0..s.len())
            .map(|i| s.nh_cm3[i] as f64 * s.meta.gas_kernel.as_ref().unwrap().radius_and_volume(&s, i).unwrap().1 * KPC_CM.powi(3))
            .sum();
        assert!(rel(mapped, gas) < 1e-4, "{kernel:?}: mapped over gas {}", mapped / gas);
    }
    assert!(worst_cell_rule > 0.1, "two cell radii must miss the ray on this data ({worst_cell_rule} dex)");
}

/// Mesh cells that store their hydrogen fraction: the mapped hydrogen is `X_H m / m_p`, not `0.76 m / m_p`.
#[test]
fn mesh_maps_use_the_stored_hydrogen_fraction() {
    let mut s = cloud(4000, 50.0, SimFormat::ArepoTng, 5);
    let field = |f: MapField| MapRequest {
        field: f,
        weight: MapWeight::Mass,
        method: MapMethod::Column,
        camera: ProjectionCamera::from_view_name(&s, "xy"),
        half_extent_kpc: 400.0,
        box_rvir: None,
        depth_kpc: None,
        n_pix: 128,
        deposition: Deposition::Fast,
        model: Default::default(),
    };
    let (nh, gas) = (field(MapField::Cell(VolumeField::NH)), field(MapField::GasMass { cgs: false }));
    let rho = MapRequest { method: MapMethod::MaxIp, ..field(MapField::Cell(VolumeField::Rho)) };
    let densest = |s: &GasSnapshot| render_field_map(s, &rho).unwrap().values.iter().copied().filter(|v| v.is_finite()).fold(f32::MIN, f32::max);
    let total = |s: &GasSnapshot, req: &MapRequest| -> f64 {
        render_field_map(s, req).unwrap().values.iter().filter(|v| v.is_finite()).map(|&v| 10f64.powf(v as f64)).sum()
    };
    let (nh_076, gas_076, rho_076) = (total(&s, &nh), total(&s, &gas), densest(&s));
    let none = vec![0.0; s.len()];
    s.element_abundances = Some(ElementAbundances {
        c_frac: none.clone(), n_frac: none.clone(), o_frac: none.clone(), ne_frac: none.clone(),
        mg_frac: none.clone(), si_frac: none.clone(), fe_frac: none, h_frac: vec![0.57; s.len()],
    });
    assert!(rel(total(&s, &nh) / nh_076, 0.75) < 1e-4, "hydrogen follows X_H");
    assert!(rel(total(&s, &gas), gas_076) < 1e-4, "gas mass is the cell mass whatever X_H is");
    let gain = 10f64.powf((densest(&s) - rho_076) as f64);
    assert!(rel(gain, 0.76 / 0.57) < 1e-4, "less hydrogen at the same n_H is denser gas: {gain}");
}

/// Stored radius without X_H, volume-equivalent radius and a strided load give one physical answer.
#[test]
fn radius_records_agree_where_they_describe_the_same_particles() {
    let stored = particles(3000, 50.0, SmoothingKernel::CubicSpline, 41);
    let mut from_volume = stored.clone();
    let mut by_number = stored.clone();
    for i in 0..stored.len() {
        // Twice the volume-equivalent radius, as the hosted bundles store it.
        from_volume.hsml_kpc[i] = (2.0 * stored.hsml_kpc[i] as f64 / 32f64.cbrt()) as f32;
        by_number.mass_msun[i] *= 1.11; // hydrogen-poor gas: 0.76 would overstate V
    }
    from_volume.meta.gas_kernel =
        Some(gas_kernel(SmoothingKernel::CubicSpline, KernelRadius::FromVolume, Some(32.0)));
    by_number.meta.gas_kernel = Some(gas_kernel(SmoothingKernel::CubicSpline, KernelRadius::Stored, Some(32.0)));
    // H at a floor, 20 percent above the 32-neighbour value: V stays that of the mass.
    let mut floored = stored.clone();
    floored.hsml_kpc[5] *= 1.2;
    floored.meta.gas_kernel = by_number.meta.gas_kernel.clone();
    let v_of = |s: &GasSnapshot| s.meta.gas_kernel.as_ref().unwrap().radius_and_volume(s, 5).unwrap().1;
    assert!(rel(v_of(&floored), v_of(&stored)) < 1e-4);
    let mut strided = stored.clone();
    assert!(strided.rescale_extensive(8.0));
    let g = strided.meta.gas_kernel.as_ref().unwrap();
    assert_eq!(g.sampling_factor, 8.0);
    let ((h, v), (h8, v8)) = (
        stored.meta.gas_kernel.as_ref().unwrap().radius_and_volume(&stored, 5).unwrap(),
        g.radius_and_volume(&strided, 5).unwrap(),
    );
    assert!(rel(h8, 2.0 * h) < 1e-6 && rel(v8, 8.0 * v) < 1e-6);
    let [a, b, c] = [&stored, &from_volume, &by_number].map(|s| {
        let index = SpatialIndex::build(s);
        rays(50.0, 10, 9).iter().map(|r| index.cast_ray(s, r).total_nh_cm2).collect::<Vec<_>>()
    });
    for i in 0..a.len() {
        assert!(rel(a[i], b[i]) < 1e-4 && rel(a[i], c[i]) < 1e-4, "{} {} {}", a[i], b[i], c[i]);
    }
}

#[test]
fn estimator_selection_and_its_reasons() {
    let s = particles(500, 50.0, SmoothingKernel::CubicSpline, 51);
    let index = SpatialIndex::build(&s);
    let spec = along([-60.0, 0.0, 0.0], [1.0, 0.0, 0.0], 120.0);
    let cast = |e| index.cast_ray_with_estimator(&s, &spec, HiModel::Snapshot, e);
    assert_eq!(cast(RayEstimator::Auto).estimator.id, "kernel_integral");
    assert_eq!(cast(RayEstimator::Kernel).estimator.reason, "requested");
    // The nearest-cell option is the old tracer, on particle data too.
    let mut plain = s.clone();
    plain.meta.gas_kernel = None;
    let old = SpatialIndex::build(&plain).cast_ray(&plain, &spec);
    let new = cast(RayEstimator::NearestCell);
    assert_eq!(digest([&old]), digest([&new]));
    assert_eq!(old.column_densities_cm2, new.column_densities_cm2);
    assert_ne!(old.total_nh_cm2, cast(RayEstimator::Auto).total_nh_cm2);

    let gas = s.meta.gas_kernel.as_ref();
    let mut unknown = gas.unwrap().clone();
    unknown.radius = KernelRadius::Unknown;
    unknown.source = "no neighbour number published".into();
    let auto = EstimatorRecord::select(RayEstimator::Auto, Some(&unknown), false).unwrap();
    assert_eq!(auto.id, "nearest_cell");
    assert!(auto.reason.contains("no neighbour number published"));
    assert!(EstimatorRecord::select(RayEstimator::Kernel, Some(&unknown), false).is_err());
    assert!(EstimatorRecord::select(RayEstimator::Kernel, None, false).is_err());
    assert!(EstimatorRecord::select(RayEstimator::Kernel, gas, true).is_err());
    let step = EstimatorRecord::select(RayEstimator::Auto, gas, true).unwrap();
    assert_eq!(step.id, "nearest_cell_fixed_step");
}

#[test]
fn the_kernel_record_survives_a_cgs1_round_trip() {
    let s = particles(200, 10.0, SmoothingKernel::WendlandC4, 61);
    let back = GasSnapshot::from_cgs1_bytes(&s.to_cgs1_bytes().unwrap(), "x".into()).unwrap();
    assert_eq!(back.meta.gas_kernel, s.meta.gas_kernel);
    let plain = cloud(200, 10.0, SimFormat::ArepoTng, 61);
    let bytes = plain.to_cgs1_bytes().unwrap();
    assert!(GasSnapshot::from_cgs1_bytes(&bytes, "x".into()).unwrap().meta.gas_kernel.is_none());
}

/// Cells `(lower corner, side)` of an octree: `m^3` root cells of side `dx` from `lo`, about a third
/// of them split, and a third of their children again.
fn octree(m: usize, dx: f64, lo: [f64; 3], seed: u64) -> Vec<([f64; 3], f64)> {
    let mut r = Lcg(seed);
    let mut todo: Vec<([f64; 3], f64, u32)> = (0..m * m * m)
        .map(|i| ([i % m, i / m % m, i / (m * m)], i))
        .map(|(k, _)| (std::array::from_fn(|a| lo[a] + k[a] as f64 * dx), dx, 0))
        .collect();
    let mut leaves = Vec::new();
    while let Some((c, side, level)) = todo.pop() {
        if level < 2 && r.range(0.0, 1.0) < 0.33 {
            let h = 0.5 * side;
            todo.extend((0..8).map(|k| ([c[0] + (k & 1) as f64 * h, c[1] + (k >> 1 & 1) as f64 * h, c[2] + (k >> 2) as f64 * h], h, level + 1)));
        } else {
            leaves.push((c, side));
        }
    }
    leaves
}

/// The cells as a reader stores them: f32 centres, size of the sphere of equal volume, and the record.
fn amr(cells: &[([f64; 3], f64)], lattice: Option<CellLattice>) -> GasSnapshot {
    let mut s = cloud(cells.len(), 10.0, SimFormat::Ramses, 5);
    assert_eq!(s.len(), cells.len());
    for (i, (c, side)) in cells.iter().enumerate() {
        s.x_kpc[i] = (c[0] + 0.5 * side) as f32;
        s.y_kpc[i] = (c[1] + 0.5 * side) as f32;
        s.z_kpc[i] = (c[2] + 0.5 * side) as f32;
        s.hsml_kpc[i] = (side * (6.0 / PI).cbrt()) as f32;
    }
    let mut g = gas_kernel(SmoothingKernel::Cube, KernelRadius::CellSphere, None);
    g.lattice = lattice;
    s.meta.gas_kernel = Some(g);
    s
}

/// Path length in every cell by testing each box on its own, images included.
fn chords(cells: &[([f64; 3], f64)], spec: &RaySpec, period: Option<f64>) -> Vec<f64> {
    let l = period.unwrap_or(0.0);
    let images: Vec<f64> = if period.is_some() { (-3..=3).map(|k| k as f64 * l).collect() } else { vec![0.0] };
    let mut out = vec![0.0; cells.len()];
    for (i, (c, side)) in cells.iter().enumerate() {
        for x in &images {
            for y in &images {
                for z in &images {
                    let (mut a, mut b) = (0.0_f64, spec.length_kpc);
                    for (k, sh) in [x, y, z].into_iter().enumerate() {
                        let (lo, o, d) = (c[k] + sh, spec.origin_kpc[k], spec.direction[k]);
                        if d == 0.0 {
                            if o < lo || o >= lo + side {
                                b = a;
                            }
                        } else {
                            let (t0, t1) = ((lo - o) / d, (lo + side - o) / d);
                            a = a.max(t0.min(t1));
                            b = b.min(t0.max(t1));
                        }
                    }
                    out[i] += (b - a).max(0.0);
                }
            }
        }
    }
    out
}

fn assert_chords(rc: &RayCastResult, want: &[f64], tol: f64, what: &str) {
    let mut got = vec![0.0; want.len()];
    rc.samples.iter().for_each(|c| got[c.cell_index] += c.dl_kpc);
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        assert!((g - w).abs() < tol, "{what}: cell {i} has {g}, not {w}");
    }
}

/// Every cell gets the chord through its own box, on random rays and on rays along faces, edges and
/// through corners. The box sits 40 Mpc from the origin of the file, so f32 centres alone are 2 pc off.
#[test]
fn grid_rays_cross_every_cell_at_its_own_box() {
    let (m, dx) = (6, 2.0);
    let half = 0.5 * m as f64 * dx;
    for off in [0.0, 40_000.0_f64] {
        let lo = [off - half; 3];
        let cells = octree(m, dx, lo, 17);
        let s = amr(&cells, Some(CellLattice::At { origin_kpc: lo, unit_kpc: dx }));
        let index = SpatialIndex::build(&s);
        let shifted = |o: [f64; 3], d, len| along(o.map(|v| v + off), d, len);
        let mut specs: Vec<RaySpec> = rays(half, 40, 23)
            .into_iter()
            .map(|mut r| {
                r.origin_kpc = r.origin_kpc.map(|v| v + off);
                r
            })
            .collect();
        let random = specs.len();
        specs.push(shifted([-9.0, 0.5, 0.5], [1.0, 0.0, 0.0], 18.0)); // edges of the finest cells
        specs.push(shifted([-9.0, 0.0, 0.7], [1.0, 0.0, 0.0], 18.0)); // a face
        specs.push(shifted([9.0, 0.0, 0.0], [-1.0, 0.0, 0.0], 18.0)); // an edge, backwards
        specs.push(shifted([-8.0, -8.0, 0.0], [1.0, 1.0, 0.0], 24.0)); // in a face, through edges
        specs.push(shifted([-8.0; 3], [1.0; 3], 30.0)); // corners
        specs.push(shifted([-6.0, -6.0, -6.0], [0.0, 0.0, 1.0], 12.0)); // an edge of the box
        let mut wrong = 0;
        for (k, spec) in specs.iter().enumerate() {
            let rc = index.cast_ray(&s, spec);
            assert_eq!(rc.estimator.id, "grid_cell_intersection");
            let want = chords(&cells, spec, None);
            // At a shared corner the direct sum rounds each box alone, hence the tolerance.
            assert_chords(&rc, &want, 1e-9 * (1.0 + off), &format!("offset {off}, ray {k}"));
            let inside: f64 = chords(&[(lo, 2.0 * half)], spec, None)[0];
            let sum: f64 = rc.samples.iter().map(|c| c.dl_kpc).sum();
            assert!((sum - inside).abs() < 1e-9 * (1.0 + off), "ray {k}: {sum} of {inside}");
            assert!((rc.multi_messenger.covered_path_kpc - sum).abs() < 1e-9);
            // Nearest centres give part of the path to the wrong cell: the error this replaces.
            let old = index.cast_ray_with_estimator(&s, spec, HiModel::Snapshot, RayEstimator::NearestCell);
            let mut by_cell = vec![0.0; cells.len()];
            old.samples.iter().for_each(|c| by_cell[c.cell_index] += c.dl_kpc);
            wrong += usize::from(k < random && by_cell.iter().zip(&want).any(|(a, b)| (a - b).abs() > 0.05));
        }
        assert!(wrong > random / 2, "{wrong} of {random}");
    }
}

/// A periodic box whose faces cut through cells, as a reader leaves it after recentring.
#[test]
fn periodic_grid_rays_wrap_through_cells_on_the_box_face() {
    let (m, dx) = (4, 2.0);
    let l = m as f64 * dx;
    let cells: Vec<_> = octree(m, dx, [0.3, -1.1, 0.0], 29)
        .into_iter()
        .map(|(c, side)| (c.map(|v| (v + 0.5 * side).rem_euclid(l) - 0.5 * side), side))
        .collect();
    let mut s = amr(&cells, Some(CellLattice::At { origin_kpc: [0.3, -1.1, 0.0], unit_kpc: dx }));
    s.meta.periodic = true;
    s.meta.box_size_kpc = l;
    let index = SpatialIndex::build(&s);
    for (k, mut spec) in rays(0.5 * l, 25, 31).into_iter().enumerate() {
        spec.origin_kpc = spec.origin_kpc.map(|v| v.rem_euclid(l));
        spec.length_kpc = 11.0;
        let rc = index.cast_ray_periodic(&s, &spec);
        assert_chords(&rc, &chords(&cells, &spec, Some(l)), 1e-6, &format!("ray {k}"));
        assert!((rc.multi_messenger.covered_path_kpc - 11.0).abs() < 1e-6);
    }
}

/// A missing cell is a gap, not its neighbours' path; where a parent was kept with its children the
/// children own the path; without a lattice a ray along a face still has one owner.
#[test]
fn grid_gaps_overlaps_and_rounded_faces() {
    let cells: Vec<([f64; 3], f64)> = (0..4).filter(|&k| k != 2).map(|k| ([k as f64, 0.0, 0.0], 1.0)).collect();
    let spec = along([-1.0, 0.4, 0.4], [1.0, 0.0, 0.0], 9.0);
    let cast = |cells: &[([f64; 3], f64)], lattice, spec: &RaySpec| {
        let s = amr(cells, lattice);
        SpatialIndex::build(&s).cast_ray(&s, spec)
    };
    let at = Some(CellLattice::At { origin_kpc: [0.0; 3], unit_kpc: 1.0 });
    let gap = cast(&cells, at, &spec);
    assert!((gap.multi_messenger.covered_path_kpc - 3.0).abs() < 1e-12 && gap.samples.len() == 3);

    let mut both = vec![([0.0; 3], 1.0)];
    both.extend((0..2).map(|k| ([0.25 + 0.25 * k as f64, 0.25, 0.25], 0.25)));
    let own = cast(&both, at, &spec);
    assert_chords(&own, &[0.5, 0.25, 0.25], 1e-12, "overlap");
    assert!((own.multi_messenger.covered_path_kpc - 1.0).abs() < 1e-12);

    // Sides of a third: no f32 centre or size is exact.
    let side = 1.0 / 3.0;
    let slab: Vec<_> = (0..6 * 36).map(|i| ([i % 6, i / 6 % 6, i / 36].map(|k| (k as f64 - 3.0) * side), side)).collect();
    for lattice in [None, Some(CellLattice::CentredBox)] {
        let mut s = amr(&slab, lattice);
        s.meta.box_size_kpc = 2.0;
        let rc = SpatialIndex::build(&s).cast_ray(&s, &along([-3.0, 0.0, 0.0], [1.0, 0.0, 0.0], 6.0));
        assert!((rc.multi_messenger.covered_path_kpc - 2.0).abs() < 5e-6, "{}", rc.multi_messenger.covered_path_kpc);
        assert!(rc.samples.iter().all(|c| (c.dl_kpc - side).abs() < 5e-6) && rc.samples.len() == 6);
    }
}

/// On a uniform grid nearest centre and own box are the same cell. Only the ends differ: the nearest-cell
/// path runs on past the outer faces, to the padded support of the data.
#[test]
fn uniform_grids_agree_with_nearest_cells_between_the_outer_faces() {
    let (m, dx) = (12, 1.5);
    let mut s = grid(m, dx);
    let mut g = gas_kernel(SmoothingKernel::Cube, KernelRadius::CellSide, None);
    g.lattice = Some(CellLattice::CentredBox);
    s.meta.gas_kernel = Some(g);
    let index = SpatialIndex::build(&s);
    let mut inner = rays(0.2 * m as f64 * dx, 30, 37);
    inner.iter_mut().for_each(|r| {
        r.origin_kpc = r.origin_kpc.map(|v| v.clamp(-4.0, 4.0));
        r.length_kpc = 4.5;
    });
    for spec in &inner {
        let new = index.cast_ray(&s, spec);
        let old = index.cast_ray_with_estimator(&s, spec, HiModel::Snapshot, RayEstimator::NearestCell);
        assert!(rel(new.total_nh_cm2, old.total_nh_cm2) < 1e-6, "{} {}", new.total_nh_cm2, old.total_nh_cm2);
    }
    let through = along([-20.0, 0.4, 0.4], [1.0, 0.0, 0.0], 40.0);
    let new = index.cast_ray(&s, &through).multi_messenger.covered_path_kpc;
    let old = index.cast_ray_with_estimator(&s, &through, HiModel::Snapshot, RayEstimator::NearestCell);
    assert!((new - m as f64 * dx).abs() < 1e-9 && old.multi_messenger.covered_path_kpc > new + 0.5);
}

#[test]
fn grid_records_that_cannot_give_boxes_use_the_nearest_cell_and_say_why() {
    let mut s = amr(&octree(3, 1.0, [0.0; 3], 3), Some(CellLattice::At { origin_kpc: [0.0; 3], unit_kpc: 1.0 }));
    let back = GasSnapshot::from_cgs1_bytes(&s.to_cgs1_bytes().unwrap(), "x".into()).unwrap();
    assert_eq!(back.meta.gas_kernel, s.meta.gas_kernel);
    let g = s.meta.gas_kernel.clone().unwrap();
    assert!(g.is_grid() && !g.is_usable());
    let kernel = EstimatorRecord::select(RayEstimator::Kernel, Some(&g), false).unwrap_err();
    assert!(kernel.contains("grid cells"), "{kernel}");
    let mut unknown = g.clone();
    unknown.radius = KernelRadius::Unknown;
    unknown.source = "the sides of a cell differ in length".into();
    let r = EstimatorRecord::select(RayEstimator::Auto, Some(&unknown), false).unwrap();
    assert!(r.id == "nearest_cell" && r.reason.contains("differ in length"), "{}", r.reason);
    // One cell in eight: boxes would leave most of the ray empty.
    assert!(s.rescale_extensive(8.0));
    let rc = SpatialIndex::build(&s).cast_ray(&s, &along([-1.0, 1.4, 1.4], [1.0, 0.0, 0.0], 5.0));
    assert!(rc.estimator.id == "nearest_cell" && rc.estimator.reason.contains("8.000"), "{}", rc.estimator.reason);
}

/// Recentring moves the cells but not the lattice of their record: the stored centres then decide.
#[test]
fn a_stale_lattice_does_not_move_the_boxes() {
    let (m, dx) = (6, 2.0);
    let shift = [0.37, -0.81, 0.23];
    let cells = octree(m, dx, shift.map(|v| v - 6.0), 41);
    let s = amr(&cells, Some(CellLattice::At { origin_kpc: [-6.0; 3], unit_kpc: dx }));
    let index = SpatialIndex::build(&s);
    for (k, spec) in rays(6.0, 40, 43).iter().enumerate() {
        assert_chords(&index.cast_ray(&s, spec), &chords(&cells, spec, None), 2e-5, &format!("ray {k}"));
    }
}
