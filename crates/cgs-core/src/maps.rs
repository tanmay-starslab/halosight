//! General TNG/temet-style 2D map engine: any gas field, any weighting, projection, slice or
//! min/max intensity projection, from any camera (face-on, edge-on, xy/xz/yz or custom basis).
//!
//! Cells are splatted with the same normalised 2D M4 kernel as [`crate::projections`]
//! (`sum_p W_i(p) = 1`), so:
//! - `Column` maps conserve `sum_i f_i V_i` exactly (column density / surface brightness),
//! - `Weighted` and `Slice` maps return `sum(w f W) / sum(w W)` per pixel (mass-weighted T, Z, ...),
//! - `MaxIp` / `MinIp` keep the extreme cell value over every pixel a cell's kernel covers.
//!
//! Log-valued fields (n_H, T, Z, ions, ...) are averaged in linear space and reported as log10,
//! matching temet's `sphMap` convention.

use crate::emissivity::surface_brightness_cgs;
use crate::io::fits_writer::{write_image_fits_2d, ImageFitsMeta};
use crate::projections::{
    m4_kernel_weight, scale_invariant_percentiles, ProjectionCamera, MAX_KERNEL_RADIUS_PIX,
};
use crate::snapshot::GasSnapshot;
use crate::volume::{evaluate_cell_linear_snapshot, VolumeField};
use crate::xray::{cell_volume_kpc3, KPC_TO_CM};
use rayon::prelude::*;
use serde::Serialize;
use std::time::Instant;

/// Hard cap on map side length (per-thread accumulators are `3 * n^2` f64), as for projections.
pub const MAX_MAP_PIX: usize = 512;

/// Mapped quantity: any per-cell [`VolumeField`] plus kinematic fields that need the camera.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapField {
    Cell(VolumeField),
    /// Radial velocity about the snapshot centre [km/s], relative to the gas bulk velocity
    /// (see [`gas_bulk_velocity`]).
    Vrad,
    /// Line-of-sight velocity `(v - v_bulk) . los` [km/s].
    VelLos,
    /// Weighted line-of-sight velocity dispersion [km/s].
    VelSigmaLos,
}

impl MapField {
    pub fn from_name(name: &str) -> Option<Self> {
        let key = name.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "vrad" | "v_rad" | "radial_velocity" => Some(Self::Vrad),
            "vel_los" | "vlos" | "v_los" => Some(Self::VelLos),
            "velsigma_los" | "vel_sigma_los" | "sigma_los" | "vdisp_los" => Some(Self::VelSigmaLos),
            _ => VolumeField::from_name(name)
                .filter(|f| *f != VolumeField::StarsGri)
                .map(Self::Cell),
        }
    }

    pub fn name(&self) -> String {
        match self {
            Self::Cell(f) => f.canonical_name(),
            Self::Vrad => "vrad".to_string(),
            Self::VelLos => "vel_los".to_string(),
            Self::VelSigmaLos => "velsigma_los".to_string(),
        }
    }

    fn is_log(&self) -> bool {
        match self {
            Self::Cell(f) => {
                !(f.is_linear_velocity() || matches!(f, VolumeField::Mach | VolumeField::SbLine(_)))
            }
            _ => false,
        }
    }

    fn weighted_unit(&self) -> &'static str {
        match self {
            Self::Cell(f) => f.units(),
            _ => "km/s",
        }
    }

    /// `(factor, unit)` turning `sum(f V) / A` [f-unit kpc] into a column; `None` if not extensive.
    fn column(&self) -> Option<(f64, &'static str)> {
        match self {
            Self::Cell(VolumeField::NH | VolumeField::Ion(_) | VolumeField::H2) => {
                Some((KPC_TO_CM, "log10(cm^-2)"))
            }
            // integral(eps ds) is turned into SB with the 4 pi (1+z)^4 dimming in `render_field_map`
            Self::Cell(VolumeField::SbLine(_)) => {
                Some((KPC_TO_CM, "log10(erg s^-1 cm^-2 arcsec^-2)"))
            }
            Self::Cell(VolumeField::ComptonY) => Some((1.0, "log10(y)")),
            Self::Cell(VolumeField::Sfr) => Some((1.0, "log10(Msun yr^-1 kpc^-2)")),
            _ => None,
        }
    }
}

/// Per-cell weight for `Weighted`, `Slice`, `VelSigmaLos`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapWeight {
    Mass,
    Volume,
    None,
    /// Weight by the field's volume integral `f V` (e.g. O VI-weighted temperature).
    Field(VolumeField),
}

impl MapWeight {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "" | "mass" => Some(Self::Mass),
            "volume" | "vol" => Some(Self::Volume),
            "none" | "uniform" => Some(Self::None),
            _ => VolumeField::from_name(name)
                .filter(|f| *f != VolumeField::StarsGri)
                .map(Self::Field),
        }
    }

    pub fn name(&self) -> String {
        match self {
            Self::Mass => "mass".to_string(),
            Self::Volume => "volume".to_string(),
            Self::None => "none".to_string(),
            Self::Field(f) => f.canonical_name(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapMethod {
    Column,
    Weighted,
    /// Weighted map restricted to `|los distance| <= thickness/2` (plus kernel support).
    Slice {
        thickness_kpc: f64,
    },
    MaxIp,
    MinIp,
}

impl MapMethod {
    pub fn from_name(name: &str, thickness_kpc: Option<f64>) -> Option<Self> {
        match name.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "column" | "proj" | "sphmap" => Some(Self::Column),
            "weighted" | "mean" => Some(Self::Weighted),
            "slice" => Some(Self::Slice {
                thickness_kpc: thickness_kpc.unwrap_or(0.0),
            }),
            "maxip" | "max" | "sphmap_maxip" => Some(Self::MaxIp),
            "minip" | "min" | "sphmap_minip" => Some(Self::MinIp),
            _ => None,
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Self::Column => "column",
            Self::Weighted => "weighted",
            Self::Slice { .. } => "slice",
            Self::MaxIp => "maxip",
            Self::MinIp => "minip",
        }
    }
}

#[derive(Debug, Clone)]
pub struct MapRequest {
    pub field: MapField,
    pub weight: MapWeight,
    pub method: MapMethod,
    pub camera: ProjectionCamera,
    pub half_extent_kpc: f64,
    /// Full LOS depth kept around the centre [kpc]; `None` = whole snapshot.
    pub depth_kpc: Option<f64>,
    pub n_pix: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct FieldMap {
    pub snapshot_name: String,
    pub field: String,
    pub weight: String,
    pub method: String,
    pub unit: String,
    pub log: bool,
    pub view: String,
    pub width: usize,
    pub height: usize,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub depth_kpc: Option<f64>,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub cells_used: usize,
    pub min: f64,
    pub max: f64,
    pub p5: f64,
    pub p99: f64,
    /// Row-major (`y * width + x`); NaN where no cell covers the pixel.
    pub values: Vec<f32>,
    pub elapsed_ms: f64,
}

#[derive(Clone, Copy, PartialEq)]
enum Acc {
    Sum,
    Max,
    Min,
}

struct Grids {
    a: Vec<f64>,
    b: Vec<f64>,
    c: Vec<f64>,
    cells: usize,
}

/// Mass-weighted gas velocity inside `r_vir` of the centre (all cells if none fall inside).
/// Loaders keep box-frame velocities, so kinematic maps subtract this to work in the halo frame.
pub fn gas_bulk_velocity(snap: &GasSnapshot) -> [f64; 3] {
    let c = snap.meta.center_kpc;
    let r2_max = if snap.meta.rvir_kpc > 0.0 {
        snap.meta.rvir_kpc.powi(2)
    } else {
        f64::INFINITY
    };
    let sum = |r2_max: f64| {
        (0..snap.len())
            .into_par_iter()
            .fold(
                || [0.0_f64; 4],
                |mut a, i| {
                    let m = snap.mass_msun[i] as f64;
                    let (dx, dy, dz) = (
                        snap.x_kpc[i] as f64 - c[0],
                        snap.y_kpc[i] as f64 - c[1],
                        snap.z_kpc[i] as f64 - c[2],
                    );
                    let v = [
                        snap.vx_kms[i] as f64,
                        snap.vy_kms[i] as f64,
                        snap.vz_kms[i] as f64,
                    ];
                    if m > 0.0
                        && m.is_finite()
                        && v.iter().all(|x| x.is_finite())
                        && dx * dx + dy * dy + dz * dz <= r2_max
                    {
                        for k in 0..3 {
                            a[k] += m * v[k];
                        }
                        a[3] += m;
                    }
                    a
                },
            )
            .reduce(
                || [0.0; 4],
                |a, b| [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]],
            )
    };
    let mut a = sum(r2_max);
    if a[3] <= 0.0 {
        a = sum(f64::INFINITY);
    }
    if a[3] > 0.0 {
        [a[0] / a[3], a[1] / a[3], a[2] / a[3]]
    } else {
        [0.0; 3]
    }
}

/// Render one map. Errors describe invalid field/method combinations.
pub fn render_field_map(snap: &GasSnapshot, req: &MapRequest) -> Result<FieldMap, String> {
    let t0 = Instant::now();
    let field = req.field;
    let column = match req.method {
        MapMethod::Column => Some(field.column().ok_or_else(|| {
            format!(
                "column needs a density field (nH, an ion, H2, SFR, Compton-y or SB_<line>), not '{}'",
                field.name()
            )
        })?),
        _ => None,
    };
    let acc = match req.method {
        MapMethod::MaxIp => Acc::Max,
        MapMethod::MinIp => Acc::Min,
        _ => Acc::Sum,
    };
    let sigma = field == MapField::VelSigmaLos;
    if sigma && acc != Acc::Sum {
        return Err("velocity dispersion needs the weighted or slice method".to_string());
    }

    let n = req.n_pix.clamp(16, MAX_MAP_PIX);
    let n_pix = n * n;
    let half = if req.half_extent_kpc.is_finite() && req.half_extent_kpc > 0.0 {
        req.half_extent_kpc
    } else {
        snap.meta
            .rvir_kpc
            .max(snap.meta.box_size_kpc * 0.5)
            .max(1.0)
    };
    let half_depth = match req.method {
        MapMethod::Slice { thickness_kpc } => 0.5 * thickness_kpc.max(0.0),
        _ => req
            .depth_kpc
            .filter(|d| d.is_finite() && *d > 0.0)
            .map_or(f64::INFINITY, |d| 0.5 * d),
    };
    let pix = 2.0 * half / n as f64;
    let inv_pix = 1.0 / pix;
    let inv_area = inv_pix * inv_pix;
    let (right, up, los) = (req.camera.right, req.camera.up, req.camera.los);
    let center = snap.meta.center_kpc;
    let z = snap.meta.redshift.max(0.0);
    let ksz = field == MapField::Cell(VolumeField::Ksz);
    let bulk = if ksz || matches!(field, MapField::Vrad | MapField::VelLos) {
        gas_bulk_velocity(snap)
    } else {
        [0.0; 3]
    };
    let init_a = match acc {
        Acc::Sum => 0.0,
        Acc::Max => f64::NEG_INFINITY,
        Acc::Min => f64::INFINITY,
    };
    let make = || Grids {
        a: vec![init_a; n_pix],
        b: vec![0.0; n_pix],
        c: if sigma { vec![0.0; n_pix] } else { Vec::new() },
        cells: 0,
    };
    // Bound the number of fold accumulators (each holds up to 3 n^2 f64 grids).
    let min_len = (snap.len() / (2 * rayon::current_num_threads().max(1))).max(4096);

    let g = (0..snap.len())
        .into_par_iter()
        .with_min_len(min_len)
        .fold(make, |mut g, i| {
            let dx = snap.x_kpc[i] as f64 - center[0];
            let dy = snap.y_kpc[i] as f64 - center[1];
            let dz = snap.z_kpc[i] as f64 - center[2];
            let h = snap.hsml_kpc[i] as f64;
            let d_los = dx * los[0] + dy * los[1] + dz * los[2];
            // shortcut: cells straddling the depth edge count fully; fine while depth >> hsml.
            if d_los.abs() - h.max(0.0) > half_depth {
                return g;
            }
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            let r_max = (2.0 * h.max(0.5 * pix))
                .max(1.35 * pix)
                .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
            if u + r_max < -half || u - r_max > half || v + r_max < -half || v - r_max > half {
                return g;
            }

            let vol = cell_volume_kpc3(snap, i);
            let vel = [
                snap.vx_kms[i] as f64 - bulk[0],
                snap.vy_kms[i] as f64 - bulk[1],
                snap.vz_kms[i] as f64 - bulk[2],
            ];
            let v_los = vel[0] * los[0] + vel[1] * los[1] + vel[2] * los[2];
            let val = match field {
                // the volume-field Ksz is n_e v_z; a map needs the camera's LOS component
                _ if ksz => snap.electron_density(i) * v_los,
                MapField::Cell(f) => evaluate_cell_linear_snapshot(f, snap, i, z),
                MapField::Vrad => {
                    let r = (dx * dx + dy * dy + dz * dz).sqrt();
                    if r > 0.0 {
                        (vel[0] * dx + vel[1] * dy + vel[2] * dz) / r
                    } else {
                        0.0
                    }
                }
                MapField::VelLos | MapField::VelSigmaLos => v_los,
            };
            let w = match req.weight {
                MapWeight::Mass => {
                    let m = snap.mass_msun[i] as f64;
                    if m > 0.0 {
                        m
                    } else {
                        vol
                    }
                }
                MapWeight::Volume => vol,
                MapWeight::None => 1.0,
                MapWeight::Field(f) => evaluate_cell_linear_snapshot(f, snap, i, z) * vol,
            };
            if !val.is_finite()
                || !w.is_finite()
                || (acc == Acc::Sum && column.is_none() && w <= 0.0)
            {
                return g;
            }

            let px = (u + half) * inv_pix - 0.5;
            let py = (v + half) * inv_pix - 0.5;
            let r_pix = (r_max * inv_pix).ceil() as i32;
            let (cx, cy) = (px.round() as i32, py.round() as i32);
            let inv_r = pix / r_max;
            let mut w_sum = 0.0;
            for oy in -r_pix..=r_pix {
                let ddy = (cy + oy) as f64 - py;
                for ox in -r_pix..=r_pix {
                    let ddx = (cx + ox) as f64 - px;
                    w_sum += m4_kernel_weight((ddx * ddx + ddy * ddy).sqrt() * inv_r);
                }
            }
            if w_sum <= 1e-18 {
                return g;
            }
            let (num, den) = match column {
                Some(_) => (val * vol * inv_area, 0.0),
                None => (w * val, w),
            };
            let sq = w * val * val;
            g.cells += 1;
            let last = n as i32 - 1;
            for iy in (cy - r_pix).max(0)..=(cy + r_pix).min(last) {
                let ddy = iy as f64 - py;
                for ix in (cx - r_pix).max(0)..=(cx + r_pix).min(last) {
                    let ddx = ix as f64 - px;
                    let k = m4_kernel_weight((ddx * ddx + ddy * ddy).sqrt() * inv_r);
                    if k <= 0.0 {
                        continue;
                    }
                    let p = iy as usize * n + ix as usize;
                    match acc {
                        Acc::Sum => {
                            let c = k / w_sum;
                            g.a[p] += num * c;
                            g.b[p] += den * c;
                            if sigma {
                                g.c[p] += sq * c;
                            }
                        }
                        Acc::Max => {
                            g.a[p] = g.a[p].max(val);
                            g.b[p] = 1.0;
                        }
                        Acc::Min => {
                            g.a[p] = g.a[p].min(val);
                            g.b[p] = 1.0;
                        }
                    }
                }
            }
            g
        })
        .reduce_with(|mut x, y| {
            for p in 0..n_pix {
                x.a[p] = match acc {
                    Acc::Sum => x.a[p] + y.a[p],
                    Acc::Max => x.a[p].max(y.a[p]),
                    Acc::Min => x.a[p].min(y.a[p]),
                };
                x.b[p] += y.b[p];
            }
            for (cx, cy) in x.c.iter_mut().zip(&y.c) {
                *cx += cy;
            }
            x.cells += y.cells;
            x
        })
        .unwrap_or_else(make);

    let is_log = column.is_some() || (field.is_log() && !sigma);
    let is_sb = matches!(field, MapField::Cell(VolumeField::SbLine(_)));
    let values: Vec<f32> = (0..n_pix)
        .map(|p| {
            let lin = if let Some((factor, _)) = column {
                if is_sb {
                    surface_brightness_cgs(g.a[p] * factor, z)
                } else {
                    g.a[p] * factor
                }
            } else if g.b[p] <= 0.0 {
                f64::NAN
            } else if acc != Acc::Sum {
                g.a[p]
            } else if sigma {
                let mean = g.a[p] / g.b[p];
                (g.c[p] / g.b[p] - mean * mean).max(0.0).sqrt()
            } else {
                g.a[p] / g.b[p]
            };
            let out = if is_log {
                if lin > 0.0 {
                    lin.log10()
                } else {
                    f64::NAN
                }
            } else {
                lin
            };
            out as f32
        })
        .collect();

    let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
    for &v in values.iter().filter(|v| v.is_finite()) {
        min = min.min(v as f64);
        max = max.max(v as f64);
    }
    if !min.is_finite() {
        (min, max) = (0.0, 0.0);
    }
    let (p5, p99) = scale_invariant_percentiles(&values, 5.0, 99.0);
    let unit = column.map_or(field.weighted_unit(), |(_, u)| u).to_string();

    Ok(FieldMap {
        snapshot_name: snap.meta.name.clone(),
        field: field.name(),
        weight: req.weight.name(),
        method: req.method.name().to_string(),
        unit,
        log: is_log,
        view: req.camera.view_label.to_string(),
        width: n,
        height: n,
        half_extent_kpc: half,
        pixel_scale_kpc: pix,
        depth_kpc: half_depth.is_finite().then_some(2.0 * half_depth),
        redshift: z,
        rvir_kpc: snap.meta.rvir_kpc,
        cells_used: g.cells,
        min,
        max,
        p5,
        p99,
        values,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// 2D FITS/WCS export of a [`FieldMap`] (offset axes in kpc about the snapshot centre).
pub fn export_field_map_fits(map: &FieldMap) -> Vec<u8> {
    let meta = ImageFitsMeta {
        object: map.snapshot_name.clone(),
        bunit: map.unit.clone(),
        ctype1: "OFFSET-X".to_string(),
        ctype2: "OFFSET-Y".to_string(),
        cunit1: "kpc".to_string(),
        cunit2: "kpc".to_string(),
        crpix1: (map.width as f64 + 1.0) * 0.5,
        crpix2: (map.height as f64 + 1.0) * 0.5,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: map.pixel_scale_kpc,
        cdelt2: map.pixel_scale_kpc,
        redshift: map.redshift,
        map_kind: format!("{}_{}_{}", map.field, map.method, map.weight),
        view: map.view.clone(),
    };
    write_image_fits_2d(&map.values, map.width, map.height, &meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::IonId;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    /// Uniform slab `[-hxy, hxy]^2 x [-hz, hz]` of `nx*nx*nz` cubic cells; `temp(z)` per layer.
    fn slab(nx: usize, nz: usize, hxy: f64, hz: f64, temp: impl Fn(f64) -> f64) -> GasSnapshot {
        let (dx, dz) = (2.0 * hxy / nx as f64, 2.0 * hz / nz as f64);
        let nh = 1e-3;
        // mass so that cell_volume_kpc3 (= m / rho) is exactly dx*dx*dz
        let rho_msun_kpc3 = nh * crate::xray::M_P_G / crate::xray::X_HYDROGEN
            * crate::xray::KPC3_TO_CM3
            / crate::xray::MSUN_G;
        let m = (rho_msun_kpc3 * dx * dx * dz) as f32;
        let (mut x, mut y, mut zc, mut t, mut vz) = (vec![], vec![], vec![], vec![], vec![]);
        for kz in 0..nz {
            let cz = -hz + (kz as f64 + 0.5) * dz;
            for ky in 0..nx {
                for kx in 0..nx {
                    x.push((-hxy + (kx as f64 + 0.5) * dx) as f32);
                    y.push((-hxy + (ky as f64 + 0.5) * dx) as f32);
                    zc.push(cz as f32);
                    t.push(temp(cz) as f32);
                    vz.push(if kz % 2 == 0 { 30.0 } else { -30.0 });
                }
            }
        }
        let n = x.len();
        GasSnapshot {
            meta: SnapshotMeta {
                name: "slab".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 2.0 * hxy,
                center_kpc: [0.0; 3],
                rvir_kpc: hxy,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
            },
            x_kpc: x,
            y_kpc: y,
            z_kpc: zc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vz,
            nh_cm3: vec![nh as f32; n],
            temp_k: t,
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: vec![(dx.max(dz) * 0.75) as f32; n],
            mass_msun: vec![m; n],
            x_hi: vec![1e-4; n],
            bx_ug: vec![0.0; n],
            by_ug: vec![0.0; n],
            bz_ug: vec![0.0; n],
            ne_cm3: vec![1.16e-3; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            stars: None,
            black_holes: None,
        }
    }

    fn req(snap: &GasSnapshot, field: &str, method: MapMethod) -> MapRequest {
        MapRequest {
            field: MapField::from_name(field).unwrap(),
            weight: MapWeight::Mass,
            method,
            camera: ProjectionCamera::from_view_name(snap, "face"),
            half_extent_kpc: 50.0,
            depth_kpc: None,
            n_pix: 64,
        }
    }

    fn centre(m: &FieldMap) -> f64 {
        m.values[(m.height / 2) * m.width + m.width / 2] as f64
    }

    #[test]
    fn uniform_slab_weighted_temperature_is_constant() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let m = render_field_map(&snap, &req(&snap, "T", MapMethod::Weighted)).unwrap();
        assert!(m.log);
        let inner: Vec<f32> = (16..48)
            .flat_map(|y| (16..48).map(move |x| (x, y)))
            .map(|(x, y)| m.values[y * 64 + x])
            .collect();
        for v in inner {
            assert!((v as f64 - 2.0e5_f64.log10()).abs() < 1e-5, "T map {v}");
        }
    }

    #[test]
    fn column_conserves_volume_integral() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 80.0; // whole slab plus kernel support inside the frame
        let m = render_field_map(&snap, &r).unwrap();
        let area_cm2 = (m.pixel_scale_kpc * KPC_TO_CM).powi(2);
        let total: f64 = m
            .values
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10f64.powf(v as f64) * area_cm2)
            .sum();
        // sum n_H V over all cells
        let expect = 1e-3 * (100.0 * 100.0 * 80.0) * crate::xray::KPC3_TO_CM3;
        assert!(
            ((total - expect) / expect).abs() < 1e-3,
            "{total} vs {expect}"
        );
        // centre pixel: N_H = n_H * L
        let n_c = 10f64.powf(centre(&m));
        let n_exp = 1e-3 * 80.0 * KPC_TO_CM;
        assert!(((n_c - n_exp) / n_exp).abs() < 0.02, "{n_c} vs {n_exp}");
    }

    #[test]
    fn slice_converges_to_projection_and_depth_cuts_cells() {
        // cool midplane |z| < 20 kpc inside hot outer layers
        let snap = slab(
            20,
            8,
            50.0,
            40.0,
            |z| if z.abs() > 20.0 { 1e6 } else { 1e4 },
        );
        let proj = render_field_map(&snap, &req(&snap, "T", MapMethod::Weighted)).unwrap();
        let wide = MapMethod::Slice {
            thickness_kpc: 1.0e6,
        };
        let wide = render_field_map(&snap, &req(&snap, "T", wide)).unwrap();
        assert_eq!(proj.values, wide.values);
        // mass-weighted mean of equal 1e4 and 1e6 masses
        assert!((centre(&proj) - (0.5 * (1e4 + 1e6_f64)).log10()).abs() < 1e-4);

        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.depth_kpc = Some(20.0); // |z| <= 10 kpc plus hsml keeps only the cool layers
        let thin = render_field_map(&snap, &r).unwrap();
        assert!(thin.cells_used < proj.cells_used);
        assert!(
            (centre(&thin) - 4.0).abs() < 1e-4,
            "thin T {}",
            centre(&thin)
        );
    }

    #[test]
    fn weighting_changes_the_mean() {
        // hot upper half is 10x denser and 10x heavier, so cell volumes stay equal
        let mut snap = slab(20, 8, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        for i in 0..snap.len() {
            if snap.z_kpc[i] > 0.0 {
                snap.nh_cm3[i] *= 10.0;
                snap.mass_msun[i] *= 10.0;
            }
        }
        let t = |w: &str| {
            let mut r = req(&snap, "T", MapMethod::Weighted);
            r.weight = MapWeight::from_name(w).unwrap();
            centre(&render_field_map(&snap, &r).unwrap())
        };
        let by_mass = ((10.0 * 1e6 + 1e4) / 11.0_f64).log10();
        let by_vol = (0.5 * (1e6 + 1e4_f64)).log10();
        assert!((t("mass") - by_mass).abs() < 1e-4, "mass {}", t("mass"));
        assert!(
            (t("volume") - by_vol).abs() < 1e-4,
            "volume {}",
            t("volume")
        );
        assert!((t("none") - by_vol).abs() < 1e-4, "none {}", t("none"));
        // n_H V is proportional to mass here
        assert!((t("nH") - by_mass).abs() < 1e-4, "nH-weighted {}", t("nH"));
    }

    #[test]
    fn edge_on_view_puts_the_slab_axis_vertical() {
        let snap = slab(20, 8, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge");
        let m = render_field_map(&snap, &r).unwrap();
        assert_eq!(m.view, "edge");
        // row 0 is -half along `up` (= +z for edge-on): z = -20 kpc at row ~19, +20 at row ~44
        let at = |row: usize| m.values[row * m.width + m.width / 2] as f64;
        assert!((at(19) - 4.0).abs() < 1e-4, "lower {}", at(19));
        assert!((at(44) - 6.0).abs() < 1e-4, "upper {}", at(44));
        // column through the 100 kpc wide slab along the edge-on LOS
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge");
        let c = render_field_map(&snap, &r).unwrap();
        let n_exp = 1e-3 * 100.0 * KPC_TO_CM;
        let n_c = 10f64.powf(centre(&c));
        assert!(((n_c - n_exp) / n_exp).abs() < 0.02, "{n_c} vs {n_exp}");
    }

    #[test]
    fn surface_brightness_matches_slab_convention() {
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.meta.redshift = 0.5;
        let m = render_field_map(&snap, &req(&snap, "SB_OVI_1032", MapMethod::Column)).unwrap();
        assert_eq!(m.unit, "log10(erg s^-1 cm^-2 arcsec^-2)");
        let idx = crate::emissivity::line_index_by_id("OVI_1032").unwrap();
        // SB = integral(eps ds) / (4 pi (1+z)^4) per arcsec^2 through the 80 kpc deep slab
        let expect = crate::emissivity::slab_log10_surface_brightness(
            idx,
            -3.0,
            0.3_f64.log10(),
            2.0e5_f64.log10(),
            80.0,
            0.5,
        );
        assert!(
            (centre(&m) - expect).abs() < 0.01,
            "{} vs {expect}",
            centre(&m)
        );
    }

    #[test]
    fn max_min_ip_and_dispersion() {
        let snap = slab(20, 8, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        let mx = render_field_map(&snap, &req(&snap, "T", MapMethod::MaxIp)).unwrap();
        let mn = render_field_map(&snap, &req(&snap, "T", MapMethod::MinIp)).unwrap();
        assert!((centre(&mx) - 6.0).abs() < 1e-5);
        assert!((centre(&mn) - 4.0).abs() < 1e-5);
        // alternating +-30 km/s layers along the LOS: mean 0, dispersion 30
        let s = render_field_map(&snap, &req(&snap, "velsigma_los", MapMethod::Weighted)).unwrap();
        assert!((centre(&s) - 30.0).abs() < 1e-3, "sigma {}", centre(&s));
        let v = render_field_map(&snap, &req(&snap, "vel_los", MapMethod::Weighted)).unwrap();
        assert!(centre(&v).abs() < 1e-3);
    }

    #[test]
    fn kinematic_maps_are_in_the_halo_frame() {
        // radial outflow at 100 km/s, then the whole slab boosted by a uniform bulk velocity
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 1e5);
        let boost = [300.0_f32, -200.0, 150.0];
        for i in 0..snap.len() {
            let r = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
            let rn = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
            snap.vx_kms[i] = 100.0 * r[0] / rn + boost[0];
            snap.vy_kms[i] = 100.0 * r[1] / rn + boost[1];
            snap.vz_kms[i] = 100.0 * r[2] / rn + boost[2];
        }
        let b = gas_bulk_velocity(&snap);
        for k in 0..3 {
            assert!((b[k] - boost[k] as f64).abs() < 1e-3, "bulk {b:?}");
        }
        let vr = render_field_map(&snap, &req(&snap, "vrad", MapMethod::Weighted)).unwrap();
        for p in [(20, 20), (32, 32), (44, 40)] {
            let v = vr.values[p.1 * 64 + p.0] as f64;
            assert!((v - 100.0).abs() < 1e-2, "vrad {v} at {p:?}");
        }
        // outflow is symmetric about the midplane, so the face-on LOS mean vanishes
        let vl = render_field_map(&snap, &req(&snap, "vel_los", MapMethod::Weighted)).unwrap();
        assert!(centre(&vl).abs() < 1e-2, "vel_los {}", centre(&vl));
    }

    #[test]
    fn ksz_follows_the_camera() {
        // v_y = +50 for x > 0 and -50 for x < 0 (zero bulk); face-on LOS sees only +-30 km/s v_z
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 1e5);
        for i in 0..snap.len() {
            snap.vy_kms[i] = if snap.x_kpc[i] > 0.0 { 50.0 } else { -50.0 };
        }
        let mut r = req(&snap, "Ksz", MapMethod::Weighted);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge"); // los = -y, right = +x
        let m = render_field_map(&snap, &r).unwrap();
        let ne = 1.16e-3;
        let at = |m: &FieldMap, x: usize| m.values[32 * 64 + x] as f64;
        assert!(
            (at(&m, 48) + ne * 50.0).abs() < 1e-6,
            "right {}",
            at(&m, 48)
        );
        assert!((at(&m, 16) - ne * 50.0).abs() < 1e-6, "left {}", at(&m, 16));
        let f = render_field_map(&snap, &req(&snap, "Ksz", MapMethod::Weighted)).unwrap();
        assert!(at(&f, 48).abs() < 1e-6, "face-on {}", at(&f, 48));
    }

    #[test]
    fn rejects_invalid_combinations_and_parses_names() {
        let snap = slab(4, 2, 50.0, 40.0, |_| 1e5);
        assert!(render_field_map(&snap, &req(&snap, "T", MapMethod::Column)).is_err());
        assert!(render_field_map(&snap, &req(&snap, "velsigma_los", MapMethod::MaxIp)).is_err());
        assert_eq!(
            MapField::from_name("O VI"),
            Some(MapField::Cell(VolumeField::Ion(IonId::OVI)))
        );
        assert_eq!(MapField::from_name("stars_gri"), None);
        assert_eq!(
            MapWeight::from_name("O VI"),
            Some(MapWeight::Field(VolumeField::Ion(IonId::OVI)))
        );
        assert_eq!(
            MapMethod::from_name("sphMap_maxIP", None),
            Some(MapMethod::MaxIp)
        );
    }
}
