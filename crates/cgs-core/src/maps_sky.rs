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
        match name.trim().to_ascii_lowercase().replace('-', "_").as_str() {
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
        Self::NAMES[self as usize]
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
                (2 * m, m)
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
                .map(|i| dlon * ((lat(i) + 0.5 * dlat).sin() - (lat(i) - 0.5 * dlat).sin()))
                .collect(),
        }
    }

    /// Smallest angular support that always reaches a pixel centre.
    pub fn min_alpha(&self) -> f64 {
        1.35 * self.dlat.max(self.dlon)
    }

    /// Fill `out` with `(index, k)` for a cell at `(lon0, lat0)` with angular support `alpha`;
    /// returns `sum k dOmega` (the kernel normalisation).
    pub fn stencil(&self, lon0: f64, lat0: f64, alpha: f64, out: &mut Vec<(usize, f64)>) -> f64 {
        out.clear();
        let alpha = alpha.clamp(self.min_alpha(), PI);
        let (s0, c0) = lat0.sin_cos();
        let ca = alpha.cos();
        let to_row = |lat: f64| ((lat + FRAC_PI_2) / self.dlat).floor();
        let lo = to_row(lat0 - alpha).max(0.0) as usize;
        let hi = (to_row(lat0 + alpha).max(0.0) as usize).min(self.ny - 1);
        let mut norm = 0.0;
        for iy in lo..=hi {
            let (s, c) = (self.sin_lat[iy], self.cos_lat[iy]);
            let (num, den) = (ca - s * s0, c * c0);
            let (first, last) = if den <= 1e-12 {
                if num > 0.0 {
                    continue;
                }
                (0, self.nx as i64 - 1)
            } else {
                let rhs = num / den;
                if rhs > 1.0 {
                    continue;
                }
                let dl = if rhs <= -1.0 { PI } else { rhs.acos() };
                let a = ((lon0 - dl + PI) / self.dlon).floor() as i64;
                let b = ((lon0 + dl + PI) / self.dlon).floor() as i64;
                if b - a + 1 >= self.nx as i64 {
                    (0, self.nx as i64 - 1)
                } else {
                    (a, b)
                }
            };
            for ixr in first..=last {
                let ix = ixr.rem_euclid(self.nx as i64) as usize;
                let lonp = -PI + (ix as f64 + 0.5) * self.dlon;
                let cos_t = (s * s0 + c * c0 * (lonp - lon0).cos()).clamp(-1.0, 1.0);
                let theta = cos_t.acos();
                if theta < alpha {
                    let k = m4_kernel_weight(theta / alpha);
                    if k > 0.0 {
                        out.push((iy * self.nx + ix, k));
                        norm += k * self.domega[iy];
                    }
                }
            }
        }
        norm
    }

    /// Solid angle of internal pixel row `iy` times `nx` (total row solid angle), for tests.
    pub fn pixel_solid_angle(&self, iy: usize) -> f64 {
        self.domega[iy]
    }

    /// `(lon, lat)` -> internal pixel index.
    fn index_of(&self, lon: f64, lat: f64) -> usize {
        let ix = (((lon + PI) / self.dlon).floor() as i64).rem_euclid(self.nx as i64) as usize;
        let iy = (((lat + FRAC_PI_2) / self.dlat).floor() as i64).clamp(0, self.ny as i64 - 1) as usize;
        iy * self.nx + ix
    }

    /// Internal pixel feeding output pixel `(i, j)` of an `nx x ny` map; `None` outside the
    /// projection's footprint.
    pub fn source_index(&self, proj: Projection, nx: usize, ny: usize, i: usize, j: usize) -> Option<usize> {
        let x = 2.0 * (i as f64 + 0.5) / nx as f64 - 1.0;
        let y = 2.0 * (j as f64 + 0.5) / ny as f64 - 1.0;
        match proj {
            Projection::Ortho | Projection::Equirectangular => Some(j * nx + i),
            Projection::Mollweide => {
                if x * x + y * y > 1.0 {
                    return None;
                }
                let th = y.asin();
                let lat = ((2.0 * th + (2.0 * th).sin()) / PI).clamp(-1.0, 1.0).asin();
                let lon = PI * x / th.cos().max(1e-12);
                Some(self.index_of(lon.clamp(-PI, PI), lat))
            }
            Projection::Azimuthal => {
                let (px, py) = (x * PI, y * PI);
                let rho = (px * px + py * py).sqrt();
                if rho > PI {
                    return None;
                }
                let psi = py.atan2(px);
                let (a, b, c) = (rho.cos(), rho.sin() * psi.cos(), rho.sin() * psi.sin());
                Some(self.index_of(b.atan2(a), c.clamp(-1.0, 1.0).asin()))
            }
        }
    }
}

/// Nearest-pixel remap of an internal grid to the output projection (`fill` outside the footprint).
pub fn remap(grid: &SkyGrid, proj: Projection, nx: usize, ny: usize, src: &[f64], fill: f64) -> Vec<f64> {
    (0..nx * ny)
        .map(|p| grid.source_index(proj, nx, ny, p % nx, p / nx).map_or(fill, |s| src[s]))
        .collect()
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
}
