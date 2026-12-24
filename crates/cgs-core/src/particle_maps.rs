//! Star particles (PartType4) as input to the 2D field maps.
//!
//! The map engine deposits "cells": a position, a smoothing support, a mass and a value. A star
//! view is a [`GasSnapshot`] whose cells are the star particles, so the kernels, projections,
//! weights, depth, smoothing and exports are the ones the gas maps use. Slots of that view:
//! `mass_msun` = stellar mass, `temp_k` = age [Gyr], `metallicity_zsun` = metallicity,
//! `sfr_msun_yr` = i-band luminosity (snapshot units), `nh_cm3` = 0 (so a cell's volume is the
//! sphere of diameter `hsml`).
//!
//! Dark matter (PartType1) is not kept by any loader: [`GasSnapshot`] has no dark-matter block,
//! so a dark-matter map is refused with that reason, never drawn from another particle type.

use crate::snapshot::GasSnapshot;
use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rayon::prelude::*;
use std::num::NonZero;

/// Neighbours whose farthest distance sets a missing smoothing length.
pub const KNN_HSML: usize = 32;
/// A loader writes this floor for a missing star smoothing length.
const HSML_FLOOR_KPC: f32 = 1.0e-3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParticleType {
    Gas,
    Star,
    Dm,
}

impl ParticleType {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "gas" | "parttype0" => Some(Self::Gas),
            "star" | "stars" | "parttype4" => Some(Self::Star),
            "dm" | "dark_matter" | "parttype1" => Some(Self::Dm),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Gas => "gas",
            Self::Star => "star",
            Self::Dm => "dm",
        }
    }
}

/// A per-particle quantity a star map can show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartQty {
    Mass,
    Age,
    Metallicity,
    Luminosity,
}

impl PartQty {
    pub const ALL: [PartQty; 4] = [Self::Mass, Self::Age, Self::Metallicity, Self::Luminosity];

    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "mass" => Some(Self::Mass),
            "age" => Some(Self::Age),
            "metallicity" | "z" => Some(Self::Metallicity),
            "luminosity" | "lum_i" => Some(Self::Luminosity),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Mass => "mass",
            Self::Age => "age",
            Self::Metallicity => "metallicity",
            Self::Luminosity => "luminosity",
        }
    }
}

/// Quantities present in the snapshot's star block (empty without stars).
pub fn star_fields(snap: &GasSnapshot) -> Vec<PartQty> {
    let Some(s) = snap.stars.as_ref().filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let n = s.len();
    let any = |v: &[f32], ok: fn(f32) -> bool| v.len() == n && v.iter().any(|&x| ok(x));
    let mut out = Vec::new();
    if any(&s.mass_msun, |x| x.is_finite() && x > 0.0) {
        out.push(PartQty::Mass);
    }
    if any(&s.age_gyr, |x| x.is_finite() && x >= 0.0) {
        out.push(PartQty::Age);
    }
    if any(&s.metallicity_zsun, |x| x.is_finite() && x > 0.0) {
        out.push(PartQty::Metallicity);
    }
    if any(&s.lum_i, |x| x.is_finite() && x > 0.0) {
        out.push(PartQty::Luminosity);
    }
    out
}

/// Particles of `ty` the snapshot holds.
pub fn particle_count(snap: &GasSnapshot, ty: ParticleType) -> usize {
    match ty {
        ParticleType::Gas => snap.len(),
        ParticleType::Star => snap.stars.as_ref().map_or(0, |s| s.len()),
        ParticleType::Dm => 0,
    }
}

/// Distance to the `k`-th nearest other particle, for every position (k-d tree, rayon).
/// With fewer than `k` neighbours the farthest one is used; a lone particle gets `lone_kpc`.
pub fn knn_hsml(pos: &[[f32; 3]], k: usize, lone_kpc: f32) -> Vec<f32> {
    if pos.len() < 2 {
        return vec![lone_kpc; pos.len()];
    }
    let tree = ImmutableKdTree::<f32, 3>::new_from_slice(pos).expect("kd-tree over finite positions");
    let q = NonZero::new((k + 1).min(pos.len())).expect("k + 1 >= 1");
    pos.par_iter()
        .map(|p| {
            let nb = tree.query(p).nearest_n::<SquaredEuclidean<f32>>(q).execute();
            nb.last().map_or(lone_kpc, |n| n.distance.sqrt())
        })
        .collect()
}

/// Star particles as map cells. Errors say plainly why a map cannot be made.
pub fn star_cells(snap: &GasSnapshot) -> Result<GasSnapshot, String> {
    let s = snap
        .stars
        .as_ref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "this snapshot has no star particles (PartType4)".to_string())?;
    let n = s.len();
    let col = |v: &[f32], fill: f32| if v.len() == n { v.to_vec() } else { vec![fill; n] };
    let finite_pos = |i: usize| s.x_kpc[i].is_finite() && s.y_kpc[i].is_finite() && s.z_kpc[i].is_finite();
    let mut hsml = col(&s.hsml_kpc, 0.0);
    let missing = |h: f32| !(h.is_finite() && h > HSML_FLOOR_KPC);
    if hsml.iter().any(|&h| missing(h)) {
        let idx: Vec<usize> = (0..n).filter(|&i| finite_pos(i)).collect();
        let pos: Vec<[f32; 3]> = idx.iter().map(|&i| [s.x_kpc[i], s.y_kpc[i], s.z_kpc[i]]).collect();
        let lone = (snap.meta.rvir_kpc as f32 * 0.01).max(0.1);
        let knn = knn_hsml(&pos, KNN_HSML, lone);
        for (j, &i) in idx.iter().enumerate() {
            if missing(hsml[i]) {
                hsml[i] = knn[j];
            }
        }
    }
    let zeros = vec![0.0f32; n];
    let mut view = GasSnapshot {
        // the kernel record describes the gas, not the stars
        meta: crate::snapshot::SnapshotMeta { gas_kernel: None,
        sf_gas: None, ..snap.meta.clone() },
        x_kpc: s.x_kpc.clone(),
        y_kpc: s.y_kpc.clone(),
        z_kpc: s.z_kpc.clone(),
        vx_kms: col(&s.vx_kms, 0.0),
        vy_kms: col(&s.vy_kms, 0.0),
        vz_kms: col(&s.vz_kms, 0.0),
        nh_cm3: zeros.clone(),
        temp_k: col(&s.age_gyr, f32::NAN),
        metallicity_zsun: col(&s.metallicity_zsun, f32::NAN),
        hsml_kpc: hsml,
        mass_msun: col(&s.mass_msun, 0.0),
        x_hi: zeros,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: col(&s.lum_i, f32::NAN),
        dust_msun: Vec::new(),
        stars: None,
        black_holes: None,
        element_abundances: None,
        eeos_hi: None,
    };
    view.meta.num_cells = n;
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::{render_field_map_opts, MapField, MapMethod, MapOpts, MapRequest, MapWeight};
    use crate::snapshot::StarParticles;

    fn lcg(seed: &mut u64) -> f64 {
        *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((*seed >> 33) as f64) / ((1u64 << 31) as f64)
    }

    /// An empty gas snapshot carrying `stars`.
    fn with_stars(stars: StarParticles) -> GasSnapshot {
        let mut snap = crate::maps::test_support::empty_gas("stars-only", 100.0);
        snap.stars = Some(stars);
        snap
    }

    fn stars(pos: &[[f32; 3]], mass: f32, h: f32) -> StarParticles {
        let n = pos.len();
        StarParticles {
            x_kpc: pos.iter().map(|p| p[0]).collect(),
            y_kpc: pos.iter().map(|p| p[1]).collect(),
            z_kpc: pos.iter().map(|p| p[2]).collect(),
            hsml_kpc: vec![h; n],
            lum_g: vec![1.0; n],
            lum_r: vec![1.0; n],
            lum_i: vec![2.0; n],
            mass_msun: vec![mass; n],
            age_gyr: vec![1.0; n],
            metallicity_zsun: vec![1.0; n],
            ..Default::default()
        }
    }

    fn request(snap: &GasSnapshot, field: PartQty, method: MapMethod, n_pix: usize) -> MapRequest {
        MapRequest {
            field: MapField::Particle(field),
            weight: MapWeight::Mass,
            method,
            camera: crate::projections::ProjectionCamera::from_view_name(snap, "xy"),
            half_extent_kpc: 40.0,
            box_rvir: None,
            depth_kpc: None,
            n_pix,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        }
    }

    fn opts(snap: &GasSnapshot) -> MapOpts {
        MapOpts { max_pix: 1024, center_kpc: Some(snap.effective_center_kpc()), ..Default::default() }
    }

    #[test]
    fn knn_hsml_matches_brute_force() {
        let mut seed = 7;
        let pos: Vec<[f32; 3]> =
            (0..300).map(|_| [lcg(&mut seed) as f32 * 50.0, lcg(&mut seed) as f32 * 50.0, lcg(&mut seed) as f32 * 50.0]).collect();
        let k = 8;
        let got = knn_hsml(&pos, k, 1.0);
        for (i, p) in pos.iter().enumerate() {
            let mut d: Vec<f32> = pos
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != i)
                .map(|(_, q)| ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt())
                .collect();
            d.sort_by(|a, b| a.partial_cmp(b).unwrap());
            assert!((got[i] - d[k - 1]).abs() < 1e-3, "star {i}: {} vs {}", got[i], d[k - 1]);
        }
    }

    #[test]
    fn missing_hsml_is_filled_and_given_hsml_is_kept() {
        let mut seed = 3;
        let pos: Vec<[f32; 3]> = (0..100).map(|_| [lcg(&mut seed) as f32 * 20.0, lcg(&mut seed) as f32 * 20.0, 0.0]).collect();
        let mut st = stars(&pos, 1e6, 0.5);
        st.hsml_kpc[10] = 0.0;
        st.hsml_kpc[11] = f32::NAN;
        let view = star_cells(&with_stars(st)).unwrap();
        assert_eq!(view.hsml_kpc[0], 0.5);
        for i in [10, 11] {
            assert!(view.hsml_kpc[i] > 0.5 && view.hsml_kpc[i].is_finite(), "{}", view.hsml_kpc[i]);
        }
    }

    #[test]
    fn column_mass_conserves_total_and_centroid() {
        let mut seed = 11;
        let pos: Vec<[f32; 3]> = (0..400)
            .map(|_| [(lcg(&mut seed) as f32 - 0.5) * 40.0, (lcg(&mut seed) as f32 - 0.5) * 40.0, (lcg(&mut seed) as f32 - 0.5) * 40.0])
            .collect();
        let snap = with_stars(stars(&pos, 2.5e5, 3.0));
        let view = star_cells(&snap).unwrap();
        let n = 80;
        let map = render_field_map_opts(&view, &request(&view, PartQty::Mass, MapMethod::Column, n), &opts(&snap)).unwrap();
        let pix = 2.0 * 40.0 / n as f64;
        let (mut tot, mut cx, mut cy) = (0.0, 0.0, 0.0);
        for (p, v) in map.values.iter().enumerate() {
            if v.is_finite() {
                let m = 10f64.powf(*v as f64) * pix * pix;
                tot += m;
                cx += m * (((p % n) as f64 + 0.5) * pix - 40.0);
                cy += m * (((p / n) as f64 + 0.5) * pix - 40.0);
            }
        }
        let expect = 400.0 * 2.5e5;
        assert!((tot / expect - 1.0).abs() < 2e-3, "mass {tot} vs {expect}");
        let (ex, ey) = (pos.iter().map(|p| p[0] as f64).sum::<f64>() / 400.0, pos.iter().map(|p| p[1] as f64).sum::<f64>() / 400.0);
        assert!((cx / tot - ex).abs() < 0.1 && (cy / tot - ey).abs() < 0.1, "({},{}) vs ({ex},{ey})", cx / tot, cy / tot);
        assert_eq!(map.unit, "log10(Msun kpc^-2)");
    }

    #[test]
    fn weighted_age_reads_each_stars_own_age() {
        let mut st = stars(&[[-20.0, 0.0, 0.0], [20.0, 0.0, 0.0]], 1e6, 2.0);
        st.age_gyr = vec![0.5, 9.0];
        let snap = with_stars(st);
        let view = star_cells(&snap).unwrap();
        let n = 80;
        let map = render_field_map_opts(&view, &request(&view, PartQty::Age, MapMethod::Weighted, n), &opts(&snap)).unwrap();
        let at = |x: f64| map.values[(n / 2) * n + ((x + 40.0) / 80.0 * n as f64) as usize];
        assert!((at(-20.0) - 0.5).abs() < 1e-4 && (at(20.0) - 9.0).abs() < 1e-4);
        assert_eq!(map.unit, "Gyr");
        assert!(!map.log);
    }

    #[test]
    fn mass_weight_with_unequal_masses_gives_the_weighted_mean_age() {
        // two stars on top of each other with ages 1 and 5 Gyr, masses 3:1 -> 2 Gyr
        let mut st = stars(&[[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]], 1.0, 4.0);
        st.mass_msun = vec![3e6, 1e6];
        st.age_gyr = vec![1.0, 5.0];
        let snap = with_stars(st);
        let view = star_cells(&snap).unwrap();
        let map = render_field_map_opts(&view, &request(&view, PartQty::Age, MapMethod::Weighted, 32), &opts(&snap)).unwrap();
        assert!((map.values[16 * 32 + 16] - 2.0).abs() < 1e-4, "{}", map.values[16 * 32 + 16]);
    }

    #[test]
    fn metallicity_and_luminosity_read_their_own_columns() {
        // ages differ from metallicities, masses differ from luminosities, so a mixed-up slot shows
        let mut st = stars(&[[-20.0, 0.0, 0.0], [20.0, 0.0, 0.0]], 1e6, 2.0);
        st.age_gyr = vec![0.5, 9.0];
        st.metallicity_zsun = vec![0.25, 2.0];
        st.lum_i = vec![3.0e3, 7.0e3];
        let snap = with_stars(st);
        let view = star_cells(&snap).unwrap();
        let n = 80;
        let at = |m: &crate::maps::FieldMap, x: f64| m.values[(n / 2) * n + ((x + 40.0) / 80.0 * n as f64) as usize];
        let z = render_field_map_opts(&view, &request(&view, PartQty::Metallicity, MapMethod::Weighted, n), &opts(&snap)).unwrap();
        assert!((at(&z, -20.0) - 0.25f32.log10()).abs() < 1e-4 && (at(&z, 20.0) - 2.0f32.log10()).abs() < 1e-4, "{} {}", at(&z, -20.0), at(&z, 20.0));
        let lum = render_field_map_opts(&view, &request(&view, PartQty::Luminosity, MapMethod::Column, n), &opts(&snap)).unwrap();
        let pix = 2.0 * 40.0 / n as f64;
        let tot: f64 = lum.values.iter().filter(|v| v.is_finite()).map(|v| 10f64.powf(*v as f64) * pix * pix).sum();
        assert!((tot / 1.0e4 - 1.0).abs() < 2e-3, "luminosity {tot} vs 1e4 (the stellar mass would give 2e6)");
        assert_eq!(lum.unit, "log10(i-band luminosity kpc^-2, snapshot units)");
        // a weighted map of these is logarithmic too, and its unit says so
        for qty in [PartQty::Mass, PartQty::Luminosity] {
            let m = render_field_map_opts(&view, &request(&view, qty, MapMethod::Weighted, n), &opts(&snap)).unwrap();
            assert!(m.log && m.unit.starts_with("log10("), "{} {}", m.log, m.unit);
        }
    }

    #[test]
    fn availability_is_reported_plainly() {
        let none = crate::maps::test_support::empty_gas("none", 100.0);
        assert!(star_cells(&none).unwrap_err().contains("no star particles"));
        assert!(star_fields(&none).is_empty());
        assert_eq!(particle_count(&none, ParticleType::Dm), 0);
        let mut st = stars(&[[0.0; 3], [1.0, 0.0, 0.0]], 1e6, 1.0);
        st.age_gyr.clear();
        st.lum_i = vec![0.0; 2];
        let snap = with_stars(st);
        assert_eq!(star_fields(&snap), vec![PartQty::Mass, PartQty::Metallicity]);
        assert_eq!(ParticleType::from_name("Stars"), Some(ParticleType::Star));
        assert_eq!(ParticleType::from_name("bh"), None);
    }
}
