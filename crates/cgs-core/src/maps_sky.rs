//! Sky projections for field maps: an observer at the snapshot centre sees every cell in a
//! direction `(lon, lat)` in the camera frame (`lon = 0` along `+los`, `lat` toward `+up`).
//! Cells are deposited on an internal equirectangular grid with a spherical M4 kernel of angular
//! radius `h / r` (so `sum_p k_p dOmega_p = 1` per cell and column maps conserve `sum f V / r^2`).
//! Mollweide and azimuthal-equidistant maps are inverse-mapped from that grid, as in temet.

use crate::projections::m4_kernel_weight;
use std::f64::consts::{FRAC_PI_2, PI};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Projection {
    Ortho,
    Equirectangular,
    Mollweide,
    Azimuthal,
}

impl Projection {
    pub const NAMES: [&'static str; 4] = ["ortho", "equirectangular", "mollweide", "azimuthal"];

    pub fn from_name(name: &str) -> Option<Self> {
        let trimmed = name.trim();
        if trimmed.len() > 32 {
            return None;
        }
        match trimmed.to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "ortho" | "orthographic" | "ortho_parallel" => Some(Self::Ortho),
            "equirectangular" | "equirect" | "car" => Some(Self::Equirectangular),
            "mollweide" | "mol" => Some(Self::Mollweide),
            "azimuthal" | "azimuthalequidistant" | "azimuthal_equidistant" | "arc" => {
                Some(Self::Azimuthal)
            }
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Ortho => Self::NAMES[0],
            Self::Equirectangular => Self::NAMES[1],
            Self::Mollweide => Self::NAMES[2],
            Self::Azimuthal => Self::NAMES[3],
        }
    }

    pub fn is_sky(self) -> bool {
        self != Self::Ortho
    }

    /// Default output height for a given width: sky maps are 2:1 except azimuthal (1:1).
    pub fn default_height(self, nx: usize) -> usize {
        match self {
            Self::Equirectangular | Self::Mollweide => (nx / 2).max(16),
            _ => nx,
        }
    }

    /// Size of the internal equirectangular deposition grid for an `nx x ny` output.
    pub fn grid_dims(self, nx: usize, ny: usize) -> (usize, usize) {
        match self {
            Self::Azimuthal => {
                let m = nx.max(ny);
                (m.saturating_mul(2), m)
            }
            _ => (nx, ny),
        }
    }
}

/// Internal equirectangular grid with per-row trigonometry and solid angles.
pub struct SkyGrid {
    pub nx: usize,
    pub ny: usize,
    dlon: f64,
    dlat: f64,
    sin_lat: Vec<f64>,
    cos_lat: Vec<f64>,
    domega: Vec<f64>,
}

impl SkyGrid {
    pub fn new(nx: usize, ny: usize) -> Self {
        if nx == 0 || ny == 0 {
            return Self {
                nx: 0,
                ny: 0,
                dlon: 0.0,
                dlat: 0.0,
                sin_lat: Vec::new(),
                cos_lat: Vec::new(),
                domega: Vec::new(),
            };
        }
        let (dlon, dlat) = (2.0 * PI / nx as f64, PI / ny as f64);
        let lat = |iy: usize| -FRAC_PI_2 + (iy as f64 + 0.5) * dlat;
        Self {
            nx,
            ny,
            dlon,
            dlat,
            sin_lat: (0..ny).map(|i| lat(i).sin()).collect(),
            cos_lat: (0..ny).map(|i| lat(i).cos()).collect(),
            domega: (0..ny)
                .map(|i| (dlon * ((lat(i) + 0.5 * dlat).sin() - (lat(i) - 0.5 * dlat).sin())).max(0.0))
                .collect(),
        }
    }

    fn is_valid(&self) -> bool {
        self.nx > 0
            && self.ny > 0
            && self.dlon.is_finite()
            && self.dlon > 0.0
            && self.dlat.is_finite()
            && self.dlat > 0.0
            && self.sin_lat.len() >= self.ny
            && self.cos_lat.len() >= self.ny
            && self.domega.len() >= self.ny
    }

    /// Smallest angular support that always reaches a pixel centre.
    pub fn min_alpha(&self) -> f64 {
        if !self.is_valid() {
            return 0.0;
        }
        1.35 * self.dlat.max(self.dlon)
    }

    /// Fill `out` with `(index, k)` for a cell at `(lon0, lat0)` with angular support `alpha`;
    /// returns `sum k dOmega` (the kernel normalisation).
    pub fn stencil(&self, lon0: f64, lat0: f64, alpha: f64, out: &mut Vec<(usize, f64)>) -> f64 {
        out.clear();
        if !self.is_valid() || !lon0.is_finite() || !lat0.is_finite() || !alpha.is_finite() || alpha < 0.0 {
            return 0.0;
        }
        let Ok(nx_i64) = i64::try_from(self.nx) else {
            return 0.0;
        };
        let lon0 = (lon0 + PI).rem_euclid(2.0 * PI) - PI;
        let lat0 = lat0.clamp(-FRAC_PI_2, FRAC_PI_2);
        // Clamp lower bound to PI so ultra-coarse grids (nx <= 2 or ny == 1) never panic in clamp.
        let alpha = alpha.clamp(self.min_alpha().min(PI), PI);
        let (s0, c0) = lat0.sin_cos();
        let ca = alpha.cos();
        let to_row = |lat: f64| ((lat + FRAC_PI_2) / self.dlat).floor();
        let lo = (to_row(lat0 - alpha).max(0.0) as usize).min(self.ny - 1);
        let hi = (to_row(lat0 + alpha).max(0.0) as usize).min(self.ny - 1);
        let mut norm = 0.0;
        for iy in lo..=hi {
            let (s, c) = (self.sin_lat[iy], self.cos_lat[iy]);
            let (num, den) = (ca - s * s0, c * c0);
            let (first, last) = if den <= 1e-12 {
                if num > 0.0 {
                    continue;
                }
                (0i64, nx_i64 - 1)
            } else {
                let rhs = num / den;
                if rhs > 1.0 {
                    continue;
                }
                let dl = if rhs <= -1.0 { PI } else { rhs.acos() };
                let a = ((lon0 - dl + PI) / self.dlon).floor() as i64;
                let b = ((lon0 + dl + PI) / self.dlon).floor() as i64;
                if b.saturating_sub(a).saturating_add(1) >= nx_i64 {
                    (0i64, nx_i64 - 1)
                } else {
                    (a, b)
                }
            };
            let Some(row_off) = iy.checked_mul(self.nx) else {
                continue;
            };
            let row_domega = self.domega[iy];
            for ixr in first..=last {
                let ix = ixr.rem_euclid(nx_i64) as usize;
                let lonp = -PI + (ix as f64 + 0.5) * self.dlon;
                let cos_t = (s * s0 + c * c0 * (lonp - lon0).cos()).clamp(-1.0, 1.0);
                let theta = cos_t.acos();
                if theta < alpha {
                    let k = m4_kernel_weight(theta / alpha);
                    let w = k * row_domega;
                    if k.is_finite() && k > 0.0 && w.is_finite() {
                        if let Some(idx) = row_off.checked_add(ix) {
                            out.push((idx, k));
                            norm += w;
                        }
                    }
                }
            }
        }
        if norm.is_finite() {
            norm
        } else {
            out.clear();
            0.0
        }
    }

    /// Solid angle of internal pixel row `iy` times `nx` (total row solid angle), for tests.
    pub fn pixel_solid_angle(&self, iy: usize) -> f64 {
        self.domega.get(iy).copied().unwrap_or(0.0)
    }

    /// `(lon, lat)` -> internal pixel index, or `None` if grid or coordinates are invalid.
    fn index_of(&self, lon: f64, lat: f64) -> Option<usize> {
        if !self.is_valid() || !lon.is_finite() || !lat.is_finite() {
            return None;
        }
        let nx_i64 = i64::try_from(self.nx).ok()?;
        let ny_i64 = i64::try_from(self.ny).ok()?;
        let lon_wrapped = (lon + PI).rem_euclid(2.0 * PI);
        let ix = ((lon_wrapped / self.dlon).floor() as i64).rem_euclid(nx_i64) as usize;
        let iy = (((lat + FRAC_PI_2) / self.dlat).floor() as i64).clamp(0, ny_i64 - 1) as usize;
        iy.checked_mul(self.nx)?.checked_add(ix)
    }

    /// Internal pixel feeding output pixel `(i, j)` of an `nx x ny` map; `None` outside the
    /// projection's footprint or when dimensions/coordinates are invalid.
    pub fn source_index(&self, proj: Projection, nx: usize, ny: usize, i: usize, j: usize) -> Option<usize> {
        if !self.is_valid() || nx == 0 || ny == 0 || i >= nx || j >= ny {
            return None;
        }
        let x = 2.0 * (i as f64 + 0.5) / nx as f64 - 1.0;
        let y = 2.0 * (j as f64 + 0.5) / ny as f64 - 1.0;
        match proj {
            Projection::Ortho | Projection::Equirectangular => {
                let grid_len = self.nx.checked_mul(self.ny)?;
                let idx = j.checked_mul(nx)?.checked_add(i)?;
                (idx < grid_len).then_some(idx)
            }
            Projection::Mollweide => {
                let r2 = x * x + y * y;
                if !(r2.is_finite() && r2 <= 1.0) {
                    return None;
                }
                let th = y.clamp(-1.0, 1.0).asin();
                let lat = ((2.0 * th + (2.0 * th).sin()) / PI).clamp(-1.0, 1.0).asin();
                let lon = PI * x / th.cos().max(1e-12);
                if !(lon.is_finite() && lat.is_finite()) {
                    return None;
                }
                self.index_of(lon.clamp(-PI, PI), lat)
            }
            Projection::Azimuthal => {
                let (px, py) = (x * PI, y * PI);
                let rho = (px * px + py * py).sqrt();
                if !(rho.is_finite() && rho <= PI) {
                    return None;
                }
                let psi = py.atan2(px);
                let (a, b, c) = (rho.cos(), rho.sin() * psi.cos(), rho.sin() * psi.sin());
                self.index_of(b.atan2(a), c.clamp(-1.0, 1.0).asin())
            }
        }
    }
}

/// Nearest-pixel remap of an internal grid to the output projection (`fill` outside the footprint).
/// Returns an empty vector if `nx * ny` overflows or cannot be allocated.
pub fn remap(grid: &SkyGrid, proj: Projection, nx: usize, ny: usize, src: &[f64], fill: f64) -> Vec<f64> {
    let Some(total) = nx.checked_mul(ny) else {
        return Vec::new();
    };
    if total == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    if out.try_reserve_exact(total).is_err() {
        return Vec::new();
    }
    for p in 0..total {
        let val = grid
            .source_index(proj, nx, ny, p % nx, p / nx)
            .and_then(|s| src.get(s).copied())
            .unwrap_or(fill);
        out.push(val);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernel_is_normalised_on_the_sphere_including_across_the_seam_and_pole() {
        let g = SkyGrid::new(128, 64);
        let mut st = Vec::new();
        for (lon, lat, a) in [(0.0, 0.0, 0.2), (3.1, 0.3, 0.3), (-3.1, -0.9, 0.25), (1.0, 1.5, 0.3), (0.0, 1.55, 0.5)] {
            let norm = g.stencil(lon, lat, a, &mut st);
            assert!(norm > 0.0);
            let total: f64 = st.iter().map(|&(p, k)| k * g.domega[p / g.nx]).sum::<f64>() / norm;
            assert!((total - 1.0).abs() < 1e-12);
        }
    }

    #[test]
    fn projection_footprints() {
        let g = SkyGrid::new(128, 64);
        // Mollweide centre pixel looks at lon 0 lat 0; corners are outside.
        let c = g.source_index(Projection::Mollweide, 128, 64, 64, 32).unwrap();
        assert_eq!((c % 128, c / 128), (64, 32));
        assert!(g.source_index(Projection::Mollweide, 128, 64, 0, 0).is_none());
        // Azimuthal: centre is the line of sight; a pixel at half radius is 90 degrees away.
        let g2 = SkyGrid::new(128, 64);
        let c = g2.source_index(Projection::Azimuthal, 64, 64, 32, 32).unwrap();
        assert!(((c % 128) as i64 - 64).abs() <= 1 && ((c / 128) as i64 - 32).abs() <= 1);
        assert!(g2.source_index(Projection::Azimuthal, 64, 64, 0, 0).is_none());
    }

    #[test]
    fn projection_from_name_and_grid_dims_handle_edge_cases() {
        assert_eq!(Projection::from_name("  "), Some(Projection::Ortho));
        assert_eq!(Projection::from_name("Azimuthal-Equidistant"), Some(Projection::Azimuthal));
        assert_eq!(Projection::from_name("car"), Some(Projection::Equirectangular));
        assert_eq!(Projection::from_name("mol"), Some(Projection::Mollweide));
        assert_eq!(Projection::from_name("unknown"), None);
        assert_eq!(Projection::from_name(&"x".repeat(128)), None);
        assert_eq!(Projection::Azimuthal.grid_dims(usize::MAX, 4), (usize::MAX, usize::MAX));
        assert_eq!(Projection::Equirectangular.grid_dims(0, 0), (0, 0));
    }

    #[test]
    fn zero_dim_sky_grid_never_panics() {
        for (nx, ny) in [(0, 0), (0, 16), (16, 0)] {
            let g = SkyGrid::new(nx, ny);
            assert_eq!(g.min_alpha(), 0.0);
            assert_eq!(g.pixel_solid_angle(0), 0.0);
            let mut st = vec![(99, 1.0)];
            assert_eq!(g.stencil(0.0, 0.0, 0.5, &mut st), 0.0);
            assert!(st.is_empty());
            assert!(g.source_index(Projection::Equirectangular, 4, 4, 0, 0).is_none());
            assert!(g.source_index(Projection::Mollweide, 4, 4, 2, 2).is_none());
            assert_eq!(remap(&g, Projection::Mollweide, 2, 2, &[], -1.0), vec![-1.0; 4]);
        }
    }

    #[test]
    fn ultra_coarse_sky_grids_do_not_panic_and_stay_normalised() {
        let mut st = Vec::new();
        for (nx, ny) in [(1, 1), (2, 1), (2, 2), (4, 1)] {
            let g = SkyGrid::new(nx, ny);
            let norm = g.stencil(0.2, -0.1, 0.1, &mut st);
            assert!(norm.is_finite() && norm > 0.0, "grid {nx}x{ny}: norm={norm}");
            let total: f64 = st.iter().map(|&(p, k)| k * g.domega[p / g.nx]).sum::<f64>() / norm;
            assert!((total - 1.0).abs() < 1e-12, "grid {nx}x{ny}: total={total}");
        }
    }

    #[test]
    fn stencil_rejects_malformed_inputs_and_wraps_extreme_longitudes() {
        let g = SkyGrid::new(64, 32);
        let mut st = vec![(1, 2.0)];
        for (lon, lat, alpha) in [
            (f64::NAN, 0.0, 0.2),
            (0.0, f64::NAN, 0.2),
            (0.0, 0.0, f64::NAN),
            (f64::INFINITY, 0.0, 0.2),
            (0.0, f64::NEG_INFINITY, 0.2),
            (0.0, 0.0, f64::INFINITY),
            (0.0, 0.0, -0.1),
        ] {
            assert_eq!(g.stencil(lon, lat, alpha, &mut st), 0.0);
            assert!(st.is_empty());
        }
        let norm = g.stencil(1e20, 2.0, 0.25, &mut st);
        assert!(norm.is_finite() && norm > 0.0);
        assert!(st.iter().all(|&(idx, k)| idx < g.nx * g.ny && k.is_finite() && k > 0.0));
    }

    #[test]
    fn source_index_and_remap_guard_oob_overflow_and_short_sources() {
        let g = SkyGrid::new(8, 4);
        assert!(g.source_index(Projection::Equirectangular, 8, 4, 8, 0).is_none());
        assert!(g.source_index(Projection::Equirectangular, 8, 4, 0, 4).is_none());
        assert!(g.source_index(Projection::Equirectangular, usize::MAX, 2, 0, 1).is_none());
        assert!(g.source_index(Projection::Mollweide, 0, 4, 0, 0).is_none());
        assert!(g.source_index(Projection::Azimuthal, 4, 0, 0, 0).is_none());
        assert!(remap(&g, Projection::Mollweide, usize::MAX, 2, &[1.0], -9.0).is_empty());
        assert!(remap(&g, Projection::Mollweide, 0, 4, &[1.0], -9.0).is_empty());
        let short = remap(&g, Projection::Mollweide, 8, 4, &[42.0], -9.0);
        assert_eq!(short.len(), 32);
        assert!(short.contains(&-9.0));
    }
}
