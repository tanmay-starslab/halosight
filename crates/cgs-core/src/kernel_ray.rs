//! Sightlines through particle data: each particle whose kernel the ray crosses contributes
//! `n_i V_i F(b_i / H_i) / H_i^2`, the line integral of its own 3-D smoothing kernel at its impact
//! parameter `b_i` (`docs/SIGHTLINE_ESTIMATORS.md`).
//!
//! The estimator applies only to data whose loader or registry record names the kernel
//! ([`GasKernel`]). The same record can say that the elements are cubic grid cells
//! ([`SmoothingKernel::Cube`]): each cell the ray crosses then contributes the chord through its own
//! box. Everything else keeps the cell tracing of [`crate::raycast`].

use crate::perf_accel::{MortonBvhIndex, DEFAULT_BVH_LEAF_SIZE};
use crate::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::OnceLock;

/// The simulation's own 3-D smoothing kernel `W(r, H)`, zero from the support radius `H` outwards.
/// Shapes in `q = r / H` as in Dehnen & Aly (2012, MNRAS 425, 1068), Table 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmoothingKernel {
    /// M4: GIZMO, Gadget, Gasoline and SWIFT default.
    CubicSpline,
    /// M5: SPHENIX.
    QuarticSpline,
    /// M6.
    QuinticSpline,
    /// EAGLE.
    WendlandC2,
    WendlandC4,
    WendlandC6,
    /// Not a smoothing kernel: a cubic grid cell, uniform inside its faces.
    Cube,
}

const TABLE_BINS: usize = 4096;
/// Half the space diagonal of the unit cube, `sqrt(3) / 2`.
const HALF_DIAGONAL: f64 = 0.866_025_403_784_438_6;

impl SmoothingKernel {
    /// Kernel shape before normalisation.
    fn shape(self, q: f64) -> f64 {
        if q >= 1.0 {
            return 0.0;
        }
        let p = |edge: f64, n: i32| (edge - q).max(0.0).powi(n);
        match self {
            Self::CubicSpline => p(1.0, 3) - 4.0 * p(0.5, 3),
            Self::QuarticSpline => p(1.0, 4) - 5.0 * p(0.6, 4) + 10.0 * p(0.2, 4),
            Self::QuinticSpline => p(1.0, 5) - 6.0 * p(2.0 / 3.0, 5) + 15.0 * p(1.0 / 3.0, 5),
            Self::WendlandC2 => p(1.0, 4) * (1.0 + 4.0 * q),
            Self::WendlandC4 => p(1.0, 6) * (1.0 + 6.0 * q + 35.0 / 3.0 * q * q),
            Self::WendlandC6 => p(1.0, 8) * (1.0 + 8.0 * q + 25.0 * q * q + 32.0 * q * q * q),
            // Never integrated: rays cross the cell's box, and `crate::grid_deposit` draws the same box on maps.
            Self::Cube => 1.0,
        }
    }

    /// Radii (ending in 1) where the piecewise polynomial changes.
    fn knots(self) -> &'static [f64] {
        match self {
            Self::CubicSpline => &[0.5, 1.0],
            Self::QuarticSpline => &[0.2, 0.6, 1.0],
            Self::QuinticSpline => &[1.0 / 3.0, 2.0 / 3.0, 1.0],
            Self::WendlandC2 | Self::WendlandC4 | Self::WendlandC6 | Self::Cube => &[1.0],
        }
    }

    /// `(normalisation, F at TABLE_BINS + 1 impact parameters from 0 to 1)`, built on first use.
    fn table(self) -> &'static (f64, Vec<f64>) {
        static TABLES: [OnceLock<(f64, Vec<f64>)>; 7] = [const { OnceLock::new() }; 7];
        TABLES[self as usize].get_or_init(|| {
            let mut lo = 0.0;
            let mut mass = 0.0;
            for &hi in self.knots() {
                mass += gauss_legendre(lo, hi, |q| 4.0 * PI * q * q * self.shape(q));
                lo = hi;
            }
            let norm = 1.0 / mass;
            let f = (0..=TABLE_BINS)
                .map(|i| norm * 2.0 * self.raw_half_chord(i as f64 / TABLE_BINS as f64, 1.0))
                .collect();
            (norm, f)
        })
    }

    /// `int_0^z W dz'` at impact parameter `b` before normalisation, `z >= 0`.
    fn raw_half_chord(self, b: f64, z: f64) -> f64 {
        let (mut lo, mut sum) = (0.0, 0.0);
        for &knot in self.knots() {
            let hi = (knot * knot - b * b).max(0.0).sqrt().min(z);
            if hi > lo {
                sum += gauss_legendre(lo, hi, |t| self.shape((b * b + t * t).sqrt()));
                lo = hi;
            }
        }
        sum
    }

    /// `F(b) = int W dz` over the whole chord at impact parameter `b`, unit support radius
    /// (multiply by `1 / H^2`).
    #[inline]
    pub fn column(self, b: f64) -> f64 {
        if !(0.0..1.0).contains(&b) {
            return 0.0;
        }
        let f = &self.table().1;
        let u = b * TABLE_BINS as f64;
        let i = u as usize;
        f[i] + (u - i as f64) * (f[i + 1] - f[i])
    }

    /// `int_z0^z1 W dz`: the part of the chord a ray that ends inside the kernel covers.
    pub fn partial_column(self, b: f64, z0: f64, z1: f64) -> f64 {
        let half = |z: f64| self.raw_half_chord(b, z.abs()).copysign(z);
        self.table().0 * (half(z1) - half(z0))
    }
}

/// 16-point Gauss-Legendre on four equal panels of `[a, b]`.
fn gauss_legendre(a: f64, b: f64, f: impl Fn(f64) -> f64) -> f64 {
    let h = (b - a) / 8.0;
    (0..4)
        .map(|k| {
            let c = a + (2 * k + 1) as f64 * h;
            crate::raycast::GL16_HALF_NODES
                .iter()
                .zip(crate::raycast::GL16_HALF_WEIGHTS)
                .map(|(x, w)| w * (f(c - h * x) + f(c + h * x)))
                .sum::<f64>()
                * h
        })
        .sum()
}

/// What the stored `hsml_kpc` column means for a particle set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KernelRadius {
    /// The simulation's own kernel support radius `H`.
    Stored,
    /// Twice the radius of the sphere of the particle's volume `V = m / rho`. `H` follows from the
    /// code's own neighbour definition, `(4 pi / 3) H^3 = N_ngb V`.
    FromVolume,
    /// Side of the cubic grid cell.
    CellSide,
    /// Diameter of the sphere with the volume of the cubic grid cell, `(6 / pi)^(1/3)` sides.
    CellSphere,
    /// Not recoverable from this file: sightlines fall back to the nearest cell and say why.
    Unknown,
}

/// Where the faces of recorded grid cells lie, in the frame of the stored positions. Those are
/// f32: the lattice gives back faces that neighbours share exactly.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CellLattice {
    /// The cells fill the cube of side `box_size_kpc` centred on the origin.
    CentredBox,
    /// Every face is a whole number of its own cell's sides from `origin_kpc`, and `unit_kpc` is a
    /// whole number of sides for every cell size.
    At { origin_kpc: [f64; 3], unit_kpc: f64 },
    /// `n` equal cells per axis fill the cube of side `box_size_kpc` centred on the origin, but their
    /// stored centres are stretched to run from face to face: centre `k` lies at `k / (n - 1)` of the
    /// side, not at `(k + 1/2) / n`. Maps draw the cells where they belong; with
    /// [`KernelRadius::Unknown`] sightlines keep the stored centres and the nearest cell.
    CentresToFaces,
}

/// Record that the gas elements are particles with a smoothing kernel, or cubic grid cells
/// ([`SmoothingKernel::Cube`]). Written by the snapshot
/// readers and, for hosted bundles, taken from `data/dataset_registry.json`; never inferred from
/// the cell values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GasKernel {
    /// Simulation code, for example `GIZMO MFM`.
    pub code: String,
    pub kernel: SmoothingKernel,
    pub radius: KernelRadius,
    /// `N_ngb` of the code's definition `(4 pi / 3) H^3 = N_ngb V`. Required for
    /// [`KernelRadius::FromVolume`]; with a stored radius it gives `V` when the file has no
    /// hydrogen mass fraction to turn `m / n_H` into a volume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub neighbour_number: Option<f64>,
    /// One particle in this many was loaded and masses were multiplied by it: `H` grows by its
    /// cube root so the kernel still holds the code's number of (loaded) neighbours.
    #[serde(default = "one")]
    pub sampling_factor: f64,
    /// Face positions of grid cells; without them a box is the stored centre and side.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lattice: Option<CellLattice>,
    /// Where this record comes from, with the reference.
    pub source: String,
}

fn one() -> f64 {
    1.0
}

impl GasKernel {
    /// True when a support radius exists for every particle.
    pub fn is_usable(&self) -> bool {
        let n_ok = |n: f64| n.is_finite() && n > 0.0;
        self.sampling_factor.is_finite()
            && self.sampling_factor >= 1.0
            && self.kernel != SmoothingKernel::Cube
            && match self.radius {
                KernelRadius::Stored => self.neighbour_number.is_none_or(n_ok),
                KernelRadius::FromVolume => self.neighbour_number.is_some_and(n_ok),
                KernelRadius::CellSide | KernelRadius::CellSphere | KernelRadius::Unknown => false,
            }
    }

    /// True for cubic grid cells of known size, all of them loaded.
    pub fn is_grid(&self) -> bool {
        self.kernel == SmoothingKernel::Cube
            && matches!(self.radius, KernelRadius::CellSide | KernelRadius::CellSphere)
            && self.sampling_factor == 1.0
    }

    /// True when 2D maps can draw every cell as its box.
    pub fn has_map_boxes(&self) -> bool {
        self.is_grid()
            || (self.kernel == SmoothingKernel::Cube && self.sampling_factor == 1.0 && self.lattice == Some(CellLattice::CentresToFaces))
    }

    /// How far a 2D map may draw an element from its stored centre, over `hsml_kpc`; 0 without a rule
    /// of its own. A stretched centre is up to half a side per axis from the cell's.
    pub(crate) fn map_reach_per_hsml(&self) -> f64 {
        match self.lattice {
            Some(CellLattice::CentresToFaces) if self.has_map_boxes() => 2.0 * HALF_DIAGONAL,
            _ if self.has_tree() => self.radius_per_hsml(),
            _ => 0.0,
        }
    }

    /// True when sightlines use a tree over the elements ([`KernelIndex`]).
    pub fn has_tree(&self) -> bool {
        self.is_usable() || self.is_grid()
    }

    /// Factor `H / hsml_kpc`, the same for every particle. `H` of a grid cell is half its diagonal.
    pub fn radius_per_hsml(&self) -> f64 {
        self.sampling_factor.cbrt()
            * match self.radius {
                KernelRadius::Stored => 1.0,
                KernelRadius::FromVolume => 0.5 * self.neighbour_number.unwrap_or(f64::NAN).cbrt(),
                KernelRadius::CellSide => HALF_DIAGONAL,
                KernelRadius::CellSphere => HALF_DIAGONAL * (PI / 6.0).cbrt(),
                KernelRadius::Unknown => f64::NAN,
            }
    }

    /// Support radius `H` [kpc] and volume `V` [kpc^3] of particle `i`; `None` when unphysical.
    #[inline]
    pub fn radius_and_volume(&self, snap: &GasSnapshot, i: usize) -> Option<(f64, f64)> {
        let h = snap.hsml_kpc[i] as f64 * self.radius_per_hsml();
        let sphere = 4.0 / 3.0 * PI * h * h * h;
        let from_mass = || crate::clipmap::cell_gas_volume_kpc3(snap.mass_msun[i], snap.nh_cm3[i], snap.cell_x_h(i));
        let v = match self.neighbour_number {
            Some(n) if self.radius == KernelRadius::FromVolume => sphere / n,
            // The few particles whose H is held at a floor hold more neighbours than n. The volume
            // of the primordial hydrogen fraction (0.76, the largest possible) bounds V for them.
            Some(n) if !snap.has_cell_x_h(i) => (sphere / n).min(from_mass()),
            _ => from_mass(),
        };
        (h.is_finite() && h > 0.0 && v.is_finite() && v > 0.0).then_some((h, v))
    }
}

/// Requested sightline estimator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RayEstimator {
    /// Kernel integral where the data records its kernel, box intersection where it records cubic
    /// grid cells, nearest cell everywhere else.
    #[default]
    Auto,
    /// Kernel integral; an error for data without a usable kernel record.
    Kernel,
    /// Every point of the ray belongs to the nearest cell (Voronoi tracing), for any data.
    NearestCell,
}

impl RayEstimator {
    pub const NAMES: [&'static str; 3] = ["auto", "kernel", "nearest_cell"];

    /// Parse one of [`Self::NAMES`] (case-insensitive, trimmed, `-` for `_`).
    pub fn from_name(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "auto" => Ok(Self::Auto),
            "kernel" => Ok(Self::Kernel),
            "nearest_cell" => Ok(Self::NearestCell),
            _ => Err(format!("estimator must be auto, kernel or nearest_cell, got {raw:?}")),
        }
    }

    pub const fn canonical_name(self) -> &'static str {
        Self::NAMES[self as usize]
    }
}

/// `EstimatorRecord::id` of the kernel line integral.
pub const ESTIMATOR_KERNEL: &str = "kernel_integral";
/// `EstimatorRecord::id` of the exact intersection with each cubic grid cell.
pub const ESTIMATOR_GRID_CELLS: &str = "grid_cell_intersection";
/// `EstimatorRecord::id` of the Voronoi tracing.
pub const ESTIMATOR_NEAREST_CELL: &str = "nearest_cell";
/// `EstimatorRecord::id` of nearest-cell sampling at a fixed step (`RaySpec::step_kpc`).
pub const ESTIMATOR_FIXED_STEP: &str = "nearest_cell_fixed_step";

/// The estimator a sightline was computed with, reported in every response, export and table.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct EstimatorRecord {
    /// [`ESTIMATOR_KERNEL`], [`ESTIMATOR_GRID_CELLS`], [`ESTIMATOR_NEAREST_CELL`] or [`ESTIMATOR_FIXED_STEP`].
    pub id: String,
    /// Why this estimator was used.
    pub reason: String,
    /// Kernel, support radius and source, when the gas elements are recorded as particles or cubic grid cells.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gas_kernel: Option<GasKernel>,
}

impl EstimatorRecord {
    pub fn is_kernel(&self) -> bool {
        self.id == ESTIMATOR_KERNEL
    }

    /// True when the path elements come from [`KernelIndex`].
    pub(crate) fn uses_tree(&self) -> bool {
        self.is_kernel() || self.id == ESTIMATOR_GRID_CELLS
    }

    /// The estimator `requested` selects for data with this kernel record. Asking for the kernel
    /// integral where none is possible is an error that says what is missing.
    pub fn select(requested: RayEstimator, gas: Option<&GasKernel>, fixed_step: bool) -> Result<Self, String> {
        let usable = gas.is_some_and(GasKernel::is_usable);
        let missing = || match gas {
            None => "no smoothing kernel is recorded for this data, so its gas elements are cells".to_string(),
            Some(g) if g.is_grid() => "the gas elements are recorded as grid cells, not particles".to_string(),
            Some(g) if g.kernel == SmoothingKernel::Cube && g.sampling_factor != 1.0 => {
                format!("one grid cell in {:.3} was loaded, so the boxes leave gaps", g.sampling_factor)
            }
            Some(g) if g.kernel == SmoothingKernel::Cube => format!("the grid cells of this data are not known cubes: {}", g.source),
            Some(g) => format!("the kernel support radius of this data is not known: {}", g.source),
        };
        let (id, reason) = match requested {
            RayEstimator::Kernel if fixed_step => {
                return Err("estimator kernel does not take ray.step_kpc: the kernel integral has no step".into())
            }
            RayEstimator::Kernel if !usable => return Err(format!("estimator kernel is not available: {}", missing())),
            _ if fixed_step => (ESTIMATOR_FIXED_STEP, "ray.step_kpc was given".to_string()),
            RayEstimator::NearestCell => (ESTIMATOR_NEAREST_CELL, "requested".to_string()),
            RayEstimator::Kernel => (ESTIMATOR_KERNEL, "requested".to_string()),
            RayEstimator::Auto if usable => (ESTIMATOR_KERNEL, "the gas elements are recorded as particles".to_string()),
            RayEstimator::Auto if gas.is_some_and(GasKernel::is_grid) => {
                (ESTIMATOR_GRID_CELLS, "the gas elements are recorded as cubic grid cells".to_string())
            }
            RayEstimator::Auto => (ESTIMATOR_NEAREST_CELL, missing()),
        };
        Ok(Self { id: id.to_string(), reason, gas_kernel: gas.cloned() })
    }
}

/// `(cell or particle, s, dl)` along a ray: position and length of each path element [kpc].
pub(crate) type PathElements = Vec<(usize, f64, f64)>;

/// Path elements of the grid cells `(cell, side, s0, s1)` a ray crosses, in path order, and their
/// summed length. Leaf cells tile the ray. Where recorded cells overlap (a cut-out that kept a
/// parent, f32 rounding without a lattice) the smaller cell owns the path, so no length counts
/// twice; where none lies there is a gap, and it stays empty.
fn tile(mut cells: Vec<(usize, f64, f64, f64)>) -> (PathElements, f64) {
    cells.sort_unstable_by(|a, b| a.2.total_cmp(&b.2).then(a.1.total_cmp(&b.1)).then(a.0.cmp(&b.0)));
    let mut runs: PathElements = Vec::with_capacity(cells.len());
    let mut open: Vec<(usize, f64, f64, f64)> = Vec::new();
    let (mut next, mut s) = (0, 0.0);
    loop {
        open.retain(|c| c.3 > s);
        if open.is_empty() {
            match cells.get(next) {
                Some(c) => s = c.2,
                None => break,
            }
        }
        while cells.get(next).is_some_and(|c| c.2 <= s) {
            open.push(cells[next]);
            next += 1;
        }
        let Some(own) = open.iter().min_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0))) else {
            break;
        };
        let end = cells.get(next).map_or(own.3, |c| own.3.min(c.2));
        match runs.last_mut() {
            Some(last) if last.0 == own.0 && last.2 == s => last.2 = end,
            _ => runs.push((own.0, s, end)),
        }
        s = end;
    }
    let mut covered = 0.0;
    for r in &mut runs {
        let (s0, s1) = (r.1, r.2);
        (r.1, r.2) = (0.5 * (s0 + s1), s1 - s0);
        covered += r.2;
    }
    (runs, covered)
}

/// The boxes of recorded grid cells, shared by sightlines and 2D maps.
#[derive(Debug, Clone)]
pub(crate) struct CellBoxes {
    /// Factor from the stored size to half the cell's space diagonal.
    to_h: f64,
    /// Origin and unit of the cell lattice, for grid cells that record one.
    lattice: Option<([f64; 3], f64)>,
    /// The stored centres are stretched ([`CellLattice::CentresToFaces`]).
    stretched: bool,
}

impl CellBoxes {
    fn new(gas: &GasKernel, box_size_kpc: f64) -> Self {
        let lattice = gas.lattice.map(|l| match l {
            CellLattice::CentredBox | CellLattice::CentresToFaces => ([-0.5 * box_size_kpc; 3], box_size_kpc),
            CellLattice::At { origin_kpc, unit_kpc } => (origin_kpc, unit_kpc),
        });
        let stretched = gas.lattice == Some(CellLattice::CentresToFaces);
        Self { to_h: if stretched { HALF_DIAGONAL } else { gas.radius_per_hsml() }, lattice, stretched }
    }

    /// `None` unless the snapshot records cubic grid cells a map can place, all of them loaded.
    pub(crate) fn of(snap: &GasSnapshot) -> Option<Self> {
        let gas = snap.meta.gas_kernel.as_ref().filter(|g| g.has_map_boxes())?;
        Some(Self::new(gas, snap.meta.box_size_kpc))
    }

    /// Side of cell `i` as stored [kpc].
    fn stored_side(&self, snap: &GasSnapshot, i: usize) -> Option<f64> {
        let side = snap.hsml_kpc[i] as f64 * self.to_h / HALF_DIAGONAL;
        (side.is_finite() && side > 0.0).then_some(side)
    }

    /// Side [kpc] of cell `i`, the lattice's own where one is recorded.
    #[inline]
    pub(crate) fn side(&self, snap: &GasSnapshot, i: usize) -> Option<f64> {
        let side = self.stored_side(snap, i)?;
        let exact = self.lattice.map_or(side, |(_, unit)| unit / (unit / side).round());
        Some(if (exact / side - 1.0).abs() < 1e-5 { exact } else { side })
    }

    /// Side and lower and upper corner [kpc] of a cell of stored side `side` centred near `c`, from
    /// the recorded lattice; `None` when the cell is not on it.
    fn on_lattice(&self, side: f64, c: [f64; 3], ulp: [f64; 3]) -> Option<(f64, [f64; 3], [f64; 3])> {
        let (origin, unit) = self.lattice?;
        let n = (unit / side).round();
        let exact = unit / n;
        // Spacing of the stored centres, and the first of them in units of it.
        let (step, first) = if self.stretched { (unit / (n - 1.0), 0.0) } else { (exact, 0.5) };
        let k: [f64; 3] = std::array::from_fn(|a| ((c[a] - origin[a]) / step - first).round());
        // Above 2^22 sides per unit an f32 size no longer tells n from n + 1.
        if !((1.0..4_194_304.0).contains(&n)
            && (exact / side - 1.0).abs() < 1e-5
            && (0..3).all(|a| (origin[a] + (k[a] + first) * step - c[a]).abs() <= ulp[a] + 1e-3 * exact))
        {
            return None;
        }
        let face = |up: f64| std::array::from_fn(|a| origin[a] + (k[a] + up) * exact);
        Some((exact, face(0.0), face(1.0)))
    }

    /// Side and lower and upper corner [kpc] of grid cell `i` for a sightline.
    fn ray_box(&self, snap: &GasSnapshot, i: usize) -> Option<(f64, [f64; 3], [f64; 3])> {
        let side = self.stored_side(snap, i)?;
        let (c, ulp) = centre(snap, i);
        self.on_lattice(side, c, ulp).or_else(|| {
            // Wider by the f32 rounding: neighbours then overlap by it instead of leaving a slit that a
            // ray along their common face could pass through.
            let half = ulp.map(|u| 0.5 * side * (1.0 + 1e-6) + u);
            Some((side, std::array::from_fn(|a| c[a] - half[a]), std::array::from_fn(|a| c[a] + half[a])))
        })
    }

    /// Side and lower and upper corner [kpc] of grid cell `i` for a map: `hi - lo` is the side, so
    /// the box holds the cell's volume and no more.
    #[inline]
    pub(crate) fn map_box(&self, snap: &GasSnapshot, i: usize) -> Option<(f64, [f64; 3], [f64; 3])> {
        let side = self.stored_side(snap, i)?;
        let (c, ulp) = centre(snap, i);
        self.on_lattice(side, c, ulp)
            .or_else(|| Some((side, c.map(|v| v - 0.5 * side), c.map(|v| v + 0.5 * side))))
    }

    /// Centre [kpc] of the box of cell `i`: the stored one unless that is stretched.
    #[inline]
    pub(crate) fn box_centre(&self, snap: &GasSnapshot, i: usize) -> [f64; 3] {
        match self.map_box(snap, i).filter(|_| self.stretched) {
            Some((_, lo, hi)) => std::array::from_fn(|a| 0.5 * (lo[a] + hi[a])),
            None => centre(snap, i).0,
        }
    }
}

/// Stored centre of cell `i` and its f32 rounding [kpc].
fn centre(snap: &GasSnapshot, i: usize) -> ([f64; 3], [f64; 3]) {
    let c = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]].map(f64::from);
    (c, c.map(|v| 2.0 * f32::EPSILON as f64 * v.abs()))
}

/// Bounding-volume tree over the particles' support spheres, or the spheres around grid cells. A nearest-seed tree cannot answer
/// "which kernels does this ray cross" when the radius differs from particle to particle.
pub struct KernelIndex {
    pub gas: GasKernel,
    bvh: MortonBvhIndex,
    h_max: f64,
    boxes: CellBoxes,
}

impl KernelIndex {
    /// `None` unless the snapshot records a usable kernel or cubic grid cells.
    pub(crate) fn build(snap: &GasSnapshot) -> Option<Self> {
        let gas = snap.meta.gas_kernel.clone().filter(GasKernel::has_tree)?;
        let to_h = gas.radius_per_hsml();
        // The tree is only a filter in f32: widen every sphere by more than the f32 rounding of
        // positions and of the ray, then test in f64.
        let extent = [&snap.x_kpc, &snap.y_kpc, &snap.z_kpc]
            .iter()
            .flat_map(|c| c.iter())
            .fold(0.0_f32, |m, v| m.max(v.abs())) as f64;
        let h_max = snap.hsml_kpc.iter().fold(0.0_f32, |m, &v| m.max(v)) as f64 * to_h;
        let slack = 32.0 * f32::EPSILON as f64 * (extent + h_max);
        let bvh = MortonBvhIndex::build_with_radius(snap, DEFAULT_BVH_LEAF_SIZE, |i| {
            (snap.hsml_kpc[i] as f64 * to_h * (1.0 + 1e-6) + slack) as f32
        });
        let boxes = CellBoxes::new(&gas, snap.meta.box_size_kpc);
        Some(Self { gas, bvh, h_max, boxes })
    }

    /// `(cell, side, s0, s1)` of the part of the ray inside grid cell `i`. A cell owns its lower
    /// faces and not its upper ones, so a ray along a face or an edge has one owner.
    fn cell_chord(&self, snap: &GasSnapshot, i: usize, o: [f64; 3], dir: [f64; 3], length_kpc: f64) -> Option<(usize, f64, f64, f64)> {
        let (side, lo, hi) = self.boxes.ray_box(snap, i)?;
        let (mut s0, mut s1) = (0.0_f64, length_kpc);
        for a in 0..3 {
            if dir[a] == 0.0 {
                if o[a] < lo[a] || o[a] >= hi[a] {
                    return None;
                }
                continue;
            }
            let (t0, t1) = ((lo[a] - o[a]) / dir[a], (hi[a] - o[a]) / dir[a]);
            s0 = s0.max(t0.min(t1));
            s1 = s1.min(t0.max(t1));
        }
        (s1 > s0).then_some((i, side, s0, s1))
    }

    /// Kernel contributions along `origin + s dir`, `0 <= s <= length_kpc` (`dir` unit length), as
    /// `(particle, s of closest approach, V F / H^2)` in path order, and the path length inside at
    /// least one kernel. The third number is the length that turns the particle's own density into
    /// its column. With `period = (box origin, L)` the periodic images contribute too; the ray
    /// itself must then lie inside the box. Grid cells give their chords instead, tiled by [`tile`].
    pub(crate) fn trace(
        &self,
        snap: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        period: Option<f64>,
    ) -> (PathElements, f64) {
        let mut hits: Vec<(usize, f64, f64)> = Vec::new();
        let mut spans: Vec<(f64, f64)> = Vec::new();
        let grid = self.gas.is_grid();
        let mut cells: Vec<(usize, f64, f64, f64)> = Vec::new();
        let (l, n) = period.map_or((0.0, 0), |l| (l, (self.h_max / l).ceil() as i64));
        let kernel = self.gas.kernel;
        for image in 0..(2 * n + 1).pow(3) {
            let m = 2 * n + 1;
            let digit = [image % m - n, (image / m) % m - n, image / (m * m) - n];
            // Move the ray instead of the particles.
            let o: [f64; 3] = std::array::from_fn(|a| origin[a] - digit[a] as f64 * l);
            let Some((t0, t1)) = crate::voronoi_render::intersect_aabb(
                o,
                dir,
                self.bvh.domain_min.map(f64::from),
                self.bvh.domain_max.map(f64::from),
            ) else {
                continue;
            };
            let (t0, t1) = (t0.max(0.0), t1.min(length_kpc));
            if t1 <= t0 {
                continue;
            }
            // Start at the data, so f32 ray coordinates stay as precise as the particles'.
            let start: [f32; 3] = std::array::from_fn(|a| (o[a] + dir[a] * t0) as f32);
            for i in self.bvh.accelerated_ray_query(start, dir.map(|v| v as f32), (t1 - t0) as f32) {
                if grid {
                    cells.extend(self.cell_chord(snap, i, o, dir, length_kpc));
                    continue;
                }
                let Some((h, v)) = self.gas.radius_and_volume(snap, i) else {
                    continue;
                };
                let r = [
                    snap.x_kpc[i] as f64 - o[0],
                    snap.y_kpc[i] as f64 - o[1],
                    snap.z_kpc[i] as f64 - o[2],
                ];
                let s = r[0] * dir[0] + r[1] * dir[1] + r[2] * dir[2];
                let b2: f64 = (0..3).map(|a| (r[a] - s * dir[a]).powi(2)).sum();
                if b2 >= h * h {
                    continue;
                }
                let half = (h * h - b2).sqrt();
                let (s0, s1) = ((s - half).max(0.0), (s + half).min(length_kpc));
                if s1 <= s0 {
                    continue;
                }
                let b = b2.sqrt() / h;
                let f = if s >= half && s + half <= length_kpc {
                    kernel.column(b)
                } else {
                    kernel.partial_column(b, (s0 - s) / h, (s1 - s) / h)
                };
                let dl = v * f / (h * h);
                if dl > 0.0 {
                    hits.push((i, s.clamp(0.0, length_kpc), dl));
                    spans.push((s0, s1));
                }
            }
        }
        if grid {
            return tile(cells);
        }
        hits.sort_unstable_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)).then(a.2.total_cmp(&b.2)));
        spans.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        let (mut covered, mut end) = (0.0, 0.0_f64);
        for (s0, s1) in spans {
            covered += (s1 - s0.max(end)).max(0.0);
            end = end.max(s1);
        }
        (hits, covered)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sph_deposit::{kernel_3d, projected_kernel, SphKernel};

    const ALL: [SmoothingKernel; 6] = [
        SmoothingKernel::CubicSpline,
        SmoothingKernel::QuarticSpline,
        SmoothingKernel::QuinticSpline,
        SmoothingKernel::WendlandC2,
        SmoothingKernel::WendlandC4,
        SmoothingKernel::WendlandC6,
    ];

    /// Normalisation constants of Dehnen & Aly (2012), Table 1 (3-D, support radius 1).
    #[test]
    fn normalisations_match_dehnen_aly_2012() {
        let want = [
            16.0 / PI,
            15625.0 / (512.0 * PI),
            2187.0 / (40.0 * PI),
            21.0 / (2.0 * PI),
            495.0 / (32.0 * PI),
            1365.0 / (64.0 * PI),
        ];
        for (k, w) in ALL.into_iter().zip(want) {
            assert!((k.table().0 / w - 1.0).abs() < 1e-13, "{k:?}: {} vs {w}", k.table().0);
        }
    }

    /// The projected kernel of the 2D maps and the ray column are the same function.
    #[test]
    fn column_equals_the_closed_form_map_kernel() {
        for (k, m) in [
            (SmoothingKernel::CubicSpline, SphKernel::CubicSpline),
            (SmoothingKernel::WendlandC2, SphKernel::WendlandC2),
        ] {
            for i in 0..1000 {
                let b = (i as f64 + 0.37) / 1000.0;
                assert!((k.table().0 * k.shape(b) - kernel_3d(m, b)).abs() < 1e-12);
                assert!((k.column(b) - projected_kernel(m, b)).abs() < 1e-6, "{k:?} b={b}");
                let exact = k.partial_column(b, -1.0, 1.0);
                assert!((exact - projected_kernel(m, b)).abs() < 1e-10, "{k:?} b={b}");
            }
        }
    }

    #[test]
    fn every_column_integrates_to_one_over_the_plane_and_partials_add_up() {
        for k in ALL {
            let n = 20_000;
            let mass: f64 = (0..n)
                .map(|i| (i as f64 + 0.5) / n as f64)
                .map(|b| 2.0 * PI * b * k.column(b) / n as f64)
                .sum();
            assert!((mass - 1.0).abs() < 1e-6, "{k:?}: {mass}");
            for b in [0.0, 0.1, 0.45, 0.8] {
                let whole = k.partial_column(b, -1.0, 1.0);
                let split = k.partial_column(b, -1.0, 0.13) + k.partial_column(b, 0.13, 1.0);
                assert!((whole - split).abs() < 1e-12);
                assert!((k.partial_column(b, 0.0, 1.0) - 0.5 * whole).abs() < 1e-12);
                assert!((k.column(b) - whole).abs() < 1e-6);
            }
        }
    }
}
