//! Galaxy frame solver for natively imported snapshots: shrinking-sphere centre, systemic
//! velocity and angular-momentum disk basis, written back into [`SnapshotMeta`] so face-on,
//! edge-on, closest-approach and survey code all see the galaxy frame.

use crate::io::multifile::{periodic_delta, periodic_displacement};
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
const PAR_THRESHOLD: usize = 16_384;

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
    let n_gas = snap.len();
    if tracer != FrameTracer::All {
        let cold_count = snap.nh_cm3.iter().filter(|&&nh| nh > COLD_NH_CM3).count();
        if cold_count >= MIN_TRACERS {
            let mut pos = Vec::with_capacity(cold_count);
            let mut vel = Vec::with_capacity(cold_count);
            let mut mass = Vec::with_capacity(cold_count);
            for i in 0..n_gas {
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
            return (Tracers { pos, vel, mass }, FrameTracer::ColdGas);
        }
    }
    let mut pos = Vec::with_capacity(n_gas);
    let mut vel = Vec::with_capacity(n_gas);
    let mut mass = Vec::with_capacity(n_gas);
    for i in 0..n_gas {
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
fn delta_3(p: [f64; 3], c: [f64; 3], period: Option<f64>) -> [f64; 3] {
    if let Some(l) = period {
        periodic_displacement(p, c, l)
    } else {
        [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
    }
}

#[inline]
fn dist2_3_periodic(p: [f64; 3], c: [f64; 3], period: Option<f64>) -> f64 {
    let [dx, dy, dz] = delta_3(p, c, period);
    dx * dx + dy * dy + dz * dz
}

/// Mass-weighted circular (phase) mean of `pos` on a `[0, l_box)^3` periodic torus.
fn circular_weighted_mean_all(pos: &[[f64; 3]], mass: &[f64], l_box: f64) -> Option<[f64; 3]> {
    let k_scale = std::f64::consts::TAU / l_box;
    let accum = |mut a: (f64, [f64; 3], [f64; 3]), (&p, &m_raw): (&[f64; 3], &f64)| {
        let m = finite_mass(m_raw);
        if m > 0.0 && p[0].is_finite() && p[1].is_finite() && p[2].is_finite() {
            a.0 += m;
            for k in 0..3 {
                let (s, c) = (p[k] * k_scale).sin_cos();
                a.1[k] += m * c;
                a.2[k] += m * s;
            }
        }
        a
    };
    let (w, cos_s, sin_s) = if pos.len() >= PAR_THRESHOLD {
        pos.par_iter()
            .zip(mass.par_iter())
            .fold(|| (0.0_f64, [0.0_f64; 3], [0.0_f64; 3]), accum)
            .reduce(
                || (0.0_f64, [0.0_f64; 3], [0.0_f64; 3]),
                |a, b| {
                    (
                        a.0 + b.0,
                        [a.1[0] + b.1[0], a.1[1] + b.1[1], a.1[2] + b.1[2]],
                        [a.2[0] + b.2[0], a.2[1] + b.2[1], a.2[2] + b.2[2]],
                    )
                },
            )
    } else {
        pos.iter()
            .zip(mass.iter())
            .fold((0.0_f64, [0.0_f64; 3], [0.0_f64; 3]), accum)
    };
    (w.is_finite() && w > 0.0 && cos_s.iter().all(|v| v.is_finite()) && sin_s.iter().all(|v| v.is_finite())).then(|| {
        let inv_k = l_box / std::f64::consts::TAU;
        std::array::from_fn(|k| {
            let ang = sin_s[k].atan2(cos_s[k]);
            (ang * inv_k).rem_euclid(l_box)
        })
    })
}

/// Mass-weighted mean of all `vals`; `None` when total mass is zero.
fn weighted_mean_all(vals: &[[f64; 3]], mass: &[f64]) -> Option<[f64; 3]> {
    let (w, s) = if vals.len() >= PAR_THRESHOLD {
        vals.par_iter()
            .zip(mass.par_iter())
            .fold(
                || (0.0_f64, [0.0_f64; 3]),
                |(mut w, mut s), (&v, &m_raw)| {
                    let m = finite_mass(m_raw);
                    if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                        w += m;
                        s[0] += m * v[0];
                        s[1] += m * v[1];
                        s[2] += m * v[2];
                    }
                    (w, s)
                },
            )
            .reduce(
                || (0.0_f64, [0.0_f64; 3]),
                |a, b| (a.0 + b.0, [a.1[0] + b.1[0], a.1[1] + b.1[1], a.1[2] + b.1[2]]),
            )
    } else {
        let mut w = 0.0_f64;
        let mut s = [0.0_f64; 3];
        for (&v, &m_raw) in vals.iter().zip(mass.iter()) {
            let m = finite_mass(m_raw);
            if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                w += m;
                s[0] += m * v[0];
                s[1] += m * v[1];
                s[2] += m * v[2];
            }
        }
        (w, s)
    };
    if w.is_finite() && w > 0.0 {
        let inv_w = 1.0 / w;
        let out = [s[0] * inv_w, s[1] * inv_w, s[2] * inv_w];
        out.iter().all(|v| v.is_finite()).then_some(out)
    } else {
        None
    }
}

/// Mass-weighted centroid of `vals` over tracer indices `idx` around reference `c`
/// (using minimum-image displacements when `period` is `Some(L)`).
fn weighted_mean_periodic(
    idx: &[usize],
    vals: &[[f64; 3]],
    mass: &[f64],
    c: [f64; 3],
    period: Option<f64>,
) -> Option<[f64; 3]> {
    let (w, s) = if idx.len() >= PAR_THRESHOLD {
        idx.par_iter()
            .fold(
                || (0.0_f64, [0.0_f64; 3]),
                |(mut w, mut s), &i| {
                    let m = finite_mass(mass[i]);
                    let v = vals[i];
                    if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                        let d = delta_3(v, c, period);
                        w += m;
                        s[0] += m * d[0];
                        s[1] += m * d[1];
                        s[2] += m * d[2];
                    }
                    (w, s)
                },
            )
            .reduce(
                || (0.0_f64, [0.0_f64; 3]),
                |a, b| (a.0 + b.0, [a.1[0] + b.1[0], a.1[1] + b.1[1], a.1[2] + b.1[2]]),
            )
    } else {
        let mut w = 0.0_f64;
        let mut s = [0.0_f64; 3];
        for &i in idx {
            let m = finite_mass(mass[i]);
            let v = vals[i];
            if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                let d = delta_3(v, c, period);
                w += m;
                s[0] += m * d[0];
                s[1] += m * d[1];
                s[2] += m * d[2];
            }
        }
        (w, s)
    };
    if w.is_finite() && w > 0.0 {
        let inv_w = 1.0 / w;
        let raw = [
            c[0] + s[0] * inv_w,
            c[1] + s[1] * inv_w,
            c[2] + s[2] * inv_w,
        ];
        if !raw.iter().all(|v| v.is_finite()) {
            return None;
        }
        if let Some(l) = period {
            Some([
                raw[0].rem_euclid(l),
                raw[1].rem_euclid(l),
                raw[2].rem_euclid(l),
            ])
        } else {
            Some(raw)
        }
    } else {
        None
    }
}

fn within_all(pos: &[[f64; 3]], c: [f64; 3], r: f64, period: Option<f64>) -> Vec<usize> {
    let r2 = r * r;
    if pos.len() >= PAR_THRESHOLD {
        pos.par_iter()
            .enumerate()
            .filter_map(|(i, &p)| (dist2_3_periodic(p, c, period) <= r2).then_some(i))
            .collect()
    } else {
        let mut out = Vec::new();
        for (i, &p) in pos.iter().enumerate() {
            if dist2_3_periodic(p, c, period) <= r2 {
                out.push(i);
            }
        }
        out
    }
}

fn within_all_and_vsys(
    pos: &[[f64; 3]],
    vel: &[[f64; 3]],
    mass: &[f64],
    c: [f64; 3],
    r: f64,
    period: Option<f64>,
) -> (Vec<usize>, [f64; 3]) {
    let r2 = r * r;
    let (kin, w, s) = if pos.len() >= PAR_THRESHOLD {
        pos.par_iter()
            .enumerate()
            .fold(
                || (Vec::new(), 0.0_f64, [0.0_f64; 3]),
                |(mut ids, mut w, mut s), (i, &p)| {
                    if dist2_3_periodic(p, c, period) <= r2 {
                        ids.push(i);
                        let m = finite_mass(mass[i]);
                        let v = vel[i];
                        if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                            w += m;
                            s[0] += m * v[0];
                            s[1] += m * v[1];
                            s[2] += m * v[2];
                        }
                    }
                    (ids, w, s)
                },
            )
            .reduce(
                || (Vec::new(), 0.0_f64, [0.0_f64; 3]),
                |(mut a_ids, aw, as_), (mut b_ids, bw, bs)| {
                    if a_ids.len() < b_ids.len() {
                        std::mem::swap(&mut a_ids, &mut b_ids);
                    }
                    a_ids.append(&mut b_ids);
                    (
                        a_ids,
                        aw + bw,
                        [as_[0] + bs[0], as_[1] + bs[1], as_[2] + bs[2]],
                    )
                },
            )
    } else {
        let mut ids = Vec::new();
        let mut w = 0.0_f64;
        let mut s = [0.0_f64; 3];
        for (i, &p) in pos.iter().enumerate() {
            if dist2_3_periodic(p, c, period) <= r2 {
                ids.push(i);
                let m = finite_mass(mass[i]);
                let v = vel[i];
                if m > 0.0 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                    w += m;
                    s[0] += m * v[0];
                    s[1] += m * v[1];
                    s[2] += m * v[2];
                }
            }
        }
        (ids, w, s)
    };
    let vsys = if w.is_finite() && w > 0.0 {
        let inv_w = 1.0 / w;
        let out = [s[0] * inv_w, s[1] * inv_w, s[2] * inv_w];
        if out.iter().all(|v| v.is_finite()) {
            out
        } else {
            [0.0; 3]
        }
    } else {
        [0.0; 3]
    };
    (kin, vsys)
}

/// Solve the galaxy centre, systemic velocity and disk basis without modifying the snapshot.
pub fn solve_galaxy_frame(snap: &GasSnapshot, opts: &FrameOpts) -> Option<GalaxyFrame> {
    let (t, used) = gather(snap, opts.tracer);
    let period = snap.periodic_box_kpc();
    let mut c = match opts.center_kpc.filter(|c| c.iter().all(|v| v.is_finite())) {
        Some(c) => c,
        None => {
            if let Some(l) = period {
                circular_weighted_mean_all(&t.pos, &t.mass, l)?
            } else {
                weighted_mean_all(&t.pos, &t.mass)?
            }
        }
    };
    let explicit_radius = opts.radius_kpc.filter(|r| r.is_finite() && *r > 0.0);
    let mut r = match explicit_radius {
        Some(r) => r,
        None => {
            let max_d2 = if t.pos.len() >= PAR_THRESHOLD {
                t.pos
                    .par_iter()
                    .map(|&p| {
                        let d2 = dist2_3_periodic(p, c, period);
                        if d2.is_finite() {
                            d2
                        } else {
                            0.0
                        }
                    })
                    .reduce(|| 0.0, f64::max)
            } else {
                let mut acc = 0.0_f64;
                for &p in &t.pos {
                    let d2 = dist2_3_periodic(p, c, period);
                    if d2.is_finite() && d2 > acc {
                        acc = d2;
                    }
                }
                acc
            };
            max_d2.sqrt() * 1.01
        }
    };
    let min_radius = if let Some(req_r) = explicit_radius {
        MIN_RADIUS_KPC.min(0.25 * req_r)
    } else if snap.meta.view_extent_kpc().is_finite()
        && snap.meta.view_extent_kpc() > 0.0
        && snap.meta.view_extent_kpc() < 4.0
    {
        (0.05 * snap.meta.view_extent_kpc()).max(1.0e-3)
    } else {
        MIN_RADIUS_KPC
    };
    // Shrinking sphere: recompute the centroid inside r, shrink r by 2.5%, keep only members.
    let mut members = within_all(&t.pos, c, r, period);
    let mut next_members = Vec::new();
    while members.len() >= MIN_TRACERS && r > min_radius {
        match weighted_mean_periodic(&members, &t.pos, &t.mass, c, period) {
            Some(nc) => c = nc,
            None => break,
        }
        r *= SHRINK;
        let r2 = r * r;
        if members.len() >= PAR_THRESHOLD {
            next_members.clear();
            next_members.par_extend(
                members
                    .par_iter()
                    .copied()
                    .filter(|&i| dist2_3_periodic(t.pos[i], c, period) <= r2),
            );
            std::mem::swap(&mut members, &mut next_members);
        } else {
            members.retain(|&i| dist2_3_periodic(t.pos[i], c, period) <= r2);
        }
    }

    // Cap the kinematic aperture while respecting explicit `opts.radius_kpc` and small ISM boxes.
    let kin_r = if let Some(req_r) = explicit_radius {
        let hi = req_r.min(KIN_MAX_RADIUS_KPC);
        let lo = KIN_RADIUS_KPC.min(hi);
        r.clamp(lo, hi)
    } else {
        let box_cap = if snap.meta.view_extent_kpc().is_finite() && snap.meta.view_extent_kpc() > 0.0 {
            0.5 * snap.meta.view_extent_kpc()
        } else {
            KIN_MAX_RADIUS_KPC
        };
        let hi = KIN_MAX_RADIUS_KPC.min(box_cap).max(1.0e-3);
        let lo = KIN_RADIUS_KPC.min(hi);
        r.clamp(lo, hi)
    };
    let (kin, vsys) = within_all_and_vsys(&t.pos, &t.vel, &t.mass, c, kin_r, period);
    let l = if kin.len() >= PAR_THRESHOLD {
        kin.par_iter()
            .fold(
                || [0.0_f64; 3],
                |mut acc, &i| {
                    let m = finite_mass(t.mass[i]);
                    if m > 0.0 {
                        let [dx, dy, dz] = delta_3(t.pos[i], c, period);
                        let vel = t.vel[i];
                        let vx = vel[0] - vsys[0];
                        let vy = vel[1] - vsys[1];
                        let vz = vel[2] - vsys[2];
                        let jx = dy * vz - dz * vy;
                        let jy = dz * vx - dx * vz;
                        let jz = dx * vy - dy * vx;
                        if jx.is_finite() && jy.is_finite() && jz.is_finite() {
                            acc[0] += m * jx;
                            acc[1] += m * jy;
                            acc[2] += m * jz;
                        }
                    }
                    acc
                },
            )
            .reduce(|| [0.0; 3], |a, b| [a[0] + b[0], a[1] + b[1], a[2] + b[2]])
    } else {
        let mut acc = [0.0_f64; 3];
        for &i in &kin {
            let m = finite_mass(t.mass[i]);
            if m > 0.0 {
                let [dx, dy, dz] = delta_3(t.pos[i], c, period);
                let vel = t.vel[i];
                let vx = vel[0] - vsys[0];
                let vy = vel[1] - vsys[1];
                let vz = vel[2] - vsys[2];
                let jx = dy * vz - dz * vy;
                let jy = dz * vx - dx * vz;
                let jz = dx * vy - dy * vx;
                if jx.is_finite() && jy.is_finite() && jz.is_finite() {
                    acc[0] += m * jx;
                    acc[1] += m * jy;
                    acc[2] += m * jz;
                }
            }
        }
        acc
    };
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
    /// Move gas, star and black-hole positions so the galaxy centre is the origin (wrapping
    /// periodic boxes into `[-L/2, L/2)` and clearing `meta.periodic`), move their velocities
    /// to the galaxy rest frame, and write the disk basis into the metadata.
    pub fn apply_frame(&mut self, f: &GalaxyFrame) {
        let period = self.periodic_box_kpc();
        self.meta.periodic = false;
        self.meta.periodic_origin_kpc = None;
        self.meta.center_kpc = [0.0; 3];
        self.meta.vsys_kms = Some([0.0; 3]);
        self.meta.xhat = f.xhat;
        self.meta.yhat = f.yhat;
        self.meta.lhat = f.lhat;
        // Subtract in f64 so a ~1e4 kpc box coordinate keeps its f32 precision near the origin.
        let shift_pos = |by: [f64; 3], x: &mut [f32], y: &mut [f32], z: &mut [f32]| {
            for (a, o) in [(x, by[0]), (y, by[1]), (z, by[2])] {
                if let Some(l) = period {
                    if a.len() >= PAR_THRESHOLD {
                        a.par_iter_mut()
                            .for_each(|v| *v = periodic_delta(*v as f64 - o, l) as f32);
                    } else {
                        for v in a.iter_mut() {
                            *v = periodic_delta(*v as f64 - o, l) as f32;
                        }
                    }
                } else if a.len() >= PAR_THRESHOLD {
                    a.par_iter_mut().for_each(|v| *v = (*v as f64 - o) as f32);
                } else {
                    for v in a.iter_mut() {
                        *v = (*v as f64 - o) as f32;
                    }
                }
            }
        };
        let shift_vel = |by: [f64; 3], x: &mut [f32], y: &mut [f32], z: &mut [f32]| {
            for (a, o) in [(x, by[0]), (y, by[1]), (z, by[2])] {
                if a.len() >= PAR_THRESHOLD {
                    a.par_iter_mut().for_each(|v| *v = (*v as f64 - o) as f32);
                } else {
                    for v in a.iter_mut() {
                        *v = (*v as f64 - o) as f32;
                    }
                }
            }
        };
        let (c, v) = (f.center_kpc, f.vsys_kms);
        shift_pos(c, &mut self.x_kpc, &mut self.y_kpc, &mut self.z_kpc);
        shift_vel(v, &mut self.vx_kms, &mut self.vy_kms, &mut self.vz_kms);
        if let Some(s) = self.stars.as_mut() {
            shift_pos(c, &mut s.x_kpc, &mut s.y_kpc, &mut s.z_kpc);
            shift_vel(v, &mut s.vx_kms, &mut s.vy_kms, &mut s.vz_kms);
        }
        if let Some(b) = self.black_holes.as_mut() {
            shift_pos(c, &mut b.x_kpc, &mut b.y_kpc, &mut b.z_kpc);
            shift_vel(v, &mut b.vx_kms, &mut b.vy_kms, &mut b.vz_kms);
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
    fn frame_wave103c_golden_parity() {
        let c0 = [23.5, -17.2, 41.8];
        let l0 = [0.35, -0.45, 0.8215838362577492];
        let v0 = [-65.0, 112.0, -28.0];
        let s = tilted_disk(c0, l0, v0);

        for tracer in [FrameTracer::ColdGas, FrameTracer::All] {
            let got = solve_galaxy_frame(
                &s,
                &FrameOpts {
                    tracer,
                    ..Default::default()
                },
            )
            .unwrap();

            // Unoptimized scalar reference shrinking-sphere solver.
            let idx: Vec<usize> = if tracer == FrameTracer::ColdGas {
                (0..s.len()).filter(|&i| s.nh_cm3[i] > COLD_NH_CM3).collect()
            } else {
                (0..s.len()).collect()
            };
            let pos: Vec<[f64; 3]> = idx
                .iter()
                .map(|&i| [s.x_kpc[i] as f64, s.y_kpc[i] as f64, s.z_kpc[i] as f64])
                .collect();
            let vel: Vec<[f64; 3]> = idx
                .iter()
                .map(|&i| [s.vx_kms[i] as f64, s.vy_kms[i] as f64, s.vz_kms[i] as f64])
                .collect();
            let mass: Vec<f64> = idx.iter().map(|&i| s.mass_msun[i] as f64).collect();
            let mean_ref = |ids: &[usize], vals: &[[f64; 3]]| -> [f64; 3] {
                let mut w = 0.0;
                let mut acc = [0.0; 3];
                for &i in ids {
                    let m = finite_mass(mass[i]);
                    let v = vals[i];
                    if v.iter().all(|x| x.is_finite()) {
                        w += m;
                        for k in 0..3 {
                            acc[k] += m * v[k];
                        }
                    }
                }
                [acc[0] / w, acc[1] / w, acc[2] / w]
            };
            let all: Vec<usize> = (0..pos.len()).collect();
            let mut c = mean_ref(&all, &pos);
            let mut r = all
                .iter()
                .map(|&i| {
                    (pos[i][0] - c[0]).powi(2)
                        + (pos[i][1] - c[1]).powi(2)
                        + (pos[i][2] - c[2]).powi(2)
                })
                .fold(0.0_f64, f64::max)
                .sqrt()
                * 1.01;
            let mut members: Vec<usize> = all
                .iter()
                .copied()
                .filter(|&i| {
                    (pos[i][0] - c[0]).powi(2)
                        + (pos[i][1] - c[1]).powi(2)
                        + (pos[i][2] - c[2]).powi(2)
                        <= r * r
                })
                .collect();
            while members.len() >= MIN_TRACERS && r > MIN_RADIUS_KPC {
                c = mean_ref(&members, &pos);
                r *= SHRINK;
                members.retain(|&i| {
                    (pos[i][0] - c[0]).powi(2)
                        + (pos[i][1] - c[1]).powi(2)
                        + (pos[i][2] - c[2]).powi(2)
                        <= r * r
                });
            }
            let r_kin = r.clamp(KIN_RADIUS_KPC, KIN_MAX_RADIUS_KPC);
            let kin: Vec<usize> = all
                .iter()
                .copied()
                .filter(|&i| {
                    (pos[i][0] - c[0]).powi(2)
                        + (pos[i][1] - c[1]).powi(2)
                        + (pos[i][2] - c[2]).powi(2)
                        <= r_kin * r_kin
                })
                .collect();
            let vsys = mean_ref(&kin, &vel);
            let mut l = [0.0; 3];
            for &i in &kin {
                let m = finite_mass(mass[i]);
                let d = [pos[i][0] - c[0], pos[i][1] - c[1], pos[i][2] - c[2]];
                let v = [vel[i][0] - vsys[0], vel[i][1] - vsys[1], vel[i][2] - vsys[2]];
                l[0] += m * (d[1] * v[2] - d[2] * v[1]);
                l[1] += m * (d[2] * v[0] - d[0] * v[2]);
                l[2] += m * (d[0] * v[1] - d[1] * v[0]);
            }
            let [xhat, yhat, lhat] = build_orthonormal_frame(l, Some(s.meta.xhat));
            let inc = lhat[2].clamp(-1.0, 1.0).acos().to_degrees();

            assert_eq!(got.n_tracer, members.len());
            for k in 0..3 {
                assert!(
                    (got.center_kpc[k] - c[k]).abs() <= 1e-12 * c[k].abs().max(1.0),
                    "{tracer:?} center[{k}]"
                );
                assert!(
                    (got.vsys_kms[k] - vsys[k]).abs() <= 1e-12 * vsys[k].abs().max(1.0),
                    "{tracer:?} vsys[{k}]"
                );
                assert!(
                    (got.xhat[k] - xhat[k]).abs() <= 1e-12,
                    "{tracer:?} xhat[{k}]"
                );
                assert!(
                    (got.yhat[k] - yhat[k]).abs() <= 1e-12,
                    "{tracer:?} yhat[{k}]"
                );
                assert!(
                    (got.lhat[k] - lhat[k]).abs() <= 1e-12,
                    "{tracer:?} lhat[{k}]"
                );
            }
            assert!((got.inclination_deg - inc).abs() <= 1e-12 * inc.abs().max(1.0));
        }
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
                    let d2 = (p[0] - ref_c[0]).powi(2)
                        + (p[1] - ref_c[1]).powi(2)
                        + (p[2] - ref_c[2]).powi(2);
                    if d2.is_finite() {
                        d2
                    } else {
                        0.0
                    }
                })
                .fold(0.0_f64, f64::max)
                .sqrt()
                * 1.01;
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
                let d = [
                    pos[i][0] - ref_c[0],
                    pos[i][1] - ref_c[1],
                    pos[i][2] - ref_c[2],
                ];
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

    #[test]
    fn periodic_box_edge_straddling_disk_solve_and_apply() {
        let l_box = 100.0_f64;
        let c0 = [0.5, l_box - 0.5, 0.5];
        let l0 = {
            let (th, ph) = (40f64.to_radians(), 25f64.to_radians());
            [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()]
        };
        let v0 = [120.0, -75.0, 50.0];
        let mut s = tilted_disk(c0, l0, v0);
        // Wrap all coordinates into [0, L)^3 and mark snapshot as periodic
        s.meta.periodic = true;
        s.meta.box_size_kpc = l_box;
        s.meta.center_kpc = [0.0; 3];
        for i in 0..s.len() {
            s.x_kpc[i] = (s.x_kpc[i] as f64).rem_euclid(l_box) as f32;
            s.y_kpc[i] = (s.y_kpc[i] as f64).rem_euclid(l_box) as f32;
            s.z_kpc[i] = (s.z_kpc[i] as f64).rem_euclid(l_box) as f32;
        }

        let f = solve_galaxy_frame(&s, &FrameOpts::default()).expect("periodic frame");
        let dc = crate::io::multifile::periodic_displacement(f.center_kpc, c0, l_box);
        let dc_mag = (dc[0] * dc[0] + dc[1] * dc[1] + dc[2] * dc[2]).sqrt();
        assert!(dc_mag < 0.2, "periodic center off by {dc_mag} kpc (got {:?})", f.center_kpc);
        let ang = (0..3)
            .map(|k| f.lhat[k] * l0[k])
            .sum::<f64>()
            .clamp(-1.0, 1.0)
            .acos()
            .to_degrees();
        assert!(ang < 1.5, "periodic lhat off by {ang} deg");

        s.apply_frame(&f);
        assert!(!s.meta.periodic, "apply_frame must clear stale meta.periodic");
        assert_eq!(s.meta.vsys_kms, Some([0.0, 0.0, 0.0]));
        // Cold disk cells must be unsplit around the origin (all within [-L/2, L/2), median r < 10 kpc)
        let mut cold_r: Vec<f64> = (0..s.len())
            .filter(|&i| s.nh_cm3[i] > COLD_NH_CM3)
            .map(|i| {
                let x = s.x_kpc[i] as f64;
                let y = s.y_kpc[i] as f64;
                let z = s.z_kpc[i] as f64;
                (x * x + y * y + z * z).sqrt()
            })
            .collect();
        cold_r.sort_by(|a, b| a.total_cmp(b));
        let med_r = cold_r[cold_r.len() / 2];
        assert!(med_r < 8.0, "disk was split across periodic boundary: median r = {med_r}");
        assert!(
            s.x_kpc.iter().all(|&x| (x as f64).abs() <= 0.5 * l_box + 1e-3),
            "shifted periodic coordinates must lie in [-L/2, L/2]"
        );
    }

    #[test]
    fn small_ism_box_respects_radius_kpc_and_sparse_stars() {
        let mut s = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        s.meta.box_size_kpc = 1.0;
        s.meta.periodic = false;
        let mut sx = Vec::new();
        let mut sy = Vec::new();
        let mut sz = Vec::new();
        let mut svx = Vec::new();
        let mut svy = Vec::new();
        let mut svz = Vec::new();
        let mut sm = Vec::new();
        // 200 inner stars (< MIN_TRACERS) spinning around +z inside r = 0.3 kpc
        for i in 0..200 {
            let phi = std::f64::consts::TAU * (i as f64) / 200.0;
            sx.push((0.25 * phi.cos()) as f32);
            sy.push((0.25 * phi.sin()) as f32);
            sz.push(0.0);
            svx.push((-100.0 * phi.sin()) as f32);
            svy.push((100.0 * phi.cos()) as f32);
            svz.push(0.0);
            sm.push(1.0e4);
        }
        // 200 outer contaminant stars at r = 5.0 kpc spinning backwards (-z) with 100x mass
        for i in 0..200 {
            let phi = std::f64::consts::TAU * (i as f64) / 200.0;
            sx.push((5.0 * phi.cos()) as f32);
            sy.push((5.0 * phi.sin()) as f32);
            sz.push(0.0);
            svx.push((200.0 * phi.sin()) as f32);
            svy.push((-200.0 * phi.cos()) as f32);
            svz.push(0.0);
            sm.push(1.0e6);
        }
        s.stars = Some(crate::snapshot::StarParticles {
            x_kpc: sx,
            y_kpc: sy,
            z_kpc: sz,
            hsml_kpc: vec![0.02; 400],
            lum_g: vec![1.0; 400],
            lum_r: vec![1.0; 400],
            lum_i: vec![1.0; 400],
            vx_kms: svx,
            vy_kms: svy,
            vz_kms: svz,
            mass_msun: sm,
            age_gyr: Vec::new(),
            metallicity_zsun: Vec::new(),
        });

        let f = solve_galaxy_frame(
            &s,
            &FrameOpts {
                center_kpc: Some([0.0, 0.0, 0.0]),
                radius_kpc: Some(0.4),
                tracer: FrameTracer::Stars,
            },
        )
        .expect("small ISM frame");
        assert_eq!(f.tracer, FrameTracer::Stars);
        // Must align with +z (inner stars), not -z (outer contaminants at 5 kpc)
        assert!(
            f.lhat[2] > 0.99,
            "explicit radius_kpc=0.4 must not be overridden by 10 kpc floor: lhat={:?}",
            f.lhat
        );
    }

    fn assert_right_handed_orthonormal(basis: [[f64; 3]; 3], label: &str) {
        use crate::math_util::{cross3, dot3, norm3};
        let [x, y, l] = basis;
        for (name, v) in [("xhat", x), ("yhat", y), ("lhat", l)] {
            assert!(
                v.iter().all(|c| c.is_finite()),
                "{label}: {name} non-finite: {v:?}"
            );
            assert!(
                (norm3(v) - 1.0).abs() < 1.0e-14,
                "{label}: {name} not unit length: norm={} ({v:?})",
                norm3(v)
            );
        }
        assert!(dot3(x, y).abs() < 1.0e-14, "{label}: x.y = {}", dot3(x, y));
        assert!(dot3(y, l).abs() < 1.0e-14, "{label}: y.l = {}", dot3(y, l));
        assert!(dot3(l, x).abs() < 1.0e-14, "{label}: l.x = {}", dot3(l, x));
        let det = dot3(cross3(x, y), l);
        assert!(
            (det - 1.0).abs() < 1.0e-14,
            "{label}: basis not right-handed: det={det}"
        );

        // Verify exact orthogonal round-trip inverse: R^T (R v) == v and |R v| == |v|.
        for vec in [
            [1.0, 0.0, 0.0],
            [-3.25, 7.5, -1.125],
            [123.4, -56.7, 89.0],
        ] {
            let rot = [dot3(vec, x), dot3(vec, y), dot3(vec, l)];
            assert!((norm3(rot) - norm3(vec)).abs() <= 1.0e-13 * norm3(vec).max(1.0));
            let back: [f64; 3] =
                std::array::from_fn(|k| rot[0] * x[k] + rot[1] * y[k] + rot[2] * l[k]);
            for k in 0..3 {
                assert!(
                    (back[k] - vec[k]).abs() <= 1.0e-13 * norm3(vec).max(1.0),
                    "{label}: round-trip mismatch at [{k}]: got={back:?}, exp={vec:?}"
                );
            }
        }
    }

    #[test]
    fn r6_t1w5_orthonormal_basis_degenerate_and_collinear_axes() {
        type BasisCase = (&'static str, [f64; 3], Option<[f64; 3]>);
        let tilted = [1.0_f64, 2.0, 3.0];
        let perp = [-2.0_f64, 1.0, 0.0];
        let near_collinear = [
            tilted[0] + 1.0e-11 * perp[0],
            tilted[1] + 1.0e-11 * perp[1],
            tilted[2] + 1.0e-11 * perp[2],
        ];
        let cases: &[BasisCase] = &[
            ("zero_l_none", [0.0, 0.0, 0.0], None),
            ("tiny_l_none", [1.0e-15, 0.0, 0.0], None),
            ("nan_l_none", [f64::NAN, 0.0, 0.0], None),
            ("inf_l_none", [f64::INFINITY, f64::NEG_INFINITY, 0.0], None),
            ("huge_l_x", [1.0e200, 0.0, 0.0], None),
            ("huge_l_diag", [f64::MAX, -f64::MAX, f64::MAX], None),
            ("pos_z_collinear_hint", [0.0, 0.0, 1.0], Some([0.0, 0.0, 1.0])),
            ("neg_z_antiparallel_hint", [0.0, 0.0, -1.0], Some([0.0, 0.0, 1.0])),
            ("tilted_parallel_hint", tilted, Some(tilted)),
            ("tilted_antiparallel_hint", tilted, Some([-1.0, -2.0, -3.0])),
            ("tilted_near_collinear_hint", tilted, Some(near_collinear)),
            ("tilted_zero_hint", tilted, Some([0.0, 0.0, 0.0])),
            ("tilted_nan_hint", tilted, Some([f64::NAN, 1.0, 0.0])),
            ("tilted_inf_hint", tilted, Some([f64::INFINITY, 0.0, 0.0])),
            ("nan_l_valid_hint", [f64::NAN, 0.0, 0.0], Some([1.0, 0.0, 0.0])),
        ];
        for &(label, l_vec, x_hint) in cases {
            assert_right_handed_orthonormal(build_orthonormal_frame(l_vec, x_hint), label);
        }
        // Huge finite spin axis must still align with +x rather than collapsing to [0, 0, 1] fallback.
        let huge_basis = build_orthonormal_frame([1.0e200, 0.0, 0.0], None);
        assert_eq!(huge_basis[2], [1.0, 0.0, 0.0]);
    }

    #[test]
    fn r6_t1w5_solve_frame_degenerate_nan_and_overflow_guards() {
        // 1. Empty snapshot returns None.
        let empty = GasSnapshot::load_preset("demo-cgm", Some(0)).unwrap_or_else(|| {
            let mut s = GasSnapshot::load_preset("demo-cgm", Some(8)).unwrap();
            s.x_kpc.clear();
            s.y_kpc.clear();
            s.z_kpc.clear();
            s.vx_kms.clear();
            s.vy_kms.clear();
            s.vz_kms.clear();
            s.mass_msun.clear();
            s.nh_cm3.clear();
            s.stars = None;
            s.black_holes = None;
            s
        });
        assert!(solve_galaxy_frame(&empty, &FrameOpts::default()).is_none());

        // 2. All-NaN positions (non-periodic and periodic) and zero/negative/NaN masses return None.
        let mut all_nan = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();
        all_nan.stars = None;
        all_nan.x_kpc.fill(f32::NAN);
        assert!(solve_galaxy_frame(&all_nan, &FrameOpts::default()).is_none());
        all_nan.meta.periodic = true;
        all_nan.meta.box_size_kpc = 100.0;
        assert!(solve_galaxy_frame(&all_nan, &FrameOpts::default()).is_none());

        let mut bad_mass = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();
        bad_mass.stars = None;
        for (i, m) in bad_mass.mass_msun.iter_mut().enumerate() {
            *m = match i % 3 {
                0 => 0.0,
                1 => -1.0e5,
                _ => f32::NAN,
            };
        }
        assert!(solve_galaxy_frame(&bad_mass, &FrameOpts::default()).is_none());

        // 3. Exact counter-rotating paired ring (L == 0) with NaN/collinear/zero meta.xhat.
        let mut zero_l = GasSnapshot::load_preset("demo-cgm", Some(128)).unwrap();
        zero_l.stars = None;
        for i in 0..zero_l.len() {
            let pair = i / 2;
            let phi = std::f64::consts::TAU * (pair as f64) / 64.0;
            let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
            zero_l.x_kpc[i] = (5.0 * phi.cos()) as f32;
            zero_l.y_kpc[i] = (5.0 * phi.sin()) as f32;
            zero_l.z_kpc[i] = 0.0;
            zero_l.vx_kms[i] = (sign * (-150.0 * phi.sin())) as f32;
            zero_l.vy_kms[i] = (sign * (150.0 * phi.cos())) as f32;
            zero_l.vz_kms[i] = 0.0;
            zero_l.mass_msun[i] = 1.0e5;
            zero_l.nh_cm3[i] = 1.0;
        }
        for bad_hint in [
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 1.0, 0.0],
        ] {
            zero_l.meta.xhat = bad_hint;
            let f = solve_galaxy_frame(&zero_l, &FrameOpts::default()).unwrap();
            assert!(f.center_kpc.iter().all(|c| c.abs() < 1.0e-5));
            assert!(f.vsys_kms.iter().all(|v| v.abs() < 1.0e-5));
            assert!(f.inclination_deg.is_finite() && (0.0..=180.0).contains(&f.inclination_deg));
            assert_right_handed_orthonormal([f.xhat, f.yhat, f.lhat], "zero_l_counter_rotating");
        }

        // 4. Mixed finite + NaN/Inf positions, velocities, masses + invalid FrameOpts fallbacks.
        let mut mixed = tilted_disk([10.0, -5.0, 3.0], [0.0, 0.6, 0.8], [40.0, -20.0, 10.0]);
        for i in (0..mixed.len()).step_by(17) {
            mixed.x_kpc[i] = f32::NAN;
            mixed.vy_kms[i] = f32::INFINITY;
            mixed.mass_msun[i] = f32::NAN;
        }
        let f_mixed = solve_galaxy_frame(
            &mixed,
            &FrameOpts {
                center_kpc: Some([f64::NAN, 0.0, 0.0]),
                radius_kpc: Some(-5.0),
                tracer: FrameTracer::ColdGas,
            },
        )
        .unwrap();
        assert!(f_mixed.center_kpc.iter().all(|v| v.is_finite()));
        assert!(f_mixed.vsys_kms.iter().all(|v| v.is_finite()));
        assert_right_handed_orthonormal([f_mixed.xhat, f_mixed.yhat, f_mixed.lhat], "mixed_nan");

        // 5. All particles coincident with non-finite velocities.
        let mut coincident = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        coincident.stars = None;
        coincident.x_kpc.fill(5.0);
        coincident.y_kpc.fill(-3.0);
        coincident.z_kpc.fill(2.0);
        coincident.vx_kms.fill(f32::NAN);
        coincident.vy_kms.fill(f32::INFINITY);
        coincident.vz_kms.fill(f32::NEG_INFINITY);
        coincident.mass_msun.fill(1.0e4);
        let f_coin = solve_galaxy_frame(&coincident, &FrameOpts::default()).unwrap();
        assert_eq!(f_coin.center_kpc, [5.0, -3.0, 2.0]);
        assert_eq!(f_coin.vsys_kms, [0.0, 0.0, 0.0]);
        assert_right_handed_orthonormal([f_coin.xhat, f_coin.yhat, f_coin.lhat], "coincident_nan_vel");

        // 6. Direct overflow guards on internal weighted-mean helpers (mass sum -> +Inf).
        let huge_pos = [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]];
        let huge_vel = [[10.0, 20.0, 30.0], [40.0, 50.0, 60.0]];
        let huge_mass = [1.0e308, 1.0e308];
        assert_eq!(weighted_mean_all(&huge_pos, &huge_mass), None);
        assert_eq!(
            weighted_mean_periodic(&[0, 1], &huge_pos, &huge_mass, [0.0; 3], None),
            None
        );
        assert_eq!(circular_weighted_mean_all(&huge_pos, &huge_mass, 100.0), None);
        let (_, vsys_ovf) =
            within_all_and_vsys(&huge_pos, &huge_vel, &huge_mass, [0.0; 3], 100.0, None);
        assert_eq!(vsys_ovf, [0.0; 3]);
    }

    #[test]
    fn r6_t1w5_apply_frame_round_trip_inverse_all_species() {
        let c0 = [37.5, -19.25, 64.0];
        let l0 = [0.3, -0.4, 0.866_025_403_784_438_6];
        let v0 = [125.0, -60.0, 35.0];
        let mut s = tilted_disk(c0, l0, v0);
        s.stars = Some(crate::snapshot::StarParticles {
            x_kpc: vec![38.0, 36.5],
            y_kpc: vec![-18.0, -20.0],
            z_kpc: vec![64.5, 63.0],
            vx_kms: vec![130.0, 120.0],
            vy_kms: vec![-50.0, -70.0],
            vz_kms: vec![30.0, 40.0],
            mass_msun: vec![1.0e5, 1.0e5],
            ..Default::default()
        });
        s.black_holes = Some(crate::snapshot::BlackHoleParticles {
            x_kpc: vec![37.5],
            y_kpc: vec![-19.25],
            z_kpc: vec![64.0],
            vx_kms: vec![125.0],
            vy_kms: vec![-60.0],
            vz_kms: vec![35.0],
            mass_msun: vec![1.0e7],
            ..Default::default()
        });
        let orig_x = s.x_kpc.clone();
        let orig_y = s.y_kpc.clone();
        let orig_z = s.z_kpc.clone();
        let orig_vx = s.vx_kms.clone();
        let orig_vy = s.vy_kms.clone();
        let orig_vz = s.vz_kms.clone();
        let st0 = s.stars.as_ref().unwrap().clone();
        let bh0 = s.black_holes.as_ref().unwrap().clone();

        let f = solve_galaxy_frame(&s, &FrameOpts::default()).unwrap();
        assert_right_handed_orthonormal([f.xhat, f.yhat, f.lhat], "tilted_disk_frame");

        s.apply_frame(&f);
        let inv = GalaxyFrame {
            center_kpc: [-f.center_kpc[0], -f.center_kpc[1], -f.center_kpc[2]],
            vsys_kms: [-f.vsys_kms[0], -f.vsys_kms[1], -f.vsys_kms[2]],
            ..f.clone()
        };
        s.apply_frame(&inv);

        for i in 0..s.len() {
            for (comp, got, exp) in [
                ("x", s.x_kpc[i], orig_x[i]),
                ("y", s.y_kpc[i], orig_y[i]),
                ("z", s.z_kpc[i], orig_z[i]),
                ("vx", s.vx_kms[i], orig_vx[i]),
                ("vy", s.vy_kms[i], orig_vy[i]),
                ("vz", s.vz_kms[i], orig_vz[i]),
            ] {
                assert!(
                    (got - exp).abs() <= 1.0e-4 * exp.abs().max(1.0),
                    "gas {comp} round-trip mismatch at {i}: got={got}, exp={exp}"
                );
            }
        }
        let st = s.stars.as_ref().unwrap();
        for i in 0..st.len() {
            for (got, exp) in [
                (st.x_kpc[i], st0.x_kpc[i]),
                (st.y_kpc[i], st0.y_kpc[i]),
                (st.z_kpc[i], st0.z_kpc[i]),
                (st.vx_kms[i], st0.vx_kms[i]),
                (st.vy_kms[i], st0.vy_kms[i]),
                (st.vz_kms[i], st0.vz_kms[i]),
            ] {
                assert!((got - exp).abs() <= 1.0e-4 * exp.abs().max(1.0));
            }
        }
        let bh = s.black_holes.as_ref().unwrap();
        for i in 0..bh.len() {
            for (got, exp) in [
                (bh.x_kpc[i], bh0.x_kpc[i]),
                (bh.y_kpc[i], bh0.y_kpc[i]),
                (bh.z_kpc[i], bh0.z_kpc[i]),
                (bh.vx_kms[i], bh0.vx_kms[i]),
                (bh.vy_kms[i], bh0.vy_kms[i]),
                (bh.vz_kms[i], bh0.vz_kms[i]),
            ] {
                assert!((got - exp).abs() <= 1.0e-4 * exp.abs().max(1.0));
            }
        }
    }
}
