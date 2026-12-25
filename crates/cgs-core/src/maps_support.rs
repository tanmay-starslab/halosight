//! Cell-size statistics of a map footprint: how fine the real cells are where a map looks.
//!
//! Used for the provenance of maps drawn from hosted cells. The support radius is the one the map
//! kernels use ([`GasSupport`], times `hsml_fac`), and a cell counts as in
//! view under the same overlap test as the exact-deposition work estimate in `maps.rs`: its
//! support sphere meets the view box (width, height, and the depth window along the line of sight).

use crate::kernel_ray::{CellBoxes, GasKernel, SmoothingKernel};
use crate::projections::ProjectionCamera;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;

/// Which support radius a map spreads a gas element over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SupportRule {
    /// The recorded kernel support radius of particle data, the one its sightlines use
    /// ([`GasKernel`]); recorded grid cells are drawn as their boxes; [`Self::Cell`] for everything else.
    #[default]
    Auto,
    /// Two cell radii, whatever the data. The stored `hsml` is used where it is larger, but not for
    /// particle data with a kernel record, whose `hsml` may be the kernel support radius.
    Cell,
}

/// Volume and support radius of the gas elements of a map. Particle data with a kernel record has
/// the volume its sightlines use, so a map pixel and a ray through it hold the same column.
pub(crate) struct GasSupport<'a> {
    snap: &'a GasSnapshot,
    record: Option<&'a GasKernel>,
    rule: SupportRule,
    /// Set when the elements are drawn as their own boxes ([`Self::with_boxes`]).
    pub(crate) boxes: Option<CellBoxes>,
}

impl<'a> GasSupport<'a> {
    pub(crate) fn new(snap: &'a GasSnapshot, rule: SupportRule) -> Self {
        let record = snap.meta.gas_kernel.as_ref().filter(|g| g.is_usable());
        Self { snap, record, rule, boxes: None }
    }

    /// Draw recorded grid cells as their boxes. An `hsml_fac` other than 1 or a smoothing preset
    /// asks for a kernel, and gets one.
    pub(crate) fn with_boxes(mut self, hsml_fac: f64) -> Self {
        self.boxes = (self.rule == SupportRule::Auto && hsml_fac == 1.0).then(|| CellBoxes::of(self.snap)).flatten();
        self
    }

    /// Why recorded grid cells are drawn with round kernels, when they are.
    pub(crate) fn kernel_reason(&self) -> Option<String> {
        let g = self.snap.meta.gas_kernel.as_ref().filter(|g| g.kernel == SmoothingKernel::Cube)?;
        Some(match () {
            _ if self.boxes.is_some() => return None,
            _ if g.has_map_boxes() => "a smoothing factor or preset was requested".to_string(),
            _ if g.sampling_factor != 1.0 => format!("one grid cell in {:.3} was loaded, so the boxes leave gaps", g.sampling_factor),
            _ => format!("the grid cells of this data are not known cubes: {}", g.source),
        })
    }

    /// Centre [kpc] of element `i`, where the map draws it.
    #[inline]
    pub(crate) fn centre_kpc(&self, i: usize) -> [f64; 3] {
        let s = self.snap;
        match &self.boxes {
            Some(b) => b.box_centre(s, i),
            None => [s.x_kpc[i] as f64, s.y_kpc[i] as f64, s.z_kpc[i] as f64],
        }
    }

    /// Volume [kpc^3] and support radius [kpc] of element `i` (half the diagonal of a box).
    #[inline]
    pub(crate) fn volume_and_h_kpc(&self, i: usize) -> (f64, f64) {
        let s = self.snap;
        if let Some(side) = self.boxes.as_ref().and_then(|b| b.side(s, i)) {
            return (side * side * side, 0.75_f64.sqrt() * side);
        }
        match self.record.and_then(|g| g.radius_and_volume(s, i)) {
            Some((h, v)) if self.rule == SupportRule::Auto => (v, h),
            Some((_, v)) => (v, crate::clipmap::gas_kernel_kpc(v)),
            None => crate::volume::cell_volume_and_h_kpc_xh(
                s.mass_msun[i],
                s.nh_cm3[i],
                s.hsml_kpc[i],
                s.cell_x_h(i),
            ),
        }
    }

    /// Projected kernel at `q = r / h`, 1 at the centre: the recorded shape with its own radius,
    /// else the cubic spline.
    pub(crate) fn projected_weight(&self) -> impl Fn(f64) -> f64 + Copy {
        let shape = match self.record {
            Some(g) if self.rule == SupportRule::Auto => g.kernel,
            _ => SmoothingKernel::CubicSpline,
        };
        let inv_centre = 1.0 / shape.column(0.0);
        move |q| match shape {
            SmoothingKernel::CubicSpline => crate::sph_deposit::projected_cubic_spline_weight(q),
            k => k.column(q) * inv_centre,
        }
    }
}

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
    pub support: SupportRule,
    /// Sky projections look all around the observer; only the distance cutoff (`half_depth_kpc`) applies.
    pub all_cells: bool,
}

/// Minimum squared norm accepted for camera basis vectors when projection geometry uses them.
const MIN_AXIS_NORM_SQ: f64 = 1e-24;

/// Number of cells in view and the p10, p50, p90 of their support radius [kpc] (`None` when no
/// cell is in view or view parameters are invalid). Percentile `p` is the sorted value at index
/// `round(p/100 * (n-1))`.
pub fn cell_support_stats(snap: &GasSnapshot, v: &SupportView) -> (usize, Option<[f64; 3]>) {
    let (right, up, los) = (v.camera.right, v.camera.up, v.camera.los);
    let axes = [right, up, los];
    if !axes.iter().all(|ax| ax.iter().all(|c| c.is_finite())) {
        return (0, None);
    }
    let need_axes_nonzero = !v.all_cells || v.shift_kpc.iter().any(|&c| c != 0.0);
    if need_axes_nonzero
        && !axes.iter().all(|ax| {
            let n2 = ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2];
            n2.is_finite() && n2 > MIN_AXIS_NORM_SQ
        })
    {
        return (0, None);
    }
    if !v.center_kpc.iter().all(|c| c.is_finite())
        || !v.shift_kpc.iter().all(|c| c.is_finite())
        || !v.hsml_fac.is_finite()
        || v.hsml_fac < 0.0
        || v.half_depth_kpc.is_nan()
        || v.half_depth_kpc < 0.0
    {
        return (0, None);
    }
    if !v.all_cells
        && (!v.half_x_kpc.is_finite()
            || v.half_x_kpc < 0.0
            || !v.half_y_kpc.is_finite()
            || v.half_y_kpc < 0.0)
    {
        return (0, None);
    }
    let shift = [0, 1, 2].map(|k| v.shift_kpc[0] * right[k] + v.shift_kpc[1] * up[k] + v.shift_kpc[2] * los[k]);
    if !shift.iter().all(|c| c.is_finite()) {
        return (0, None);
    }
    let n_cells = [
        snap.x_kpc.len(),
        snap.y_kpc.len(),
        snap.z_kpc.len(),
        snap.mass_msun.len(),
        snap.nh_cm3.len(),
        snap.hsml_kpc.len(),
    ]
    .into_iter()
    .min()
    .unwrap_or(0);
    let support = GasSupport::new(snap, v.support).with_boxes(v.hsml_fac);
    let mut h: Vec<f64> = (0..n_cells)
        .into_par_iter()
        .filter_map(|i| {
            let pos = support.centre_kpc(i);
            if !pos.iter().all(|c| c.is_finite()) {
                return None;
            }
            let (_, h) = support.volume_and_h_kpc(i);
            let h = h * v.hsml_fac;
            if !h.is_finite() || h < 0.0 {
                return None;
            }
            let d = snap.delta_kpc(pos, v.center_kpc);
            let d = [d[0] - shift[0], d[1] - shift[1], d[2] - shift[2]];
            if !d.iter().all(|c| c.is_finite()) {
                return None;
            }
            if v.all_cells {
                // sky maps: the renderer drops cells whose near edge is beyond the largest distance
                let r_raw = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                let r = if r_raw.is_finite() {
                    r_raw
                } else {
                    d[0].hypot(d[1]).hypot(d[2])
                };
                return (r.is_finite() && r - h <= v.half_depth_kpc).then_some(h);
            }
            let dot = |a: [f64; 3]| d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
            let los_d = dot(los);
            if !los_d.is_finite() || los_d.abs() - h > v.half_depth_kpc {
                return None;
            }
            let (u, w) = (dot(right), dot(up));
            if !u.is_finite()
                || !w.is_finite()
                || u + h < -v.half_x_kpc
                || u - h > v.half_x_kpc
                || w + h < -v.half_y_kpc
                || w - h > v.half_y_kpc
            {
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
    let at = |p: f64| {
        let idx = ((p / 100.0) * (n - 1) as f64).round();
        let idx = if idx.is_finite() {
            (idx.clamp(0.0, (n - 1) as f64) as usize).min(n - 1)
        } else {
            0
        };
        h[idx]
    };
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

    /// Without a kernel record or a stored hydrogen fraction both rules are the old one, bit for bit.
    #[test]
    fn cells_without_records_keep_their_volume_and_support() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(500, 3);
        assert!(snap.meta.gas_kernel.is_none() && !snap.has_cell_x_h(0));
        snap.hsml_kpc[7] = 500.0;
        snap.nh_cm3[8] = 0.0;
        for rule in [SupportRule::Auto, SupportRule::Cell] {
            let g = GasSupport::new(&snap, rule);
            for i in 0..snap.len() {
                let (v, h) = crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
                let (v1, h1) = g.volume_and_h_kpc(i);
                assert_eq!((v.to_bits(), h.to_bits()), (v1.to_bits(), h1.to_bits()), "cell {i}");
            }
        }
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
                hsml_fac: fac, support: SupportRule::Auto,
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
            half_depth_kpc: f64::INFINITY, hsml_fac: 1.0, support: SupportRule::Auto, all_cells: false,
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
                half_depth_kpc: depth, hsml_fac: fac, support: SupportRule::Auto, all_cells: true,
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

    #[test]
    fn support_stats_rejects_malformed_view_parameters() {
        let snap = GasSnapshot::generate_synthetic_cgm(64, 7);
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        let base = SupportView {
            camera: &cam,
            center_kpc: [0.0; 3],
            shift_kpc: [0.0; 3],
            half_x_kpc: 50.0,
            half_y_kpc: 50.0,
            half_depth_kpc: f64::INFINITY,
            hsml_fac: 1.0, support: SupportRule::Auto,
            all_cells: false,
        };
        assert_eq!(cell_support_stats(&snap, &SupportView { center_kpc: [f64::NAN, 0.0, 0.0], ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { shift_kpc: [f64::INFINITY, 0.0, 0.0], ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { half_x_kpc: f64::NAN, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { half_y_kpc: -1.0, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { half_depth_kpc: f64::NAN, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { half_depth_kpc: -0.1, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { half_depth_kpc: f64::NEG_INFINITY, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { hsml_fac: f64::NAN, support: SupportRule::Auto, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { hsml_fac: -1.0, support: SupportRule::Auto, ..base }), (0, None));
        assert_eq!(cell_support_stats(&snap, &SupportView { hsml_fac: f64::INFINITY, support: SupportRule::Auto, ..base }), (0, None));

        let zero_cam = ProjectionCamera { right: [0.0; 3], up: [0.0; 3], los: [0.0; 3], view_label: "zero" };
        assert_eq!(cell_support_stats(&snap, &SupportView { camera: &zero_cam, ..base }), (0, None));
        assert_eq!(
            cell_support_stats(&snap, &SupportView { camera: &zero_cam, all_cells: true, shift_kpc: [1.0, 0.0, 0.0], ..base }),
            (0, None)
        );
        // Sky views ignore ortho box extents when shift is zero and camera is finite.
        let sky_nan_box = SupportView { half_x_kpc: f64::NAN, half_y_kpc: -5.0, all_cells: true, ..base };
        assert_eq!(cell_support_stats(&snap, &sky_nan_box).0, snap.len());

        let nan_cam = ProjectionCamera { right: [f64::NAN, 0.0, 0.0], up: [0.0, 1.0, 0.0], los: [0.0, 0.0, 1.0], view_label: "nan" };
        assert_eq!(cell_support_stats(&snap, &SupportView { camera: &nan_cam, all_cells: true, ..base }), (0, None));
    }

    #[test]
    fn support_stats_skips_non_finite_cells_and_handles_large_radii() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 1);
        snap.meta.periodic = false;
        snap.x_kpc = vec![0.0, f32::NAN, f32::INFINITY, 1.0];
        snap.y_kpc = vec![0.0, 0.0, 0.0, 0.0];
        snap.z_kpc = vec![0.0, 0.0, 0.0, 0.0];
        snap.mass_msun = vec![1.0e5; 4];
        snap.nh_cm3 = vec![1.0e-3; 4];
        snap.hsml_kpc = vec![2.0, 2.0, 2.0, 2.0];
        let cam = ProjectionCamera { right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], los: [0.0, 0.0, 1.0], view_label: "face" };
        let v = SupportView {
            camera: &cam,
            center_kpc: [0.0; 3],
            shift_kpc: [0.0; 3],
            half_x_kpc: 10.0,
            half_y_kpc: 10.0,
            half_depth_kpc: f64::INFINITY,
            hsml_fac: 1.0, support: SupportRule::Auto,
            all_cells: false,
        };
        let (n, pcts) = cell_support_stats(&snap, &v);
        assert_eq!(n, 2);
        assert!(pcts.unwrap().iter().all(|p| p.is_finite() && *p > 0.0));

        // Huge finite center overflows d^2; hypot fallback stays finite and applies the cutoff honestly.
        let far_sky = SupportView {
            center_kpc: [1.0e200, 0.0, 0.0],
            half_depth_kpc: 10.0,
            all_cells: true,
            ..v
        };
        assert_eq!(cell_support_stats(&snap, &far_sky), (0, None));
        let far_sky_inf = SupportView {
            center_kpc: [1.0e200, 0.0, 0.0],
            half_depth_kpc: f64::INFINITY,
            all_cells: true,
            ..v
        };
        assert_eq!(cell_support_stats(&snap, &far_sky_inf).0, 2);

        // Overflowing h * hsml_fac skips the cell rather than poisoning percentiles with Inf.
        let huge_fac = SupportView { hsml_fac: 1.0e308, support: SupportRule::Auto, ..v };
        assert_eq!(cell_support_stats(&snap, &huge_fac), (0, None));
    }

    #[test]
    fn support_stats_handles_mismatched_snapshot_vectors_and_single_cell() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(8, 2);
        snap.meta.periodic = false;
        let cam = ProjectionCamera { right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], los: [0.0, 0.0, 1.0], view_label: "face" };
        let v = SupportView {
            camera: &cam,
            center_kpc: [0.0; 3],
            shift_kpc: [0.0; 3],
            half_x_kpc: 1.0e6,
            half_y_kpc: 1.0e6,
            half_depth_kpc: f64::INFINITY,
            hsml_fac: 1.0, support: SupportRule::Auto,
            all_cells: false,
        };
        snap.mass_msun.truncate(1);
        let (n, pcts) = cell_support_stats(&snap, &v);
        assert_eq!(n, 1);
        let [p10, p50, p90] = pcts.unwrap();
        assert!(p10.is_finite() && p10 == p50 && p50 == p90);

        snap.nh_cm3.clear();
        assert_eq!(cell_support_stats(&snap, &v), (0, None));
    }
}
