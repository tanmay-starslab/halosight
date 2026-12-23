//! Both sightline estimators on real particle snapshots: cost per ray, mass conservation and
//! convergence with particle subsampling. Set `CGS_KERNEL_REAL` to `:`-separated CGS1 files that
//! carry a kernel record and `CGS_KERNEL_OUT` to the JSON file to write (run in release).

use cgs_core::kernel_ray::RayEstimator;
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::{GasSnapshot, HiModel};
use rayon::prelude::*;
use serde_json::json;
use std::time::Instant;

const KPC_CM: f64 = 3.085677581491367e21;

fn spec(origin: [f64; 3], direction: [f64; 3], length_kpc: f64) -> RaySpec {
    RaySpec {
        origin_kpc: origin,
        direction,
        length_kpc,
        step_kpc: None,
        num_samples: None,
        redshift: None,
        hubble_flow: false,
    }
}

fn quantiles(mut v: Vec<f64>) -> serde_json::Value {
    v.retain(|x| x.is_finite());
    v.sort_by(f64::total_cmp);
    let q = |p: f64| v.get(((v.len() - 1) as f64 * p).round() as usize).copied();
    json!({"n": v.len(), "p16": q(0.16), "median": q(0.5), "p84": q(0.84)})
}

/// Every `k`-th particle with masses scaled up, as a budgeted load keeps them.
fn strided(s: &GasSnapshot, k: usize) -> GasSnapshot {
    let mut out = s.clone();
    let columns = [
        &mut out.x_kpc, &mut out.y_kpc, &mut out.z_kpc, &mut out.vx_kms, &mut out.vy_kms, &mut out.vz_kms,
        &mut out.nh_cm3, &mut out.temp_k, &mut out.metallicity_zsun, &mut out.hsml_kpc, &mut out.mass_msun,
        &mut out.x_hi, &mut out.bx_ug, &mut out.by_ug, &mut out.bz_ug, &mut out.ne_cm3, &mut out.sfr_msun_yr,
        &mut out.dust_msun,
    ];
    for c in columns {
        *c = c.iter().copied().step_by(k).collect();
    }
    if let Some(e) = &mut out.element_abundances {
        for c in [
            &mut e.c_frac, &mut e.n_frac, &mut e.o_frac, &mut e.ne_frac, &mut e.mg_frac, &mut e.si_frac,
            &mut e.fe_frac, &mut e.h_frac,
        ] {
            *c = c.iter().copied().step_by(k).collect();
        }
    }
    out.eeos_hi = None;
    out.meta.num_cells = out.x_kpc.len();
    out.rescale_extensive(k as f64);
    out
}

#[test]
fn both_estimators_on_real_particles() {
    let Ok(files) = std::env::var("CGS_KERNEL_REAL") else {
        eprintln!("CGS_KERNEL_REAL unset: skipped");
        return;
    };
    let mut report = serde_json::Map::new();
    for path in files.split(':').filter(|p| !p.is_empty()) {
        let mut s = GasSnapshot::load_cgs1_file(std::path::Path::new(path)).unwrap();
        s.stars = None;
        s.black_holes = None;
        let gas = s.meta.gas_kernel.clone().expect("a kernel record");
        let t = Instant::now();
        let index = SpatialIndex::build(&s);
        let with_kernel_s = t.elapsed().as_secs_f64();
        let mut plain = s.clone();
        plain.meta.gas_kernel = None;
        let t = Instant::now();
        drop(SpatialIndex::build(&plain));
        let without_s = t.elapsed().as_secs_f64();
        drop(plain);

        // Rays along x through the inner half of the particles.
        let quantile = |c: &[f32], p: f64| {
            let mut v = c.to_vec();
            v.sort_by(f32::total_cmp);
            v[((v.len() - 1) as f64 * p) as usize] as f64
        };
        let (y0, y1) = (quantile(&s.y_kpc, 0.25), quantile(&s.y_kpc, 0.75));
        let (z0, z1) = (quantile(&s.z_kpc, 0.25), quantile(&s.z_kpc, 0.75));
        let reach = 2.0 * s.x_kpc.iter().fold(0.0_f32, |m, v| m.max(v.abs())) as f64;
        // R2 low-discrepancy points (Roberts 2018).
        let at = |k: usize| {
            let u = [(0.5 + 0.7548776662466927 * k as f64).fract(), (0.5 + 0.5698402909980532 * k as f64).fract()];
            spec([-reach, y0 + u[0] * (y1 - y0), z0 + u[1] * (z1 - z0)], [1.0, 0.0, 0.0], 2.0 * reach)
        };
        let columns = |i: &SpatialIndex, s: &GasSnapshot, e: RayEstimator| -> Vec<f64> {
            (0..200)
                .into_par_iter()
                .map(|k| i.cast_ray_with_estimator(s, &at(k), HiModel::Snapshot, e).total_nh_cm2)
                .collect()
        };
        let one_thread = rayon::ThreadPoolBuilder::new().num_threads(1).build().unwrap();
        let mut cost = serde_json::Map::new();
        for e in [RayEstimator::NearestCell, RayEstimator::Kernel] {
            let (ms, n): (Vec<f64>, Vec<f64>) = one_thread.install(|| {
                (0..100)
                    .map(|k| {
                        let t = Instant::now();
                        let rc = index.cast_ray_with_estimator(&s, &at(k), HiModel::Snapshot, e);
                        (t.elapsed().as_secs_f64() * 1e3, rc.samples.len() as f64)
                    })
                    .unzip()
            });
            cost.insert(e.canonical_name().into(), json!({"ms_per_ray_one_thread": quantiles(ms), "path_elements": quantiles(n)}));
        }

        // Conservation: rays on a square grid that contains every support sphere.
        let to_h = gas.radius_per_hsml();
        let half = |c: &[f32]| c.iter().zip(&s.hsml_kpc).fold(0.0_f64, |m, (p, h)| m.max(p.abs() as f64 + *h as f64 * to_h));
        let (hy, hz) = (half(&s.y_kpc), half(&s.z_kpc));
        let n = 1200usize;
        let total = |e: RayEstimator| -> f64 {
            (0..n * n)
                .into_par_iter()
                .map(|k| {
                    let y = ((k % n) as f64 + 0.5) / n as f64 * 2.0 * hy - hy;
                    let z = ((k / n) as f64 + 0.5) / n as f64 * 2.0 * hz - hz;
                    let ray = spec([-2.0 * reach, y, z], [1.0, 0.0, 0.0], 4.0 * reach);
                    index.cast_ray_with_estimator(&s, &ray, HiModel::Snapshot, e).total_nh_cm2
                })
                .sum::<f64>()
                * (4.0 * hy * hz / (n * n) as f64)
        };
        let hydrogen: f64 = (0..s.len())
            .filter_map(|i| gas.radius_and_volume(&s, i).map(|(_, v)| s.nh_cm3[i] as f64 * v * KPC_CM))
            .sum();
        let conservation = (s.len() < 1_000_000).then(|| {
            json!({"grid": n, "ray_spacing_kpc": 2.0 * hy / n as f64,
                   "kernel_over_mass": total(RayEstimator::Kernel) / hydrogen,
                   "nearest_over_mass": total(RayEstimator::NearestCell) / hydrogen})
        });

        let full = [RayEstimator::Kernel, RayEstimator::NearestCell].map(|e| (e, columns(&index, &s, e)));
        let mut convergence = Vec::new();
        for k in [2, 4, 8, 16, 32] {
            let sub = strided(&s, k);
            let sub_index = SpatialIndex::build(&sub);
            let mut row = json!({"one_in": k});
            for (e, want) in &full {
                let got = columns(&sub_index, &sub, *e);
                let ratio = got.iter().zip(want).filter(|(_, w)| **w > 0.0).map(|(g, w)| g / w).collect();
                row[e.canonical_name()] = quantiles(ratio);
            }
            convergence.push(row);
        }
        let name = std::path::Path::new(path).file_name().unwrap().to_string_lossy().into_owned();
        let entry = json!({"particles": s.len(), "gas_kernel": gas,
            "index_build_s": {"cells_only": without_s, "with_kernel_tree": with_kernel_s, "threads": rayon::current_num_threads()},
            "cost": cost, "conservation": conservation, "subsampling_over_full": convergence});
        eprintln!("{name}: {entry:#}");
        report.insert(name, entry);
    }
    if let Ok(out) = std::env::var("CGS_KERNEL_OUT") {
        std::fs::write(out, serde_json::to_string_pretty(&report).unwrap() + "\n").unwrap();
    }
}
