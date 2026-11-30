//! Galaxy frame solver for natively imported snapshots: shrinking-sphere centre, systemic
//! velocity and angular-momentum disk basis, written back into [`SnapshotMeta`] so face-on,
//! edge-on, closest-approach and survey code all see the galaxy frame.

use crate::snapshot::GasSnapshot;
use crate::survey::build_orthonormal_frame;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Which particles define the galaxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FrameTracer {
    /// Star particles (falls back to cold gas when the snapshot has no stellar masses).
    Stars,
    /// Star-forming-density gas, n_H > 0.1 cm^-3 (falls back to all gas when too sparse).
    #[default]
    ColdGas,
    /// All gas cells.
    All,
}

#[derive(Debug, Clone, Default)]
pub struct FrameOpts {
    /// Starting centre [kpc]; mass-weighted centroid of the tracer when `None`.
    pub center_kpc: Option<[f64; 3]>,
    /// Starting shrinking-sphere radius [kpc]; half the tracer extent when `None`.
    pub radius_kpc: Option<f64>,
    pub tracer: FrameTracer,
}

#[derive(Debug, Clone, Serialize)]
pub struct GalaxyFrame {
    pub center_kpc: [f64; 3],
    pub vsys_kms: [f64; 3],
    pub xhat: [f64; 3],
    pub yhat: [f64; 3],
    pub lhat: [f64; 3],
    /// Angle between `lhat` and the simulation z axis [deg].
    pub inclination_deg: f64,
    pub tracer: FrameTracer,
    pub n_tracer: usize,
}

/// Stop shrinking below this many tracers or this radius (Power et al. 2003, MNRAS 338, 14).
const MIN_TRACERS: usize = 1000;
const MIN_RADIUS_KPC: f64 = 1.0;
const SHRINK: f64 = 0.975;
/// Aperture for systemic velocity and angular momentum [kpc].
const KIN_RADIUS_KPC: f64 = 10.0;
const KIN_MAX_RADIUS_KPC: f64 = 30.0;
const COLD_NH_CM3: f32 = 0.1;

struct Tracers {
    pos: Vec<[f64; 3]>,
    vel: Vec<[f64; 3]>,
    mass: Vec<f64>,
}

// shortcut: f64 tracer copies plus the index list peak at ~2x the tracer arrays on top of the
// snapshot (and the server clones the snapshot once); stream over f32 if 1e8-cell imports OOM.
fn gather(snap: &GasSnapshot, tracer: FrameTracer) -> (Tracers, FrameTracer) {
    if tracer == FrameTracer::Stars {
        if let Some(s) = snap.stars.as_ref() {
            let n = s.len();
            if n > 0
                && [
                    &s.y_kpc,
                    &s.z_kpc,
                    &s.mass_msun,
                    &s.vx_kms,
                    &s.vy_kms,
                    &s.vz_kms,
                ]
                .iter()
                .all(|v| v.len() == n)
            {
                let t = Tracers {
                    pos: (0..n)
                        .map(|i| [s.x_kpc[i] as f64, s.y_kpc[i] as f64, s.z_kpc[i] as f64])
                        .collect(),
                    vel: (0..n)
                        .map(|i| [s.vx_kms[i] as f64, s.vy_kms[i] as f64, s.vz_kms[i] as f64])
                        .collect(),
                    mass: s.mass_msun.iter().map(|&m| m as f64).collect(),
                };
                return (t, FrameTracer::Stars);
            }
        }
    }
    let gas = |keep: &dyn Fn(usize) -> bool| -> Vec<usize> {
        (0..snap.len()).filter(|&i| keep(i)).collect()
    };
    let mut used = if tracer == FrameTracer::All {
        FrameTracer::All
    } else {
        FrameTracer::ColdGas
    };
    let mut idx = if used == FrameTracer::ColdGas {
        gas(&|i| snap.nh_cm3[i] > COLD_NH_CM3)
    } else {
        Vec::new()
    };
    if idx.len() < MIN_TRACERS {
        used = FrameTracer::All;
        idx = gas(&|_| true);
    }
    let t = Tracers {
        pos: idx
            .iter()
            .map(|&i| {
                [
                    snap.x_kpc[i] as f64,
                    snap.y_kpc[i] as f64,
                    snap.z_kpc[i] as f64,
                ]
            })
            .collect(),
        vel: idx
            .iter()
            .map(|&i| {
                [
                    snap.vx_kms[i] as f64,
                    snap.vy_kms[i] as f64,
                    snap.vz_kms[i] as f64,
                ]
            })
            .collect(),
        mass: idx.iter().map(|&i| snap.mass_msun[i] as f64).collect(),
    };
    (t, used)
}

fn finite_mass(m: f64) -> f64 {
    if m.is_finite() && m > 0.0 {
        m
    } else {
        0.0
    }
}

/// Mass-weighted mean of `vals` over tracer indices `idx`; `None` when total mass is zero.
fn weighted_mean(idx: &[usize], vals: &[[f64; 3]], mass: &[f64]) -> Option<[f64; 3]> {
    let (w, s) = idx
        .par_iter()
        .map(|&i| {
            let m = finite_mass(mass[i]);
            let v = vals[i];
            if v.iter().all(|x| x.is_finite()) {
                (m, [m * v[0], m * v[1], m * v[2]])
            } else {
                (0.0, [0.0; 3])
            }
        })
        .reduce(
            || (0.0, [0.0; 3]),
            |a, b| {
                (
                    a.0 + b.0,
                    [a.1[0] + b.1[0], a.1[1] + b.1[1], a.1[2] + b.1[2]],
                )
            },
        );
    (w > 0.0).then(|| [s[0] / w, s[1] / w, s[2] / w])
}

fn within(idx: &[usize], pos: &[[f64; 3]], c: [f64; 3], r: f64) -> Vec<usize> {
    let r2 = r * r;
    idx.par_iter()
        .copied()
        .filter(|&i| {
            let p = pos[i];
            (p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2) + (p[2] - c[2]).powi(2) <= r2
        })
        .collect()
}

/// Solve the galaxy centre, systemic velocity and disk basis without modifying the snapshot.
pub fn solve_galaxy_frame(snap: &GasSnapshot, opts: &FrameOpts) -> Option<GalaxyFrame> {
    let (t, used) = gather(snap, opts.tracer);
    let all: Vec<usize> = (0..t.pos.len()).collect();
    let mut c = match opts.center_kpc.filter(|c| c.iter().all(|v| v.is_finite())) {
        Some(c) => c,
        None => weighted_mean(&all, &t.pos, &t.mass)?,
    };
    let mut r = match opts.radius_kpc.filter(|r| r.is_finite() && *r > 0.0) {
        Some(r) => r,
        None => {
            all.par_iter()
                .map(|&i| {
                    let p = t.pos[i];
                    let d2 = (p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2) + (p[2] - c[2]).powi(2);
                    if d2.is_finite() {
                        d2
                    } else {
                        0.0
                    }
                })
                .reduce(|| 0.0, f64::max)
                .sqrt()
                * 0.5
        }
    };
    // Shrinking sphere: recompute the centroid inside r, shrink r by 2.5%, keep only members.
    let mut members = within(&all, &t.pos, c, r);
    while members.len() >= MIN_TRACERS && r > MIN_RADIUS_KPC {
        match weighted_mean(&members, &t.pos, &t.mass) {
            Some(nc) => c = nc,
            None => break,
        }
        r *= SHRINK;
        members = within(&members, &t.pos, c, r);
    }

    // Cap the aperture so an early stop (sparse tracers) does not average over the whole box.
    let kin = within(&all, &t.pos, c, r.clamp(KIN_RADIUS_KPC, KIN_MAX_RADIUS_KPC));
    let vsys = weighted_mean(&kin, &t.vel, &t.mass).unwrap_or([0.0; 3]);
    let l = kin
        .par_iter()
        .map(|&i| {
            let m = finite_mass(t.mass[i]);
            let d = [t.pos[i][0] - c[0], t.pos[i][1] - c[1], t.pos[i][2] - c[2]];
            let v = [
                t.vel[i][0] - vsys[0],
                t.vel[i][1] - vsys[1],
                t.vel[i][2] - vsys[2],
            ];
            let j = [
                d[1] * v[2] - d[2] * v[1],
                d[2] * v[0] - d[0] * v[2],
                d[0] * v[1] - d[1] * v[0],
            ];
            if j.iter().all(|x| x.is_finite()) {
                [m * j[0], m * j[1], m * j[2]]
            } else {
                [0.0; 3]
            }
        })
        .reduce(|| [0.0; 3], |a, b| [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
    // Keep the old major axis as the hint so a re-solve does not spin the face-on image.
    let [xhat, yhat, lhat] = build_orthonormal_frame(l, Some(snap.meta.xhat));
    Some(GalaxyFrame {
        center_kpc: c,
        vsys_kms: vsys,
        xhat,
        yhat,
        lhat,
        inclination_deg: lhat[2].clamp(-1.0, 1.0).acos().to_degrees(),
        tracer: used,
        n_tracer: members.len(),
    })
}

impl GasSnapshot {
    /// Move gas, star and black-hole positions so the galaxy centre is the origin, move their
    /// velocities to the galaxy rest frame and write the disk basis into the metadata.
    /// shortcut: no periodic wrap, so a galaxy straddling the box edge is split; wrap first if
    /// native imports of full periodic boxes need it.
    pub fn apply_frame(&mut self, f: &GalaxyFrame) {
        self.meta.center_kpc = [0.0; 3];
        self.meta.xhat = f.xhat;
        self.meta.yhat = f.yhat;
        self.meta.lhat = f.lhat;
        // Subtract in f64 so a ~1e4 kpc box coordinate keeps its f32 precision near the origin.
        let shift = |by: [f64; 3], x: &mut [f32], y: &mut [f32], z: &mut [f32]| {
            for (a, o) in [(x, by[0]), (y, by[1]), (z, by[2])] {
                a.par_iter_mut().for_each(|v| *v = (*v as f64 - o) as f32);
            }
        };
        let (c, v) = (f.center_kpc, f.vsys_kms);
        shift(c, &mut self.x_kpc, &mut self.y_kpc, &mut self.z_kpc);
        shift(v, &mut self.vx_kms, &mut self.vy_kms, &mut self.vz_kms);
        if let Some(s) = self.stars.as_mut() {
            shift(c, &mut s.x_kpc, &mut s.y_kpc, &mut s.z_kpc);
            shift(v, &mut s.vx_kms, &mut s.vy_kms, &mut s.vz_kms);
        }
        if let Some(b) = self.black_holes.as_mut() {
            shift(c, &mut b.x_kpc, &mut b.y_kpc, &mut b.z_kpc);
            shift(v, &mut b.vx_kms, &mut b.vy_kms, &mut b.vz_kms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tilted, offset, moving exponential disk inside a diffuse uniform halo.
    fn tilted_disk(center: [f64; 3], lhat: [f64; 3], vsys: [f64; 3]) -> GasSnapshot {
        let n_disk = 20_000;
        let n_halo = 20_000;
        let mut s = GasSnapshot::load_preset("demo-cgm", Some(n_disk + n_halo)).unwrap();
        assert_eq!(s.len(), n_disk + n_halo);
        let [e1, e2, l] = build_orthonormal_frame(lhat, None);
        let mut rng = 0x2545_f491_4f6c_dd1du64;
        let mut u = move || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            (rng >> 11) as f64 / (1u64 << 53) as f64
        };
        for i in 0..s.len() {
            let (p, v, m, nh) = if i < n_disk {
                let rad = -3.0 * (1.0 - u()).ln();
                let phi = std::f64::consts::TAU * u();
                let h = 0.3 * (u() - 0.5);
                let (cp, sp) = (phi.cos(), phi.sin());
                let p: [f64; 3] =
                    std::array::from_fn(|k| rad * (cp * e1[k] + sp * e2[k]) + h * l[k]);
                let v: [f64; 3] = std::array::from_fn(|k| 200.0 * (-sp * e1[k] + cp * e2[k]));
                (p, v, 1.0e5, 1.0)
            } else {
                // Halo offset from the disk so the plain centroid is wrong by ~30 kpc.
                let p: [f64; 3] =
                    std::array::from_fn(|k| 400.0 * (u() - 0.5) + if k == 0 { 60.0 } else { 0.0 });
                let v: [f64; 3] = std::array::from_fn(|_| 100.0 * (u() - 0.5));
                (p, v, 1.0e5, 1.0e-4)
            };
            s.x_kpc[i] = (p[0] + center[0]) as f32;
            s.y_kpc[i] = (p[1] + center[1]) as f32;
            s.z_kpc[i] = (p[2] + center[2]) as f32;
            s.vx_kms[i] = (v[0] + vsys[0]) as f32;
            s.vy_kms[i] = (v[1] + vsys[1]) as f32;
            s.vz_kms[i] = (v[2] + vsys[2]) as f32;
            s.mass_msun[i] = m as f32;
            s.nh_cm3[i] = nh as f32;
        }
        s.stars = None;
        s.black_holes = None;
        s
    }

    #[test]
    fn recovers_offset_tilted_disk_frame() {
        let c0 = [37.0, -12.0, 81.0];
        let l0 = {
            let (th, ph) = (55f64.to_radians(), 30f64.to_radians());
            [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()]
        };
        let v0 = [150.0, -80.0, 40.0];
        for tracer in [FrameTracer::ColdGas, FrameTracer::All] {
            let s = tilted_disk(c0, l0, v0);
            let f = solve_galaxy_frame(
                &s,
                &FrameOpts {
                    tracer,
                    ..Default::default()
                },
            )
            .unwrap();
            let dc = ((0..3)
                .map(|k| (f.center_kpc[k] - c0[k]).powi(2))
                .sum::<f64>())
            .sqrt();
            assert!(dc < 0.1, "{tracer:?}: centre off by {dc} kpc");
            let ang = (0..3)
                .map(|k| f.lhat[k] * l0[k])
                .sum::<f64>()
                .clamp(-1.0, 1.0)
                .acos()
                .to_degrees();
            assert!(ang < 1.0, "{tracer:?}: lhat off by {ang} deg");
            assert!((f.inclination_deg - 55.0).abs() < 1.0);
            let dv = ((0..3).map(|k| (f.vsys_kms[k] - v0[k]).powi(2)).sum::<f64>()).sqrt();
            assert!(dv < 5.0, "{tracer:?}: vsys off by {dv} km/s");
        }
    }

    #[test]
    fn apply_frame_sets_meta_and_rest_frame() {
        let c0 = [5.0, 5.0, 5.0];
        let l0 = [1.0, 0.0, 0.0];
        let v0 = [300.0, 0.0, 0.0];
        let mut s = tilted_disk(c0, l0, v0);
        let f = solve_galaxy_frame(&s, &FrameOpts::default()).unwrap();
        assert_eq!(f.tracer, FrameTracer::ColdGas);
        s.apply_frame(&f);
        assert_eq!(s.meta.center_kpc, [0.0; 3]);
        assert_eq!(s.meta.lhat, f.lhat);
        let again = solve_galaxy_frame(&s, &FrameOpts::default()).unwrap();
        assert!(
            again.center_kpc.iter().all(|c| c.abs() < 0.05),
            "solved centre not at origin: {:?}",
            again.center_kpc
        );
        assert!(
            again.vsys_kms.iter().all(|v| v.abs() < 1.0),
            "{:?}",
            again.vsys_kms
        );
        assert!(
            (again.xhat[0] * f.xhat[0] + again.xhat[1] * f.xhat[1] + again.xhat[2] * f.xhat[2])
                > 0.999
        );
    }

    #[test]
    fn stars_tracer_and_cold_gas_fallback() {
        let c0 = [-20.0, 40.0, 10.0];
        let v0 = [0.0, 50.0, -30.0];
        let mut s = tilted_disk(c0, [0.0, 0.0, 1.0], v0);
        // Disk becomes the stellar component; gas keeps only the diffuse (non-cold) halo.
        let n = 20_000;
        let take = |v: &[f32]| v[..n].to_vec();
        s.stars = Some(crate::snapshot::StarParticles {
            x_kpc: take(&s.x_kpc),
            y_kpc: take(&s.y_kpc),
            z_kpc: take(&s.z_kpc),
            vx_kms: take(&s.vx_kms),
            vy_kms: take(&s.vy_kms),
            vz_kms: take(&s.vz_kms),
            mass_msun: take(&s.mass_msun),
            ..Default::default()
        });
        s.nh_cm3.iter_mut().for_each(|v| *v = 1.0e-4);
        let opts = |tracer| FrameOpts {
            tracer,
            ..Default::default()
        };
        let f = solve_galaxy_frame(&s, &opts(FrameTracer::Stars)).unwrap();
        assert_eq!(f.tracer, FrameTracer::Stars);
        let dc = ((0..3)
            .map(|k| (f.center_kpc[k] - c0[k]).powi(2))
            .sum::<f64>())
        .sqrt();
        assert!(dc < 0.1, "stars: centre off by {dc} kpc");
        assert!(f.lhat[2].abs() > 0.999, "{:?}", f.lhat);

        // Fewer than MIN_TRACERS cold cells: ColdGas falls back to all gas.
        assert_eq!(
            solve_galaxy_frame(&s, &opts(FrameTracer::ColdGas))
                .unwrap()
                .tracer,
            FrameTracer::All
        );

        // A truncated stellar velocity column must fall back to gas, not panic.
        s.stars.as_mut().unwrap().vz_kms.truncate(10);
        assert_eq!(
            solve_galaxy_frame(&s, &opts(FrameTracer::Stars))
                .unwrap()
                .tracer,
            FrameTracer::All
        );
    }
}
