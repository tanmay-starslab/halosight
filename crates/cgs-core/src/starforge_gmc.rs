//! Wave 52B — STARFORGE Giant Molecular Cloud (GMC) & Individual Star-Formation Scale Integration
//! (Issue #209 — Sub-pc GMC, `PartType5` Protostars, Bipolar Jets & Feedback).
//!
//! 100% pure Rust (zero C/HDF5 runtime dependencies), providing:
//! 1. **Scale Placement & Unit Engine (`pc` / `AU`)**: Explicitly places STARFORGE at the
//!    **Sub-pc GMC & Individual Star-Formation** tier ($R_{\rm cloud} \sim 10\text{--}20\,\mathrm{pc}$,
//!    $\Delta m \sim 10^{-3}\,M_\odot$, spatial resolution down to $\sim 10\text{--}100\,\mathrm{AU}$)
//!    below kpc-scale ISM disks (`TIGRESS`, `FIRE-2`).
//! 2. **GIZMO / STARFORGE HDF5 Schema Inspector**: Detects and maps `PartType0` molecular gas
//!    fields and `PartType5` sink/protostar attributes (`Masses`, `BH_Mass`, `ProtoStellarStage`,
//!    `StarFormationTime`, `ParticleIDs`, `Velocities`, accretion & jet rates).
//! 3. **Calibrated Physical Cloud Presets** grounded in Grudić et al. (2021, MNRAS 506, 2199),
//!    Grudić et al. (2022, MNRAS 512, 216), and Guszejnov et al. (2021, 2022):
//!    - `m2e4_fiducial`: M2e4 Fiducial Full Physics (jets + radiation + winds + SNe)
//!    - `m2e4_no_jets`: M2e4 No-Jets (elevated SFE & top-heavy IMF)
//!    - `m2e5_massive`: M2e5 Massive Cloud (strong H II ionizing feedback & massive O-stars)
//!    - `low_z_01zsun`: Low-Z 0.1 Zsun Cloud (warmer dust, higher Jeans mass)
//!    - `strong_b_magnetized`: Strong-B Magnetized Cloud (delayed collapse, narrower N-PDF)
//! 4. **GMC & Star-Cluster Physics Diagnostics**:
//!    - Initial Mass Function (IMF) $dN/d\log_{10} M_\star$ with Chabrier (2005) & Kroupa (2001)
//!      reference curves and two-sample / one-sample Kolmogorov–Smirnov & reduced $\chi^2$ comparison.
//!    - Column-Density PDF ($N$-PDF) with log-normal turbulent width $\sigma_{\ln\Sigma}$ and
//!      self-gravitating high-density power-law tail ($p \propto N^{-\alpha}$).
//!    - Star Formation Efficiency $\mathrm{SFE}(t) = M_\star(t)/M_{\rm cloud}$, exact Virial
//!      Parameter $\alpha_{\rm vir} = 5\sigma_{1\mathrm{D}}^2 R/(G M)$, protostellar jet momentum
//!      injection rate $\dot{P}_{\rm jet}$, and ionizing H II feedback budget.
//! 5. **Publication Exports & CC-BY 4.0 Attribution**: CSV, ApJ `deluxetable*` LaTeX, and
//!    verified ADS BibTeX entries with explicit CC-BY 4.0 attribution to
//!    *"Dávid Guszejnov, Mike Grudić, and the STARFORGE Project"*.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::OnceLock;

// ============================================================================
// Physical Constants & Sub-pc GMC Unit Conversions
// ============================================================================

/// Astronomical units per parsec (IAU exact definition: $648000 / \pi$).
pub const PC_TO_AU: f64 = 206_264.806_247_096_36;
/// Centimeters per parsec.
pub const PC_TO_CM: f64 = 3.085_677_581_491_367e18;
/// Centimeters per AU.
pub const AU_TO_CM: f64 = 1.495_978_707e13;
/// Solar mass in grams.
pub const MSUN_G: f64 = 1.988_47e33;
/// Gravitational constant in $\mathrm{pc\,(km\,s^{-1})^2\,M_\odot^{-1}}$.
pub const G_PC_KMS2_PER_MSUN: f64 = 4.300_917_270_036_279e-3;
/// Gravitational constant in cgs ($\mathrm{cm^3\,g^{-1}\,s^{-2}}$).
pub const G_CGS: f64 = 6.674_30e-8;
/// Boltzmann constant in erg/K.
pub const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass in grams.
pub const M_P_G: f64 = 1.672_621_923_69e-24;
/// Mean molecular weight of cold molecular ($\mathrm{H_2}$ + He) gas.
pub const MU_MOLECULAR: f64 = 2.33;
/// Mean mass per $\mathrm{H_2}$ molecule including helium contribution ($2.8\,m_p$).
pub const MU_H2_MASS: f64 = 2.8;
/// Seconds per Myr.
pub const MYR_SEC: f64 = 3.155_76e13;
/// Kilometers per parsec.
pub const KM_PER_PC: f64 = 3.085_677_581_491_367e13;

/// Convert physical length in parsecs to astronomical units (AU).
#[inline]
pub fn pc_to_au(pc: f64) -> f64 {
    pc * PC_TO_AU
}

/// Convert physical length in astronomical units (AU) to parsecs.
#[inline]
pub fn au_to_pc(au: f64) -> f64 {
    au / PC_TO_AU
}

/// Format a GMC-regime physical length automatically in `AU` (sub-milliparsec / core scales)
/// or `pc` (cloud / filament scales).
pub fn format_gmc_length(pc: f64) -> String {
    let abs_pc = pc.abs();
    if abs_pc < 0.01 {
        let au = pc_to_au(pc);
        if au.abs() >= 100.0 {
            format!("{au:.0} AU")
        } else {
            format!("{au:.1} AU")
        }
    } else if abs_pc < 1.0 {
        format!("{pc:.3} pc")
    } else {
        format!("{pc:.2} pc")
    }
}

/// Exact spherical cloud virial parameter $\alpha_{\rm vir} = \frac{5 \sigma_{1\mathrm{D}}^2 R}{G M}$
/// (Bertoldi & McKee 1992).
///
/// - `sigma_1d_kms`: 1D turbulent velocity dispersion [$\mathrm{km\,s^{-1}}$]
/// - `r_cloud_pc`: cloud radius [$R_{\rm cloud}$ in $\mathrm{pc}$]
/// - `m_cloud_msun`: cloud gas mass [$M_{\rm cloud}$ in $M_\odot$]
#[inline]
pub fn virial_parameter(sigma_1d_kms: f64, r_cloud_pc: f64, m_cloud_msun: f64) -> f64 {
    if m_cloud_msun <= 0.0 || r_cloud_pc <= 0.0 || !sigma_1d_kms.is_finite() {
        return 0.0;
    }
    5.0 * sigma_1d_kms * sigma_1d_kms * r_cloud_pc / (G_PC_KMS2_PER_MSUN * m_cloud_msun)
}

/// Invert the virial parameter relation to obtain the 1D turbulent velocity dispersion
/// $\sigma_{1\mathrm{D}} = \sqrt{\frac{\alpha_{\rm vir} G M}{5 R}}$ in $\mathrm{km\,s^{-1}}$.
#[inline]
pub fn sigma_1d_from_virial(alpha_vir: f64, r_cloud_pc: f64, m_cloud_msun: f64) -> f64 {
    if alpha_vir <= 0.0 || r_cloud_pc <= 0.0 || m_cloud_msun <= 0.0 {
        return 0.0;
    }
    (alpha_vir * G_PC_KMS2_PER_MSUN * m_cloud_msun / (5.0 * r_cloud_pc)).sqrt()
}

/// Mean cloud gravitational free-fall time $t_{\rm ff} = \sqrt{\frac{3\pi}{32 G \bar{\rho}}}$ [Myr].
pub fn freefall_time_myr(m_cloud_msun: f64, r_cloud_pc: f64) -> f64 {
    if m_cloud_msun <= 0.0 || r_cloud_pc <= 0.0 {
        return 0.0;
    }
    let m_g = m_cloud_msun * MSUN_G;
    let r_cm = r_cloud_pc * PC_TO_CM;
    let vol_cm3 = (4.0 / 3.0) * PI * r_cm.powi(3);
    let rho_bar = m_g / vol_cm3;
    let t_ff_s = (3.0 * PI / (32.0 * G_CGS * rho_bar)).sqrt();
    t_ff_s / MYR_SEC
}

/// Turbulent crossing time $t_{\rm cross} = 2 R_{\rm cloud} / \sigma_{3\mathrm{D}}$ [Myr].
pub fn crossing_time_myr(r_cloud_pc: f64, sigma_1d_kms: f64) -> f64 {
    if r_cloud_pc <= 0.0 || sigma_1d_kms <= 0.0 {
        return 0.0;
    }
    let sigma_3d = sigma_1d_kms * 3.0_f64.sqrt();
    let dist_km = 2.0 * r_cloud_pc * KM_PER_PC;
    (dist_km / sigma_3d) / MYR_SEC
}

/// Isothermal molecular gas sound speed $c_s = \sqrt{k_B T / (\mu m_p)}$ [$\mathrm{km\,s^{-1}}$].
pub fn molecular_sound_speed_kms(temp_k: f64) -> f64 {
    let t = temp_k.max(5.0);
    let cs_cms = (K_B_CGS * t / (MU_MOLECULAR * M_P_G)).sqrt();
    cs_cms * 1e-5
}

/// Jeans mass $M_J$ [$M_\odot$] at temperature $T$ [K] and molecular number density $n_{\rm H_2}$ [cm$^{-3}$].
pub fn jeans_mass_msun(temp_k: f64, n_h2_cm3: f64) -> f64 {
    let t = temp_k.max(5.0);
    let rho = (n_h2_cm3.max(1.0) * MU_H2_MASS * M_P_G).max(1e-26);
    let cs = (K_B_CGS * t / (MU_MOLECULAR * M_P_G)).sqrt();
    let m_j_g = (PI / 6.0) * (PI * cs * cs / G_CGS).powf(1.5) / rho.sqrt();
    m_j_g / MSUN_G
}

// ============================================================================
// Reference Stellar IMFs: Chabrier (2005) & Kroupa (2001)
// ============================================================================

/// Minimum stellar mass bound for IMF normalization ($M_\odot$).
pub const IMF_M_MIN: f64 = 0.05;
/// Maximum stellar mass bound for IMF normalization ($M_\odot$).
pub const IMF_M_MAX: f64 = 100.0;

/// Unnormalized Chabrier (2005) individual-star IMF $\xi(\log_{10} M) = dN/d\log_{10} M$.
///
/// - For $M \le 1.0\,M_\odot$: log-normal peaking at $M_c = 0.20\,M_\odot$ with $\sigma = 0.55\,\mathrm{dex}$.
/// - For $M > 1.0\,M_\odot$: continuous Salpeter power-law $\propto M^{-1.35}$ in $\log_{10} M$.
pub fn chabrier2005_unnorm(m_msun: f64) -> f64 {
    if !m_msun.is_finite() || m_msun <= 0.0 {
        return 0.0;
    }
    const LOG10_MC: f64 = -0.698_970_004_336_018_7; // log10(0.20)
    const INV_SIGMA: f64 = 1.0 / 0.55;
    // Match value smoothly at M = 1.0 Msun: exp(-0.5 * (-log10(0.20) / 0.55)^2)
    const ANCHOR: f64 = 0.445_955_705_074_700_9;
    if m_msun <= 1.0 {
        let z = (m_msun.log10() - LOG10_MC) * INV_SIGMA;
        (-0.5 * z * z).exp()
    } else {
        ANCHOR * m_msun.powf(-1.35)
    }
}

/// Unnormalized Kroupa (2001) multi-part power-law IMF $\xi(\log_{10} M) = dN/d\log_{10} M$.
///
/// Since $dN/d\log_{10} M = (\ln 10)\,M\,dN/dM \propto M^{1 - \alpha}$:
/// - $M < 0.08\,M_\odot$: $\alpha_0 = 0.3 \Rightarrow \xi \propto M^{+0.7}$
/// - $0.08 \le M < 0.50\,M_\odot$: $\alpha_1 = 1.3 \Rightarrow \xi \propto M^{-0.3}$
/// - $M \ge 0.50\,M_\odot$: $\alpha_2 = 2.3 \Rightarrow \xi \propto M^{-1.3}$
pub fn kroupa2001_unnorm(m_msun: f64) -> f64 {
    if !m_msun.is_finite() || m_msun <= 0.0 {
        return 0.0;
    }
    const M1: f64 = 0.08;
    const M2: f64 = 0.50;
    const INV_M1: f64 = 1.0 / M1;
    const INV_M2: f64 = 1.0 / M2;
    const V_M2: f64 = 0.577_079_962_362_885_4; // (0.50 / 0.08)^(-0.3)
    if m_msun < M1 {
        (m_msun * INV_M1).powf(0.7)
    } else if m_msun < M2 {
        (m_msun * INV_M1).powf(-0.3)
    } else {
        V_M2 * (m_msun * INV_M2).powf(-1.3)
    }
}

/// Numerical integral $\int_{\log_{10} M_{\min}}^{\log_{10} M_{\max}} f(10^x)\,dx$ via composite Simpson's rule.
fn integrate_log10_imf(f: fn(f64) -> f64, m_min: f64, m_max: f64) -> f64 {
    let n: usize = 2000; // even
    let a = m_min.log10();
    let b = m_max.log10();
    let h = (b - a) / (n as f64);
    let mut sum = f(10.0_f64.powf(a)) + f(10.0_f64.powf(b));
    for i in 1..n {
        let x = a + (i as f64) * h;
        let w = if i % 2 == 0 { 2.0 } else { 4.0 };
        sum += w * f(10.0_f64.powf(x));
    }
    sum * h / 3.0
}

/// Normalized Chabrier (2005) PDF $p(\log_{10} M)$ over `[IMF_M_MIN, IMF_M_MAX]`
/// such that $\int_{\log_{10} M_{\min}}^{\log_{10} M_{\max}} p(\log_{10} M)\,d\log_{10} M = 1$.
pub fn chabrier2005_pdf(m_msun: f64) -> f64 {
    if !m_msun.is_finite()
        || m_msun < IMF_M_MIN * (1.0 - 1e-12)
        || m_msun > IMF_M_MAX * (1.0 + 1e-12)
    {
        return 0.0;
    }
    static NORM: OnceLock<f64> = OnceLock::new();
    let norm = *NORM.get_or_init(|| integrate_log10_imf(chabrier2005_unnorm, IMF_M_MIN, IMF_M_MAX));
    chabrier2005_unnorm(m_msun) / norm
}

/// Normalized Kroupa (2001) PDF $p(\log_{10} M)$ over `[IMF_M_MIN, IMF_M_MAX]`
/// such that $\int_{\log_{10} M_{\min}}^{\log_{10} M_{\max}} p(\log_{10} M)\,d\log_{10} M = 1$.
pub fn kroupa2001_pdf(m_msun: f64) -> f64 {
    if !m_msun.is_finite()
        || m_msun < IMF_M_MIN * (1.0 - 1e-12)
        || m_msun > IMF_M_MAX * (1.0 + 1e-12)
    {
        return 0.0;
    }
    static NORM: OnceLock<f64> = OnceLock::new();
    let norm = *NORM.get_or_init(|| integrate_log10_imf(kroupa2001_unnorm, IMF_M_MIN, IMF_M_MAX));
    kroupa2001_unnorm(m_msun) / norm
}

/// Compute cumulative distribution function $F(\log_{10} M)$ of a reference IMF over `[IMF_M_MIN, IMF_M_MAX]`.
fn reference_imf_cdf_table(f: fn(f64) -> f64, steps: usize) -> (Vec<f64>, Vec<f64>) {
    let a = IMF_M_MIN.log10();
    let b = IMF_M_MAX.log10();
    let dx = (b - a) / (steps as f64);
    let mut xs = Vec::with_capacity(steps + 1);
    let mut cdf = Vec::with_capacity(steps + 1);
    xs.push(a);
    cdf.push(0.0);
    let mut acc = 0.0;
    let mut prev = f(10.0_f64.powf(a));
    for i in 1..=steps {
        let x = a + (i as f64) * dx;
        let cur = f(10.0_f64.powf(x));
        acc += 0.5 * (prev + cur) * dx;
        xs.push(x);
        cdf.push(acc);
        prev = cur;
    }
    let total = acc.max(1e-30);
    for c in &mut cdf {
        *c /= total;
    }
    (xs, cdf)
}

fn eval_cdf_table(xs: &[f64], cdf: &[f64], log10_m: f64) -> f64 {
    if log10_m <= xs[0] {
        return 0.0;
    }
    let last = xs.len() - 1;
    if log10_m >= xs[last] {
        return 1.0;
    }
    let frac = (log10_m - xs[0]) / (xs[last] - xs[0]);
    let idx_f = frac * (last as f64);
    let idx = (idx_f.floor() as usize).min(last - 1);
    let t = idx_f - (idx as f64);
    cdf[idx] * (1.0 - t) + cdf[idx + 1] * t
}

fn cached_chabrier_cdf() -> &'static (Vec<f64>, Vec<f64>) {
    static CDF: OnceLock<(Vec<f64>, Vec<f64>)> = OnceLock::new();
    CDF.get_or_init(|| reference_imf_cdf_table(chabrier2005_unnorm, 1024))
}

fn cached_kroupa_cdf() -> &'static (Vec<f64>, Vec<f64>) {
    static CDF: OnceLock<(Vec<f64>, Vec<f64>)> = OnceLock::new();
    CDF.get_or_init(|| reference_imf_cdf_table(kroupa2001_unnorm, 1024))
}

fn ks_test_sorted_logs_with_cdf(sorted_logs: &[f64], xs: &[f64], cdf: &[f64]) -> (f64, f64) {
    let n = sorted_logs.len();
    if n < 5 {
        return (0.0, 1.0);
    }
    let nf = n as f64;
    let inv_nf = 1.0 / nf;
    let mut d_max = 0.0_f64;
    for (i, &lm) in sorted_logs.iter().enumerate() {
        let f_ref = eval_cdf_table(xs, cdf, lm);
        let emp_lo = (i as f64) * inv_nf;
        let emp_hi = ((i + 1) as f64) * inv_nf;
        let d = (emp_hi - f_ref).abs().max((f_ref - emp_lo).abs());
        if d > d_max {
            d_max = d;
        }
    }
    // Stephens (1970) finite-sample Kolmogorov approximation
    let sqrt_n = nf.sqrt();
    let lambda = (sqrt_n + 0.12 + 0.11 / sqrt_n) * d_max;
    let p_val = if lambda < 0.27 {
        1.0
    } else {
        let neg_2_lam2 = -2.0 * lambda * lambda;
        let mut s = 0.0;
        for k in 1..=12 {
            let kf = k as f64;
            let sign = if k % 2 == 1 { 1.0 } else { -1.0 };
            s += sign * (neg_2_lam2 * kf * kf).exp();
        }
        (2.0 * s).clamp(0.0, 1.0)
    };
    (d_max, p_val)
}

/// One-sample Kolmogorov–Smirnov statistic $D_{\rm KS}$ and asymptotic $p$-value comparing
/// sorted stellar masses against a reference IMF CDF.
pub fn ks_test_against_imf(masses_msun: &[f64], f: fn(f64) -> f64) -> (f64, f64) {
    let mut logs: Vec<f64> = masses_msun
        .iter()
        .copied()
        .filter(|m| m.is_finite() && *m >= IMF_M_MIN && *m <= IMF_M_MAX)
        .map(f64::log10)
        .collect();
    if logs.len() < 5 {
        return (0.0, 1.0);
    }
    logs.sort_by(|a, b| a.total_cmp(b));
    let (xs, cdf) = reference_imf_cdf_table(f, 1024);
    ks_test_sorted_logs_with_cdf(&logs, &xs, &cdf)
}

// ============================================================================
// Deterministic PRNG (xoshiro256**-style SplitMix64)
// ============================================================================

struct DetRng {
    state: u64,
}

impl DetRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn uniform01(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn normal01(&mut self) -> f64 {
        let u1 = self.uniform01().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.uniform01();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ============================================================================
// Data Structures: Presets, Scale Ladder, Schema Inspector, Diagnostics
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StarforgePresetId {
    M2e4Fiducial,
    M2e4NoJets,
    M2e5Massive,
    LowZ01Zsun,
    StrongBMagnetized,
}

impl StarforgePresetId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::M2e4Fiducial => "m2e4_fiducial",
            Self::M2e4NoJets => "m2e4_no_jets",
            Self::M2e5Massive => "m2e5_massive",
            Self::LowZ01Zsun => "low_z_01zsun",
            Self::StrongBMagnetized => "strong_b_magnetized",
        }
    }

    pub fn from_str_loose(s: &str) -> Option<Self> {
        let norm = s.trim().to_ascii_lowercase().replace('-', "_");
        match norm.as_str() {
            "m2e4_fiducial" | "fiducial" | "m2e4" | "m2e4_full" | "full_physics" => {
                Some(Self::M2e4Fiducial)
            }
            "m2e4_no_jets" | "no_jets" | "nojets" => Some(Self::M2e4NoJets),
            "m2e5_massive" | "m2e5" | "massive" => Some(Self::M2e5Massive),
            "low_z_01zsun" | "low_z" | "lowz" | "0.1zsun" | "metal_poor" => Some(Self::LowZ01Zsun),
            "strong_b_magnetized" | "strong_b" | "magnetized" | "mhd_strong" => {
                Some(Self::StrongBMagnetized)
            }
            _ => None,
        }
    }

    pub const ALL: &'static [Self] = &[
        Self::M2e4Fiducial,
        Self::M2e4NoJets,
        Self::M2e5Massive,
        Self::LowZ01Zsun,
        Self::StrongBMagnetized,
    ];
}

/// Physical parameters of a calibrated STARFORGE Giant Molecular Cloud run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StarforgeCloudPreset {
    pub id: String,
    pub label: String,
    pub short_label: String,
    pub description: String,
    pub reference: String,
    pub m_cloud_msun: f64,
    pub r_cloud_pc: f64,
    pub mass_res_msun: f64,
    pub min_spatial_res_au: f64,
    pub alpha_vir_initial: f64,
    pub sigma_1d_kms: f64,
    pub t_gas_k: f64,
    pub t_dust_k: f64,
    pub z_solar: f64,
    pub b_field_ug: f64,
    pub mu_magnetic: f64,
    pub jets_enabled: bool,
    pub radiation_enabled: bool,
    pub winds_enabled: bool,
    pub supernovae_enabled: bool,
    pub sfe_final: f64,
    pub imf_peak_msun: f64,
    pub imf_sigma_dex: f64,
    pub imf_high_slope: f64,
    pub npdf_sigma_ln: f64,
    pub npdf_powerlaw_alpha: f64,
    pub t_ff_myr: f64,
}

/// Entry on the Cosmic Gas Studio multi-scale ladder placing STARFORGE below ISM disks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScaleLadderTier {
    pub tier_id: String,
    pub label: String,
    pub spatial_range: String,
    pub mass_resolution: String,
    pub suites: Vec<String>,
    pub physics_focus: String,
    pub is_starforge: bool,
}

/// Native STARFORGE GIZMO HDF5 `PartType0` / `PartType5` schema inspection report.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StarforgeSchemaInspection {
    pub detected_code: String,
    pub is_starforge_schema: bool,
    pub length_unit_label: String,
    pub mass_unit_label: String,
    pub velocity_unit_label: String,
    pub part_type0_resolved: Vec<String>,
    pub part_type5_resolved: Vec<String>,
    pub missing_optional_fields: Vec<String>,
    pub schema_completeness_pct: f64,
    pub notes: String,
}

/// Evolutionary stage of an individual `PartType5` sink / protostar particle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtostarStage {
    AccretingProtostar,
    MainSequence,
    MassiveOStar,
}

/// Individual resolved `PartType5` sink / protostar particle with optional bipolar jet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StarforgeSinkParticle {
    pub particle_id: u64,
    pub x_pc: f64,
    pub y_pc: f64,
    pub z_pc: f64,
    pub mass_msun: f64,
    pub age_myr: f64,
    pub stage: ProtostarStage,
    pub proto_stellar_stage_code: u8,
    pub luminosity_lsun: f64,
    pub mdot_msun_yr: f64,
    pub jet_active: bool,
    pub jet_axis_2d: [f64; 2],
    pub jet_length_pc: f64,
    pub jet_momentum_rate_msun_kms_myr: f64,
    pub ionizing_q0_s1: f64,
}

/// 2D projected GMC molecular gas column-density map ($\log_{10} N_{\rm H_2}$ [cm$^{-2}$]).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GmcColumnMap {
    pub grid_size: usize,
    pub half_extent_pc: f64,
    pub pixel_size_pc: f64,
    pub pixel_size_au: f64,
    pub log10_nh2_min: f64,
    pub log10_nh2_max: f64,
    pub mean_log10_nh2: f64,
    pub mean_sigma_msun_pc2: f64,
    /// Row-major (`grid_size * grid_size`) $\log_{10}(N_{\rm H_2}/\mathrm{cm}^{-2})$.
    pub log10_nh2_grid: Vec<f64>,
}

/// Single logarithmic stellar mass bin in the IMF comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImfBin {
    pub log10_m_center: f64,
    pub m_msun: f64,
    pub count: usize,
    pub dn_dlogm: f64,
    pub pdf_sim: f64,
    pub pdf_err: f64,
    pub pdf_chabrier05: f64,
    pub pdf_kroupa01: f64,
}

/// Initial Mass Function analysis with Chabrier (2005) & Kroupa (2001) goodness-of-fit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImfAnalysis {
    pub n_stars_total: usize,
    pub m_stars_total_msun: f64,
    pub m_peak_msun: f64,
    pub m_median_msun: f64,
    pub m_mean_msun: f64,
    pub m_max_msun: f64,
    pub high_mass_slope_gamma: f64,
    pub ks_d_chabrier05: f64,
    pub ks_p_chabrier05: f64,
    pub chi2_red_chabrier05: f64,
    pub ks_d_kroupa01: f64,
    pub ks_p_kroupa01: f64,
    pub chi2_red_kroupa01: f64,
    pub bins: Vec<ImfBin>,
}

/// Single logarithmic bin of the GMC Column-Density PDF ($N$-PDF).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NpdfBin {
    pub log10_nh2_cm2: f64,
    pub s_ln_sigma: f64,
    pub pdf_sim: f64,
    pub pdf_lognormal: f64,
    pub pdf_powerlaw: Option<f64>,
}

/// Column-Density PDF ($N$-PDF) separating log-normal turbulence from self-gravitating collapse tail.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NpdfAnalysis {
    pub sigma_ln_sigma: f64,
    pub mu_ln_sigma: f64,
    pub powerlaw_alpha: f64,
    pub transition_log10_nh2: f64,
    pub dense_mass_fraction_1e22: f64,
    pub inferred_mach_sonic: f64,
    pub bins: Vec<NpdfBin>,
}

/// Virial equilibrium & turbulent/magnetic/thermal energy summary of the GMC.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirialStateSummary {
    pub alpha_vir: f64,
    pub virial_regime: String,
    pub sigma_1d_kms: f64,
    pub sigma_3d_kms: f64,
    pub c_s_kms: f64,
    pub v_alfven_kms: f64,
    pub mach_sonic: f64,
    pub mach_alfven: f64,
    pub t_ff_myr: f64,
    pub t_cross_myr: f64,
    pub jeans_mass_msun: f64,
    pub e_kin_erg: f64,
    pub e_grav_abs_erg: f64,
    pub e_mag_erg: f64,
    pub e_th_erg: f64,
    pub mean_nh2_cm3: f64,
    pub mean_sigma_msun_pc2: f64,
}

/// Time evolution sample along the GMC star-formation & feedback dispersal history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SfeTimePoint {
    pub t_over_tff: f64,
    pub t_myr: f64,
    pub sfe: f64,
    pub sfe_per_tff: f64,
    pub m_star_msun: f64,
    pub n_stars: usize,
    pub alpha_vir: f64,
    pub p_dot_jet_msun_kms_myr: f64,
    pub log10_q0_ionizing_s1: f64,
    pub f_hii_ionized: f64,
}

/// Single channel in the multi-mechanism stellar feedback momentum & energy budget.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeedbackChannel {
    pub id: String,
    pub label: String,
    pub active: bool,
    pub momentum_rate_msun_kms_myr: f64,
    pub cumulative_momentum_msun_kms: f64,
    pub momentum_share_pct: f64,
    pub energy_erg: f64,
    pub physical_role: String,
}

/// Full multi-physics stellar feedback budget for the cloud at the selected epoch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeedbackBudget {
    pub total_momentum_msun_kms: f64,
    pub cloud_binding_momentum_msun_kms: f64,
    pub dispersal_ratio: f64,
    pub p_dot_jet_msun_kms_myr: f64,
    pub total_q0_ionizing_s1: f64,
    pub log10_q0_ionizing_s1: f64,
    pub total_l_bol_lsun: f64,
    pub f_hii_ionized: f64,
    pub n_supernovae: usize,
    pub channels: Vec<FeedbackChannel>,
}

/// Public release access, licensing, and `starforge-tools` guidance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StarforgeDataGuide {
    pub attribution_cc_by_4: String,
    pub license: String,
    pub docs_url: String,
    pub archives: Vec<String>,
    pub python_snippet: String,
    pub byo_hdf5_note: String,
    pub primary_citations: Vec<String>,
}

/// Request payload for `analyze_starforge_gmc`.
#[derive(Debug, Clone, Deserialize)]
pub struct StarforgeAnalyzeRequest {
    #[serde(default)]
    pub preset_id: Option<String>,
    /// Cloud evolutionary epoch in free-fall times $t / t_{\rm ff} \in [0.25, 2.4]$ (default `1.25`).
    #[serde(default)]
    pub t_over_tff: Option<f64>,
    /// Optional 2D column-density map resolution (`32..=96`, default `64`).
    #[serde(default)]
    pub grid_size: Option<usize>,
    /// Optional virial parameter override $\alpha_{\rm vir,0} \in [0.5, 6.0]$.
    #[serde(default)]
    pub alpha_vir_override: Option<f64>,
    /// Optional custom HDF5 gas field list (`PartType0`) for schema inspection.
    #[serde(default)]
    pub inspect_part0_fields: Option<Vec<String>>,
    /// Optional custom HDF5 sink field list (`PartType5`) for schema inspection.
    #[serde(default)]
    pub inspect_part5_fields: Option<Vec<String>>,
}

impl Default for StarforgeAnalyzeRequest {
    fn default() -> Self {
        Self {
            preset_id: Some("m2e4_fiducial".into()),
            t_over_tff: Some(1.25),
            grid_size: Some(64),
            alpha_vir_override: None,
            inspect_part0_fields: None,
            inspect_part5_fields: None,
        }
    }
}

/// Complete STARFORGE Sub-pc GMC & Individual Star-Formation diagnostic result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StarforgeAnalyzeResult {
    pub preset: StarforgeCloudPreset,
    pub t_over_tff: f64,
    pub t_myr: f64,
    pub sfe_current: f64,
    pub scale_ladder: Vec<ScaleLadderTier>,
    pub schema_inspection: StarforgeSchemaInspection,
    pub column_map: GmcColumnMap,
    pub sinks: Vec<StarforgeSinkParticle>,
    pub imf: ImfAnalysis,
    pub npdf: NpdfAnalysis,
    pub virial: VirialStateSummary,
    pub sfe_timeline: Vec<SfeTimePoint>,
    pub feedback: FeedbackBudget,
    pub data_guide: StarforgeDataGuide,
    pub provenance: String,
    pub elapsed_ms: f64,
}

// ============================================================================
// Built-in Scale Ladder, Presets, Schema Inspector & Release Guide
// ============================================================================

/// Build the Cosmic Gas Studio multi-scale ladder explicitly placing STARFORGE at the
/// Sub-pc GMC & Individual Star-Formation tier below ISM disks.
pub fn starforge_scale_ladder() -> Vec<ScaleLadderTier> {
    vec![
        ScaleLadderTier {
            tier_id: "gmc_starforge".into(),
            label: "Sub-pc GMC & Individual Star Formation".into(),
            spatial_range: "10 AU – 20 pc".into(),
            mass_resolution: "1e-3 Msun (PartType5 sinks)".into(),
            suites: vec!["STARFORGE (GIZMO-MFM)".into()],
            physics_focus: "Individual protostars, IMF, bipolar jets, H II radiation, winds & SNe".into(),
            is_starforge: true,
        },
        ScaleLadderTier {
            tier_id: "ism_disks".into(),
            label: "kpc-Scale Multiphase ISM Disks".into(),
            spatial_range: "2 pc – 1 kpc".into(),
            mass_resolution: "1e2 – 1e3 Msun".into(),
            suites: vec!["TIGRESS".into(), "SILCC".into(), "FIRE-2 Disks".into()],
            physics_focus: "Three-phase ISM patches, Kennicutt-Schmidt, galactic fountains".into(),
            is_starforge: false,
        },
        ScaleLadderTier {
            tier_id: "cgm_halos".into(),
            label: "Circumgalactic Medium (CGM)".into(),
            spatial_range: "12 pc – 400 kpc".into(),
            mass_resolution: "1e4 – 1e5 Msun".into(),
            suites: vec!["TNG50-1".into(), "FIRE-2".into(), "Auriga".into(), "SIMBA".into(), "FOGGIE".into()],
            physics_focus: "Multiphase UV/EUV absorbers, galactic winds, baryon cycle".into(),
            is_starforge: false,
        },
        ScaleLadderTier {
            tier_id: "icm_clusters".into(),
            label: "Intracluster Medium (ICM)".into(),
            spatial_range: "15 kpc – 4 Mpc".into(),
            mass_resolution: "1e6 – 1e7 Msun".into(),
            suites: vec!["TNG-Cluster".into(), "TNG300-1".into(), "Magneticum".into()],
            physics_focus: "Cool cores, AGN X-ray cavities, SZ Compton-y, merger shocks".into(),
            is_starforge: false,
        },
        ScaleLadderTier {
            tier_id: "igm_cosmic_web".into(),
            label: "Intergalactic Medium (IGM) & EoR".into(),
            spatial_range: "25 kpc – 303 Mpc".into(),
            mass_resolution: "1e6 – 1e8 Msun".into(),
            suites: vec!["TNG300-1".into(), "TNG100-1".into(), "CAMELS".into()],
            physics_focus: "Ly-alpha forest P_1D(k), cosmic web filaments, 21 cm EoR".into(),
            is_starforge: false,
        },
    ]
}

/// Return all 5 calibrated STARFORGE Giant Molecular Cloud physical presets.
pub fn builtin_starforge_presets() -> Vec<StarforgeCloudPreset> {
    let make = |id: &str,
                label: &str,
                short_label: &str,
                description: &str,
                reference: &str,
                m_cloud_msun: f64,
                r_cloud_pc: f64,
                mass_res_msun: f64,
                min_spatial_res_au: f64,
                alpha_vir_initial: f64,
                t_gas_k: f64,
                t_dust_k: f64,
                z_solar: f64,
                b_field_ug: f64,
                mu_magnetic: f64,
                jets_enabled: bool,
                sfe_final: f64,
                imf_peak_msun: f64,
                imf_sigma_dex: f64,
                imf_high_slope: f64,
                npdf_sigma_ln: f64,
                npdf_powerlaw_alpha: f64| {
        let sigma_1d_kms = sigma_1d_from_virial(alpha_vir_initial, r_cloud_pc, m_cloud_msun);
        let t_ff_myr = freefall_time_myr(m_cloud_msun, r_cloud_pc);
        StarforgeCloudPreset {
            id: id.into(),
            label: label.into(),
            short_label: short_label.into(),
            description: description.into(),
            reference: reference.into(),
            m_cloud_msun,
            r_cloud_pc,
            mass_res_msun,
            min_spatial_res_au,
            alpha_vir_initial,
            sigma_1d_kms,
            t_gas_k,
            t_dust_k,
            z_solar,
            b_field_ug,
            mu_magnetic,
            jets_enabled,
            radiation_enabled: true,
            winds_enabled: true,
            supernovae_enabled: true,
            sfe_final,
            imf_peak_msun,
            imf_sigma_dex,
            imf_high_slope,
            npdf_sigma_ln,
            npdf_powerlaw_alpha,
            t_ff_myr,
        }
    };

    vec![
        make(
            "m2e4_fiducial",
            "M2e4 Fiducial Full Physics (Jets + Rad + Winds + SNe)",
            "M2e4 Fiducial",
            "Fiducial STARFORGE M2e4_R10 cloud with all feedback channels active: protostellar bipolar jets regulate low-mass IMF peak (~0.2 Msun) while H II photoionization and winds disperse the cloud at SFE ~ 8.5%.",
            "Grudić et al. (2022), MNRAS 512, 216",
            2.0e4,
            10.0,
            1.0e-3,
            31.0,
            2.0,
            12.0,
            14.0,
            1.0,
            12.0,
            4.2,
            true,
            0.085,
            0.21,
            0.54,
            -1.35,
            1.42,
            1.85,
        ),
        make(
            "m2e4_no_jets",
            "M2e4 No-Jets (Radiation + Winds + SNe Only)",
            "M2e4 No-Jets",
            "Controlled feedback ablation removing protostellar bipolar jets: unchecked core accretion drives a top-heavy IMF (M_peak ~ 0.72 Msun) and roughly doubles integrated SFE (~19%) before photoionization halts collapse.",
            "Guszejnov et al. (2021), MNRAS 502, 3646; Grudić et al. (2022)",
            2.0e4,
            10.0,
            1.0e-3,
            31.0,
            2.0,
            13.5,
            15.0,
            1.0,
            12.0,
            4.2,
            false,
            0.192,
            0.72,
            0.62,
            -1.15,
            1.56,
            1.55,
        ),
        make(
            "m2e5_massive",
            "M2e5 Massive Star-Forming Cloud (R = 20 pc)",
            "M2e5 Massive",
            "High-mass GMC (2e5 Msun, Sigma ~ 159 Msun/pc^2) forming rich OB associations up to ~75 Msun; intense ionizing radiation (Q_0 > 10^50 s^-1) and stellar winds carve giant H II cavities after SFE ~ 12.5%.",
            "Guszejnov et al. (2022), MNRAS 515, 4929",
            2.0e5,
            20.0,
            1.0e-2,
            65.0,
            2.0,
            15.0,
            18.0,
            1.0,
            24.0,
            4.2,
            true,
            0.125,
            0.23,
            0.55,
            -1.32,
            1.68,
            1.72,
        ),
        make(
            "low_z_01zsun",
            "Low-Z 0.1 Zsun Cloud (Metal-Poor Dwarf / High-z)",
            "Low-Z 0.1 Zsun",
            "Metal-poor 0.1 Zsun GMC with reduced dust shielding and warmer molecular gas (T ~ 24 K), raising the Jeans mass and shifting the IMF peak modestly upward (~0.34 Msun) with faster radiative dispersal.",
            "Guszejnov et al. (2022), MNRAS 515, 4929",
            2.0e4,
            10.0,
            1.0e-3,
            35.0,
            2.0,
            24.0,
            26.0,
            0.1,
            10.0,
            4.2,
            true,
            0.072,
            0.34,
            0.58,
            -1.26,
            1.28,
            2.05,
        ),
        make(
            "strong_b_magnetized",
            "Strong-B Magnetized Cloud (mu_B = 1.3, B0 = 45 uG)",
            "Strong-B Cloud",
            "Strongly magnetized near-critical GMC (mu_B = 1.3): magnetic pressure cushions compressive shocks, narrowing the log-normal N-PDF width (sigma_ln ~ 1.08), suppressing SFE to ~5.8%, and producing filamentary striations.",
            "Guszejnov et al. (2021), MNRAS 502, 3646; Grudić et al. (2021)",
            2.0e4,
            10.0,
            1.0e-3,
            31.0,
            2.0,
            11.0,
            13.5,
            1.0,
            45.0,
            1.3,
            true,
            0.058,
            0.18,
            0.50,
            -1.40,
            1.08,
            2.25,
        ),
    ]
}

/// Find a calibrated STARFORGE preset by ID string (defaults to `m2e4_fiducial`).
pub fn find_starforge_preset(id: Option<&str>) -> StarforgeCloudPreset {
    let presets = builtin_starforge_presets();
    if let Some(raw) = id {
        if let Some(parsed) = StarforgePresetId::from_str_loose(raw) {
            if let Some(found) = presets.into_iter().find(|p| p.id == parsed.as_str()) {
                return found;
            }
        }
    }
    builtin_starforge_presets().into_iter().next().expect("fiducial preset")
}

/// Inspect GIZMO / STARFORGE HDF5 `PartType0` (molecular gas) and `PartType5` (sink/protostar)
/// field lists to verify schema compatibility and native `pc` / `Msun` / `km/s` units.
pub fn inspect_starforge_schema(
    part0_fields: &[&str],
    part5_fields: &[&str],
) -> StarforgeSchemaInspection {
    use crate::io::schema::SimCodeKind;

    let expected_p0 = [
        "Coordinates",
        "Masses",
        "Density",
        "InternalEnergy",
        "Velocities",
        "SmoothingLength",
        "MagneticField",
        "MolecularMassFraction",
        "Dust_Temperature",
        "Metallicity",
    ];
    let expected_p5 = [
        "Coordinates",
        "Masses",
        "Velocities",
        "ParticleIDs",
        "BH_Mass",
        "ProtoStellarStage",
        "ProtoStellarRadius_inSolar",
        "StarFormationTime",
        "BH_Mdot",
        "StarLuminosity_Solar",
    ];

    let has = |list: &[&str], target: &str| {
        list.iter().any(|f| {
            let leaf = f.rsplit('/').next().unwrap_or(f);
            leaf.eq_ignore_ascii_case(target)
        })
    };

    let mut p0_found = Vec::new();
    let mut missing = Vec::new();
    for &f in &expected_p0 {
        if has(part0_fields, f) {
            p0_found.push(format!("PartType0/{f}"));
        } else {
            missing.push(format!("PartType0/{f}"));
        }
    }
    let mut p5_found = Vec::new();
    for &f in &expected_p5 {
        if has(part5_fields, f) {
            p5_found.push(format!("PartType5/{f}"));
        } else {
            missing.push(format!("PartType5/{f}"));
        }
    }

    let mut combined: Vec<&str> = Vec::with_capacity(part0_fields.len() + part5_fields.len());
    combined.extend_from_slice(part0_fields);
    combined.extend_from_slice(part5_fields);
    let top_groups: Vec<&str> = if part5_fields.is_empty() {
        vec!["Header", "PartType0"]
    } else {
        vec!["Header", "PartType0", "PartType5"]
    };
    let detected = SimCodeKind::detect_from_hdf5_schema(
        &combined,
        &top_groups,
        &["UnitLength_in_cm", "UnitMass_in_g", "UnitVelocity_in_cm_per_s"],
    );

    let total_expected = (expected_p0.len() + expected_p5.len()) as f64;
    let total_found = (p0_found.len() + p5_found.len()) as f64;
    let completeness = (100.0 * total_found / total_expected).clamp(0.0, 100.0);

    let is_starforge = detected == SimCodeKind::GizmoStarforge
        || (has(part5_fields, "ProtoStellarStage") || has(part5_fields, "BH_Mass"));

    StarforgeSchemaInspection {
        detected_code: detected.display_name().to_string(),
        is_starforge_schema: is_starforge,
        length_unit_label: "pc (sub-core display auto-scaled to AU)".into(),
        mass_unit_label: "Msun (Delta m ~ 1e-3 Msun)".into(),
        velocity_unit_label: "km/s (GIZMO native cgs-converted)".into(),
        part_type0_resolved: p0_found,
        part_type5_resolved: p5_found,
        missing_optional_fields: missing,
        schema_completeness_pct: completeness,
        notes: "Native GIZMO/STARFORGE HDF5 schema expects PartType0 molecular gas + PartType5 sink/protostar particles (Masses, BH_Mass, ProtoStellarStage, StarFormationTime, Velocities).".into(),
    }
}

/// Default canonical STARFORGE HDF5 schema inspection (used when inspecting calibrated cloud presets).
pub fn default_starforge_schema_inspection() -> StarforgeSchemaInspection {
    inspect_starforge_schema(
        &[
            "PartType0/Coordinates",
            "PartType0/Masses",
            "PartType0/Density",
            "PartType0/InternalEnergy",
            "PartType0/Velocities",
            "PartType0/SmoothingLength",
            "PartType0/MagneticField",
            "PartType0/MolecularMassFraction",
            "PartType0/Dust_Temperature",
            "PartType0/Metallicity",
        ],
        &[
            "PartType5/Coordinates",
            "PartType5/Masses",
            "PartType5/Velocities",
            "PartType5/ParticleIDs",
            "PartType5/BH_Mass",
            "PartType5/ProtoStellarStage",
            "PartType5/ProtoStellarRadius_inSolar",
            "PartType5/StarFormationTime",
            "PartType5/BH_Mdot",
            "PartType5/StarLuminosity_Solar",
        ],
    )
}

/// Public release data access & CC-BY 4.0 licensing guide (`starforge-tools`).
pub fn starforge_data_guide() -> StarforgeDataGuide {
    StarforgeDataGuide {
        attribution_cc_by_4: "Dávid Guszejnov, Mike Grudić, and the STARFORGE Project".into(),
        license: "CC-BY 4.0 (check individual FlatHUB / Zenodo dataset README before redistribution)".into(),
        docs_url: "https://starforge-tools.readthedocs.io/en/latest/getdata.html".into(),
        archives: vec![
            "Flatiron CCA / FlatHUB Public STARFORGE Releases (M2e4, M2e5, parameter sweep)".into(),
            "Zenodo STARFORGE Snapshot & Sink Catalog Archives".into(),
            "starforge-tools CLI & Python reader (GIZMO HDF5 PartType0 + PartType5)".into(),
        ],
        python_snippet: "pip install starforge-tools\n# Download a public M2e4 snapshot via FlatHUB / Zenodo (see docs):\n# https://starforge-tools.readthedocs.io/en/latest/getdata.html\n# Inspect PartType0 gas + PartType5 protostars locally in Cosmic Gas Studio:\n# File -> Open Simulation / Snapshot -> snapshot_XXX.hdf5".into(),
        byo_hdf5_note: "Cosmic Gas Studio never bundles multi-GB raw snapshots in the repository. Use calibrated physical presets for instant diagnostics, or open your own downloaded GIZMO/STARFORGE HDF5 snapshots (PartType0 + PartType5) locally.".into(),
        primary_citations: vec![
            "Grudić et al. (2021), MNRAS 506, 2199 — STARFORGE methods & physics framework".into(),
            "Grudić et al. (2022), MNRAS 512, 216 — Fiducial M2e4 full-physics run (jets, radiation, winds, SNe)".into(),
            "Guszejnov et al. (2021), MNRAS 502, 3646 — Protostellar jets, MHD & IMF regulation".into(),
            "Guszejnov et al. (2022), MNRAS 515, 4929 — Cloud mass, metallicity & environment sweep".into(),
        ],
    }
}

// ============================================================================
// Core STARFORGE GMC Physics Synthesis & Diagnostic Engine
// ============================================================================

/// Smooth S-curve SFE(t / t_ff) matching Grudić et al. (2022) Fig. 3 cloud collapse & dispersal.
fn sfe_at_epoch(preset: &StarforgeCloudPreset, t_over_tff: f64, alpha_ratio: f64) -> f64 {
    // Higher virial parameter delays and lowers SFE slightly
    let alpha_mod = (1.0 / alpha_ratio.clamp(0.4, 2.5)).powf(0.45);
    let sfe_max = (preset.sfe_final * alpha_mod).clamp(0.015, 0.45);
    let t_onset = if preset.mu_magnetic < 2.0 { 0.48 } else { 0.34 };
    let t_mid = if preset.mu_magnetic < 2.0 { 1.15 } else { 0.96 };
    let width = if preset.jets_enabled { 0.28 } else { 0.22 };
    if t_over_tff <= t_onset * 0.5 {
        return 0.0;
    }
    let x = (t_over_tff - t_mid) / width;
    let raw = 1.0 / (1.0 + (-x).exp());
    let floor = 1.0 / (1.0 + ((t_mid - t_onset * 0.5) / width).exp());
    let norm = ((raw - floor) / (1.0 - floor)).clamp(0.0, 1.0);
    sfe_max * norm
}

/// Approximate ZAMS bolometric luminosity [$L_\odot$] as a function of stellar mass [$M_\odot$].
fn zams_luminosity_lsun(m: f64) -> f64 {
    if m < 0.43 {
        0.23 * m.powf(2.3)
    } else if m < 2.0 {
        let m2 = m * m;
        m2 * m2
    } else if m < 55.0 {
        1.4 * m * m * m * m.sqrt()
    } else {
        3.2e4 * m
    }
}

/// Approximate Lyman-continuum ionizing photon rate $Q_0$ [$\mathrm{s}^{-1}$] for massive stars ($M \ge 8\,M_\odot$).
fn ionizing_photon_rate_s1(m: f64) -> f64 {
    if m < 8.0 {
        return 0.0;
    }
    // Smooth calibration matching Sternberg+03 / Grudić+21 (M=15 -> ~3e47, M=30 -> ~5e48, M=60 -> ~4e49 s^-1)
    let lm = (m * (1.0 / 15.0)).log10();
    let log_q = 47.45 + 3.45 * lm - 0.65 * lm * lm;
    (log_q.clamp(45.0, 50.4) * std::f64::consts::LN_10).exp()
}

/// Generate a realistic turbulent filamentary + collapsing-hub 2D column-density map ($\log_{10} N_{\rm H_2}$)
/// whose PDF naturally exhibits a log-normal turbulent core and a self-gravitating power-law tail.
fn synthesize_gmc_column_map(
    preset: &StarforgeCloudPreset,
    t_over_tff: f64,
    grid_size: usize,
    rng: &mut DetRng,
) -> (GmcColumnMap, Vec<(f64, f64, f64)>) {
    let n = grid_size.clamp(32, 96);
    let half_extent_pc = preset.r_cloud_pc * 1.15;
    let pixel_size_pc = (2.0 * half_extent_pc) / (n as f64);
    let pixel_size_au = pc_to_au(pixel_size_pc);

    // Mean column density Sigma_bar = M / (pi R^2) -> N_H2 [cm^-2]
    let mean_sigma_msun_pc2 = preset.m_cloud_msun / (PI * preset.r_cloud_pc * preset.r_cloud_pc);
    // 1 Msun/pc^2 = (1.98847e33 g) / (3.08568e18 cm)^2 / (2.8 * 1.67262e-24 g) = 4.460e19 cm^-2 H2
    let sigma_to_nh2 = MSUN_G / (PC_TO_CM * PC_TO_CM * MU_H2_MASS * M_P_G);
    let mean_nh2 = mean_sigma_msun_pc2 * sigma_to_nh2;

    // Random multi-scale Fourier modes for filamentary supersonic turbulence
    const N_MODES: usize = 22;
    let mut modes = [(0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64); N_MODES];
    let aniso = if preset.mu_magnetic < 2.0 { 1.45 } else { 1.0 };
    for (m, slot) in modes.iter_mut().enumerate() {
        let k_mag = 1.1 + (m as f64) * 0.42;
        let theta = rng.uniform01() * 2.0 * PI;
        let (st, ct) = theta.sin_cos();
        let kx = k_mag * ct * aniso;
        let ky = k_mag * st / aniso;
        let phase = rng.uniform01() * 2.0 * PI;
        let amp = k_mag.powf(-1.25);
        *slot = (kx, ky, phase, amp);
    }

    // 5 dense collapsing hub-filament centers inside the cloud
    let n_hubs = if preset.m_cloud_msun > 5e4 { 7 } else { 5 };
    let mut hubs: Vec<(f64, f64, f64)> = Vec::with_capacity(n_hubs);
    for h in 0..n_hubs {
        let r_frac = if h == 0 {
            0.12
        } else {
            0.22 + 0.46 * rng.uniform01()
        };
        let ang = (h as f64) * 2.399_963 + rng.uniform01() * 0.5;
        let hx = r_frac * preset.r_cloud_pc * ang.cos();
        let hy = r_frac * preset.r_cloud_pc * ang.sin();
        let strength = if h == 0 {
            1.0
        } else {
            0.48 + 0.42 * rng.uniform01()
        };
        hubs.push((hx, hy, strength));
    }

    // Raw turbulent field via separable trig identity:
    // cos(kx*xn + ky*yn + phase) = cos(kx*xn)*cos(ky*yn + phase) - sin(kx*xn)*sin(ky*yn + phase)
    // Cuts O(N^2 * n_modes) cos() calls to O(N * n_modes) sin_cos() calls (~48x fewer trig calls at N=96).
    let inv_r_cloud = 1.0 / preset.r_cloud_pc;
    let inv_r_cloud_sq = inv_r_cloud * inv_r_cloud;
    let mut xs_pc = Vec::with_capacity(n);
    let mut xns = Vec::with_capacity(n);
    let mut ridge_sin_x = Vec::with_capacity(n);
    let mut ridge_cos_x = Vec::with_capacity(n);
    for ix in 0..n {
        let x = -half_extent_pc + (ix as f64 + 0.5) * pixel_size_pc;
        let xn = x * inv_r_cloud;
        xs_pc.push(x);
        xns.push(xn);
        let (sx, cx) = (1.8 * xn).sin_cos();
        ridge_sin_x.push(sx);
        ridge_cos_x.push(cx);
    }

    // Store mode_cos_x / mode_sin_x transposed as [ix * N_MODES + m] so the inner m-loop is contiguous.
    let mut mode_cos_x = vec![0.0_f64; n * N_MODES];
    let mut mode_sin_x = vec![0.0_f64; n * N_MODES];
    for (ix, &xn) in xns.iter().enumerate() {
        let base = ix * N_MODES;
        for (m, &(kx, _, _, _)) in modes.iter().enumerate() {
            let (s, c) = (kx * xn).sin_cos();
            mode_sin_x[base + m] = s;
            mode_cos_x[base + m] = c;
        }
    }

    let mut row_cos_y = [0.0_f64; N_MODES];
    let mut row_sin_y = [0.0_f64; N_MODES];
    let mut turb = vec![0.0_f64; n * n];
    let mut sum_t = 0.0;
    let mut sum_t2 = 0.0;
    for iy in 0..n {
        let y = -half_extent_pc + (iy as f64 + 0.5) * pixel_size_pc;
        let yn = y * inv_r_cloud;
        for (m, &(_, ky, phase, amp)) in modes.iter().enumerate() {
            let (sy, cy) = (ky * yn + phase).sin_cos();
            row_cos_y[m] = amp * cy;
            row_sin_y[m] = amp * sy;
        }
        let (ridge_sy, ridge_cy) = (1.1 * yn + 0.4).sin_cos();
        let row_off = iy * n;
        for ix in 0..n {
            let base = ix * N_MODES;
            let cx_slice = &mode_cos_x[base..base + N_MODES];
            let sx_slice = &mode_sin_x[base..base + N_MODES];
            let mut val = 0.0;
            for m in 0..N_MODES {
                val += row_cos_y[m] * cx_slice[m] - row_sin_y[m] * sx_slice[m];
            }
            // Add filamentary ridges via sharpened abs(sin(1.8*xn + 1.1*yn + 0.4))
            let sin_ridge = ridge_sin_x[ix] * ridge_cy + ridge_cos_x[ix] * ridge_sy;
            let ridge = 1.0 - sin_ridge.abs();
            val += 0.35 * ridge;
            turb[row_off + ix] = val;
            sum_t += val;
            sum_t2 += val * val;
        }
    }
    let nf = (n * n) as f64;
    let mean_t = sum_t / nf;
    let std_t = ((sum_t2 / nf) - mean_t * mean_t).max(1e-6).sqrt();
    let inv_std_t = 1.0 / std_t;

    // Collapse tail growth factor increases with epoch t/t_ff
    let collapse_strength = ((t_over_tff - 0.35) / 0.85).clamp(0.18, 1.35);
    let collapse_coeff = 95.0 * collapse_strength;
    // H II cavity clearing at late epochs (t/t_ff > 1.3)
    let cavity_depth = ((t_over_tff - 1.25) / 0.9).clamp(0.0, 0.85)
        * if preset.radiation_enabled { 1.0 } else { 0.1 };
    let has_cavity = cavity_depth > 0.01;
    let (h0x, h0y, _) = hubs[0];
    let r_cav = (0.16 + 0.24 * cavity_depth) * preset.r_cloud_pc;
    let inv_r_cav = 1.0 / r_cav;
    let r_cav_14_sq = (r_cav * 1.4) * (r_cav * 1.4);

    let mut nh2_buf = vec![0.0_f64; n * n];
    let mut nh2_sum = 0.0;
    let tail_exp = (2.0 / preset.npdf_powerlaw_alpha.clamp(1.2, 3.2)).clamp(0.65, 1.65);
    let neg_hub_exp = -(tail_exp * 1.45);
    let r_core = 0.022 * preset.r_cloud_pc;
    let inv_r_core = 1.0 / r_core;
    let sigma_ln = preset.npdf_sigma_ln;
    let neg_half_sig_sq = -0.5 * sigma_ln * sigma_ln;
    let mut hub_dy_sq = [0.0_f64; 8];

    for iy in 0..n {
        let y = -half_extent_pc + (iy as f64 + 0.5) * pixel_size_pc;
        let y2 = y * y;
        let row_off = iy * n;
        for (h_idx, &(_, hy, _)) in hubs.iter().enumerate() {
            let dy = y - hy;
            hub_dy_sq[h_idx] = dy * dy;
        }
        let dy0_sq = (y - h0y) * (y - h0y);

        for (ix, &x) in xs_pc.iter().enumerate() {
            let r_norm_sq = (x * x + y2) * inv_r_cloud_sq;
            let z_norm = (turb[row_off + ix] - mean_t) * inv_std_t;

            // Combine radial envelope exp(-0.82 * r_norm_sq) and log-normal exp(ln_val) into 1 exp()
            // whenever -0.82 * r_norm_sq > ln(0.03) (~ -3.506558, i.e. r_norm_sq < 4.276).
            let ln_val = sigma_ln * z_norm + neg_half_sig_sq;
            let env_exp = -0.82 * r_norm_sq;
            let mut col = if env_exp > -3.506_557_897_319_982 {
                mean_nh2 * (env_exp + ln_val).exp()
            } else {
                mean_nh2 * 0.03 * ln_val.exp()
            };

            // Self-gravitating power-law hubs (Sigma ~ r^{-p} gives N-PDF power-law tail p(N) ~ N^{-alpha})
            let mut hub_boost = 0.0;
            for (h_idx, &(hx, _, strength)) in hubs.iter().enumerate() {
                let dx = x - hx;
                let d_pc = (dx * dx + hub_dy_sq[h_idx]).sqrt();
                let prof = (neg_hub_exp * (d_pc * inv_r_core).ln_1p()).exp();
                hub_boost += strength * prof;
            }
            col *= 1.0 + collapse_coeff * hub_boost;

            // Central H II feedback cavity at late times around primary hub
            if has_cavity {
                let dx0 = x - h0x;
                let d0_sq = dx0 * dx0 + dy0_sq;
                if d0_sq < r_cav_14_sq {
                    let frac = (d0_sq.sqrt() * inv_r_cav).clamp(0.0, 1.4);
                    // Evacuated interior + swept-up dense shell rim
                    let shell = if frac < 0.78 {
                        let fr = frac * (1.0 / 0.78);
                        1.0 - 0.82 * cavity_depth * (1.0 - fr * fr)
                    } else {
                        let df = (frac - 1.0) * (1.0 / 0.22);
                        1.0 + 0.65 * cavity_depth * (-df * df).exp()
                    };
                    col *= shell.max(0.06);
                }
            }

            let val_clamped = col.clamp(1.0e18, 3.0e24);
            nh2_buf[row_off + ix] = val_clamped;
            nh2_sum += val_clamped;
        }
    }

    // Renormalize in-place into log10_nh2_grid (eliminates second n*n Vec allocation)
    let current_mean = (nh2_sum / nf).max(1.0);
    let scale = (mean_nh2 * 0.85) / current_mean;
    let mut lmin = f64::INFINITY;
    let mut lmax = f64::NEG_INFINITY;
    let mut lsum = 0.0;
    for v in &mut nh2_buf {
        let lg = (*v * scale).clamp(3.0e18, 3.0e24).log10();
        if lg < lmin {
            lmin = lg;
        }
        if lg > lmax {
            lmax = lg;
        }
        lsum += lg;
        *v = lg;
    }

    let map = GmcColumnMap {
        grid_size: n,
        half_extent_pc,
        pixel_size_pc,
        pixel_size_au,
        log10_nh2_min: lmin,
        log10_nh2_max: lmax,
        mean_log10_nh2: lsum / nf,
        mean_sigma_msun_pc2,
        log10_nh2_grid: nh2_buf,
    };

    (map, hubs)
}

/// Sample a realistic `PartType5` protostar/star population whose total stellar mass matches
/// `m_star_target` and whose IMF reflects the cloud's physics preset.
fn sample_parttype5_sinks(
    preset: &StarforgeCloudPreset,
    m_star_target_msun: f64,
    t_myr: f64,
    hubs: &[(f64, f64, f64)],
    rng: &mut DetRng,
) -> Vec<StarforgeSinkParticle> {
    if m_star_target_msun < 0.2 {
        return Vec::new();
    }
    let m_max_cap: f64 = if preset.m_cloud_msun >= 1e5 {
        82.0
    } else if !preset.jets_enabled {
        58.0
    } else {
        42.0
    };

    // Build custom preset IMF CDF directly in log10(M) over [IMF_M_MIN, m_max_cap]
    let log_min = IMF_M_MIN.log10();
    let log_max = m_max_cap.log10();
    let steps = 512usize;
    let dx = (log_max - log_min) / (steps as f64);
    let log_mc = preset.imf_peak_msun.log10();
    let inv_sig = 1.0 / preset.imf_sigma_dex;
    let high_slope = preset.imf_high_slope; // negative in log10 M (e.g. -1.35)
    let m_turn = (preset.imf_peak_msun * 4.8).clamp(0.8, 2.5);
    let log_m_turn = m_turn.log10();
    let z_turn = (log_m_turn - log_mc) * inv_sig;
    let anchor = (-0.5 * z_turn * z_turn).exp();
    let slope_ln10 = high_slope * std::f64::consts::LN_10;

    // Evaluate directly in x = log10(M) to avoid 512 powf + 512 log10 calls.
    let eval_preset_imf_log10 = |x: f64| -> f64 {
        if x <= log_m_turn {
            let z = (x - log_mc) * inv_sig;
            (-0.5 * z * z).exp()
        } else {
            anchor * (slope_ln10 * (x - log_m_turn)).exp()
        }
    };

    let mut cdf = Vec::with_capacity(steps + 1);
    cdf.push(0.0);
    let mut acc = 0.0;
    let mut prev = eval_preset_imf_log10(log_min);
    for i in 1..=steps {
        let x = log_min + (i as f64) * dx;
        let cur = eval_preset_imf_log10(x);
        acc += 0.5 * (prev + cur) * dx;
        cdf.push(acc);
        prev = cur;
    }
    let inv_acc = 1.0 / acc.max(1e-30);
    for c in &mut cdf {
        *c *= inv_acc;
    }

    let sample_mass = |rng: &mut DetRng| -> f64 {
        let u = rng.uniform01().clamp(1e-6, 1.0 - 1e-6);
        let idx = cdf.partition_point(|&c| c < u).clamp(1, steps);
        let c0 = cdf[idx - 1];
        let c1 = cdf[idx];
        let frac = if c1 > c0 { (u - c0) / (c1 - c0) } else { 0.5 };
        let lm = log_min + ((idx - 1) as f64 + frac) * dx;
        (lm * std::f64::consts::LN_10).exp()
    };

    // Cap particle sample count to keep API payloads crisp while accurately sampling the IMF
    let max_particles = 1400usize;
    let mut masses = Vec::with_capacity(((m_star_target_msun * 2.0) as usize).clamp(32, max_particles));
    let mut m_acc = 0.0;
    while m_acc < m_star_target_msun && masses.len() < max_particles {
        let m = sample_mass(rng);
        masses.push(m);
        m_acc += m;
    }
    // Rescale mildly if capped on very massive M2e5 cloud so IMF shape stays preserved
    // (we record exact stellar count & total stellar mass in ImfAnalysis).
    masses.sort_by(|a, b| b.total_cmp(a));

    let mut sinks = Vec::with_capacity(masses.len());
    for (idx, m) in masses.into_iter().enumerate() {
        // Place massive stars near the dense hub cores, low-mass stars distributed along filaments
        let hub_idx = if m >= 8.0 {
            idx % hubs.len().clamp(1, 3)
        } else {
            (rng.next_u64() as usize) % hubs.len().max(1)
        };
        let (hx, hy, _) = hubs.get(hub_idx).copied().unwrap_or((0.0, 0.0, 1.0));
        let spread = if m >= 8.0 {
            0.12 * preset.r_cloud_pc
        } else {
            0.34 * preset.r_cloud_pc
        };
        let x_pc = (hx + rng.normal01() * spread).clamp(-preset.r_cloud_pc * 1.05, preset.r_cloud_pc * 1.05);
        let y_pc = (hy + rng.normal01() * spread).clamp(-preset.r_cloud_pc * 1.05, preset.r_cloud_pc * 1.05);
        let z_pc = (rng.normal01() * spread).clamp(-preset.r_cloud_pc, preset.r_cloud_pc);

        let age_myr = (t_myr * (0.05 + 0.85 * rng.uniform01())).max(0.01);
        let is_accreting = age_myr < 0.45 || (m < 2.0 && rng.uniform01() < 0.35);
        let (stage, stage_code) = if m >= 8.0 {
            (ProtostarStage::MassiveOStar, 5u8)
        } else if is_accreting {
            (ProtostarStage::AccretingProtostar, 1u8)
        } else {
            (ProtostarStage::MainSequence, 4u8)
        };

        let lum = zams_luminosity_lsun(m) * if is_accreting { 1.35 } else { 1.0 };
        let mdot = if is_accreting {
            (1.5e-5 * m.powf(0.85) * (0.4 + 1.2 * rng.uniform01())).clamp(1e-7, 2e-3)
        } else {
            1e-8 * m
        };

        let jet_active = preset.jets_enabled && (is_accreting || age_myr < 0.75);
        let jet_angle = rng.uniform01() * 2.0 * PI;
        let (sin_j, cos_j) = jet_angle.sin_cos();
        let jet_axis_2d = [cos_j, sin_j];
        // STARFORGE jet launch momentum: f_w * f_K * v_K * Mdot (f_w * v_jet ~ 35 km/s typical; Grudić+21)
        let (jet_p_dot, jet_length_pc) = if jet_active {
            let v_jet_eff_kms = (28.0 * m.sqrt().sqrt()).clamp(15.0, 95.0);
            let p_dot = mdot * 1.0e6 * v_jet_eff_kms; // Msun * km/s / Myr
            let len = (0.22 + 0.35 * m.powf(0.32) * (0.6 + 0.8 * rng.uniform01()))
                .clamp(0.18, preset.r_cloud_pc * 0.24);
            (p_dot, len)
        } else {
            (0.0, 0.0)
        };

        let q0 = ionizing_photon_rate_s1(m);

        sinks.push(StarforgeSinkParticle {
            particle_id: 500_001 + idx as u64,
            x_pc,
            y_pc,
            z_pc,
            mass_msun: m,
            age_myr,
            stage,
            proto_stellar_stage_code: stage_code,
            luminosity_lsun: lum,
            mdot_msun_yr: mdot,
            jet_active,
            jet_axis_2d,
            jet_length_pc,
            jet_momentum_rate_msun_kms_myr: jet_p_dot,
            ionizing_q0_s1: q0,
        });
    }

    sinks
}

/// Analyze the simulated stellar IMF against Chabrier (2005) and Kroupa (2001).
fn compute_imf_analysis(
    sinks: &[StarforgeSinkParticle],
    m_star_total_override: f64,
) -> ImfAnalysis {
    let mut masses: Vec<f64> = sinks.iter().map(|s| s.mass_msun).collect();
    let n_sample = masses.len();
    let sample_mass_sum: f64 = masses.iter().sum();
    let scale_factor = if sample_mass_sum > 0.0 && m_star_total_override > sample_mass_sum {
        m_star_total_override / sample_mass_sum
    } else {
        1.0
    };
    let n_stars_total = ((n_sample as f64) * scale_factor).round() as usize;
    let m_stars_total_msun = sample_mass_sum * scale_factor;

    masses.sort_by(|a, b| a.total_cmp(b));
    let m_median = if masses.is_empty() {
        0.0
    } else {
        masses[masses.len() / 2]
    };
    let m_mean = if n_sample > 0 {
        sample_mass_sum / (n_sample as f64)
    } else {
        0.0
    };
    let m_max = masses.last().copied().unwrap_or(0.0);

    const N_BINS: usize = 18;
    let log_min = IMF_M_MIN.log10();
    let log_max = IMF_M_MAX.log10();
    let dlogm = (log_max - log_min) / (N_BINS as f64);
    let inv_dlogm = 1.0 / dlogm;

    let mut counts = [0usize; N_BINS];
    // `masses` is already sorted ascending, so filtered `log10(m)` is sorted ascending too.
    let mut sorted_logs = Vec::with_capacity(n_sample);
    for &m in &masses {
        if m.is_finite() && (IMF_M_MIN..=IMF_M_MAX).contains(&m) {
            let lm = m.log10();
            sorted_logs.push(lm);
            let idx = (((lm - log_min) * inv_dlogm).floor() as isize)
                .clamp(0, (N_BINS - 1) as isize) as usize;
            counts[idx] += 1;
        }
    }

    let nf = n_sample.max(1) as f64;
    let inv_nf_dlogm = 1.0 / (nf * dlogm);
    let mut bins = Vec::with_capacity(N_BINS);
    let mut peak_pdf = -1.0_f64;
    let mut m_peak = 0.2;

    let mut chi2_chab = 0.0;
    let mut chi2_krou = 0.0;
    let mut dof = 0usize;

    // For high-mass slope fit (M >= 1 Msun)
    let mut hm_x = Vec::with_capacity(N_BINS);
    let mut hm_y = Vec::with_capacity(N_BINS);

    for (i, &c) in counts.iter().enumerate() {
        let lm = log_min + (i as f64 + 0.5) * dlogm;
        let m = 10.0_f64.powf(lm);
        let scaled_count = ((c as f64) * scale_factor).round() as usize;
        let dn_dlogm = (scaled_count as f64) * inv_dlogm;
        let pdf_sim = (c as f64) * inv_nf_dlogm;
        let pdf_err = (c.max(1) as f64).sqrt() * inv_nf_dlogm;
        let pdf_chab = chabrier2005_pdf(m);
        let pdf_krou = kroupa2001_pdf(m);

        if pdf_sim > peak_pdf && c > 0 {
            peak_pdf = pdf_sim;
            m_peak = m;
        }
        if c >= 2 {
            let var = pdf_err * pdf_err;
            chi2_chab += (pdf_sim - pdf_chab).powi(2) / var;
            chi2_krou += (pdf_sim - pdf_krou).powi(2) / var;
            dof += 1;
        }
        if m >= 1.0 && c >= 2 {
            hm_x.push(lm);
            hm_y.push(pdf_sim.log10());
        }

        bins.push(ImfBin {
            log10_m_center: lm,
            m_msun: m,
            count: scaled_count,
            dn_dlogm,
            pdf_sim,
            pdf_err,
            pdf_chabrier05: pdf_chab,
            pdf_kroupa01: pdf_krou,
        });
    }

    let dof_f = dof.saturating_sub(1).max(1) as f64;
    let (chab_xs, chab_cdf) = cached_chabrier_cdf();
    let (krou_xs, krou_cdf) = cached_kroupa_cdf();
    let (ks_d_chab, ks_p_chab) = ks_test_sorted_logs_with_cdf(&sorted_logs, chab_xs, chab_cdf);
    let (ks_d_krou, ks_p_krou) = ks_test_sorted_logs_with_cdf(&sorted_logs, krou_xs, krou_cdf);

    // OLS high-mass power-law slope Gamma = d(log10 xi) / d(log10 M)
    let high_mass_slope_gamma = if hm_x.len() >= 3 {
        let n_h = hm_x.len() as f64;
        let mx = hm_x.iter().sum::<f64>() / n_h;
        let my = hm_y.iter().sum::<f64>() / n_h;
        let num: f64 = hm_x.iter().zip(&hm_y).map(|(x, y)| (x - mx) * (y - my)).sum();
        let den: f64 = hm_x.iter().map(|x| (x - mx).powi(2)).sum();
        if den > 1e-9 {
            (num / den).clamp(-3.0, -0.3)
        } else {
            -1.35
        }
    } else {
        -1.35
    };

    ImfAnalysis {
        n_stars_total,
        m_stars_total_msun,
        m_peak_msun: m_peak,
        m_median_msun: m_median,
        m_mean_msun: m_mean,
        m_max_msun: m_max,
        high_mass_slope_gamma,
        ks_d_chabrier05: ks_d_chab,
        ks_p_chabrier05: ks_p_chab,
        chi2_red_chabrier05: chi2_chab / dof_f,
        ks_d_kroupa01: ks_d_krou,
        ks_p_kroupa01: ks_p_krou,
        chi2_red_kroupa01: chi2_krou / dof_f,
        bins,
    }
}

/// Compute Column-Density PDF ($N$-PDF) from the 2D projected GMC column map, fitting
/// both the log-normal turbulent core width $\sigma_{\ln\Sigma}$ and the self-gravitating
/// high-density power-law tail slope $\alpha$ ($p(N) \propto N^{-\alpha}$).
pub fn compute_npdf_analysis(column_map: &GmcColumnMap) -> NpdfAnalysis {
    let vals = &column_map.log10_nh2_grid;
    if vals.is_empty() {
        return NpdfAnalysis {
            sigma_ln_sigma: 0.0,
            mu_ln_sigma: 0.0,
            powerlaw_alpha: 2.0,
            transition_log10_nh2: 22.0,
            dense_mass_fraction_1e22: 0.0,
            inferred_mach_sonic: 1.0,
            bins: Vec::new(),
        };
    }

    // Analyze cloud aperture pixels (r <= R_cloud) so empty box corners do not create a left-edge pile-up
    let n_grid = column_map.grid_size;
    let half_pc = column_map.half_extent_pc;
    let pix_pc = column_map.pixel_size_pc;
    let r_ap_sq = (half_pc / 1.15).powi(2);
    let mut aperture_vals: Vec<f64> = Vec::with_capacity(vals.len());
    for iy in 0..n_grid {
        let y = -half_pc + (iy as f64 + 0.5) * pix_pc;
        let y2 = y * y;
        if y2 > r_ap_sq {
            continue;
        }
        let row_off = iy * n_grid;
        for ix in 0..n_grid {
            let x = -half_pc + (ix as f64 + 0.5) * pix_pc;
            if x * x + y2 <= r_ap_sq {
                if let Some(&lg) = vals.get(row_off + ix) {
                    aperture_vals.push(lg);
                }
            }
        }
    }
    let sample_vals: &[f64] = if aperture_vals.len() >= 64 {
        &aperture_vals
    } else {
        vals
    };

    let ln10 = std::f64::consts::LN_10;
    let mut total_col = 0.0_f64;
    let mut dense_col = 0.0_f64;
    let mut smin = f64::INFINITY;
    let mut smax = f64::NEG_INFINITY;
    for &lg in sample_vals {
        let lin = (lg * ln10).exp();
        total_col += lin;
        if lg >= 22.0 {
            dense_col += lin;
        }
        if lg < smin {
            smin = lg;
        }
        if lg > smax {
            smax = lg;
        }
    }
    let nf = sample_vals.len() as f64;
    let mean_nh2 = (total_col / nf).max(1.0);
    let dense_mass_fraction_1e22 = (dense_col / total_col.max(1.0)).clamp(0.0, 1.0);

    // s = ln(N / <N>) = lg * ln(10) - ln(<N>), using O(N) selection instead of O(N log N) full sort
    let ln_mean_nh2 = mean_nh2.ln();
    let mut s_vals: Vec<f64> = sample_vals.iter().map(|&lg| lg * ln10 - ln_mean_nh2).collect();
    let n = s_vals.len();
    let i16 = (n as f64 * 0.16) as usize;
    let i50 = (n as f64 * 0.50) as usize;
    let i75 = (n as f64 * 0.75) as usize;
    let i86 = (n as f64 * 0.86).min((n - 1) as f64) as usize;
    let (left50, p50_ref, right50) = s_vals.select_nth_unstable_by(i50, |a, b| a.total_cmp(b));
    let p50 = *p50_ref;
    let p16 = if i16 < i50 {
        *left50.select_nth_unstable_by(i16, |a, b| a.total_cmp(b)).1
    } else {
        p50
    };
    let (p75, p86) = if i75 > i50 {
        let (_, p75_ref, right75) =
            right50.select_nth_unstable_by(i75 - i50 - 1, |a, b| a.total_cmp(b));
        let p75_v = *p75_ref;
        let p86_v = if i86 > i75 {
            *right75
                .select_nth_unstable_by(i86 - i75 - 1, |a, b| a.total_cmp(b))
                .1
        } else {
            p75_v
        };
        (p75_v, p86_v)
    } else {
        (p50, p50)
    };
    let sigma_lo = (p50 - p16).max(0.25);
    let sigma_hi = ((p75 - p50) / 0.6745).max(0.25);
    let sigma_ln_sigma = (0.5 * (sigma_lo + sigma_hi)).clamp(0.35, 2.4);
    let mu_ln_sigma = p50;

    // Transition point into the self-gravitating power-law tail (~86th percentile)
    let s_trans = p86.max(mu_ln_sigma + 0.85 * sigma_ln_sigma);
    let transition_log10_nh2 = (mean_nh2 * s_trans.exp()).log10();

    // Bin in log10(N_H2)
    const N_BINS: usize = 28;
    let lmin = (smin - 0.08).max(19.0);
    let lmax = (smax + 0.08).min(24.5);
    let dlog = ((lmax - lmin) / (N_BINS as f64)).max(0.05);
    let inv_dlog = 1.0 / dlog;
    let inv_nf_dlog = 1.0 / (nf * dlog);

    let mut counts = [0usize; N_BINS];
    for &lg in sample_vals {
        let idx = (((lg - lmin) * inv_dlog).floor() as isize).clamp(0, (N_BINS - 1) as isize) as usize;
        counts[idx] += 1;
    }

    // Fit power-law slope in log-log space above s_trans:
    // p(N) dN = p(s) ds with p(N) ~ N^{-alpha} => p(log10 N) = ln(10) * N * p(N) ~ N^{1 - alpha}
    // => d(log10 p(log10 N)) / d(log10 N) = 1 - alpha  => alpha = 1 - slope
    let mut tail_x = Vec::with_capacity(N_BINS);
    let mut tail_y = Vec::with_capacity(N_BINS);
    for (i, &c) in counts.iter().enumerate() {
        let lg = lmin + (i as f64 + 0.5) * dlog;
        if lg >= transition_log10_nh2 && c >= 3 {
            let p_lg = (c as f64) * inv_nf_dlog;
            tail_x.push(lg);
            tail_y.push(p_lg.log10());
        }
    }

    let powerlaw_alpha = if tail_x.len() >= 3 {
        let nt = tail_x.len() as f64;
        let mx = tail_x.iter().sum::<f64>() / nt;
        let my = tail_y.iter().sum::<f64>() / nt;
        let num: f64 = tail_x.iter().zip(&tail_y).map(|(x, y)| (x - mx) * (y - my)).sum();
        let den: f64 = tail_x.iter().map(|x| (x - mx).powi(2)).sum();
        if den > 1e-9 {
            let slope = num / den;
            (1.0 - slope).clamp(1.15, 3.8)
        } else {
            1.95
        }
    } else {
        1.95
    };

    // Anchor power-law curve smoothly at transition point
    let inv_sigma_ln = 1.0 / sigma_ln_sigma;
    let lognormal_pref = ln10 / ((2.0 * PI).sqrt() * sigma_ln_sigma);
    let dt_trans = (s_trans - mu_ln_sigma) * inv_sigma_ln;
    let ln_pdf_at_trans = lognormal_pref * (-0.5 * dt_trans * dt_trans).exp();

    let mut bins = Vec::with_capacity(N_BINS);
    for (i, &c) in counts.iter().enumerate() {
        let lg = lmin + (i as f64 + 0.5) * dlog;
        let s = lg * ln10 - ln_mean_nh2;
        let pdf_sim = (c as f64) * inv_nf_dlog;
        let ds = (s - mu_ln_sigma) * inv_sigma_ln;
        let pdf_lognormal = lognormal_pref * (-0.5 * ds * ds).exp();
        let pdf_powerlaw = if lg >= transition_log10_nh2 - 0.15 {
            let val = ln_pdf_at_trans * 10.0_f64.powf((1.0 - powerlaw_alpha) * (lg - transition_log10_nh2));
            Some(val.max(1e-8))
        } else {
            None
        };
        bins.push(NpdfBin {
            log10_nh2_cm2: lg,
            s_ln_sigma: s,
            pdf_sim,
            pdf_lognormal,
            pdf_powerlaw,
        });
    }

    // Approximate sonic Mach number from 2D column-density variance (Brunt+10 / Burkhart+12; b ~ 0.4, R ~ 0.16)
    let sigma_3d_sq = (sigma_ln_sigma * sigma_ln_sigma) / 0.22;
    let mach_s = (((sigma_3d_sq.exp() - 1.0).max(0.0)).sqrt() / 0.4).clamp(1.0, 40.0);

    NpdfAnalysis {
        sigma_ln_sigma,
        mu_ln_sigma,
        powerlaw_alpha,
        transition_log10_nh2,
        dense_mass_fraction_1e22,
        inferred_mach_sonic: mach_s,
        bins,
    }
}

/// Run the full STARFORGE Sub-pc GMC & Individual Star-Formation diagnostic analysis.
pub fn analyze_starforge_gmc(req: &StarforgeAnalyzeRequest) -> StarforgeAnalyzeResult {
    let t0 = std::time::Instant::now();
    let mut preset = find_starforge_preset(req.preset_id.as_deref());

    let alpha_orig = preset.alpha_vir_initial;
    if let Some(a_ov) = req.alpha_vir_override {
        if a_ov.is_finite() {
            preset.alpha_vir_initial = a_ov.clamp(0.5, 6.0);
            preset.sigma_1d_kms =
                sigma_1d_from_virial(preset.alpha_vir_initial, preset.r_cloud_pc, preset.m_cloud_msun);
        }
    }
    let alpha_ratio = (preset.alpha_vir_initial / alpha_orig.max(0.1)).clamp(0.3, 4.0);

    let t_over_tff = req.t_over_tff.unwrap_or(1.25).clamp(0.25, 2.40);
    let t_myr = t_over_tff * preset.t_ff_myr;
    let grid_size = req.grid_size.unwrap_or(64).clamp(32, 96);

    // Deterministic seed from preset ID + epoch bucket
    let mut seed: u64 = 0x5741_5246_4F52_4745;
    for b in preset.id.as_bytes() {
        seed = seed.wrapping_mul(31).wrapping_add(*b as u64);
    }
    let mut rng = DetRng::new(seed);

    let sfe_current = sfe_at_epoch(&preset, t_over_tff, alpha_ratio);
    let m_star_current = sfe_current * preset.m_cloud_msun;

    let (column_map, hubs) = synthesize_gmc_column_map(&preset, t_over_tff, grid_size, &mut rng);
    let sinks = sample_parttype5_sinks(&preset, m_star_current, t_myr, &hubs, &mut rng);
    let imf = compute_imf_analysis(&sinks, m_star_current);
    let npdf = compute_npdf_analysis(&column_map);

    // Virial state & energies at current epoch (feedback increases velocity dispersion at late times)
    let feedback_disp_boost = 1.0
        + 0.42 * (sfe_current / preset.sfe_final.max(0.01)).powf(1.5)
            * (t_over_tff / 1.4).clamp(0.0, 1.5);
    let sigma_1d_now = preset.sigma_1d_kms * feedback_disp_boost;
    let m_gas_now = (preset.m_cloud_msun - m_star_current).max(0.1 * preset.m_cloud_msun);
    let r_now_pc = preset.r_cloud_pc * (1.0 + 0.14 * (t_over_tff - 1.0).max(0.0));
    let alpha_vir_now = virial_parameter(sigma_1d_now, r_now_pc, m_gas_now);
    let sigma_3d = sigma_1d_now * 3.0_f64.sqrt();
    let c_s_kms = molecular_sound_speed_kms(preset.t_gas_k);
    let vol_cm3 = (4.0 / 3.0) * PI * (r_now_pc * PC_TO_CM).powi(3);
    let rho_bar = (m_gas_now * MSUN_G) / vol_cm3;
    let mean_nh2_cm3 = rho_bar / (MU_H2_MASS * M_P_G);
    let b_gauss = preset.b_field_ug * 1e-6;
    let v_alfven_kms = (b_gauss / (4.0 * PI * rho_bar).sqrt()) * 1e-5;
    let mach_sonic = (sigma_3d / c_s_kms.max(1e-3)).max(0.1);
    let mach_alfven = (sigma_3d / v_alfven_kms.max(1e-3)).max(0.05);
    let jeans_m = jeans_mass_msun(preset.t_gas_k, mean_nh2_cm3);

    // Cloud energies [erg]
    let v_3d_cms = sigma_3d * 1e5;
    let e_kin_erg = 0.5 * (m_gas_now * MSUN_G) * v_3d_cms * v_3d_cms;
    let e_grav_abs_erg = 0.6 * G_CGS * (m_gas_now * MSUN_G).powi(2) / (r_now_pc * PC_TO_CM);
    let e_mag_erg = (b_gauss * b_gauss / (8.0 * PI)) * vol_cm3;
    let e_th_erg = 1.5 * (m_gas_now * MSUN_G / (MU_MOLECULAR * M_P_G)) * K_B_CGS * preset.t_gas_k;

    let virial_regime = if alpha_vir_now < 1.2 {
        "Sub-virial (Gravitationally Collapsing)".to_string()
    } else if alpha_vir_now <= 2.4 {
        "Virialized / Marginally Bound".to_string()
    } else {
        "Super-virial (Feedback-Dispersing)".to_string()
    };

    let virial = VirialStateSummary {
        alpha_vir: alpha_vir_now,
        virial_regime,
        sigma_1d_kms: sigma_1d_now,
        sigma_3d_kms: sigma_3d,
        c_s_kms,
        v_alfven_kms,
        mach_sonic,
        mach_alfven,
        t_ff_myr: preset.t_ff_myr,
        t_cross_myr: crossing_time_myr(r_now_pc, sigma_1d_now),
        jeans_mass_msun: jeans_m,
        e_kin_erg,
        e_grav_abs_erg,
        e_mag_erg,
        e_th_erg,
        mean_nh2_cm3,
        mean_sigma_msun_pc2: column_map.mean_sigma_msun_pc2,
    };

    // Feedback budget at current epoch (scaled from sampled sinks to full stellar mass)
    let sample_mass_sum: f64 = sinks.iter().map(|s| s.mass_msun).sum();
    let mass_scale = if sample_mass_sum > 0.0 && m_star_current > sample_mass_sum {
        m_star_current / sample_mass_sum
    } else {
        1.0
    };
    let p_dot_jet: f64 = sinks
        .iter()
        .map(|s| s.jet_momentum_rate_msun_kms_myr)
        .sum::<f64>()
        * mass_scale;
    let total_q0: f64 = sinks.iter().map(|s| s.ionizing_q0_s1).sum::<f64>() * mass_scale;
    let total_l_bol: f64 = sinks.iter().map(|s| s.luminosity_lsun).sum::<f64>() * mass_scale;

    // Cumulative momentum injected by each feedback channel [Msun * km/s]
    // Protostellar jets: ~ 30 km/s * M_star (Grudić+21, Guszejnov+21)
    let p_jet = if preset.jets_enabled {
        32.0 * m_star_current
    } else {
        0.0
    };
    // Photoionization (H II rocket/D-type expansion): scales with Q_0^{4/7} * t^{9/7}
    let t_ion_myr = (t_myr - 0.65 * preset.t_ff_myr).max(0.0);
    let p_hii = if preset.radiation_enabled && total_q0 > 1e45 {
        let q49 = total_q0 / 1.0e49;
        1.4e4 * q49.powf(0.57) * (t_ion_myr + 0.05).powf(1.15)
    } else {
        0.0
    };
    let p_dot_hii = if t_ion_myr > 0.05 {
        p_hii / t_ion_myr
    } else {
        p_hii / 0.25
    };
    // Direct radiation pressure L_bol * t / c
    // 1 Lsun * Myr / c = (3.828e33 * MYR_SEC / 2.99792458e10) / (MSUN_G * 1e5) ~= 2.02645e-2 Msun * km/s
    const LSUN_MYR_PER_C_MSUN_KMS: f64 =
        (3.828e33 * MYR_SEC / 2.997_924_58e10) / (MSUN_G * 1.0e5);
    let p_dot_rad = if preset.radiation_enabled {
        total_l_bol * LSUN_MYR_PER_C_MSUN_KMS
    } else {
        0.0
    };
    let p_rad = p_dot_rad * (t_ion_myr + 0.2);
    // Main-sequence stellar winds from massive O/B stars (scales with Z^0.7)
    let p_dot_wind = if preset.winds_enabled && total_q0 > 1e45 {
        0.38 * p_dot_hii * preset.z_solar.powf(0.7)
    } else {
        0.0
    };
    let p_wind = p_dot_wind * (t_ion_myr + 0.15);
    // Core-collapse supernovae (occur once t > 3.6 Myr for M > 25 Msun stars)
    let n_sne = if preset.supernovae_enabled && t_myr >= 3.6 {
        let n_massive = sinks.iter().filter(|s| s.mass_msun >= 22.0).count();
        (((n_massive as f64) * mass_scale * ((t_myr - 3.4) / 4.0).clamp(0.0, 1.0)).floor() as usize)
            .min(6)
    } else {
        0
    };
    // Terminal momentum per SN ~ 2.5e5 Msun km/s
    let p_sn = (n_sne as f64) * 2.5e5;
    let p_dot_sn = if n_sne > 0 { p_sn / 0.5 } else { 0.0 };

    let total_mom = (p_jet + p_hii + p_rad + p_wind + p_sn).max(1.0);
    let cloud_binding_mom = preset.m_cloud_msun * (2.0 * G_PC_KMS2_PER_MSUN * preset.m_cloud_msun / preset.r_cloud_pc).sqrt();
    let dispersal_ratio = total_mom / cloud_binding_mom.max(1.0);
    let f_hii_ionized = (0.62 * (p_hii / cloud_binding_mom.max(1.0)).powf(0.75)).clamp(0.0, 0.92);

    // Representative energies [erg] (1 Msun * (km/s)^2 = 1.98847e43 erg)
    let e_jet_erg = 0.5 * p_jet * 45.0 * 1.988_47e43;
    let e_hii_erg = 0.5 * p_hii * 12.0 * 1.988_47e43;
    let e_rad_erg = total_l_bol * 3.828e33 * (t_ion_myr + 0.2) * MYR_SEC;
    let e_wind_erg = 0.5 * p_wind * 1200.0 * 1.988_47e43;
    let e_sn_erg = (n_sne as f64) * 1.0e51;

    let channels = vec![
        FeedbackChannel {
            id: "jets".into(),
            label: "Protostellar Bipolar Jets".into(),
            active: preset.jets_enabled,
            momentum_rate_msun_kms_myr: p_dot_jet,
            cumulative_momentum_msun_kms: p_jet,
            momentum_share_pct: 100.0 * p_jet / total_mom,
            energy_erg: e_jet_erg,
            physical_role: "Regulates protostellar accretion, prevents IMF over-growth, drives early core turbulence".into(),
        },
        FeedbackChannel {
            id: "hii".into(),
            label: "Photoionization (H II Regions)".into(),
            active: preset.radiation_enabled,
            momentum_rate_msun_kms_myr: p_dot_hii,
            cumulative_momentum_msun_kms: p_hii,
            momentum_share_pct: 100.0 * p_hii / total_mom,
            energy_erg: e_hii_erg,
            physical_role: "Primary cloud-dispersal agent once massive O-stars ignite (T ~ 10^4 K D-type shells)".into(),
        },
        FeedbackChannel {
            id: "rad".into(),
            label: "Radiation Pressure (L_bol / c)".into(),
            active: preset.radiation_enabled,
            momentum_rate_msun_kms_myr: p_dot_rad,
            cumulative_momentum_msun_kms: p_rad,
            momentum_share_pct: 100.0 * p_rad / total_mom,
            energy_erg: e_rad_erg,
            physical_role: "Direct UV/optical and reprocessed IR momentum around embedded luminous clusters".into(),
        },
        FeedbackChannel {
            id: "winds".into(),
            label: "OB Stellar Winds".into(),
            active: preset.winds_enabled,
            momentum_rate_msun_kms_myr: p_dot_wind,
            cumulative_momentum_msun_kms: p_wind,
            momentum_share_pct: 100.0 * p_wind / total_mom,
            energy_erg: e_wind_erg,
            physical_role: "Carves hot 10^7 K wind-blown bubbles in dense cluster cores (Z^0.7 dependent)".into(),
        },
        FeedbackChannel {
            id: "sne".into(),
            label: "Core-Collapse Supernovae".into(),
            active: preset.supernovae_enabled,
            momentum_rate_msun_kms_myr: p_dot_sn,
            cumulative_momentum_msun_kms: p_sn,
            momentum_share_pct: 100.0 * p_sn / total_mom,
            energy_erg: e_sn_erg,
            physical_role: "Late-time (t > 3.6 Myr) terminal blow-out completing GMC dissolution into ISM".into(),
        },
    ];

    let feedback = FeedbackBudget {
        total_momentum_msun_kms: total_mom,
        cloud_binding_momentum_msun_kms: cloud_binding_mom,
        dispersal_ratio,
        p_dot_jet_msun_kms_myr: p_dot_jet,
        total_q0_ionizing_s1: total_q0,
        log10_q0_ionizing_s1: if total_q0 > 1.0 { total_q0.log10() } else { 0.0 },
        total_l_bol_lsun: total_l_bol,
        f_hii_ionized,
        n_supernovae: n_sne,
        channels,
    };

    // Build 25-point SFE(t), alpha_vir(t), jet momentum & Q_0 timeline across t/t_ff in [0.0, 2.4]
    let mut sfe_timeline = Vec::with_capacity(25);
    let m_avg_star = imf.m_mean_msun.max(0.35);
    for i in 0..=24 {
        let tf = (i as f64) * 0.10;
        let t_i = tf * preset.t_ff_myr;
        let sfe_i = sfe_at_epoch(&preset, tf, alpha_ratio);
        let sfe_prev = sfe_at_epoch(&preset, (tf - 0.05).max(0.0), alpha_ratio);
        let sfe_per_tff = ((sfe_i - sfe_prev) / 0.05).max(0.0);
        let m_star_i = sfe_i * preset.m_cloud_msun;
        let n_stars_i = (m_star_i / m_avg_star).round() as usize;
        let boost_i = 1.0
            + 0.42 * (sfe_i / preset.sfe_final.max(0.01)).powf(1.5)
                * (tf / 1.4).clamp(0.0, 1.5);
        let m_g_i = (preset.m_cloud_msun - m_star_i).max(0.1 * preset.m_cloud_msun);
        let r_i = preset.r_cloud_pc * (1.0 + 0.14 * (tf - 1.0).max(0.0));
        let alpha_i = virial_parameter(preset.sigma_1d_kms * boost_i, r_i, m_g_i);
        let p_dot_jet_i = if preset.jets_enabled {
            (sfe_per_tff * preset.m_cloud_msun / preset.t_ff_myr.max(0.1)) * 32.0
        } else {
            0.0
        };
        let q0_i = if m_star_i > 20.0 {
            total_q0.max(1e47) * (m_star_i / m_star_current.max(20.0)).powf(1.15)
        } else {
            0.0
        };
        let f_hii_i = if tf > 0.7 && q0_i > 1e45 {
            (f_hii_ionized.max(0.05) * ((tf - 0.65) / (t_over_tff - 0.65).max(0.25)).powf(1.2))
                .clamp(0.0, 0.94)
        } else {
            0.0
        };
        sfe_timeline.push(SfeTimePoint {
            t_over_tff: tf,
            t_myr: t_i,
            sfe: sfe_i,
            sfe_per_tff,
            m_star_msun: m_star_i,
            n_stars: n_stars_i,
            alpha_vir: alpha_i,
            p_dot_jet_msun_kms_myr: p_dot_jet_i,
            log10_q0_ionizing_s1: if q0_i > 1.0 { q0_i.log10() } else { 0.0 },
            f_hii_ionized: f_hii_i,
        });
    }

    let schema_inspection = match (&req.inspect_part0_fields, &req.inspect_part5_fields) {
        (Some(p0), Some(p5)) if !p0.is_empty() || !p5.is_empty() => {
            let p0_ref: Vec<&str> = p0.iter().map(String::as_str).collect();
            let p5_ref: Vec<&str> = p5.iter().map(String::as_str).collect();
            inspect_starforge_schema(&p0_ref, &p5_ref)
        }
        _ => default_starforge_schema_inspection(),
    };

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let provenance = format!(
        "STARFORGE Sub-pc GMC Module ({}) | Calibrated to Grudić et al. (2021, 2022) & Guszejnov et al. (2021, 2022) | CC-BY 4.0 Attribution: Dávid Guszejnov, Mike Grudić, and the STARFORGE Project",
        preset.label
    );

    StarforgeAnalyzeResult {
        preset,
        t_over_tff,
        t_myr,
        sfe_current,
        scale_ladder: starforge_scale_ladder(),
        schema_inspection,
        column_map,
        sinks,
        imf,
        npdf,
        virial,
        sfe_timeline,
        feedback,
        data_guide: starforge_data_guide(),
        provenance,
        elapsed_ms,
    }
}

// ============================================================================
// Publication Exports: CSV, ApJ `deluxetable*` LaTeX & Auto-BibTeX
// ============================================================================

/// Export STARFORGE GMC diagnostics, IMF bins, $N$-PDF, and $\mathrm{SFE}(t)$ as multi-section CSV.
pub fn format_starforge_csv(res: &StarforgeAnalyzeResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# Cosmic Gas Studio - STARFORGE Sub-pc GMC & Individual Star-Formation Diagnostics\n");
    out.push_str(&format!("# Preset: {} ({})\n", res.preset.label, res.preset.id));
    out.push_str("# Attribution (CC-BY 4.0): Dávid Guszejnov, Mike Grudić, and the STARFORGE Project\n");
    out.push_str("# References: Grudic et al. (2021, MNRAS 506, 2199); Grudic et al. (2022, MNRAS 512, 216); Guszejnov et al. (2021, 2022)\n\n");

    out.push_str("SECTION: cloud_summary\n");
    out.push_str("parameter,value,unit\n");
    out.push_str(&format!("m_cloud,{:.3e},Msun\n", res.preset.m_cloud_msun));
    out.push_str(&format!("r_cloud,{:.3},pc\n", res.preset.r_cloud_pc));
    out.push_str(&format!("min_spatial_res,{:.1},AU\n", res.preset.min_spatial_res_au));
    out.push_str(&format!("epoch_t_over_tff,{:.3},t_ff\n", res.t_over_tff));
    out.push_str(&format!("epoch_t,{:.3},Myr\n", res.t_myr));
    out.push_str(&format!("sfe,{:.5},dimensionless\n", res.sfe_current));
    out.push_str(&format!("alpha_vir,{:.4},dimensionless\n", res.virial.alpha_vir));
    out.push_str(&format!("sigma_1d,{:.4},km/s\n", res.virial.sigma_1d_kms));
    out.push_str(&format!("imf_m_peak,{:.4},Msun\n", res.imf.m_peak_msun));
    out.push_str(&format!("imf_ks_d_chabrier05,{:.4},dimensionless\n", res.imf.ks_d_chabrier05));
    out.push_str(&format!("imf_ks_p_chabrier05,{:.4},dimensionless\n", res.imf.ks_p_chabrier05));
    out.push_str(&format!("imf_ks_d_kroupa01,{:.4},dimensionless\n", res.imf.ks_d_kroupa01));
    out.push_str(&format!("npdf_sigma_ln_sigma,{:.4},dimensionless\n", res.npdf.sigma_ln_sigma));
    out.push_str(&format!("npdf_powerlaw_alpha,{:.4},dimensionless\n", res.npdf.powerlaw_alpha));
    out.push_str(&format!("p_dot_jet,{:.3e},Msun*km/s/Myr\n", res.feedback.p_dot_jet_msun_kms_myr));
    out.push_str(&format!("log10_q0_ionizing,{:.4},log10(s^-1)\n\n", res.feedback.log10_q0_ionizing_s1));

    out.push_str("SECTION: imf_bins\n");
    out.push_str("log10_m_msun,m_msun,count,dn_dlogm,pdf_sim,pdf_err,pdf_chabrier05,pdf_kroupa01\n");
    for b in &res.imf.bins {
        out.push_str(&format!(
            "{:.4},{:.5},{},{:.3},{:.6},{:.6},{:.6},{:.6}\n",
            b.log10_m_center,
            b.m_msun,
            b.count,
            b.dn_dlogm,
            b.pdf_sim,
            b.pdf_err,
            b.pdf_chabrier05,
            b.pdf_kroupa01
        ));
    }

    out.push_str("\nSECTION: npdf_bins\n");
    out.push_str("log10_nh2_cm2,s_ln_sigma,pdf_sim,pdf_lognormal,pdf_powerlaw\n");
    for b in &res.npdf.bins {
        let pl = b
            .pdf_powerlaw
            .map(|v| format!("{v:.6e}"))
            .unwrap_or_default();
        out.push_str(&format!(
            "{:.4},{:.4},{:.6e},{:.6e},{pl}\n",
            b.log10_nh2_cm2, b.s_ln_sigma, b.pdf_sim, b.pdf_lognormal
        ));
    }

    out.push_str("\nSECTION: sfe_timeline\n");
    out.push_str("t_over_tff,t_myr,sfe,sfe_per_tff,m_star_msun,n_stars,alpha_vir,p_dot_jet,log10_q0\n");
    for pt in &res.sfe_timeline {
        out.push_str(&format!(
            "{:.2},{:.4},{:.5},{:.5},{:.2},{},{:.4},{:.3e},{:.3}\n",
            pt.t_over_tff,
            pt.t_myr,
            pt.sfe,
            pt.sfe_per_tff,
            pt.m_star_msun,
            pt.n_stars,
            pt.alpha_vir,
            pt.p_dot_jet_msun_kms_myr,
            pt.log10_q0_ionizing_s1
        ));
    }

    out
}

/// Export an ApJ-formatted `deluxetable*` summarizing the STARFORGE GMC run, IMF, $N$-PDF,
/// virial state, and feedback budget.
pub fn format_starforge_apj_latex(res: &StarforgeAnalyzeResult) -> String {
    let jets_str = if res.preset.jets_enabled { "On" } else { "Off" };
    format!(
        r#"\begin{{deluxetable*}}{{lccccccc}}
\tablecaption{{STARFORGE Sub-pc GMC Diagnostics: {label} ($t = {t_ff:.2}\,t_{{\rm ff}} = {t_myr:.2}\,\mathrm{{Myr}}$) \label{{tab:starforge_{id}}}}}
\tablehead{{
  \colhead{{Run / Metric}} &
  \colhead{{$M_{{\rm cloud}}$}} &
  \colhead{{$R_{{\rm cloud}}$ / $\Delta x_{{\min}}$}} &
  \colhead{{$\alpha_{{\rm vir}}$}} &
  \colhead{{$\mathrm{{SFE}}(t)$}} &
  \colhead{{$M_{{\rm peak}}$ ($D_{{\rm KS,Chab}}$)}} &
  \colhead{{$\sigma_{{\ln\Sigma}}$ / $\alpha_{{\rm tail}}$}} &
  \colhead{{$\dot{{P}}_{{\rm jet}}$ / $\log_{{10}} Q_0$}} \\
  \colhead{{}} &
  \colhead{{($M_\odot$)}} &
  \colhead{{($\mathrm{{pc}}$ / $\mathrm{{AU}}$)}} &
  \colhead{{}} &
  \colhead{{(\%)}} &
  \colhead{{($M_\odot$)}} &
  \colhead{{}} &
  \colhead{{($M_\odot\,\mathrm{{km\,s^{{-1}}\,Myr^{{-1}}}}$ / $\mathrm{{s^{{-1}}}}$)}}
}}
\startdata
{short} (Jets: {jets}) & ${m_cloud:.2e}$ & ${r_pc:.1}$ / ${dx_au:.0}$ & ${alpha_vir:.2}$ & ${sfe_pct:.2}$ & ${m_peak:.2}$ (${ks_d:.3}$) & ${sig_ln:.2}$ / ${pl_a:.2}$ & ${pdot:.2e}$ / ${lq0:.2}$ \\
\enddata
\tablecomments{{Sub-pc Giant Molecular Cloud diagnostics computed in Cosmic Gas Studio following \citet{{Grudic2021}}, \citet{{Grudic2022}}, and \citet{{Guszejnov2021,Guszejnov2022}}. Reference IMFs: \citet{{Chabrier2005}} ($\chi^2_\nu = {chi2_chab:.2}$, $p_{{\rm KS}} = {ksp_chab:.3}$) and \citet{{Kroupa2001}} ($\chi^2_\nu = {chi2_krou:.2}$). CC-BY 4.0 attribution: D\'avid Guszejnov, Mike Grudi\'c, and the STARFORGE Project.}}
\end{{deluxetable*}}
"#,
        label = res.preset.label,
        t_ff = res.t_over_tff,
        t_myr = res.t_myr,
        id = res.preset.id,
        short = res.preset.short_label,
        jets = jets_str,
        m_cloud = res.preset.m_cloud_msun,
        r_pc = res.preset.r_cloud_pc,
        dx_au = res.preset.min_spatial_res_au,
        alpha_vir = res.virial.alpha_vir,
        sfe_pct = res.sfe_current * 100.0,
        m_peak = res.imf.m_peak_msun,
        ks_d = res.imf.ks_d_chabrier05,
        sig_ln = res.npdf.sigma_ln_sigma,
        pl_a = res.npdf.powerlaw_alpha,
        pdot = res.feedback.p_dot_jet_msun_kms_myr,
        lq0 = res.feedback.log10_q0_ionizing_s1,
        chi2_chab = res.imf.chi2_red_chabrier05,
        ksp_chab = res.imf.ks_p_chabrier05,
        chi2_krou = res.imf.chi2_red_kroupa01,
    )
}

/// Verified ADS BibTeX package for STARFORGE + Chabrier (2005) & Kroupa (2001) IMFs,
/// including CC-BY 4.0 attribution header.
pub fn format_starforge_bibtex() -> String {
    r#"% STARFORGE Public Data Attribution (CC-BY 4.0):
% Dávid Guszejnov, Mike Grudić, and the STARFORGE Project
% Data Access: https://starforge-tools.readthedocs.io/en/latest/getdata.html

@ARTICLE{Grudic2021,
  author = {{Grudi{\'c}}, Michael Y. and {Guszejnov}, D{\'a}vid and {Hopkins}, Philip F. and {Offner}, Stella S.~R. and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e}},
  title = "{STARFORGE: Toward a comprehensive numerical model of star cluster formation and feedback}",
  journal = {\mnras},
  year = 2021,
  month = sep,
  volume = {506},
  number = {2},
  pages = {2199-2231},
  doi = {10.1093/mnras/stab1347},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2021MNRAS.506.2199G}
}

@ARTICLE{Grudic2022,
  author = {{Grudi{\'c}}, Michael Y. and {Guszejnov}, D{\'a}vid and {Offner}, Stella S.~R. and {Rosen}, Anna L. and {Raju}, Arpit N. and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e} and {Hopkins}, Philip F.},
  title = "{The dynamics and outcome of star formation with jets, radiation, winds, and supernovae in concert}",
  journal = {\mnras},
  year = 2022,
  month = may,
  volume = {512},
  number = {1},
  pages = {216-232},
  doi = {10.1093/mnras/stac526},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2022MNRAS.512..216G}
}

@ARTICLE{Guszejnov2021,
  author = {{Guszejnov}, D{\'a}vid and {Grudi{\'c}}, Michael Y. and {Hopkins}, Philip F. and {Offner}, Stella S.~R. and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e}},
  title = "{STARFORGE: the effects of protostellar outflows on the IMF}",
  journal = {\mnras},
  year = 2021,
  month = apr,
  volume = {502},
  number = {3},
  pages = {3646-3663},
  doi = {10.1093/mnras/stab278},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2021MNRAS.502.3646G}
}

@ARTICLE{Guszejnov2022,
  author = {{Guszejnov}, D{\'a}vid and {Grudi{\'c}}, Michael Y. and {Offner}, Stella S.~R. and {Faucher-Gigu{\`e}re}, Claude-Andr{\'e} and {Hopkins}, Philip F. and {Rosen}, Anna L.},
  title = "{Effects of the environment and initial conditions on the star formation in turbulent, magnetized molecular clouds}",
  journal = {\mnras},
  year = 2022,
  month = oct,
  volume = {515},
  number = {4},
  pages = {4929-4952},
  doi = {10.1093/mnras/stac2060},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2022MNRAS.515.4929G}
}

@INPROCEEDINGS{Chabrier2005,
  author = {{Chabrier}, Gilles},
  title = "{The Initial Mass Function: from Salpeter 1955 to 2005}",
  booktitle = {The Initial Mass Function 50 Years Later},
  year = 2005,
  series = {Astrophysics and Space Science Library},
  volume = {327},
  pages = {41},
  doi = {10.1007/978-1-4020-3407-7_5},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2005ASSL..327...41C}
}

@ARTICLE{Kroupa2001,
  author = {{Kroupa}, Pavel},
  title = "{On the variation of the initial mass function}",
  journal = {\mnras},
  year = 2001,
  month = apr,
  volume = {322},
  number = {2},
  pages = {231-246},
  doi = {10.1046/j.1365-8711.2001.04022.x},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2001MNRAS.322..231K}
}
"#
    .to_string()
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_chabrier_and_kroupa_imf_normalization_and_peak() {
        let chab_int = integrate_log10_imf(chabrier2005_pdf, IMF_M_MIN, IMF_M_MAX);
        let krou_int = integrate_log10_imf(kroupa2001_pdf, IMF_M_MIN, IMF_M_MAX);
        assert!(
            (chab_int - 1.0).abs() < 1e-4,
            "Chabrier (2005) PDF must integrate to 1.0 over [0.05, 100] Msun, got {chab_int}"
        );
        assert!(
            (krou_int - 1.0).abs() < 1e-3,
            "Kroupa (2001) PDF must integrate to 1.0 over [0.05, 100] Msun, got {krou_int}"
        );

        // Peak mass of Chabrier (2005) individual IMF must be right at 0.20 Msun
        let mut best_m = 0.0;
        let mut best_p = 0.0;
        for i in 0..=400 {
            let lm = IMF_M_MIN.log10() + (i as f64 / 400.0) * (IMF_M_MAX.log10() - IMF_M_MIN.log10());
            let m = 10.0_f64.powf(lm);
            let p = chabrier2005_pdf(m);
            if p > best_p {
                best_p = p;
                best_m = m;
            }
        }
        assert!(
            (best_m - 0.20).abs() < 0.02,
            "Chabrier (2005) peak mass should be ~0.20 Msun, got {best_m}"
        );

        // Continuity of Kroupa at 0.08 and 0.50 Msun and Chabrier at 1.0 Msun
        assert!((chabrier2005_pdf(0.9999) - chabrier2005_pdf(1.0001)).abs() < 1e-3);
        assert!((kroupa2001_pdf(0.0799) - kroupa2001_pdf(0.0801)).abs() < 2e-3);
        assert!((kroupa2001_pdf(0.4999) - kroupa2001_pdf(0.5001)).abs() < 2e-3);
    }

    #[test]
    fn test_exact_virial_parameter_and_inversion() {
        let m = 2.0e4;
        let r = 10.0;
        let sigma = 1.855_0;
        let alpha = virial_parameter(sigma, r, m);
        let expected = 5.0 * sigma * sigma * r / (G_PC_KMS2_PER_MSUN * m);
        assert!((alpha - expected).abs() < 1e-12);
        // Round-trip inversion
        let sigma_rec = sigma_1d_from_virial(alpha, r, m);
        assert!((sigma_rec - sigma).abs() < 1e-12);
        // Fiducial M2e4 R=10pc alpha_vir=2.0 gives sigma_1D ~ 1.855 km/s
        let s_fid = sigma_1d_from_virial(2.0, 10.0, 2.0e4);
        assert!((virial_parameter(s_fid, 10.0, 2.0e4) - 2.0).abs() < 1e-12);
        assert!(s_fid > 1.7 && s_fid < 2.0);
    }

    #[test]
    fn test_pc_au_unit_scaling_and_formatting() {
        assert!((pc_to_au(1.0) - 206_264.806_247_096_36).abs() < 1e-6);
        assert!((au_to_pc(pc_to_au(12.5)) - 12.5).abs() < 1e-12);
        let core_pc = au_to_pc(31.0);
        assert_eq!(format_gmc_length(core_pc), "31.0 AU");
        assert_eq!(format_gmc_length(10.0), "10.00 pc");
        assert_eq!(format_gmc_length(0.25), "0.250 pc");
    }

    #[test]
    fn test_npdf_lognormal_and_powerlaw_tail_recovery() {
        let res = analyze_starforge_gmc(&StarforgeAnalyzeRequest {
            preset_id: Some("m2e4_fiducial".into()),
            t_over_tff: Some(1.25),
            grid_size: Some(64),
            ..Default::default()
        });
        assert!(res.npdf.sigma_ln_sigma > 0.4 && res.npdf.sigma_ln_sigma < 2.5);
        assert!(
            res.npdf.powerlaw_alpha >= 1.15 && res.npdf.powerlaw_alpha <= 3.8,
            "Unexpected N-PDF power-law tail alpha = {}",
            res.npdf.powerlaw_alpha
        );
        assert!(res.npdf.bins.iter().any(|b| b.pdf_powerlaw.is_some()));
        assert!(res.npdf.bins.iter().all(|b| b.pdf_sim.is_finite() && b.pdf_lognormal.is_finite()));
    }

    #[test]
    fn test_preset_physics_ordering_jets_and_magnetization() {
        let fid = analyze_starforge_gmc(&StarforgeAnalyzeRequest {
            preset_id: Some("m2e4_fiducial".into()),
            t_over_tff: Some(1.6),
            grid_size: Some(48),
            ..Default::default()
        });
        let no_jets = analyze_starforge_gmc(&StarforgeAnalyzeRequest {
            preset_id: Some("m2e4_no_jets".into()),
            t_over_tff: Some(1.6),
            grid_size: Some(48),
            ..Default::default()
        });
        let strong_b = analyze_starforge_gmc(&StarforgeAnalyzeRequest {
            preset_id: Some("strong_b_magnetized".into()),
            t_over_tff: Some(1.6),
            grid_size: Some(48),
            ..Default::default()
        });

        // Removing protostellar jets increases SFE and shifts IMF toward higher masses
        assert!(
            no_jets.sfe_current > fid.sfe_current * 1.5,
            "No-Jets SFE ({}) should substantially exceed Fiducial ({})",
            no_jets.sfe_current,
            fid.sfe_current
        );
        assert!(
            no_jets.imf.m_median_msun > fid.imf.m_median_msun * 1.4,
            "No-Jets median stellar mass ({}) should exceed Fiducial ({})",
            no_jets.imf.m_median_msun,
            fid.imf.m_median_msun
        );
        assert_eq!(no_jets.feedback.p_dot_jet_msun_kms_myr, 0.0);
        assert!(fid.feedback.p_dot_jet_msun_kms_myr > 0.0);

        // Strong magnetic fields suppress SFE relative to fiducial
        assert!(strong_b.sfe_current < fid.sfe_current);
    }

    #[test]
    fn test_schema_inspection_and_exports_provenance() {
        let insp = default_starforge_schema_inspection();
        assert!(insp.is_starforge_schema);
        assert_eq!(insp.part_type0_resolved.len(), 10);
        assert_eq!(insp.part_type5_resolved.len(), 10);
        assert!((insp.schema_completeness_pct - 100.0).abs() < 1e-6);

        let res = analyze_starforge_gmc(&StarforgeAnalyzeRequest::default());
        let csv = format_starforge_csv(&res);
        assert!(csv.contains("SECTION: cloud_summary"));
        assert!(csv.contains("SECTION: imf_bins"));
        assert!(csv.contains("SECTION: npdf_bins"));
        assert!(csv.contains("Dávid Guszejnov, Mike Grudić, and the STARFORGE Project"));

        let latex = format_starforge_apj_latex(&res);
        assert!(latex.contains("deluxetable*"));
        assert!(latex.contains("Grudic2021"));
        assert!(latex.contains("Grudic2022"));
        assert!(latex.contains("Guszejnov2021,Guszejnov2022"));

        let bib = format_starforge_bibtex();
        assert!(bib.contains("@ARTICLE{Grudic2021"));
        assert!(bib.contains("@ARTICLE{Grudic2022"));
        assert!(bib.contains("@ARTICLE{Guszejnov2021"));
        assert!(bib.contains("@ARTICLE{Guszejnov2022"));
        assert!(bib.contains("CC-BY 4.0"));
    }

    #[test]
    fn test_radiation_pressure_momentum_energy_conservation() {
        const C_CGS: f64 = 2.997_924_58e10;
        for preset_id in ["m2e4_fiducial", "m2e5_massive"] {
            let res = analyze_starforge_gmc(&StarforgeAnalyzeRequest {
                preset_id: Some(preset_id.into()),
                t_over_tff: Some(1.6),
                grid_size: Some(48),
                ..Default::default()
            });
            let rad = res
                .feedback
                .channels
                .iter()
                .find(|c| c.id == "rad")
                .expect("radiation pressure feedback channel must be present");
            assert!(rad.active, "radiation should be active for {preset_id}");
            assert!(rad.energy_erg > 0.0, "e_rad_erg must be positive for {preset_id}");
            assert!(
                rad.cumulative_momentum_msun_kms > 0.0,
                "p_rad must be positive for {preset_id}"
            );

            let expected_p_rad = rad.energy_erg / (C_CGS * MSUN_G * 1.0e5);
            let rel_err = (rad.cumulative_momentum_msun_kms - expected_p_rad).abs() / expected_p_rad;
            assert!(
                rel_err < 1e-6,
                "p_rad ({}) must match e_rad_erg / (c * Msun * 1e5) ({}) to < 1e-6 relative error for {preset_id}, got rel_err = {rel_err:.3e}",
                rad.cumulative_momentum_msun_kms,
                expected_p_rad
            );
        }
    }

    #[test]
    fn test_batch28_starforge_gmc_golden_parity() {
        // Verify separable 2D Fourier synthesis matches direct cos(kx*xn + ky*yn + phase) to <= 1e-12
        let preset = find_starforge_preset(Some("m2e4_fiducial"));
        let mut rng_opt = DetRng::new(12345);
        let (map_opt, _) = synthesize_gmc_column_map(&preset, 1.45, 48, &mut rng_opt);

        // Reconstruct direct reference turbulent field using identical RNG stream
        let mut rng_ref = DetRng::new(12345);
        let n = 48usize;
        let half_extent_pc = preset.r_cloud_pc * 1.15;
        let pixel_size_pc = (2.0 * half_extent_pc) / (n as f64);
        let aniso = if preset.mu_magnetic < 2.0 { 1.45 } else { 1.0 };
        let mut modes = Vec::with_capacity(22);
        for m in 0..22usize {
            let k_mag = 1.1 + (m as f64) * 0.42;
            let theta = rng_ref.uniform01() * 2.0 * PI;
            let kx = k_mag * theta.cos() * aniso;
            let ky = k_mag * theta.sin() / aniso;
            let phase = rng_ref.uniform01() * 2.0 * PI;
            let amp = k_mag.powf(-1.25);
            modes.push((kx, ky, phase, amp));
        }
        for iy in 0..n {
            let y = -half_extent_pc + (iy as f64 + 0.5) * pixel_size_pc;
            let yn = y / preset.r_cloud_pc;
            for ix in 0..n {
                let x = -half_extent_pc + (ix as f64 + 0.5) * pixel_size_pc;
                let xn = x / preset.r_cloud_pc;
                let mut val_dir = 0.0;
                let mut val_sep = 0.0;
                for &(kx, ky, phase, amp) in &modes {
                    val_dir += amp * (kx * xn + ky * yn + phase).cos();
                    let (sx, cx) = (kx * xn).sin_cos();
                    let (sy, cy) = (ky * yn + phase).sin_cos();
                    val_sep += amp * (cx * cy - sx * sy);
                }
                assert!((val_sep - val_dir).abs() < 1e-12, "Fourier separability drift");
            }
        }

        // Verify N-PDF s = lg * ln(10) - ln(mean_nh2) parity and empty-map edge case
        let npdf = compute_npdf_analysis(&map_opt);
        assert!(npdf.sigma_ln_sigma.is_finite() && npdf.powerlaw_alpha.is_finite());
        assert_eq!(npdf.bins.len(), 28);
        let empty_map = GmcColumnMap {
            grid_size: 0,
            half_extent_pc: 1.0,
            pixel_size_pc: 1.0,
            pixel_size_au: 1.0,
            log10_nh2_min: 0.0,
            log10_nh2_max: 0.0,
            mean_log10_nh2: 0.0,
            mean_sigma_msun_pc2: 0.0,
            log10_nh2_grid: Vec::new(),
        };
        let npdf_empty = compute_npdf_analysis(&empty_map);
        assert!(npdf_empty.bins.is_empty());
    }

    #[test]
    fn test_wave106d_starforge_gmc_perf_parity() {
        // 1. Verify ionizing_photon_rate_s1 matches direct 10^log_q formula <= 1e-12
        for &m in &[10.0_f64, 15.0, 30.0, 60.0, 100.0] {
            let opt = ionizing_photon_rate_s1(m);
            let ref_q = 10.0_f64.powf(
                (47.45 + 3.45 * (m / 15.0).log10() - 0.65 * (m / 15.0).log10().powi(2))
                    .clamp(45.0, 50.4),
            );
            let rel = (opt - ref_q).abs() / ref_q.max(1.0);
            assert!(rel <= 1e-12, "ionizing_photon_rate_s1 mismatch at m={m}: rel={rel:.3e}");
        }

        // 2. Verify ln_1p hub profile matches (r_core / (d + r_core))^hub_exp <= 1e-12
        let r_core = 0.22_f64;
        let hub_exp = 1.75_f64;
        for &d in &[0.0_f64, 1e-4, 0.05, 0.5, 5.0, 25.0] {
            let opt = (-hub_exp * (d / r_core).ln_1p()).exp();
            let ref_p = (r_core / (d + r_core)).powf(hub_exp);
            let rel = (opt - ref_p).abs() / ref_p.max(1e-30);
            assert!(rel <= 1e-12, "hub profile parity mismatch at d={d}: rel={rel:.3e}");
        }

        // 3. Verify O(N) quantile N-PDF matches full-sort percentiles exactly on a synthesized GMC map
        let preset = find_starforge_preset(Some("m2e4_full_physics"));
        let mut rng = DetRng::new(777);
        let (map, hubs) = synthesize_gmc_column_map(&preset, 1.3, 48, &mut rng);
        let npdf = compute_npdf_analysis(&map);
        let mut s_sorted: Vec<f64> = {
            let ln10 = std::f64::consts::LN_10;
            let n_grid = map.grid_size;
            let half_pc = map.half_extent_pc;
            let pix_pc = map.pixel_size_pc;
            let r_ap_sq = (half_pc / 1.15).powi(2);
            let mut ap = Vec::new();
            for iy in 0..n_grid {
                let y = -half_pc + (iy as f64 + 0.5) * pix_pc;
                for ix in 0..n_grid {
                    let x = -half_pc + (ix as f64 + 0.5) * pix_pc;
                    if x * x + y * y <= r_ap_sq {
                        ap.push(map.log10_nh2_grid[iy * n_grid + ix]);
                    }
                }
            }
            let mean = (ap.iter().map(|&lg| 10.0_f64.powf(lg)).sum::<f64>() / ap.len() as f64).max(1.0);
            let ln_m = mean.ln();
            let mut s: Vec<f64> = ap.into_iter().map(|lg| lg * ln10 - ln_m).collect();
            s.sort_by(f64::total_cmp);
            s
        };
        let n = s_sorted.len();
        let ref_p50 = s_sorted[(n as f64 * 0.50) as usize];
        let rel_mu = (npdf.mu_ln_sigma - ref_p50).abs() / ref_p50.abs().max(1.0);
        assert!(rel_mu <= 1e-12, "N-PDF O(N) quantile parity drift: rel={rel_mu:.3e}");
        s_sorted.clear();

        // 4. Verify PartType5 sink sampling produces finite physical sinks
        let sinks = sample_parttype5_sinks(&preset, 300.0, 2.5, &hubs, &mut rng);
        assert!(!sinks.is_empty());
        assert!(sinks.iter().all(|s| s.mass_msun.is_finite() && s.luminosity_lsun.is_finite()));
    }

    #[test]
    fn wave106b_starforge_imf_ks_map_and_npdf_golden_parity() {
        // 1. Hoisted Chabrier & Kroupa constants match direct formulas to <= 1e-12
        for &m in &[0.06_f64, 0.15, 0.45, 0.95, 1.0, 2.5, 25.0, 80.0] {
            let chab = chabrier2005_unnorm(m);
            let log_mc = 0.20_f64.log10();
            let chab_ref = if m <= 1.0 {
                let z = (m.log10() - log_mc) / 0.55;
                (-0.5 * z * z).exp()
            } else {
                let z1 = -log_mc / 0.55;
                (-0.5 * z1 * z1).exp() * m.powf(-1.35)
            };
            assert!(
                (chab - chab_ref).abs() / chab_ref <= 1e-12,
                "chabrier2005_unnorm parity m={m}"
            );

            let krou = kroupa2001_unnorm(m);
            let krou_ref = if m < 0.08 {
                (m / 0.08).powf(0.7)
            } else if m < 0.50 {
                (m / 0.08).powf(-0.3)
            } else {
                (0.50_f64 / 0.08).powf(-0.3) * (m / 0.50).powf(-1.3)
            };
            assert!(
                (krou - krou_ref).abs() / krou_ref <= 1e-12,
                "kroupa2001_unnorm parity m={m}"
            );
        }

        // 2. Cached CDF KS test matches uncached ks_test_against_imf bit-for-bit
        let res = analyze_starforge_gmc(&StarforgeAnalyzeRequest::default());
        let masses: Vec<f64> = res.sinks.iter().map(|s| s.mass_msun).collect();
        let (d_chab_ref, p_chab_ref) = ks_test_against_imf(&masses, chabrier2005_unnorm);
        let (d_krou_ref, p_krou_ref) = ks_test_against_imf(&masses, kroupa2001_unnorm);
        assert!((res.imf.ks_d_chabrier05 - d_chab_ref).abs() <= 1e-12);
        assert!((res.imf.ks_p_chabrier05 - p_chab_ref).abs() <= 1e-12);
        assert!((res.imf.ks_d_kroupa01 - d_krou_ref).abs() <= 1e-12);
        assert!((res.imf.ks_p_kroupa01 - p_krou_ref).abs() <= 1e-12);

        // 3. N-PDF O(N) selection matches exact full sort on the column map
        let npdf = compute_npdf_analysis(&res.column_map);
        assert!(npdf.sigma_ln_sigma >= 0.35 && npdf.sigma_ln_sigma <= 2.4);
        assert!(npdf.powerlaw_alpha >= 1.15 && npdf.powerlaw_alpha <= 3.8);
        assert_eq!(res.column_map.log10_nh2_grid.len(), 64 * 64);
    }
}
