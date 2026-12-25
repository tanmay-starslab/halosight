//! 2D maps from a bricked pack: read only the bricks whose cells can change a pixel.
//!
//! The map renderer (`maps::render_field_map_opts`) lets a cell touch the image only when its
//! kernel support meets the view slab: along the line of sight `|d_los| - h <= half_depth`, and
//! in the image plane `|u| - r <= half_x`, `|v| - r <= half_y`, with `h = H * hsml_fac`
//! (`H` from `maps_support::GasSupport`) and `r` one of `min(max(h, 1.35 pix), 24 pix)`
//! (fast deposition), `h` (exact) or 0 (histo). A brick is read when its seed bounding box,
//! tested against the slab inflated by `max(h, 1.35 pix)` (its largest `h`) in the image plane
//! and by `h` along the line of sight, can hold such a cell. That bound is the largest of the
//! three, so it holds for every deposition, and it is also exactly the overlap test of
//! `maps_support::cell_support_stats`, so the provenance statistics equal those of the full
//! snapshot. The pixels equal those of the full snapshot; the cells read keep the pack's
//! (Morton) order.

use crate::bricked::{insert_fetched, BrickedPack, Fetch};
use crate::maps_support::SupportRule;
use crate::snapshot::GasSnapshot;
use std::collections::BTreeMap;

/// Minimum squared norm accepted for map camera basis vectors (`right`, `up`, `los`).
const MIN_AXIS_NORM_SQ: f64 = 1e-24;

/// The view slab as the renderer resolves it. All lengths in kpc.
#[derive(Debug, Clone)]
pub struct MapFootprint {
    /// Map centre in the snapshot frame before `shift_kpc` (the renderer's `center_kpc`).
    pub center_kpc: [f64; 3],
    /// Centre shift `[right, up, los]`.
    pub shift_kpc: [f64; 3],
    pub right: [f64; 3],
    pub up: [f64; 3],
    pub los: [f64; 3],
    pub half_x_kpc: f64,
    pub half_y_kpc: f64,
    /// `INFINITY` for the whole depth.
    pub half_depth_kpc: f64,
    /// Output pixel size `2 half_x / n_pix_x`.
    pub pix_kpc: f64,
    pub hsml_fac: f64,
    pub support: SupportRule,
    /// Sky projections cull by distance from the observer, not by the image box.
    pub sky: bool,
    /// `voronoi_slice` takes the nearest seed of every pixel from all cells.
    pub voronoi_slice: bool,
}

#[derive(Debug)]
pub enum MapLoadError {
    /// The pack predates map support (no per-brick kernel bound): write it again.
    NeedsRepack,
    /// A map kind the slab test cannot bound (sky projections, Voronoi slices).
    Unsupported(&'static str),
    /// The box wraps around; the slab test does not.
    Periodic,
    BadFootprint(String),
    /// The slab holds more brick bytes than the cap.
    TooLarge { bytes: u64, cap: u64, bricks: usize },
    Fetch(String),
}

impl std::fmt::Display for MapLoadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NeedsRepack => write!(f, "this pack has no per-brick kernel bound; write it again with brick_pack"),
            Self::Unsupported(m) => write!(f, "{m} maps need the whole object, not a bricked footprint"),
            Self::Periodic => write!(f, "periodic boxes are not served as bricked maps"),
            Self::BadFootprint(m) => write!(f, "{m}"),
            Self::TooLarge { bytes, cap, bricks } => {
                write!(f, "the view needs {bricks} bricks, {bytes} bytes, above the {cap} byte cap")
            }
            Self::Fetch(m) => write!(f, "{m}"),
        }
    }
}

/// What a map needed from the pack.
pub struct MapCells {
    pub snapshot: GasSnapshot,
    pub bricks_used: usize,
    pub bricks_total: usize,
    /// Bytes of the bricks held (cached and fetched together).
    pub bytes: u64,
}

impl BrickedPack {
    /// Bricks that can hold a cell touching the slab, ascending.
    pub fn map_bricks(&self, fp: &MapFootprint) -> Result<Vec<usize>, MapLoadError> {
        self.map_ready()?;
        if fp.sky {
            return Err(MapLoadError::Unsupported("sky projection"));
        }
        if fp.voronoi_slice {
            return Err(MapLoadError::Unsupported("voronoi_slice"));
        }
        let ok = |v: f64| v.is_finite() && v >= 0.0;
        let axes = [fp.right, fp.up, fp.los];
        let axes_ok = axes.iter().all(|ax| {
            let n2 = ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2];
            ax.iter().all(|v| v.is_finite()) && n2.is_finite() && n2 > MIN_AXIS_NORM_SQ
        });
        if !(ok(fp.half_x_kpc) && ok(fp.half_y_kpc) && ok(fp.pix_kpc) && fp.pix_kpc > 0.0 && ok(fp.hsml_fac) && fp.half_depth_kpc >= 0.0)
            || !fp.center_kpc.iter().chain(&fp.shift_kpc).all(|v| v.is_finite())
            || !axes_ok
        {
            return Err(MapLoadError::BadFootprint("non-finite, zero-axis, or negative view size".into()));
        }
        let shift: [f64; 3] = std::array::from_fn(|k| {
            fp.shift_kpc[0] * fp.right[k] + fp.shift_kpc[1] * fp.up[k] + fp.shift_kpc[2] * fp.los[k]
        });
        let c: [f64; 3] = std::array::from_fn(|k| fp.center_kpc[k] + shift[k]);
        if !shift.iter().all(|v| v.is_finite()) || !c.iter().all(|v| v.is_finite()) {
            return Err(MapLoadError::BadFootprint("view center overflows finite range".into()));
        }
        // The packed bound holds `max(2 r_cell, hsml)` at the default hydrogen fraction; a cell's own
        // fraction, at most 1, widens it by the cube root. A recorded kernel reaches further, a grid cell to its corners.
        let has_x_h = self.meta.columns.iter().any(|c| c == "h");
        let cell_fac = if has_x_h { (1.0 / crate::ionization::X_H_DEFAULT).cbrt() } else { 1.0 };
        let kernel_fac = match &self.meta.snapshot.gas_kernel {
            Some(g) if fp.support == SupportRule::Auto => g.map_reach_per_hsml() * (1.0 + 1e-6),
            _ => 0.0,
        };
        let mut out = Vec::new();
        for (i, b) in self.dir.bricks.iter().enumerate() {
            if (0..3).any(|k| {
                !b.bbox_min[k].is_finite()
                    || !b.bbox_max[k].is_finite()
                    || b.bbox_min[k] > b.bbox_max[k]
            }) {
                return Err(MapLoadError::Fetch(format!("brick {i} has corrupt bounding box")));
            }
            let h = (self.meta.brick_max_map_h_kpc[i] as f64 * cell_fac)
                .max(self.meta.brick_max_size_kpc.get(i).map_or(0.0, |&s| s as f64 * kernel_fac))
                * fp.hsml_fac;
            let r = h.max(1.35 * fp.pix_kpc);
            // slab half sizes along right, up, los for this brick
            let a = [fp.half_x_kpc + r, fp.half_y_kpc + r, fp.half_depth_kpc + h];
            let cc: [f64; 3] = std::array::from_fn(|k| 0.5 * (b.bbox_min[k] as f64 + b.bbox_max[k] as f64));
            let e: [f64; 3] = std::array::from_fn(|k| 0.5 * (b.bbox_max[k] as f64 - b.bbox_min[k] as f64));
            let d: [f64; 3] = std::array::from_fn(|k| cc[k] - c[k]);
            let slack = 1e-6 + 1e-9 * (d.iter().map(|v| v.abs()).sum::<f64>() + e.iter().sum::<f64>());
            // view axes: |d . axis| <= a + sum |axis_k| e_k
            let mut hit = true;
            for (ax, &half) in axes.iter().zip(&a) {
                let dist = (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]).abs();
                let rad = (0..3).map(|k| ax[k].abs() * e[k]).sum::<f64>();
                if h.is_finite()
                    && dist.is_finite()
                    && rad.is_finite()
                    && slack.is_finite()
                    && dist > half + rad + slack
                {
                    hit = false;
                    break;
                }
            }
            // world axes: |d_k| <= e_k + sum a_j |axis_j,k| (an infinite depth reaches everywhere)
            if hit && a[2].is_finite() {
                for k in 0..3 {
                    let rad = (0..3).map(|j| a[j] * axes[j][k].abs()).sum::<f64>();
                    if d[k].is_finite()
                        && rad.is_finite()
                        && slack.is_finite()
                        && d[k].abs() > e[k] + rad + slack
                    {
                        hit = false;
                        break;
                    }
                }
            }
            if hit {
                out.push(i);
            }
        }
        Ok(out)
    }

    /// Fetch the bricks of `fp` (at most `max_bytes` of them) and assemble their cells.
    pub fn resolve_map(&self, fp: &MapFootprint, max_bytes: u64, fetch: &mut Fetch) -> Result<MapCells, MapLoadError> {
        let ids = self.map_bricks(fp)?;
        let bytes = ids.iter().try_fold(0u64, |acc, &i| {
            let (a, z) = self
                .checked_span(i)
                .ok_or_else(|| MapLoadError::Fetch(format!("brick {i} span is invalid or overflows u64")))?;
            acc.checked_add(z - a)
                .ok_or_else(|| MapLoadError::Fetch("brick byte total overflows u64".into()))
        })?;
        if bytes > max_bytes {
            return Err(MapLoadError::TooLarge { bytes, cap: max_bytes, bricks: ids.len() });
        }
        let mut got = BTreeMap::new();
        if !ids.is_empty() {
            let fetched = fetch(&ids).map_err(MapLoadError::Fetch)?;
            insert_fetched(self, fetched, &ids, &mut got).map_err(MapLoadError::Fetch)?;
        }
        let snapshot = self.assemble_map(&got).map_err(MapLoadError::Fetch)?;
        Ok(MapCells { snapshot, bricks_used: ids.len(), bricks_total: self.dir.bricks.len(), bytes })
    }

    /// The cells of `got` as a snapshot for the map renderer: the pack's bulk velocity of the
    /// FULL snapshot is kept (the subset's own would differ).
    pub fn assemble_map(&self, got: &BTreeMap<usize, std::sync::Arc<Vec<u8>>>) -> Result<GasSnapshot, String> {
        let mut snapshot = self.assemble(got)?;
        snapshot.meta.vsys_kms = self.meta.bulk_velocity_kms.or(snapshot.meta.vsys_kms);
        Ok(snapshot)
    }

    /// Whether this pack can serve maps at all (written with the per-brick kernel bound, not periodic).
    pub fn map_ready(&self) -> Result<(), MapLoadError> {
        if self.meta.brick_max_map_h_kpc.len() != self.dir.bricks.len()
            || !self.meta.brick_max_map_h_kpc.iter().all(|v| v.is_finite() && *v >= 0.0)
        {
            return Err(MapLoadError::NeedsRepack);
        }
        if self.meta.snapshot.periodic {
            return Err(MapLoadError::Periodic);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bricked::{write_pack, Fetched, DATA_FILE, INDEX_FILE, META_FILE};
    use crate::maps::*;
    use crate::projections::ProjectionCamera;
    use std::sync::Arc;

    struct Rng(u64);
    impl Rng {
        fn f(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
        fn range(&mut self, a: f64, b: f64) -> f64 {
            a + (b - a) * self.f()
        }
    }


    /// Append a copy of cell `i` to every column; returns its index.
    fn dup_cell(g: &mut GasSnapshot, i: usize) -> usize {
        for col in [&mut g.x_kpc, &mut g.y_kpc, &mut g.z_kpc, &mut g.vx_kms, &mut g.vy_kms, &mut g.vz_kms, &mut g.nh_cm3, &mut g.temp_k, &mut g.metallicity_zsun, &mut g.hsml_kpc, &mut g.mass_msun, &mut g.x_hi, &mut g.ne_cm3] {
            let v = col[i];
            col.push(v);
        }
        let e = g.element_abundances.as_mut().unwrap();
        for col in [&mut e.c_frac, &mut e.n_frac, &mut e.o_frac, &mut e.ne_frac, &mut e.mg_frac, &mut e.si_frac, &mut e.fe_frac, &mut e.h_frac] {
            let v = col[i];
            col.push(v);
        }
        g.meta.num_cells = g.x_kpc.len();
        g.x_kpc.len() - 1
    }

    /// Halo-like cloud plus a few huge cells (their support reaches far beyond their seed).
    pub(crate) fn world(n: usize) -> GasSnapshot {
        let mut g = crate::bricked::tests::cloud(n);
        let mut r = Rng(99);
        for k in 0..12 {
            let i = k * 7;
            let (x, y, z) = (g.x_kpc[i], g.y_kpc[i], g.z_kpc[i]);
            let j = dup_cell(&mut g, i);
            // seeds in the outskirts, radius 25 to 45 kpc
            g.x_kpc[j] = x * 0.9 + r.range(-3.0, 3.0) as f32;
            g.y_kpc[j] = y * 0.9;
            g.z_kpc[j] = z * 0.9;
            g.hsml_kpc[j] = r.range(25.0, 45.0) as f32;
            g.mass_msun[j] = 1e5 * g.hsml_kpc[j].powi(3);
            g.nh_cm3[j] = 1e-5;
        }
        g
    }

    pub(crate) struct Packed {
        pub pack: BrickedPack,
        pub data: Vec<u8>,
        pub dir: std::path::PathBuf,
    }
    impl Drop for Packed {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
    pub(crate) fn packed(snap: &GasSnapshot, brick: usize, tag: &str) -> Packed {
        let dir = std::env::temp_dir().join(format!("cgsb_map_{}_{tag}", std::process::id()));
        write_pack(snap, &dir, brick).unwrap();
        let pack = BrickedPack::parse(&std::fs::read(dir.join(META_FILE)).unwrap(), &std::fs::read(dir.join(INDEX_FILE)).unwrap()).unwrap();
        let data = std::fs::read(dir.join(DATA_FILE)).unwrap();
        Packed { pack, data, dir }
    }
    fn fetcher<'a>(p: &'a Packed, log: &'a std::cell::RefCell<Vec<usize>>) -> impl FnMut(&[usize]) -> Result<Fetched, String> + 'a {
        move |ids: &[usize]| {
            log.borrow_mut().extend_from_slice(ids);
            Ok(ids
                .iter()
                .map(|&i| {
                    let (a, b) = p.pack.span(i);
                    (i, Arc::new(p.data[a as usize..b as usize].to_vec()))
                })
                .collect())
        }
    }

    /// Every cell of the pack in pack order, with the full snapshot's bulk velocity.
    fn all_cells(p: &Packed) -> GasSnapshot {
        let got = (0..p.pack.dir.bricks.len())
            .map(|i| {
                let (a, b) = p.pack.span(i);
                (i, Arc::new(p.data[a as usize..b as usize].to_vec()))
            })
            .collect();
        let mut s = p.pack.assemble(&got).unwrap();
        s.meta.vsys_kms = p.pack.meta.bulk_velocity_kms;
        s
    }

    pub(crate) struct View {
        pub req: MapRequest,
        pub opts: MapOpts,
        pub fp: MapFootprint,
    }

    fn random_view(r: &mut Rng, snap: &GasSnapshot) -> View {
        // random orthonormal frame
        let a = r.range(0.0, 360.0);
        let b = r.range(0.0, 180.0);
        let cam = tilt_camera(ProjectionCamera::from_view_name(snap, "face"), b, a);
        let n = [16usize, 24, 40, 64][(r.f() * 4.0) as usize % 4];
        let ny = if r.f() < 0.3 { Some(n + 8) } else { None };
        let half = r.range(2.0, 70.0);
        let depth = if r.f() < 0.5 { None } else { Some(r.range(1.0, 80.0)) };
        let method = [MapMethod::Column, MapMethod::Weighted, MapMethod::Slice { thickness_kpc: r.range(0.5, 20.0) }, MapMethod::MaxIp, MapMethod::MinIp, MapMethod::Histo, MapMethod::HistoMaxIp, MapMethod::HistoMinIp, MapMethod::TemetMaxIp, MapMethod::TemetMinIp][(r.f() * 10.0) as usize % 10];
        let field = if method == MapMethod::Weighted || matches!(method, MapMethod::Slice { .. }) {
            [MapField::from_name("temperature").unwrap(), MapField::from_name("vel_los").unwrap(), MapField::from_name("vrad").unwrap()][(r.f() * 3.0) as usize % 3]
        } else if matches!(method, MapMethod::MaxIp | MapMethod::MinIp) {
            MapField::from_name("temperature").unwrap()
        } else {
            MapField::from_name("nH").unwrap()
        };
        // exact is also asked of max/min/histo maps, where the renderer ignores it
        let exact = r.f() < 0.3;
        let shift = [r.range(-40.0, 40.0), r.range(-40.0, 40.0), r.range(-30.0, 30.0)];
        let hsml_fac = [1.0, 0.5, 1.7][(r.f() * 3.0) as usize % 3];
        let req = MapRequest {
            field,
            weight: MapWeight::Mass,
            method,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: depth,
            n_pix: n,
            deposition: if exact { crate::sph_deposit::Deposition::Exact(crate::sph_deposit::SphKernel::CubicSpline) } else { crate::sph_deposit::Deposition::Fast },
            model: crate::ionization::IonizationModel::default(),
        };
        let opts = MapOpts { max_pix: 4096, hsml_fac, shift_kpc: shift, n_pix_y: ny, center_kpc: Some([0.0; 3]), ..Default::default() };
        let gy = ny.unwrap_or(n);
        let half_depth = match method {
            MapMethod::Slice { thickness_kpc } => 0.5 * thickness_kpc,
            _ => depth.map_or(f64::INFINITY, |d| 0.5 * d),
        };
        let fp = MapFootprint {
            center_kpc: [0.0; 3],
            shift_kpc: shift,
            right: cam.right,
            up: cam.up,
            los: cam.los,
            half_x_kpc: half,
            half_y_kpc: half * gy as f64 / n as f64,
            half_depth_kpc: half_depth,
            pix_kpc: 2.0 * half / n as f64,
            hsml_fac,
            support: SupportRule::Auto,
            sky: false,
            voronoi_slice: false,
        };
        View { req, opts, fp }
    }

    fn bits(m: &FieldMap) -> Vec<u32> {
        m.values.iter().map(|v| v.to_bits()).collect()
    }

    fn one_thread<T: Send>(f: impl FnOnce() -> T + Send) -> T {
        rayon::ThreadPoolBuilder::new().num_threads(1).build().unwrap().install(f)
    }

    /// The map from the footprint bricks equals the map from every cell, bit for bit (one thread:
    /// the same cells in the same order), over random frames, sizes, methods, fields, kernels.
    #[test]
    fn footprint_map_equals_full_map_bitwise() {
        footprint_equals_full(&world(12_000), 64, "eq");
    }

    /// The packed bound knows neither the recorded kernel nor the cell's own hydrogen fraction.
    #[test]
    fn footprint_map_equals_full_map_for_particle_data_and_stored_x_h() {
        let mut snap = crate::bricked::tests::cloud(12_000);
        // `hsml` twice the cell radius, as the hosted bundles store it: the recorded kernel then
        // reaches 2.5 times the packed bound.
        for i in 0..snap.len() {
            snap.mass_msun[i] /= 30.0;
            let (_, h) = crate::volume::cell_volume_and_h_kpc_pub(snap.mass_msun[i], snap.nh_cm3[i], 0.0);
            snap.hsml_kpc[i] = h as f32;
        }
        snap.meta.gas_kernel = Some(crate::kernel_ray::GasKernel {
            code: "test".into(),
            kernel: crate::kernel_ray::SmoothingKernel::WendlandC4,
            radius: crate::kernel_ray::KernelRadius::FromVolume,
            neighbour_number: Some(120.0),
            sampling_factor: 1.0,
            lattice: None,
            source: "test".into(),
        });
        footprint_equals_full(&snap, 64, "kernel");
        // the same cells as boxes, which reach to their corners
        let g = snap.meta.gas_kernel.as_mut().unwrap();
        (g.kernel, g.radius, g.neighbour_number) = (crate::kernel_ray::SmoothingKernel::Cube, crate::kernel_ray::KernelRadius::CellSide, None);
        snap.hsml_kpc.iter_mut().for_each(|h| *h *= 3.0);
        footprint_equals_full(&snap, 1, "boxes");
        snap.hsml_kpc.iter_mut().for_each(|h| *h /= 3.0);
        // stretched centres: a box lies up to half a side per axis from the centre its brick knows
        let mut grid = snap.clone();
        for i in 0..grid.len() {
            let k = [i % 22, i / 22 % 22, i / 484 % 22].map(|k| (k as f64 / 21.0 - 0.5) * 100.0);
            (grid.x_kpc[i], grid.y_kpc[i], grid.z_kpc[i]) = (k[0] as f32, k[1] as f32, k[2] as f32);
            (grid.hsml_kpc[i], grid.mass_msun[i]) = ((100.0 / 22.0) as f32, 1e-6 * grid.mass_msun[i]);
        }
        (grid.meta.box_size_kpc, grid.meta.periodic) = (100.0, false);
        let g = grid.meta.gas_kernel.as_mut().unwrap();
        (g.radius, g.lattice) = (crate::kernel_ray::KernelRadius::Unknown, Some(crate::kernel_ray::CellLattice::CentresToFaces));
        footprint_equals_full(&grid, 1, "stretched");
        snap.meta.gas_kernel = None;
        let zero = vec![0.0; snap.len()];
        snap.element_abundances = Some(crate::snapshot::ElementAbundances {
            c_frac: zero.clone(), n_frac: zero.clone(), o_frac: zero.clone(), ne_frac: zero.clone(),
            mg_frac: zero.clone(), si_frac: zero.clone(), fe_frac: zero, h_frac: vec![0.99; snap.len()],
        });
        // one cell per brick: the 9 percent wider reach would hide in the size of a larger brick
        footprint_equals_full(&snap, 1, "xh");
    }

    fn footprint_equals_full(snap: &GasSnapshot, brick: usize, tag: &str) {
        let p = packed(snap, brick, tag);
        let full = all_cells(&p);
        let mut r = Rng(7);
        let (mut tested, mut dropped_cells) = (0, 0usize);
        for _ in 0..40 {
            let v = random_view(&mut r, snap);
            let log = std::cell::RefCell::new(Vec::new());
            let got = p.pack.resolve_map(&v.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
            assert_eq!(got.bricks_used, log.borrow().len());
            let want = one_thread(|| render_field_map_opts(&full, &v.req, &v.opts).unwrap());
            let have = one_thread(|| render_field_map_opts(&got.snapshot, &v.req, &v.opts).unwrap());
            assert_eq!(bits(&want), bits(&have), "view {:?} {:?}", v.req.method, v.fp);
            assert_eq!(want.cells_used, have.cells_used);
            // the provenance statistics (cells in view, kernel support percentiles) are equal too
            fn sv<'a>(c: &'a ProjectionCamera, v: &View) -> crate::maps_support::SupportView<'a> {
                crate::maps_support::SupportView {
                camera: c,
                center_kpc: [0.0; 3],
                shift_kpc: v.fp.shift_kpc,
                half_x_kpc: v.fp.half_x_kpc,
                half_y_kpc: v.fp.half_y_kpc,
                half_depth_kpc: v.fp.half_depth_kpc,
                hsml_fac: v.fp.hsml_fac,
                support: v.fp.support,
                all_cells: false,
                }
            }
            assert_eq!(
                crate::maps_support::cell_support_stats(&full, &sv(&v.req.camera, &v)),
                crate::maps_support::cell_support_stats(&got.snapshot, &sv(&v.req.camera, &v)),
                "support statistics"
            );
            tested += 1;
            dropped_cells += full.len() - got.snapshot.len();
        }
        assert_eq!(tested, 40);
        assert!(dropped_cells > 40 * 1500, "the footprints must actually drop cells ({dropped_cells})");
    }

    /// Against the snapshot in its original cell order the pack's Morton order only changes the
    /// float summation order.
    #[test]
    fn footprint_map_matches_original_order_snapshot() {
        let snap = world(8_000);
        let p = packed(&snap, 128, "orig");
        let mut r = Rng(31);
        for _ in 0..12 {
            let v = random_view(&mut r, &snap);
            let log = std::cell::RefCell::new(Vec::new());
            let got = p.pack.resolve_map(&v.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
            let want = render_field_map_opts(&snap, &v.req, &v.opts).unwrap();
            let have = render_field_map_opts(&got.snapshot, &v.req, &v.opts).unwrap();
            assert_eq!(want.values.len(), have.values.len());
            for (a, b) in want.values.iter().zip(&have.values) {
                assert!(a.to_bits() == b.to_bits() || (a - b).abs() <= 1e-4 * a.abs().max(b.abs()), "{a} vs {b}");
            }
        }
    }

    fn simple_view(snap: &GasSnapshot, half: f64) -> View {
        simple_view_k(snap, half, false)
    }

    fn simple_view_k(snap: &GasSnapshot, half: f64, exact: bool) -> View {
        let cam = ProjectionCamera::from_view_name(snap, "face");
        let req = MapRequest {
            field: MapField::from_name("nH").unwrap(),
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix: 32,
            deposition: if exact { crate::sph_deposit::Deposition::Exact(crate::sph_deposit::SphKernel::CubicSpline) } else { crate::sph_deposit::Deposition::Fast },
            model: crate::ionization::IonizationModel::default(),
        };
        let opts = MapOpts { max_pix: 4096, center_kpc: Some([0.0; 3]), ..Default::default() };
        let fp = MapFootprint {
            center_kpc: [0.0; 3],
            shift_kpc: [0.0; 3],
            right: cam.right,
            up: cam.up,
            los: cam.los,
            half_x_kpc: half,
            half_y_kpc: half,
            half_depth_kpc: f64::INFINITY,
            pix_kpc: 2.0 * half / 32.0,
            hsml_fac: 1.0,
            support: SupportRule::Auto,
            sky: false,
            voronoi_slice: false,
        };
        View { req, opts, fp }
    }

    /// A huge cell seeded far outside the view whose kernel reaches into it must be read: the
    /// brick bound uses the kernel support, not the seed position.
    #[test]
    fn giant_cell_outside_the_view_is_read() {
        let mut g = crate::bricked::tests::cloud(3_000);
        let j = dup_cell(&mut g, 0);
        (g.x_kpc[j], g.y_kpc[j], g.z_kpc[j]) = (60.0, 0.0, 0.0);
        // set the kernel support H to 58 kpc through the mass (H = 2 (3 V / 4 pi)^(1/3), V ~ m / nH)
        g.hsml_kpc[j] = 1.0;
        let (_, h0) = crate::volume::cell_volume_and_h_kpc_pub(g.mass_msun[j], g.nh_cm3[j], g.hsml_kpc[j]);
        g.mass_msun[j] *= (58.0 / h0).powi(3) as f32;
        let (_, h1) = crate::volume::cell_volume_and_h_kpc_pub(g.mass_msun[j], g.nh_cm3[j], g.hsml_kpc[j]);
        assert!((h1 - 58.0).abs() < 0.1, "{h1}");
        let p = packed(&g, 16, "giant");
        let full = all_cells(&p);
        let v = simple_view_k(&g, 6.0, true);
        let ids = p.pack.map_bricks(&v.fp).unwrap();
        let giant_brick = (0..p.pack.dir.bricks.len()).find(|&i| p.pack.dir.bricks[i].bbox_max[0] >= 59.9).unwrap();
        assert!(ids.contains(&giant_brick), "the brick of the giant cell must be read");
        let log = std::cell::RefCell::new(Vec::new());
        let got = p.pack.resolve_map(&v.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
        let want = one_thread(|| render_field_map_opts(&full, &v.req, &v.opts).unwrap());
        let have = one_thread(|| render_field_map_opts(&got.snapshot, &v.req, &v.opts).unwrap());
        assert_eq!(bits(&want), bits(&have));
        // fast deposition caps the kernel at 24 pixels, so the giant cell paints nothing here, but
        // the provenance statistics still count it: the same bricks are read and the map is equal
        let vf = simple_view(&g, 6.0);
        let gotf = p.pack.resolve_map(&vf.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
        assert_eq!(gotf.bricks_used, ids.len());
        let wf = one_thread(|| render_field_map_opts(&full, &vf.req, &vf.opts).unwrap());
        let hf = one_thread(|| render_field_map_opts(&gotf.snapshot, &vf.req, &vf.opts).unwrap());
        assert_eq!(bits(&wf), bits(&hf));
        // and the giant cell does change the picture, so the test is not vacuous
        let mut no_giant = full.clone();
        let gi = (0..no_giant.len()).find(|&i| no_giant.x_kpc[i] == 60.0).unwrap();
        no_giant.mass_msun[gi] *= 1e-9;
        let other = one_thread(|| render_field_map_opts(&no_giant, &v.req, &v.opts).unwrap());
        assert_ne!(bits(&want), bits(&other));
    }

    #[test]
    fn memory_cap_refuses_before_fetching() {
        let snap = world(6_000);
        let p = packed(&snap, 64, "cap");
        let v = simple_view(&snap, 60.0);
        let need: u64 = p.pack.map_bricks(&v.fp).unwrap().iter().map(|&i| p.pack.span(i).1 - p.pack.span(i).0).sum();
        assert!(need > 100_000);
        let log = std::cell::RefCell::new(Vec::new());
        match p.pack.resolve_map(&v.fp, need - 1, &mut fetcher(&p, &log)) {
            Err(MapLoadError::TooLarge { bytes, cap, .. }) => assert_eq!((bytes, cap), (need, need - 1)),
            other => panic!("{:?}", other.err().map(|e| e.to_string())),
        }
        assert!(log.borrow().is_empty(), "nothing is fetched above the cap");
        let ok = p.pack.resolve_map(&v.fp, need, &mut fetcher(&p, &log)).unwrap();
        assert_eq!(ok.bytes, need);
        assert_eq!(ok.snapshot.len() as u64 * p.pack.meta.record_bytes as u64, need);
    }

    #[test]
    fn failures_are_errors_not_wrong_maps() {
        let snap = world(4_000);
        let p = packed(&snap, 64, "fail");
        let v = simple_view(&snap, 30.0);
        // fetch fails
        let mut bad = |_: &[usize]| -> Result<Fetched, String> { Err("range not honoured".into()) };
        assert!(matches!(p.pack.resolve_map(&v.fp, u64::MAX, &mut bad), Err(MapLoadError::Fetch(m)) if m.contains("range")));
        // a brick comes back short
        let mut short = |ids: &[usize]| -> Result<Fetched, String> { Ok(ids.iter().map(|&i| (i, Arc::new(vec![0u8; 5]))).collect()) };
        assert!(matches!(p.pack.resolve_map(&v.fp, u64::MAX, &mut short), Err(MapLoadError::Fetch(_))));
        // a pack from before maps were supported
        let mut old = p.pack.meta.clone();
        old.brick_max_map_h_kpc.clear();
        let idx = std::fs::read(p.dir.join(INDEX_FILE)).unwrap();
        let oldp = BrickedPack::parse(&serde_json::to_vec(&old).unwrap(), &idx).unwrap();
        assert!(matches!(oldp.map_bricks(&v.fp), Err(MapLoadError::NeedsRepack)));
        // periodic boxes, non-finite views
        let mut per = p.pack.meta.clone();
        per.snapshot.periodic = true;
        let perp = BrickedPack::parse(&serde_json::to_vec(&per).unwrap(), &idx).unwrap();
        assert!(matches!(perp.map_bricks(&v.fp), Err(MapLoadError::Periodic)));
        for f in [f64::NAN, -1.0, f64::INFINITY] {
            let mut w = v.fp.clone();
            w.half_x_kpc = f;
            assert!(matches!(p.pack.map_bricks(&w), Err(MapLoadError::BadFootprint(_))), "{f}");
        }
        let mut w = v.fp.clone();
        w.shift_kpc[1] = f64::NAN;
        assert!(matches!(p.pack.map_bricks(&w), Err(MapLoadError::BadFootprint(_))));
    }

    /// A view that sees nothing reads nothing and gives an all-empty map, like the full snapshot.
    #[test]
    fn empty_view_reads_no_bricks() {
        let snap = world(4_000);
        let p = packed(&snap, 64, "empty");
        let mut v = simple_view(&snap, 3.0);
        v.fp.shift_kpc = [500.0, 0.0, 0.0];
        v.opts.shift_kpc = v.fp.shift_kpc;
        let log = std::cell::RefCell::new(Vec::new());
        let got = p.pack.resolve_map(&v.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
        assert_eq!((got.bricks_used, got.snapshot.len(), got.bytes), (0, 0, 0));
        let full = all_cells(&p);
        let want = one_thread(|| render_field_map_opts(&full, &v.req, &v.opts).unwrap());
        assert!(want.values.iter().all(|x| x.is_nan()));
    }

    #[test]
    fn sky_and_voronoi_are_refused() {
        let snap = world(2_000);
        let p = packed(&snap, 64, "unsup");
        let mut v = simple_view(&snap, 10.0);
        v.fp.sky = true;
        assert!(matches!(p.pack.map_bricks(&v.fp), Err(MapLoadError::Unsupported("sky projection"))));
        v.fp.sky = false;
        v.fp.voronoi_slice = true;
        assert!(matches!(p.pack.map_bricks(&v.fp), Err(MapLoadError::Unsupported("voronoi_slice"))));
    }

    /// A zoom reads a small share of the pack, the full field most of it.
    #[test]
    fn zoom_reads_less_than_full_field() {
        let snap = world(20_000);
        let p = packed(&snap, 64, "zoom");
        let bytes = |half: f64| -> u64 {
            let mut v = simple_view(&snap, half);
            v.fp.half_depth_kpc = half; // a window as deep as it is wide
            p.pack.map_bricks(&v.fp).unwrap().iter().map(|&i| p.pack.span(i).1 - p.pack.span(i).0).sum()
        };
        let total = p.data.len() as u64;
        let (z, m, f) = (bytes(3.0), bytes(15.0), bytes(80.0));
        assert!(z < m && m < f && f <= total, "{z} {m} {f} {total}");
        assert!(z * 3 < total, "a 6 kpc zoom of a 100 kpc cloud reads {z} of {total}");
    }

    /// Coarse pixels: the fast kernel never has a support under 1.35 pixels, so a small cell just
    /// outside the edge still paints the edge pixels. Tiny bricks put the margin to the test.
    #[test]
    fn the_pixel_floor_of_the_kernel_is_inside_the_footprint() {
        let snap = crate::bricked::tests::cloud(6_000);
        let p = packed(&snap, 4, "floor");
        let full = all_cells(&p);
        let mut r = Rng(5);
        let mut edge_reaching = 0;
        for _ in 0..30 {
            let mut v = simple_view(&snap, r.range(8.0, 24.0));
            v.req.n_pix = 16;
            v.fp.pix_kpc = 2.0 * v.fp.half_x_kpc / 16.0;
            v.fp.half_depth_kpc = r.range(2.0, 10.0);
            v.req.depth_kpc = Some(2.0 * v.fp.half_depth_kpc);
            let shift = [r.range(-30.0, 30.0), r.range(-30.0, 30.0), r.range(-30.0, 30.0)];
            v.fp.shift_kpc = shift;
            v.opts.shift_kpc = shift;
            let log = std::cell::RefCell::new(Vec::new());
            let got = p.pack.resolve_map(&v.fp, u64::MAX, &mut fetcher(&p, &log)).unwrap();
            let want = one_thread(|| render_field_map_opts(&full, &v.req, &v.opts).unwrap());
            let have = one_thread(|| render_field_map_opts(&got.snapshot, &v.req, &v.opts).unwrap());
            assert_eq!(bits(&want), bits(&have), "{:?}", v.fp);
            // some cell with a support under the floor lies outside the slab and still paints it
            let cam = &v.req.camera;
            let sh: [f64; 3] = std::array::from_fn(|k| shift[0] * cam.right[k] + shift[1] * cam.up[k] + shift[2] * cam.los[k]);
            for i in 0..got.snapshot.len() {
                let (gs, c) = (&got.snapshot, [&got.snapshot.x_kpc, &got.snapshot.y_kpc, &got.snapshot.z_kpc]);
                let d: [f64; 3] = std::array::from_fn(|k| c[k][i] as f64 - sh[k]);
                let u = d[0] * cam.right[0] + d[1] * cam.right[1] + d[2] * cam.right[2];
                let (_, h) = crate::volume::cell_volume_and_h_kpc_pub(gs.mass_msun[i], gs.nh_cm3[i], gs.hsml_kpc[i]);
                if u.abs() > v.fp.half_x_kpc && u.abs() - v.fp.half_x_kpc < 1.35 * v.fp.pix_kpc && u.abs() - v.fp.half_x_kpc > h {
                    edge_reaching += 1;
                    break;
                }
            }
        }
        assert!(edge_reaching >= 3, "the views must include cells that reach in only through the pixel floor ({edge_reaching})");
    }

    #[test]
    fn map_bricks_rejects_bad_axes_overflow_and_corrupt_pack_state() {
        let snap = crate::bricked::tests::cloud(128);
        let mut p = packed(&snap, 16, "bad_axes");
        let base = simple_view(&snap, 10.0).fp;

        // Non-finite, zero-length, and sub-threshold camera basis vectors
        for bad in [
            [0.0, 0.0, 0.0],
            [1e-13, 0.0, 0.0],
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
            [1e200, 0.0, 0.0],
        ] {
            for axis in 0..3 {
                let mut fp = base.clone();
                match axis {
                    0 => fp.right = bad,
                    1 => fp.up = bad,
                    _ => fp.los = bad,
                }
                assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))), "axis {axis} {bad:?}");
            }
        }

        // Negative / zero / non-finite scalar fields and overflowing center+shift
        for bad in [-1.0, f64::NAN, f64::INFINITY] {
            let mut fp = base.clone();
            fp.half_y_kpc = bad;
            assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));
            let mut fp = base.clone();
            fp.hsml_fac = bad;
            assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));
            let mut fp = base.clone();
            fp.pix_kpc = bad;
            assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));
        }
        let mut fp = base.clone();
        fp.pix_kpc = 0.0;
        assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));
        for bad_depth in [-1.0, f64::NAN, f64::NEG_INFINITY] {
            let mut fp = base.clone();
            fp.half_depth_kpc = bad_depth;
            assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));
        }
        let mut fp = base.clone();
        fp.center_kpc = [1e308, 0.0, 0.0];
        fp.shift_kpc = [1e308, 0.0, 0.0];
        assert!(matches!(p.pack.map_bricks(&fp), Err(MapLoadError::BadFootprint(_))));

        // Boundary finite values succeed without panic
        let mut fp = base.clone();
        fp.half_x_kpc = 0.0;
        fp.half_y_kpc = 0.0;
        fp.hsml_fac = 0.0;
        fp.half_depth_kpc = f64::INFINITY;
        assert!(p.pack.map_bricks(&fp).is_ok());

        // Extreme finite separation does not panic
        let mut fp = base.clone();
        fp.center_kpc = [1e308, 0.0, 0.0];
        assert!(p.pack.map_bricks(&fp).is_ok());

        // Periodic box rejected even with degenerate box_size_kpc
        let saved_per = p.pack.meta.snapshot.periodic;
        let saved_box = p.pack.meta.snapshot.box_size_kpc;
        p.pack.meta.snapshot.periodic = true;
        for box_sz in [0.0, -10.0, f64::NAN, f64::INFINITY, 100.0] {
            p.pack.meta.snapshot.box_size_kpc = box_sz;
            assert!(matches!(p.pack.map_bricks(&base), Err(MapLoadError::Periodic)));
        }
        p.pack.meta.snapshot.periodic = saved_per;
        p.pack.meta.snapshot.box_size_kpc = saved_box;

        // Mutated brick_max_map_h_kpc (NaN / negative) rejected
        let saved_h = p.pack.meta.brick_max_map_h_kpc[0];
        for bad_h in [f32::NAN, -1.0, f32::INFINITY] {
            p.pack.meta.brick_max_map_h_kpc[0] = bad_h;
            assert!(matches!(p.pack.map_bricks(&base), Err(MapLoadError::NeedsRepack)));
        }
        p.pack.meta.brick_max_map_h_kpc[0] = saved_h;

        // Mutated corrupt brick bbox rejected
        let saved_min = p.pack.dir.bricks[0].bbox_min[0];
        p.pack.dir.bricks[0].bbox_min[0] = f32::NAN;
        assert!(matches!(p.pack.map_bricks(&base), Err(MapLoadError::Fetch(_))));
        p.pack.dir.bricks[0].bbox_min[0] = p.pack.dir.bricks[0].bbox_max[0] + 1.0;
        assert!(matches!(p.pack.map_bricks(&base), Err(MapLoadError::Fetch(_))));
        p.pack.dir.bricks[0].bbox_min[0] = saved_min;

        // Mutated cell_offset overflow caught in resolve_map via checked_span
        let mut full_fp = base.clone();
        full_fp.half_x_kpc = 100.0;
        full_fp.half_y_kpc = 100.0;
        p.pack.dir.bricks[0].cell_offset = u64::MAX;
        let mut noop = |_: &[usize]| -> Result<Fetched, String> { Ok(Vec::new()) };
        assert!(matches!(p.pack.resolve_map(&full_fp, u64::MAX, &mut noop), Err(MapLoadError::Fetch(_))));
    }

    #[test]
    fn resolve_map_rejects_missing_duplicate_unexpected_and_oob_bricks() {
        let snap = crate::bricked::tests::cloud(128);
        let p = packed(&snap, 16, "bad_fetch");
        let fp = simple_view(&snap, 20.0).fp;
        let ids = p.pack.map_bricks(&fp).unwrap();
        assert!(!ids.is_empty());

        // Missing bricks (previously silently returned empty map)
        let mut empty = |_: &[usize]| -> Result<Fetched, String> { Ok(Vec::new()) };
        assert!(matches!(p.pack.resolve_map(&fp, u64::MAX, &mut empty), Err(MapLoadError::Fetch(_))));

        // Out-of-bounds brick index
        let mut oob = |_: &[usize]| -> Result<Fetched, String> { Ok(vec![(999, Arc::new(Vec::new()))]) };
        assert!(matches!(p.pack.resolve_map(&fp, u64::MAX, &mut oob), Err(MapLoadError::Fetch(_))));

        // Duplicate brick index
        let mut dup = |req: &[usize]| -> Result<Fetched, String> {
            let i = req[0];
            let (a, b) = p.pack.span(i);
            let buf = Arc::new(p.data[a as usize..b as usize].to_vec());
            Ok(vec![(i, buf.clone()), (i, buf)])
        };
        assert!(matches!(p.pack.resolve_map(&fp, u64::MAX, &mut dup), Err(MapLoadError::Fetch(_))));

        // Unexpected brick index (if any brick falls outside the view)
        if let Some(extra) = (0..p.pack.dir.bricks.len()).find(|j| !ids.contains(j)) {
            let mut unexpected = |_: &[usize]| -> Result<Fetched, String> {
                let (a, b) = p.pack.span(extra);
                Ok(vec![(extra, Arc::new(p.data[a as usize..b as usize].to_vec()))])
            };
            assert!(matches!(p.pack.resolve_map(&fp, u64::MAX, &mut unexpected), Err(MapLoadError::Fetch(_))));
        }

        // Oversized brick payload
        let mut big = |req: &[usize]| -> Result<Fetched, String> {
            Ok(req
                .iter()
                .map(|&i| {
                    let (a, b) = p.pack.span(i);
                    (i, Arc::new(vec![0u8; (b - a + 4) as usize]))
                })
                .collect())
        };
        assert!(matches!(p.pack.resolve_map(&fp, u64::MAX, &mut big), Err(MapLoadError::Fetch(_))));
    }
}
