//! Cell-size statistics of a map footprint: how fine the real cells are where a map looks.
//!
//! Used for the provenance of maps drawn from hosted cells. The support radius is the one the map
//! kernels use (`h` of `volume::cell_volume_and_h_kpc`, times `hsml_fac`), and a cell counts as in
//! view under the same overlap test as the exact-deposition work estimate in `maps.rs`: its
//! support sphere meets the view box (width, height, and the depth window along the line of sight).

use crate::projections::ProjectionCamera;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;

/// View box in the camera frame, as the map renderer resolves it.
pub struct SupportView<'a> {
    pub camera: &'a ProjectionCamera,
    /// Map centre in the snapshot frame [kpc] (before `shift_kpc`).
    pub center_kpc: [f64; 3],
    /// Centre shift `[right, up, los]` [kpc].
    pub shift_kpc: [f64; 3],
    pub half_x_kpc: f64,
    pub half_y_kpc: f64,
    /// Half depth window along the line of sight; `INFINITY` for the whole snapshot.
    pub half_depth_kpc: f64,
    pub hsml_fac: f64,
    /// Sky projections look all around the observer; only the distance cutoff (`half_depth_kpc`) applies.
    pub all_cells: bool,
}

/// Number of cells in view and the p10, p50, p90 of their support radius [kpc] (`None` when no
/// cell is in view). Percentile `p` is the sorted value at index `round(p/100 * (n-1))`.
pub fn cell_support_stats(snap: &GasSnapshot, v: &SupportView) -> (usize, Option<[f64; 3]>) {
    let (right, up, los) = (v.camera.right, v.camera.up, v.camera.los);
    let shift = [0, 1, 2].map(|k| v.shift_kpc[0] * right[k] + v.shift_kpc[1] * up[k] + v.shift_kpc[2] * los[k]);
    let mut h: Vec<f64> = (0..snap.len())
        .into_par_iter()
        .filter_map(|i| {
            let (_, h) = crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            let h = h * v.hsml_fac;
            let d = snap.delta_kpc([snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64], v.center_kpc);
            let d = [d[0] - shift[0], d[1] - shift[1], d[2] - shift[2]];
            if v.all_cells {
                // sky maps: the renderer drops cells whose near edge is beyond the largest distance
                let r = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                return (r - h <= v.half_depth_kpc).then_some(h);
            }
            let dot = |a: [f64; 3]| d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
            if dot(los).abs() - h > v.half_depth_kpc {
                return None;
            }
            let (u, w) = (dot(right), dot(up));
            if u + h < -v.half_x_kpc || u - h > v.half_x_kpc || w + h < -v.half_y_kpc || w - h > v.half_y_kpc {
                return None;
            }
            Some(h)
        })
        .collect();
    let n = h.len();
    if n == 0 {
        return (0, None);
    }
    h.par_sort_unstable_by(f64::total_cmp);
    let at = |p: f64| h[((p / 100.0) * (n - 1) as f64).round() as usize];
    (n, Some([at(10.0), at(50.0), at(90.0)]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Brute force with a different structure: nested loops over a plain Vec, percentile by sorting.
    fn brute(snap: &GasSnapshot, half: f64, half_depth: f64, hsml_fac: f64, shift: [f64; 3]) -> (usize, Option<[f64; 3]>) {
        let mut hs = Vec::new();
        for i in 0..snap.len() {
            let (_, h) = crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            let h = h * hsml_fac;
            let (x, y, z) = (snap.x_kpc[i] as f64 - shift[0], snap.y_kpc[i] as f64 - shift[1], snap.z_kpc[i] as f64 - shift[2]);
            // face view: right = x, up = y, los = z
            if z.abs() - h > half_depth || x.abs() - h > half || y.abs() - h > half {
                continue;
            }
            hs.push(h);
        }
        hs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        if hs.is_empty() {
            return (0, None);
        }
        let n = hs.len();
        let q = |p: f64| hs[(p / 100.0 * (n as f64 - 1.0)).round() as usize];
        (n, Some([q(10.0), q(50.0), q(90.0)]))
    }

    #[test]
    fn support_stats_match_brute_force() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(3000, 11);
        snap.meta.xhat = [1.0, 0.0, 0.0];
        snap.meta.yhat = [0.0, 1.0, 0.0];
        snap.meta.lhat = [0.0, 0.0, 1.0];
        snap.meta.periodic = false;
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        for (half, depth, fac, shift) in [
            (30.0, f64::INFINITY, 1.0, [0.0; 3]),
            (12.0, 10.0, 1.0, [3.0, -4.0, 2.0]),
            (50.0, 25.0, 2.5, [0.0, 5.0, 0.0]),
            (0.5, 1.0, 1.0, [100.0, 100.0, 0.0]),
        ] {
            let v = SupportView {
                camera: &cam,
                center_kpc: [0.0; 3],
                shift_kpc: shift,
                half_x_kpc: half,
                half_y_kpc: half,
                half_depth_kpc: depth,
                hsml_fac: fac,
                all_cells: false,
            };
            let got = cell_support_stats(&snap, &v);
            let want = brute(&snap, half, depth, fac, shift);
            assert_eq!(got.0, want.0, "count half={half}");
            assert_eq!(got.1, want.1, "percentiles half={half}");
        }
    }

    #[test]
    fn support_stats_empty_view_is_none_and_all_cells_counts_everything() {
        let snap = GasSnapshot::generate_synthetic_cgm(500, 3);
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        let mut v = SupportView {
            camera: &cam, center_kpc: [1.0e6; 3], shift_kpc: [0.0; 3], half_x_kpc: 1.0, half_y_kpc: 1.0,
            half_depth_kpc: f64::INFINITY, hsml_fac: 1.0, all_cells: false,
        };
        assert_eq!(cell_support_stats(&snap, &v), (0, None));
        v.all_cells = true;
        assert_eq!(cell_support_stats(&snap, &v).0, snap.len());
    }

    #[test]
    fn sky_support_applies_the_distance_cutoff_like_the_renderer() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(3000, 11);
        snap.meta.periodic = false;
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        for (depth, fac, shift) in [(40.0, 1.0, [0.0; 3]), (15.0, 2.0, [3.0, -4.0, 2.0])] {
            let v = SupportView {
                camera: &cam, center_kpc: [0.0; 3], shift_kpc: shift, half_x_kpc: 1.0, half_y_kpc: 1.0,
                half_depth_kpc: depth, hsml_fac: fac, all_cells: true,
            };
            let s = [0, 1, 2].map(|k| shift[0] * cam.right[k] + shift[1] * cam.up[k] + shift[2] * cam.los[k]);
            let mut hs: Vec<f64> = (0..snap.len())
                .filter_map(|i| {
                    let (_, h) = crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
                    let h = h * fac;
                    let d = snap.delta_kpc([snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64], [0.0; 3]);
                    let r = ((d[0] - s[0]).powi(2) + (d[1] - s[1]).powi(2) + (d[2] - s[2]).powi(2)).sqrt();
                    (r - h <= depth).then_some(h)
                })
                .collect();
            hs.sort_by(f64::total_cmp);
            assert!(hs.len() < snap.len() && !hs.is_empty(), "cutoff must bite: {}", hs.len());
            let got = cell_support_stats(&snap, &v);
            assert_eq!(got.0, hs.len());
            let q = |p: f64| hs[(p / 100.0 * (hs.len() as f64 - 1.0)).round() as usize];
            assert_eq!(got.1, Some([q(10.0), q(50.0), q(90.0)]));
        }
    }
}
