//! Mock emission position-position-velocity (PPV) cubes from native gas cells.
//!
//! Each cell's CLOUDY line emissivity is deposited exactly as in the 2D surface-brightness map
//! ([`crate::maps::render_field_map`] with `SB_<line>`, the column method and the default `fast`
//! deposition: same centre, depth cut and normalised M4 kernel), and spread along the spectral
//! axis by a Gaussian line profile integrated over every channel. Summing the cube over
//! wavelength therefore gives the SB map.
//!
//! Spectral model per cell (optically thin, as the SB maps; see `USEOFDATA.md`):
//! - centre: relativistic Doppler shift of the peculiar velocity in the halo frame for an observer
//!   at `-los` (so `+los` recedes), `lambda = lambda_c gamma (1 + beta . los)` with `gamma` from
//!   the full speed (the transverse Doppler term is kept) and `lambda_c = lambda_vac (1 + z)`;
//!   the axis is the optical velocity `v = c (lambda / lambda_c - 1)`, linear in wavelength;
//! - width: thermal Doppler `sigma^2 = k_B T / m` of the emitting element in the cell frame,
//!   stretched by the same Doppler factor, plus the instrument LSF (Gaussian with FWHM
//!   `lambda_c / R`) in quadrature, which is exact for Gaussians.
//!
//! Intensity Doppler boosting (first order in beta) is not applied, as in the SB maps.
//!
//! Units: `10^-20 erg s^-1 cm^-2 arcsec^-2 A^-1` per observed Angstrom, with the `(1+z)^-4`
//! surface-brightness dimming of [`crate::emissivity::surface_brightness_cgs`].
//!
//! Lines tabulated as summed doublets have no component ratio in the table and are refused.
//! The reference implementation is yt_astro_analysis `PPVCube`.

use crate::emissivity::{line_index_by_id, surface_brightness_cgs, EMISSION_LINES};
use crate::ionization::IonId;
use crate::maps::{gas_bulk_velocity, resolve_half_extent_kpc};
use crate::projections::{m4_kernel_weight, ProjectionCamera, MAX_KERNEL_RADIUS_PIX};
use crate::snapshot::GasSnapshot;
use crate::synthetic_ifu::{effective_resolving_power, SyntheticIfuInstrument, C_KMS};
use crate::volume::{cell_volume_and_h_kpc, VolumeField};
use crate::xray::KPC_TO_CM;
use rayon::prelude::*;
use serde::Serialize;

pub const MIN_PPV_PIX: usize = 4;
pub const MAX_PPV_PIX: usize = 128;
pub const MIN_PPV_CHANNELS: usize = 8;
pub const MAX_PPV_CHANNELS: usize = 256;
/// Cube values are stored in units of `10^-20 erg s^-1 cm^-2 arcsec^-2 A^-1`.
pub const PPV_FLUX_SCALE: f64 = 1.0e20;
pub const PPV_BUNIT: &str = "10**(-20) erg / (Angstrom arcsec2 cm2 s)";
/// Distance used for the angular WCS when `z <= 1e-4`, where `D_A -> 0`
/// (same convention as [`crate::regions::wcs_kpc_per_arcsec_or_distance`] callers).
pub const PPV_LOCAL_DISTANCE_MPC: f64 = 20.0;
/// Profile support in units of sigma; the Gaussian tail beyond 9 sigma is `< 2e-19`.
const PROFILE_HALF_WIDTH_SIGMA: f64 = 9.0;
const FWHM_TO_SIGMA: f64 = 1.0 / 2.354_820_045_030_949_3;
const MAX_DV_KMS: f64 = 1000.0;
const AUTO_DV_MIN_KMS: f64 = 10.0;
const AUTO_FLUX_IN_WINDOW: f64 = 0.999;

/// Emitting element (mass from [`crate::ionization::ION_SPECS`]) of each single-transition line;
/// `None` for lines the CLOUDY table stores as summed doublets.
fn emitter(line_id: &str) -> Option<IonId> {
    match line_id {
        "Ha_6563" | "Lya_1216" => Some(IonId::HI),
        "OIII_5007" => Some(IonId::OI),
        "NII_6583" => Some(IonId::NV),
        "CIII_977" => Some(IonId::CIII),
        "OVII_21.6" => Some(IonId::OVII),
        "FeXXV_1.85" => Some(IonId::FeXVII),
        // [O II] 3726/29, Mg II 2796/2803, C IV 1548/51, O VI 1032/38, O VIII 18.967/18.973
        _ => None,
    }
}

#[derive(Debug, Clone)]
pub struct PpvRequest {
    /// CLOUDY emission line id or shorthand (see [`crate::emissivity::EMISSION_LINES`]).
    pub line: String,
    pub camera: ProjectionCamera,
    pub half_extent_kpc: f64,
    /// Full LOS depth kept around the centre [kpc]; `None` = whole snapshot.
    pub depth_kpc: Option<f64>,
    pub n_pix: usize,
    pub n_chan: usize,
    /// Channel width in optical velocity [km/s]; `None` picks the narrowest width (from 10 km/s)
    /// whose window holds at least 99.9% of the line flux.
    pub dv_kms: Option<f64>,
    /// Instrument whose spectral resolution is applied; `None` gives the intrinsic cube.
    pub instrument: Option<SyntheticIfuInstrument>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PpvCube {
    pub snapshot_name: String,
    pub line_id: String,
    pub line_label: String,
    /// Vacuum rest wavelength [A] (air table values above 2000 A converted to vacuum).
    pub rest_wavelength_vac_a: f64,
    /// Observed wavelength of zero velocity, `lambda_vac (1 + z)` [A].
    pub lambda_center_a: f64,
    pub redshift: f64,
    pub n_pix: usize,
    pub n_chan: usize,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub kpc_per_arcsec: f64,
    pub dv_kms: f64,
    /// Channel width in observed wavelength [A].
    pub d_lambda_a: f64,
    /// Channel-centre optical velocities [km/s].
    pub velocity_kms: Vec<f64>,
    pub instrument: Option<String>,
    pub resolving_power: Option<f64>,
    pub lsf_fwhm_kms: f64,
    pub cells_used: usize,
    /// Fraction of the deposited line flux whose profile falls inside the velocity window.
    pub flux_in_window: f64,
    pub view: String,
    /// True when sky East is the camera `right` (`right x up` points away from the observer).
    #[serde(skip)]
    pub east_is_right: bool,
    /// Explicit warning when the embedded `z = 0` FG11 UVB emissivity table is evaluated at `z > 0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uvb_warning: Option<String>,
    /// FITS order `ix + n * (iy + n * k)`, in [`PPV_BUNIT`]; `ix` along the camera `right`.
    #[serde(skip)]
    pub data: Vec<f64>,
}

/// `erfc(x)` for `x >= 0` as `exp(-x^2) Re w(i x)` with the Weideman (1994) Faddeeva function
/// of [`crate::voigt::faddeeva_voigt_h`] (`< 1e-12` error).
fn erfc_nonneg(x: f64) -> f64 {
    if x > 26.0 {
        return 0.0;
    }
    (-x * x).exp() * crate::voigt::faddeeva_voigt_h(x, 0.0)
}

/// Upper Gaussian tail `Q(|t|) = 0.5 erfc(|t| / sqrt 2)`.
#[inline]
fn tail(t: f64) -> f64 {
    0.5 * erfc_nonneg(t.abs() * std::f64::consts::FRAC_1_SQRT_2)
}

/// Fraction of `N(0, 1)` in `[a, b]`, from tails only so wing bins keep full precision.
#[inline]
fn bin_fraction(a: f64, b: f64) -> f64 {
    if a >= 0.0 {
        tail(a) - tail(b)
    } else if b <= 0.0 {
        tail(b) - tail(a)
    } else {
        1.0 - tail(a) - tail(b)
    }
}

struct Acc {
    cube: Vec<f64>,
    cells: usize,
    total: f64,
    inside: f64,
    stencil: Vec<(usize, f64)>,
    spec: Vec<f64>,
}

pub fn render_ppv_cube(snap: &GasSnapshot, req: &PpvRequest) -> Result<PpvCube, String> {
    if let Some(dv) = req.dv_kms {
        return render_with_dv(snap, req, dv);
    }
    let mut cube = render_with_dv(snap, req, AUTO_DV_MIN_KMS)?;
    if cube.flux_in_window >= AUTO_FLUX_IN_WINDOW {
        return Ok(cube);
    }
    // Start where the window half-width covers the default window plus 6 LSF sigma, then double.
    let half = 0.5 * cube.n_chan as f64;
    let mut dv = ((half * AUTO_DV_MIN_KMS + 6.0 * cube.lsf_fwhm_kms * FWHM_TO_SIGMA) / half)
        .clamp(2.0 * AUTO_DV_MIN_KMS, MAX_DV_KMS);
    loop {
        cube = render_with_dv(snap, req, dv)?;
        if cube.flux_in_window >= AUTO_FLUX_IN_WINDOW || dv >= MAX_DV_KMS {
            return Ok(cube);
        }
        dv = (2.0 * dv).min(MAX_DV_KMS);
    }
}

fn render_with_dv(snap: &GasSnapshot, req: &PpvRequest, dv_kms: f64) -> Result<PpvCube, String> {
    let line_idx = line_index_by_id(&req.line)
        .ok_or_else(|| format!("unknown emission line '{}'", req.line))?;
    let line = &EMISSION_LINES[line_idx];
    let ion = emitter(line.id).ok_or_else(|| {
        format!(
            "{} is tabulated as a summed doublet without a component ratio, so it has no exact \
             line profile; pick a single-transition line",
            line.label
        )
    })?;
    if !(dv_kms.is_finite() && (0.1..=MAX_DV_KMS).contains(&dv_kms)) {
        return Err(format!("dv_kms must be in [0.1, {MAX_DV_KMS}], got {dv_kms}"));
    }
    let n = req.n_pix.clamp(MIN_PPV_PIX, MAX_PPV_PIX);
    let nc = req.n_chan.clamp(MIN_PPV_CHANNELS, MAX_PPV_CHANNELS);
    let n_pix = n * n;
    let z = snap.meta.redshift.max(0.0);
    let rest_vac = crate::io::ifu::air_to_vacuum_angstrom(line.wave_a);
    let lambda_c = rest_vac * (1.0 + z);
    let resolving_power = match req.instrument {
        Some(inst) => Some(effective_resolving_power(inst, lambda_c)?),
        None => None,
    };
    // An LSF of constant FWHM lambda_c / R in wavelength is constant in optical velocity.
    let lsf_fwhm_kms = resolving_power.map_or(0.0, |r| C_KMS / r);
    let sigma_lsf2 = (lsf_fwhm_kms * FWHM_TO_SIGMA).powi(2);
    // sigma_th^2 = k_B T / m in (km/s)^2
    let kt_over_m = crate::profiles::K_B_ERG / (ion.spec().mass_amu * crate::voigt::AMU_G) * 1.0e-10;

    let half = resolve_half_extent_kpc(snap, req.half_extent_kpc, None)?;
    let half_depth = req
        .depth_kpc
        .filter(|d| d.is_finite() && *d > 0.0)
        .map_or(f64::INFINITY, |d| 0.5 * d);
    let pix = 2.0 * half / n as f64;
    let inv_pix = 1.0 / pix;
    let inv_area = inv_pix * inv_pix;
    let (right, up, los) = (req.camera.right, req.camera.up, req.camera.los);
    let center = snap.effective_center_kpc();
    let bulk = gas_bulk_velocity(snap);
    let v_lo = -0.5 * nc as f64 * dv_kms;
    let inv_dv = 1.0 / dv_kms;
    let field = VolumeField::SbLine(line_idx);

    let make = || Acc {
        cube: vec![0.0; n_pix * nc],
        cells: 0,
        total: 0.0,
        inside: 0.0,
        stencil: Vec::with_capacity(128),
        spec: vec![0.0; nc],
    };
    // Bound the fold accumulators (each holds n^2 * n_chan f64) to at most 8.
    let n_acc = rayon::current_num_threads().clamp(1, 8);
    let min_len = snap.len().div_ceil(n_acc).max(1024);
    let last = n as i32 - 1;

    let acc = (0..snap.len())
        .into_par_iter()
        .with_min_len(min_len)
        .fold(make, |mut g, i| {
            // Selection and kernel stencil identical to `render_field_map` (column method).
            let dx = snap.x_kpc[i] as f64 - center[0];
            let dy = snap.y_kpc[i] as f64 - center[1];
            let dz = snap.z_kpc[i] as f64 - center[2];
            let (vol, h_kpc) = cell_volume_and_h_kpc(
                snap.mass_msun[i],
                snap.nh_cm3[i],
                snap.hsml_kpc[i],
            );
            let d_los = dx * los[0] + dy * los[1] + dz * los[2];
            if d_los.abs() - h_kpc > half_depth {
                return g;
            }
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            let r_max = h_kpc
                .max(1.35 * pix)
                .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
            if u + r_max < -half || u - r_max > half || v + r_max < -half || v - r_max > half {
                return g;
            }
            let eps = crate::volume::evaluate_cell_linear_snapshot_with_lut(field, snap, i, z, None);
            if !(eps.is_finite() && eps > 0.0) {
                return g;
            }
            let px = (u + half) * inv_pix - 0.5;
            let py = (v + half) * inv_pix - 0.5;
            let r_max_pix = r_max * inv_pix;
            let r_pix = r_max_pix.ceil() as i32;
            let (cx, cy) = (px.round() as i32, py.round() as i32);
            let inv_r = pix / r_max;
            let inv_r2 = inv_r * inv_r;
            g.stencil.clear();
            let mut w_sum = 0.0;
            for oy in -r_pix..=r_pix {
                let iy = cy + oy;
                let ddy = iy as f64 - py;
                let ddy2 = (ddy * ddy) * inv_r2;
                if ddy2 >= 1.0 {
                    continue;
                }
                let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
                let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
                let y_in = iy >= 0 && iy <= last;
                let row_off = if y_in { iy as usize * n } else { 0 };
                for ix in ix0..=ix1 {
                    let ddx = ix as f64 - px;
                    let q2 = ddy2 + (ddx * ddx) * inv_r2;
                    if q2 < 1.0 {
                        let k = m4_kernel_weight(q2.sqrt());
                        if k > 0.0 {
                            w_sum += k;
                            if y_in && ix >= 0 && ix <= last {
                                g.stencil.push((row_off + ix as usize, k));
                            }
                        }
                    }
                }
            }
            if w_sum <= 1e-18 {
                return g;
            }
            let num = eps * vol * inv_area;

            // Line profile in optical velocity.
            let vel = [
                snap.vx_kms[i] as f64 - bulk[0],
                snap.vy_kms[i] as f64 - bulk[1],
                snap.vz_kms[i] as f64 - bulk[2],
            ];
            let beta_los = (vel[0] * los[0] + vel[1] * los[1] + vel[2] * los[2]) / C_KMS;
            let beta2 = (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]) / (C_KMS * C_KMS);
            // lambda_obs / lambda_emit = gamma (1 + beta . los) (Rybicki & Lightman 1979, Sec. 4.1).
            let dop = (1.0 + beta_los) / (1.0 - beta2).sqrt();
            let mu = C_KMS * (dop - 1.0);
            // The cell-frame thermal profile is stretched by the same factor in wavelength.
            let sig_th = (kt_over_m * (snap.temp_k[i] as f64).max(0.0)).sqrt() * dop;
            let sigma = (sig_th * sig_th + sigma_lsf2).sqrt();
            if !(mu.is_finite() && sigma.is_finite()) {
                return g;
            }
            let (k0, k1, frac_in) = if sigma > 0.0 {
                let k0 = (((mu - PROFILE_HALF_WIDTH_SIGMA * sigma - v_lo) * inv_dv).floor()).max(0.0);
                let k1 = (((mu + PROFILE_HALF_WIDTH_SIGMA * sigma - v_lo) * inv_dv).floor()).min(nc as f64 - 1.0);
                if k1 < k0 {
                    (1, 0, 0.0)
                } else {
                    let (k0, k1) = (k0 as usize, k1 as usize);
                    let inv_s = 1.0 / sigma;
                    let mut s = 0.0;
                    for (k, slot) in g.spec.iter_mut().enumerate().take(k1 + 1).skip(k0) {
                        let a = (v_lo + k as f64 * dv_kms - mu) * inv_s;
                        *slot = bin_fraction(a, a + dv_kms * inv_s);
                        s += *slot;
                    }
                    (k0, k1, s)
                }
            } else {
                // T = 0 and no LSF: a delta function in the channel holding mu.
                let kf = ((mu - v_lo) * inv_dv).floor();
                if kf >= 0.0 && kf < nc as f64 {
                    g.spec[kf as usize] = 1.0;
                    (kf as usize, kf as usize, 1.0)
                } else {
                    (1, 0, 0.0)
                }
            };
            g.cells += 1;
            g.total += num;
            g.inside += num * frac_in;
            if k1 < k0 {
                return g;
            }
            let num_s = num / w_sum;
            for &(p, kw) in &g.stencil {
                let w = num_s * kw;
                let row = &mut g.cube[p * nc + k0..=p * nc + k1];
                for (c, &f) in row.iter_mut().zip(&g.spec[k0..=k1]) {
                    *c += w * f;
                }
            }
            g
        })
        .reduce_with(|mut x, y| {
            for (a, b) in x.cube.iter_mut().zip(&y.cube) {
                *a += b;
            }
            x.cells += y.cells;
            x.total += y.total;
            x.inside += y.inside;
            x
        })
        .unwrap_or_else(make);

    // Per channel: SB_k / d_lambda, the map's integral(eps ds) -> SB conversion per pixel.
    let d_lambda_a = lambda_c * dv_kms / C_KMS;
    let scale = KPC_TO_CM * surface_brightness_cgs(1.0, z) / d_lambda_a * PPV_FLUX_SCALE;
    let mut data = vec![0.0_f64; n_pix * nc];
    for p in 0..n_pix {
        for k in 0..nc {
            data[p + n_pix * k] = acc.cube[p * nc + k] * scale;
        }
    }
    let kpc_per_arcsec = crate::regions::wcs_kpc_per_arcsec_or_distance(z, PPV_LOCAL_DISTANCE_MPC);
    // East x North points away from the observer, i.e. along +los: East is +right when
    // right x up = +los (every right-handed camera), -right otherwise.
    let east_is_right = req.camera.east_is_right();
    Ok(PpvCube {
        snapshot_name: snap.meta.name.clone(),
        line_id: line.id.to_string(),
        line_label: line.label.to_string(),
        rest_wavelength_vac_a: rest_vac,
        lambda_center_a: lambda_c,
        redshift: z,
        n_pix: n,
        n_chan: nc,
        half_extent_kpc: half,
        pixel_scale_kpc: pix,
        kpc_per_arcsec,
        dv_kms,
        d_lambda_a,
        velocity_kms: (0..nc).map(|k| v_lo + (k as f64 + 0.5) * dv_kms).collect(),
        instrument: req.instrument.map(|i| i.metadata().display_name),
        resolving_power,
        lsf_fwhm_kms,
        cells_used: acc.cells,
        flux_in_window: if acc.total > 0.0 { acc.inside / acc.total } else { 1.0 },
        view: req.camera.view_label.to_string(),
        east_is_right,
        uvb_warning: crate::emissivity::uvb_redshift_warning(z),
        data,
    })
}

/// FITS primary HDU (`BITPIX = -32`) with `RA---TAN`/`DEC--TAN` and a vacuum `WAVE` axis.
pub fn ppv_cube_fits(cube: &PpvCube) -> Result<Vec<u8>, String> {
    let n = cube.n_pix;
    let data: Vec<f32> = cube.data.iter().map(|&v| v as f32).collect();
    let pix_deg = cube.pixel_scale_kpc / cube.kpc_per_arcsec / 3600.0;
    let distance = if cube.redshift > 1e-4 {
        format!("Planck18 D_A at z = {}", cube.redshift)
    } else {
        format!("assumed distance {PPV_LOCAL_DISTANCE_MPC} Mpc (z = 0)")
    };
    let lsf = match (&cube.instrument, cube.resolving_power) {
        (Some(name), Some(r)) => format!("LSF {name}: Gaussian, R = {r:.1}, FWHM = {:.3} km/s", cube.lsf_fwhm_kms),
        _ => "No instrument LSF: intrinsic thermal + kinematic profiles".to_string(),
    };
    let meta = crate::fits_export::FitsWcsMetadata {
        // FITS headers are ASCII: use the line id, not the Unicode label.
        object: format!("{} {}", cube.snapshot_name, cube.line_id),
        bunit: PPV_BUNIT.to_string(),
        ctype: ["RA---TAN".to_string(), "DEC--TAN".to_string(), "WAVE".to_string()],
        crpix: [0.5 * (n as f64 + 1.0), 0.5 * (n as f64 + 1.0), 1.0],
        crval: [0.0, 0.0, cube.lambda_center_a * (1.0 + cube.velocity_kms[0] / C_KMS)],
        // RA grows toward East; with East along +right that is CDELT1 > 0 (a mirrored layout
        // that WCS viewers display East-left), so sky parity matches the velocity sign.
        cdelt: [if cube.east_is_right { pix_deg } else { -pix_deg }, pix_deg, cube.d_lambda_a],
        cunit: ["deg".to_string(), "deg".to_string(), "Angstrom".to_string()],
        redshift: Some(cube.redshift),
        layer: Some(cube.line_id.clone()),
        comments: vec![
            format!("PPV cube of {} from CLOUDY emissivities of native cells", cube.line_id),
            format!(
                "Vacuum rest {:.4} A; zero velocity at {:.4} A",
                cube.rest_wavelength_vac_a, cube.lambda_center_a
            ),
            "Optically thin intrinsic emission, no radiative transfer".to_string(),
            "Thermal + relativistic Doppler, halo frame, observer at -LOS".to_string(),
            lsf,
            format!("Pixel {:.4} kpc, {distance}", cube.pixel_scale_kpc),
            "Axis 1 along camera right; sky position arbitrary (RA = Dec = 0)".to_string(),
            "No intensity Doppler boosting; sky parity matches 2D map FITS".to_string(),
            format!("Flux inside velocity window: {:.6}", cube.flux_in_window),
        ],
        history: vec![format!("HaloSight PPV: {} cells, view {}", cube.cells_used, cube.view)],
        ..Default::default()
    };
    crate::fits_export::write_fits_3d(&data, n, n, cube.n_chan, &meta)
}

/// Render a PPV cube and wrap it as an [`crate::io::IfuCube`] for the IFU viewer, through the
/// same FITS bytes the user downloads.
pub fn ppv_viewer_cube(snap: &GasSnapshot, req: &PpvRequest) -> Result<crate::io::IfuCube, String> {
    let cube = render_ppv_cube(snap, req)?;
    let bytes = ppv_cube_fits(&cube)?;
    let parsed = crate::io::fits_loader::parse_fits_cube_from_bytes(&bytes)
        .map_err(|e| format!("PPV FITS round trip failed: {e}"))?;
    let mut ifu = crate::io::IfuCube::from_fits_cube(
        parsed,
        format!("{} {}", cube.snapshot_name, cube.line_label),
        format!("ppv:{}", cube.line_id),
    );
    ifu.cube.telescope = cube.instrument.clone().unwrap_or_else(|| "Intrinsic".to_string());
    ifu.spectral_axis.velocity_kms = cube.velocity_kms.clone();
    ifu.spectral_axis.dv_kms = cube.dv_kms;
    ifu.spectral_axis.rest_wav_a = Some(cube.rest_wavelength_vac_a);
    ifu.redshift = Some(cube.redshift);
    Ok(ifu)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
    use crate::snapshot::{SimFormat, SnapshotMeta};

    fn snapshot(cells: &[([f64; 3], [f64; 3], f64)], h: f64, redshift: f64) -> GasSnapshot {
        let n = cells.len();
        let nh = 1e-2;
        let rho = nh * crate::xray::M_P_G / crate::xray::X_HYDROGEN * crate::xray::KPC3_TO_CM3
            / crate::xray::MSUN_G;
        let m = (rho * h * h * h) as f32;
        let f = |j: usize, a: usize| cells.iter().map(|c| [c.0, c.1][a][j] as f32).collect::<Vec<_>>();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "ppv".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift,
                box_size_kpc: 200.0,
                center_kpc: [0.0; 3],
                rvir_kpc: 50.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: f(0, 0),
            y_kpc: f(1, 0),
            z_kpc: f(2, 0),
            vx_kms: f(0, 1),
            vy_kms: f(1, 1),
            vz_kms: f(2, 1),
            nh_cm3: vec![nh as f32; n],
            temp_k: cells.iter().map(|c| c.2 as f32).collect(),
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: vec![h as f32; n],
            mass_msun: vec![m; n],
            x_hi: vec![1e-2; n],
            bx_ug: vec![0.0; n],
            by_ug: vec![0.0; n],
            bz_ug: vec![0.0; n],
            ne_cm3: vec![1.16e-2; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    fn request(snap: &GasSnapshot, line: &str, n: usize) -> PpvRequest {
        PpvRequest {
            line: line.to_string(),
            camera: ProjectionCamera::from_view_name(snap, "face"),
            half_extent_kpc: 40.0,
            depth_kpc: None,
            n_pix: n,
            n_chan: 256,
            dv_kms: Some(4.0),
            instrument: None,
        }
    }

    fn spectrum(c: &PpvCube) -> Vec<f64> {
        let np = c.n_pix * c.n_pix;
        (0..c.n_chan).map(|k| c.data[k * np..(k + 1) * np].iter().sum()).collect()
    }

    #[test]
    fn erfc_matches_reference_values() {
        // erfc values to 16 digits (Abramowitz & Stegun Table 7.1; DLMF 7.2).
        for (x, want) in [
            (0.0, 1.0),
            (0.5, 0.479_500_122_186_953_5),
            (1.0, 0.157_299_207_050_285_1),
            (2.0, 0.004_677_734_981_047_266),
            (3.0, 2.209_049_699_858_544e-5),
        ] {
            let got = erfc_nonneg(x);
            assert!(((got - want) / want).abs() < 1e-11, "erfc({x}) = {got}, want {want}");
        }
        assert!((bin_fraction(-1.0, 1.0) - 0.682_689_492_137_085_9).abs() < 1e-12);
    }

    #[test]
    fn summed_over_wavelength_equals_the_sb_map_pixel_by_pixel() {
        // Multi-cell cloud with shear and two temperatures, observed through MUSE at z = 0.3.
        let mut cells = Vec::new();
        for i in 0..9 {
            for j in 0..9 {
                for k in 0..3 {
                    let p = [(i as f64 - 4.0) * 6.0, (j as f64 - 4.0) * 6.0, (k as f64 - 1.0) * 6.0];
                    let t = if (i + j + k) % 2 == 0 { 1.2e4 } else { 3.0e4 };
                    cells.push((p, [p[1] * 2.0, -p[0] * 2.0, 5.0 * p[0] - 40.0 * (k as f64 - 1.0)], t));
                }
            }
        }
        let snap = snapshot(&cells, 5.0, 0.3);
        for view in ["face", "edge"] {
            let mut req = request(&snap, "Ha_6563", 32);
            req.camera = ProjectionCamera::from_view_name(&snap, view);
            req.instrument = Some(SyntheticIfuInstrument::MuseWfm);
            let cube = render_ppv_cube(&snap, &req).unwrap();
            assert!(cube.flux_in_window > 1.0 - 1e-12, "window {}", cube.flux_in_window);
            let map = render_field_map(
                &snap,
                &MapRequest {
                    field: MapField::from_name("SB_Ha_6563").unwrap(),
                    weight: MapWeight::Mass,
                    method: MapMethod::Column,
                    camera: req.camera,
                    half_extent_kpc: 40.0,
                    box_rvir: None,
                    depth_kpc: None,
                    n_pix: 32,
                    deposition: Default::default(),
                    model: Default::default(),
                },
            )
            .unwrap();
            let np = 32 * 32;
            let mut covered = 0;
            for p in 0..np {
                let sb: f64 = (0..cube.n_chan).map(|k| cube.data[p + np * k]).sum::<f64>()
                    * cube.d_lambda_a
                    / PPV_FLUX_SCALE;
                let m = map.values[p];
                if m.is_nan() {
                    assert_eq!(sb, 0.0, "pixel {p}");
                    continue;
                }
                covered += 1;
                let want = 10f64.powf(m as f64);
                assert!(((sb - want) / want).abs() < 1e-5, "{view} pixel {p}: {sb} vs {want}");
            }
            assert!(covered > 200, "{view}: {covered} covered pixels");
        }
    }

    #[test]
    fn single_cell_centroid_and_width() {
        // One cell receding at +1200 km/s along the face-on LOS (+z) and moving 900 km/s across
        // it, T = 2e4 K, plus a heavy cell at rest outside the image that fixes the halo frame.
        let mut snap = snapshot(
            &[([0.0; 3], [900.0, 0.0, 1200.0], 2.0e4), ([30.0, 30.0, 0.0], [0.0; 3], 2.0e4)],
            3.0,
            0.0,
        );
        snap.mass_msun[1] *= 1e6;
        snap.nh_cm3[1] *= 1e6;
        let mut req = request(&snap, "Ha_6563", 16);
        req.half_extent_kpc = 20.0;
        req.dv_kms = Some(15.0);
        let cube = render_ppv_cube(&snap, &req).unwrap();
        assert_eq!(cube.cells_used, 1);
        assert!(cube.flux_in_window > 1.0 - 1e-12);
        let s = spectrum(&cube);
        let tot: f64 = s.iter().sum();
        let mean: f64 = s.iter().zip(&cube.velocity_kms).map(|(f, v)| f * v).sum::<f64>() / tot;
        let bulk = gas_bulk_velocity(&snap);
        let b = [(900.0 - bulk[0]) / C_KMS, -bulk[1] / C_KMS, (1200.0 - bulk[2]) / C_KMS];
        let gamma = 1.0 / (1.0 - (b[0] * b[0] + b[1] * b[1] + b[2] * b[2])).sqrt();
        let dop = gamma * (1.0 + b[2]);
        let want = C_KMS * (dop - 1.0);
        assert!((mean - want).abs() < 0.1, "centroid {mean} vs {want}");
        // The beta^2 c / 2 terms (LOS and transverse) are ~4 km/s here, far above the tolerance.
        assert!((mean - C_KMS * b[2]).abs() > 3.0, "classical shift {}", C_KMS * b[2]);
        assert!(mean > 0.0, "receding gas must be redshifted");
        // Variance = (k T / m_H) stretched by the Doppler factor + dv^2 / 12 from the binning.
        let var: f64 = s.iter().zip(&cube.velocity_kms).map(|(f, v)| f * (v - mean).powi(2)).sum::<f64>() / tot;
        let sig_th = (crate::profiles::K_B_ERG * 2.0e4
            / (IonId::HI.spec().mass_amu * crate::voigt::AMU_G)
            * 1e-10)
            .sqrt()
            * dop;
        let want_var = sig_th * sig_th + 15.0 * 15.0 / 12.0;
        assert!(((var - want_var) / want_var).abs() < 1e-3, "variance {var} vs {want_var}");
    }

    #[test]
    fn emitter_masses_are_the_element_masses() {
        // Standard atomic weights (IUPAC) of the emitting element, not of the proxy ion.
        for (line, amu) in [
            ("Ha_6563", 1.00794),
            ("Lya_1216", 1.00794),
            ("OIII_5007", 15.9994),
            ("NII_6583", 14.0067),
            ("CIII_977", 12.0107),
            ("OVII_21.6", 15.9994),
            ("FeXXV_1.85", 55.845),
        ] {
            let m = emitter(line).unwrap().spec().mass_amu;
            assert!((m - amu).abs() < 2e-3, "{line}: {m} vs {amu}");
        }
    }

    #[test]
    fn sky_parity_matches_the_velocity_sign() {
        // Observer at -los: East x North must point along +los (away from the observer).
        // A cell offset toward East (up x los) must land on the larger-RA side of the image.
        let snap = snapshot(&[([0.0; 3], [0.0; 3], 1.0e4)], 3.0, 0.2);
        for view in ["face", "edge", "xy", "xz", "yz"] {
            let cam = ProjectionCamera::from_view_name(&snap, view);
            let (u, l) = (cam.up, cam.los);
            let east = [u[1] * l[2] - u[2] * l[1], u[2] * l[0] - u[0] * l[2], u[0] * l[1] - u[1] * l[0]];
            let p = [12.0 * east[0], 12.0 * east[1], 12.0 * east[2]];
            let mut req = request(&snap, "Ha_6563", 16);
            req.camera = cam;
            req.half_extent_kpc = 20.0;
            // A near-empty mirror cell keeps the snapshot centre at the origin.
            let q = [-p[0], -p[1], -p[2]];
            let mut one = snapshot(&[(p, [0.0; 3], 1.0e4), (q, [0.0; 3], 1.0e4)], 2.0, 0.2);
            one.nh_cm3[1] = 1e-9;
            one.ne_cm3[1] = 1e-9;
            let cube = render_ppv_cube(&one, &req).unwrap();
            let (hdr, pix) = crate::fits_export::read_fits_f32_pixels(&ppv_cube_fits(&cube).unwrap()).unwrap();
            let n = cube.n_pix;
            let col = |ix: usize| -> f64 {
                (0..n * cube.n_chan).map(|j| pix[ix + n * j] as f64).sum()
            };
            let (left, right_half): (f64, f64) = ((0..n / 2).map(col).sum(), (n / 2..n).map(col).sum());
            assert!(right_half > 1e3 * left || left > 1e3 * right_half, "{view}: {left} {right_half}");
            let east_px_higher = right_half > left;
            // RA increases with pixel index iff CDELT1 > 0.
            assert_eq!(east_px_higher, hdr.cdelt[0] > 0.0, "{view}: cdelt1 {}", hdr.cdelt[0]);
        }
    }

    #[test]
    fn lsf_adds_in_quadrature_and_conserves_flux() {
        // sigma_th(H, 1e4 K) = 9.1 km/s >> dv, so the binning term cancels in the difference.
        let snap = snapshot(&[([0.0; 3], [0.0; 3], 1.0e4)], 3.0, 0.0);
        let req = request(&snap, "Ha_6563", 16);
        let bare = render_ppv_cube(&snap, &req).unwrap();
        let mut req = req;
        req.instrument = Some(SyntheticIfuInstrument::MuseWfm);
        let obs = render_ppv_cube(&snap, &req).unwrap();
        assert_eq!(obs.resolving_power, Some(3000.0));
        let (a, b) = (spectrum(&bare), spectrum(&obs));
        let (ta, tb) = (a.iter().sum::<f64>(), b.iter().sum::<f64>());
        assert!(((ta - tb) / ta).abs() < 1e-12, "LSF changed the flux: {ta} vs {tb}");
        let var = |s: &[f64], t: f64| s.iter().zip(&obs.velocity_kms).map(|(f, v)| f * v * v).sum::<f64>() / t;
        let sig_lsf = C_KMS / 3000.0 * FWHM_TO_SIGMA;
        let d = var(&b, tb) - var(&a, ta);
        assert!(((d - sig_lsf * sig_lsf) / (sig_lsf * sig_lsf)).abs() < 1e-3, "{d}");
    }

    #[test]
    fn default_channels_widen_to_hold_a_broad_lsf() {
        // Fe XXV 1.85 with XRISM: R = E / 5 eV ~ 1340, an LSF FWHM ~ 224 km/s. O VII 21.6 is
        // below the 1.7 keV gate-valve-closed cutoff, so the window is narrowed to make it broad.
        let snap = snapshot(&[([0.0; 3], [0.0; 3], 5.0e7)], 3.0, 0.0);
        let mut req = request(&snap, "FeXXV_1.85", 8);
        req.n_chan = 16;
        req.instrument = Some(SyntheticIfuInstrument::XrismResolve);
        req.dv_kms = Some(10.0);
        let narrow = render_ppv_cube(&snap, &req).unwrap();
        assert!(narrow.flux_in_window < 0.5, "{}", narrow.flux_in_window);
        req.dv_kms = None;
        let auto = render_ppv_cube(&snap, &req).unwrap();
        assert!(auto.flux_in_window >= 0.999, "{} at dv {}", auto.flux_in_window, auto.dv_kms);
        assert!(auto.dv_kms > 10.0 && auto.dv_kms <= MAX_DV_KMS);
        // A narrow line keeps the 10 km/s default.
        let cool = snapshot(&[([0.0; 3], [0.0; 3], 1.0e4)], 3.0, 0.0);
        let mut ha = request(&cool, "Ha_6563", 8);
        ha.dv_kms = None;
        assert_eq!(render_ppv_cube(&cool, &ha).unwrap().dv_kms, 10.0);
    }

    #[test]
    fn wavelengths_are_vacuum_and_redshifted() {
        let snap = snapshot(&[([0.0; 3], [0.0; 3], 1.0e4)], 3.0, 0.5);
        let cube = render_ppv_cube(&snap, &request(&snap, "Ha_6563", 8)).unwrap();
        // H-alpha: 6562.81 A in air (CLOUDY label) is 6564.6 A in vacuum.
        assert!((cube.rest_wavelength_vac_a - 6564.62).abs() < 0.03, "{}", cube.rest_wavelength_vac_a);
        assert!((cube.lambda_center_a - 1.5 * cube.rest_wavelength_vac_a).abs() < 1e-9);
        // C III 977 is below 2000 A and already vacuum.
        let c3 = render_ppv_cube(&snap, &request(&snap, "CIII_977", 8)).unwrap();
        assert_eq!(c3.rest_wavelength_vac_a, 977.02);
    }

    #[test]
    fn doublets_and_out_of_band_lines_are_refused() {
        let snap = snapshot(&[([0.0; 3], [0.0; 3], 1.0e5)], 3.0, 0.0);
        for id in ["OVI_1032", "CIV_1548", "MgII_2798", "OII_3727", "OVIII_18.97"] {
            let err = render_ppv_cube(&snap, &request(&snap, id, 8)).unwrap_err();
            assert!(err.contains("doublet"), "{id}: {err}");
        }
        let mut req = request(&snap, "Ha_6563", 8);
        req.instrument = Some(SyntheticIfuInstrument::KcwiBlueMedium);
        assert!(render_ppv_cube(&snap, &req).unwrap_err().contains("bandpass"));
    }

    #[test]
    fn fits_has_celestial_and_spectral_wcs_and_round_trips() {
        let snap = snapshot(&[([0.0; 3], [0.0, 0.0, -60.0], 1.5e4)], 4.0, 0.2);
        let mut req = request(&snap, "Ha_6563", 12);
        req.n_chan = 64;
        req.dv_kms = Some(10.0);
        let cube = render_ppv_cube(&snap, &req).unwrap();
        let bytes = ppv_cube_fits(&cube).unwrap();
        let (hdr, pix) = crate::fits_export::read_fits_f32_pixels(&bytes).unwrap();
        assert_eq!(hdr.axes, vec![12, 12, 64]);
        assert_eq!(hdr.ctype, vec!["RA---TAN", "DEC--TAN", "WAVE"]);
        assert_eq!(hdr.cunit, vec!["deg", "deg", "Angstrom"]);
        assert_eq!(hdr.bunit, PPV_BUNIT);
        let pix_deg = cube.pixel_scale_kpc / crate::regions::wcs_kpc_per_arcsec(0.2) / 3600.0;
        assert!((hdr.cdelt[1] - pix_deg).abs() < 1e-9 * pix_deg, "{:?} vs {pix_deg}", hdr.cdelt);
        assert!((hdr.cdelt[0] - pix_deg).abs() < 1e-9 * pix_deg);
        // Right-handed face camera: East is +right, so RA grows with the pixel index.
        assert!(hdr.cdelt[0] > 0.0);
        assert!((hdr.cdelt[2] - cube.d_lambda_a).abs() < 1e-9);
        let lam0 = cube.lambda_center_a * (1.0 - 32.0 * 10.0 / C_KMS + 0.5 * 10.0 / C_KMS);
        assert!((hdr.crval[2] - lam0).abs() < 1e-6, "{} vs {lam0}", hdr.crval[2]);
        let k = 30;
        assert_eq!(pix[6 + 12 * (6 + 12 * k)], cube.data[6 + 12 * (6 + 12 * k)] as f32);
        let ifu = ppv_viewer_cube(&snap, &req).unwrap();
        assert_eq!(ifu.spectral_axis.velocity_kms.len(), 64);
        assert_eq!(ifu.redshift, Some(0.2));
    }
}
