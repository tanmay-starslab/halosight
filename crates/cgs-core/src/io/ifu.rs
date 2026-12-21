//! Pure-Rust 3D FITS IFU Datacube Scrubber & Moment-0/1/2 Map Engine (Wave 33).
//!
//! Supports arbitrary local 3D/4D(Stokes=1) FITS datacubes (MUSE, KCWI, MaNGA, TNG `iMaNGA`/`MaNGIA`,
//! ALMA, VLA) plus a built-in physically realistic synthetic rotating **MUSE / iMaNGA H-alpha + [N II]**
//! spiral disk datacube (`64x64x64`) for instant offline exploration.
//!
//! Computes rayon-parallel spectral-slab Moment Maps:
//! - **Moment 0 (Integrated Flux):** `M_0(x, y) = sum_k I_k(x, y) * |dv|`
//! - **Moment 1 (Intensity-Weighted Velocity):** `M_1(x, y) = sum_k (I_k * v_k) / sum_k I_k`
//! - **Moment 2 (Velocity Dispersion):** `M_2(x, y) = sqrt(max(0, sum_k I_k * (v_k - M_1)^2 / sum_k I_k))`
//!
//! And extracts aperture-averaged 1D spaxel spectra (`1x1`, `3x3`, `5x5`) with live peak velocity,
//! dispersion, FWHM, and integrated flux readouts.

use crate::io::fits_loader::{load_fits_cube, FitsCube3D};
use crate::io::IoError;
use crate::snapshot::SplitMix64;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Instant;

const C_KMS: f64 = 299_792.458;
const HA_REST_A: f64 = 6562.801;
const HA_REST_VAC_A: f64 = 6564.614;
const NII_REST_A: f64 = 6583.45;
const FWHM_OVER_SIGMA: f64 = 2.354_820_045_030_949_3;

/// Convert air wavelength `lambda_air_a` [Angstrom] to vacuum wavelength [Angstrom]
/// using the IAU standard Morton (2000, ApJS 130, 403) / Birch & Downs (1994) refractive index
/// formula. Eliminates the ~+82.7 km/s systematic velocity bias at H-alpha when comparing
/// MUSE/KCWI `CTYPE3 = 'AWAV'` cubes against vacuum `RESTWAV`.
/// Below 2000 A (vacuum UV), returns the input unchanged.
#[inline]
pub fn air_to_vacuum_angstrom(lambda_air_a: f64) -> f64 {
    if !lambda_air_a.is_finite() || lambda_air_a < 2000.0 {
        return lambda_air_a;
    }
    let mut lam_vac = lambda_air_a;
    for _ in 0..3 {
        let s2 = (1.0e4 / lam_vac).powi(2);
        let n_air = 1.0 + 0.000_083_425_4 + 0.024_061_47 / (130.0 - s2) + 0.000_159_98 / (38.9 - s2);
        let next = lambda_air_a * n_air;
        if !next.is_finite() {
            return lambda_air_a;
        }
        lam_vac = next;
    }
    lam_vac
}

/// Derived spectral axis for a 3D IFU / radio datacube.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectralAxis {
    /// Velocity coordinate per channel [km/s].
    pub velocity_kms: Vec<f64>,
    /// Optional wavelength coordinate per channel [Angstrom] (present for optical/UV/IR cubes).
    pub wavelength_a: Option<Vec<f64>>,
    /// Channel width `|dv|` [km/s].
    pub dv_kms: f64,
    /// Native FITS `CTYPE3` header keyword.
    pub ctype3: String,
    /// Native FITS `CUNIT3` header keyword.
    pub cunit3: String,
    /// Optional rest frequency [Hz] from `RESTFRQ`.
    pub rest_freq_hz: Option<f64>,
    /// Optional rest wavelength [Angstrom] from `RESTWAV` or line default.
    pub rest_wav_a: Option<f64>,
}

/// Compact summary metadata for a loaded 3D IFU datacube.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IfuMetadata {
    pub name: String,
    pub source: String,
    pub telescope: String,
    pub nx: usize,
    pub ny: usize,
    pub nspec: usize,
    pub flux_unit: String,
    pub vmin: f32,
    pub vmax: f32,
    pub rms_noise: f64,
    pub default_ch_min: usize,
    pub default_ch_max: usize,
    pub ctype: [String; 3],
    pub cunit: [String; 3],
    pub crval: [f64; 3],
    pub cdelt: [f64; 3],
    pub crpix: [f64; 3],
    pub spectral_axis: SpectralAxis,
    /// Source redshift when known (synthetic cubes); the UI uses it to place rest-line markers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redshift: Option<f64>,
}

/// Rayon-computed 2D Moment-0/1/2 maps and optional channel slice over `[ch_min, ch_max]`.
///
/// Masked pixels (where Moment-0 falls below threshold or data is non-finite) are represented as
/// `None` in JSON (`null`) for strict RFC 8259 validity while `compute_moments_raw` exposes `f64::NAN`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MomentMaps {
    pub nx: usize,
    pub ny: usize,
    pub ch_min: usize,
    pub ch_max: usize,
    pub channel: usize,
    pub channel_v_kms: f64,
    pub sigma_clip: f64,
    pub rms_noise: f64,
    pub threshold: f64,
    pub dv_kms: f64,
    pub m0: Vec<Option<f32>>,
    pub m1: Vec<Option<f32>>,
    pub m2: Vec<Option<f32>>,
    pub channel_slice: Vec<Option<f32>>,
    pub m0_min: f32,
    pub m0_max: f32,
    pub m1_min: f32,
    pub m1_max: f32,
    pub m2_min: f32,
    pub m2_max: f32,
    pub slice_min: f32,
    pub slice_max: f32,
    pub valid_spaxels: usize,
    pub elapsed_ms: f64,
}

/// Extracted 1D spaxel spectrum averaged over a `(2*box_radius + 1)^2` spatial aperture.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaxelSpectrum {
    pub x: usize,
    pub y: usize,
    pub box_radius: usize,
    pub npix_averaged: usize,
    pub velocity_kms: Vec<f64>,
    pub wavelength_a: Option<Vec<f64>>,
    pub flux: Vec<f64>,
    pub peak_flux: f64,
    pub peak_v_kms: f64,
    pub v_centroid_kms: f64,
    pub sigma_v_kms: f64,
    pub fwhm_kms: f64,
    pub integrated_flux: f64,
    pub flux_unit: String,
}

/// Loaded 3D IFU / radio datacube with precomputed spectral axis and noise estimate.
#[derive(Debug, Clone)]
pub struct IfuCube {
    pub cube: FitsCube3D,
    pub name: String,
    pub source: String,
    pub spectral_axis: SpectralAxis,
    pub rms_noise: f64,
    pub default_ch_min: usize,
    pub default_ch_max: usize,
    /// Source redshift when known (set for synthetic instrument cubes).
    pub redshift: Option<f64>,
}

impl IfuCube {
    /// Load any local 2D/3D/4D(Stokes=1) FITS datacube using CGS's pure-Rust FITS parser.
    pub fn from_fits_path(path: &Path) -> Result<Self, IoError> {
        let cube = load_fits_cube(path)?;
        let fallback_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("fits-cube")
            .to_string();
        let name = if !cube.object.trim().is_empty() {
            cube.object.trim().to_string()
        } else {
            fallback_name
        };
        Ok(Self::from_fits_cube(cube, name, path.display().to_string()))
    }

    /// Wrap an already-parsed [`FitsCube3D`] into an [`IfuCube`].
    pub fn from_fits_cube(cube: FitsCube3D, name: String, source: String) -> Self {
        let cube = normalize_cube_spectral_axis_last(cube);
        let spectral_axis = derive_spectral_axis(&cube);
        let rms_noise = estimate_cube_rms(&cube);
        let nspec = cube.nz.max(1);
        let (default_ch_min, default_ch_max) = (0usize, nspec.saturating_sub(1));
        Self {
            cube,
            name,
            source,
            spectral_axis,
            rms_noise,
            default_ch_min,
            default_ch_max,
            redshift: None,
        }
    }

    /// Build a physically realistic synthetic rotating **MUSE / iMaNGA Spiral Disk IFU Datacube**
    /// (`64x64x64`):
    /// - Exponential spiral disk with 2-arm logarithmic spiral enhancement + central bulge
    /// - Inclined arctangent rotation curve reaching `v_los = +/- 180 km/s`
    /// - Turbulent + beam-smeared velocity dispersion `sigma_v = 35 km/s` in the disk
    ///   (rising to `~62 km/s` in the central bulge)
    /// - Optical H-alpha (`6562.801 A`) emission plus fainter `[N II] 6583.45 A` companion wing
    ///   with deterministic seeded read/sky noise.
    pub fn demo_muse_halpha() -> Self {
        let nx = 64usize;
        let ny = 64usize;
        let nspec = 64usize;
        let v_min = -420.0_f64;
        let dv_kms = 24.0_f64; // covers -420 .. +1092 km/s so both H-alpha (0 km/s) and [N II] (+943 km/s) appear cleanly!
        let rest_wav_a = HA_REST_A;
        // Convert velocity step to wavelength step around H-alpha: dlambda = lambda * dv / c
        let dlam_a = rest_wav_a * dv_kms / C_KMS;
        let lam_0_a = rest_wav_a * (1.0 + v_min / C_KMS);
        let nii_dv_kms = C_KMS * (NII_REST_A - HA_REST_A) / HA_REST_A; // ~943.4 km/s

        let cx = (nx as f64 - 1.0) * 0.5;
        let cy = (ny as f64 - 1.0) * 0.5;
        let inc = 52.0_f64.to_radians();
        let pa = 28.0_f64.to_radians();
        let cos_pa = pa.cos();
        let sin_pa = pa.sin();
        let cos_inc = inc.cos();
        let sin_inc = inc.sin();
        let v_max_intrinsic = 180.0 / sin_inc; // so projected v_los reaches +/- 180 km/s

        let mut data = vec![0.0_f32; nx * ny * nspec];
        let mut rng = SplitMix64::new(0x00C6_51F0_6563);
        let noise_sigma = 0.14_f64;

        for y in 0..ny {
            let dy = (y as f64) - cy;
            for x in 0..nx {
                let dx = (x as f64) - cx;
                // Rotate into galaxy major/minor axes
                let x_maj = dx * cos_pa + dy * sin_pa;
                let y_min = -dx * sin_pa + dy * cos_pa;
                let y_disk = y_min / cos_inc;
                let r_disk = (x_maj * x_maj + y_disk * y_disk).sqrt();
                let phi = y_disk.atan2(x_maj);

                // Smooth disk + 2-arm logarithmic spiral + nuclear bulge brightness
                let disk = 14.0 * (-r_disk / 13.5).exp();
                let bulge = 9.5 * (-(r_disk * r_disk) / (2.0 * 4.2 * 4.2)).exp();
                let spiral_phase = 2.0 * phi - 0.38 * r_disk;
                let spiral_boost = 1.0 + 0.38 * spiral_phase.cos() * (-((r_disk - 11.0) / 10.0).powi(2)).exp();
                let cutoff = 1.0 / (1.0 + ((r_disk - 25.0) / 2.8).exp());
                let amp_ha = (disk * spiral_boost + bulge) * cutoff;
                let nii_ratio = 0.28 + 0.22 * (-(r_disk / 6.0).powi(2)).exp(); // higher [N II]/Ha in nucleus
                let amp_nii = amp_ha * nii_ratio;

                // Rotating velocity field: +/- 180 km/s along major axis
                let v_rot = v_max_intrinsic * (r_disk / 5.5).atan() * (2.0 / std::f64::consts::PI);
                let cos_phi = if r_disk > 1e-6 { x_maj / r_disk } else { 0.0 };
                let v_los = v_rot * sin_inc * cos_phi;

                // Velocity dispersion: 35 km/s turbulent disk + central bulge dispersion
                let sigma_v = 35.0 + 28.0 * (-(r_disk / 5.0).powi(2)).exp();
                let inv_2sig2 = 1.0 / (2.0 * sigma_v * sigma_v);

                for z in 0..nspec {
                    let v_ch = v_min + (z as f64) * dv_kms;
                    let g_ha = amp_ha * (-(v_ch - v_los).powi(2) * inv_2sig2).exp();
                    let g_nii = amp_nii * (-(v_ch - (v_los + nii_dv_kms)).powi(2) * inv_2sig2).exp();
                    let noise = rng.next_gaussian() * noise_sigma;
                    data[x + nx * (y + ny * z)] = (g_ha + g_nii + noise) as f32;
                }
            }
        }

        let mut vmin = f32::INFINITY;
        let mut vmax = f32::NEG_INFINITY;
        for &v in &data {
            if v < vmin {
                vmin = v;
            }
            if v > vmax {
                vmax = v;
            }
        }

        let cube = FitsCube3D {
            nx,
            ny,
            nz: nspec,
            data,
            vmin,
            vmax,
            finite_count: nx * ny * nspec,
            ctype: [
                "RA---TAN".to_string(),
                "DEC--TAN".to_string(),
                "AWAV".to_string(),
            ],
            cunit: ["deg".to_string(), "deg".to_string(), "Angstrom".to_string()],
            crval: [185.47875, 4.47364, lam_0_a],
            cdelt: [-0.2 / 3600.0, 0.2 / 3600.0, dlam_a],
            crpix: [cx + 1.0, cy + 1.0, 1.0],
            unit: "1e-17 erg/s/cm2/A".to_string(),
            object: "MUSE / iMaNGA Spiral Disk (H-alpha + [N II])".to_string(),
            telescope: "VLT-MUSE (Synthetic)".to_string(),
            rest_freq_hz: None,
            rest_wav_m: Some(HA_REST_VAC_A * 1e-10),
            cd_matrix: [
                [-0.2 / 3600.0, 0.0, 0.0],
                [0.0, 0.2 / 3600.0, 0.0],
                [0.0, 0.0, dlam_a],
            ],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };

        let spectral_axis = derive_spectral_axis(&cube);
        let rms_noise = estimate_cube_rms(&cube);
        // Default slab focuses cleanly on the H-alpha line (-420 .. +420 km/s => channels 0..=35)
        let default_ch_min = 0usize;
        let default_ch_max = 35usize.min(nspec - 1);

        Self {
            cube,
            name: "MUSE / iMaNGA Spiral Disk (H-alpha)".to_string(),
            source: "demo:muse_halpha".to_string(),
            spectral_axis,
            rms_noise,
            default_ch_min,
            default_ch_max,
            redshift: None,
        }
    }

    /// Return serializable metadata for API & UI headers.
    pub fn metadata(&self) -> IfuMetadata {
        IfuMetadata {
            name: self.name.clone(),
            source: self.source.clone(),
            telescope: if self.cube.telescope.trim().is_empty() {
                "FITS-IFU".to_string()
            } else {
                self.cube.telescope.clone()
            },
            nx: self.cube.nx,
            ny: self.cube.ny,
            nspec: self.cube.nz,
            flux_unit: if self.cube.unit.trim().is_empty() {
                "flux".to_string()
            } else {
                self.cube.unit.clone()
            },
            vmin: self.cube.vmin,
            vmax: self.cube.vmax,
            rms_noise: self.rms_noise,
            default_ch_min: self.default_ch_min,
            default_ch_max: self.default_ch_max,
            ctype: self.cube.ctype.clone(),
            cunit: self.cube.cunit.clone(),
            crval: self.cube.crval,
            cdelt: self.cube.cdelt,
            crpix: self.cube.crpix,
            spectral_axis: self.spectral_axis.clone(),
            redshift: self.redshift,
        }
    }

    /// Compute rayon-parallel Moment-0, Moment-1, Moment-2 maps (with `f64::NAN` for masked pixels)
    /// over `[ch_min, ch_max]` and optional channel slice.
    pub fn compute_moments_raw(
        &self,
        ch_min: usize,
        ch_max: usize,
        sigma_clip: f64,
    ) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let nx = self.cube.nx;
        let ny = self.cube.ny;
        let nspec = self.cube.nz;
        let v_axis = &self.spectral_axis.velocity_kms;
        let data = &self.cube.data;
        let Some(stride_z) = nx.checked_mul(ny) else {
            return (Vec::new(), Vec::new(), Vec::new());
        };
        let Some(total_voxels) = stride_z.checked_mul(nspec) else {
            return (Vec::new(), Vec::new(), Vec::new());
        };
        if total_voxels == 0 || data.len() < total_voxels || v_axis.len() < nspec {
            return (Vec::new(), Vec::new(), Vec::new());
        }
        let c0 = ch_min.min(nspec.saturating_sub(1));
        let c1 = ch_max.min(nspec.saturating_sub(1)).max(c0);
        let dv = if self.spectral_axis.dv_kms.is_finite() {
            self.spectral_axis.dv_kms.abs().max(1e-6)
        } else {
            1.0
        };
        let clip_sigma = if sigma_clip.is_finite() && sigma_clip > 0.0 {
            sigma_clip
        } else {
            0.0
        };
        let rms = if self.rms_noise.is_finite() && self.rms_noise > 0.0 {
            self.rms_noise
        } else {
            0.0
        };
        let pix_thresh = clip_sigma * rms;
        const MOMENT_STRIP: usize = 256;
        let min_m0 = if clip_sigma > 0.0 {
            pix_thresh * dv * 1.25
        } else {
            0.0
        };

        let mut m0_vec = vec![f64::NAN; stride_z];
        let mut m1_vec = vec![f64::NAN; stride_z];
        let mut m2_vec = vec![f64::NAN; stride_z];

        m0_vec
            .par_chunks_mut(MOMENT_STRIP)
            .zip(m1_vec.par_chunks_mut(MOMENT_STRIP))
            .zip(m2_vec.par_chunks_mut(MOMENT_STRIP))
            .enumerate()
            .for_each(|(strip_idx, ((m0_c, m1_c), m2_c))| {
                let xy0 = strip_idx * MOMENT_STRIP;
                let w = m0_c.len();
                let mut sum_all = [0.0_f64; MOMENT_STRIP];
                let mut sum_w = [0.0_f64; MOMENT_STRIP];
                let mut mean_v = [0.0_f64; MOMENT_STRIP];
                let mut m2_v = [0.0_f64; MOMENT_STRIP];
                let mut peak = [f64::NEG_INFINITY; MOMENT_STRIP];
                let mut finite_any = [false; MOMENT_STRIP];

                // Single L1-streaming pass across channels using West/Welford weighted variance
                for (ch, &v_ch) in v_axis.iter().enumerate().take(c1 + 1).skip(c0) {
                    if !v_ch.is_finite() {
                        continue;
                    }
                    let row = &data[ch * stride_z + xy0..ch * stride_z + xy0 + w];
                    if clip_sigma <= 0.0 {
                        for k in 0..w {
                            let val = row[k] as f64;
                            if !val.is_finite() {
                                continue;
                            }
                            finite_any[k] = true;
                            if val > peak[k] {
                                peak[k] = val;
                            }
                            sum_all[k] += val;
                            if val > 0.0 {
                                let w_new = sum_w[k] + val;
                                let delta = v_ch - mean_v[k];
                                mean_v[k] += (val / w_new) * delta;
                                let delta2 = v_ch - mean_v[k];
                                m2_v[k] += val * delta * delta2;
                                sum_w[k] = w_new;
                            }
                        }
                    } else {
                        for k in 0..w {
                            let val = row[k] as f64;
                            if !val.is_finite() {
                                continue;
                            }
                            finite_any[k] = true;
                            if val > peak[k] {
                                peak[k] = val;
                            }
                            if val >= pix_thresh {
                                sum_all[k] += val;
                                if val > 0.0 {
                                    let w_new = sum_w[k] + val;
                                    let delta = v_ch - mean_v[k];
                                    mean_v[k] += (val / w_new) * delta;
                                    let delta2 = v_ch - mean_v[k];
                                    m2_v[k] += val * delta * delta2;
                                    sum_w[k] = w_new;
                                }
                            }
                        }
                    }
                }

                for k in 0..w {
                    if !finite_any[k] {
                        continue;
                    }
                    let m0 = sum_all[k] * dv;
                    m0_c[k] = m0;
                    if sum_w[k] <= 0.0 || (clip_sigma > 0.0 && (peak[k] < pix_thresh || m0 < min_m0)) {
                        continue;
                    }
                    m1_c[k] = mean_v[k];
                    m2_c[k] = (m2_v[k] / sum_w[k]).max(0.0).sqrt();
                }
            });

        (m0_vec, m1_vec, m2_vec)
    }

    /// Compute JSON-serializable [`MomentMaps`] (plus selected channel slice) in parallel.
    pub fn compute_moments(
        &self,
        ch_min: usize,
        ch_max: usize,
        sigma_clip: f64,
        channel: Option<usize>,
    ) -> MomentMaps {
        let t0 = Instant::now();
        let nx = self.cube.nx;
        let ny = self.cube.ny;
        let nspec = self.cube.nz;
        let c0 = ch_min.min(nspec.saturating_sub(1));
        let c1 = ch_max.min(nspec.saturating_sub(1)).max(c0);
        let ch = channel.unwrap_or(c0 + (c1 - c0) / 2).min(nspec.saturating_sub(1));
        let dv = if self.spectral_axis.dv_kms.is_finite() {
            self.spectral_axis.dv_kms.abs().max(1e-6)
        } else {
            1.0
        };
        let clip = if sigma_clip.is_finite() && sigma_clip > 0.0 {
            sigma_clip
        } else {
            0.0
        };
        let rms = if self.rms_noise.is_finite() && self.rms_noise > 0.0 {
            self.rms_noise
        } else {
            0.0
        };
        let pix_thresh = clip * rms;
        let json_threshold = if pix_thresh.is_finite() {
            pix_thresh
        } else {
            f64::MAX
        };
        let channel_v_kms = self
            .spectral_axis
            .velocity_kms
            .get(ch)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);

        let dims = nx
            .checked_mul(ny)
            .and_then(|s| s.checked_mul(nspec).map(|t| (s, t)));
        let Some((stride_z, total_voxels)) = dims else {
            return MomentMaps {
                nx,
                ny,
                ch_min: c0,
                ch_max: c1,
                channel: ch,
                channel_v_kms,
                sigma_clip: clip,
                rms_noise: rms,
                threshold: json_threshold,
                dv_kms: dv,
                m0: Vec::new(),
                m1: Vec::new(),
                m2: Vec::new(),
                channel_slice: Vec::new(),
                m0_min: 0.0,
                m0_max: 0.0,
                m1_min: 0.0,
                m1_max: 0.0,
                m2_min: 0.0,
                m2_max: 0.0,
                slice_min: 0.0,
                slice_max: 0.0,
                valid_spaxels: 0,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            };
        };
        if total_voxels == 0
            || self.cube.data.len() < total_voxels
            || self.spectral_axis.velocity_kms.len() < nspec
        {
            return MomentMaps {
                nx,
                ny,
                ch_min: c0,
                ch_max: c1,
                channel: ch,
                channel_v_kms,
                sigma_clip: clip,
                rms_noise: rms,
                threshold: json_threshold,
                dv_kms: dv,
                m0: Vec::new(),
                m1: Vec::new(),
                m2: Vec::new(),
                channel_slice: Vec::new(),
                m0_min: 0.0,
                m0_max: 0.0,
                m1_min: 0.0,
                m1_max: 0.0,
                m2_min: 0.0,
                m2_max: 0.0,
                slice_min: 0.0,
                slice_max: 0.0,
                valid_spaxels: 0,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            };
        }

        const MOMENT_STRIP: usize = 256;
        let data = &self.cube.data;
        let dq_data = self
            .cube
            .dq_data
            .as_deref()
            .filter(|dq| dq.len() == total_voxels);
        let v_axis = &self.spectral_axis.velocity_kms;
        let min_m0 = if clip > 0.0 {
            pix_thresh * dv * 1.25
        } else {
            0.0
        };
        let slice_offset = ch * stride_z;

        let mut m0: Vec<Option<f32>> = vec![None; stride_z];
        let mut m1: Vec<Option<f32>> = vec![None; stride_z];
        let mut m2: Vec<Option<f32>> = vec![None; stride_z];
        let mut channel_slice: Vec<Option<f32>> = vec![None; stride_z];

        #[derive(Clone, Copy)]
        struct StripStats {
            m0_min: f32,
            m0_max: f32,
            m0_any: bool,
            m1_min: f32,
            m1_max: f32,
            m1_any: bool,
            m2_min: f32,
            m2_max: f32,
            m2_any: bool,
            sl_min: f32,
            sl_max: f32,
            sl_any: bool,
            valid_spaxels: usize,
        }
        impl StripStats {
            fn identity() -> Self {
                Self {
                    m0_min: f32::INFINITY,
                    m0_max: f32::NEG_INFINITY,
                    m0_any: false,
                    m1_min: f32::INFINITY,
                    m1_max: f32::NEG_INFINITY,
                    m1_any: false,
                    m2_min: f32::INFINITY,
                    m2_max: f32::NEG_INFINITY,
                    m2_any: false,
                    sl_min: f32::INFINITY,
                    sl_max: f32::NEG_INFINITY,
                    sl_any: false,
                    valid_spaxels: 0,
                }
            }
            fn merge(self, o: Self) -> Self {
                Self {
                    m0_min: self.m0_min.min(o.m0_min),
                    m0_max: self.m0_max.max(o.m0_max),
                    m0_any: self.m0_any || o.m0_any,
                    m1_min: self.m1_min.min(o.m1_min),
                    m1_max: self.m1_max.max(o.m1_max),
                    m1_any: self.m1_any || o.m1_any,
                    m2_min: self.m2_min.min(o.m2_min),
                    m2_max: self.m2_max.max(o.m2_max),
                    m2_any: self.m2_any || o.m2_any,
                    sl_min: self.sl_min.min(o.sl_min),
                    sl_max: self.sl_max.max(o.sl_max),
                    sl_any: self.sl_any || o.sl_any,
                    valid_spaxels: self.valid_spaxels + o.valid_spaxels,
                }
            }
        }

        let to_opt = |v: f64| -> Option<f32> {
            if v.is_finite() {
                let f = v as f32;
                if f.is_finite() { Some(f) } else { None }
            } else {
                None
            }
        };

        let stats = m0
            .par_chunks_mut(MOMENT_STRIP)
            .zip(m1.par_chunks_mut(MOMENT_STRIP))
            .zip(m2.par_chunks_mut(MOMENT_STRIP))
            .zip(channel_slice.par_chunks_mut(MOMENT_STRIP))
            .enumerate()
            .map(|(strip_idx, (((m0_c, m1_c), m2_c), sl_c))| {
                let xy0 = strip_idx * MOMENT_STRIP;
                let w = m0_c.len();
                let mut sum_all = [0.0_f64; MOMENT_STRIP];
                let mut sum_w = [0.0_f64; MOMENT_STRIP];
                let mut mean_v = [0.0_f64; MOMENT_STRIP];
                let mut m2_v = [0.0_f64; MOMENT_STRIP];
                let mut peak = [f64::NEG_INFINITY; MOMENT_STRIP];
                let mut finite_any = [false; MOMENT_STRIP];

                for (c_idx, &v_ch) in v_axis.iter().enumerate().take(c1 + 1).skip(c0) {
                    if !v_ch.is_finite() {
                        continue;
                    }
                    let row = &data[c_idx * stride_z + xy0..c_idx * stride_z + xy0 + w];
                    let dq_row = dq_data.map(|dq| &dq[c_idx * stride_z + xy0..c_idx * stride_z + xy0 + w]);
                    if clip <= 0.0 {
                        for k in 0..w {
                            if dq_row.is_some_and(|r| r[k] != 0) {
                                continue;
                            }
                            let val = row[k] as f64;
                            if !val.is_finite() {
                                continue;
                            }
                            finite_any[k] = true;
                            if val > peak[k] {
                                peak[k] = val;
                            }
                            sum_all[k] += val;
                            if val > 0.0 {
                                let w_new = sum_w[k] + val;
                                let delta = v_ch - mean_v[k];
                                mean_v[k] += (val / w_new) * delta;
                                let delta2 = v_ch - mean_v[k];
                                m2_v[k] += val * delta * delta2;
                                sum_w[k] = w_new;
                            }
                        }
                    } else {
                        for k in 0..w {
                            if dq_row.is_some_and(|r| r[k] != 0) {
                                continue;
                            }
                            let val = row[k] as f64;
                            if !val.is_finite() {
                                continue;
                            }
                            finite_any[k] = true;
                            if val > peak[k] {
                                peak[k] = val;
                            }
                            if val >= pix_thresh {
                                sum_all[k] += val;
                                if val > 0.0 {
                                    let w_new = sum_w[k] + val;
                                    let delta = v_ch - mean_v[k];
                                    mean_v[k] += (val / w_new) * delta;
                                    let delta2 = v_ch - mean_v[k];
                                    m2_v[k] += val * delta * delta2;
                                    sum_w[k] = w_new;
                                }
                            }
                        }
                    }
                }

                let mut st = StripStats::identity();
                let sl_row = &data[slice_offset + xy0..slice_offset + xy0 + w];
                for k in 0..w {
                    let sv = sl_row[k];
                    if sv.is_finite() {
                        sl_c[k] = Some(sv);
                        st.sl_min = st.sl_min.min(sv);
                        st.sl_max = st.sl_max.max(sv);
                        st.sl_any = true;
                    }
                    if !finite_any[k] {
                        continue;
                    }
                    let m0_val = sum_all[k] * dv;
                    if let Some(f0) = to_opt(m0_val) {
                        m0_c[k] = Some(f0);
                        st.m0_min = st.m0_min.min(f0);
                        st.m0_max = st.m0_max.max(f0);
                        st.m0_any = true;
                    }
                    if sum_w[k] <= 0.0 || (clip > 0.0 && (peak[k] < pix_thresh || m0_val < min_m0)) {
                        continue;
                    }
                    if let Some(f1) = to_opt(mean_v[k]) {
                        m1_c[k] = Some(f1);
                        st.m1_min = st.m1_min.min(f1);
                        st.m1_max = st.m1_max.max(f1);
                        st.m1_any = true;
                        st.valid_spaxels += 1;
                    }
                    let m2_val = (m2_v[k] / sum_w[k]).max(0.0).sqrt();
                    if let Some(f2) = to_opt(m2_val) {
                        m2_c[k] = Some(f2);
                        st.m2_min = st.m2_min.min(f2);
                        st.m2_max = st.m2_max.max(f2);
                        st.m2_any = true;
                    }
                }
                st
            })
            .reduce(StripStats::identity, StripStats::merge);

        let (m0_min, m0_max) = if stats.m0_any {
            (stats.m0_min, stats.m0_max)
        } else {
            (0.0, 0.0)
        };
        let (m1_min, m1_max) = if stats.m1_any {
            (stats.m1_min, stats.m1_max)
        } else {
            (0.0, 0.0)
        };
        let (m2_min, m2_max) = if stats.m2_any {
            (stats.m2_min, stats.m2_max)
        } else {
            (0.0, 0.0)
        };
        let (slice_min, slice_max) = if stats.sl_any {
            (stats.sl_min, stats.sl_max)
        } else {
            (0.0, 0.0)
        };
        let valid_spaxels = stats.valid_spaxels;

        MomentMaps {
            nx,
            ny,
            ch_min: c0,
            ch_max: c1,
            channel: ch,
            channel_v_kms,
            sigma_clip: clip,
            rms_noise: rms,
            threshold: json_threshold,
            dv_kms: dv,
            m0,
            m1,
            m2,
            channel_slice,
            m0_min,
            m0_max,
            m1_min,
            m1_max,
            m2_min,
            m2_max,
            slice_min,
            slice_max,
            valid_spaxels,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    }

    /// Extract a 1D spectrum at pixel `(x, y)` averaged over a `(2*box_radius + 1)^2` spatial box.
    pub fn extract_spaxel(
        &self,
        x: usize,
        y: usize,
        box_radius: usize,
        ch_min: Option<usize>,
        ch_max: Option<usize>,
    ) -> Result<SpaxelSpectrum, String> {
        let nx = self.cube.nx;
        let ny = self.cube.ny;
        let nspec = self.cube.nz;
        let Some(stride_z) = nx.checked_mul(ny) else {
            return Err(format!(
                "IFU cube dimensions ({nx}, {ny}, {nspec}) overflow usize"
            ));
        };
        let Some(total_voxels) = stride_z.checked_mul(nspec) else {
            return Err(format!(
                "IFU cube dimensions ({nx}, {ny}, {nspec}) overflow usize"
            ));
        };
        if total_voxels == 0 || self.cube.data.len() < total_voxels {
            return Err(format!(
                "IFU cube data is empty or truncated for dimensions ({nx}, {ny}, {nspec}) (len={})",
                self.cube.data.len()
            ));
        }
        if self.spectral_axis.velocity_kms.len() < nspec {
            return Err(format!(
                "IFU spectral axis length ({}) is shorter than nspec ({nspec})",
                self.spectral_axis.velocity_kms.len()
            ));
        }
        if x >= nx || y >= ny {
            return Err(format!(
                "Spaxel ({x}, {y}) out of bounds for cube dimensions ({nx}, {ny}, {nspec})"
            ));
        }

        let r = box_radius.min(8);
        let x0 = x.saturating_sub(r);
        let x1 = x.saturating_add(r).min(nx - 1);
        let y0 = y.saturating_sub(r);
        let y1 = y.saturating_add(r).min(ny - 1);

        let mut flux = vec![0.0_f64; nspec];
        let mut counts = vec![0usize; nspec];
        let mut npix_box = 0usize;
        let dq = self
            .cube
            .dq_data
            .as_deref()
            .filter(|d| d.len() == total_voxels);
        for py in y0..=y1 {
            for px in x0..=x1 {
                npix_box += 1;
                let xy = px + nx * py;
                for (z, (f_slot, c_slot)) in flux.iter_mut().zip(counts.iter_mut()).enumerate() {
                    let idx = xy + z * stride_z;
                    if dq.is_some_and(|d| d[idx] != 0) {
                        continue;
                    }
                    let v = self.cube.data[idx] as f64;
                    if v.is_finite() {
                        *f_slot += v;
                        *c_slot += 1;
                    }
                }
            }
        }
        for (f, &cnt) in flux.iter_mut().zip(counts.iter()) {
            if cnt > 0 {
                *f /= cnt as f64;
            } else {
                *f = 0.0;
            }
        }
        let inv_n = 1.0 / (npix_box.max(1) as f64);

        let c0 = ch_min.unwrap_or(self.default_ch_min).min(nspec.saturating_sub(1));
        let c1 = ch_max
            .unwrap_or(self.default_ch_max)
            .min(nspec.saturating_sub(1))
            .max(c0);
        let dv = if self.spectral_axis.dv_kms.is_finite() {
            self.spectral_axis.dv_kms.abs().max(1e-6)
        } else {
            1.0
        };

        let mut peak_flux = f64::NEG_INFINITY;
        let mut peak_idx = c0;
        let mut integrated_flux = 0.0_f64;
        for (ch, &f) in flux.iter().enumerate().take(c1 + 1).skip(c0) {
            integrated_flux += f * dv;
            if f > peak_flux {
                peak_flux = f;
                peak_idx = ch;
            }
        }
        if !peak_flux.is_finite() {
            peak_flux = 0.0;
        }
        if !integrated_flux.is_finite() {
            integrated_flux = 0.0;
        }
        let peak_v_kms = self
            .spectral_axis
            .velocity_kms
            .get(peak_idx)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);

        let rms = if self.rms_noise.is_finite() && self.rms_noise > 0.0 {
            self.rms_noise
        } else {
            0.0
        };
        // Compute intensity-weighted centroid and dispersion over positive flux above 20% of peak (or 2*rms)
        let weight_floor = (0.15 * peak_flux).max(1.5 * rms * inv_n.sqrt());
        let mut sum_w = 0.0_f64;
        let mut sum_wv = 0.0_f64;
        for ch in c0..=c1 {
            let f = flux[ch];
            let v_ch = self.spectral_axis.velocity_kms[ch];
            if f > weight_floor && v_ch.is_finite() {
                sum_w += f;
                sum_wv += f * v_ch;
            }
        }
        let v_centroid_kms = if sum_w > 0.0 {
            let c = sum_wv / sum_w;
            if c.is_finite() { c } else { peak_v_kms }
        } else {
            peak_v_kms
        };

        let mut sum_w_dv2 = 0.0_f64;
        if sum_w > 0.0 {
            for ch in c0..=c1 {
                let f = flux[ch];
                let v_ch = self.spectral_axis.velocity_kms[ch];
                if f > weight_floor && v_ch.is_finite() {
                    let d = v_ch - v_centroid_kms;
                    sum_w_dv2 += f * d * d;
                }
            }
        }
        let sigma_v_kms = if sum_w > 0.0 {
            let s = (sum_w_dv2 / sum_w).max(0.0).sqrt();
            if s.is_finite() { s } else { 0.0 }
        } else {
            0.0
        };
        let fwhm_raw = sigma_v_kms * FWHM_OVER_SIGMA;
        let fwhm_kms = if fwhm_raw.is_finite() { fwhm_raw } else { 0.0 };

        Ok(SpaxelSpectrum {
            x,
            y,
            box_radius: r,
            npix_averaged: npix_box,
            velocity_kms: self.spectral_axis.velocity_kms.clone(),
            wavelength_a: self.spectral_axis.wavelength_a.clone(),
            flux,
            peak_flux,
            peak_v_kms,
            v_centroid_kms,
            sigma_v_kms,
            fwhm_kms,
            integrated_flux,
            flux_unit: if self.cube.unit.trim().is_empty() {
                "flux".to_string()
            } else {
                self.cube.unit.clone()
            },
        })
    }
}

/// Return true if a FITS `CTYPE` string identifies a spectral axis.
fn is_spectral_ctype(ctype: &str) -> bool {
    let u = ctype.trim().to_ascii_uppercase();
    u.starts_with("FREQ")
        || u.starts_with("WAVE")
        || u.starts_with("AWAV")
        || u.starts_with("VOPT")
        || u.starts_with("VRAD")
        || u.starts_with("VELO")
        || u.starts_with("FELO")
        || u.starts_with("ENER")
        || u.starts_with("WAVN")
        || u.starts_with("ZOPT")
}

/// Extract FITS WCS Paper III spectral algorithm code (e.g. `WAVE-LOG` -> `Some("LOG")`,
/// `VOPT-F2W` -> `Some("F2W")`).
fn spectral_wcs_algorithm(ctype_upper: &str) -> Option<&str> {
    let dash = ctype_upper.find('-')?;
    let algo = ctype_upper[dash + 1..].trim_matches('-').trim();
    if algo.is_empty() {
        None
    } else {
        Some(algo)
    }
}

/// Compute the median absolute step between adjacent finite coordinates, falling back to `fallback`.
fn median_abs_step(vals: &[f64], fallback: f64) -> f64 {
    if vals.len() < 2 {
        return fallback;
    }
    let mut diffs: Vec<f64> = vals
        .windows(2)
        .filter_map(|w| {
            let d = (w[1] - w[0]).abs();
            (d.is_finite() && d > 0.0).then_some(d)
        })
        .collect();
    if diffs.is_empty() {
        return fallback;
    }
    diffs.sort_by(|a, b| a.total_cmp(b));
    let mid = diffs.len() / 2;
    if diffs.len() % 2 == 1 {
        diffs[mid]
    } else {
        0.5 * (diffs[mid - 1] + diffs[mid])
    }
}

/// Detect which axis (`0`, `1`, or `2`) is the spectral axis of a 3D FITS cube.
/// Prefers axis 2 if it is spectral or if no axis has a recognized spectral `CTYPE`.
fn detect_spectral_axis_index(ctype: &[String; 3]) -> usize {
    if is_spectral_ctype(&ctype[2]) {
        return 2;
    }
    if is_spectral_ctype(&ctype[0]) {
        return 0;
    }
    if is_spectral_ctype(&ctype[1]) {
        return 1;
    }
    2
}

/// Reorder a 3D FITS cube so the spectral axis is always axis 2 (`nz`),
/// preserving the two spatial axes in order as `(nx, ny)`.
fn normalize_cube_spectral_axis_last(mut cube: FitsCube3D) -> FitsCube3D {
    let spec_ax = detect_spectral_axis_index(&cube.ctype);
    if spec_ax == 2 {
        return cube;
    }
    let old_nx = cube.nx;
    let old_ny = cube.ny;
    let old_nz = cube.nz;
    let Some(expected) = old_nx.checked_mul(old_ny).and_then(|n| n.checked_mul(old_nz)) else {
        return cube;
    };
    if cube.data.len() != expected {
        return cube;
    }

    let (new_nx, new_ny, new_nz, perm) = if spec_ax == 0 {
        // [SPEC, X, Y] -> [X, Y, SPEC]
        (old_ny, old_nz, old_nx, [1usize, 2, 0])
    } else {
        // [X, SPEC, Y] -> [X, Y, SPEC]
        (old_nx, old_nz, old_ny, [0usize, 2, 1])
    };

    let transpose_voxels = |src: &[f32]| -> Vec<f32> {
        let mut out = vec![0.0_f32; expected];
        if spec_ax == 0 {
            for z_new in 0..new_nz {
                for y_new in 0..new_ny {
                    for x_new in 0..new_nx {
                        let old_idx = z_new + old_nx * (x_new + old_ny * y_new);
                        let new_idx = x_new + new_nx * (y_new + new_ny * z_new);
                        out[new_idx] = src[old_idx];
                    }
                }
            }
        } else {
            for z_new in 0..new_nz {
                for y_new in 0..new_ny {
                    for x_new in 0..new_nx {
                        let old_idx = x_new + old_nx * (z_new + old_ny * y_new);
                        let new_idx = x_new + new_nx * (y_new + new_ny * z_new);
                        out[new_idx] = src[old_idx];
                    }
                }
            }
        }
        out
    };
    let transpose_dq = |src: &[u32]| -> Vec<u32> {
        let mut out = vec![0_u32; expected];
        if spec_ax == 0 {
            for z_new in 0..new_nz {
                for y_new in 0..new_ny {
                    for x_new in 0..new_nx {
                        let old_idx = z_new + old_nx * (x_new + old_ny * y_new);
                        let new_idx = x_new + new_nx * (y_new + new_ny * z_new);
                        out[new_idx] = src[old_idx];
                    }
                }
            }
        } else {
            for z_new in 0..new_nz {
                for y_new in 0..new_ny {
                    for x_new in 0..new_nx {
                        let old_idx = x_new + old_nx * (z_new + old_ny * y_new);
                        let new_idx = x_new + new_nx * (y_new + new_ny * z_new);
                        out[new_idx] = src[old_idx];
                    }
                }
            }
        }
        out
    };

    let transposed = transpose_voxels(&cube.data);
    let transposed_err = cube.err_data.as_deref().map(|err| {
        if err.len() == expected {
            transpose_voxels(err)
        } else {
            err.to_vec()
        }
    });
    let transposed_dq = cube.dq_data.as_deref().map(|dq| {
        if dq.len() == expected {
            transpose_dq(dq)
        } else {
            dq.to_vec()
        }
    });

    cube.nx = new_nx;
    cube.ny = new_ny;
    cube.nz = new_nz;
    cube.data = transposed;
    cube.err_data = transposed_err;
    cube.dq_data = transposed_dq;
    cube.ctype = [
        cube.ctype[perm[0]].clone(),
        cube.ctype[perm[1]].clone(),
        cube.ctype[perm[2]].clone(),
    ];
    cube.cunit = [
        cube.cunit[perm[0]].clone(),
        cube.cunit[perm[1]].clone(),
        cube.cunit[perm[2]].clone(),
    ];
    cube.crval = [
        cube.crval[perm[0]],
        cube.crval[perm[1]],
        cube.crval[perm[2]],
    ];
    cube.cdelt = [
        cube.cdelt[perm[0]],
        cube.cdelt[perm[1]],
        cube.cdelt[perm[2]],
    ];
    cube.crpix = [
        cube.crpix[perm[0]],
        cube.crpix[perm[1]],
        cube.crpix[perm[2]],
    ];
    let old_cd = cube.cd_matrix;
    for i in 0..3 {
        for j in 0..3 {
            cube.cd_matrix[i][j] = old_cd[perm[i]][perm[j]];
        }
    }
    cube
}

/// Derive velocity (`km/s`) and optional optical wavelength (`Angstrom`) coordinates
/// from the detected spectral FITS WCS axis (defaulting to axis 3).
fn derive_spectral_axis(cube: &FitsCube3D) -> SpectralAxis {
    let spec_ax = detect_spectral_axis_index(&cube.ctype);
    let dims = [cube.nx, cube.ny, cube.nz];
    let nspec = dims[spec_ax].max(1);
    let ctype3 = cube.ctype[spec_ax].trim().to_string();
    let cunit3 = cube.cunit[spec_ax].trim().to_string();
    let ctype_u = ctype3.to_ascii_uppercase();
    let cunit_l = cunit3.to_ascii_lowercase();
    let crval3 = if cube.crval[spec_ax].is_finite() {
        cube.crval[spec_ax]
    } else {
        0.0
    };
    let cdelt3 = if cube.cdelt[spec_ax].is_finite() && cube.cdelt[spec_ax] != 0.0 {
        cube.cdelt[spec_ax]
    } else {
        1.0
    };
    let crpix3 = if cube.crpix[spec_ax].is_finite() {
        cube.crpix[spec_ax]
    } else {
        1.0
    };

    const C_MS: f64 = 299_792_458.0;
    let algo = spectral_wcs_algorithm(&ctype_u);
    let is_log_unit = cunit_l.contains("log") || cunit_l.contains("dex");
    let stripped_unit = if is_log_unit {
        cunit_l
            .replace("log10", "")
            .replace("log", "")
            .replace("dex", "")
            .replace(['(', ')', '[', ']'], "")
            .trim()
            .to_string()
    } else {
        cunit_l.clone()
    };

    let raw_offset = |ch: usize| -> f64 { ((ch as f64) + 1.0 - crpix3) * cdelt3 };
    let raw_coord = |ch: usize| -> f64 { crval3 + raw_offset(ch) };
    let positive_finite = |v: f64| -> Option<f64> { (v.is_finite() && v > 0.0).then_some(v) };
    let finite_or_zero = |v: f64| -> f64 { if v.is_finite() { v } else { 0.0 } };
    let finite_fallback = |v: f64| -> f64 {
        let a = v.abs();
        if a.is_finite() && a > 0.0 { a.max(1.0) } else { 1.0 }
    };
    let eval_log_coord = |ch: usize| -> f64 {
        if is_log_unit || crval3 <= 0.0 {
            let exp_arg = raw_coord(ch);
            if exp_arg.is_finite() {
                let v = 10.0_f64.powf(exp_arg.clamp(-300.0, 300.0));
                if v.is_finite() { v } else { crval3 }
            } else {
                crval3
            }
        } else {
            // FITS WCS Paper III §5.1 Eq. 58: S(k) = CRVAL * exp((CDELT / CRVAL) * (k + 1 - CRPIX))
            // (matches MaNGA WAVE-LOG where CD3_3 = CRVAL3 * ln(10) * dlog10)
            let exp_arg = ((cdelt3 / crval3) * ((ch as f64) + 1.0 - crpix3)).clamp(-700.0, 700.0);
            let v = crval3 * exp_arg.exp();
            if v.is_finite() { v } else { crval3 }
        }
    };

    let mut rest_wav_a = cube
        .rest_wav_m
        .filter(|m| m.is_finite() && *m > 0.0)
        .map(|m| {
            // Standard FITS RESTWAV is in meters (including cm/21cm radio lines up to ~100 m);
            // only treat clearly non-standard values >= 100 as already in Angstroms.
            if m < 100.0 {
                m * 1e10 // meters -> Angstrom
            } else {
                m // already Angstrom in some non-standard FITS headers
            }
        })
        .and_then(positive_finite);
    let safe_rest_freq_hz = cube.rest_freq_hz.filter(|f| f.is_finite() && *f > 0.0);

    if ctype_u.starts_with("ZOPT") {
        let z_vals: Vec<f64> = (0..nspec)
            .map(|k| {
                let z = match algo {
                    Some("LOG") => eval_log_coord(k),
                    Some("F2W") => {
                        // WCS Paper III Eq. 54 in redshift form: 1 + z = (1 + z_r) / (1 - x / (1 + z_r))
                        let x = raw_offset(k);
                        let one_plus_zr = 1.0 + crval3;
                        let denom = one_plus_zr - x;
                        if denom.abs() > 1e-12 {
                            let v = crval3 + (one_plus_zr * x) / denom;
                            if v.is_finite() { v } else { raw_coord(k) }
                        } else {
                            raw_coord(k)
                        }
                    }
                    _ => raw_coord(k),
                };
                finite_or_zero(z)
            })
            .collect();
        let lam_ref = rest_wav_a
            .or_else(|| safe_rest_freq_hz.and_then(|f| positive_finite((C_MS * 1e10) / f)));
        let wavelength_a = lam_ref.map(|l0| {
            z_vals
                .iter()
                .map(|&z| finite_or_zero(l0 * (1.0 + z)))
                .collect()
        });
        let velocity_kms: Vec<f64> = z_vals.iter().map(|&z| finite_or_zero(C_KMS * z)).collect();
        let dv_kms = median_abs_step(&velocity_kms, finite_fallback(cdelt3 * C_KMS));
        return SpectralAxis {
            velocity_kms,
            wavelength_a,
            dv_kms,
            ctype3,
            cunit3,
            rest_freq_hz: safe_rest_freq_hz,
            rest_wav_a: lam_ref,
        };
    }

    if ctype_u.starts_with("VOPT")
        || ctype_u.starts_with("VRAD")
        || ctype_u.starts_with("VELO")
        || ctype_u.starts_with("FELO")
    {
        let scale_to_kms = if cunit_l == "km/s" || cunit_l == "km s-1" || cunit_l == "kms-1" {
            1.0
        } else if cunit_l == "m/s" || cunit_l == "m s-1" || cunit_l == "ms-1" {
            1e-3
        } else if cunit_l.is_empty() {
            // Standard FITS WCS uses m/s for velocity unless km/s is explicit;
            // reserve the magnitude heuristic solely for missing CUNIT3.
            if cdelt3.abs() > 100.0 || crval3.abs() > 1e4 {
                1e-3
            } else {
                1.0
            }
        } else {
            1e-3
        };
        let c_native = C_KMS / scale_to_kms;
        let velocity_kms: Vec<f64> = (0..nspec)
            .map(|k| {
                let v_native = match algo {
                    Some("LOG") => eval_log_coord(k),
                    Some("F2W") => {
                        // WCS Paper III Eq. 54 (optical velocity linear in frequency)
                        let x = raw_offset(k);
                        let c_plus_vr = c_native + crval3;
                        let denom = c_plus_vr - x;
                        if denom.abs() > 1e-12 {
                            let v = crval3 + (c_plus_vr * x) / denom;
                            if v.is_finite() { v } else { raw_coord(k) }
                        } else {
                            raw_coord(k)
                        }
                    }
                    Some("W2F") => {
                        // WCS Paper III radio velocity linear in wavelength
                        let x = raw_offset(k);
                        let c_minus_vr = c_native - crval3;
                        let denom = c_minus_vr + x;
                        if denom.abs() > 1e-12 {
                            let v = crval3 + (c_minus_vr * x) / denom;
                            if v.is_finite() { v } else { raw_coord(k) }
                        } else {
                            raw_coord(k)
                        }
                    }
                    Some("W2V") => {
                        // WCS Paper III Eq. 57 (relativistic velocity linear in wavelength)
                        let x = raw_offset(k);
                        let beta_r = (crval3 / c_native).clamp(-0.999_999, 0.999_999);
                        let ratio_r = ((1.0 + beta_r) / (1.0 - beta_r)).sqrt();
                        let ratio = ratio_r * (1.0 + (x / c_native) / (1.0 - beta_r * beta_r));
                        if ratio.is_finite() && ratio > 0.0 {
                            if ratio > 1e150 {
                                c_native
                            } else {
                                let r2 = ratio * ratio;
                                c_native * (r2 - 1.0) / (r2 + 1.0)
                            }
                        } else {
                            raw_coord(k)
                        }
                    }
                    _ => raw_coord(k),
                };
                finite_or_zero(v_native * scale_to_kms)
            })
            .collect();
        let dv_kms = median_abs_step(&velocity_kms, finite_fallback(cdelt3 * scale_to_kms));
        return SpectralAxis {
            velocity_kms,
            wavelength_a: None,
            dv_kms,
            ctype3,
            cunit3,
            rest_freq_hz: safe_rest_freq_hz,
            rest_wav_a,
        };
    }

    if ctype_u.starts_with("WAVE") || ctype_u.starts_with("AWAV") {
        let is_air = ctype_u.starts_with("AWAV");
        let to_angstrom = match stripped_unit.as_str() {
            "m" | "meter" | "meters" | "metre" | "metres" => 1e10,
            "cm" => 1e8,
            "mm" => 1e7,
            "um" | "µm" | "μm" | "micron" | "microns" | "micrometer" | "micrometers" => 1e4,
            "nm" | "nanometer" | "nanometers" => 10.0,
            "a" | "angstrom" | "angstroms" | "aa" => 1.0,
            _ => {
                // Heuristic: wavelength in meters is ~1e-7..1e-5, in Angstrom is ~1000..10000
                let probe = cube
                    .wcs_tab_wave
                    .as_ref()
                    .and_then(|t| t.first().copied())
                    .unwrap_or_else(|| {
                        if algo == Some("LOG") && is_log_unit {
                            10.0_f64.powf(crval3.clamp(-300.0, 300.0))
                        } else {
                            crval3
                        }
                    });
                if probe.is_finite() && probe.abs() > 0.0 && probe.abs() < 1e-2 {
                    1e10
                } else {
                    1.0
                }
            }
        };
        let lam0_native = rest_wav_a
            .or_else(|| safe_rest_freq_hz.and_then(|f| positive_finite((C_MS * 1e10) / f)))
            .and_then(|l_a| positive_finite(l_a / to_angstrom));
        let mut wavelength_a: Vec<f64> = if let Some(ref tab) = cube.wcs_tab_wave {
            if tab.len() == nspec && tab.iter().all(|v| v.is_finite()) {
                tab.iter()
                    .map(|&v| finite_or_zero(v * to_angstrom))
                    .collect()
            } else {
                (0..nspec)
                    .map(|k| finite_or_zero(raw_coord(k) * to_angstrom))
                    .collect()
            }
        } else {
            (0..nspec)
                .map(|k| {
                    let native_lam = match algo {
                        Some("LOG") => eval_log_coord(k),
                        Some("F2W") => {
                            // WCS Paper III Eq. 53: wavelength linear in frequency
                            let x = raw_offset(k);
                            let denom = crval3 - x;
                            if crval3 > 0.0 && denom > 1e-18 {
                                let v = crval3 * (crval3 / denom);
                                if v.is_finite() { v } else { raw_coord(k) }
                            } else {
                                raw_coord(k)
                            }
                        }
                        Some("V2W") => {
                            // WCS Paper III Eq. 56: wavelength linear in relativistic velocity
                            if let Some(l0) = lam0_native.filter(|&l| l > 0.0 && crval3 > 0.0) {
                                let x = raw_offset(k);
                                let r2 = (crval3 / l0).powi(2);
                                if r2.is_finite() {
                                    let beta_r = ((r2 - 1.0) / (r2 + 1.0)).clamp(-0.999_999, 0.999_999);
                                    let beta = (beta_r + ((1.0 - beta_r * beta_r) / crval3) * x)
                                        .clamp(-0.999_999, 0.999_999);
                                    let v = l0 * ((1.0 + beta) / (1.0 - beta)).sqrt();
                                    if v.is_finite() { v } else { raw_coord(k) }
                                } else {
                                    raw_coord(k)
                                }
                            } else {
                                raw_coord(k)
                            }
                        }
                        _ => raw_coord(k),
                    };
                    finite_or_zero(native_lam * to_angstrom)
                })
                .collect()
        };
        // Convert AWAV (air wavelengths, e.g. MUSE & KCWI) to vacuum frame via IAU Morton (2000)
        // so velocity comparisons against FITS standard vacuum RESTWAV have zero +82.7 km/s bias.
        if is_air {
            for lam in &mut wavelength_a {
                *lam = air_to_vacuum_angstrom(*lam);
            }
        }
        let lam_ref = rest_wav_a
            .or_else(|| safe_rest_freq_hz.and_then(|f| positive_finite((C_MS * 1e10) / f)))
            .unwrap_or_else(|| {
                let mid = wavelength_a[nspec / 2];
                if mid.is_finite() && mid > 0.0 {
                    mid
                } else {
                    HA_REST_VAC_A
                }
            });
        rest_wav_a = Some(lam_ref);
        let velocity_kms: Vec<f64> = wavelength_a
            .iter()
            .map(|&lam| finite_or_zero(C_KMS * (lam - lam_ref) / lam_ref))
            .collect();
        let dv_kms = median_abs_step(&velocity_kms, 1.0);
        return SpectralAxis {
            velocity_kms,
            wavelength_a: Some(wavelength_a),
            dv_kms,
            ctype3,
            cunit3,
            rest_freq_hz: safe_rest_freq_hz,
            rest_wav_a,
        };
    }

    if ctype_u.starts_with("FREQ") || ctype_u.starts_with("ENER") || ctype_u.starts_with("WAVN") {
        const H_PLANCK_J_S: f64 = 6.626_070_15e-34;

        let eval_freq_native = |k: usize| -> f64 {
            match algo {
                Some("LOG") => eval_log_coord(k),
                Some("W2F") => {
                    // WCS Paper III Eq. 55: frequency linear in wavelength
                    let x = raw_offset(k);
                    let denom = crval3 - x;
                    if crval3 > 0.0 && denom > 1e-18 {
                        let v = crval3 * (crval3 / denom);
                        if v.is_finite() { v } else { raw_coord(k) }
                    } else {
                        raw_coord(k)
                    }
                }
                _ => raw_coord(k),
            }
        };

        let freqs_hz: Vec<f64> = if ctype_u.starts_with("FREQ") {
            let to_hz = match stripped_unit.as_str() {
                "thz" => 1e12,
                "ghz" => 1e9,
                "mhz" => 1e6,
                "khz" => 1e3,
                _ => 1.0,
            };
            (0..nspec)
                .map(|k| finite_or_zero(eval_freq_native(k) * to_hz))
                .collect()
        } else if ctype_u.starts_with("ENER") {
            let to_joules = match stripped_unit.as_str() {
                "j" | "joule" | "joules" | "" => 1.0,
                "erg" | "ergs" => 1e-7,
                "ev" => 1.602_176_634e-19,
                "kev" => 1.602_176_634e-16,
                "mev" => 1.602_176_634e-13,
                "gev" => 1.602_176_634e-10,
                _ => 1.0,
            };
            (0..nspec)
                .map(|k| finite_or_zero(eval_freq_native(k) * to_joules / H_PLANCK_J_S))
                .collect()
        } else {
            // WAVN: wavenumber (1/lambda) -> frequency nu = c * wavenumber
            let to_inv_m = match stripped_unit.as_str() {
                "m-1" | "1/m" | "m^-1" | "" => 1.0,
                "cm-1" | "1/cm" | "cm^-1" => 1e2,
                "mm-1" | "1/mm" | "mm^-1" => 1e3,
                "um-1" | "1/um" | "um^-1" | "micron-1" => 1e6,
                "nm-1" | "1/nm" | "nm^-1" => 1e9,
                _ => 1.0,
            };
            (0..nspec)
                .map(|k| finite_or_zero(eval_freq_native(k) * to_inv_m * C_MS))
                .collect()
        };

        let f_rest = safe_rest_freq_hz
            .or_else(|| {
                rest_wav_a
                    .filter(|&lam| lam.is_finite() && lam > 0.0)
                    .and_then(|lam_a| positive_finite((C_MS * 1e10) / lam_a))
            })
            .unwrap_or_else(|| {
                let mid = freqs_hz[nspec / 2];
                if mid.is_finite() && mid > 0.0 {
                    mid
                } else {
                    1.420_405_752e9
                }
            });
        // Radio velocity definition: v = c * (f_rest - f) / f_rest
        let velocity_kms: Vec<f64> = freqs_hz
            .iter()
            .map(|&f| finite_or_zero(C_KMS * (f_rest - f) / f_rest))
            .collect();
        let dv_kms = median_abs_step(&velocity_kms, 1.0);
        return SpectralAxis {
            velocity_kms,
            wavelength_a: None,
            dv_kms,
            ctype3,
            cunit3,
            rest_freq_hz: Some(f_rest),
            rest_wav_a,
        };
    }

    // Fallback: channel velocity axis centered at 0
    let center = 0.5 * ((nspec.saturating_sub(1)) as f64);
    let step = if cdelt3.is_finite() && cdelt3 != 0.0 {
        let a = cdelt3.abs();
        if a.is_finite() && a > 0.0 { a } else { 10.0 }
    } else {
        10.0
    };
    let velocity_kms: Vec<f64> = (0..nspec)
        .map(|k| finite_or_zero(((k as f64) - center) * step))
        .collect();
    SpectralAxis {
        velocity_kms,
        wavelength_a: None,
        dv_kms: step,
        ctype3,
        cunit3,
        rest_freq_hz: safe_rest_freq_hz,
        rest_wav_a,
    }
}

/// Robust MAD-based noise estimate (`1.4826 * MAD`) sampled from edge channels or full cube,
/// preferring companion `ERR`/`STAT` HDU median uncertainty when present and skipping `DQ != 0`.
fn estimate_cube_rms(cube: &FitsCube3D) -> f64 {
    let nx = cube.nx;
    let ny = cube.ny;
    let nz = cube.nz;
    let Some(stride_z) = nx.checked_mul(ny) else {
        return 0.0;
    };
    let Some(total_voxels) = stride_z.checked_mul(nz) else {
        return 0.0;
    };
    if total_voxels == 0 || cube.data.len() < total_voxels {
        return 0.0;
    }

    if let Some(ref err_data) = cube.err_data {
        if err_data.len() == total_voxels {
            let step = (total_voxels / 4096).max(1);
            let mut errs: Vec<f64> = Vec::with_capacity(4096);
            let dq = cube
                .dq_data
                .as_deref()
                .filter(|d| d.len() == total_voxels);
            for i in (0..total_voxels).step_by(step) {
                if dq.is_some_and(|d| d[i] != 0) {
                    continue;
                }
                let e = err_data[i] as f64;
                if e.is_finite() && e > 0.0 {
                    errs.push(e);
                }
            }
            if errs.len() >= 4 {
                errs.sort_by(|a, b| a.total_cmp(b));
                return errs[errs.len() / 2];
            }
        }
    }

    let mut sample: Vec<f64> = Vec::with_capacity(4096);
    // Prefer first & last 2 channels (line-free wings) when nz >= 6
    let edge_channels: Vec<usize> = if nz >= 6 {
        vec![0, 1, nz - 2, nz - 1]
    } else {
        (0..nz).collect()
    };
    let step = (stride_z.saturating_mul(edge_channels.len()) / 4096).max(1);
    let dq = cube
        .dq_data
        .as_deref()
        .filter(|d| d.len() == total_voxels);
    let mut counter = 0usize;
    for &ch in &edge_channels {
        let off = ch * stride_z;
        for xy in 0..stride_z {
            if counter.is_multiple_of(step) {
                if dq.is_some_and(|d| d[off + xy] != 0) {
                    counter += 1;
                    continue;
                }
                let v = cube.data[off + xy] as f64;
                if v.is_finite() {
                    sample.push(v);
                }
            }
            counter += 1;
        }
    }

    if sample.len() < 4 {
        return 0.0;
    }
    sample.sort_by(|a, b| a.total_cmp(b));
    let med = sample[sample.len() / 2];
    let mut abs_dev: Vec<f64> = sample.iter().map(|&v| (v - med).abs()).collect();
    abs_dev.sort_by(|a, b| a.total_cmp(b));
    let mad = abs_dev[abs_dev.len() / 2];
    let sigma = 1.4826 * mad;
    if sigma.is_finite() && sigma > 0.0 {
        sigma
    } else {
        // Fallback std dev if MAD is 0 (e.g. noiseless synthetic cube)
        let mean = sample.iter().sum::<f64>() / (sample.len() as f64);
        let var = sample.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / (sample.len() as f64);
        if var.is_finite() && var >= 0.0 {
            var.sqrt()
        } else {
            0.0
        }
    }
}

#[cfg(test)]
fn finite_minmax_opt(arr: &[Option<f32>]) -> (f32, f32) {
    let mut mn = f32::INFINITY;
    let mut mx = f32::NEG_INFINITY;
    let mut any = false;
    for &opt in arr {
        if let Some(v) = opt {
            if v.is_finite() {
                if v < mn {
                    mn = v;
                }
                if v > mx {
                    mx = v;
                }
                any = true;
            }
        }
    }
    if any {
        (mn, mx)
    } else {
        (0.0, 0.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a noiseless exact Gaussian rotating disk FITS cube and verify:
    /// 1. Moment-0 exact flux conservation (< 0.1% error)
    /// 2. Moment-1 velocity gradient recovery (< 0.1 km/s error)
    /// 3. Moment-2 velocity dispersion accuracy (< 1% error)
    #[test]
    fn test_synthetic_rotating_cube_moment012_accuracy() {
        let nx = 16usize;
        let ny = 16usize;
        let nspec = 121usize;
        let dv = 5.0_f64;
        let v_min = -300.0_f64;
        let sigma_true = 35.0_f64;
        let sqrt_2pi = (2.0 * std::f64::consts::PI).sqrt();

        let mut data = vec![0.0_f32; nx * ny * nspec];
        let mut expected_m0 = vec![0.0_f64; nx * ny];
        let mut expected_m1 = vec![0.0_f64; nx * ny];

        for y in 0..ny {
            for x in 0..nx {
                // Linear velocity gradient along x from -120 to +120 km/s
                let v_true = -120.0 + 240.0 * (x as f64) / ((nx - 1) as f64);
                let amp = 2.0 + 0.5 * (y as f64);
                let flux_total = amp * sigma_true * sqrt_2pi;
                expected_m0[x + nx * y] = flux_total;
                expected_m1[x + nx * y] = v_true;

                for z in 0..nspec {
                    let v = v_min + (z as f64) * dv;
                    let val = amp * (-0.5 * ((v - v_true) / sigma_true).powi(2)).exp();
                    data[x + nx * (y + ny * z)] = val as f32;
                }
            }
        }

        let cube = FitsCube3D {
            nx,
            ny,
            nz: nspec,
            data,
            vmin: 0.0,
            vmax: 10.0,
            finite_count: nx * ny * nspec,
            ctype: [
                "RA---TAN".to_string(),
                "DEC--TAN".to_string(),
                "VOPT".to_string(),
            ],
            cunit: ["deg".to_string(), "deg".to_string(), "km/s".to_string()],
            crval: [0.0, 0.0, v_min],
            cdelt: [-0.001, 0.001, dv],
            crpix: [8.0, 8.0, 1.0],
            unit: "Jy/beam".to_string(),
            object: "Synthetic-Gaussian-Disk".to_string(),
            telescope: "UNIT-TEST".to_string(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };

        let ifu = IfuCube::from_fits_cube(cube, "Synthetic-Gaussian-Disk".into(), "test".into());
        let (m0, m1, m2) = ifu.compute_moments_raw(0, nspec - 1, 0.0);

        for y in 0..ny {
            for x in 0..nx {
                let idx = x + nx * y;
                let rel_m0 = ((m0[idx] - expected_m0[idx]) / expected_m0[idx]).abs();
                assert!(
                    rel_m0 < 1e-3,
                    "Moment-0 flux conservation failed at ({x},{y}): got {}, expected {}",
                    m0[idx],
                    expected_m0[idx]
                );

                let err_m1 = (m1[idx] - expected_m1[idx]).abs();
                assert!(
                    err_m1 < 0.05,
                    "Moment-1 velocity recovery failed at ({x},{y}): got {}, expected {}",
                    m1[idx],
                    expected_m1[idx]
                );

                let rel_m2 = ((m2[idx] - sigma_true) / sigma_true).abs();
                assert!(
                    rel_m2 < 0.01,
                    "Moment-2 linewidth accuracy > 1% at ({x},{y}): got {}, expected {}",
                    m2[idx],
                    sigma_true
                );
            }
        }

        // Verify spaxel extraction with 1x1 and 3x3 box aperture
        let sp1 = ifu.extract_spaxel(8, 8, 0, None, None).unwrap();
        assert_eq!(sp1.npix_averaged, 1);
        assert!((sp1.v_centroid_kms - expected_m1[8 + nx * 8]).abs() < 1.0);

        let sp3 = ifu.extract_spaxel(8, 8, 1, None, None).unwrap();
        assert_eq!(sp3.npix_averaged, 9);
    }

    #[test]
    fn test_demo_muse_halpha_disk_moments_and_spaxel() {
        let ifu = IfuCube::demo_muse_halpha();
        assert_eq!((ifu.cube.nx, ifu.cube.ny, ifu.cube.nz), (64, 64, 64));
        assert!(ifu.spectral_axis.wavelength_a.is_some());
        let moments = ifu.compute_moments(ifu.default_ch_min, ifu.default_ch_max, 2.5, Some(17));
        assert!(moments.valid_spaxels > 500, "Expected >500 valid disk spaxels, got {}", moments.valid_spaxels);
        // Velocity gradient should span at least [-120, +120] km/s
        assert!(moments.m1_min < -100.0 && moments.m1_max > 100.0, "m1 range: [{}, {}]", moments.m1_min, moments.m1_max);
        let sp = ifu.extract_spaxel(32, 32, 1, None, None).unwrap();
        assert_eq!(sp.flux.len(), 64);
        assert!(sp.peak_flux > 10.0);
    }

    #[test]
    #[ignore = "needs local HPC FITS data (set HALOSIGHT_TEST_M61_FITS or CGS_SOL_DATA_DIR)"]
    fn test_real_m61_fits_cube_when_available() {
        let Some(path) = crate::sol_test::sol_data_path(
            "HALOSIGHT_TEST_M61_FITS",
            "FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits",
        ) else {
            return;
        };
        let ifu = IfuCube::from_fits_path(&path).expect("M61 FITS cube should load cleanly");
        assert_eq!((ifu.cube.nx, ifu.cube.ny, ifu.cube.nz), (71, 71, 26));
        assert_eq!(ifu.cube.telescope, "VLA");
        assert_eq!(ifu.cube.unit, "Jy/beam");
        // Verify VOPT m/s -> km/s conversion (NGC 4301 / ID35 around ~1220..1350 km/s)
        let v0 = ifu.spectral_axis.velocity_kms[0];
        let v_last = *ifu.spectral_axis.velocity_kms.last().unwrap();
        assert!(
            v0 > 1300.0 && v0 < 1400.0 && v_last > 1180.0 && v_last < 1260.0,
            "Unexpected M61/N4301 velocity range: {v0:.1} .. {v_last:.1} km/s"
        );
        let moments = ifu.compute_moments(0, ifu.cube.nz - 1, 2.5, Some(13));
        assert_eq!(moments.nx, 71);
        assert_eq!(moments.ny, 71);
        assert!(moments.valid_spaxels > 50, "Expected HI emission detection in M61/N4301 cube");
        assert!(moments.m0_max > 0.0);
        let sp = ifu.extract_spaxel(35, 35, 1, None, None).unwrap();
        assert_eq!(sp.flux.len(), 26);
    }

    #[test]
    fn test_derive_spectral_axis_explicit_ms_units_and_empty_heuristic() {
        let make_cube = |cunit3: &str, crval3: f64, cdelt3: f64| FitsCube3D {
            data: vec![1.0_f32; 4],
            nx: 1,
            ny: 1,
            nz: 4,
            ctype: [
                "RA---TAN".to_string(),
                "DEC--TAN".to_string(),
                "VOPT".to_string(),
            ],
            cunit: ["deg".to_string(), "deg".to_string(), cunit3.to_string()],
            crval: [0.0, 0.0, crval3],
            cdelt: [-0.001, 0.001, cdelt3],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy/beam".to_string(),
            object: "Unit-Test".to_string(),
            telescope: "UNIT".to_string(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 4,
        };

        // Explicit m/s variants must ALWAYS convert with 1e-3 even for small magnitudes
        for unit in ["m/s", "m s-1", "ms-1", "M/S"] {
            let axis = derive_spectral_axis(&make_cube(unit, 500.0, 50.0));
            assert!(
                (axis.velocity_kms[0] - 0.5).abs() < 1e-9,
                "unit={unit}: expected 0.5 km/s, got {}",
                axis.velocity_kms[0]
            );
            assert!(
                (axis.dv_kms - 0.05).abs() < 1e-9,
                "unit={unit}: expected dv=0.05 km/s, got {}",
                axis.dv_kms
            );
        }

        // Empty CUNIT3 still uses magnitude heuristic
        let small_empty = derive_spectral_axis(&make_cube("", 500.0, 50.0));
        assert!((small_empty.velocity_kms[0] - 500.0).abs() < 1e-9);
        let large_empty = derive_spectral_axis(&make_cube("", 50_000.0, 500.0));
        assert!((large_empty.velocity_kms[0] - 50.0).abs() < 1e-9);
    }

    #[test]
    fn test_ifu_guards_empty_and_truncated_cubes_without_panicking() {
        let base_cube = |nx: usize, ny: usize, nz: usize, data: Vec<f32>| FitsCube3D {
            data,
            nx,
            ny,
            nz,
            ctype: [
                "RA---TAN".to_string(),
                "DEC--TAN".to_string(),
                "VOPT".to_string(),
            ],
            cunit: ["deg".to_string(), "deg".to_string(), "km/s".to_string()],
            crval: [0.0, 0.0, 0.0],
            cdelt: [-0.001, 0.001, 10.0],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy/beam".to_string(),
            object: "Empty-Test".to_string(),
            telescope: "UNIT".to_string(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 4,
        };

        // 1. Zero-dimension cubes (nx=0, ny=0, nz=0)
        for (nx, ny, nz) in [(0, 4, 4), (4, 0, 4), (4, 4, 0)] {
            let ifu = IfuCube::from_fits_cube(base_cube(nx, ny, nz, Vec::new()), "zero".into(), "t".into());
            let (m0, m1, m2) = ifu.compute_moments_raw(0, 10, 0.0);
            assert!(m0.is_empty() && m1.is_empty() && m2.is_empty());
            let mm = ifu.compute_moments(0, 10, 0.0, Some(0));
            assert!(mm.m0.is_empty() && mm.channel_slice.is_empty());
            assert!(ifu.extract_spaxel(0, 0, 0, None, None).is_err());
        }

        // 2. Truncated data buffer
        let trunc_ifu = IfuCube::from_fits_cube(base_cube(4, 4, 8, vec![1.0; 10]), "trunc".into(), "t".into());
        let (m0, m1, m2) = trunc_ifu.compute_moments_raw(0, 7, 0.0);
        assert!(m0.is_empty() && m1.is_empty() && m2.is_empty());
        let mm = trunc_ifu.compute_moments(0, 7, 0.0, Some(3));
        assert!(mm.m0.is_empty() && mm.channel_slice.is_empty());
        assert!(trunc_ifu.extract_spaxel(1, 1, 0, None, None).is_err());

        // 3. Spectral axis shorter than nspec
        let mut short_axis_ifu = IfuCube::from_fits_cube(
            base_cube(2, 2, 4, vec![1.0; 16]),
            "short-axis".into(),
            "t".into(),
        );
        short_axis_ifu.spectral_axis.velocity_kms.truncate(2);
        let (m0, m1, m2) = short_axis_ifu.compute_moments_raw(0, 3, 0.0);
        assert!(m0.is_empty() && m1.is_empty() && m2.is_empty());
        let mm = short_axis_ifu.compute_moments(0, 3, 0.0, Some(3));
        assert!(mm.m0.is_empty() && mm.channel_slice.is_empty());
        assert!(short_axis_ifu.extract_spaxel(0, 0, 0, None, None).is_err());
    }

    #[test]
    fn test_ifu_guards_non_finite_wcs_and_zero_rest_wavelength_or_freq() {
        // WAVE axis with zero/NaN rest_wav_m and non-finite WCS must not produce NaN/Inf velocities
        let wave_cube = FitsCube3D {
            data: vec![2.0_f32; 4],
            nx: 1,
            ny: 1,
            nz: 4,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "AWAV".into()],
            cunit: ["deg".into(), "deg".into(), "Angstrom".into()],
            crval: [0.0, 0.0, f64::NAN],
            cdelt: [-0.001, 0.001, f64::INFINITY],
            crpix: [1.0, 1.0, f64::NAN],
            unit: "erg/s/cm2/A".into(),
            object: "Bad-WCS-Wave".into(),
            telescope: "UNIT".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(0.0),
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: 2.0,
            vmax: 2.0,
            finite_count: 4,
        };
        let axis_w = derive_spectral_axis(&wave_cube);
        assert!(axis_w.dv_kms.is_finite());
        assert!(axis_w.velocity_kms.iter().all(|v| v.is_finite()));

        // FREQ axis with negative/zero rest_freq_hz must fall back safely without div-by-zero
        let mut freq_cube = wave_cube.clone();
        freq_cube.ctype[2] = "FREQ".into();
        freq_cube.cunit[2] = "Hz".into();
        freq_cube.crval[2] = 1.42e9;
        freq_cube.cdelt[2] = 1.0e5;
        freq_cube.crpix[2] = 1.0;
        freq_cube.rest_freq_hz = Some(0.0);
        let axis_f = derive_spectral_axis(&freq_cube);
        assert!(axis_f.dv_kms.is_finite());
        assert!(axis_f.velocity_kms.iter().all(|v| v.is_finite()));

        // Moment-0 that overflows f32::MAX must map to None, never Some(f32::INFINITY)
        let mut big_cube = freq_cube;
        big_cube.data = vec![f32::MAX * 0.5; 4];
        big_cube.ctype[2] = "VOPT".into();
        big_cube.cunit[2] = "km/s".into();
        big_cube.crval[2] = 0.0;
        big_cube.cdelt[2] = 100.0;
        let ifu = IfuCube::from_fits_cube(big_cube, "Big".into(), "test".into());
        let mm = ifu.compute_moments(0, 3, 0.0, Some(0));
        assert!(
            mm.m0.iter().all(|opt| opt.is_none_or(|v| v.is_finite())),
            "Moment-0 must never emit Some(f32::INFINITY)"
        );

        // Zero or non-finite RESTFRQ must never leak into SpectralAxis.rest_freq_hz on any axis type
        for ctype in ["VOPT", "WAVE", "UNKNOWN"] {
            for bad_rest in [Some(0.0), Some(-100.0), Some(f64::NAN), Some(f64::INFINITY)] {
                let c = FitsCube3D {
                    data: vec![1.0_f32; 4],
                    nx: 1,
                    ny: 1,
                    nz: 4,
                    ctype: ["RA---TAN".into(), "DEC--TAN".into(), ctype.into()],
                    cunit: ["deg".into(), "deg".into(), "Angstrom".into()],
                    crval: [0.0, 0.0, 6560.0],
                    cdelt: [-0.001, 0.001, 1.0],
                    crpix: [1.0, 1.0, 1.0],
                    unit: "Jy".into(),
                    object: "Test".into(),
                    telescope: "UNIT".into(),
                    rest_freq_hz: bad_rest,
                    rest_wav_m: Some(0.0),
                    cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                    err_data: None,
                    dq_data: None,
                    wcs_tab_wave: None,
                    vmin: 1.0,
                    vmax: 1.0,
                    finite_count: 4,
                };
                let ax = derive_spectral_axis(&c);
                assert!(
                    ax.rest_freq_hz.is_none(),
                    "ctype={ctype} bad_rest={bad_rest:?} leaked {:?}",
                    ax.rest_freq_hz
                );
                assert!(ax.velocity_kms.iter().all(|v| v.is_finite()));
                assert!(ax.dv_kms.is_finite());
            }
        }
    }

    #[test]
    fn test_single_pass_strip_moments_exact_parity_with_two_pass_reference() {
        let (nx, ny, nz) = (24usize, 20usize, 32usize);
        let stride_z = nx * ny;
        let mut data = vec![0.0_f32; stride_z * nz];
        for ch in 0..nz {
            let v_ch = 1500.0 + (ch as f64) * 15.0; // high offset to test numerical stability
            for xy in 0..stride_z {
                if xy == 5 && ch % 3 == 0 {
                    data[ch * stride_z + xy] = f32::NAN;
                    continue;
                }
                if xy == 7 {
                    data[ch * stride_z + xy] = f32::NAN;
                    continue;
                }
                let center = 1650.0 + ((xy % 13) as f64) * 12.0;
                let sigma = 25.0 + ((xy % 7) as f64) * 5.0;
                let dv = v_ch - center;
                let amp = 2.0 + ((xy % 11) as f64) * 0.5;
                let noise = (((xy * 31 + ch * 17) % 19) as f64 - 9.0) * 0.02;
                data[ch * stride_z + xy] = (amp * (-0.5 * (dv / sigma).powi(2)).exp() + noise) as f32;
            }
        }
        let cube = FitsCube3D {
            data,
            nx,
            ny,
            nz,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "VOPT".into()],
            cunit: ["deg".into(), "deg".into(), "km/s".into()],
            crval: [0.0, 0.0, 1500.0],
            cdelt: [-0.001, 0.001, 15.0],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy".into(),
            object: "ParityCube".into(),
            telescope: "UNIT".into(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: -0.2,
            vmax: 8.0,
            finite_count: stride_z * nz,
        };
        let ifu = IfuCube::from_fits_cube(cube, "Parity".into(), "test".into());
        let v_axis = &ifu.spectral_axis.velocity_kms;
        let dv = ifu.spectral_axis.dv_kms.abs().max(1e-6);

        for clip in [0.0_f64, 2.5_f64] {
            let (m0_fast, m1_fast, m2_fast) = ifu.compute_moments_raw(2, 29, clip);
            let mm = ifu.compute_moments(2, 29, clip, Some(15));
            let pix_thresh = clip * ifu.rms_noise;
            let min_m0 = if clip > 0.0 { pix_thresh * dv * 1.25 } else { 0.0 };

            let mut ref_valid = 0usize;
            for xy in 0..stride_z {
                let mut sum_all = 0.0_f64;
                let mut sum_w = 0.0_f64;
                let mut sum_wv = 0.0_f64;
                let mut peak = f64::NEG_INFINITY;
                let mut finite_any = false;
                for ch in 2..=29 {
                    let val = ifu.cube.data[xy + ch * stride_z] as f64;
                    if !val.is_finite() {
                        continue;
                    }
                    finite_any = true;
                    peak = peak.max(val);
                    if clip <= 0.0 {
                        sum_all += val;
                        if val > 0.0 {
                            sum_w += val;
                            sum_wv += val * v_axis[ch];
                        }
                    } else if val >= pix_thresh {
                        sum_all += val;
                        sum_w += val;
                        sum_wv += val * v_axis[ch];
                    }
                }
                if !finite_any {
                    assert!(m0_fast[xy].is_nan() && m1_fast[xy].is_nan() && m2_fast[xy].is_nan());
                    assert!(mm.m0[xy].is_none() && mm.m1[xy].is_none() && mm.m2[xy].is_none());
                    continue;
                }
                let ref_m0 = sum_all * dv;
                assert!(
                    (m0_fast[xy] - ref_m0).abs() <= 1e-12 * ref_m0.abs().max(1.0),
                    "m0 mismatch at xy={xy}"
                );
                if sum_w <= 0.0 || (clip > 0.0 && (peak < pix_thresh || ref_m0 < min_m0)) {
                    assert!(m1_fast[xy].is_nan() && m2_fast[xy].is_nan());
                    assert!(mm.m1[xy].is_none() && mm.m2[xy].is_none());
                    continue;
                }
                ref_valid += 1;
                let ref_m1 = sum_wv / sum_w;
                let mut sum_w_dv2 = 0.0_f64;
                for ch in 2..=29 {
                    let val = ifu.cube.data[xy + ch * stride_z] as f64;
                    if !val.is_finite() {
                        continue;
                    }
                    if (clip <= 0.0 && val > 0.0) || (clip > 0.0 && val >= pix_thresh) {
                        let d = v_axis[ch] - ref_m1;
                        sum_w_dv2 += val * d * d;
                    }
                }
                let ref_m2 = (sum_w_dv2 / sum_w).max(0.0).sqrt();
                assert!(
                    (m1_fast[xy] - ref_m1).abs() <= 1e-12 * ref_m1.abs().max(1.0),
                    "m1 mismatch at xy={xy}: {} vs {}",
                    m1_fast[xy],
                    ref_m1
                );
                assert!(
                    (m2_fast[xy] - ref_m2).abs() <= 1e-12 * ref_m2.abs().max(1.0),
                    "m2 mismatch at xy={xy}: {} vs {}",
                    m2_fast[xy],
                    ref_m2
                );
                assert_eq!(mm.m0[xy], Some(m0_fast[xy] as f32));
                assert_eq!(mm.m1[xy], Some(m1_fast[xy] as f32));
                assert_eq!(mm.m2[xy], Some(m2_fast[xy] as f32));
            }
            assert_eq!(mm.valid_spaxels, ref_valid);
            assert_eq!((mm.m0_min, mm.m0_max), finite_minmax_opt(&mm.m0));
            assert_eq!((mm.m1_min, mm.m1_max), finite_minmax_opt(&mm.m1));
            assert_eq!((mm.m2_min, mm.m2_max), finite_minmax_opt(&mm.m2));
            assert_eq!((mm.slice_min, mm.slice_max), finite_minmax_opt(&mm.channel_slice));
        }
    }

    #[test]
    fn test_moments_zero_rms_with_leading_zero_channels_no_nan_poison() {
        let (nx, ny, nz) = (2usize, 2usize, 8usize);
        let stride_z = nx * ny;
        let mut data = vec![0.0_f32; stride_z * nz];
        // Leading channels are 0.0, followed by positive emission in channels 4..=6
        for xy in 0..stride_z {
            data[4 * stride_z + xy] = 2.0;
            data[5 * stride_z + xy] = 4.0;
            data[6 * stride_z + xy] = 2.0;
        }
        let cube = FitsCube3D {
            data,
            nx,
            ny,
            nz,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "VOPT".into()],
            cunit: ["deg".into(), "deg".into(), "km/s".into()],
            crval: [0.0, 0.0, 100.0],
            cdelt: [-0.001, 0.001, 10.0],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy".into(),
            object: "ZeroRmsCube".into(),
            telescope: "UNIT".into(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: 0.0,
            vmax: 4.0,
            finite_count: stride_z * nz,
        };
        let mut ifu = IfuCube::from_fits_cube(cube, "ZeroRms".into(), "test".into());
        ifu.rms_noise = 0.0; // forces pix_thresh == 0.0 with clip > 0.0

        let (m0, m1, m2) = ifu.compute_moments_raw(0, nz - 1, 2.5);
        let mm = ifu.compute_moments(0, nz - 1, 2.5, Some(5));
        for xy in 0..stride_z {
            assert!(m0[xy].is_finite() && (m0[xy] - 80.0).abs() < 1e-12);
            assert!(m1[xy].is_finite() && (m1[xy] - 150.0).abs() < 1e-12);
            assert!(m2[xy].is_finite() && (m2[xy] - 50.0_f64.sqrt()).abs() < 1e-12);
            assert!(mm.m1[xy].is_some());
            assert!(mm.m2[xy].is_some());
        }
        assert_eq!(mm.valid_spaxels, stride_z);
    }

    #[test]
    fn test_ifu_transposed_freq_ra_dec_cube_reorders_spectral_axis() {
        // Build a [FREQ=4, RA=2, DEC=3] cube where axis 0 is FREQ
        let (nf, nra, ndec) = (4usize, 2usize, 3usize);
        let mut data = vec![0.0_f32; nf * nra * ndec];
        for d in 0..ndec {
            for r in 0..nra {
                for f in 0..nf {
                    // Encode unique value per (f, r, d)
                    data[f + nf * (r + nra * d)] = (f * 100 + r * 10 + d) as f32;
                }
            }
        }
        let cube = FitsCube3D {
            nx: nf,
            ny: nra,
            nz: ndec,
            data,
            vmin: 0.0,
            vmax: 312.0,
            finite_count: nf * nra * ndec,
            ctype: ["FREQ".into(), "RA---TAN".into(), "DEC--TAN".into()],
            cunit: ["Hz".into(), "deg".into(), "deg".into()],
            crval: [1.420405752e9, 180.0, 10.0],
            cdelt: [1.0e5, -0.001, 0.001],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy/beam".into(),
            object: "TransposedCube".into(),
            telescope: "VLA".into(),
            rest_freq_hz: Some(1.420405752e9),
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };

        // Direct derive_spectral_axis on un-transposed cube detects axis 0
        let direct_spec = derive_spectral_axis(&cube);
        assert_eq!(direct_spec.velocity_kms.len(), nf);
        assert_eq!(direct_spec.ctype3, "FREQ");

        // IfuCube::from_fits_cube transposes [FREQ, RA, DEC] -> [RA, DEC, FREQ]
        let ifu = IfuCube::from_fits_cube(cube, "Transposed".into(), "test".into());
        assert_eq!((ifu.cube.nx, ifu.cube.ny, ifu.cube.nz), (nra, ndec, nf));
        assert_eq!(ifu.cube.ctype[2], "FREQ");
        assert_eq!(ifu.spectral_axis.velocity_kms.len(), nf);
        // Check spaxel (ra=1, dec=2) across all 4 frequency channels
        let spec = ifu.extract_spaxel(1, 2, 0, None, None).unwrap();
        assert_eq!(spec.flux, vec![12.0, 112.0, 212.0, 312.0]);
    }

    #[test]
    fn test_ifu_ener_and_wavn_axes_convert_to_physical_velocity() {
        // 1. ENER axis in eV around 1000 eV with 1 eV step -> dv = c * (1 / 1000) ~= 299.79 km/s
        let e0_ev = 1000.0_f64;
        let f_rest_hz = (e0_ev * 1.602_176_634e-19) / 6.626_070_15e-34;
        let ener_cube = FitsCube3D {
            nx: 3,
            ny: 1,
            nz: 1,
            data: vec![1.0, 2.0, 3.0],
            vmin: 1.0,
            vmax: 3.0,
            finite_count: 3,
            ctype: ["ENER".into(), "RA---TAN".into(), "DEC--TAN".into()],
            cunit: ["eV".into(), "deg".into(), "deg".into()],
            crval: [e0_ev, 0.0, 0.0],
            cdelt: [1.0, 0.001, 0.001],
            crpix: [2.0, 1.0, 1.0],
            unit: "counts".into(),
            object: "XrayCube".into(),
            telescope: "Chandra".into(),
            rest_freq_hz: Some(f_rest_hz),
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let ener_ifu = IfuCube::from_fits_cube(ener_cube, "Xray".into(), "test".into());
        assert_eq!(ener_ifu.cube.nz, 3);
        assert_eq!(ener_ifu.spectral_axis.ctype3, "ENER");
        assert!(ener_ifu.spectral_axis.velocity_kms[1].abs() < 1e-6);
        assert!(
            (ener_ifu.spectral_axis.dv_kms - (C_KMS / 1000.0)).abs() < 1e-3,
            "expected dv ~= 299.79 km/s for 1 eV / 1000 eV, got {}",
            ener_ifu.spectral_axis.dv_kms
        );

        // 2. WAVN axis in cm-1 around 10000 cm-1 (lambda = 1 um) with 10 cm-1 step -> dv = c * (10 / 10000) ~= 299.79 km/s
        let wavn_cube = FitsCube3D {
            nx: 1,
            ny: 3,
            nz: 1,
            data: vec![1.0, 2.0, 3.0],
            vmin: 1.0,
            vmax: 3.0,
            finite_count: 3,
            ctype: ["RA---TAN".into(), "WAVN".into(), "DEC--TAN".into()],
            cunit: ["deg".into(), "cm-1".into(), "deg".into()],
            crval: [0.0, 10_000.0, 0.0],
            cdelt: [0.001, 10.0, 0.001],
            crpix: [1.0, 2.0, 1.0],
            unit: "Jy".into(),
            object: "IrCube".into(),
            telescope: "JWST".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(1.0e-6), // 1 micron = 10000 cm-1
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let wavn_ifu = IfuCube::from_fits_cube(wavn_cube, "IR".into(), "test".into());
        assert_eq!(wavn_ifu.cube.nz, 3);
        assert_eq!(wavn_ifu.spectral_axis.ctype3, "WAVN");
        assert!(wavn_ifu.spectral_axis.velocity_kms[1].abs() < 1e-6);
        assert!(
            (wavn_ifu.spectral_axis.dv_kms - (C_KMS * 10.0 / 10_000.0)).abs() < 1e-3,
            "expected dv ~= 299.79 km/s for 10 cm-1 / 10000 cm-1, got {}",
            wavn_ifu.spectral_axis.dv_kms
        );
    }

    #[test]
    fn test_normalize_transposes_companion_err_dq_and_cd_matrix() {
        // [SPEC=3, X=2, Y=2] cube where voxel (z=1, x=1, y=0) has a huge spike masked by DQ=1
        // and distinct ERR values per voxel.
        let (old_nx, old_ny, old_nz) = (3usize, 2usize, 2usize);
        let n = old_nx * old_ny * old_nz;
        let mut data = vec![1.0_f32; n];
        let mut err_data = vec![0.1_f32; n];
        let mut dq_data = vec![0_u32; n];
        // old index for (spec=1, x=1, y=0): spec + old_nx * (x + old_ny * y)
        let (spec_i, x_i, y_i) = (1usize, 1usize, 0usize);
        let bad_old = spec_i + old_nx * (x_i + old_ny * y_i);
        data[bad_old] = 1.0e6;
        err_data[bad_old] = 999.0;
        dq_data[bad_old] = 1;

        let cube = FitsCube3D {
            nx: old_nx,
            ny: old_ny,
            nz: old_nz,
            data,
            vmin: 1.0,
            vmax: 1.0e6,
            finite_count: n,
            ctype: ["WAVE".into(), "RA---TAN".into(), "DEC--TAN".into()],
            cunit: ["Angstrom".into(), "deg".into(), "deg".into()],
            crval: [6564.614, 150.0, 2.0],
            cdelt: [1.0, -0.001, 0.001],
            crpix: [2.0, 1.0, 1.0],
            unit: "erg/s/cm2/A".into(),
            object: "TransposedCube".into(),
            telescope: "Test".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(6564.614e-10),
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, -0.001, 0.0], [0.0, 0.0, 0.001]],
            err_data: Some(err_data),
            dq_data: Some(dq_data),
            wcs_tab_wave: None,
        };

        let ifu = IfuCube::from_fits_cube(cube, "T".into(), "test".into());
        assert_eq!((ifu.cube.nx, ifu.cube.ny, ifu.cube.nz), (2, 2, 3));
        // new index for (x=1, y=0, z=1): x + nx * (y + ny * z)
        let bad_new = x_i + ifu.cube.nx * (y_i + ifu.cube.ny * spec_i);
        assert_eq!(ifu.cube.data[bad_new], 1.0e6);
        assert_eq!(ifu.cube.err_data.as_ref().unwrap()[bad_new], 999.0);
        assert_eq!(ifu.cube.dq_data.as_ref().unwrap()[bad_new], 1);
        // Unmasked voxels must still have DQ=0 and ERR=0.1, so median RMS == 0.1
        assert!((ifu.rms_noise - 0.1).abs() < 1e-6);
        // cd_matrix must also be permuted to [RA, DEC, WAVE]
        assert!((ifu.cube.cd_matrix[0][0] - (-0.001)).abs() < 1e-12);
        assert!((ifu.cube.cd_matrix[1][1] - 0.001).abs() < 1e-12);
        assert!((ifu.cube.cd_matrix[2][2] - 1.0).abs() < 1e-12);
        // Moment-0 at spaxel (x=1, y=0) must exclude the DQ-masked 1e6 spike
        let moms = ifu.compute_moments(0, 2, 0.0, None);
        let m0_spaxel = moms.m0[1].expect("spaxel (1,0) should have valid unmasked channels");
        assert!(
            m0_spaxel < 1000.0,
            "DQ mask must align with transposed spike voxel, got m0={m0_spaxel}"
        );
    }

    #[test]
    fn test_wave_log_manga_and_log10_unit_spectral_axis() {
        // MaNGA-style WAVE-LOG (WCS Paper III Eq. 58): CRVAL3 = 3621.59598486 A,
        // CD3_3 = CRVAL3 * ln(10) * 1e-4 => lambda(k) = CRVAL3 * 10^(1e-4 * k)
        let crval = 3621.59598486_f64;
        let dlog10 = 1e-4_f64;
        let cdelt = crval * 10.0_f64.ln() * dlog10;
        let nz = 50usize;
        let cube = FitsCube3D {
            nx: 2,
            ny: 2,
            nz,
            data: vec![1.0; 4 * nz],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 4 * nz,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "WAVE-LOG".into()],
            cunit: ["deg".into(), "deg".into(), "Angstrom".into()],
            crval: [180.0, 0.0, crval],
            cdelt: [-0.0001, 0.0001, cdelt],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.0001, 0.0, 0.0], [0.0, 0.0001, 0.0], [0.0, 0.0, cdelt]],
            unit: "1e-17 erg/s/cm2/A".into(),
            object: "MaNGA-LOG".into(),
            telescope: "SDSS".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(crval * 1e-10),
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let ifu = IfuCube::from_fits_cube(cube, "M".into(), "test".into());
        let wav = ifu.spectral_axis.wavelength_a.as_ref().expect("wavelength_a");
        for (k, &w) in wav.iter().enumerate() {
            let expected = crval * 10.0_f64.powf(dlog10 * (k as f64));
            assert!(
                (w - expected).abs() < 1e-6,
                "ch {k}: expected {expected}, got {w}"
            );
        }
        // Also verify explicit log10 unit (`log10(Angstrom)`) evaluates 10^coord directly
        let cube_log10 = FitsCube3D {
            nx: 1,
            ny: 1,
            nz: 5,
            data: vec![1.0; 5],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 5,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "WAVE-LOG".into()],
            cunit: ["deg".into(), "deg".into(), "log10(Angstrom)".into()],
            crval: [180.0, 0.0, 3.8],
            cdelt: [-0.001, 0.001, 0.01],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.001, 0.0, 0.0], [0.0, 0.001, 0.0], [0.0, 0.0, 0.01]],
            unit: "flux".into(),
            object: "Log10Cube".into(),
            telescope: "SDSS".into(),
            rest_freq_hz: None,
            rest_wav_m: None,
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let ifu_log10 = IfuCube::from_fits_cube(cube_log10, "L".into(), "test".into());
        let wav_log10 = ifu_log10.spectral_axis.wavelength_a.as_ref().expect("wavelength_a");
        assert!((wav_log10[0] - 10.0_f64.powf(3.8)).abs() < 1e-6);
        assert!((wav_log10[4] - 10.0_f64.powf(3.84)).abs() < 1e-6);
    }

    #[test]
    fn test_zopt_and_f2w_w2f_spectral_axes() {
        // ZOPT axis: v = c * z, lambda = lambda_0 * (1 + z)
        let z_cube = FitsCube3D {
            nx: 1,
            ny: 1,
            nz: 4,
            data: vec![1.0; 4],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 4,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "ZOPT".into()],
            cunit: ["deg".into(), "deg".into(), "".into()],
            crval: [10.0, 20.0, 0.01],
            cdelt: [-0.001, 0.001, 0.001],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.001, 0.0, 0.0], [0.0, 0.001, 0.0], [0.0, 0.0, 0.001]],
            unit: "flux".into(),
            object: "ZoptObj".into(),
            telescope: "Test".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(6564.614e-10),
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        assert!(is_spectral_ctype("ZOPT"));
        let z_ifu = IfuCube::from_fits_cube(z_cube, "Z".into(), "test".into());
        assert!((z_ifu.spectral_axis.velocity_kms[0] - C_KMS * 0.01).abs() < 1e-6);
        assert!((z_ifu.spectral_axis.velocity_kms[3] - C_KMS * 0.013).abs() < 1e-6);
        let z_wav = z_ifu.spectral_axis.wavelength_a.as_ref().expect("wavelength_a");
        assert!((z_wav[0] - 6564.614 * 1.01).abs() < 1e-6);

        // WAVE-F2W: lambda(x) = lambda_r^2 / (lambda_r - x)
        let f2w_cube = FitsCube3D {
            nx: 1,
            ny: 1,
            nz: 3,
            data: vec![1.0; 3],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 3,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "WAVE-F2W".into()],
            cunit: ["deg".into(), "deg".into(), "Angstrom".into()],
            crval: [0.0, 0.0, 5000.0],
            cdelt: [-0.001, 0.001, 100.0],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.001, 0.0, 0.0], [0.0, 0.001, 0.0], [0.0, 0.0, 100.0]],
            unit: "flux".into(),
            object: "F2W".into(),
            telescope: "Test".into(),
            rest_freq_hz: None,
            rest_wav_m: Some(5000e-10),
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let f2w_ifu = IfuCube::from_fits_cube(f2w_cube, "F".into(), "test".into());
        let f2w_wav = f2w_ifu.spectral_axis.wavelength_a.as_ref().unwrap();
        assert!((f2w_wav[0] - 5000.0).abs() < 1e-9);
        assert!((f2w_wav[1] - (5000.0 * 5000.0 / 4900.0)).abs() < 1e-6);
        assert!((f2w_wav[2] - (5000.0 * 5000.0 / 4800.0)).abs() < 1e-6);
    }

    #[test]
    fn test_extract_spaxel_masks_dq_and_nan_and_thz_restwav_restfrq() {
        // 3x3 spatial box, 2 channels. Center (1,1) with box_radius=1 covers 9 spaxels.
        // Put 2 valid spaxels with flux=10.0, 3 NaN spaxels, and 4 DQ!=0 spaxels with flux=1e6.
        // Mean must be exactly 10.0 (not 10.0 * 2 / 9 and not corrupted by DQ spike).
        let (nx, ny, nz) = (3usize, 3usize, 2usize);
        let mut data = vec![f32::NAN; nx * ny * nz];
        let mut dq = vec![0_u32; nx * ny * nz];
        for z in 0..nz {
            let base = z * nx * ny;
            data[base] = 10.0;
            data[base + 4] = 10.0;
            for i in 5..9 {
                data[base + i] = 1.0e6;
                dq[base + i] = 1;
            }
        }
        let cube = FitsCube3D {
            nx,
            ny,
            nz,
            data,
            vmin: 10.0,
            vmax: 1.0e6,
            finite_count: 12,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "FREQ".into()],
            cunit: ["deg".into(), "deg".into(), "THz".into()],
            crval: [0.0, 0.0, 1.9],
            cdelt: [-0.001, 0.001, 0.001],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.001, 0.0, 0.0], [0.0, 0.001, 0.0], [0.0, 0.0, 0.001]],
            unit: "Jy".into(),
            object: "THzObj".into(),
            telescope: "SOFIA".into(),
            rest_freq_hz: Some(1.900_536_9e12), // [C II] 158 um in Hz
            rest_wav_m: Some(0.211_061_14),    // 21cm in meters (must NOT be treated as Angstroms)
            err_data: None,
            dq_data: Some(dq),
            wcs_tab_wave: None,
        };
        let ifu = IfuCube::from_fits_cube(cube, "CII".into(), "test".into());
        // Verify THz frequency conversion: v(0) = c * (1.9005369 - 1.9) / 1.9005369 ~= +84.68 km/s
        let expected_v0 = C_KMS * (1.900_536_9e12 - 1.9e12) / 1.900_536_9e12;
        assert!(
            (ifu.spectral_axis.velocity_kms[0] - expected_v0).abs() < 1e-3,
            "expected THz v0={expected_v0}, got {}",
            ifu.spectral_axis.velocity_kms[0]
        );
        // Verify RESTWAV = 0.211 m converted to Angstroms (2.11e9 A), not 0.211 A
        assert!(
            ifu.spectral_axis.rest_wav_a.unwrap() > 1e9,
            "RESTWAV=0.211 m must be converted to Angstroms, got {:?}",
            ifu.spectral_axis.rest_wav_a
        );
        let sp = ifu.extract_spaxel(1, 1, 1, None, None).unwrap();
        assert!(
            (sp.flux[0] - 10.0).abs() < 1e-6 && (sp.flux[1] - 10.0).abs() < 1e-6,
            "extract_spaxel must mask DQ!=0 and average over finite unmasked spaxels only, got {:?}",
            sp.flux
        );

        // Verify RESTFRQ is used on WAVE cubes when RESTWAV is absent
        let wave_restfrq_cube = FitsCube3D {
            nx: 1,
            ny: 1,
            nz: 2,
            data: vec![1.0, 1.0],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 2,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "WAVE".into()],
            cunit: ["deg".into(), "deg".into(), "um".into()],
            crval: [0.0, 0.0, 157.7409],
            cdelt: [-0.001, 0.001, 0.1],
            crpix: [1.0, 1.0, 1.0],
            cd_matrix: [[-0.001, 0.0, 0.0], [0.0, 0.001, 0.0], [0.0, 0.0, 0.1]],
            unit: "Jy".into(),
            object: "WaveRestFrq".into(),
            telescope: "JWST".into(),
            rest_freq_hz: Some(299_792_458.0 / 157.7409e-6),
            rest_wav_m: None,
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let wave_ifu = IfuCube::from_fits_cube(wave_restfrq_cube, "W".into(), "test".into());
        assert!(
            wave_ifu.spectral_axis.velocity_kms[0].abs() < 1e-3,
            "RESTFRQ should anchor velocity=0 at 157.7409 um, got {}",
            wave_ifu.spectral_axis.velocity_kms[0]
        );
    }

    #[test]
    fn test_ifu_guards_overflowing_dims_non_finite_rms_and_velocity_axis() {
        let base_cube = |nx: usize, ny: usize, nz: usize, data: Vec<f32>| FitsCube3D {
            data,
            nx,
            ny,
            nz,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "VOPT".into()],
            cunit: ["deg".into(), "deg".into(), "km/s".into()],
            crval: [0.0, 0.0, 0.0],
            cdelt: [-0.001, 0.001, 10.0],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy/beam".into(),
            object: "Hardening-Test".into(),
            telescope: "UNIT".into(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 0,
        };

        // 1. Overflowing dimensions must never panic or wrap
        let mut overflow_cube = base_cube(usize::MAX, 2, 2, Vec::new());
        overflow_cube.ctype = ["FREQ".into(), "RA---TAN".into(), "DEC--TAN".into()];
        let overflow_norm = normalize_cube_spectral_axis_last(overflow_cube.clone());
        assert_eq!(overflow_norm.nx, usize::MAX);
        assert_eq!(estimate_cube_rms(&overflow_cube), 0.0);
        let overflow_ifu = IfuCube {
            cube: overflow_cube,
            name: "overflow".into(),
            source: "test".into(),
            spectral_axis: SpectralAxis {
                velocity_kms: vec![0.0, 10.0],
                wavelength_a: None,
                dv_kms: 10.0,
                ctype3: "FREQ".into(),
                cunit3: "Hz".into(),
                rest_freq_hz: None,
                rest_wav_a: None,
            },
            rms_noise: 0.0,
            default_ch_min: 0,
            default_ch_max: 1,
            redshift: None,
        };
        let (om0, om1, om2) = overflow_ifu.compute_moments_raw(0, 1, 0.0);
        assert!(om0.is_empty() && om1.is_empty() && om2.is_empty());
        let omm = overflow_ifu.compute_moments(0, 1, 2.0, Some(0));
        assert!(omm.m0.is_empty() && omm.threshold.is_finite());
        assert!(overflow_ifu.extract_spaxel(0, 0, 0, None, None).is_err());

        // 2. Non-finite/negative rms_noise and non-finite velocity entries stay strictly finite
        let data = vec![1.0_f32, 2.0, 4.0, 2.0];
        let mut ifu = IfuCube::from_fits_cube(base_cube(1, 1, 4, data), "rms".into(), "test".into());
        ifu.spectral_axis.velocity_kms = vec![f64::NAN, 10.0, 20.0, f64::INFINITY];
        for bad_rms in [f64::NAN, f64::INFINITY, -5.0] {
            ifu.rms_noise = bad_rms;
            let (m0, m1, m2) = ifu.compute_moments_raw(0, 3, 2.0);
            assert!(m0[0].is_finite() && m1[0].is_finite() && m2[0].is_finite());
            let mm = ifu.compute_moments(0, 3, 2.0, Some(0));
            assert!(mm.rms_noise.is_finite() && mm.threshold.is_finite() && mm.channel_v_kms.is_finite());
            assert_eq!(mm.valid_spaxels, 1);
            let sp = ifu.extract_spaxel(0, 0, 0, None, None).unwrap();
            assert!(sp.peak_v_kms.is_finite() && sp.v_centroid_kms.is_finite());
            assert!(sp.sigma_v_kms.is_finite() && sp.fwhm_kms.is_finite() && sp.integrated_flux.is_finite());
        }

        // 3. Overflowing sigma_clip * rms_noise still keeps JSON threshold finite
        ifu.rms_noise = 2.0;
        let big_clip_mm = ifu.compute_moments(0, 3, f64::MAX, Some(1));
        assert!(big_clip_mm.threshold.is_finite());

        // 4. Mismatched longer dq_data buffer is ignored consistently
        let mut dq_cube = base_cube(1, 1, 4, vec![3.0_f32; 4]);
        dq_cube.dq_data = Some(vec![1_u32; 9]); // longer than total_voxels = 4
        let dq_ifu = IfuCube::from_fits_cube(dq_cube, "dq".into(), "test".into());
        let dq_mm = dq_ifu.compute_moments(0, 3, 0.0, Some(0));
        assert_eq!(dq_mm.valid_spaxels, 1);
        let dq_sp = dq_ifu.extract_spaxel(0, 0, 0, None, None).unwrap();
        assert!((dq_sp.peak_flux - 3.0).abs() < 1e-6);
    }

    #[test]
    fn test_ifu_guards_extreme_log_wcs_tab_nan_and_tiny_rest_wav() {
        // Extreme WAVE-LOG parameters that would overflow 10^x / exp(x)
        let log_cube = FitsCube3D {
            nx: 1,
            ny: 1,
            nz: 4,
            data: vec![1.0_f32; 4],
            vmin: 1.0,
            vmax: 1.0,
            finite_count: 4,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "WAVE-LOG".into()],
            cunit: ["deg".into(), "deg".into(), "log10(Angstrom)".into()],
            crval: [0.0, 0.0, 500.0],
            cdelt: [-0.001, 0.001, 200.0],
            crpix: [1.0, 1.0, 1.0],
            unit: "Jy".into(),
            object: "ExtremeLog".into(),
            telescope: "UNIT".into(),
            rest_freq_hz: None,
            rest_wav_m: None,
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 200.0]],
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let log_ax = derive_spectral_axis(&log_cube);
        assert!(log_ax.dv_kms.is_finite());
        assert!(log_ax.velocity_kms.iter().all(|v| v.is_finite()));
        assert!(log_ax.wavelength_a.unwrap().iter().all(|w| w.is_finite()));

        // wcs_tab_wave containing NaN falls back cleanly to linear WCS
        let mut tab_cube = log_cube.clone();
        tab_cube.ctype[2] = "WAVE".into();
        tab_cube.cunit[2] = "Angstrom".into();
        tab_cube.crval[2] = 5000.0;
        tab_cube.cdelt[2] = 1.0;
        tab_cube.wcs_tab_wave = Some(vec![5000.0, f64::NAN, 5002.0, 5003.0]);
        let tab_ax = derive_spectral_axis(&tab_cube);
        assert!(tab_ax.dv_kms.is_finite());
        assert!(tab_ax.velocity_kms.iter().all(|v| v.is_finite()));

        // Tiny rest_wav_m causing (c*1e10)/lam_a overflow falls back cleanly
        let mut freq_cube = log_cube.clone();
        freq_cube.ctype[2] = "FREQ".into();
        freq_cube.cunit[2] = "Hz".into();
        freq_cube.crval[2] = 1.42e9;
        freq_cube.cdelt[2] = 1.0e5;
        freq_cube.rest_wav_m = Some(1e-320);
        let freq_ax = derive_spectral_axis(&freq_cube);
        assert!(freq_ax.rest_freq_hz.unwrap().is_finite());
        assert!(freq_ax.velocity_kms.iter().all(|v| v.is_finite()));

        // Extreme VOPT-W2V ratio > 1e150 avoids Inf/Inf NaN
        let mut w2v_cube = log_cube;
        w2v_cube.ctype[2] = "VOPT-W2V".into();
        w2v_cube.cunit[2] = "km/s".into();
        w2v_cube.crval[2] = 0.0;
        w2v_cube.cdelt[2] = 1e160;
        let w2v_ax = derive_spectral_axis(&w2v_cube);
        assert!(w2v_ax.dv_kms.is_finite());
        assert!(w2v_ax.velocity_kms.iter().all(|v| v.is_finite()));

        // air_to_vacuum_angstrom preserves huge finite input instead of overflowing to Inf
        assert_eq!(air_to_vacuum_angstrom(f64::MAX), f64::MAX);
    }
}
