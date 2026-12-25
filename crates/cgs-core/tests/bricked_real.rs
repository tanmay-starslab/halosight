//! Bricked result == full-bundle result on real cells.
//!
//! Set `CGS_BRICKED_REAL` to one or more CGS1 files separated by `:` (skipped when unset).
//! For each file: pack it, then trace random sightlines through the full snapshot and through
//! the certified corridor, and require identical segment lists and ion densities.

use cgs_core::kernel_ray::RayEstimator;
use cgs_core::bricked::{write_pack, BrickedPack, DATA_FILE, INDEX_FILE, META_FILE};
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::HiModel;
use cgs_core::GasSnapshot;
use std::sync::Arc;
use std::time::Instant;

#[test]
fn bricked_equals_full_on_real_objects() {
    let Ok(files) = std::env::var("CGS_BRICKED_REAL") else {
        eprintln!("CGS_BRICKED_REAL unset: skipped");
        return;
    };
    for path in files.split(':').filter(|p| !p.is_empty()) {
        let full = GasSnapshot::load_cgs1_file(std::path::Path::new(path)).unwrap();
        let full_index = SpatialIndex::build(&full);
        let dir = std::env::temp_dir().join(format!("cgsb_real_{}_{}", std::process::id(), full.len()));
        let t = Instant::now();
        let bc: usize = std::env::var("CGS_BRICK_CELLS").ok().and_then(|v| v.parse().ok()).unwrap_or(cgs_core::bricked::DEFAULT_BRICK_CELLS);
        // the pack keeps the cells as stored; reading it applies the cold-phase rule
        write_pack(&GasSnapshot::load_cgs1_file_as_stored(std::path::Path::new(path)).unwrap(), &dir, bc).unwrap();
        eprintln!("{path}: {} cells packed in {:.1}s", full.len(), t.elapsed().as_secs_f64());
        let pack = BrickedPack::parse(
            &std::fs::read(dir.join(META_FILE)).unwrap(),
            &std::fs::read(dir.join(INDEX_FILE)).unwrap(),
        )
        .unwrap();
        let data = std::fs::read(dir.join(DATA_FILE)).unwrap();
        let c = pack.meta.support.center_kpc;
        let mut s = 987654321u64;
        let mut rnd = move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (s >> 11) as f64 / (1u64 << 53) as f64
        };
        let (mut worst_dl, mut worst_n, mut frac_bytes, mut nrays) = (0.0f64, 0.0f64, 0.0f64, 0);
        let total_bytes = data.len() as f64;
        for _ in 0..40 {
            // random chord through the 400 kpc sphere: impact b <= 300, random direction
            let (u, v, w) = (rnd() * 2.0 - 1.0, rnd() * std::f64::consts::TAU, rnd());
            let sq = (1.0 - u * u).sqrt();
            let d = [sq * v.cos(), sq * v.sin(), u];
            let t0 = [d[1], -d[0], 0.0];
            let tn = (t0[0] * t0[0] + t0[1] * t0[1]).sqrt().max(1e-9);
            let b = 300.0 * w;
            let o = [
                c[0] - 400.0 * d[0] + b * t0[0] / tn,
                c[1] - 400.0 * d[1] + b * t0[1] / tn,
                c[2] - 400.0 * d[2],
            ];
            let spec = RaySpec {
                origin_kpc: o,
                direction: d,
                length_kpc: 800.0,
                step_kpc: None,
                num_samples: Some(256),
                redshift: Some(full.meta.redshift),
                hubble_flow: false,
            };
            let want = full_index.cast_ray_with_hi_model(&full, &spec, HiModel::Snapshot);
            let mut fetch = |ids: &[usize]| -> Result<cgs_core::bricked::Fetched, String> {
                Ok(ids
                    .iter()
                    .map(|&i| {
                        let (a, b) = pack.span(i);
                        (i, Arc::new(data[a as usize..b as usize].to_vec()))
                    })
                    .collect())
            };
            let r = pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut fetch).unwrap();
            let got = r.index.cast_ray_with_hi_model(&r.snapshot, &spec, HiModel::Snapshot);
            assert_eq!(want.samples.len(), got.samples.len(), "segment count, ray {nrays}");
            for (w, g) in want.samples.iter().zip(&got.samples) {
                let pw = [full.x_kpc[w.cell_index], full.y_kpc[w.cell_index], full.z_kpc[w.cell_index]];
                let pg = [r.snapshot.x_kpc[g.cell_index], r.snapshot.y_kpc[g.cell_index], r.snapshot.z_kpc[g.cell_index]];
                assert_eq!(pw, pg, "cell seed differs");
                assert_eq!(w.ion_densities, g.ion_densities);
                assert_eq!(w.v_los_kms, g.v_los_kms);
                worst_dl = worst_dl.max((w.dl_kpc - g.dl_kpc).abs());
                assert!((w.s_kpc - g.s_kpc).abs() < 1e-9 && (w.dl_kpc - g.dl_kpc).abs() < 1e-9, "segment geometry");
            }
            for i in 0..want.column_densities_cm2.len() {
                let (a, b) = (want.column_densities_cm2[i], got.column_densities_cm2[i]);
                if a > 0.0 {
                    worst_n = worst_n.max(((a - b) / a).abs());
                }
            }
            assert!(((want.total_nh_cm2 - got.total_nh_cm2) / want.total_nh_cm2.max(1e-300)).abs() < 1e-12, "total NH");
            assert!(worst_n < 1e-12, "column density relative difference {worst_n:e}");
            frac_bytes += r.bytes as f64 / total_bytes;
            nrays += 1;
        }
        eprintln!(
            "{path}: {nrays} rays identical; max |dl diff| {worst_dl:e} kpc, max column rel diff {worst_n:e}; \
             mean fraction of file read {:.4}",
            frac_bytes / nrays as f64
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
