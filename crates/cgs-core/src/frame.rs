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
                let mut pos = Vec::with_capacity(n);
                let mut vel = Vec::with_capacity(n);
                let mut mass = Vec::with_capacity(n);
                for i in 0..n {
                    pos.push([s.x_kpc[i] as f64, s.y_kpc[i] as f64, s.z_kpc[i] as f64]);
                    vel.push([s.vx_kms[i] as f64, s.vy_kms[i] as f64, s.vz_kms[i] as f64]);
                    mass.push(s.mass_msun[i] as f64);
                }
                return (Tracers { pos, vel, mass }, FrameTracer::Stars);
            }
        }
    }

    let n = snap.len();
    if tracer != FrameTracer::All {
        let mut pos = Vec::new();
        let mut vel = Vec::new();
        let mut mass = Vec::new();
        for i in 0..n {
            if snap.nh_cm3[i] > COLD_NH_CM3 {
                pos.push([
                    snap.x_kpc[i] as f64,
                    snap.y_kpc[i] as f64,
                    snap.z_kpc[i] as f64,
                ]);
                vel.push([
                    snap.vx_kms[i] as f64,
                    snap.vy_kms[i] as f64,
                    snap.vz_kms[i] as f64,
                ]);
                mass.push(snap.mass_msun[i] as f64);
            }
        }
        if pos.len() >= MIN_TRACERS {
            return (Tracers { pos, vel, mass }, FrameTracer::ColdGas);
        }
    }

    let mut pos = Vec::with_capacity(n);
    let mut vel = Vec::with_capacity(n);
    let mut mass = Vec::with_capacity(n);
    for i in 0..n {
        pos.push([
            snap.x_kpc[i] as f64,
            snap.y_kpc[i] as f64,
            snap.z_kpc[i] as f64,
        ]);
        vel.push([
            snap.vx_kms[i] as f64,
            snap.vy_kms[i] as f64,
            snap.vz_kms[i] as f64,
        ]);
        mass.push(snap.mass_msun[i] as f64);
    }
    (Tracers { pos, vel, mass }, FrameTracer::All)
}

#[inline]
fn finite_mass(m: f64) -> f64 {
    if m.is_finite() && m > 0.0 {
        m
    } else {
        0.0
    }
}

#[inline]
fn dist_sq(p: [f64; 3], c: [f64; 3]) -> f64 {
    let dx = p[0] - c[0];
    let dy = p[1] - c[1];
    let dz = p[2] - c[2];
    dx * dx + dy * dy + dz * dz
}

/// Mass-weighted mean of `vals` over all tracers; `None` when total mass is zero.
fn weighted_mean_all(vals: &[[f64; 3]], mass: &[f64]) -> Option<[f64; 3]> {
    let (w, s) = vals
        .par_iter()
        .zip(mass.par_iter())
        .map(|(&v, &m_raw)| {
            let m = finite_mass(m_raw);
            if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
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
    (w > 0.0).then(|| {
        let inv_w = 1.0 / w;
        [s[0] * inv_w, s[1] * inv_w, s[2] * inv_w]
    })
}

/// Mass-weighted mean of `vals` over tracer indices `idx`; `None` when total mass is zero.
fn weighted_mean(idx: &[usize], vals: &[[f64; 3]], mass: &[f64]) -> Option<[f64; 3]> {
    let (w, s) = idx
        .par_iter()
        .map(|&i| {
            let m = finite_mass(mass[i]);
            let v = vals[i];
            if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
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
    (w > 0.0).then(|| {
        let inv_w = 1.0 / w;
        [s[0] * inv_w, s[1] * inv_w, s[2] * inv_w]
    })
}

fn within_all(pos: &[[f64; 3]], c: [f64; 3], r: f64) -> Vec<usize> {
    let r2 = r * r;
    (0..pos.len())
        .into_par_iter()
        .filter(|&i| dist_sq(pos[i], c) <= r2)
        .collect()
}

fn within_into(idx: &[usize], pos: &[[f64; 3]], c: [f64; 3], r: f64, out: &mut Vec<usize>) {
    let r2 = r * r;
    out.clear();
    if idx.len() < 16_384 {
        out.extend(idx.iter().copied().filter(|&i| dist_sq(pos[i], c) <= r2));
    } else {
        out.par_extend(idx.par_iter().copied().filter(|&i| dist_sq(pos[i], c) <= r2));
    }
}

/// Solve the galaxy centre, systemic velocity and disk basis without modifying the snapshot.
pub fn solve_galaxy_frame(snap: &GasSnapshot, opts: &FrameOpts) -> Option<GalaxyFrame> {
    let (t, used) = gather(snap, opts.tracer);
    let mut c = match opts.center_kpc.filter(|c| c.iter().all(|v| v.is_finite())) {
        Some(c) => c,
        None => weighted_mean_all(&t.pos, &t.mass)?,
    };
    let mut r = match opts.radius_kpc.filter(|r| r.is_finite() && *r > 0.0) {
        Some(r) => r,
        None => {
            t.pos
                .par_iter()
                .map(|&p| {
                    let d2 = dist_sq(p, c);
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
    let mut members = within_all(&t.pos, c, r);
    let mut next_members = Vec::with_capacity(members.len());
    while members.len() >= MIN_TRACERS && r > MIN_RADIUS_KPC {
        match weighted_mean(&members, &t.pos, &t.mass) {
            Some(nc) => c = nc,
            None => break,
        }
        r *= SHRINK;
        within_into(&members, &t.pos, c, r, &mut next_members);
        std::mem::swap(&mut members, &mut next_members);
    }

    // Cap the aperture so an early stop (sparse tracers) does not average over the whole box.
    let kin = within_all(&t.pos, c, r.clamp(KIN_RADIUS_KPC, KIN_MAX_RADIUS_KPC));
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

    #[test]
    fn golden_parity_solve_galaxy_frame_matches_reference_within_1e12() {
        let c0 = [23.5, -18.25, 44.75];
        let l0 = {
            let (th, ph) = (41.0_f64.to_radians(), 125.0_f64.to_radians());
            [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()]
        };
        let v0 = [-95.0, 140.0, 62.5];
        let snap = tilted_disk(c0, l0, v0);

        for tracer in [FrameTracer::ColdGas, FrameTracer::All] {
            let opts = FrameOpts {
                tracer,
                ..Default::default()
            };
            let got = solve_galaxy_frame(&snap, &opts).expect("optimized frame solve");

            // Naive sequential reference matching the exact pre-optimization algorithm.
            let mut idx: Vec<usize> = if tracer == FrameTracer::ColdGas {
                (0..snap.len())
                    .filter(|&i| snap.nh_cm3[i] > COLD_NH_CM3)
                    .collect()
            } else {
                (0..snap.len()).collect()
            };
            let expected_used = if tracer == FrameTracer::ColdGas && idx.len() >= MIN_TRACERS {
                FrameTracer::ColdGas
            } else {
                idx = (0..snap.len()).collect();
                FrameTracer::All
            };
            let pos: Vec<[f64; 3]> = idx
                .iter()
                .map(|&i| {
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ]
                })
                .collect();
            let vel: Vec<[f64; 3]> = idx
                .iter()
                .map(|&i| {
                    [
                        snap.vx_kms[i] as f64,
                        snap.vy_kms[i] as f64,
                        snap.vz_kms[i] as f64,
                    ]
                })
                .collect();
            let mass: Vec<f64> = idx.iter().map(|&i| snap.mass_msun[i] as f64).collect();

            let ref_mean = |ids: &[usize], vals: &[[f64; 3]]| -> Option<[f64; 3]> {
                let mut w = 0.0_f64;
                let mut s = [0.0_f64; 3];
                for &i in ids {
                    let m = finite_mass(mass[i]);
                    let v = vals[i];
                    if v.iter().all(|x| x.is_finite()) {
                        w += m;
                        s[0] += m * v[0];
                        s[1] += m * v[1];
                        s[2] += m * v[2];
                    }
                }
                (w > 0.0).then(|| [s[0] / w, s[1] / w, s[2] / w])
            };
            let ref_within = |ids: &[usize], c: [f64; 3], r: f64| -> Vec<usize> {
                let r2 = r * r;
                ids.iter()
                    .copied()
                    .filter(|&i| {
                        let p = pos[i];
                        (p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2) + (p[2] - c[2]).powi(2) <= r2
                    })
                    .collect()
            };

            let all: Vec<usize> = (0..pos.len()).collect();
            let mut ref_c = ref_mean(&all, &pos).unwrap();
            let mut ref_r = all
                .iter()
                .map(|&i| {
                    let p = pos[i];
                    let d2 =
                        (p[0] - ref_c[0]).powi(2) + (p[1] - ref_c[1]).powi(2) + (p[2] - ref_c[2]).powi(2);
                    if d2.is_finite() { d2 } else { 0.0 }
                })
                .fold(0.0_f64, f64::max)
                .sqrt()
                * 0.5;
            let mut ref_members = ref_within(&all, ref_c, ref_r);
            while ref_members.len() >= MIN_TRACERS && ref_r > MIN_RADIUS_KPC {
                match ref_mean(&ref_members, &pos) {
                    Some(nc) => ref_c = nc,
                    None => break,
                }
                ref_r *= SHRINK;
                ref_members = ref_within(&ref_members, ref_c, ref_r);
            }
            let ref_kin = ref_within(&all, ref_c, ref_r.clamp(KIN_RADIUS_KPC, KIN_MAX_RADIUS_KPC));
            let ref_vsys = ref_mean(&ref_kin, &vel).unwrap_or([0.0; 3]);
            let mut ref_l = [0.0_f64; 3];
            for &i in &ref_kin {
                let m = finite_mass(mass[i]);
                let d = [pos[i][0] - ref_c[0], pos[i][1] - ref_c[1], pos[i][2] - ref_c[2]];
                let v = [
                    vel[i][0] - ref_vsys[0],
                    vel[i][1] - ref_vsys[1],
                    vel[i][2] - ref_vsys[2],
                ];
                let j = [
                    d[1] * v[2] - d[2] * v[1],
                    d[2] * v[0] - d[0] * v[2],
                    d[0] * v[1] - d[1] * v[0],
                ];
                if j.iter().all(|x| x.is_finite()) {
                    ref_l[0] += m * j[0];
                    ref_l[1] += m * j[1];
                    ref_l[2] += m * j[2];
                }
            }
            let [ref_xhat, ref_yhat, ref_lhat] =
                build_orthonormal_frame(ref_l, Some(snap.meta.xhat));
            let ref_inc = ref_lhat[2].clamp(-1.0, 1.0).acos().to_degrees();

            assert_eq!(got.tracer, expected_used);
            assert_eq!(got.n_tracer, ref_members.len());
            for k in 0..3 {
                let c_rel = (got.center_kpc[k] - ref_c[k]).abs() / ref_c[k].abs().max(1.0);
                let v_rel = (got.vsys_kms[k] - ref_vsys[k]).abs() / ref_vsys[k].abs().max(1.0);
                let x_rel = (got.xhat[k] - ref_xhat[k]).abs();
                let y_rel = (got.yhat[k] - ref_yhat[k]).abs();
                let l_rel = (got.lhat[k] - ref_lhat[k]).abs();
                assert!(c_rel <= 1e-12, "{tracer:?} center[{k}] rel err {c_rel}");
                assert!(v_rel <= 1e-12, "{tracer:?} vsys[{k}] rel err {v_rel}");
                assert!(x_rel <= 1e-12, "{tracer:?} xhat[{k}] err {x_rel}");
                assert!(y_rel <= 1e-12, "{tracer:?} yhat[{k}] err {y_rel}");
                assert!(l_rel <= 1e-12, "{tracer:?} lhat[{k}] err {l_rel}");
            }
            let inc_rel = (got.inclination_deg - ref_inc).abs() / ref_inc.abs().max(1.0);
            assert!(inc_rel <= 1e-12, "{tracer:?} inclination rel err {inc_rel}");
        }
    }
}
