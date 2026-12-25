//! Pure-Rust 3D Magnetic Field Topology, Fast Line Integral Convolution (LIC),
//! MHD Turbulence Power Spectra (3D FFT + Helmholtz–Hodge Decomposition),
//! & Brentjens & de Bruyn (2005) Faraday RM Synthesis + Heald et al. (2009) RM-CLEAN.
//!
//! Zero-C-dependency pure-Rust implementation (`rayon`-parallelized):
//! - **Cabral & Leedom (1993) Fast-LIC:** Bi-directional RK2/RK4 streamline advection over
//!   deterministic seeded white noise with Hanning kernel $k(s) = \frac{1}{2}(1 + \cos(\pi s / L))$
//!   and contrast equalization, paired with scalar overlays ($|B|\,[\mu\mathrm{G}]$, plasma
//!   $\beta = 8\pi P_{\rm th}/B^2$, Alfvén Mach number $M_A = \sigma_v / v_A$, and $|\mathbf{J}|$).
//! - **3D RK4 Magnetic Streamlines & Helicity:** Bi-directional 4th-order Runge–Kutta tracing on
//!   a trilinearly interpolated 3D MHD grid returning local $|B|$, $\beta$, $M_A$, curvature
//!   $\kappa_B = |(\hat{\mathbf{b}}\cdot\nabla)\hat{\mathbf{b}}|$, magnetic tension, curl current
//!   density $\mathbf{J} = \frac{c}{4\pi}\nabla\times\mathbf{B}$, and current helicity $h_c = \mathbf{J}\cdot\mathbf{B}$.
//! - **3D MHD Turbulence Energy Spectra & Helmholtz–Hodge Decomposition:** Pure-Rust 3D radix-2
//!   Cooley–Tukey FFT computing isotropic magnetic $E_B(k)$ and kinetic $E_K(k)$ spectra
//!   (satisfying Parseval's theorem), exact Fourier-space Helmholtz–Hodge solenoidal
//!   ($\nabla\cdot\mathbf{v}_s = 0$) vs. compressive ($\nabla\times\mathbf{v}_c = 0$) split,
//!   Kolmogorov ($k^{-5/3}$) & Burgers ($k^{-2}$) reference slopes, and dynamo ratio $E_B / E_K$.
//! - **Brentjens & de Bruyn (2005) Faraday RM Synthesis & Heald et al. (2009) RM-CLEAN:**
//!   Exact complex Faraday dispersion function $\tilde{F}(\phi) = K \sum w_j P(\lambda_j^2) e^{-2i\phi(\lambda_j^2 - \lambda_0^2)}$
//!   and RMTF $R(\phi) = K \sum w_j e^{-2i\phi(\lambda_j^2 - \lambda_0^2)}$ across VLA L+S, MeerKAT L,
//!   LOFAR HBA, and SKA-Mid bands, iterative complex Högbom RM-CLEAN deconvolution, Faraday-thin vs.
//!   Faraday-thick Burn-slab classification, and parabolic sub-grid peak $\phi_{\rm peak}$ & $\chi_0$.

use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write as FmtWrite;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

// Physical constants (CGS / SI).
const C_MS: f64 = 2.997_924_58e8;
const C_CMS: f64 = 2.997_924_58e10;
const K_B_ERG_K: f64 = 1.380_649e-16;
const M_P_G: f64 = 1.672_621_923_69e-24;
const X_HYDROGEN: f64 = 0.76;
const MU_IONIZED: f64 = 0.61;
const KPC_TO_PC: f64 = 1000.0;
const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
/// Faraday rotation measure prefactor $e^3 / (2\pi m_e^2 c^4)$ in $\mathrm{rad\,m^{-2}\,cm^3\,\mu G^{-1}\,pc^{-1}}$.
pub const RM_PREFACTOR: f64 = 0.8119;
const GAMMA_GAS: f64 = 5.0 / 3.0;

// ---------------------------------------------------------------------------
// Enums & Request / Result Types
// ---------------------------------------------------------------------------

/// Projection / slice plane for 2D LIC magnetic drapery maps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SliceAxis {
    /// Face-on XY plane (slice along Z).
    Z,
    /// Edge-on XZ plane (slice along Y).
    Y,
    /// Side-on YZ plane (slice along X).
    X,
}

impl SliceAxis {
    pub fn from_name(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "x" | "yz" | "side" => Self::X,
            "y" | "xz" | "edge" => Self::Y,
            _ => Self::Z,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::X => "x",
            Self::Y => "y",
            Self::Z => "z",
        }
    }

    pub const fn plane_label(self) -> &'static str {
        match self {
            Self::X => "YZ (Side)",
            Self::Y => "XZ (Edge-On)",
            Self::Z => "XY (Face-On)",
        }
    }
}

/// Scalar field tinting the 2D LIC drapery map.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicOverlayMode {
    BMag,
    PlasmaBeta,
    AlfvenMach,
    CurrentDensity,
}

impl LicOverlayMode {
    pub fn from_name(raw: &str) -> Self {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "beta" | "plasma_beta" => Self::PlasmaBeta,
            "ma" | "m_a" | "alfven" | "alfven_mach" => Self::AlfvenMach,
            "j" | "j_mag" | "current" | "current_density" => Self::CurrentDensity,
            _ => Self::BMag,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::BMag => "b_mag",
            Self::PlasmaBeta => "plasma_beta",
            Self::AlfvenMach => "alfven_mach",
            Self::CurrentDensity => "current_density",
        }
    }
}

/// Radio polarimetry telescope band configuration for Brentjens & de Bruyn RM Synthesis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RmRadioBand {
    VlaLs,
    MeerkatL,
    LofarHba,
    SkaMid,
}

impl RmRadioBand {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '+', '/'], "_")
            .as_str()
        {
            "vla" | "vla_ls" | "vla_l_s" | "vla_s" | "vla_l" => Some(Self::VlaLs),
            "meerkat" | "meerkat_l" | "meerkat_uhf" => Some(Self::MeerkatL),
            "lofar" | "lofar_hba" | "lofar_150" => Some(Self::LofarHba),
            "ska" | "ska_mid" | "skamid" => Some(Self::SkaMid),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::VlaLs => "vla_ls",
            Self::MeerkatL => "meerkat_l",
            Self::LofarHba => "lofar_hba",
            Self::SkaMid => "ska_mid",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::VlaLs => "VLA L+S (1.0-4.0 GHz)",
            Self::MeerkatL => "MeerKAT L (0.86-1.71 GHz)",
            Self::LofarHba => "LOFAR HBA (120-168 MHz)",
            Self::SkaMid => "SKA-Mid (0.35-1.76 GHz)",
        }
    }

    /// Frequency range `(f_min_mhz, f_max_mhz, n_channels)`.
    pub const fn freq_spec_mhz(self) -> (f64, f64, usize) {
        match self {
            Self::VlaLs => (1000.0, 4000.0, 128),
            Self::MeerkatL => (856.0, 1712.0, 128),
            Self::LofarHba => (120.0, 168.0, 128),
            Self::SkaMid => (350.0, 1760.0, 160),
        }
    }

    /// Generate channel frequencies [MHz] spaced uniformly in $\lambda^2$ across the band
    /// (optimal Brentjens & de Bruyn 2005 sampling yielding exact sinc RMSF FWHM $\delta\phi \approx 3.79 / \Delta\lambda^2$).
    pub fn channel_freqs_mhz(self) -> Vec<f64> {
        let (f_min, f_max, n) = self.freq_spec_mhz();
        let lam_min = C_MS / (f_max * 1.0e6);
        let lam_max = C_MS / (f_min * 1.0e6);
        let lam2_min = lam_min * lam_min;
        let lam2_max = lam_max * lam_max;
        let dl2 = (lam2_max - lam2_min) / (n.saturating_sub(1).max(1) as f64);
        (0..n)
            .map(|i| {
                let lam2 = lam2_min + (i as f64) * dl2;
                C_MS / (lam2.sqrt() * 1.0e6)
            })
            .collect()
    }
}

/// Faraday complexity classification from RM-CLEAN components & beam width.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FaradayComplexity {
    FaradayThin,
    FaradayThickBurnSlab,
    MultiComponentScreen,
}

impl FaradayComplexity {
    pub const fn label(self) -> &'static str {
        match self {
            Self::FaradayThin => "Faraday-Thin",
            Self::FaradayThickBurnSlab => "Faraday-Thick (Burn Slab)",
            Self::MultiComponentScreen => "Multi-Component Screen",
        }
    }
}

// ---------------------------------------------------------------------------
// 3D Regular MHD Grid
// ---------------------------------------------------------------------------

/// 3D regular Cartesian MHD cube (`nx = ny = nz = n`, power of 2).
#[derive(Debug, Clone)]
pub struct MhdCube3D {
    pub n: usize,
    pub half_extent_kpc: f64,
    pub dx_kpc: f64,
    pub bx_ug: Vec<f64>,
    pub by_ug: Vec<f64>,
    pub bz_ug: Vec<f64>,
    pub vx_kms: Vec<f64>,
    pub vy_kms: Vec<f64>,
    pub vz_kms: Vec<f64>,
    pub nh_cm3: Vec<f64>,
    pub ne_cm3: Vec<f64>,
    pub temp_k: Vec<f64>,
}

impl MhdCube3D {
    #[inline]
    pub fn idx(&self, ix: usize, iy: usize, iz: usize) -> usize {
        (iz * self.n + iy) * self.n + ix
    }

    #[inline]
    pub fn coord_kpc(&self, i: usize) -> f64 {
        -self.half_extent_kpc + ((i as f64) + 0.5) * self.dx_kpc
    }

    /// Thermal pressure $P_{\rm th} = n_{\rm tot} k_B T$ [dyn cm^-2].
    #[inline]
    pub fn thermal_pressure_cgs(&self, idx: usize) -> f64 {
        let nh = self.nh_cm3[idx].max(1.0e-10);
        let t = self.temp_k[idx].max(10.0);
        let n_tot = nh / (X_HYDROGEN * MU_IONIZED);
        n_tot * K_B_ERG_K * t
    }

    /// Mass density $\rho = m_p n_H / X_H$ [g cm^-3].
    #[inline]
    pub fn rho_cgs(&self, idx: usize) -> f64 {
        self.nh_cm3[idx].max(1.0e-10) * M_P_G / X_HYDROGEN
    }

    /// Magnetic pressure $P_B = B^2 / (8\pi)$ [dyn cm^-2] where $B$ is in Gauss ($1\,\mu\mathrm{G} = 10^{-6}\,\mathrm{G}$).
    #[inline]
    pub fn magnetic_pressure_cgs(&self, idx: usize) -> f64 {
        let b2_ug = self.bx_ug[idx] * self.bx_ug[idx]
            + self.by_ug[idx] * self.by_ug[idx]
            + self.bz_ug[idx] * self.bz_ug[idx];
        let b2_g = b2_ug * 1.0e-12;
        b2_g / (8.0 * PI)
    }

    /// Plasma beta $\beta = P_{\rm th} / P_B = 8\pi P_{\rm th} / B^2$.
    #[inline]
    pub fn plasma_beta(&self, idx: usize) -> f64 {
        let pb = self.magnetic_pressure_cgs(idx).max(1.0e-30);
        (self.thermal_pressure_cgs(idx) / pb).clamp(1.0e-3, 1.0e6)
    }

    /// Alfvén speed $v_A = B / \sqrt{4\pi\rho}$ [km/s].
    #[inline]
    pub fn alfven_speed_kms(&self, idx: usize) -> f64 {
        let b_g = (self.bx_ug[idx].hypot(self.by_ug[idx]).hypot(self.bz_ug[idx])) * 1.0e-6;
        let rho = self.rho_cgs(idx);
        let va_cms = b_g / (4.0 * PI * rho).sqrt();
        (va_cms * 1.0e-5).max(1.0e-3)
    }

    /// Sound speed $c_s = \sqrt{\gamma k_B T / (\mu m_p)}$ [km/s].
    #[inline]
    pub fn sound_speed_kms(&self, idx: usize) -> f64 {
        let t = self.temp_k[idx].max(10.0);
        let cs_cms = (GAMMA_GAS * K_B_ERG_K * t / (MU_IONIZED * M_P_G)).sqrt();
        (cs_cms * 1.0e-5).max(0.1)
    }

    /// Local Alfvén Mach number $M_A = |\mathbf{v}| / v_A$.
    #[inline]
    pub fn alfven_mach(&self, idx: usize) -> f64 {
        let v = self.vx_kms[idx]
            .hypot(self.vy_kms[idx])
            .hypot(self.vz_kms[idx]);
        (v / self.alfven_speed_kms(idx)).clamp(0.0, 1.0e3)
    }

    /// Trilinear interpolation of B-field [uG] at physical coordinate `(x, y, z)` [kpc].
    pub fn sample_b_trilinear(&self, pos: [f64; 3]) -> [f64; 3] {
        let nf = self.n as f64;
        let fx = ((pos[0] + self.half_extent_kpc) / self.dx_kpc - 0.5).clamp(0.0, nf - 1.0001);
        let fy = ((pos[1] + self.half_extent_kpc) / self.dx_kpc - 0.5).clamp(0.0, nf - 1.0001);
        let fz = ((pos[2] + self.half_extent_kpc) / self.dx_kpc - 0.5).clamp(0.0, nf - 1.0001);

        let ix0 = fx.floor() as usize;
        let iy0 = fy.floor() as usize;
        let iz0 = fz.floor() as usize;
        let ix1 = (ix0 + 1).min(self.n - 1);
        let iy1 = (iy0 + 1).min(self.n - 1);
        let iz1 = (iz0 + 1).min(self.n - 1);

        let tx = fx - (ix0 as f64);
        let ty = fy - (iy0 as f64);
        let tz = fz - (iz0 as f64);

        let mut out = [0.0; 3];
        for dz in 0..=1 {
            let wz = if dz == 0 { 1.0 - tz } else { tz };
            let iz = if dz == 0 { iz0 } else { iz1 };
            for dy in 0..=1 {
                let wy = if dy == 0 { 1.0 - ty } else { ty };
                let iy = if dy == 0 { iy0 } else { iy1 };
                for dx in 0..=1 {
                    let wx = if dx == 0 { 1.0 - tx } else { tx };
                    let ix = if dx == 0 { ix0 } else { ix1 };
                    let w = wx * wy * wz;
                    let idx = self.idx(ix, iy, iz);
                    out[0] += w * self.bx_ug[idx];
                    out[1] += w * self.by_ug[idx];
                    out[2] += w * self.bz_ug[idx];
                }
            }
        }
        out
    }

    /// Nearest-grid-cell plasma scalars `(beta, alfven_mach, ne_cm3, temp_k)` at physical `(x, y, z)`.
    pub fn sample_scalars_nearest(&self, pos: [f64; 3]) -> (f64, f64, f64, f64) {
        let ix = (((pos[0] + self.half_extent_kpc) / self.dx_kpc).floor() as isize)
            .clamp(0, (self.n - 1) as isize) as usize;
        let iy = (((pos[1] + self.half_extent_kpc) / self.dx_kpc).floor() as isize)
            .clamp(0, (self.n - 1) as isize) as usize;
        let iz = (((pos[2] + self.half_extent_kpc) / self.dx_kpc).floor() as isize)
            .clamp(0, (self.n - 1) as isize) as usize;
        let idx = self.idx(ix, iy, iz);
        (
            self.plasma_beta(idx),
            self.alfven_mach(idx),
            self.ne_cm3[idx],
            self.temp_k[idx],
        )
    }

    /// Compute 3D curl current density $\mathbf{J} = \frac{c}{4\pi}\nabla\times\mathbf{B}$ [statA cm^-2]
    /// (returned in scaled units `1e-18 statA cm^-2` for readability) and current helicity density
    /// $h_c = \mathbf{J}\cdot\mathbf{B}$.
    pub fn compute_current_and_helicity(&self) -> (Vec<f64>, Vec<f64>) {
        let n = self.n;
        let n2 = n * n;
        let inv_2dx_cm = 1.0 / (2.0 * self.dx_kpc * KPC_TO_CM);
        let pref = C_CMS / (4.0 * PI) * 1.0e-6; // B in uG -> G
        let scale_j = 1.0e18; // express in 1e-18 statA cm^-2
        let c_j = pref * inv_2dx_cm * scale_j;

        let mut j_mag = vec![0.0_f64; n * n2];
        let mut helicity = vec![0.0_f64; n * n2];

        j_mag
            .par_chunks_mut(n2)
            .zip(helicity.par_chunks_mut(n2))
            .enumerate()
            .for_each(|(iz, (j_slab, h_slab))| {
                let izm = (iz + n - 1) % n;
                let izp = (iz + 1) % n;
                let z_off = iz * n2;
                let zm_off = izm * n2;
                let zp_off = izp * n2;

                for iy in 0..n {
                    let iym = (iy + n - 1) % n;
                    let iyp = (iy + 1) % n;
                    let y_off = iy * n;
                    let ym_off = iym * n;
                    let yp_off = iyp * n;

                    let row_z = z_off + y_off;
                    let row_zm = zm_off + y_off;
                    let row_zp = zp_off + y_off;
                    let row_ym = z_off + ym_off;
                    let row_yp = z_off + yp_off;

                    for ix in 0..n {
                        let ixm = (ix + n - 1) % n;
                        let ixp = (ix + 1) % n;

                        let dbz_dy = self.bz_ug[row_yp + ix] - self.bz_ug[row_ym + ix];
                        let dby_dz = self.by_ug[row_zp + ix] - self.by_ug[row_zm + ix];
                        let dbx_dz = self.bx_ug[row_zp + ix] - self.bx_ug[row_zm + ix];
                        let dbz_dx = self.bz_ug[row_z + ixp] - self.bz_ug[row_z + ixm];
                        let dby_dx = self.by_ug[row_z + ixp] - self.by_ug[row_z + ixm];
                        let dbx_dy = self.bx_ug[row_yp + ix] - self.bx_ug[row_ym + ix];

                        let jx_s = c_j * (dbz_dy - dby_dz);
                        let jy_s = c_j * (dbx_dz - dbz_dx);
                        let jz_s = c_j * (dby_dx - dbx_dy);

                        let local_idx = y_off + ix;
                        let idx = row_z + ix;
                        j_slab[local_idx] = (jx_s * jx_s + jy_s * jy_s + jz_s * jz_s).sqrt();
                        // h_c = J . B [1e-18 statA cm^-2 uG]
                        h_slab[local_idx] = jx_s * self.bx_ug[idx]
                            + jy_s * self.by_ug[idx]
                            + jz_s * self.bz_ug[idx];
                    }
                }
            });
        (j_mag, helicity)
    }
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (SplitMix64)
// ---------------------------------------------------------------------------

#[inline]
fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

#[inline]
fn rand_u01(state: &mut u64) -> f64 {
    let bits = splitmix64(state) >> 11;
    (bits as f64) * (1.0 / ((1u64 << 53) as f64))
}

#[inline]
fn rand_normal(state: &mut u64) -> f64 {
    let u1 = rand_u01(state).max(1.0e-12);
    let u2 = rand_u01(state);
    (-2.0 * u1.ln()).sqrt() * (TAU * u2).cos()
}

// ---------------------------------------------------------------------------
// Synthetic MHD Benchmark Snapshots & Grid Deposition
// ---------------------------------------------------------------------------

/// Synthesize a magnetized turbulent galactic dynamo disk snapshot (toroidal + helical + turbulent B).
pub fn generate_demo_mhd_dynamo(num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(4_000, 64_000);
    let mut rng = 0xC65_44A0_D1A0_0001_u64;

    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut x_hi = Vec::with_capacity(n);
    let mut bx_ug = Vec::with_capacity(n);
    let mut by_ug = Vec::with_capacity(n);
    let mut bz_ug = Vec::with_capacity(n);
    let mut ne_cm3 = Vec::with_capacity(n);

    // Pre-generate 16 deterministic solenoidal Fourier modes for realistic MHD turbulence.
    let mut modes = Vec::with_capacity(16);
    for m in 0..16 {
        let kx = (rand_u01(&mut rng) * 4.0 - 2.0).round();
        let ky = (rand_u01(&mut rng) * 4.0 - 2.0).round();
        let kz = (rand_u01(&mut rng) * 4.0 - 2.0).round();
        let k_mag = (kx * kx + ky * ky + kz * kz).sqrt().max(1.0);
        let amp = 2.6 * k_mag.powf(-5.0 / 6.0) * (1.0 + 0.1 * ((m % 3) as f64));
        let phase = rand_u01(&mut rng) * TAU;
        // Random amplitude vector projected perpendicular to k (div-free).
        let mut ax = rand_normal(&mut rng);
        let mut ay = rand_normal(&mut rng);
        let mut az = rand_normal(&mut rng);
        let dot = (ax * kx + ay * ky + az * kz) / (k_mag * k_mag);
        ax -= dot * kx;
        ay -= dot * ky;
        az -= dot * kz;
        let a_norm = ax.hypot(ay).hypot(az).max(1.0e-6);
        modes.push((
            kx * PI / 24.0,
            ky * PI / 24.0,
            kz * PI / 24.0,
            amp * ax / a_norm,
            amp * ay / a_norm,
            amp * az / a_norm,
            phase,
        ));
    }

    let (sin_pitch, cos_pitch) = 18.0_f64.to_radians().sin_cos();
    let disk_cutoff = n * 72 / 100;

    for i in 0..n {
        let in_disk = i < disk_cutoff;
        let (x, y, z) = if in_disk {
            let r = (-22.0 * (1.0 - rand_u01(&mut rng) * 0.96).ln()).min(26.0);
            let phi = rand_u01(&mut rng) * TAU;
            let z_h = 0.65 + 0.08 * r;
            let zz = rand_normal(&mut rng) * z_h;
            let (sp, cp) = phi.sin_cos();
            (r * cp, r * sp, zz.clamp(-14.0, 14.0))
        } else {
            let u = rand_u01(&mut rng) * 2.0 - 1.0;
            let phi = rand_u01(&mut rng) * TAU;
            let r = 28.0 * rand_u01(&mut rng).cbrt();
            let s = (1.0 - u * u).max(0.0).sqrt();
            let (sp, cp) = phi.sin_cos();
            (r * s * cp, r * s * sp, r * u)
        };

        let r_cyl = x.hypot(y).max(0.15);
        let r_sph = r_cyl.hypot(z).max(0.2);
        let phi = y.atan2(x);
        let (sin_phi, cos_phi) = phi.sin_cos();
        let abs_z = z.abs();

        // Spiral pitch angle ~18 deg + helical vertical wrap.
        let b_ordered = 14.0 * (-r_cyl / 9.5).exp() * (-abs_z / 3.2).exp() + 1.2 * (-r_sph / 22.0).exp();
        let spiral_mod = 1.0 + 0.45 * (2.0 * phi - 3.6 * (r_cyl * 0.25).max(0.2).ln()).cos();
        let b_ord_mod = b_ordered * spiral_mod;
        let b_tan = b_ord_mod * cos_pitch;
        let b_rad = -b_ord_mod * sin_pitch;
        let mut bx = -b_tan * sin_phi + b_rad * cos_phi;
        let mut by = b_tan * cos_phi + b_rad * sin_phi;
        let mut bz =
            0.35 * b_ordered * (z / (r_sph + 1.5)) + 1.8 * (-r_cyl * 0.125).exp() * (2.0 * sin_phi * cos_phi);

        // Add multi-mode turbulent MHD fluctuations (env hoisted outside the 16-mode loop).
        let env = (-r_sph / 26.0).exp();
        let mut dbx = 0.0;
        let mut dby = 0.0;
        let mut dbz = 0.0;
        let mut dvx = 0.0;
        let mut dvy = 0.0;
        let mut dvz = 0.0;
        for &(kx, ky, kz, ax, ay, az, ph) in &modes {
            let arg = kx * x + ky * y + kz * z + ph;
            let (s, c) = arg.sin_cos();
            dbx += ax * c;
            dby += ay * c;
            dbz += az * c;
            dvx += ax * s;
            dvy += ay * s;
            dvz += az * s;
        }
        bx += env * dbx;
        by += env * dby;
        bz += env * dbz;
        let env_v = env * 14.0;
        dvx *= env_v;
        dvy *= env_v;
        dvz *= env_v;

        // Flat rotation curve + turbulent velocity.
        let v_rot_z = 215.0 * (r_cyl / (r_cyl + 2.2)) * (-abs_z / 6.0).exp();
        let vx = -v_rot_z * sin_phi + dvx;
        let vy = v_rot_z * cos_phi + dvy;
        let vz = 18.0 * (z / (r_sph + 2.0)) * (-r_cyl / 12.0).exp() + dvz;

        // Multiphase disk + warm CGM density & temperature.
        let nh = if in_disk {
            (1.6 * (-r_cyl / 5.5).exp() * (-z.abs() / 1.1).exp() + 2.5e-3 * (-r_sph / 16.0).exp())
                .max(1.0e-4)
        } else {
            (3.0e-3 * (1.0 + (r_sph / 8.0).powi(2)).powf(-1.05)).max(5.0e-5)
        };
        let temp = if in_disk && z.abs() < 1.8 {
            8.0e3 + 3.5e4 * (r_cyl / 20.0)
        } else {
            3.5e5 + 1.1e6 * (1.0 - (-r_sph / 12.0).exp())
        };
        let xhi: f64 = if temp < 2.0e4 { 0.45 } else { 1.0e-4 };
        let ne = nh * (1.0 - xhi).max(0.05) * 1.16;

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push((1.1 * (-r_sph / 18.0).exp() + 0.15) as f32);
        hsml_kpc.push((0.45 + 0.04 * r_sph) as f32);
        mass_msun.push((2.5e5 * (nh / 0.05).clamp(0.1, 10.0)) as f32);
        x_hi.push(xhi as f32);
        bx_ug.push(bx as f32);
        by_ug.push(by as f32);
        bz_ug.push(bz as f32);
        ne_cm3.push(ne as f32);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "TNG50-like Turbulent MHD Dynamo Disk".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc: 60.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 28.0,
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
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

/// Synthesize a magnetized cool-core ICM cluster halo snapshot (high-beta turbulent tangle + strong RM).
pub fn generate_demo_mhd_cluster(num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(4_000, 64_000);
    let mut rng = 0xC65_44A0_C105_0002_u64;

    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut x_hi = Vec::with_capacity(n);
    let mut bx_ug = Vec::with_capacity(n);
    let mut by_ug = Vec::with_capacity(n);
    let mut bz_ug = Vec::with_capacity(n);
    let mut ne_cm3 = Vec::with_capacity(n);

    let half_ext = 480.0_f64;
    let mut modes = Vec::with_capacity(20);
    for _ in 0..20 {
        let kx = (rand_u01(&mut rng) * 6.0 - 3.0).round();
        let ky = (rand_u01(&mut rng) * 6.0 - 3.0).round();
        let kz = (rand_u01(&mut rng) * 6.0 - 3.0).round();
        let k_mag = (kx * kx + ky * ky + kz * kz).sqrt().max(1.0);
        let amp = 4.2 * k_mag.powf(-5.0 / 6.0);
        let phase = rand_u01(&mut rng) * TAU;
        let mut ax = rand_normal(&mut rng);
        let mut ay = rand_normal(&mut rng);
        let mut az = rand_normal(&mut rng);
        let dot = (ax * kx + ay * ky + az * kz) / (k_mag * k_mag);
        ax -= dot * kx;
        ay -= dot * ky;
        az -= dot * kz;
        let an = ax.hypot(ay).hypot(az).max(1.0e-6);
        modes.push((
            kx * PI / half_ext,
            ky * PI / half_ext,
            kz * PI / half_ext,
            amp * ax / an,
            amp * ay / an,
            amp * az / an,
            phase,
        ));
    }

    let inv_r_core = 1.0 / 85.0;
    let inv_nh0 = 1.0 / 0.032;
    for _ in 0..n {
        let u = rand_u01(&mut rng) * 2.0 - 1.0;
        let phi = rand_u01(&mut rng) * TAU;
        let r = half_ext * rand_u01(&mut rng).powf(0.48);
        let s = (1.0 - u * u).max(0.0).sqrt();
        let (sin_phi, cos_phi) = phi.sin_cos();
        let x = r * s * cos_phi;
        let y = r * s * sin_phi;
        let z = r * u;

        let rc = r * inv_r_core;
        let nh = 0.032 * (1.0 + rc * rc).powf(-0.95);
        let temp = 4.5e7 * (0.45 + 0.55 * (r / (r + 120.0)));
        let ne = nh * 1.16;

        // Tangled cluster B-field scaling with n_e^0.5 + large-scale sloshing swirl.
        let b_env = (nh * inv_nh0).sqrt();
        let b_swirl = 3.8 * b_env / (r + 40.0);
        let v_swirl = 180.0 / (r + 60.0);
        let mut bx = -b_swirl * y;
        let mut by = b_swirl * x;
        let mut bz = 2.6 * b_env * (0.5 + 0.5 * (r / 180.0).cos());
        let mut vx = -v_swirl * y;
        let mut vy = v_swirl * x;
        let mut vz = 65.0 * (z / (r + 80.0));

        let mut dbx = 0.0;
        let mut dby = 0.0;
        let mut dbz = 0.0;
        let mut dvx = 0.0;
        let mut dvy = 0.0;
        let mut dvz = 0.0;
        for &(kx, ky, kz, ax, ay, az, ph) in &modes {
            let arg = kx * x + ky * y + kz * z + ph;
            let (sn, c) = arg.sin_cos();
            dbx += ax * c;
            dby += ay * c;
            dbz += az * c;
            dvx += ax * sn;
            dvy += ay * sn;
            dvz += az * sn;
        }
        bx += b_env * dbx;
        by += b_env * dby;
        bz += b_env * dbz;
        vx += 42.0 * dvx;
        vy += 42.0 * dvy;
        vz += 42.0 * dvz;

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push((0.55 * (1.0 + r / 200.0).powf(-0.4)) as f32);
        hsml_kpc.push((8.0 + 0.06 * r) as f32);
        mass_msun.push(5.0e7);
        x_hi.push(1.0e-7);
        bx_ug.push(bx as f32);
        by_ug.push(by as f32);
        bz_ug.push(bz as f32);
        ne_cm3.push(ne as f32);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "TNG-Cluster Magnetized Cool-Core ICM Halo".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.05,
            box_size_kpc: 960.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 480.0,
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
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

/// Deposit a `GasSnapshot` onto a regular 3D Cartesian MHD grid (`grid_n` power of 2, e.g. 32).
pub fn deposit_mhd_grid(
    snapshot: &GasSnapshot,
    grid_n: usize,
    half_extent_override: Option<f64>,
) -> MhdCube3D {
    let n = grid_n.next_power_of_two().clamp(16, 64);
    let total = n * n * n;

    let auto_ext = if snapshot.meta.rvir_kpc.is_finite() && snapshot.meta.rvir_kpc > 1.0 {
        snapshot.meta.rvir_kpc
    } else {
        (snapshot.meta.view_extent_kpc() * 0.5).max(20.0)
    };
    let half_extent = half_extent_override
        .filter(|v| v.is_finite() && *v > 0.5)
        .unwrap_or(auto_ext);
    let dx = (2.0 * half_extent) / (n as f64);

    struct CicGrid {
        w_sum: Vec<f64>,
        bx: Vec<f64>,
        by: Vec<f64>,
        bz: Vec<f64>,
        vx: Vec<f64>,
        vy: Vec<f64>,
        vz: Vec<f64>,
        nh: Vec<f64>,
        ne: Vec<f64>,
        temp: Vec<f64>,
    }

    impl CicGrid {
        fn zeros(total: usize) -> Self {
            Self {
                w_sum: vec![0.0_f64; total],
                bx: vec![0.0_f64; total],
                by: vec![0.0_f64; total],
                bz: vec![0.0_f64; total],
                vx: vec![0.0_f64; total],
                vy: vec![0.0_f64; total],
                vz: vec![0.0_f64; total],
                nh: vec![0.0_f64; total],
                ne: vec![0.0_f64; total],
                temp: vec![0.0_f64; total],
            }
        }
    }

    let has_b = snapshot.has_bfield();
    let [cx, cy, cz] = snapshot.effective_center_kpc();
    let inv_dx = 1.0 / dx;
    let max_coord = (n - 1) as f64 - 1.0e-6;
    let inv_half_plus_1 = 1.0 / (half_extent + 1.0);

    let n_cells = snapshot.len();
    // Strictly cap the number of parallel 3D CIC accumulators so total accumulator memory stays
    // bounded (~64 MiB max, e.g. <= 3 grids at n=64) regardless of Rayon thread count.
    const MAX_CIC_ACCUM_BYTES: usize = 64 * 1024 * 1024;
    let grid_bytes = total
        .saturating_mul(10 * std::mem::size_of::<f64>())
        .max(1);
    let max_by_mem = (MAX_CIC_ACCUM_BYTES / grid_bytes).clamp(1, 8);
    let max_chunks = rayon::current_num_threads().clamp(1, max_by_mem);
    let n_chunks = if n_cells < 8192 {
        1
    } else {
        (n_cells / 4096).clamp(1, max_chunks)
    };

    let deposit_range = |start: usize, end: usize| -> CicGrid {
        let mut g = CicGrid::zeros(total);
        for i in start..end {
            let px = (snapshot.x_kpc[i] as f64) - cx;
            let py = (snapshot.y_kpc[i] as f64) - cy;
            let pz = (snapshot.z_kpc[i] as f64) - cz;

            if !px.is_finite()
                || !py.is_finite()
                || !pz.is_finite()
                || px.abs() >= half_extent
                || py.abs() >= half_extent
                || pz.abs() >= half_extent
            {
                continue;
            }

            let gx = ((px + half_extent) * inv_dx - 0.5).clamp(0.0, max_coord);
            let gy = ((py + half_extent) * inv_dx - 0.5).clamp(0.0, max_coord);
            let gz = ((pz + half_extent) * inv_dx - 0.5).clamp(0.0, max_coord);

            let ix0 = gx.floor() as usize;
            let iy0 = gy.floor() as usize;
            let iz0 = gz.floor() as usize;
            let tx = gx - (ix0 as f64);
            let ty = gy - (iy0 as f64);
            let tz = gz - (iz0 as f64);

            let raw_nh = snapshot.nh_cm3[i] as f64;
            let raw_ne = snapshot.electron_density(i);
            let raw_t = snapshot.temp_k[i] as f64;
            let cell_nh = if raw_nh.is_finite() {
                raw_nh.max(1.0e-9)
            } else {
                1.0e-9
            };
            let cell_ne = if raw_ne.is_finite() {
                raw_ne.max(1.0e-9)
            } else {
                1.0e-9
            };
            let cell_t = if raw_t.is_finite() {
                raw_t.max(100.0)
            } else {
                100.0
            };
            let cell_vx = snapshot.vx_kms[i] as f64;
            let cell_vy = snapshot.vy_kms[i] as f64;
            let cell_vz = snapshot.vz_kms[i] as f64;

            let [cbx, cby, cbz] = if has_b {
                snapshot.b_field_ug(i)
            } else {
                // Equipartition synthetic fallback if snapshot has no magnetic field block.
                let p_th = (cell_nh / (X_HYDROGEN * MU_IONIZED)) * K_B_ERG_K * cell_t;
                let b_eq_ug = ((8.0 * PI * 0.12 * p_th).max(0.0).sqrt() * 1.0e6).clamp(0.1, 30.0);
                let r_xy = px.hypot(py);
                let (sin_phi, cos_phi) = if r_xy > 1.0e-30 {
                    let inv_r = 1.0 / r_xy;
                    (py * inv_r, px * inv_r)
                } else {
                    (0.0, 1.0)
                };
                [
                    -b_eq_ug * sin_phi * 0.9,
                    b_eq_ug * cos_phi * 0.9,
                    b_eq_ug * 0.25 * (pz * inv_half_plus_1),
                ]
            };

            let raw_mass = snapshot.mass_msun[i] as f64;
            if !raw_mass.is_finite()
                || !cell_vx.is_finite()
                || !cell_vy.is_finite()
                || !cell_vz.is_finite()
                || !cbx.is_finite()
                || !cby.is_finite()
                || !cbz.is_finite()
            {
                continue;
            }
            let m_w = raw_mass.max(1.0);
            for dz in 0..=1 {
                let wz = if dz == 0 { 1.0 - tz } else { tz };
                let iz = (iz0 + dz).min(n - 1);
                for dy in 0..=1 {
                    let wy = if dy == 0 { 1.0 - ty } else { ty };
                    let iy = (iy0 + dy).min(n - 1);
                    let base = (iz * n + iy) * n;
                    for dx_i in 0..=1 {
                        let wx = if dx_i == 0 { 1.0 - tx } else { tx };
                        let ix = (ix0 + dx_i).min(n - 1);
                        let w = m_w * wx * wy * wz;
                        let idx = base + ix;
                        g.w_sum[idx] += w;
                        g.bx[idx] += w * cbx;
                        g.by[idx] += w * cby;
                        g.bz[idx] += w * cbz;
                        g.vx[idx] += w * cell_vx;
                        g.vy[idx] += w * cell_vy;
                        g.vz[idx] += w * cell_vz;
                        g.nh[idx] += w * cell_nh;
                        g.ne[idx] += w * cell_ne;
                        g.temp[idx] += w * cell_t;
                    }
                }
            }
        }
        g
    };

    let mut src = if n_chunks <= 1 {
        deposit_range(0, n_cells)
    } else {
        let chunk_size = n_cells.div_ceil(n_chunks);
        (0..n_chunks)
            .into_par_iter()
            .map(|c| {
                let start = (c * chunk_size).min(n_cells);
                let end = (start + chunk_size).min(n_cells);
                deposit_range(start, end)
            })
            .reduce_with(|mut a, b| {
                for idx in 0..total {
                    a.w_sum[idx] += b.w_sum[idx];
                    a.bx[idx] += b.bx[idx];
                    a.by[idx] += b.by[idx];
                    a.bz[idx] += b.bz[idx];
                    a.vx[idx] += b.vx[idx];
                    a.vy[idx] += b.vy[idx];
                    a.vz[idx] += b.vz[idx];
                    a.nh[idx] += b.nh[idx];
                    a.ne[idx] += b.ne[idx];
                    a.temp[idx] += b.temp[idx];
                }
                a
            })
            .unwrap_or_else(|| CicGrid::zeros(total))
    };

    // Normalize deposited cells.
    for idx in 0..total {
        if src.w_sum[idx] > 0.0 {
            let inv = 1.0 / src.w_sum[idx];
            src.bx[idx] *= inv;
            src.by[idx] *= inv;
            src.bz[idx] *= inv;
            src.vx[idx] *= inv;
            src.vy[idx] *= inv;
            src.vz[idx] *= inv;
            src.nh[idx] *= inv;
            src.ne[idx] *= inv;
            src.temp[idx] *= inv;
        }
    }

    // Fill any sparse empty voxels via 2 passes of 6-neighbor diffusion using a single
    // preallocated double-buffer set and Rayon slab parallelism (zero per-pass clones).
    let mut dst = CicGrid::zeros(total);
    let slab = n * n;
    for _pass in 0..2 {
        dst.w_sum
            .par_chunks_mut(slab)
            .zip(dst.bx.par_chunks_mut(slab))
            .zip(dst.by.par_chunks_mut(slab))
            .zip(dst.bz.par_chunks_mut(slab))
            .zip(dst.vx.par_chunks_mut(slab))
            .zip(dst.vy.par_chunks_mut(slab))
            .zip(dst.vz.par_chunks_mut(slab))
            .zip(dst.nh.par_chunks_mut(slab))
            .zip(dst.ne.par_chunks_mut(slab))
            .zip(dst.temp.par_chunks_mut(slab))
            .enumerate()
            .for_each(
                |(iz, (((((((((dw, dbx), dby), dbz), dvx), dvy), dvz), dnh), dne), dt))| {
                    let iz_m = iz.saturating_sub(1);
                    let iz_p = (iz + 1).min(n - 1);
                    for iy in 0..n {
                        let iy_m = iy.saturating_sub(1);
                        let iy_p = (iy + 1).min(n - 1);
                        let row_local = iy * n;
                        let row_global = iz * slab + row_local;
                        for ix in 0..n {
                            let local = row_local + ix;
                            let idx = row_global + ix;
                            if src.w_sum[idx] > 0.0 {
                                dw[local] = src.w_sum[idx];
                                dbx[local] = src.bx[idx];
                                dby[local] = src.by[idx];
                                dbz[local] = src.bz[idx];
                                dvx[local] = src.vx[idx];
                                dvy[local] = src.vy[idx];
                                dvz[local] = src.vz[idx];
                                dnh[local] = src.nh[idx];
                                dne[local] = src.ne[idx];
                                dt[local] = src.temp[idx];
                                continue;
                            }
                            let mut cnt = 0.0;
                            let mut acc = [0.0; 9];
                            let neighbors = [
                                row_global + ix.saturating_sub(1),
                                row_global + (ix + 1).min(n - 1),
                                (iz * n + iy_m) * n + ix,
                                (iz * n + iy_p) * n + ix,
                                (iz_m * n + iy) * n + ix,
                                (iz_p * n + iy) * n + ix,
                            ];
                            for nidx in neighbors {
                                if src.w_sum[nidx] > 0.0 {
                                    cnt += 1.0;
                                    acc[0] += src.bx[nidx];
                                    acc[1] += src.by[nidx];
                                    acc[2] += src.bz[nidx];
                                    acc[3] += src.vx[nidx];
                                    acc[4] += src.vy[nidx];
                                    acc[5] += src.vz[nidx];
                                    acc[6] += src.nh[nidx];
                                    acc[7] += src.ne[nidx];
                                    acc[8] += src.temp[nidx];
                                }
                            }
                            if cnt > 0.0 {
                                let inv = 1.0 / cnt;
                                dw[local] = 1.0;
                                dbx[local] = acc[0] * inv;
                                dby[local] = acc[1] * inv;
                                dbz[local] = acc[2] * inv;
                                dvx[local] = acc[3] * inv;
                                dvy[local] = acc[4] * inv;
                                dvz[local] = acc[5] * inv;
                                dnh[local] = acc[6] * inv;
                                dne[local] = acc[7] * inv;
                                dt[local] = acc[8] * inv;
                            } else {
                                dw[local] = 0.0;
                                dbx[local] = src.bx[idx];
                                dby[local] = src.by[idx];
                                dbz[local] = src.bz[idx];
                                dvx[local] = src.vx[idx];
                                dvy[local] = src.vy[idx];
                                dvz[local] = src.vz[idx];
                                dnh[local] = 1.0e-5;
                                dne[local] = 1.0e-5;
                                dt[local] = 1.0e6;
                            }
                        }
                    }
                },
            );
        std::mem::swap(&mut src, &mut dst);
    }

    MhdCube3D {
        n,
        half_extent_kpc: half_extent,
        dx_kpc: dx,
        bx_ug: src.bx,
        by_ug: src.by,
        bz_ug: src.bz,
        vx_kms: src.vx,
        vy_kms: src.vy,
        vz_kms: src.vz,
        nh_cm3: src.nh,
        ne_cm3: src.ne,
        temp_k: src.temp,
    }
}

// ---------------------------------------------------------------------------
// 1. Cabral & Leedom (1993) Fast Line Integral Convolution (LIC)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicSliceResult {
    pub size: usize,
    pub axis: SliceAxis,
    pub axis_label: String,
    pub half_extent_kpc: f64,
    pub kernel_length: usize,
    /// Contrast-equalized LIC texture values strictly in `[0.0, 1.0]`, row-major (`size * size`).
    pub lic_texture: Vec<f32>,
    /// Projected $|B|$ [uG] per pixel (`size * size`).
    pub b_mag_ug: Vec<f32>,
    /// Projected plasma $\beta = 8\pi P_{\rm th} / B^2$ per pixel (`size * size`).
    pub plasma_beta: Vec<f32>,
    /// Projected Alfvén Mach number $M_A$ per pixel (`size * size`).
    pub alfven_mach: Vec<f32>,
    /// Projected current density magnitude $|\mathbf{J}|$ [$10^{-18}$ statA cm^-2] (`size * size`).
    pub current_density: Vec<f32>,
    /// Integrated Faraday Rotation Measure along LOS per pixel [rad m^-2] (`size * size`).
    pub rm_map_rad_m2: Vec<f32>,
    /// Projected in-plane $B_u$ component [uG] (`size * size`).
    pub bu_ug: Vec<f32>,
    /// Projected in-plane $B_v$ component [uG] (`size * size`).
    pub bv_ug: Vec<f32>,
    pub b_max_ug: f64,
    pub b_rms_ug: f64,
    pub beta_median: f64,
    pub ma_median: f64,
    pub rm_max_abs_rad_m2: f64,
}

/// Core 2D Cabral & Leedom (1993) LIC convolution over a 2D vector field `(vx, vy)` of size `nx x ny`.
/// Uses bi-directional RK2 streamline advection with Hanning kernel $k(s) = \frac{1}{2}(1 + \cos(\pi s/L))$
/// and percentile contrast stretching so output is strictly finite in `[0.0, 1.0]`.
pub fn compute_lic_2d(
    vx: &[f64],
    vy: &[f64],
    size: usize,
    kernel_len: usize,
    seed: u64,
) -> Vec<f32> {
    let n = size.max(8);
    let len = kernel_len.clamp(4, 40);
    let total = n * n;

    // Generate deterministic high-frequency seeded white noise in [0, 1].
    let mut rng = seed ^ 0x517C_C1B7_2722_0A95;
    let mut noise = vec![0.0_f64; total];
    for px in &mut noise {
        *px = rand_u01(&mut rng);
    }

    // Precompute normalized unit vector field for fast advection.
    let mut ux = vec![0.0_f64; total];
    let mut uy = vec![0.0_f64; total];
    for i in 0..total {
        let mag = vx[i].hypot(vy[i]);
        if mag > 1.0e-12 && mag.is_finite() {
            ux[i] = vx[i] / mag;
            uy[i] = vy[i] / mag;
        }
    }

    let sample_vec = |x: f64, y: f64| -> (f64, f64) {
        let xc = x.clamp(0.0, (n - 1) as f64);
        let yc = y.clamp(0.0, (n - 1) as f64);
        let x0 = xc.floor() as usize;
        let y0 = yc.floor() as usize;
        let x1 = (x0 + 1).min(n - 1);
        let y1 = (y0 + 1).min(n - 1);
        let tx = xc - (x0 as f64);
        let ty = yc - (y0 as f64);

        let i00 = y0 * n + x0;
        let i10 = y0 * n + x1;
        let i01 = y1 * n + x0;
        let i11 = y1 * n + x1;

        let bx = (1.0 - ty) * ((1.0 - tx) * ux[i00] + tx * ux[i10])
            + ty * ((1.0 - tx) * ux[i01] + tx * ux[i11]);
        let by = (1.0 - ty) * ((1.0 - tx) * uy[i00] + tx * uy[i10])
            + ty * ((1.0 - tx) * uy[i01] + tx * uy[i11]);
        let m = (bx * bx + by * by).sqrt();
        if m > 1.0e-10 {
            (bx / m, by / m)
        } else {
            (0.0, 0.0)
        }
    };

    let sample_noise = |x: f64, y: f64| -> f64 {
        let xc = x.clamp(0.0, (n - 1) as f64);
        let yc = y.clamp(0.0, (n - 1) as f64);
        let x0 = xc.floor() as usize;
        let y0 = yc.floor() as usize;
        let x1 = (x0 + 1).min(n - 1);
        let y1 = (y0 + 1).min(n - 1);
        let tx = xc - (x0 as f64);
        let ty = yc - (y0 as f64);
        (1.0 - ty) * ((1.0 - tx) * noise[y0 * n + x0] + tx * noise[y0 * n + x1])
            + ty * ((1.0 - tx) * noise[y1 * n + x0] + tx * noise[y1 * n + x1])
    };

    let step = 0.75_f64;
    let mut hann_weights = [0.0_f64; 41];
    let inv_len = PI / (len as f64);
    for (s, slot) in hann_weights.iter_mut().enumerate().take(len + 1).skip(1) {
        *slot = 0.5 * (1.0 + ((s as f64) * inv_len).cos());
    }

    let raw: Vec<f64> = (0..n)
        .into_par_iter()
        .flat_map_iter(|py| {
            (0..n).map(move |px| {
                let mut acc = sample_noise(px as f64, py as f64);
                let mut w_tot = 1.0_f64;

                for dir in [-1.0_f64, 1.0_f64] {
                    let mut cx = px as f64;
                    let mut cy = py as f64;
                    for &w in &hann_weights[1..=len] {
                        let (k1x, k1y) = sample_vec(cx, cy);
                        if k1x == 0.0 && k1y == 0.0 {
                            break;
                        }
                        let mx = cx + 0.5 * step * dir * k1x;
                        let my = cy + 0.5 * step * dir * k1y;
                        let (k2x, k2y) = sample_vec(mx, my);
                        let (dx, dy) = if k2x == 0.0 && k2y == 0.0 {
                            (k1x, k1y)
                        } else {
                            (k2x, k2y)
                        };
                        cx += step * dir * dx;
                        cy += step * dir * dy;
                        if cx < 0.0 || cy < 0.0 || cx > (n - 1) as f64 || cy > (n - 1) as f64 {
                            break;
                        }
                        acc += w * sample_noise(cx, cy);
                        w_tot += w;
                    }
                }
                acc / w_tot.max(1.0e-12)
            })
        })
        .collect();

    // Contrast stretch using 2nd-98th percentile to make magnetic drapery filaments crisp.
    let mut scratch = raw.clone();
    let lo_idx = (total * 2 / 100).min(total - 1);
    let hi_idx = (total * 98 / 100).min(total - 1);
    let (_, p_hi_ref, _) = scratch.select_nth_unstable_by(hi_idx, |a, b| a.total_cmp(b));
    let p_hi = *p_hi_ref;
    let p_lo = if lo_idx == hi_idx {
        p_hi
    } else {
        *scratch[..hi_idx]
            .select_nth_unstable_by(lo_idx, |a, b| a.total_cmp(b))
            .1
    };
    let span = (p_hi - p_lo).max(1.0e-6);

    raw.into_iter()
        .map(|v| {
            let t = ((v - p_lo) / span).clamp(0.0, 1.0);
            // Gentle S-curve contrast boost.
            let s = t * t * (3.0 - 2.0 * t);
            (0.65 * s + 0.35 * t).clamp(0.0, 1.0) as f32
        })
        .collect()
}

/// Generate a 2D projected / sliced LIC drapery map and matched scalar overlays from a 3D MHD cube.
pub fn compute_mhd_lic_slice(
    cube: &MhdCube3D,
    j_mag_3d: &[f64],
    axis: SliceAxis,
    slice_depth_frac: f64,
    size: usize,
    kernel_len: usize,
) -> LicSliceResult {
    let n_out = size.clamp(48, 256);
    let total = n_out * n_out;
    let nf = cube.n as f64;
    let depth_frac = slice_depth_frac.clamp(-1.0, 1.0);

    // Map (u, v) in [0, n_out) to 3D projection slab centered at depth_frac (thickness = 25% of cube for rich filaments).
    let slab_half_cells = ((cube.n as f64) * 0.14).max(1.5);
    let center_w = ((depth_frac + 1.0) * 0.5 * (nf - 1.0)).clamp(0.0, nf - 1.0);
    let w_start = (center_w - slab_half_cells).floor().max(0.0) as usize;
    let w_end = (center_w + slab_half_cells)
        .ceil()
        .min(nf - 1.0) as usize;

    let dl_pc = cube.dx_kpc * KPC_TO_PC;
    let rm_dl = RM_PREFACTOR * dl_pc;

    // Precompute full-depth LOS Faraday Rotation Measure once per coarse (iu, iv) grid column
    // (cube.n^2 columns instead of n_out^2, eliminating up to 64x redundant LOS integrations).
    let cn = cube.n;
    let mut rm_coarse = vec![0.0_f64; cn * cn];
    for iv in 0..cn {
        for iu in 0..cn {
            let mut rm_los = 0.0;
            for iw in 0..cn {
                let (ix, iy, iz) = match axis {
                    SliceAxis::Z => (iu, iv, iw),
                    SliceAxis::Y => (iu, iw, iv),
                    SliceAxis::X => (iw, iu, iv),
                };
                let idx = cube.idx(ix, iy, iz);
                let b_par = match axis {
                    SliceAxis::Z => cube.bz_ug[idx],
                    SliceAxis::Y => cube.by_ug[idx],
                    SliceAxis::X => cube.bx_ug[idx],
                };
                rm_los += cube.ne_cm3[idx] * b_par * rm_dl;
            }
            rm_coarse[iv * cn + iu] = rm_los;
        }
    }

    let inv_n_out_scale = (nf - 1.0) / (n_out as f64);
    let mut bu_f64 = vec![0.0_f64; total];
    let mut bv_f64 = vec![0.0_f64; total];
    let mut b_mag_ug = vec![0.0_f32; total];
    let mut plasma_beta = vec![0.0_f32; total];
    let mut alfven_mach = vec![0.0_f32; total];
    let mut current_density = vec![0.0_f32; total];
    let mut rm_map_rad_m2 = vec![0.0_f32; total];

    bu_f64
        .par_chunks_mut(n_out)
        .zip(bv_f64.par_chunks_mut(n_out))
        .zip(b_mag_ug.par_chunks_mut(n_out))
        .zip(plasma_beta.par_chunks_mut(n_out))
        .zip(alfven_mach.par_chunks_mut(n_out))
        .zip(current_density.par_chunks_mut(n_out))
        .zip(rm_map_rad_m2.par_chunks_mut(n_out))
        .enumerate()
        .for_each(
            |(py, ((((((row_bu, row_bv), row_bmag), row_beta), row_ma), row_j), row_rm))| {
                let v_coord = ((py as f64) + 0.5) * inv_n_out_scale;
                let iv0 = v_coord.floor() as usize;
                let iv1 = (iv0 + 1).min(cn - 1);
                let tv = v_coord - (iv0 as f64);
                let one_m_tv = 1.0 - tv;
                let rm_row_off = iv0 * cn;

                for px in 0..n_out {
                    let u_coord = ((px as f64) + 0.5) * inv_n_out_scale;
                    let iu0 = u_coord.floor() as usize;
                    let iu1 = (iu0 + 1).min(cn - 1);
                    let tu = u_coord - (iu0 as f64);
                    let one_m_tu = 1.0 - tu;

                    let corners = [
                        (iu0, iv0, one_m_tu * one_m_tv),
                        (iu1, iv0, tu * one_m_tv),
                        (iu0, iv1, one_m_tu * tv),
                        (iu1, iv1, tu * tv),
                    ];

                    let mut bu_acc = 0.0;
                    let mut bv_acc = 0.0;
                    let mut b2_acc = 0.0;
                    let mut beta_acc = 0.0;
                    let mut ma_acc = 0.0;
                    let mut j_acc = 0.0;
                    let mut w_acc = 0.0;

                    // Slab-averaged fields weighted by local |B| + mass proxy.
                    for iw in w_start..=w_end {
                        for &(iu, iv, w_bilin) in &corners {
                            let (ix, iy, iz) = match axis {
                                SliceAxis::Z => (iu, iv, iw),
                                SliceAxis::Y => (iu, iw, iv),
                                SliceAxis::X => (iw, iu, iv),
                            };
                            let idx = cube.idx(ix, iy, iz);
                            let bx_v = cube.bx_ug[idx];
                            let by_v = cube.by_ug[idx];
                            let bz_v = cube.bz_ug[idx];
                            let (bu, bv) = match axis {
                                SliceAxis::Z => (bx_v, by_v),
                                SliceAxis::Y => (bx_v, bz_v),
                                SliceAxis::X => (by_v, bz_v),
                            };
                            let b2 = bx_v * bx_v + by_v * by_v + bz_v * bz_v;
                            let wt = w_bilin * (0.2 + b2.sqrt());
                            bu_acc += wt * bu;
                            bv_acc += wt * bv;
                            b2_acc += wt * b2;
                            beta_acc += wt * cube.plasma_beta(idx);
                            ma_acc += wt * cube.alfven_mach(idx);
                            j_acc += wt * j_mag_3d[idx];
                            w_acc += wt;
                        }
                    }

                    let inv_w = 1.0 / w_acc.max(1.0e-12);
                    row_bu[px] = bu_acc * inv_w;
                    row_bv[px] = bv_acc * inv_w;
                    row_bmag[px] = (b2_acc * inv_w).sqrt() as f32;
                    row_beta[px] = (beta_acc * inv_w) as f32;
                    row_ma[px] = (ma_acc * inv_w) as f32;
                    row_j[px] = (j_acc * inv_w) as f32;
                    row_rm[px] = rm_coarse[rm_row_off + iu0] as f32;
                }
            },
        );

    let lic_texture = compute_lic_2d(&bu_f64, &bv_f64, n_out, kernel_len, 0x44A1_1C5E_ED01);

    let b_max_ug = b_mag_ug
        .iter()
        .copied()
        .fold(0.0_f32, f32::max) as f64;
    let b_rms_ug = (b_mag_ug.iter().map(|&v| {
        let vf = v as f64;
        vf * vf
    }).sum::<f64>()
        / (total as f64))
        .sqrt();
    let rm_max_abs_rad_m2 = rm_map_rad_m2
        .iter()
        .map(|&v| (v as f64).abs())
        .fold(0.0_f64, f64::max);

    let mut beta_scratch: Vec<f64> = plasma_beta.iter().map(|&v| v as f64).collect();
    let beta_median = *beta_scratch
        .select_nth_unstable_by(total / 2, |a, b| a.total_cmp(b))
        .1;

    let mut ma_scratch: Vec<f64> = alfven_mach.iter().map(|&v| v as f64).collect();
    let ma_median = *ma_scratch
        .select_nth_unstable_by(total / 2, |a, b| a.total_cmp(b))
        .1;

    LicSliceResult {
        size: n_out,
        axis,
        axis_label: axis.plane_label().to_string(),
        half_extent_kpc: cube.half_extent_kpc,
        kernel_length: kernel_len.clamp(4, 40),
        lic_texture,
        b_mag_ug,
        plasma_beta,
        alfven_mach,
        current_density,
        rm_map_rad_m2,
        bu_ug: bu_f64.into_iter().map(|v| v as f32).collect(),
        bv_ug: bv_f64.into_iter().map(|v| v as f32).collect(),
        b_max_ug,
        b_rms_ug,
        beta_median,
        ma_median,
        rm_max_abs_rad_m2,
    }
}

// ---------------------------------------------------------------------------
// 2. 3D RK4 Magnetic Streamlines & Curvature Diagnostics
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamlineVertex {
    pub x_kpc: f32,
    pub y_kpc: f32,
    pub z_kpc: f32,
    pub b_mag_ug: f32,
    pub plasma_beta: f32,
    pub alfven_mach: f32,
    /// Local magnetic field-line curvature $\kappa_B = |(\hat{\mathbf{b}}\cdot\nabla)\hat{\mathbf{b}}|$ [kpc^-1].
    pub curvature_kpc_inv: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MagneticStreamline {
    pub id: usize,
    pub vertices: Vec<StreamlineVertex>,
    pub mean_b_ug: f64,
    pub mean_curvature_kpc_inv: f64,
    pub length_kpc: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamlinesResult {
    pub streamlines: Vec<MagneticStreamline>,
    pub mean_curvature_kpc_inv: f64,
    pub mean_helicity: f64,
    pub rms_current_density: f64,
    pub half_extent_kpc: f64,
}

/// Trace a single bi-directional 3D RK4 streamline through an arbitrary vector field closure `field_fn`.
pub fn trace_rk4_streamline_fn<F>(
    seed: [f64; 3],
    step_kpc: f64,
    max_steps_per_dir: usize,
    half_extent_kpc: f64,
    field_fn: F,
) -> Vec<[f64; 3]>
where
    F: Fn([f64; 3]) -> [f64; 3],
{
    let unit = |v: [f64; 3]| -> Option<[f64; 3]> {
        let m = v[0].hypot(v[1]).hypot(v[2]);
        if m > 1.0e-12 && m.is_finite() {
            let inv_m = 1.0 / m;
            Some([v[0] * inv_m, v[1] * inv_m, v[2] * inv_m])
        } else {
            None
        }
    };

    let bound = half_extent_kpc * 0.98;
    let integrate_dir = |dir: f64| -> Vec<[f64; 3]> {
        let mut pts = Vec::with_capacity(max_steps_per_dir);
        let mut p = seed;
        let h = step_kpc * dir;
        let half_h = 0.5 * h;
        let h_over_6 = h * (1.0 / 6.0);
        for _ in 0..max_steps_per_dir {
            let Some(k1) = unit(field_fn(p)) else { break };
            let p2 = [
                p[0] + half_h * k1[0],
                p[1] + half_h * k1[1],
                p[2] + half_h * k1[2],
            ];
            let Some(k2) = unit(field_fn(p2)) else { break };
            let p3 = [
                p[0] + half_h * k2[0],
                p[1] + half_h * k2[1],
                p[2] + half_h * k2[2],
            ];
            let Some(k3) = unit(field_fn(p3)) else { break };
            let p4 = [p[0] + h * k3[0], p[1] + h * k3[1], p[2] + h * k3[2]];
            let Some(k4) = unit(field_fn(p4)) else { break };

            let next = [
                p[0] + h_over_6 * (k1[0] + 2.0 * k2[0] + 2.0 * k3[0] + k4[0]),
                p[1] + h_over_6 * (k1[1] + 2.0 * k2[1] + 2.0 * k3[1] + k4[1]),
                p[2] + h_over_6 * (k1[2] + 2.0 * k2[2] + 2.0 * k3[2] + k4[2]),
            ];
            if next[0].abs() > bound || next[1].abs() > bound || next[2].abs() > bound {
                break;
            }
            pts.push(next);
            p = next;
        }
        pts
    };

    let mut back = integrate_dir(-1.0);
    back.reverse();
    let fwd = integrate_dir(1.0);

    let mut all = Vec::with_capacity(back.len() + 1 + fwd.len());
    all.extend(back);
    all.push(seed);
    all.extend(fwd);
    all
}

/// Trace `num_lines` 3D RK4 magnetic field lines using $|B|$-weighted deterministic importance seeding.
pub fn trace_3d_streamlines(
    cube: &MhdCube3D,
    j_mag_3d: &[f64],
    helicity_3d: &[f64],
    num_lines: usize,
    custom_seeds: Option<&[[f64; 3]]>,
) -> StreamlinesResult {
    let n_lines = num_lines.clamp(6, 96);
    let step_kpc = cube.dx_kpc * 0.55;
    let max_steps = 40;

    let seeds: Vec<[f64; 3]> = if let Some(cs) = custom_seeds.filter(|s| !s.is_empty()) {
        cs.to_vec()
    } else {
        // Importance-sample high-|B| cells deterministically.
        let mut candidates: Vec<(f64, usize, usize, usize)> = Vec::new();
        let stride = (cube.n / 8).max(1);
        for iz in (2..cube.n - 2).step_by(stride) {
            for iy in (2..cube.n - 2).step_by(stride) {
                for ix in (2..cube.n - 2).step_by(stride) {
                    let idx = cube.idx(ix, iy, iz);
                    let b = cube.bx_ug[idx]
                        .hypot(cube.by_ug[idx])
                        .hypot(cube.bz_ug[idx]);
                    if b > 0.05 {
                        candidates.push((b, ix, iy, iz));
                    }
                }
            }
        }
        candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut rng = 0x57EA_311E_44A0_0001_u64;
        let top_k = candidates.len().min((n_lines * 5).max(32));
        let mut chosen = Vec::with_capacity(n_lines);
        for i in 0..n_lines {
            if top_k > 0 {
                let pick = (i * 7 + (splitmix64(&mut rng) as usize % 3)) % top_k;
                let (_, ix, iy, iz) = candidates[pick];
                let jitter = |r: &mut u64| (rand_u01(r) - 0.5) * cube.dx_kpc;
                chosen.push([
                    cube.coord_kpc(ix) + jitter(&mut rng),
                    cube.coord_kpc(iy) + jitter(&mut rng),
                    cube.coord_kpc(iz) + jitter(&mut rng),
                ]);
            }
        }
        chosen
    };

    let streamlines: Vec<MagneticStreamline> = seeds
        .par_iter()
        .enumerate()
        .filter_map(|(id, &seed)| {
            let pts = trace_rk4_streamline_fn(
                seed,
                step_kpc,
                max_steps,
                cube.half_extent_kpc,
                |p| cube.sample_b_trilinear(p),
            );
            if pts.len() < 4 {
                return None;
            }
            let mut verts = Vec::with_capacity(pts.len());
            let mut b_sum = 0.0;
            let mut k_sum = 0.0;
            let mut len_kpc = 0.0;

            for i in 0..pts.len() {
                let p = pts[i];
                let b = cube.sample_b_trilinear(p);
                let bmag = b[0].hypot(b[1]).hypot(b[2]);
                let (beta, ma, _, _) = cube.sample_scalars_nearest(p);

                // Discrete Frenet-Serret curvature kappa = |db_hat / ds|.
                let curvature = if i > 0 && i + 1 < pts.len() {
                    let prev = pts[i - 1];
                    let next = pts[i + 1];
                    let t1 = [p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]];
                    let t2 = [next[0] - p[0], next[1] - p[1], next[2] - p[2]];
                    let l1 = t1[0].hypot(t1[1]).hypot(t1[2]).max(1.0e-9);
                    let l2 = t2[0].hypot(t2[1]).hypot(t2[2]).max(1.0e-9);
                    let dt = [
                        t2[0] / l2 - t1[0] / l1,
                        t2[1] / l2 - t1[1] / l1,
                        t2[2] / l2 - t1[2] / l1,
                    ];
                    dt[0].hypot(dt[1]).hypot(dt[2]) / (0.5 * (l1 + l2))
                } else {
                    0.0
                };

                if i > 0 {
                    let prev = pts[i - 1];
                    len_kpc += (p[0] - prev[0])
                        .hypot(p[1] - prev[1])
                        .hypot(p[2] - prev[2]);
                }

                b_sum += bmag;
                k_sum += curvature;
                verts.push(StreamlineVertex {
                    x_kpc: p[0] as f32,
                    y_kpc: p[1] as f32,
                    z_kpc: p[2] as f32,
                    b_mag_ug: bmag as f32,
                    plasma_beta: beta as f32,
                    alfven_mach: ma as f32,
                    curvature_kpc_inv: curvature as f32,
                });
            }

            let nf = verts.len() as f64;
            Some(MagneticStreamline {
                id,
                vertices: verts,
                mean_b_ug: b_sum / nf,
                mean_curvature_kpc_inv: k_sum / nf,
                length_kpc: len_kpc,
            })
        })
        .collect();

    let mean_curvature_kpc_inv = if streamlines.is_empty() {
        0.0
    } else {
        streamlines
            .iter()
            .map(|s| s.mean_curvature_kpc_inv)
            .sum::<f64>()
            / (streamlines.len() as f64)
    };
    let mean_helicity = if helicity_3d.is_empty() {
        0.0
    } else {
        helicity_3d.iter().sum::<f64>() / (helicity_3d.len() as f64)
    };
    let rms_current_density = if j_mag_3d.is_empty() {
        0.0
    } else {
        (j_mag_3d.iter().map(|v| v * v).sum::<f64>() / (j_mag_3d.len() as f64)).sqrt()
    };

    StreamlinesResult {
        streamlines,
        mean_curvature_kpc_inv,
        mean_helicity,
        rms_current_density,
        half_extent_kpc: cube.half_extent_kpc,
    }
}

// ---------------------------------------------------------------------------
// 3. Pure-Rust 3D Radix-2 FFT, MHD Turbulence E_K(k) / E_B(k) & Helmholtz–Hodge
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default)]
struct C64 {
    re: f64,
    im: f64,
}

impl C64 {
    #[inline]
    const fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }

    #[inline]
    fn norm_sq(self) -> f64 {
        self.re * self.re + self.im * self.im
    }

    #[inline]
    fn norm(self) -> f64 {
        self.re.hypot(self.im)
    }

    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.re + o.re, self.im + o.im)
    }

    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.re - o.re, self.im - o.im)
    }

    #[inline]
    fn mul(self, o: Self) -> Self {
        Self::new(
            self.re * o.re - self.im * o.im,
            self.re * o.im + self.im * o.re,
        )
    }

    #[inline]
    fn scale(self, s: f64) -> Self {
        Self::new(self.re * s, self.im * s)
    }
}

/// Cached 1D radix-2 FFT plan (bit-reversal table + exact per-stage twiddle factors).
struct FftPlan1D {
    n: usize,
    bit_rev: Vec<usize>,
    twiddles_fwd: Vec<C64>,
    twiddles_inv: Vec<C64>,
}

impl FftPlan1D {
    fn new(n: usize) -> Self {
        assert!(
            n.is_power_of_two(),
            "FftPlan1D requires power-of-two length, got {n}"
        );
        let mut bit_rev = vec![0usize; n];
        let mut j = 0usize;
        for slot in bit_rev.iter_mut().skip(1) {
            let mut bit = n >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            *slot = j;
        }

        let mut twiddles_fwd = vec![C64::default(); n.saturating_sub(1)];
        let mut twiddles_inv = vec![C64::default(); n.saturating_sub(1)];
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let offset = half - 1;
            let step = TAU / (len as f64);
            for k in 0..half {
                let (s, c) = (step * (k as f64)).sin_cos();
                twiddles_fwd[offset + k] = C64::new(c, -s);
                twiddles_inv[offset + k] = C64::new(c, s);
            }
            len <<= 1;
        }

        Self {
            n,
            bit_rev,
            twiddles_fwd,
            twiddles_inv,
        }
    }

    #[inline]
    fn fft_in_place(&self, buf: &mut [C64], inverse: bool) {
        let n = self.n;
        debug_assert_eq!(buf.len(), n);
        if n <= 1 {
            return;
        }

        for (i, &j) in self.bit_rev.iter().enumerate() {
            if i < j {
                buf.swap(i, j);
            }
        }

        let twiddles = if inverse {
            &self.twiddles_inv
        } else {
            &self.twiddles_fwd
        };

        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let stage_tw = &twiddles[half - 1..half - 1 + half];
            for chunk in buf.chunks_exact_mut(len) {
                let (lo, hi) = chunk.split_at_mut(half);
                for k in 0..half {
                    let u = lo[k];
                    let v = hi[k].mul(stage_tw[k]);
                    lo[k] = u.add(v);
                    hi[k] = u.sub(v);
                }
            }
            len <<= 1;
        }

        if inverse {
            let inv_n = 1.0 / (n as f64);
            for x in buf.iter_mut() {
                x.re *= inv_n;
                x.im *= inv_n;
            }
        }
    }
}

const MAX_FFT_PLAN_CACHE_ENTRIES: usize = 64;

fn get_or_build_fft_plan(n: usize) -> Arc<FftPlan1D> {
    static PLAN_CACHE: OnceLock<Mutex<HashMap<usize, Arc<FftPlan1D>>>> = OnceLock::new();
    let cache = PLAN_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(p) = guard.get(&n) {
            return Arc::clone(p);
        }
    }
    let built = Arc::new(FftPlan1D::new(n));
    if let Ok(mut guard) = cache.lock() {
        if !guard.contains_key(&n) && guard.len() >= MAX_FFT_PLAN_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(n, Arc::clone(&built));
    }
    built
}

/// In-place iterative radix-2 Cooley–Tukey 1D FFT (`n` must be power of 2).
#[cfg(test)]
fn fft_1d(buf: &mut [C64], inverse: bool) {
    let n = buf.len();
    if n <= 1 || !n.is_power_of_two() {
        return;
    }
    let plan = get_or_build_fft_plan(n);
    plan.fft_in_place(buf, inverse);
}

const FFT_TRANSPOSE_TILE: usize = 16;

/// Parallel 3D forward FFT of a complex `n^3` grid (`n` power of 2), returning the result
/// in Z-contiguous transposed layout `z_buf[(iy * n + ix) * n + iz]` so X, Y, and Z passes
/// all execute in parallel across Rayon workers with zero lock contention.
fn fft_3d_complex_to_zbuf(mut grid: Vec<C64>, n: usize) -> Vec<C64> {
    let n2 = n * n;
    let total = n * n2;
    debug_assert_eq!(grid.len(), total);
    let plan = get_or_build_fft_plan(n);

    // 1. X-axis FFTs (contiguous rows, parallel).
    grid.par_chunks_mut(n)
        .for_each(|row| plan.fft_in_place(row, false));

    // 2. Y-axis FFTs (independent Z-slabs, parallel with per-worker line scratch).
    grid.par_chunks_mut(n2)
        .for_each_init(|| vec![C64::default(); n], |line, slab| {
            for ix in 0..n {
                for iy in 0..n {
                    line[iy] = slab[iy * n + ix];
                }
                plan.fft_in_place(line, false);
                for iy in 0..n {
                    slab[iy * n + ix] = line[iy];
                }
            }
        });

    // 3. Z-axis FFTs (parallel by iy slab, using 16x16 blocked transpose to avoid power-of-two conflict misses).
    let mut z_buf = vec![C64::default(); total];
    z_buf
        .par_chunks_mut(n2)
        .enumerate()
        .for_each(|(iy, y_slab)| {
            let iy_off = iy * n;
            let mut tile = [[C64::default(); FFT_TRANSPOSE_TILE]; FFT_TRANSPOSE_TILE];
            for iz0 in (0..n).step_by(FFT_TRANSPOSE_TILE) {
                let h = (n - iz0).min(FFT_TRANSPOSE_TILE);
                for ix0 in (0..n).step_by(FFT_TRANSPOSE_TILE) {
                    let w = (n - ix0).min(FFT_TRANSPOSE_TILE);
                    for dz in 0..h {
                        let src = &grid[(iz0 + dz) * n2 + iy_off + ix0..];
                        tile[dz][..w].copy_from_slice(&src[..w]);
                    }
                    for dx in 0..w {
                        let dst = &mut y_slab[(ix0 + dx) * n + iz0..];
                        for dz in 0..h {
                            dst[dz] = tile[dz][dx];
                        }
                    }
                }
            }
            for ix in 0..n {
                plan.fft_in_place(&mut y_slab[ix * n..(ix + 1) * n], false);
            }
        });

    z_buf
}

/// Pure-Rust 3D forward FFT of a real `n^3` field (`n` power of 2), parallelized across X, Y, and Z.
fn fft_3d_real(data: &[f64], n: usize) -> Vec<C64> {
    let Some(total) = n.checked_mul(n).and_then(|n2| n2.checked_mul(n)) else {
        return Vec::new();
    };
    if n == 0 || !n.is_power_of_two() || data.len() != total {
        return Vec::new();
    }
    let n2 = n * n;
    let grid: Vec<C64> = data.par_iter().map(|&v| C64::new(v, 0.0)).collect();

    let z_buf = fft_3d_complex_to_zbuf(grid, n);

    let tile_z = FFT_TRANSPOSE_TILE.min(n);
    let mut out = vec![C64::default(); total];
    out.par_chunks_mut(tile_z * n2)
        .enumerate()
        .for_each(|(blk, out_chunk)| {
            let iz0 = blk * tile_z;
            let actual_tz = out_chunk.len() / n2;
            let mut tile = [[C64::default(); FFT_TRANSPOSE_TILE]; FFT_TRANSPOSE_TILE];
            for iy in 0..n {
                let row_off = iy * n;
                for ix0 in (0..n).step_by(FFT_TRANSPOSE_TILE) {
                    let w = (n - ix0).min(FFT_TRANSPOSE_TILE);
                    for dx in 0..w {
                        let src = &z_buf[(iy * n + ix0 + dx) * n + iz0..];
                        tile[dx][..actual_tz].copy_from_slice(&src[..actual_tz]);
                    }
                    for dz in 0..actual_tz {
                        let dst = &mut out_chunk[dz * n2 + row_off + ix0..];
                        for dx in 0..w {
                            dst[dx] = tile[dx][dz];
                        }
                    }
                }
            }
        });
    out
}

/// Exact paired 3D forward FFT of two real `n^3` fields `(a, b)` via a single complex 3D FFT
/// $c(\mathbf{r}) = a(\mathbf{r}) + i\,s\,b(\mathbf{r})$ and Hermitian-symmetry unpacking:
/// $A(\mathbf{k}) = \frac{1}{2}(C(\mathbf{k}) + C^*(-\mathbf{k}))$,
/// $B(\mathbf{k}) = -\frac{i}{2s}(C(\mathbf{k}) - C^*(-\mathbf{k}))$.
/// Rescaling `b` by `s = max_abs(a) / max_abs(b)` prevents $O(\varepsilon |F(b)|)$ cancellation
/// leakage between fields of disparate magnitudes, and all-zero fields short-circuit cleanly.
fn fft_3d_real_pair(a: &[f64], b: &[f64], n: usize) -> (Vec<C64>, Vec<C64>) {
    let Some(total) = n.checked_mul(n).and_then(|n2| n2.checked_mul(n)) else {
        return (Vec::new(), Vec::new());
    };
    if n == 0 || !n.is_power_of_two() || a.len() != total || b.len() != total {
        return (Vec::new(), Vec::new());
    }
    let n2 = n * n;

    let ((max_a, nonfinite_a), (max_b, nonfinite_b)) = rayon::join(
        || {
            a.par_iter()
                .fold(
                    || (0.0_f64, false),
                    |(m, nf), &v| {
                        if v.is_finite() {
                            (m.max(v.abs()), nf)
                        } else {
                            (m, true)
                        }
                    },
                )
                .reduce(|| (0.0_f64, false), |(m1, nf1), (m2, nf2)| (m1.max(m2), nf1 || nf2))
        },
        || {
            b.par_iter()
                .fold(
                    || (0.0_f64, false),
                    |(m, nf), &v| {
                        if v.is_finite() {
                            (m.max(v.abs()), nf)
                        } else {
                            (m, true)
                        }
                    },
                )
                .reduce(|| (0.0_f64, false), |(m1, nf1), (m2, nf2)| (m1.max(m2), nf1 || nf2))
        },
    );

    // If either field has non-finite values, transform independently so NaN/Inf never cross-contaminates.
    if nonfinite_a || nonfinite_b {
        return rayon::join(|| fft_3d_real(a, n), || fft_3d_real(b, n));
    }

    // Short-circuit when either (or both) fields are identically zero to avoid any FP leakage.
    if max_a == 0.0 && max_b == 0.0 {
        return (vec![C64::default(); total], vec![C64::default(); total]);
    }
    if max_a == 0.0 {
        return (vec![C64::default(); total], fft_3d_real(b, n));
    }
    if max_b == 0.0 {
        return (fft_3d_real(a, n), vec![C64::default(); total]);
    }

    let scale = max_a / max_b;
    let half_inv_scale = 0.5 * (max_b / max_a);
    if !scale.is_finite() || scale == 0.0 || !half_inv_scale.is_finite() || half_inv_scale == 0.0 {
        return rayon::join(|| fft_3d_real(a, n), || fft_3d_real(b, n));
    }

    let grid: Vec<C64> = a
        .par_iter()
        .zip(b.par_iter())
        .map(|(&ra, &rb)| C64::new(ra, rb * scale))
        .collect();
    let z_buf = fft_3d_complex_to_zbuf(grid, n);

    let mask = n - 1;
    let tile_z = FFT_TRANSPOSE_TILE.min(n);
    let mut fa = vec![C64::default(); total];
    let mut fb = vec![C64::default(); total];
    fa.par_chunks_mut(tile_z * n2)
        .zip(fb.par_chunks_mut(tile_z * n2))
        .enumerate()
        .for_each(|(blk, (fa_chunk, fb_chunk))| {
            let iz0 = blk * tile_z;
            let actual_tz = fa_chunk.len() / n2;
            let mut tile_p = [[C64::default(); FFT_TRANSPOSE_TILE]; FFT_TRANSPOSE_TILE];
            let mut tile_m = [[C64::default(); FFT_TRANSPOSE_TILE]; FFT_TRANSPOSE_TILE];
            for iy in 0..n {
                let my = (n - iy) & mask;
                let row_off = iy * n;
                for ix0 in (0..n).step_by(FFT_TRANSPOSE_TILE) {
                    let w = (n - ix0).min(FFT_TRANSPOSE_TILE);
                    for dx in 0..w {
                        let ix = ix0 + dx;
                        let mx = (n - ix) & mask;
                        let src_p = &z_buf[(iy * n + ix) * n + iz0..];
                        tile_p[dx][..actual_tz].copy_from_slice(&src_p[..actual_tz]);
                        let src_m_base = (my * n + mx) * n;
                        for (dz, slot) in tile_m[dx].iter_mut().enumerate().take(actual_tz) {
                            let mz = (n - (iz0 + dz)) & mask;
                            *slot = z_buf[src_m_base + mz];
                        }
                    }
                    for dz in 0..actual_tz {
                        let fa_dst = &mut fa_chunk[dz * n2 + row_off + ix0..];
                        let fb_dst = &mut fb_chunk[dz * n2 + row_off + ix0..];
                        for dx in 0..w {
                            let cp = tile_p[dx][dz];
                            let cm = tile_m[dx][dz];
                            fa_dst[dx] = C64::new(0.5 * (cp.re + cm.re), 0.5 * (cp.im - cm.im));
                            fb_dst[dx] = C64::new(
                                half_inv_scale * (cp.im + cm.im),
                                half_inv_scale * (cm.re - cp.re),
                            );
                        }
                    }
                }
            }
        });
    (fa, fb)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TurbulenceSpectrumBin {
    pub k_kpc_inv: f64,
    pub k_index: usize,
    pub e_k: f64,
    pub e_k_sol: f64,
    pub e_k_comp: f64,
    pub e_b: f64,
    pub kolmogorov_ref: f64,
    pub burgers_ref: f64,
    pub mode_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialMhdBin {
    pub r_kpc: f64,
    pub b_rms_ug: f64,
    pub u_b_erg_cm3: f64,
    pub u_th_erg_cm3: f64,
    pub u_k_erg_cm3: f64,
    pub plasma_beta: f64,
    pub alfven_mach: f64,
    pub eb_ek_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TurbulenceResult {
    pub grid_n: usize,
    pub box_size_kpc: f64,
    pub bins: Vec<TurbulenceSpectrumBin>,
    pub radial_profile: Vec<RadialMhdBin>,
    /// Solenoidal kinetic energy fraction $E_{K,\rm sol} / (E_{K,\rm sol} + E_{K,\rm comp})$ (excluding $k=0$).
    pub solenoidal_fraction: f64,
    /// Compressive kinetic energy fraction $E_{K,\rm comp} / (E_{K,\rm sol} + E_{K,\rm comp})$.
    pub compressive_fraction: f64,
    /// Total magnetic energy per unit volume proxy $\frac{1}{N^3}\sum \frac{1}{2}|B|^2$ [uG^2] (real-space).
    pub total_eb_real: f64,
    /// Total magnetic energy summed over all k-modes (Fourier-space Parseval check).
    pub total_eb_spectral: f64,
    /// Physical dynamo amplification ratio $E_B / E_K = \langle B^2/(8\pi) \rangle / \langle \frac{1}{2}\rho v^2 \rangle$.
    pub eb_ek_ratio: f64,
    /// Fitted inertial-range power-law slope of $E_K(k) \propto k^{\alpha_K}$.
    pub slope_ek: f64,
    /// Fitted inertial-range power-law slope of $E_B(k) \propto k^{\alpha_B}$.
    pub slope_eb: f64,
    /// Global RMS magnetic field [uG].
    pub b_rms_ug: f64,
    /// Volume-averaged plasma beta.
    pub mean_beta: f64,
    /// Volume-averaged Alfvén Mach number $M_A$.
    pub mean_alfven_mach: f64,
    /// Volume-averaged sonic Mach number $M_s$.
    pub mean_sonic_mach: f64,
}

/// Helmholtz–Hodge decomposition of a 3D vector field `(vx, vy, vz)` on an `n^3` grid.
/// Returns `(solenoidal_fraction, compressive_fraction, total_sol_energy, total_comp_energy)`
/// excluding the $k = 0$ DC bulk-flow mode.
pub fn helmholtz_hodge_fractions(
    vx: &[f64],
    vy: &[f64],
    vz: &[f64],
    n: usize,
) -> (f64, f64, f64, f64) {
    let Some(total) = n.checked_mul(n).and_then(|n2| n2.checked_mul(n)) else {
        return (0.0, 0.0, 0.0, 0.0);
    };
    if n == 0
        || !n.is_power_of_two()
        || vx.len() != total
        || vy.len() != total
        || vz.len() != total
    {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let ((fvx, fvy), fvz) = rayon::join(|| fft_3d_real_pair(vx, vy, n), || fft_3d_real(vz, n));
    let inv_n6 = 1.0 / ((n * n * n) as f64).powi(2);

    let mut e_sol = 0.0_f64;
    let mut e_comp = 0.0_f64;

    let half_n = (n / 2) as isize;
    for iz in 0..n {
        let kz = if (iz as isize) <= half_n {
            iz as f64
        } else {
            (iz as isize - n as isize) as f64
        };
        for iy in 0..n {
            let ky = if (iy as isize) <= half_n {
                iy as f64
            } else {
                (iy as isize - n as isize) as f64
            };
            for ix in 0..n {
                let kx = if (ix as isize) <= half_n {
                    ix as f64
                } else {
                    (ix as isize - n as isize) as f64
                };
                let k2 = kx * kx + ky * ky + kz * kz;
                if k2 == 0.0 {
                    continue;
                }
                let idx = (iz * n + iy) * n + ix;
                let fx = fvx[idx];
                let fy = fvy[idx];
                let fz = fvz[idx];

                // Compressive component: k_hat (k_hat . v_tilde)
                let dot_re = (kx * fx.re + ky * fy.re + kz * fz.re) / k2;
                let dot_im = (kx * fx.im + ky * fy.im + kz * fz.im) / k2;

                let cx = C64::new(kx * dot_re, kx * dot_im);
                let cy = C64::new(ky * dot_re, ky * dot_im);
                let cz = C64::new(kz * dot_re, kz * dot_im);

                let sx = fx.sub(cx);
                let sy = fy.sub(cy);
                let sz = fz.sub(cz);

                e_comp += 0.5 * (cx.norm_sq() + cy.norm_sq() + cz.norm_sq()) * inv_n6;
                e_sol += 0.5 * (sx.norm_sq() + sy.norm_sq() + sz.norm_sq()) * inv_n6;
            }
        }
    }

    let tot = (e_sol + e_comp).max(1.0e-30);
    (e_sol / tot, e_comp / tot, e_sol, e_comp)
}

/// Fit power-law slope $d\ln E / d\ln k$ over inertial range `k_index in 2..=k_max_fit`.
fn fit_log_slope(xs: &[f64], ys: &[f64]) -> f64 {
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut sxx = 0.0;
    let mut sxy = 0.0;
    let mut cnt = 0.0;
    for (&x, &y) in xs.iter().zip(ys.iter()) {
        if x > 0.0 && y > 0.0 && x.is_finite() && y.is_finite() {
            let lx = x.ln();
            let ly = y.ln();
            sx += lx;
            sy += ly;
            sxx += lx * lx;
            sxy += lx * ly;
            cnt += 1.0;
        }
    }
    if cnt < 2.0 {
        return -1.67;
    }
    let denom = cnt * sxx - sx * sx;
    if denom.abs() < 1.0e-12 {
        return -1.67;
    }
    (cnt * sxy - sx * sy) / denom
}

/// Compute 3D FFT MHD turbulence power spectra $E_K(k)$, $E_B(k)$, Helmholtz–Hodge split,
/// and spherically averaged radial magnetic/thermal/kinetic energy & plasma-$\beta$ profiles.
pub fn compute_mhd_turbulence(cube: &MhdCube3D) -> TurbulenceResult {
    let n = cube.n;
    let total_opt = n.checked_mul(n).and_then(|n2| n2.checked_mul(n));
    let valid_cube = n > 0
        && n.is_power_of_two()
        && cube.half_extent_kpc.is_finite()
        && cube.half_extent_kpc > 0.0
        && total_opt.is_some_and(|total| {
            cube.bx_ug.len() == total
                && cube.by_ug.len() == total
                && cube.bz_ug.len() == total
                && cube.vx_kms.len() == total
                && cube.vy_kms.len() == total
                && cube.vz_kms.len() == total
                && cube.nh_cm3.len() == total
                && cube.ne_cm3.len() == total
                && cube.temp_k.len() == total
        });
    if !valid_cube {
        return TurbulenceResult {
            grid_n: n,
            box_size_kpc: if cube.half_extent_kpc.is_finite() && cube.half_extent_kpc > 0.0 {
                2.0 * cube.half_extent_kpc
            } else {
                0.0
            },
            bins: Vec::new(),
            radial_profile: Vec::new(),
            solenoidal_fraction: 0.0,
            compressive_fraction: 0.0,
            total_eb_real: 0.0,
            total_eb_spectral: 0.0,
            eb_ek_ratio: 0.0,
            slope_ek: 0.0,
            slope_eb: 0.0,
            b_rms_ug: 0.0,
            mean_beta: 0.0,
            mean_alfven_mach: 0.0,
            mean_sonic_mach: 0.0,
        };
    }
    let total = total_opt.unwrap_or(0);
    let box_kpc = 2.0 * cube.half_extent_kpc;
    let dk_phys = TAU / box_kpc;

    // 3 paired complex 3D FFTs replace 6 separate real 3D FFTs for (Bx, By, Bz, Vx, Vy, Vz).
    let ((fbx, fby), ((fbz, fvx), (fvy, fvz))) = rayon::join(
        || fft_3d_real_pair(&cube.bx_ug, &cube.by_ug, n),
        || {
            rayon::join(
                || fft_3d_real_pair(&cube.bz_ug, &cube.vx_kms, n),
                || fft_3d_real_pair(&cube.vy_kms, &cube.vz_kms, n),
            )
        },
    );
    let (fbx, fby, fbz) = (&fbx, &fby, &fbz);
    let (fvx, fvy, fvz) = (&fvx, &fvy, &fvz);

    let inv_n6 = 1.0 / ((total as f64) * (total as f64));
    let half_inv_n6 = 0.5 * inv_n6;
    let n_shells = n / 2;
    let shell_len = n_shells + 1;
    let half_n = (n / 2) as isize;
    let k_table: Vec<f64> = (0..n)
        .map(|i| {
            if (i as isize) <= half_n {
                i as f64
            } else {
                (i as isize - n as isize) as f64
            }
        })
        .collect();

    struct SpectralAcc {
        eb_shell: Vec<f64>,
        ek_shell: Vec<f64>,
        ek_sol_shell: Vec<f64>,
        ek_comp_shell: Vec<f64>,
        counts: Vec<usize>,
        total_eb_spectral: f64,
        total_ek_sol: f64,
        total_ek_comp: f64,
    }
    let make_spectral_acc = || SpectralAcc {
        eb_shell: vec![0.0_f64; shell_len],
        ek_shell: vec![0.0_f64; shell_len],
        ek_sol_shell: vec![0.0_f64; shell_len],
        ek_comp_shell: vec![0.0_f64; shell_len],
        counts: vec![0usize; shell_len],
        total_eb_spectral: 0.0,
        total_ek_sol: 0.0,
        total_ek_comp: 0.0,
    };

    // Parallel 3D spectral Helmholtz–Hodge shell accumulation using orthogonal norms:
    // |c|^2 = |k . v_hat|^2 / k^2, |s|^2 = (|v_hat|^2 - |c|^2).max(0.0).
    let spec = (0..n)
        .into_par_iter()
        .fold(make_spectral_acc, |mut acc, iz| {
            let kz = k_table[iz];
            let kz2 = kz * kz;
            let iz_base = iz * n;
            for iy in 0..n {
                let ky = k_table[iy];
                let kyz2 = kz2 + ky * ky;
                let row_base = (iz_base + iy) * n;
                for (ix, &kx) in k_table.iter().enumerate() {
                    let k2 = kyz2 + kx * kx;
                    let idx = row_base + ix;

                    let eb_mode =
                        (fbx[idx].norm_sq() + fby[idx].norm_sq() + fbz[idx].norm_sq())
                            * half_inv_n6;
                    acc.total_eb_spectral += eb_mode;

                    if k2 == 0.0 {
                        continue;
                    }

                    let fx = fvx[idx];
                    let fy = fvy[idx];
                    let fz = fvz[idx];
                    let v_norm_sq = fx.norm_sq() + fy.norm_sq() + fz.norm_sq();
                    let k_dot_re = kx * fx.re + ky * fy.re + kz * fz.re;
                    let k_dot_im = kx * fx.im + ky * fy.im + kz * fz.im;
                    let c_norm_sq = (k_dot_re * k_dot_re + k_dot_im * k_dot_im) / k2;
                    let s_norm_sq = (v_norm_sq - c_norm_sq).max(0.0);

                    let ec_mode = c_norm_sq * half_inv_n6;
                    let es_mode = s_norm_sq * half_inv_n6;
                    acc.total_ek_sol += es_mode;
                    acc.total_ek_comp += ec_mode;

                    let shell = k2.sqrt().round() as usize;
                    if shell >= 1 && shell <= n_shells {
                        acc.eb_shell[shell] += eb_mode;
                        acc.ek_shell[shell] += ec_mode + es_mode;
                        acc.ek_sol_shell[shell] += es_mode;
                        acc.ek_comp_shell[shell] += ec_mode;
                        acc.counts[shell] += 1;
                    }
                }
            }
            acc
        })
        .reduce(make_spectral_acc, |mut a, b| {
            for s in 0..shell_len {
                a.eb_shell[s] += b.eb_shell[s];
                a.ek_shell[s] += b.ek_shell[s];
                a.ek_sol_shell[s] += b.ek_sol_shell[s];
                a.ek_comp_shell[s] += b.ek_comp_shell[s];
                a.counts[s] += b.counts[s];
            }
            a.total_eb_spectral += b.total_eb_spectral;
            a.total_ek_sol += b.total_ek_sol;
            a.total_ek_comp += b.total_ek_comp;
            a
        });

    let SpectralAcc {
        eb_shell,
        ek_shell,
        ek_sol_shell,
        ek_comp_shell,
        counts,
        total_eb_spectral,
        total_ek_sol,
        total_ek_comp,
    } = spec;

    // Fused parallel real-space Parseval check + physical energy densities, Mach numbers,
    // and 16-shell radial profile (reusing b2_ug, v2_cms, rho_cgs, p_th, and M_A per voxel).
    const N_RBINS: usize = 16;
    let r_max = cube.half_extent_kpc;
    let r_max_sq = r_max * r_max;
    let dr = r_max / (N_RBINS as f64);
    let inv_dr = 1.0 / dr;

    let inv_8pi_1e12 = 1.0e-12 / (8.0 * PI);
    let four_pi = 4.0 * PI;
    let mp_over_x = M_P_G / X_HYDROGEN;
    let p_th_pref = K_B_ERG_K / (X_HYDROGEN * MU_IONIZED);
    let cs_pref = GAMMA_GAS * K_B_ERG_K / (MU_IONIZED * M_P_G);
    let coords_kpc: Vec<f64> = (0..n).map(|i| cube.coord_kpc(i)).collect();
    let n2 = n * n;

    struct RealSpaceAcc {
        total_eb_real: f64,
        u_b_sum: f64,
        u_k_sum: f64,
        beta_log_sum: f64,
        ma_sum: f64,
        ms_sum: f64,
        r_cnt: [usize; N_RBINS],
        r_b2: [f64; N_RBINS],
        r_ub: [f64; N_RBINS],
        r_uth: [f64; N_RBINS],
        r_uk: [f64; N_RBINS],
        r_ma: [f64; N_RBINS],
    }

    impl RealSpaceAcc {
        fn new() -> Self {
            Self {
                total_eb_real: 0.0,
                u_b_sum: 0.0,
                u_k_sum: 0.0,
                beta_log_sum: 0.0,
                ma_sum: 0.0,
                ms_sum: 0.0,
                r_cnt: [0; N_RBINS],
                r_b2: [0.0; N_RBINS],
                r_ub: [0.0; N_RBINS],
                r_uth: [0.0; N_RBINS],
                r_uk: [0.0; N_RBINS],
                r_ma: [0.0; N_RBINS],
            }
        }

        fn merge(mut self, other: Self) -> Self {
            self.total_eb_real += other.total_eb_real;
            self.u_b_sum += other.u_b_sum;
            self.u_k_sum += other.u_k_sum;
            self.beta_log_sum += other.beta_log_sum;
            self.ma_sum += other.ma_sum;
            self.ms_sum += other.ms_sum;
            for bi in 0..N_RBINS {
                self.r_cnt[bi] += other.r_cnt[bi];
                self.r_b2[bi] += other.r_b2[bi];
                self.r_ub[bi] += other.r_ub[bi];
                self.r_uth[bi] += other.r_uth[bi];
                self.r_uk[bi] += other.r_uk[bi];
                self.r_ma[bi] += other.r_ma[bi];
            }
            self
        }
    }

    let acc = (0..n)
        .into_par_iter()
        .fold(RealSpaceAcc::new, |mut acc, iz| {
            let z = coords_kpc[iz];
            let z2 = z * z;
            let z_off = iz * n2;
            for iy in 0..n {
                let y = coords_kpc[iy];
                let yz2 = y * y + z2;
                let row_off = z_off + iy * n;
                for (ix, &x) in coords_kpc.iter().enumerate().take(n) {
                    let idx = row_off + ix;
                    let bx = cube.bx_ug[idx];
                    let by = cube.by_ug[idx];
                    let bz = cube.bz_ug[idx];
                    let b2_ug = bx * bx + by * by + bz * bz;
                    let ub = b2_ug * inv_8pi_1e12;

                    let vx = cube.vx_kms[idx];
                    let vy = cube.vy_kms[idx];
                    let vz = cube.vz_kms[idx];
                    let v2_kms = vx * vx + vy * vy + vz * vz;
                    let v2_cms = v2_kms * 1.0e10;

                    let nh = cube.nh_cm3[idx].max(1.0e-10);
                    let temp = cube.temp_k[idx].max(10.0);
                    let rho = nh * mp_over_x;
                    let p_th = nh * p_th_pref * temp;
                    let uk = 0.5 * rho * v2_cms;

                    let beta = (p_th / ub.max(1.0e-30)).clamp(1.0e-3, 1.0e6);
                    let v_kms = v2_kms.sqrt();
                    let b_g = b2_ug.sqrt() * 1.0e-6;
                    let va_kms = ((b_g / (four_pi * rho).sqrt()) * 1.0e-5).max(1.0e-3);
                    let ma = (v_kms / va_kms).clamp(0.0, 1.0e3);
                    let cs_kms = ((cs_pref * temp).sqrt() * 1.0e-5).max(0.1);
                    let ms = (v_kms / cs_kms).clamp(0.0, 200.0);

                    acc.total_eb_real += 0.5 * b2_ug;
                    acc.u_b_sum += ub;
                    acc.u_k_sum += uk;
                    acc.beta_log_sum += beta.ln();
                    acc.ma_sum += ma;
                    acc.ms_sum += ms;

                    if yz2 < r_max_sq {
                        let r2 = x * x + yz2;
                        if r2 < r_max_sq {
                            let bi = ((r2.sqrt() * inv_dr).floor() as usize).min(N_RBINS - 1);
                            acc.r_cnt[bi] += 1;
                            acc.r_b2[bi] += b2_ug;
                            acc.r_ub[bi] += ub;
                            acc.r_uth[bi] += 1.5 * p_th;
                            acc.r_uk[bi] += uk;
                            acc.r_ma[bi] += ma;
                        }
                    }
                }
            }
            acc
        })
        .reduce(RealSpaceAcc::new, RealSpaceAcc::merge);

    let total_eb_real = acc.total_eb_real / (total as f64);
    let b_rms_ug = (2.0 * total_eb_real).sqrt();
    let eb_ek_ratio = acc.u_b_sum / acc.u_k_sum.max(1.0e-30);
    let mean_beta = (acc.beta_log_sum / (total as f64)).exp();
    let mean_alfven_mach = acc.ma_sum / (total as f64);
    let mean_sonic_mach = acc.ms_sum / (total as f64);

    // Anchor Kolmogorov (k^-5/3) & Burgers (k^-2) reference curves at k_index = 2.
    let anchor_idx = 2.min(n_shells);
    let anchor_ek = ek_shell[anchor_idx].max(1.0e-12);
    let k_anchor = (anchor_idx as f64) * dk_phys;

    // Normalize E_B(k) onto same visual energy scale factor as E_K(k) using physical ratio if needed,
    // while keeping actual physical spectral units (erg cm^-3 / k or uG^2 / k scaled consistently).
    // Here we output physical cgs-normalized spectral density: E_K in (km/s)^2, E_B in uG^2 scaled by (v_A / B)^2?
    // Even better: report both in consistent dimensionless/physical shell energy units where E_B preserves Parseval!
    let mut bins = Vec::with_capacity(n_shells);
    for s in 1..=n_shells {
        if counts[s] == 0 {
            continue;
        }
        let k_val = (s as f64) * dk_phys;
        let kolm = anchor_ek * (k_val / k_anchor).powf(-5.0 / 3.0);
        let burg = anchor_ek * (k_val / k_anchor).powf(-2.0);
        bins.push(TurbulenceSpectrumBin {
            k_kpc_inv: k_val,
            k_index: s,
            e_k: ek_shell[s],
            e_k_sol: ek_sol_shell[s],
            e_k_comp: ek_comp_shell[s],
            e_b: eb_shell[s],
            kolmogorov_ref: kolm,
            burgers_ref: burg,
            mode_count: counts[s],
        });
    }

    // Fit inertial-range slopes across k_index 2..=(n_shells*3/4).
    let max_fit = (n_shells * 3 / 4).max(4);
    let fit_ks: Vec<f64> = bins
        .iter()
        .filter(|b| b.k_index >= 2 && b.k_index <= max_fit)
        .map(|b| b.k_kpc_inv)
        .collect();
    let fit_ek: Vec<f64> = bins
        .iter()
        .filter(|b| b.k_index >= 2 && b.k_index <= max_fit)
        .map(|b| b.e_k)
        .collect();
    let fit_eb: Vec<f64> = bins
        .iter()
        .filter(|b| b.k_index >= 2 && b.k_index <= max_fit)
        .map(|b| b.e_b)
        .collect();
    let slope_ek = fit_log_slope(&fit_ks, &fit_ek);
    let slope_eb = fit_log_slope(&fit_ks, &fit_eb);

    let ek_tot = (total_ek_sol + total_ek_comp).max(1.0e-30);
    let solenoidal_fraction = total_ek_sol / ek_tot;
    let compressive_fraction = total_ek_comp / ek_tot;

    let mut radial_profile = Vec::with_capacity(N_RBINS);
    for bi in 0..N_RBINS {
        if acc.r_cnt[bi] == 0 {
            continue;
        }
        let inv = 1.0 / (acc.r_cnt[bi] as f64);
        let ub = (acc.r_ub[bi] * inv).max(1.0e-22);
        let uth = (acc.r_uth[bi] * inv).max(1.0e-22);
        let uk = (acc.r_uk[bi] * inv).max(1.0e-22);
        let p_th = uth / 1.5;
        radial_profile.push(RadialMhdBin {
            r_kpc: ((bi as f64) + 0.5) * dr,
            b_rms_ug: (acc.r_b2[bi] * inv).sqrt(),
            u_b_erg_cm3: ub,
            u_th_erg_cm3: uth,
            u_k_erg_cm3: uk,
            plasma_beta: (p_th / ub).clamp(1.0e-3, 1.0e6),
            alfven_mach: acc.r_ma[bi] * inv,
            eb_ek_ratio: ub / uk,
        });
    }

    TurbulenceResult {
        grid_n: n,
        box_size_kpc: box_kpc,
        bins,
        radial_profile,
        solenoidal_fraction,
        compressive_fraction,
        total_eb_real,
        total_eb_spectral,
        eb_ek_ratio,
        slope_ek,
        slope_eb,
        b_rms_ug,
        mean_beta,
        mean_alfven_mach,
        mean_sonic_mach,
    }
}

// ---------------------------------------------------------------------------
// 4. Brentjens & de Bruyn (2005) Faraday RM Synthesis + Heald et al. (2009) RM-CLEAN
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RmChannelInput {
    pub freq_mhz: f64,
    pub q: f64,
    pub u: f64,
    #[serde(default = "default_weight")]
    pub weight: f64,
}

fn default_weight() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RmCleanComponent {
    pub phi_rad_m2: f64,
    pub amp: f64,
    pub real: f64,
    pub imag: f64,
    pub chi0_deg: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RmSynthesisResult {
    pub band: RmRadioBand,
    pub band_label: String,
    pub n_channels: usize,
    pub sightline_nx: f64,
    pub sightline_ny: f64,
    pub sightline_x_kpc: f64,
    pub sightline_y_kpc: f64,
    pub lambda0_sq_m2: f64,
    pub delta_lambda_sq_m2: f64,
    /// Theoretical Faraday depth resolution $\delta\phi \approx 3.79 / \Delta\lambda^2$ [rad m^-2].
    pub delta_phi_theory_rad_m2: f64,
    /// Measured FWHM of $|R(\phi)|$ [rad m^-2].
    pub rmsf_fwhm_rad_m2: f64,
    /// Maximum observable Faraday scale $\approx \pi / \lambda_{\min}^2$ [rad m^-2].
    pub max_scale_rad_m2: f64,
    /// Maximum observable Faraday depth $|\phi_{\max}| \approx \sqrt{3} / \delta\lambda^2$ [rad m^-2].
    pub max_faraday_depth_rad_m2: f64,
    /// Faraday depth grid $\phi$ [rad m^-2].
    pub phi_rad_m2: Vec<f64>,
    /// Dirty Faraday dispersion amplitude $|\tilde{F}(\phi)|$.
    pub dirty_amp: Vec<f64>,
    /// RM-CLEAN restored Faraday dispersion amplitude $|F_{\rm clean}(\phi)|$.
    pub clean_amp: Vec<f64>,
    /// Rotation Measure Transfer Function (RMSF) amplitude $|R(\phi)|$.
    pub rmsf_amp: Vec<f64>,
    /// Extracted RM-CLEAN components (sorted by amplitude descending).
    pub clean_components: Vec<RmCleanComponent>,
    /// Peak Faraday depth $\phi_{\rm peak}$ [rad m^-2] (sub-grid parabolic refinement).
    pub phi_peak_rad_m2: f64,
    /// Peak cleaned amplitude $|F_{\rm clean}(\phi_{\rm peak})|$.
    pub peak_amp: f64,
    /// Intrinsic polarization angle $\chi_0$ [deg] in `[-90, 90)`.
    pub chi0_deg: f64,
    /// Effective width of Faraday spectrum [rad m^-2] (second moment of clean components).
    pub faraday_width_rad_m2: f64,
    /// Complexity classification (Faraday-Thin, Burn Slab, or Multi-Component Screen).
    pub complexity: FaradayComplexity,
    pub complexity_label: String,
    /// Total integrated LOS scalar RM along the probed sightline (if from 3D cube) [rad m^-2].
    pub los_scalar_rm_rad_m2: f64,
}

/// Synthesize multi-channel complex polarization $P(\lambda_j^2)$ for a Faraday-thin screen
/// at $\phi_0$ [rad m^-2], amplitude `amp`, and intrinsic angle `chi0_deg`.
pub fn synthesize_faraday_thin_channels(
    freqs_mhz: &[f64],
    phi0_rad_m2: f64,
    amp: f64,
    chi0_deg: f64,
) -> Vec<RmChannelInput> {
    let chi0 = chi0_deg.to_radians();
    freqs_mhz
        .iter()
        .map(|&f| {
            let lam = C_MS / (f * 1.0e6);
            let lam2 = lam * lam;
            let angle = 2.0 * (chi0 + phi0_rad_m2 * lam2);
            RmChannelInput {
                freq_mhz: f,
                q: amp * angle.cos(),
                u: amp * angle.sin(),
                weight: 1.0,
            }
        })
        .collect()
}

/// Synthesize multi-channel complex polarization $P(\lambda_j^2)$ for a uniform Burn (1966) slab
/// spanning $[\phi_{\rm center} - \Delta\phi_{\rm slab}/2, \phi_{\rm center} + \Delta\phi_{\rm slab}/2]$.
pub fn synthesize_burn_slab_channels(
    freqs_mhz: &[f64],
    phi_center_rad_m2: f64,
    slab_width_rad_m2: f64,
    amp: f64,
    chi0_deg: f64,
) -> Vec<RmChannelInput> {
    let chi0 = chi0_deg.to_radians();
    freqs_mhz
        .iter()
        .map(|&f| {
            let lam = C_MS / (f * 1.0e6);
            let lam2 = lam * lam;
            let x = slab_width_rad_m2 * lam2;
            let sinc = if x.abs() < 1.0e-8 { 1.0 } else { x.sin() / x };
            let angle = 2.0 * (chi0 + phi_center_rad_m2 * lam2);
            let p = amp * sinc;
            RmChannelInput {
                freq_mhz: f,
                q: p * angle.cos(),
                u: p * angle.sin(),
                weight: 1.0,
            }
        })
        .collect()
}

/// Synthesize multi-channel complex polarization along a 3D sightline through `cube` at normalized
/// coordinates `(nx, ny) in [0, 1]^2` perpendicular to `axis`.
pub fn synthesize_sightline_rm_channels(
    cube: &MhdCube3D,
    axis: SliceAxis,
    sightline_nx: f64,
    sightline_ny: f64,
    band: RmRadioBand,
) -> (Vec<RmChannelInput>, f64, f64, f64) {
    let nx = sightline_nx.clamp(0.0, 1.0);
    let ny = sightline_ny.clamp(0.0, 1.0);
    let iu = ((nx * ((cube.n - 1) as f64)).round() as usize).min(cube.n - 1);
    let iv = ((ny * ((cube.n - 1) as f64)).round() as usize).min(cube.n - 1);
    let x_kpc = -cube.half_extent_kpc + nx * 2.0 * cube.half_extent_kpc;
    let y_kpc = -cube.half_extent_kpc + ny * 2.0 * cube.half_extent_kpc;

    let dl_pc = cube.dx_kpc * KPC_TO_PC;
    let freqs = band.channel_freqs_mhz();

    // Extract LOS profile front-to-back.
    let mut slabs: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(cube.n); // (emissivity, chi0_rad, phi_fore, dphi)
    let mut phi_cum = 0.0_f64;

    for iw in 0..cube.n {
        let (ix, iy, iz) = match axis {
            SliceAxis::Z => (iu, iv, iw),
            SliceAxis::Y => (iu, iw, iv),
            SliceAxis::X => (iw, iu, iv),
        };
        let idx = cube.idx(ix, iy, iz);
        let (bu, bv, b_par) = match axis {
            SliceAxis::Z => (cube.bx_ug[idx], cube.by_ug[idx], cube.bz_ug[idx]),
            SliceAxis::Y => (cube.bx_ug[idx], cube.bz_ug[idx], cube.by_ug[idx]),
            SliceAxis::X => (cube.by_ug[idx], cube.bz_ug[idx], cube.bx_ug[idx]),
        };
        let b_perp = bu.hypot(bv);
        let dphi = RM_PREFACTOR * cube.ne_cm3[idx] * b_par * dl_pc;
        // Synchrotron polarized emissivity proxy j_pol ~ B_perp^1.6 * ne^0.25.
        let em = b_perp.powf(1.6) * cube.ne_cm3[idx].max(1.0e-7).powf(0.25);
        // Intrinsic EVPA chi_0 = psi_B + pi/2.
        let chi0 = bv.atan2(bu) + 0.5 * PI;
        slabs.push((em, chi0, phi_cum + 0.5 * dphi, dphi));
        phi_cum += dphi;
    }

    let total_em: f64 = slabs.iter().map(|s| s.0).sum::<f64>().max(1.0e-12);

    let channels: Vec<RmChannelInput> = freqs
        .into_iter()
        .map(|f_mhz| {
            let lam = C_MS / (f_mhz * 1.0e6);
            let lam2 = lam * lam;
            let mut q = 0.0_f64;
            let mut u = 0.0_f64;
            for &(em, chi0, phi_mid, dphi) in &slabs {
                let x = dphi * lam2;
                let sinc = if x.abs() < 1.0e-8 { 1.0 } else { x.sin() / x };
                let amp = (em / total_em) * sinc;
                let ang = 2.0 * (chi0 + phi_mid * lam2);
                q += amp * ang.cos();
                u += amp * ang.sin();
            }
            RmChannelInput {
                freq_mhz: f_mhz,
                q,
                u,
                weight: 1.0,
            }
        })
        .collect();

    (channels, phi_cum, x_kpc, y_kpc)
}

/// Measure full-width at half-maximum (FWHM) of a symmetric peak array centered at `center_idx`.
fn measure_fwhm(phi: &[f64], amp: &[f64], center_idx: usize) -> f64 {
    if phi.len() < 3 || center_idx >= amp.len() {
        return 1.0;
    }
    let peak = amp[center_idx];
    if peak <= 0.0 {
        return 1.0;
    }
    let half = 0.5 * peak;

    let mut left_phi = phi[0];
    for i in (1..=center_idx).rev() {
        if amp[i - 1] <= half && amp[i] >= half {
            let frac = (half - amp[i - 1]) / (amp[i] - amp[i - 1]).max(1.0e-12);
            left_phi = phi[i - 1] + frac * (phi[i] - phi[i - 1]);
            break;
        }
    }

    let mut right_phi = *phi.last().unwrap_or(&phi[center_idx]);
    for i in center_idx..amp.len() - 1 {
        if amp[i] >= half && amp[i + 1] <= half {
            let frac = (amp[i] - half) / (amp[i] - amp[i + 1]).max(1.0e-12);
            right_phi = phi[i] + frac * (phi[i + 1] - phi[i]);
            break;
        }
    }

    (right_phi - left_phi).abs().max(1.0e-6)
}

/// Exact Brentjens & de Bruyn (2005) Faraday RM Synthesis + Heald et al. (2009) RM-CLEAN deconvolution.
#[allow(clippy::too_many_arguments)]
pub fn run_rm_synthesis(
    channels: &[RmChannelInput],
    band: RmRadioBand,
    phi_max_opt: Option<f64>,
    n_phi_opt: Option<usize>,
    sightline_nx: f64,
    sightline_ny: f64,
    sightline_x_kpc: f64,
    sightline_y_kpc: f64,
    los_scalar_rm_rad_m2: f64,
) -> RmSynthesisResult {
    // Filter finite channels and convert frequencies to lambda^2 [m^2].
    let mut lam2_list: Vec<(f64, f64, f64, f64)> = channels
        .iter()
        .filter(|c| {
            c.freq_mhz.is_finite()
                && c.freq_mhz > 1.0
                && c.q.is_finite()
                && c.u.is_finite()
                && c.weight.is_finite()
                && c.weight > 0.0
        })
        .map(|c| {
            let lam = C_MS / (c.freq_mhz * 1.0e6);
            (lam * lam, c.q, c.u, c.weight)
        })
        .collect();
    lam2_list.sort_by(|a, b| a.0.total_cmp(&b.0));

    let n_ch = lam2_list.len();
    let w_sum_raw: f64 = lam2_list.iter().map(|c| c.3).sum();
    let w_sum = if w_sum_raw.is_finite() {
        w_sum_raw.max(1.0e-30)
    } else {
        1.0e-30
    };
    let k_norm = 1.0 / w_sum;
    let weighted_lam2: f64 = lam2_list.iter().map(|c| c.3 * c.0).sum();
    let lambda0_sq = if w_sum_raw.is_finite() && weighted_lam2.is_finite() {
        k_norm * weighted_lam2
    } else {
        0.0
    };

    let lam2_min = lam2_list.first().map(|c| c.0).unwrap_or(0.01);
    let lam2_max = lam2_list.last().map(|c| c.0).unwrap_or(0.10);
    let delta_lam2 = (lam2_max - lam2_min).max(1.0e-9);

    // Median channel spacing in lambda^2 for max Faraday depth.
    let mut diffs: Vec<f64> = lam2_list
        .windows(2)
        .map(|w| (w[1].0 - w[0].0).abs())
        .filter(|&d| d > 0.0)
        .collect();
    diffs.sort_by(|a, b| a.total_cmp(b));
    let med_dlam2 = diffs
        .get(diffs.len() / 2)
        .copied()
        .unwrap_or(delta_lam2 / (n_ch.max(2) as f64));

    let delta_phi_theory = 3.79 / delta_lam2;
    let max_scale = PI / lam2_min.max(1.0e-9);
    let max_faraday_depth = 3.0_f64.sqrt() / med_dlam2.max(1.0e-9);

    // Choose Faraday depth grid extent & resolution.
    let default_phi_max: f64 = match band {
        RmRadioBand::LofarHba => 120.0,
        RmRadioBand::SkaMid => 280.0,
        RmRadioBand::MeerkatL => 420.0,
        RmRadioBand::VlaLs => 500.0,
    };
    let phi_lim = phi_max_opt
        .filter(|v| v.is_finite() && *v > 5.0)
        .unwrap_or_else(|| {
            let need = los_scalar_rm_rad_m2.abs().min(420.0) * 1.35 + 3.5 * delta_phi_theory;
            default_phi_max
                .max(need)
                .min(680.0)
                .min(max_faraday_depth * 0.85)
                .max(80.0)
        });
    let n_phi = n_phi_opt.unwrap_or(401).clamp(101, 1201) | 1; // force odd so phi=0 is exact center
    let half_idx = n_phi / 2;
    let dphi = (2.0 * phi_lim) / ((n_phi - 1) as f64);
    let phi_grid: Vec<f64> = (0..n_phi)
        .map(|i| -phi_lim + (i as f64) * dphi)
        .collect();

    // Evaluate dirty Faraday dispersion spectrum F_tilde(phi).
    let dirty: Vec<C64> = phi_grid
        .par_iter()
        .map(|&phi| {
            let mut re = 0.0_f64;
            let mut im = 0.0_f64;
            for &(lam2, q, u, w) in &lam2_list {
                let phase = -2.0 * phi * (lam2 - lambda0_sq);
                let c = phase.cos();
                let s = phase.sin();
                // (q + i u) * (c + i s) = (q c - u s) + i (q s + u c)
                re += w * (q * c - u * s);
                im += w * (q * s + u * c);
            }
            C64::new(re * k_norm, im * k_norm)
        })
        .collect();

    // Evaluate RMTF (RMSF) R(phi) on 2x padded grid (-2*phi_lim..+2*phi_lim) for exact RM-CLEAN shifting.
    let n_rmsf = 2 * n_phi - 1;
    let rmsf_center = n_phi - 1;
    let rmsf_full: Vec<C64> = (0..n_rmsf)
        .into_par_iter()
        .map(|i| {
            let phi = ((i as isize) - (rmsf_center as isize)) as f64 * dphi;
            let mut re = 0.0_f64;
            let mut im = 0.0_f64;
            for &(lam2, _, _, w) in &lam2_list {
                let phase = -2.0 * phi * (lam2 - lambda0_sq);
                re += w * phase.cos();
                im += w * phase.sin();
            }
            C64::new(re * k_norm, im * k_norm)
        })
        .collect();

    // Extract central RMSF matching phi_grid.
    let rmsf_slice: Vec<C64> = (0..n_phi)
        .map(|i| rmsf_full[rmsf_center - half_idx + i])
        .collect();
    let rmsf_amp: Vec<f64> = rmsf_slice.iter().map(|c| c.norm()).collect();
    let rmsf_fwhm = measure_fwhm(&phi_grid, &rmsf_amp, half_idx);

    // Iterative complex Högbom RM-CLEAN (Heald et al. 2009).
    let mut residual = dirty.clone();
    let mut clean_model = vec![C64::default(); n_phi];
    let dirty_peak = dirty.iter().map(|c| c.norm()).fold(0.0_f64, f64::max);
    let clean_gain = 0.12_f64;
    let stop_thresh = (dirty_peak * 0.04).max(1.0e-6);
    let max_iter = 250usize;

    for _ in 0..max_iter {
        let mut p_idx = 0usize;
        let mut p_amp = 0.0_f64;
        for (i, c) in residual.iter().enumerate() {
            let a = c.norm();
            if a > p_amp {
                p_amp = a;
                p_idx = i;
            }
        }
        if p_amp < stop_thresh {
            break;
        }
        let comp = residual[p_idx].scale(clean_gain);
        clean_model[p_idx] = clean_model[p_idx].add(comp);

        for (i, res_val) in residual.iter_mut().enumerate().take(n_phi) {
            let shift = (i as isize) - (p_idx as isize) + (rmsf_center as isize);
            if shift >= 0 && (shift as usize) < n_rmsf {
                let sub = comp.mul(rmsf_full[shift as usize]);
                *res_val = res_val.sub(sub);
            }
        }
    }

    // Restore cleaned spectrum by convolving clean_model with Gaussian restoring beam of FWHM = rmsf_fwhm + residual.
    let sigma_phi = (rmsf_fwhm / 2.354_820_045).max(dphi * 0.5);
    let inv_2sig2 = 1.0 / (2.0 * sigma_phi * sigma_phi);
    let mut clean_restored = residual.clone();
    for (j, &cm) in clean_model.iter().enumerate() {
        if cm.norm_sq() < 1.0e-20 {
            continue;
        }
        let phi_j = phi_grid[j];
        for i in 0..n_phi {
            let dp = phi_grid[i] - phi_j;
            if dp.abs() > 4.5 * sigma_phi {
                continue;
            }
            let g = (-dp * dp * inv_2sig2).exp();
            clean_restored[i] = clean_restored[i].add(cm.scale(g));
        }
    }

    let dirty_amp: Vec<f64> = dirty.iter().map(|c| c.norm()).collect();
    let clean_amp: Vec<f64> = clean_restored.iter().map(|c| c.norm()).collect();

    // Locate global peak of clean_amp with 3-point parabolic sub-grid refinement.
    let mut peak_idx = 0usize;
    let mut peak_amp = 0.0_f64;
    for (i, &a) in clean_amp.iter().enumerate() {
        if a > peak_amp {
            peak_amp = a;
            peak_idx = i;
        }
    }
    let phi_peak = if peak_idx > 0 && peak_idx + 1 < n_phi {
        let y0 = clean_amp[peak_idx - 1];
        let y1 = clean_amp[peak_idx];
        let y2 = clean_amp[peak_idx + 1];
        let denom = y0 - 2.0 * y1 + y2;
        if denom.abs() > 1.0e-12 {
            let delta = (0.5 * (y0 - y2) / denom).clamp(-0.5, 0.5);
            phi_grid[peak_idx] + delta * dphi
        } else {
            phi_grid[peak_idx]
        }
    } else {
        phi_grid[peak_idx]
    };

    // Intrinsic polarization angle chi0 = 0.5 * arg(F(phi_peak)) - phi_peak * lambda0^2 (wrapped to [-90, 90)).
    let f_peak = clean_restored[peak_idx];
    let chi_at_lam0 = 0.5 * f_peak.im.atan2(f_peak.re);
    let mut chi0_rad = chi_at_lam0 - phi_peak * lambda0_sq;
    chi0_rad = ((chi0_rad + 0.5 * PI).rem_euclid(PI)) - 0.5 * PI;
    let chi0_deg = chi0_rad.to_degrees();

    // Collect non-zero clean components and compute Faraday width & complexity class.
    let mut clean_components: Vec<RmCleanComponent> = clean_model
        .iter()
        .enumerate()
        .filter_map(|(i, &c)| {
            let a = c.norm();
            if a > dirty_peak * 0.02 {
                let phi = phi_grid[i];
                let mut ch = 0.5 * c.im.atan2(c.re) - phi * lambda0_sq;
                ch = ((ch + 0.5 * PI).rem_euclid(PI)) - 0.5 * PI;
                Some(RmCleanComponent {
                    phi_rad_m2: phi,
                    amp: a,
                    real: c.re,
                    imag: c.im,
                    chi0_deg: ch.to_degrees(),
                })
            } else {
                None
            }
        })
        .collect();
    clean_components.sort_by(|a, b| b.amp.total_cmp(&a.amp));

    // Compute amplitude-weighted second moment (Faraday spread) and cluster peaks.
    let comp_w_sum: f64 = clean_components.iter().map(|c| c.amp).sum::<f64>().max(1.0e-12);
    let phi_mean: f64 = clean_components
        .iter()
        .map(|c| c.amp * c.phi_rad_m2)
        .sum::<f64>()
        / comp_w_sum;
    let phi_var: f64 = clean_components
        .iter()
        .map(|c| c.amp * (c.phi_rad_m2 - phi_mean).powi(2))
        .sum::<f64>()
        / comp_w_sum;
    let faraday_width = 2.354_820_045 * phi_var.sqrt();

    // Count well-separated local maxima in clean_amp (> 20% of global peak, separated by > 1.2 * rmsf_fwhm).
    let mut distinct_peaks: Vec<(f64, f64)> = Vec::new();
    for i in 1..n_phi - 1 {
        if clean_amp[i] > clean_amp[i - 1]
            && clean_amp[i] >= clean_amp[i + 1]
            && clean_amp[i] >= 0.22 * peak_amp
        {
            let p = phi_grid[i];
            if distinct_peaks
                .iter()
                .all(|&(ep, _)| (ep - p).abs() > 1.15 * rmsf_fwhm)
            {
                distinct_peaks.push((p, clean_amp[i]));
            }
        }
    }

    let clean_fwhm = measure_fwhm(&phi_grid, &clean_amp, peak_idx);
    let complexity = if distinct_peaks.len() >= 2 {
        FaradayComplexity::MultiComponentScreen
    } else if clean_fwhm > 1.35 * rmsf_fwhm || faraday_width > 0.85 * rmsf_fwhm {
        FaradayComplexity::FaradayThickBurnSlab
    } else {
        FaradayComplexity::FaradayThin
    };

    RmSynthesisResult {
        band,
        band_label: band.label().to_string(),
        n_channels: n_ch,
        sightline_nx,
        sightline_ny,
        sightline_x_kpc,
        sightline_y_kpc,
        lambda0_sq_m2: lambda0_sq,
        delta_lambda_sq_m2: delta_lam2,
        delta_phi_theory_rad_m2: delta_phi_theory,
        rmsf_fwhm_rad_m2: rmsf_fwhm,
        max_scale_rad_m2: max_scale,
        max_faraday_depth_rad_m2: max_faraday_depth,
        phi_rad_m2: phi_grid,
        dirty_amp,
        clean_amp,
        rmsf_amp,
        clean_components: clean_components.into_iter().take(48).collect(),
        phi_peak_rad_m2: phi_peak,
        peak_amp,
        chi0_deg,
        faraday_width_rad_m2: faraday_width,
        complexity,
        complexity_label: complexity.label().to_string(),
        los_scalar_rm_rad_m2,
    }
}

// ---------------------------------------------------------------------------
// Unified Analysis Bundle + CSV / ApJ LaTeX Exporters
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MhdAnalysisRequest {
    pub axis: SliceAxis,
    pub slice_depth_frac: f64,
    pub lic_size: usize,
    pub lic_kernel_len: usize,
    pub grid_n: usize,
    pub num_streamlines: usize,
    pub rm_band: RmRadioBand,
    pub sightline_nx: f64,
    pub sightline_ny: f64,
    pub half_extent_kpc: Option<f64>,
    pub burn_slab_mode: bool,
}

impl Default for MhdAnalysisRequest {
    fn default() -> Self {
        Self {
            axis: SliceAxis::Z,
            slice_depth_frac: 0.0,
            lic_size: 128,
            lic_kernel_len: 14,
            grid_n: 32,
            num_streamlines: 28,
            rm_band: RmRadioBand::VlaLs,
            sightline_nx: 0.56,
            sightline_ny: 0.54,
            half_extent_kpc: None,
            burn_slab_mode: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MhdAnalysisResult {
    pub snapshot_name: String,
    pub num_cells: usize,
    pub has_bfield: bool,
    pub lic: LicSliceResult,
    pub streamlines: StreamlinesResult,
    pub turbulence: TurbulenceResult,
    pub rm_synthesis: RmSynthesisResult,
    pub elapsed_ms: f64,
}

/// Run the full Wave 44A MHD topology, LIC, 3D RK4 streamlines, 3D FFT turbulence, and
/// Brentjens & de Bruyn RM Synthesis pipeline on a snapshot.
pub fn analyze_mhd_topology(
    snapshot: &GasSnapshot,
    req: &MhdAnalysisRequest,
) -> MhdAnalysisResult {
    let t0 = Instant::now();
    let cube = deposit_mhd_grid(snapshot, req.grid_n, req.half_extent_kpc);
    let (j_mag_3d, helicity_3d) = cube.compute_current_and_helicity();

    let lic = compute_mhd_lic_slice(
        &cube,
        &j_mag_3d,
        req.axis,
        req.slice_depth_frac,
        req.lic_size,
        req.lic_kernel_len,
    );
    let streamlines = trace_3d_streamlines(&cube, &j_mag_3d, &helicity_3d, req.num_streamlines, None);
    let turbulence = compute_mhd_turbulence(&cube);

    let rm_synthesis = if req.burn_slab_mode {
        let freqs = req.rm_band.channel_freqs_mhz();
        let ch = synthesize_burn_slab_channels(&freqs, 85.0, 95.0, 1.0, 28.0);
        let x_kpc = -cube.half_extent_kpc + req.sightline_nx * 2.0 * cube.half_extent_kpc;
        let y_kpc = -cube.half_extent_kpc + req.sightline_ny * 2.0 * cube.half_extent_kpc;
        run_rm_synthesis(
            &ch,
            req.rm_band,
            Some(360.0),
            Some(401),
            req.sightline_nx,
            req.sightline_ny,
            x_kpc,
            y_kpc,
            85.0,
        )
    } else {
        let (ch, scalar_rm, sx, sy) = synthesize_sightline_rm_channels(
            &cube,
            req.axis,
            req.sightline_nx,
            req.sightline_ny,
            req.rm_band,
        );
        run_rm_synthesis(
            &ch,
            req.rm_band,
            None,
            Some(401),
            req.sightline_nx,
            req.sightline_ny,
            sx,
            sy,
            scalar_rm,
        )
    };

    MhdAnalysisResult {
        snapshot_name: snapshot.meta.name.clone(),
        num_cells: snapshot.len(),
        has_bfield: snapshot.has_bfield(),
        lic,
        streamlines,
        turbulence,
        rm_synthesis,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Format MHD turbulence spectra, radial profiles, and Faraday RM Synthesis spectrum as CSV.
pub fn format_mhd_csv(res: &MhdAnalysisResult) -> String {
    let mut out = String::with_capacity(8192);
    let _ = writeln!(out, "# HaloSight - Wave 44A 3D MHD & Faraday RM Synthesis Export");
    let _ = writeln!(
        out,
        "# snapshot=\"{}\",b_rms_ug={:.4},mean_beta={:.4},mean_ma={:.4},eb_ek={:.4},f_sol={:.4},phi_peak_rad_m2={:.3},chi0_deg={:.2},complexity=\"{}\"",
        res.snapshot_name,
        res.turbulence.b_rms_ug,
        res.turbulence.mean_beta,
        res.turbulence.mean_alfven_mach,
        res.turbulence.eb_ek_ratio,
        res.turbulence.solenoidal_fraction,
        res.rm_synthesis.phi_peak_rad_m2,
        res.rm_synthesis.chi0_deg,
        res.rm_synthesis.complexity_label,
    );
    let _ = writeln!(
        out,
        "\n# MHD_TURBULENCE_SPECTRUM\nk_kpc_inv,e_k,e_k_sol,e_k_comp,e_b,kolmogorov_ref,burgers_ref"
    );
    for b in &res.turbulence.bins {
        let _ = writeln!(
            out,
            "{:.6},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e}",
            b.k_kpc_inv, b.e_k, b.e_k_sol, b.e_k_comp, b.e_b, b.kolmogorov_ref, b.burgers_ref
        );
    }

    let _ = writeln!(
        out,
        "\n# RADIAL_MHD_PROFILE\nr_kpc,b_rms_ug,u_b_erg_cm3,u_th_erg_cm3,u_k_erg_cm3,plasma_beta,alfven_mach,eb_ek"
    );
    for r in &res.turbulence.radial_profile {
        let _ = writeln!(
            out,
            "{:.4},{:.4},{:.6e},{:.6e},{:.6e},{:.4},{:.4},{:.4}",
            r.r_kpc,
            r.b_rms_ug,
            r.u_b_erg_cm3,
            r.u_th_erg_cm3,
            r.u_k_erg_cm3,
            r.plasma_beta,
            r.alfven_mach,
            r.eb_ek_ratio
        );
    }

    let _ = writeln!(
        out,
        "\n# FARADAY_RM_SYNTHESIS\nphi_rad_m2,dirty_amp,clean_amp,rmsf_amp"
    );
    for i in 0..res.rm_synthesis.phi_rad_m2.len() {
        let _ = writeln!(
            out,
            "{:.4},{:.6},{:.6},{:.6}",
            res.rm_synthesis.phi_rad_m2[i],
            res.rm_synthesis.dirty_amp[i],
            res.rm_synthesis.clean_amp[i],
            res.rm_synthesis.rmsf_amp[i]
        );
    }
    out
}

/// Format publication-ready ApJ `deluxetable` LaTeX summarizing MHD topology, turbulence & Faraday RM Synthesis.
pub fn format_mhd_apj_latex(res: &MhdAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    let name_esc = res.snapshot_name.replace('_', "\\_");
    let _ = writeln!(out, "\\begin{{deluxetable}}{{lcc}}");
    let _ = writeln!(out, "\\tablecaption{{3D MHD Topology, Turbulence & Faraday RM Synthesis Diagnostics ({name_esc})}}");
    let _ = writeln!(
        out,
        "\\tablehead{{\\colhead{{Diagnostic}} & \\colhead{{Value}} & \\colhead{{Units / Notes}}}}"
    );
    let _ = writeln!(out, "\\startdata");
    let _ = writeln!(
        out,
        "$B_{{\\rm rms}}$ & ${:.2}$ & $\\mu\\mathrm{{G}}$ (peak ${:.2}\\,\\mu\\mathrm{{G}}$) \\\\",
        res.turbulence.b_rms_ug, res.lic.b_max_ug
    );
    let _ = writeln!(
        out,
        "$\\langle\\beta\\rangle = \\langle 8\\pi P_{{\\rm th}}/B^2\\rangle$ & ${:.2}$ & dimensionless \\\\",
        res.turbulence.mean_beta
    );
    let _ = writeln!(
        out,
        "Alfv\\'en Mach $M_A$ & ${:.2}$ & $M_s = {:.2}$ \\\\",
        res.turbulence.mean_alfven_mach, res.turbulence.mean_sonic_mach
    );
    let _ = writeln!(
        out,
        "Dynamo Ratio $E_B / E_K$ & ${:.3}$ & volume-integrated \\\\",
        res.turbulence.eb_ek_ratio
    );
    let _ = writeln!(
        out,
        "Solenoidal Fraction $f_{{\\rm sol}}$ & ${:.1}\\,\\%$ & Helmholtz--Hodge ($f_{{\\rm comp}} = {:.1}\\,\\%$) \\\\",
        res.turbulence.solenoidal_fraction * 100.0,
        res.turbulence.compressive_fraction * 100.0
    );
    let _ = writeln!(
        out,
        "Turbulence Slopes ($\\alpha_K$, $\\alpha_B$) & $({:.2},\\, {:.2})$ & Kolmogorov $-1.67$, Burgers $-2.00$ \\\\",
        res.turbulence.slope_ek, res.turbulence.slope_eb
    );
    let _ = writeln!(
        out,
        "Peak Faraday Depth $\\phi_{{\\rm peak}}$ & ${:+.2}$ & $\\mathrm{{rad\\,m^{{-2}}}}$ ({}) \\\\",
        res.rm_synthesis.phi_peak_rad_m2, res.rm_synthesis.band_label
    );
    let _ = writeln!(
        out,
        "Intrinsic EVPA $\\chi_0$ & ${:+.1}^\\circ$ & $\\delta\\phi = {:.1}\\,\\mathrm{{rad\\,m^{{-2}}}}$ \\\\",
        res.rm_synthesis.chi0_deg, res.rm_synthesis.rmsf_fwhm_rad_m2
    );
    let _ = writeln!(
        out,
        "Faraday Complexity & \\multicolumn{{2}}{{c}}{{{}}} \\\\",
        res.rm_synthesis.complexity_label
    );
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(
        out,
        "\\tablecomments{{Generated by HaloSight (Wave 44A). LIC follows Cabral \\& Leedom (1993); RM Synthesis \\& RM-CLEAN follow Brentjens \\& de Bruyn (2005) and Heald et al. (2009); Helmholtz--Hodge turbulence decomposition follows Federrath et al. (2010).}}"
    );
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

// ---------------------------------------------------------------------------
// Unit & Physics Validation Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lic_texture_normalization_and_finiteness() {
        let size = 64usize;
        let mut vx = vec![0.0_f64; size * size];
        let mut vy = vec![0.0_f64; size * size];
        let c = (size as f64) * 0.5;
        for py in 0..size {
            for px in 0..size {
                let dx = (px as f64) - c;
                let dy = (py as f64) - c;
                vx[py * size + px] = -dy;
                vy[py * size + px] = dx;
            }
        }
        let lic = compute_lic_2d(&vx, &vy, size, 12, 42);
        assert_eq!(lic.len(), size * size);
        let mut min_v = f32::INFINITY;
        let mut max_v = f32::NEG_INFINITY;
        for &v in &lic {
            assert!(v.is_finite(), "LIC value must be finite");
            assert!((0.0..=1.0).contains(&v), "LIC value {v} outside [0, 1]");
            min_v = min_v.min(v);
            max_v = max_v.max(v);
        }
        assert!(max_v - min_v > 0.75, "LIC texture should span high contrast: [{min_v}, {max_v}]");
    }

    #[test]
    fn test_rm_synthesis_recovers_synthetic_faraday_thin_screen_85() {
        // Brentjens & de Bruyn (2005) recovery test: synthetic screen at phi_0 = +85 rad m^-2.
        let band = RmRadioBand::VlaLs;
        let freqs = band.channel_freqs_mhz();
        let phi_true = 85.0_f64;
        let chi0_true = 27.5_f64;
        let ch = synthesize_faraday_thin_channels(&freqs, phi_true, 1.0, chi0_true);
        let res = run_rm_synthesis(&ch, band, Some(300.0), Some(601), 0.5, 0.5, 0.0, 0.0, phi_true);

        let err = (res.phi_peak_rad_m2 - phi_true).abs();
        assert!(
            err < 1.0 && err < 0.05 * res.rmsf_fwhm_rad_m2,
            "Expected phi_peak within 1 rad/m^2 & 0.05*delta_phi of {phi_true}, got {} (err={err}, dphi={})",
            res.phi_peak_rad_m2,
            res.rmsf_fwhm_rad_m2
        );

        let chi_err = ((res.chi0_deg - chi0_true + 90.0).rem_euclid(180.0) - 90.0).abs();
        assert!(
            chi_err < 3.0,
            "Expected chi0 within 3 deg of {chi0_true}, got {} (err={chi_err})",
            res.chi0_deg
        );
        assert_eq!(res.complexity, FaradayComplexity::FaradayThin);

        // Check measured RMSF FWHM vs theoretical 3.79 / delta_lambda^2 within 3%.
        let rel_fwhm = (res.rmsf_fwhm_rad_m2 - res.delta_phi_theory_rad_m2).abs()
            / res.delta_phi_theory_rad_m2;
        assert!(
            rel_fwhm < 0.03,
            "RMSF FWHM {} vs theory {} (rel={rel_fwhm})",
            res.rmsf_fwhm_rad_m2,
            res.delta_phi_theory_rad_m2
        );
    }

    #[test]
    fn test_rm_synthesis_double_screen_and_burn_slab() {
        let band = RmRadioBand::SkaMid;
        let freqs = band.channel_freqs_mhz();

        // Double Faraday-thin screen at -65 and +95 rad m^-2.
        let s1 = synthesize_faraday_thin_channels(&freqs, -65.0, 0.8, 15.0);
        let s2 = synthesize_faraday_thin_channels(&freqs, 95.0, 1.0, -30.0);
        let double: Vec<RmChannelInput> = s1
            .into_iter()
            .zip(s2)
            .map(|(a, b)| RmChannelInput {
                freq_mhz: a.freq_mhz,
                q: a.q + b.q,
                u: a.u + b.u,
                weight: 1.0,
            })
            .collect();
        let res_double = run_rm_synthesis(&double, band, Some(220.0), Some(601), 0.5, 0.5, 0.0, 0.0, 95.0);
        assert!(
            (res_double.phi_peak_rad_m2 - 95.0).abs() < 0.5,
            "Dominant double-screen peak should be at +95, got {}",
            res_double.phi_peak_rad_m2
        );
        assert_eq!(res_double.complexity, FaradayComplexity::MultiComponentScreen);

        // Faraday-thick Burn slab centered at +40 with width 60 rad m^-2 (well above SKA-Mid delta_phi ~ 5.3).
        let slab = synthesize_burn_slab_channels(&freqs, 40.0, 60.0, 1.0, 10.0);
        let res_slab = run_rm_synthesis(&slab, band, Some(200.0), Some(601), 0.5, 0.5, 0.0, 0.0, 40.0);
        assert!(
            res_slab.faraday_width_rad_m2 > 20.0,
            "Burn slab should have broad Faraday width, got {}",
            res_slab.faraday_width_rad_m2
        );
        assert_ne!(
            res_slab.complexity,
            FaradayComplexity::FaradayThin,
            "Burn slab must not be classified as Faraday-thin"
        );
    }

    #[test]
    fn test_helmholtz_hodge_pure_solenoidal_and_pure_compressive() {
        let n = 16usize;
        let total = n * n * n;
        let mut vx = vec![0.0_f64; total];
        let mut vy = vec![0.0_f64; total];
        let mut vz = vec![0.0_f64; total];

        // 1. Pure divergence-free (solenoidal) Taylor-Green-like vortex field:
        // vx = sin(2pi y/L), vy = -sin(2pi x/L), vz = cos(2pi x/L) + sin(2pi y/L) -> div v = 0 identically!
        for iz in 0..n {
            for iy in 0..n {
                let y = TAU * (iy as f64) / (n as f64);
                for ix in 0..n {
                    let x = TAU * (ix as f64) / (n as f64);
                    let idx = (iz * n + iy) * n + ix;
                    vx[idx] = y.sin();
                    vy[idx] = -x.sin();
                    vz[idx] = x.cos() + y.sin();
                }
            }
        }
        let (f_sol, f_comp, _, _) = helmholtz_hodge_fractions(&vx, &vy, &vz, n);
        assert!(
            f_sol > 0.999 && f_comp < 0.001,
            "Pure vortex field must be >99% solenoidal, got sol={f_sol}, comp={f_comp}"
        );

        // 2. Pure curl-free (compressive) gradient field: v = grad(cos(2pi x/L) + cos(4pi y/L) + sin(2pi z/L)).
        for iz in 0..n {
            let z = TAU * (iz as f64) / (n as f64);
            for iy in 0..n {
                let y = TAU * (iy as f64) / (n as f64);
                for ix in 0..n {
                    let x = TAU * (ix as f64) / (n as f64);
                    let idx = (iz * n + iy) * n + ix;
                    vx[idx] = -x.sin();
                    vy[idx] = -2.0 * (2.0 * y).sin();
                    vz[idx] = z.cos();
                }
            }
        }
        let (f_sol2, f_comp2, _, _) = helmholtz_hodge_fractions(&vx, &vy, &vz, n);
        assert!(
            f_comp2 > 0.999 && f_sol2 < 0.001,
            "Pure gradient field must be >99% compressive, got sol={f_sol2}, comp={f_comp2}"
        );
    }

    #[test]
    fn test_rk4_streamline_preserves_toroidal_flux_surface_radius() {
        let r0 = 8.0_f64;
        let pts = trace_rk4_streamline_fn([r0, 0.0, 0.0], 0.25, 100, 20.0, |p| [-p[1], p[0], 0.0]);
        assert!(pts.len() > 100);
        for p in &pts {
            let r = p[0].hypot(p[1]);
            assert!(
                (r - r0).abs() < 1.0e-3,
                "RK4 streamline drifted from circular flux surface: r={r} vs r0={r0}"
            );
            assert!(p[2].abs() < 1.0e-9);
        }
    }

    #[test]
    fn test_eb_parseval_theorem_and_full_pipeline() {
        let snap = generate_demo_mhd_dynamo(8_000);
        let req = MhdAnalysisRequest {
            grid_n: 16,
            lic_size: 64,
            num_streamlines: 12,
            ..Default::default()
        };
        let res = analyze_mhd_topology(&snap, &req);

        // Exact Parseval identity check between real-space and Fourier-space E_B.
        let rel_parseval = (res.turbulence.total_eb_real - res.turbulence.total_eb_spectral).abs()
            / res.turbulence.total_eb_real.max(1.0e-12);
        assert!(
            rel_parseval < 1.0e-9,
            "Parseval identity violated: real={} vs spectral={} (rel={rel_parseval})",
            res.turbulence.total_eb_real,
            res.turbulence.total_eb_spectral
        );
        assert!(!res.turbulence.bins.is_empty());
        assert!(!res.turbulence.radial_profile.is_empty());
        assert!(!res.streamlines.streamlines.is_empty());
        assert_eq!(res.lic.lic_texture.len(), 64 * 64);

        let csv = format_mhd_csv(&res);
        assert!(csv.contains("MHD_TURBULENCE_SPECTRUM"));
        assert!(csv.contains("FARADAY_RM_SYNTHESIS"));
        let latex = format_mhd_apj_latex(&res);
        assert!(latex.contains("\\begin{deluxetable}"));
        assert!(latex.contains("Brentjens"));
    }

    #[test]
    fn test_fft_3d_real_pair_and_parallel_yz_equivalence() {
        let n = 16usize;
        let total = n * n * n;
        let a: Vec<f64> = (0..total)
            .map(|i| ((i as f64) * 0.37).sin() + 0.5 * ((i as f64) * 0.13).cos())
            .collect();
        let b: Vec<f64> = (0..total)
            .map(|i| ((i as f64) * 0.29).cos() - 0.7 * ((i as f64) * 0.41).sin())
            .collect();

        // Sequential reference 3D real FFT (original single-threaded Y/Z passes)
        let ref_fft = |data: &[f64]| -> Vec<C64> {
            let mut grid: Vec<C64> = data.iter().map(|&v| C64::new(v, 0.0)).collect();
            for row in grid.chunks_mut(n) {
                fft_1d(row, false);
            }
            let mut line = vec![C64::default(); n];
            for iz in 0..n {
                let z_off = iz * n * n;
                for ix in 0..n {
                    for iy in 0..n {
                        line[iy] = grid[z_off + iy * n + ix];
                    }
                    fft_1d(&mut line, false);
                    for iy in 0..n {
                        grid[z_off + iy * n + ix] = line[iy];
                    }
                }
            }
            for iy in 0..n {
                for ix in 0..n {
                    for iz in 0..n {
                        line[iz] = grid[(iz * n + iy) * n + ix];
                    }
                    fft_1d(&mut line, false);
                    for iz in 0..n {
                        grid[(iz * n + iy) * n + ix] = line[iz];
                    }
                }
            }
            grid
        };

        let ref_a = ref_fft(&a);
        let ref_b = ref_fft(&b);
        let par_a = fft_3d_real(&a, n);
        let (pair_a, pair_b) = fft_3d_real_pair(&a, &b, n);

        let mut max_err_par = 0.0_f64;
        let mut max_err_pair_a = 0.0_f64;
        let mut max_err_pair_b = 0.0_f64;
        for i in 0..total {
            max_err_par = max_err_par.max(par_a[i].sub(ref_a[i]).norm());
            max_err_pair_a = max_err_pair_a.max(pair_a[i].sub(ref_a[i]).norm());
            max_err_pair_b = max_err_pair_b.max(pair_b[i].sub(ref_b[i]).norm());
        }
        assert!(
            max_err_par < 1e-11,
            "parallel fft_3d_real max_err={max_err_par:.3e}"
        );
        assert!(
            max_err_pair_a < 1e-11,
            "fft_3d_real_pair(A) max_err={max_err_pair_a:.3e}"
        );
        assert!(
            max_err_pair_b < 1e-11,
            "fft_3d_real_pair(B) max_err={max_err_pair_b:.3e}"
        );
    }

    #[test]
    fn test_fft_3d_real_pair_disparate_scales_zero_and_empty() {
        // 1. Guard n == 0 (must not underflow n - 1 or panic)
        let (empty_a, empty_b) = fft_3d_real_pair(&[], &[], 0);
        assert!(empty_a.is_empty());
        assert!(empty_b.is_empty());
        assert!(fft_3d_real(&[], 0).is_empty());

        let n = 8usize;
        let total = n * n * n;
        let zeros = vec![0.0_f64; total];
        let base_a: Vec<f64> = (0..total)
            .map(|i| ((i as f64) * 0.31).sin() + 0.4 * ((i as f64) * 0.17).cos())
            .collect();
        let base_b: Vec<f64> = (0..total)
            .map(|i| ((i as f64) * 0.23).cos() - 0.6 * ((i as f64) * 0.43).sin())
            .collect();

        // 2. Both-zero and one-zero short-circuits must yield exact 0.0 (zero leakage)
        let (za, zb) = fft_3d_real_pair(&zeros, &zeros, n);
        assert!(za.iter().all(|c| c.re == 0.0 && c.im == 0.0));
        assert!(zb.iter().all(|c| c.re == 0.0 && c.im == 0.0));

        let big_b: Vec<f64> = base_b.iter().map(|&v| v * 1.0e4).collect();
        let ref_big_b = fft_3d_real(&big_b, n);
        let (fa_zero, fb_big) = fft_3d_real_pair(&zeros, &big_b, n);
        assert!(
            fa_zero.iter().all(|c| c.re == 0.0 && c.im == 0.0),
            "all-zero A leaked non-zero Fourier modes when paired with large B"
        );
        for i in 0..total {
            assert_eq!(fb_big[i].re, ref_big_b[i].re);
            assert_eq!(fb_big[i].im, ref_big_b[i].im);
        }

        let (fa_big, fb_zero) = fft_3d_real_pair(&big_b, &zeros, n);
        assert!(
            fb_zero.iter().all(|c| c.re == 0.0 && c.im == 0.0),
            "all-zero B leaked non-zero Fourier modes when paired with large A"
        );
        for i in 0..total {
            assert_eq!(fa_big[i].re, ref_big_b[i].re);
            assert_eq!(fa_big[i].im, ref_big_b[i].im);
        }

        // 3. Disparate scales (15 orders of magnitude apart): scaled pairing preserves full precision
        let tiny_a: Vec<f64> = base_a.iter().map(|&v| v * 1.0e-12).collect();
        let huge_b: Vec<f64> = base_b.iter().map(|&v| v * 1.0e3).collect();
        let ref_tiny_a = fft_3d_real(&tiny_a, n);
        let ref_huge_b = fft_3d_real(&huge_b, n);
        let (pair_tiny_a, pair_huge_b) = fft_3d_real_pair(&tiny_a, &huge_b, n);

        let max_norm_a = ref_tiny_a.iter().map(|c| c.norm()).fold(0.0_f64, f64::max);
        let max_norm_b = ref_huge_b.iter().map(|c| c.norm()).fold(0.0_f64, f64::max);
        let mut max_rel_a = 0.0_f64;
        let mut max_rel_b = 0.0_f64;
        for i in 0..total {
            max_rel_a = max_rel_a.max(pair_tiny_a[i].sub(ref_tiny_a[i]).norm() / max_norm_a);
            max_rel_b = max_rel_b.max(pair_huge_b[i].sub(ref_huge_b[i]).norm() / max_norm_b);
        }
        assert!(
            max_rel_a < 1.0e-12,
            "disparate-scale A relative error too large: {max_rel_a:.3e}"
        );
        assert!(
            max_rel_b < 1.0e-12,
            "disparate-scale B relative error too large: {max_rel_b:.3e}"
        );

        // 4. Hydro-only cube (B = 0, |v| ~ 500 km/s) in compute_mhd_turbulence must have exact 0 magnetic power
        let cube = MhdCube3D {
            n,
            half_extent_kpc: 50.0,
            dx_kpc: 100.0 / (n as f64),
            bx_ug: zeros.clone(),
            by_ug: zeros.clone(),
            bz_ug: zeros.clone(),
            vx_kms: base_a.iter().map(|&v| v * 500.0).collect(),
            vy_kms: base_b.iter().map(|&v| v * 500.0).collect(),
            vz_kms: base_a.iter().map(|&v| -v * 250.0).collect(),
            nh_cm3: vec![1.0e-3; total],
            ne_cm3: vec![1.2e-3; total],
            temp_k: vec![1.0e6; total],
        };
        let turb = compute_mhd_turbulence(&cube);
        assert_eq!(
            turb.total_eb_spectral, 0.0,
            "hydro-only cube leaked spurious magnetic power into total_eb_spectral"
        );
        assert!(
            turb.bins.iter().all(|b| b.e_b == 0.0),
            "hydro-only cube leaked spurious magnetic power into eb_shell bins"
        );
    }

    #[test]
    fn test_fft_and_turbulence_reject_non_power_of_two_without_panic() {
        // Non-power-of-two 1D FFT must not panic OOB
        let mut buf = vec![C64::new(1.0, 0.0); 6];
        fft_1d(&mut buf, false);
        assert_eq!(buf.len(), 6);

        // Non-power-of-two Helmholtz-Hodge and mismatched lengths must return safe zeros
        let n = 6usize;
        let v = vec![1.0_f64; n * n * n];
        assert_eq!(helmholtz_hodge_fractions(&v, &v, &v, n), (0.0, 0.0, 0.0, 0.0));
        assert_eq!(helmholtz_hodge_fractions(&v[..4], &v, &v, 4), (0.0, 0.0, 0.0, 0.0));

        // Non-power-of-two MhdCube3D in compute_mhd_turbulence must return safe empty result
        let total = n * n * n;
        let bad_cube = MhdCube3D {
            n,
            half_extent_kpc: 50.0,
            dx_kpc: 100.0 / (n as f64),
            bx_ug: vec![1.0; total],
            by_ug: vec![0.0; total],
            bz_ug: vec![0.0; total],
            vx_kms: vec![10.0; total],
            vy_kms: vec![0.0; total],
            vz_kms: vec![0.0; total],
            nh_cm3: vec![1e-3; total],
            ne_cm3: vec![1e-3; total],
            temp_k: vec![1e6; total],
        };
        let turb = compute_mhd_turbulence(&bad_cube);
        assert!(turb.bins.is_empty());
        assert_eq!(turb.total_eb_spectral, 0.0);
    }

    #[test]
    fn test_deposit_mhd_grid_skips_nan_cells_without_poisoning_fft() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(128)).unwrap();
        // Inject NaN position, NaN velocity, and NaN B-field into distinct cells
        snap.x_kpc[0] = f32::NAN;
        snap.vx_kms[1] = f32::NAN;
        if snap.bx_ug.len() > 2 {
            snap.bx_ug[2] = f32::NAN;
        }
        let cube = deposit_mhd_grid(&snap, 8, Some(100.0));
        assert!(cube.bx_ug.iter().all(|v| v.is_finite()));
        assert!(cube.by_ug.iter().all(|v| v.is_finite()));
        assert!(cube.bz_ug.iter().all(|v| v.is_finite()));
        assert!(cube.vx_kms.iter().all(|v| v.is_finite()));
        assert!(cube.vy_kms.iter().all(|v| v.is_finite()));
        assert!(cube.vz_kms.iter().all(|v| v.is_finite()));

        let turb = compute_mhd_turbulence(&cube);
        assert!(turb.solenoidal_fraction.is_finite());
        assert!(turb.compressive_fraction.is_finite());
        assert!(turb.total_eb_spectral.is_finite());
        assert!(turb.bins.iter().all(|b| b.e_k.is_finite() && b.e_b.is_finite()));
    }

    #[test]
    fn test_run_rm_synthesis_rejects_inf_weight_and_freq() {
        let mut channels: Vec<RmChannelInput> = RmRadioBand::MeerkatL
            .channel_freqs_mhz()
            .into_iter()
            .take(32)
            .map(|f| {
                let lam = C_MS / (f * 1.0e6);
                let ang = 2.0 * 25.0 * lam * lam;
                RmChannelInput {
                    freq_mhz: f,
                    q: ang.cos(),
                    u: ang.sin(),
                    weight: 1.0,
                }
            })
            .collect();
        // Inject toxic non-finite weight and frequency channels
        channels.push(RmChannelInput {
            freq_mhz: 1200.0,
            q: 1.0,
            u: 0.0,
            weight: f64::INFINITY,
        });
        channels.push(RmChannelInput {
            freq_mhz: f64::INFINITY,
            q: 1.0,
            u: 0.0,
            weight: 1.0,
        });

        let res = run_rm_synthesis(
            &channels,
            RmRadioBand::MeerkatL,
            Some(200.0),
            Some(201),
            0.0,
            0.0,
            0.0,
            0.0,
            25.0,
        );
        assert_eq!(res.n_channels, 32);
        assert!(res.lambda0_sq_m2.is_finite());
        assert!(res.dirty_amp.iter().all(|v| v.is_finite()));
        assert!(res.clean_amp.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn deposit_mhd_grid_parallel_cic_and_double_buffer_diffusion_parity() {
        // Test both with and without explicit B-field (exercising hypot fallback vs atan2/sin/cos)
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(2_500)).unwrap();
        snap.bx_ug.clear();
        snap.by_ug.clear();
        snap.bz_ug.clear();
        let n = 16usize;
        let half_extent = 40.0_f64;

        let cube = deposit_mhd_grid(&snap, n, Some(half_extent));

        // Sequential reference implementation with atan2/sin/cos + per-pass clone
        let total = n * n * n;
        let dx = (2.0 * half_extent) / (n as f64);
        let mut w_sum = vec![0.0_f64; total];
        let mut bx = vec![0.0_f64; total];
        let mut by = vec![0.0_f64; total];
        let mut bz = vec![0.0_f64; total];
        let mut nh = vec![0.0_f64; total];
        let [cx, cy, cz] = snap.effective_center_kpc();
        for i in 0..snap.len() {
            let px = (snap.x_kpc[i] as f64) - cx;
            let py = (snap.y_kpc[i] as f64) - cy;
            let pz = (snap.z_kpc[i] as f64) - cz;
            if !px.is_finite()
                || !py.is_finite()
                || !pz.is_finite()
                || px.abs() >= half_extent
                || py.abs() >= half_extent
                || pz.abs() >= half_extent
            {
                continue;
            }
            let gx = ((px + half_extent) / dx - 0.5).clamp(0.0, (n - 1) as f64 - 1.0e-6);
            let gy = ((py + half_extent) / dx - 0.5).clamp(0.0, (n - 1) as f64 - 1.0e-6);
            let gz = ((pz + half_extent) / dx - 0.5).clamp(0.0, (n - 1) as f64 - 1.0e-6);
            let (ix0, iy0, iz0) = (gx.floor() as usize, gy.floor() as usize, gz.floor() as usize);
            let (tx, ty, tz) = (gx - ix0 as f64, gy - iy0 as f64, gz - iz0 as f64);
            let cell_nh = (snap.nh_cm3[i] as f64).max(1.0e-9);
            let cell_t = (snap.temp_k[i] as f64).max(100.0);
            let p_th = (cell_nh / (X_HYDROGEN * MU_IONIZED)) * K_B_ERG_K * cell_t;
            let b_eq_ug = ((8.0 * PI * 0.12 * p_th).max(0.0).sqrt() * 1.0e6).clamp(0.1, 30.0);
            let phi = py.atan2(px);
            let [cbx, cby, cbz] = [
                -b_eq_ug * phi.sin() * 0.9,
                b_eq_ug * phi.cos() * 0.9,
                b_eq_ug * 0.25 * (pz / (half_extent + 1.0)),
            ];
            let m_w = (snap.mass_msun[i] as f64).max(1.0);
            for dz in 0..=1 {
                let wz = if dz == 0 { 1.0 - tz } else { tz };
                let iz = (iz0 + dz).min(n - 1);
                for dy in 0..=1 {
                    let wy = if dy == 0 { 1.0 - ty } else { ty };
                    let iy = (iy0 + dy).min(n - 1);
                    for dx_i in 0..=1 {
                        let wx = if dx_i == 0 { 1.0 - tx } else { tx };
                        let ix = (ix0 + dx_i).min(n - 1);
                        let w = m_w * wx * wy * wz;
                        let idx = (iz * n + iy) * n + ix;
                        w_sum[idx] += w;
                        bx[idx] += w * cbx;
                        by[idx] += w * cby;
                        bz[idx] += w * cbz;
                        nh[idx] += w * cell_nh;
                    }
                }
            }
        }
        for idx in 0..total {
            if w_sum[idx] > 0.0 {
                let inv = 1.0 / w_sum[idx];
                bx[idx] *= inv;
                by[idx] *= inv;
                bz[idx] *= inv;
                nh[idx] *= inv;
            }
        }
        for _ in 0..2 {
            let (wp, bxp, byp, bzp, nhp) =
                (w_sum.clone(), bx.clone(), by.clone(), bz.clone(), nh.clone());
            for iz in 0..n {
                for iy in 0..n {
                    for ix in 0..n {
                        let idx = (iz * n + iy) * n + ix;
                        if wp[idx] > 0.0 {
                            continue;
                        }
                        let mut cnt = 0.0;
                        let mut acc = [0.0; 4];
                        for (nx, ny, nz) in [
                            (ix.saturating_sub(1), iy, iz),
                            ((ix + 1).min(n - 1), iy, iz),
                            (ix, iy.saturating_sub(1), iz),
                            (ix, (iy + 1).min(n - 1), iz),
                            (ix, iy, iz.saturating_sub(1)),
                            (ix, iy, (iz + 1).min(n - 1)),
                        ] {
                            let nidx = (nz * n + ny) * n + nx;
                            if wp[nidx] > 0.0 {
                                cnt += 1.0;
                                acc[0] += bxp[nidx];
                                acc[1] += byp[nidx];
                                acc[2] += bzp[nidx];
                                acc[3] += nhp[nidx];
                            }
                        }
                        if cnt > 0.0 {
                            let inv = 1.0 / cnt;
                            w_sum[idx] = 1.0;
                            bx[idx] = acc[0] * inv;
                            by[idx] = acc[1] * inv;
                            bz[idx] = acc[2] * inv;
                            nh[idx] = acc[3] * inv;
                        } else {
                            nh[idx] = 1.0e-5;
                        }
                    }
                }
            }
        }

        for idx in 0..total {
            assert!(
                (cube.bx_ug[idx] - bx[idx]).abs() <= 1.0e-12 * bx[idx].abs().max(1.0),
                "bx[{idx}]: {} vs {}",
                cube.bx_ug[idx],
                bx[idx]
            );
            assert!(
                (cube.by_ug[idx] - by[idx]).abs() <= 1.0e-12 * by[idx].abs().max(1.0),
                "by[{idx}]: {} vs {}",
                cube.by_ug[idx],
                by[idx]
            );
            assert!(
                (cube.bz_ug[idx] - bz[idx]).abs() <= 1.0e-12 * bz[idx].abs().max(1.0),
                "bz[{idx}]: {} vs {}",
                cube.bz_ug[idx],
                bz[idx]
            );
            assert!(
                (cube.nh_cm3[idx] - nh[idx]).abs() <= 1.0e-12 * nh[idx].abs().max(1.0),
                "nh[{idx}]: {} vs {}",
                cube.nh_cm3[idx],
                nh[idx]
            );
        }
    }

    #[test]
    fn batch13_fft3d_tiled_transpose_and_pair_parity() {
        // Exercise n = 32 (2x2 tiles of 16x16) to verify tiled transpose + cached plan accuracy.
        let n = 32usize;
        let total = n * n * n;
        let mut rng = 0xB13A_0001_u64;
        let a: Vec<f64> = (0..total).map(|_| rand_u01(&mut rng) * 2.0 - 1.0).collect();
        let b: Vec<f64> = (0..total).map(|_| (rand_u01(&mut rng) * 2.0 - 1.0) * 1.0e-3).collect();

        let fa_single = fft_3d_real(&a, n);
        let fb_single = fft_3d_real(&b, n);
        let (fa_pair, fb_pair) = fft_3d_real_pair(&a, &b, n);

        assert_eq!(fa_single.len(), total);
        assert_eq!(fa_pair.len(), total);
        let mut parseval_a_k = 0.0_f64;
        let mut parseval_a_r = 0.0_f64;
        for i in 0..total {
            assert!((fa_single[i].re - fa_pair[i].re).abs() <= 1.0e-10);
            assert!((fa_single[i].im - fa_pair[i].im).abs() <= 1.0e-10);
            assert!((fb_single[i].re - fb_pair[i].re).abs() <= 1.0e-12);
            assert!((fb_single[i].im - fb_pair[i].im).abs() <= 1.0e-12);
            parseval_a_k += fa_single[i].norm_sq();
            parseval_a_r += a[i] * a[i];
        }
        let rel_parseval = (parseval_a_k / (total as f64) - parseval_a_r).abs() / parseval_a_r;
        assert!(rel_parseval <= 1.0e-12, "Parseval error: {rel_parseval}");
    }

    #[test]
    fn batch13_current_helicity_and_fused_turbulence_parity() {
        let snap = GasSnapshot::generate_synthetic_cgm(256, 77);
        let cube = deposit_mhd_grid(&snap, 16, None);
        let (j_fast, h_fast) = cube.compute_current_and_helicity();

        // Scalar reference using hypot
        let n = cube.n;
        let inv_2dx_cm = 1.0 / (2.0 * cube.dx_kpc * KPC_TO_CM);
        let pref = C_CMS / (4.0 * PI) * 1.0e-6;
        let scale_j = 1.0e18;
        for iz in 0..n {
            let izm = (iz + n - 1) % n;
            let izp = (iz + 1) % n;
            for iy in 0..n {
                let iym = (iy + n - 1) % n;
                let iyp = (iy + 1) % n;
                for ix in 0..n {
                    let ixm = (ix + n - 1) % n;
                    let ixp = (ix + 1) % n;
                    let dbz_dy = (cube.bz_ug[cube.idx(ix, iyp, iz)] - cube.bz_ug[cube.idx(ix, iym, iz)]) * inv_2dx_cm;
                    let dby_dz = (cube.by_ug[cube.idx(ix, iy, izp)] - cube.by_ug[cube.idx(ix, iy, izm)]) * inv_2dx_cm;
                    let dbx_dz = (cube.bx_ug[cube.idx(ix, iy, izp)] - cube.bx_ug[cube.idx(ix, iy, izm)]) * inv_2dx_cm;
                    let dbz_dx = (cube.bz_ug[cube.idx(ixp, iy, iz)] - cube.bz_ug[cube.idx(ixm, iy, iz)]) * inv_2dx_cm;
                    let dby_dx = (cube.by_ug[cube.idx(ixp, iy, iz)] - cube.by_ug[cube.idx(ixm, iy, iz)]) * inv_2dx_cm;
                    let dbx_dy = (cube.bx_ug[cube.idx(ix, iyp, iz)] - cube.bx_ug[cube.idx(ix, iym, iz)]) * inv_2dx_cm;
                    let jx = pref * (dbz_dy - dby_dz);
                    let jy = pref * (dbx_dz - dbz_dx);
                    let jz = pref * (dby_dx - dbx_dy);
                    let idx = cube.idx(ix, iy, iz);
                    let jm_ref = jx.hypot(jy).hypot(jz) * scale_j;
                    let hc_ref = (jx * cube.bx_ug[idx] + jy * cube.by_ug[idx] + jz * cube.bz_ug[idx]) * scale_j;
                    assert!((j_fast[idx] - jm_ref).abs() <= 1.0e-12 * jm_ref.abs().max(1.0));
                    assert!((h_fast[idx] - hc_ref).abs() <= 1.0e-12 * hc_ref.abs().max(1.0));
                }
            }
        }

        // Verify fused turbulence real-space reductions against per-voxel helper methods.
        let turb = compute_mhd_turbulence(&cube);
        let total = n * n * n;
        let mut beta_log_ref = 0.0_f64;
        let mut ma_ref = 0.0_f64;
        let mut ms_ref = 0.0_f64;
        for idx in 0..total {
            beta_log_ref += cube.plasma_beta(idx).ln();
            ma_ref += cube.alfven_mach(idx);
            let v_kms = (cube.vx_kms[idx].powi(2) + cube.vy_kms[idx].powi(2) + cube.vz_kms[idx].powi(2)).sqrt();
            ms_ref += (v_kms / cube.sound_speed_kms(idx)).clamp(0.0, 200.0);
        }
        let mean_beta_ref = (beta_log_ref / (total as f64)).exp();
        let mean_ma_ref = ma_ref / (total as f64);
        let mean_ms_ref = ms_ref / (total as f64);
        assert!((turb.mean_beta - mean_beta_ref).abs() <= 1.0e-11 * mean_beta_ref.max(1.0));
        assert!((turb.mean_alfven_mach - mean_ma_ref).abs() <= 1.0e-11 * mean_ma_ref.max(1.0));
        assert!((turb.mean_sonic_mach - mean_ms_ref).abs() <= 1.0e-11 * mean_ms_ref.max(1.0));
        assert!(!turb.radial_profile.is_empty());
    }

    #[test]
    fn batch13_lic_2d_hann_table_and_percentile_selection() {
        let n = 32usize;
        let vx: Vec<f64> = (0..n * n).map(|i| (i % n) as f64 - 16.0).collect();
        let vy: Vec<f64> = (0..n * n).map(|i| -((i / n) as f64 - 16.0)).collect();
        let lic_a = compute_lic_2d(&vx, &vy, n, 24, 12345);
        let lic_b = compute_lic_2d(&vx, &vy, n, 24, 12345);
        assert_eq!(lic_a, lic_b);
        assert_eq!(lic_a.len(), n * n);
        assert!(lic_a.iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0));
    }

    #[test]
    fn batch42_mhd_topology_golden_parity() {
        // 1. Verify coarse RM precomputation & flat par_chunks_mut slice parity against direct LOS RM
        let snap = generate_demo_mhd_dynamo(4_000);
        let cube = deposit_mhd_grid(&snap, 16, None);
        let (j_mag, _) = cube.compute_current_and_helicity();
        let slice = compute_mhd_lic_slice(&cube, &j_mag, SliceAxis::Z, 0.0, 48, 12);
        let dl_pc = cube.dx_kpc * KPC_TO_PC;
        let nf = cube.n as f64;
        for py in [0usize, 11, 24, 47] {
            let iv0 = (((py as f64 + 0.5) / 48.0) * (nf - 1.0)).floor() as usize;
            for px in [0usize, 15, 31, 47] {
                let iu0 = (((px as f64 + 0.5) / 48.0) * (nf - 1.0)).floor() as usize;
                let mut ref_rm = 0.0;
                for iw in 0..cube.n {
                    let idx = cube.idx(iu0, iv0, iw);
                    ref_rm += RM_PREFACTOR * cube.ne_cm3[idx] * cube.bz_ug[idx] * dl_pc;
                }
                let got_rm = slice.rm_map_rad_m2[py * 48 + px] as f64;
                assert!(
                    (got_rm - ref_rm).abs() <= 1e-5 * ref_rm.abs().max(1.0),
                    "RM mismatch at ({px},{py}): got {got_rm}, ref {ref_rm}"
                );
            }
        }

        // 2. Verify cluster generator determinism & finiteness
        let cl1 = generate_demo_mhd_cluster(4_000);
        let cl2 = generate_demo_mhd_cluster(4_000);
        assert_eq!(cl1.bx_ug, cl2.bx_ug);
        assert_eq!(cl1.nh_cm3, cl2.nh_cm3);
        assert!(cl1.bx_ug.iter().all(|v| v.is_finite()));

        // 3. Verify RK4 streamline parity on a circular azimuthal field (exact circle)
        let pts = trace_rk4_streamline_fn([5.0, 0.0, 0.0], 0.25, 20, 20.0, |p| [-p[1], p[0], 0.0]);
        assert!(pts.len() >= 20);
        for p in &pts {
            let r = (p[0] * p[0] + p[1] * p[1]).sqrt();
            assert!((r - 5.0).abs() <= 1e-5, "RK4 circle drift: r={r}");
        }
    }

    #[test]
    fn test_w146_684_spectral_helmholtz_orthogonal_norms_parity() {
        let snap = generate_demo_mhd_dynamo(4_000);
        let cube = deposit_mhd_grid(&snap, 16, None);
        let got = compute_mhd_turbulence(&cube);

        // Verify Parseval identity and exact parity with explicit component Helmholtz-Hodge decomposition.
        let n = cube.n;
        let total = n * n * n;
        let inv_n6 = 1.0 / ((total as f64) * (total as f64));
        let (fbx, fby) = fft_3d_real_pair(&cube.bx_ug, &cube.by_ug, n);
        let (fbz, fvx) = fft_3d_real_pair(&cube.bz_ug, &cube.vx_kms, n);
        let (fvy, fvz) = fft_3d_real_pair(&cube.vy_kms, &cube.vz_kms, n);

        let n_shells = n / 2;
        let mut ref_eb = vec![0.0_f64; n_shells + 1];
        let mut ref_ek_sol = vec![0.0_f64; n_shells + 1];
        let mut ref_ek_comp = vec![0.0_f64; n_shells + 1];
        let mut ref_total_eb = 0.0_f64;
        let mut ref_total_sol = 0.0_f64;
        let mut ref_total_comp = 0.0_f64;
        let half_n = (n / 2) as isize;
        for iz in 0..n {
            let kz = if (iz as isize) <= half_n { iz as f64 } else { (iz as isize - n as isize) as f64 };
            for iy in 0..n {
                let ky = if (iy as isize) <= half_n { iy as f64 } else { (iy as isize - n as isize) as f64 };
                for ix in 0..n {
                    let kx = if (ix as isize) <= half_n { ix as f64 } else { (ix as isize - n as isize) as f64 };
                    let k2 = kx * kx + ky * ky + kz * kz;
                    let idx = (iz * n + iy) * n + ix;
                    let eb_mode = 0.5 * (fbx[idx].norm_sq() + fby[idx].norm_sq() + fbz[idx].norm_sq()) * inv_n6;
                    ref_total_eb += eb_mode;
                    if k2 == 0.0 {
                        continue;
                    }
                    let fx = fvx[idx];
                    let fy = fvy[idx];
                    let fz = fvz[idx];
                    let dot_re = (kx * fx.re + ky * fy.re + kz * fz.re) / k2;
                    let dot_im = (kx * fx.im + ky * fy.im + kz * fz.im) / k2;
                    let cx = C64::new(kx * dot_re, kx * dot_im);
                    let cy = C64::new(ky * dot_re, ky * dot_im);
                    let cz = C64::new(kz * dot_re, kz * dot_im);
                    let sx = fx.sub(cx);
                    let sy = fy.sub(cy);
                    let sz = fz.sub(cz);
                    let ec = 0.5 * (cx.norm_sq() + cy.norm_sq() + cz.norm_sq()) * inv_n6;
                    let es = 0.5 * (sx.norm_sq() + sy.norm_sq() + sz.norm_sq()) * inv_n6;
                    ref_total_sol += es;
                    ref_total_comp += ec;
                    let shell = k2.sqrt().round() as usize;
                    if shell >= 1 && shell <= n_shells {
                        ref_eb[shell] += eb_mode;
                        ref_ek_sol[shell] += es;
                        ref_ek_comp[shell] += ec;
                    }
                }
            }
        }
        let check_rel = |label: &str, a: f64, b: f64| {
            let rel = (a - b).abs() / b.abs().max(1e-30);
            assert!(rel <= 1e-12, "{label}: got {a} vs ref {b} (rel={rel:e})");
        };
        check_rel("total_eb_spectral", got.total_eb_spectral, ref_total_eb);
        let ek_tot = (ref_total_sol + ref_total_comp).max(1e-30);
        check_rel("solenoidal_fraction", got.solenoidal_fraction, ref_total_sol / ek_tot);
        check_rel("compressive_fraction", got.compressive_fraction, ref_total_comp / ek_tot);
        for bin in &got.bins {
            let s = bin.k_index;
            check_rel("e_b", bin.e_b, ref_eb[s]);
            check_rel("e_k_sol", bin.e_k_sol, ref_ek_sol[s]);
            check_rel("e_k_comp", bin.e_k_comp, ref_ek_comp[s]);
            check_rel("e_k", bin.e_k, ref_ek_sol[s] + ref_ek_comp[s]);
        }
    }
}
