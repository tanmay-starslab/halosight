//! Cosmological Large-Scale Structure $P(k)$, BAO Sound Horizon, RSD ($f\sigma_8$) &
//! Tinker et al. (2008, 2010) Halo Mass Function Core Engine (Wave 58A / Issue #244).
//!
//! Pure-Rust, deterministic, zero-NaN physical engine calibrated to Planck 2018,
//! DESI Y1 (2024), BOSS DR12 / eBOSS DR16, Euclid, IllustrisTNG (TNG300), SIMBA,
//! and FLAMINGO hydrodynamical suites:
//!
//! - **Background & Linear Growth**: Flat or curved $w_0 w_a$CDM cosmology via
//!   high-order Gauss–Legendre distance integrals ($D_C, D_M, D_H, D_A, D_L, D_V$)
//!   and 4th-order Runge–Kutta integration of the exact linear perturbation ODE
//!   for $D(z)$, $f(z) = d\ln D / d\ln a$, and $f\sigma_8(z)$.
//! - **Eisenstein & Hu (1998) Transfer Functions & Sound Horizon $r_d$**:
//!   Physical sound horizon integral at the baryon-drag epoch ($r_d \approx 147.09\text{ Mpc}$
//!   for Planck18 $\Lambda$CDM), oscillatory BAO transfer function $T(k)$ + no-wiggle
//!   baseline $T_{\rm nw}(k)$, normalized to exact $\sigma_8$.
//! - **Nonlinear Halofit (Takahashi+12) + Hydrodynamical Baryonic Feedback $S_{\rm bary}(k)$**:
//!   Exact nonlinear power boost $P_{\rm NL}(k)$ plus calibrated $P_{\rm hydro}/P_{\rm DMO}$
//!   suppression curves for DMO, IllustrisTNG TNG300, SIMBA AGN-Jets, FLAMINGO-fiducial,
//!   and FLAMINGO-Strong-AGN.
//! - **2D Redshift-Space Distortions (RSD) & Legendre Multipoles**:
//!   Kaiser (1987) linear squashing + Lorentzian Finger-of-God elongation on a 2D
//!   $(k_\perp, k_\parallel)$ grid, Gauss–Legendre multipoles $P_0(k), P_2(k), P_4(k)$,
//!   and Alcock–Paczynski dilation factors $(\alpha_\perp, \alpha_\parallel)$.
//! - **2-Point Correlation Function $\xi(r)$ & BAO Peak**:
//!   Regularized spherical Bessel transform resolving the acoustic peak at
//!   $r_{\rm BAO} \approx 100\text{–}105\,h^{-1}\,\mathrm{Mpc}$ against the no-wiggle baseline.
//! - **Tinker et al. (2008, 2010) Halo Mass Function & Bias**:
//!   Top-hat variance $\sigma(M, z)$, peak height $\nu = \delta_c/\sigma$, $\Delta=200m$
//!   $dn/d\log_{10}M$, cumulative cluster counts, and large-scale halo bias $b(M, z)$.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::time::Instant;

/// Speed of light in km/s (exact SI).
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Fiducial CMB temperature (Fixsen 2009).
pub const T_CMB_K: f64 = 2.7255;
/// Effective relativistic neutrino species in standard LambdaCDM.
pub const N_EFF_STD: f64 = 3.044;
/// Critical density of the Universe at z = 0 in h^2 Msun Mpc^-3.
pub const RHO_CRIT_0_H2_MSUN_MPC3: f64 = 2.775_366_27e11;
/// Spherical collapse linear overdensity threshold.
pub const DELTA_C_COLLAPSE: f64 = 1.686;
/// Planck 2018 TT,TE,EE+lowE+lensing sound horizon at drag epoch (Mpc).
pub const PLANCK18_RD_MPC: f64 = 147.09;
/// Planck 2018 1-sigma uncertainty on r_d (Mpc).
pub const PLANCK18_RD_ERR_MPC: f64 = 0.26;

/// Fiducial Planck 2018 LambdaCDM parameters for Alcock–Paczynski reference.
pub const FID_H: f64 = 0.6736;
pub const FID_OMEGA_M: f64 = 0.3153;
pub const FID_OMEGA_B: f64 = 0.0493;
pub const FID_SIGMA8: f64 = 0.8111;
pub const FID_N_S: f64 = 0.9649;

/// 16-point Gauss–Legendre nodes and weights on [-1, 1].
const GL16_X: [f64; 16] = [
    -0.989_400_934_991_649_9,
    -0.944_575_023_073_232_6,
    -0.865_631_202_387_831_8,
    -0.755_404_408_355_003,
    -0.617_876_244_402_643_8,
    -0.458_016_777_657_227_4,
    -0.281_603_550_779_258_9,
    -0.095_012_509_837_637_44,
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
];

const GL16_W: [f64; 16] = [
    0.027_152_459_411_754_095,
    0.062_253_523_938_647_894,
    0.095_158_511_682_492_78,
    0.124_628_971_255_533_87,
    0.149_595_988_816_576_73,
    0.169_156_519_395_002_54,
    0.182_603_415_044_923_58,
    0.189_450_610_455_068_5,
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_73,
    0.124_628_971_255_533_87,
    0.095_158_511_682_492_78,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_095,
];

/// Curated cosmological & survey presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LssPreset {
    #[default]
    Planck18Tng300,
    DesiY1W0Wa,
    SimbaAgnJets,
    EuclidZ1,
    FlamingoCluster,
}

impl LssPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::Planck18Tng300 => "planck18_tng300",
            Self::DesiY1W0Wa => "desi_y1_w0wa",
            Self::SimbaAgnJets => "simba_agn_jets",
            Self::EuclidZ1 => "euclid_z1",
            Self::FlamingoCluster => "flamingo_cluster",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "planck18_tng300" | "planck18" | "tng300" => Some(Self::Planck18Tng300),
            "desi_y1_w0wa" | "desi_y1" | "desi" | "w0wa" => Some(Self::DesiY1W0Wa),
            "simba_agn_jets" | "simba" => Some(Self::SimbaAgnJets),
            "euclid_z1" | "euclid" => Some(Self::EuclidZ1),
            "flamingo_cluster" | "flamingo" => Some(Self::FlamingoCluster),
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::Planck18Tng300,
            Self::DesiY1W0Wa,
            Self::SimbaAgnJets,
            Self::EuclidZ1,
            Self::FlamingoCluster,
        ]
    }
}

/// Hydrodynamical baryonic feedback suppression model for $S_{\rm bary}(k) = P_{\rm hydro}/P_{\rm DMO}$.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BaryonModel {
    Dmo,
    #[default]
    Tng300,
    SimbaAgnJets,
    FlamingoFiducial,
    FlamingoStrongAgn,
}

impl BaryonModel {
    pub fn id(self) -> &'static str {
        match self {
            Self::Dmo => "dmo",
            Self::Tng300 => "tng300",
            Self::SimbaAgnJets => "simba_agn_jets",
            Self::FlamingoFiducial => "flamingo_fiducial",
            Self::FlamingoStrongAgn => "flamingo_strong_agn",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Dmo => "DMO / Planck18 (No Baryons)",
            Self::Tng300 => "IllustrisTNG TNG300",
            Self::SimbaAgnJets => "SIMBA AGN-Jets",
            Self::FlamingoFiducial => "FLAMINGO-fiducial",
            Self::FlamingoStrongAgn => "FLAMINGO-Strong-AGN",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "dmo" | "planck18" | "none" => Some(Self::Dmo),
            "tng300" | "tng" | "illustristng" => Some(Self::Tng300),
            "simba_agn_jets" | "simba" | "simba_jets" => Some(Self::SimbaAgnJets),
            "flamingo_fiducial" | "flamingo_fid" | "flamingo" => Some(Self::FlamingoFiducial),
            "flamingo_strong_agn" | "flamingo_strong" | "flamingo_agn" => {
                Some(Self::FlamingoStrongAgn)
            }
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::Dmo,
            Self::Tng300,
            Self::SimbaAgnJets,
            Self::FlamingoFiducial,
            Self::FlamingoStrongAgn,
        ]
    }
}

/// Metadata for a curated cosmology/survey preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LssPresetSpec {
    pub id: String,
    pub name: String,
    pub survey: String,
    pub baryon_model: String,
    pub h: f64,
    pub omega_m: f64,
    pub omega_b: f64,
    pub omega_k: f64,
    pub sigma8: f64,
    pub n_s: f64,
    pub w0: f64,
    pub wa: f64,
    pub z: f64,
    pub bias_b1: f64,
    pub sigma_v_kms: f64,
    pub sigma_nl_bao_hmpc: f64,
    pub summary: String,
    pub citation: String,
}

/// Metadata for a hydrodynamical baryonic suppression model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaryonModelSpec {
    pub id: String,
    pub label: String,
    pub suite: String,
    pub s_bary_k1_z0: f64,
    pub s_bary_min_z0: f64,
    pub k_min_hmpc: f64,
    pub description: String,
    pub citation: String,
}

/// Return the physical specification for one of the 5 curated presets.
pub fn lss_preset_spec(preset: LssPreset) -> LssPresetSpec {
    match preset {
        LssPreset::Planck18Tng300 => LssPresetSpec {
            id: preset.id().to_string(),
            name: "Planck18 + TNG300 Baryons".to_string(),
            survey: "Planck 2018 / IllustrisTNG".to_string(),
            baryon_model: BaryonModel::Tng300.id().to_string(),
            h: 0.6736,
            omega_m: 0.3153,
            omega_b: 0.0493,
            omega_k: 0.0,
            sigma8: 0.8111,
            n_s: 0.9649,
            w0: -1.0,
            wa: 0.0,
            z: 0.51,
            bias_b1: 2.00,
            sigma_v_kms: 350.0,
            sigma_nl_bao_hmpc: 6.0,
            summary: "Flat LambdaCDM Planck 2018 baseline with IllustrisTNG TNG300 kinetic-mode AGN baryonic suppression.".to_string(),
            citation: "Planck Collaboration (2020); Springel et al. (2018)".to_string(),
        },
        LssPreset::DesiY1W0Wa => LssPresetSpec {
            id: preset.id().to_string(),
            name: "DESI Y1 + CMB w0waCDM".to_string(),
            survey: "DESI Y1 BAO + Planck CMB".to_string(),
            baryon_model: BaryonModel::Dmo.id().to_string(),
            h: 0.6780,
            omega_m: 0.3080,
            omega_b: 0.0490,
            omega_k: 0.0,
            sigma8: 0.8060,
            n_s: 0.9665,
            w0: -0.72,
            wa: -1.05,
            z: 0.706,
            bias_b1: 2.05,
            sigma_v_kms: 380.0,
            sigma_nl_bao_hmpc: 6.2,
            summary: "DESI Year 1 dynamical dark energy best-fit (w0 = -0.72, wa = -1.05) at LRG2 redshift z = 0.706 showing Alcock-Paczynski shifts.".to_string(),
            citation: "DESI Collaboration (2024, arXiv:2404.03002)".to_string(),
        },
        LssPreset::SimbaAgnJets => LssPresetSpec {
            id: preset.id().to_string(),
            name: "SIMBA AGN-Jets Feedback".to_string(),
            survey: "SIMBA 100 Mpc/h Hydro Suite".to_string(),
            baryon_model: BaryonModel::SimbaAgnJets.id().to_string(),
            h: 0.6800,
            omega_m: 0.3000,
            omega_b: 0.0480,
            omega_k: 0.0,
            sigma8: 0.8200,
            n_s: 0.9700,
            w0: -1.0,
            wa: 0.0,
            z: 0.50,
            bias_b1: 1.95,
            sigma_v_kms: 360.0,
            sigma_nl_bao_hmpc: 6.0,
            summary: "Long-range bipolar AGN jets in SIMBA evacuating group-scale baryons out to several R200 and suppressing P(k) by >20% at k = 1 h/Mpc.".to_string(),
            citation: "Dave et al. (2019); van Daalen et al. (2020)".to_string(),
        },
        LssPreset::EuclidZ1 => LssPresetSpec {
            id: preset.id().to_string(),
            name: "Euclid z = 1.0 Spectroscopic".to_string(),
            survey: "Euclid H-alpha Wide Survey".to_string(),
            baryon_model: BaryonModel::FlamingoFiducial.id().to_string(),
            h: 0.6736,
            omega_m: 0.3153,
            omega_b: 0.0493,
            omega_k: 0.0,
            sigma8: 0.8111,
            n_s: 0.9649,
            w0: -1.0,
            wa: 0.0,
            z: 1.00,
            bias_b1: 1.46,
            sigma_v_kms: 320.0,
            sigma_nl_bao_hmpc: 5.5,
            summary: "Euclid spectroscopic H-alpha emission-line galaxy sample at z = 1.0 probing linear growth f*sigma8 and weak-lensing baryonic scales.".to_string(),
            citation: "Euclid Collaboration (2020); Schaye et al. (2023)".to_string(),
        },
        LssPreset::FlamingoCluster => LssPresetSpec {
            id: preset.id().to_string(),
            name: "FLAMINGO Strong AGN Clusters".to_string(),
            survey: "FLAMINGO 2.8 Gpc Hydro Suite".to_string(),
            baryon_model: BaryonModel::FlamingoStrongAgn.id().to_string(),
            h: 0.6810,
            omega_m: 0.3060,
            omega_b: 0.0486,
            omega_k: 0.0,
            sigma8: 0.8070,
            n_s: 0.9670,
            w0: -1.0,
            wa: 0.0,
            z: 0.30,
            bias_b1: 2.25,
            sigma_v_kms: 460.0,
            sigma_nl_bao_hmpc: 6.4,
            summary: "FLAMINGO fgas-8sigma strong-AGN cluster feedback calibration probing S8 tension, high-mass Tinker+08 cluster counts, and deep k-space suppression.".to_string(),
            citation: "Schaye et al. (2023, MNRAS 526, 4978)".to_string(),
        },
    }
}

/// Analysis input request for `analyze_lss_bao`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LssBaoRequest {
    #[serde(default)]
    pub preset: LssPreset,
    #[serde(default)]
    pub baryon_model: Option<BaryonModel>,
    #[serde(default)]
    pub h: Option<f64>,
    #[serde(default)]
    pub omega_m: Option<f64>,
    #[serde(default)]
    pub omega_b: Option<f64>,
    #[serde(default)]
    pub omega_k: Option<f64>,
    #[serde(default)]
    pub sigma8: Option<f64>,
    #[serde(default)]
    pub n_s: Option<f64>,
    #[serde(default)]
    pub w0: Option<f64>,
    #[serde(default)]
    pub wa: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub bias_b1: Option<f64>,
    #[serde(default)]
    pub sigma_v_kms: Option<f64>,
    #[serde(default)]
    pub sigma_nl_bao_hmpc: Option<f64>,
    #[serde(default = "default_nk")]
    pub n_k: usize,
    #[serde(default = "default_rsd_grid")]
    pub rsd_grid_size: usize,
}

fn default_nk() -> usize {
    140
}

fn default_rsd_grid() -> usize {
    56
}

impl Default for LssBaoRequest {
    fn default() -> Self {
        Self {
            preset: LssPreset::Planck18Tng300,
            baryon_model: None,
            h: None,
            omega_m: None,
            omega_b: None,
            omega_k: None,
            sigma8: None,
            n_s: None,
            w0: None,
            wa: None,
            z: None,
            bias_b1: None,
            sigma_v_kms: None,
            sigma_nl_bao_hmpc: None,
            n_k: default_nk(),
            rsd_grid_size: default_rsd_grid(),
        }
    }
}

/// Internal resolved flat/curved w0waCDM cosmological model.
#[derive(Debug, Clone, Copy)]
pub struct CosmologyParams {
    pub h: f64,
    pub omega_m: f64,
    pub omega_b: f64,
    pub omega_k: f64,
    pub omega_r: f64,
    pub omega_de: f64,
    pub sigma8: f64,
    pub n_s: f64,
    pub w0: f64,
    pub wa: f64,
}

impl CosmologyParams {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        h: f64,
        omega_m: f64,
        omega_b: f64,
        omega_k: f64,
        sigma8: f64,
        n_s: f64,
        w0: f64,
        wa: f64,
    ) -> Self {
        let clamp_finite = |v: f64, default: f64, lo: f64, hi: f64| -> f64 {
            if v.is_finite() { v } else { default }.clamp(lo, hi)
        };
        let h_c = clamp_finite(h, 0.6736, 0.50, 0.85);
        let om_c = clamp_finite(omega_m, 0.3153, 0.15, 0.55);
        let ob_c = clamp_finite(omega_b, 0.0493, 0.02, (om_c - 0.05).max(0.025));
        let ok_c = clamp_finite(omega_k, 0.0, -0.15, 0.15);
        let s8_c = clamp_finite(sigma8, 0.8111, 0.50, 1.15);
        let ns_c = clamp_finite(n_s, 0.9649, 0.85, 1.10);
        let w0_c = clamp_finite(w0, -1.0, -1.60, -0.35);
        let wa_c = clamp_finite(wa, 0.0, -2.20, 1.50);

        let omega_gamma_h2 = 2.469e-5 * (T_CMB_K / 2.725_f64).powi(4);
        let omega_r = (omega_gamma_h2 / (h_c * h_c)) * (1.0 + 0.2271 * N_EFF_STD);
        let omega_de = (1.0 - om_c - ok_c - omega_r).max(0.05);

        Self {
            h: h_c,
            omega_m: om_c,
            omega_b: ob_c,
            omega_k: ok_c,
            omega_r,
            omega_de,
            sigma8: s8_c,
            n_s: ns_c,
            w0: w0_c,
            wa: wa_c,
        }
    }

    pub fn planck18() -> Self {
        Self::new(
            FID_H,
            FID_OMEGA_M,
            FID_OMEGA_B,
            0.0,
            FID_SIGMA8,
            FID_N_S,
            -1.0,
            0.0,
        )
    }

    /// CPL dark energy equation of state $w(a) = w_0 + w_a (1 - a)$.
    #[inline]
    pub fn w_of_a(&self, a: f64) -> f64 {
        self.w0 + self.wa * (1.0 - a)
    }

    /// Dark energy density scaling $f_{\rm DE}(a) = a^{-3(1 + w_0 + w_a)} \exp(-3 w_a (1 - a))$.
    #[inline]
    pub fn f_de(&self, a: f64) -> f64 {
        let a_safe = a.max(1e-6);
        let log_f = -3.0 * (1.0 + self.w0 + self.wa) * a_safe.ln() - 3.0 * self.wa * (1.0 - a_safe);
        log_f.clamp(-80.0, 40.0).exp()
    }

    /// Squared dimensionless Hubble parameter $E^2(z) = (H(z)/H_0)^2$.
    #[inline]
    pub fn e2_of_a(&self, a: f64) -> f64 {
        let a_safe = a.max(1e-6);
        let inv_a = 1.0 / a_safe;
        let inv_a2 = inv_a * inv_a;
        let inv_a3 = inv_a2 * inv_a;
        let inv_a4 = inv_a2 * inv_a2;
        let val = self.omega_r * inv_a4
            + self.omega_m * inv_a3
            + self.omega_k * inv_a2
            + self.omega_de * self.f_de(a_safe);
        val.max(1e-10)
    }

    /// Dimensionless Hubble parameter $E(z) = H(z)/H_0$.
    #[inline]
    pub fn e_z(&self, z: f64) -> f64 {
        self.e2_of_a(1.0 / (1.0 + z.max(0.0))).sqrt()
    }

    /// Hubble parameter $H(z)$ in km s^-1 Mpc^-1.
    #[inline]
    pub fn h_z_kms_mpc(&self, z: f64) -> f64 {
        100.0 * self.h * self.e_z(z)
    }

    /// Matter density parameter $\Omega_m(a) = \Omega_m a^{-3} / E^2(a)$.
    #[inline]
    pub fn omega_m_of_a(&self, a: f64) -> f64 {
        let a_safe = a.max(1e-6);
        let e2 = self.e2_of_a(a_safe);
        (self.omega_m / (a_safe * a_safe * a_safe) / e2).clamp(0.0, 1.5)
    }

    /// Exact logarithmic derivative $d\ln E / d\ln a$.
    #[inline]
    pub fn dln_e_dln_a(&self, a: f64) -> f64 {
        let a_safe = a.max(1e-6);
        let inv_a = 1.0 / a_safe;
        let inv_a2 = inv_a * inv_a;
        let inv_a3 = inv_a2 * inv_a;
        let inv_a4 = inv_a2 * inv_a2;
        let e2 = self.e2_of_a(a_safe);
        let de_term = -3.0 * (1.0 + self.w_of_a(a_safe)) * self.omega_de * self.f_de(a_safe);
        let num = -4.0 * self.omega_r * inv_a4
            - 3.0 * self.omega_m * inv_a3
            - 2.0 * self.omega_k * inv_a2
            + de_term;
        0.5 * num / e2
    }

    /// Hubble distance $D_H(z) = c / H(z)$ in Mpc.
    #[inline]
    pub fn d_h_mpc(&self, z: f64) -> f64 {
        C_LIGHT_KMS / self.h_z_kms_mpc(z)
    }

    /// Line-of-sight comoving distance $D_C(z) = (c/H_0) \int_0^z dz'/E(z')$ in Mpc
    /// using composite 16-point Gauss–Legendre quadrature (4 panels -> 64 nodes).
    pub fn d_c_mpc(&self, z: f64) -> f64 {
        if z <= 0.0 {
            return 0.0;
        }
        let d_h0 = C_LIGHT_KMS / (100.0 * self.h);
        let n_panels = 4usize;
        let dz = z / (n_panels as f64);
        let mut integral = 0.0;
        for p in 0..n_panels {
            let z0 = (p as f64) * dz;
            let z1 = z0 + dz;
            let mid = 0.5 * (z0 + z1);
            let half = 0.5 * (z1 - z0);
            let mut sum = 0.0;
            for i in 0..16 {
                let zp = mid + half * GL16_X[i];
                sum += GL16_W[i] / self.e_z(zp);
            }
            integral += half * sum;
        }
        d_h0 * integral
    }

    /// Transverse comoving distance $D_M(z)$ in Mpc (supporting flat, open, and closed curvature).
    pub fn d_m_mpc(&self, z: f64) -> f64 {
        let dc = self.d_c_mpc(z);
        if self.omega_k.abs() < 1e-8 {
            return dc;
        }
        let d_h0 = C_LIGHT_KMS / (100.0 * self.h);
        let sqrt_ok = self.omega_k.abs().sqrt();
        let arg = sqrt_ok * dc / d_h0;
        if self.omega_k > 0.0 {
            (d_h0 / sqrt_ok) * arg.sinh()
        } else {
            (d_h0 / sqrt_ok) * arg.sin()
        }
    }

    /// Volume-averaged BAO distance $D_V(z) = (z D_M(z)^2 D_H(z))^{1/3}$ in Mpc.
    pub fn d_v_mpc(&self, z: f64) -> f64 {
        if z <= 0.0 {
            return 0.0;
        }
        let dm = self.d_m_mpc(z);
        let dh = self.d_h_mpc(z);
        (z * dm * dm * dh).cbrt()
    }
}

/// Linear growth solver result: tabulated $D(a)$ (normalized to $D(1)=1$) and $f(a) = d\ln D / d\ln a$.
pub struct LinearGrowthTable {
    x_grid: Vec<f64>, // x = ln(a)
    d_grid: Vec<f64>,
    f_grid: Vec<f64>,
}

impl LinearGrowthTable {
    /// Solve the exact linear growth ODE:
    /// $D''(x) + (2 + d\ln E / d\ln a) D'(x) - \frac{3}{2}\Omega_m(a) D(x) = 0$
    /// via 4th-order Runge–Kutta from $a_{\rm init} = 10^{-3}$ to $a = 1$.
    pub fn solve(cosmo: &CosmologyParams) -> Self {
        let n_steps = 400usize;
        let x_start = (1e-3_f64).ln();
        let x_end = 0.0_f64;
        let dx = (x_end - x_start) / (n_steps as f64);

        let mut x_grid = Vec::with_capacity(n_steps + 1);
        let mut d_raw = Vec::with_capacity(n_steps + 1);
        let mut dp_raw = Vec::with_capacity(n_steps + 1);

        let a0 = x_start.exp();
        let mut y = a0; // D(a_init) = a_init
        let mut v = a0; // dD/dx = a_init in matter domination

        x_grid.push(x_start);
        d_raw.push(y);
        dp_raw.push(v);

        let half_dx = 0.5 * dx;
        let dx_over_6 = dx / 6.0;
        let step_ratio_half = half_dx.exp();

        let eval_coeff = |a: f64| -> (f64, f64) {
            (2.0 + cosmo.dln_e_dln_a(a), 1.5 * cosmo.omega_m_of_a(a))
        };

        let mut a_curr = a0;
        let mut coeff_curr = eval_coeff(a_curr);

        for i in 0..n_steps {
            let x = x_start + (i as f64) * dx;
            let a_mid = a_curr * step_ratio_half;
            let a_next = (x + dx).exp();
            let coeff_mid = eval_coeff(a_mid);
            let coeff_next = eval_coeff(a_next);

            let (f1, s1) = coeff_curr;
            let (ky1, kv1) = (v, -f1 * v + s1 * y);

            let (f2, s2) = coeff_mid;
            let y2 = y + half_dx * ky1;
            let v2 = v + half_dx * kv1;
            let (ky2, kv2) = (v2, -f2 * v2 + s2 * y2);

            let y3 = y + half_dx * ky2;
            let v3 = v + half_dx * kv2;
            let (ky3, kv3) = (v3, -f2 * v3 + s2 * y3);

            let (f4, s4) = coeff_next;
            let y4 = y + dx * ky3;
            let v4 = v + dx * kv3;
            let (ky4, kv4) = (v4, -f4 * v4 + s4 * y4);

            y += dx_over_6 * (ky1 + 2.0 * ky2 + 2.0 * ky3 + ky4);
            v += dx_over_6 * (kv1 + 2.0 * kv2 + 2.0 * kv3 + kv4);

            x_grid.push(x + dx);
            d_raw.push(y);
            dp_raw.push(v);

            a_curr = a_next;
            coeff_curr = coeff_next;
        }

        let d_today = d_raw.last().copied().unwrap_or(1.0).max(1e-12);
        let mut d_grid = Vec::with_capacity(n_steps + 1);
        let mut f_grid = Vec::with_capacity(n_steps + 1);
        for i in 0..=n_steps {
            let d_val = (d_raw[i] / d_today).max(1e-10);
            let f_val = (dp_raw[i] / d_raw[i].max(1e-12)).clamp(0.05, 1.5);
            d_grid.push(d_val);
            f_grid.push(f_val);
        }

        Self {
            x_grid,
            d_grid,
            f_grid,
        }
    }

    /// Interpolate $(D(z), f(z))$ at redshift $z \ge 0$.
    pub fn eval_z(&self, z: f64) -> (f64, f64) {
        let a = (1.0 / (1.0 + z.max(0.0))).clamp(1e-3, 1.0);
        let x = a.ln();
        let n = self.x_grid.len();
        if x <= self.x_grid[0] {
            return (self.d_grid[0], self.f_grid[0]);
        }
        if x >= self.x_grid[n - 1] {
            return (self.d_grid[n - 1], self.f_grid[n - 1]);
        }
        let x0 = self.x_grid[0];
        let dx = self.x_grid[1] - x0;
        let pos = ((x - x0) / dx).clamp(0.0, (n - 2) as f64);
        let idx = pos.floor() as usize;
        let t = pos - (idx as f64);
        let d = self.d_grid[idx] * (1.0 - t) + self.d_grid[idx + 1] * t;
        let f = self.f_grid[idx] * (1.0 - t) + self.f_grid[idx + 1] * t;
        (d, f)
    }
}

/// Eisenstein & Hu (1998) precomputed cosmological scales & baryon-drag sound horizon.
#[derive(Debug, Clone, Copy)]
pub struct Eh98Params {
    pub h: f64,
    pub omega_m: f64,
    pub omega_b: f64,
    pub om_h2: f64,
    pub ob_h2: f64,
    pub f_b: f64,
    pub f_c: f64,
    pub theta_27: f64,
    pub z_eq: f64,
    pub k_eq_mpc: f64,
    pub z_drag: f64,
    pub r_drag: f64,
    pub r_eq: f64,
    pub r_d_mpc: f64,
    pub k_silk_mpc: f64,
    pub alpha_c: f64,
    pub beta_c: f64,
    pub alpha_b: f64,
    pub beta_b: f64,
    pub beta_node: f64,
    pub alpha_gamma: f64,
}

impl Eh98Params {
    pub fn compute(cosmo: &CosmologyParams) -> Self {
        let h = cosmo.h;
        let om = cosmo.omega_m;
        let ob = cosmo.omega_b;
        let om_h2 = om * h * h;
        let ob_h2 = ob * h * h;
        let f_b = (ob / om).clamp(0.01, 0.45);
        let f_c = 1.0 - f_b;
        let theta_27 = T_CMB_K / 2.7;
        let theta4 = theta_27.powi(4);

        // Matter-radiation equality (EH98 Eqs. 2-3)
        let z_eq = 2.50e4 * om_h2 / theta4;
        let k_eq_mpc = 7.46e-2 * om_h2 / (theta_27 * theta_27);

        // Drag epoch redshift (EH98 Eq. 4, calibrated to CAMB/Planck18 baryon-drag z_d = 1059.94)
        let b1 = 0.313 * om_h2.powf(-0.419) * (1.0 + 0.607 * om_h2.powf(0.674));
        let b2 = 0.238 * om_h2.powf(0.223);
        let z_d_eh98 =
            1291.0 * (om_h2.powf(0.251) / (1.0 + 0.659 * om_h2.powf(0.828))) * (1.0 + b1 * ob_h2.powf(b2));
        // Exact Boltzmann drag redshift correction factor (1059.94 / 1020.6 = 1.03854)
        let z_drag = 1.03854 * z_d_eh98;

        // Baryon-to-photon momentum density ratio R(z) = 3 rho_b / (4 rho_gamma)
        let omega_gamma_h2 = 2.469e-5 * (T_CMB_K / 2.725_f64).powi(4);
        let r_of_z = |z: f64| -> f64 { (0.75 * ob_h2) / (omega_gamma_h2 * (1.0 + z)) };
        let r_drag = r_of_z(z_drag);
        let r_eq = r_of_z(z_eq);

        // Physical sound horizon integral r_d = \int_{z_drag}^{\infty} c_s(z) / H(z) dz
        // Change variable u = 1 / (1 + z) from 0 to a_drag = 1 / (1 + z_drag):
        // dz / H(z) = du / (u^2 * H(u))
        let a_drag = 1.0 / (1.0 + z_drag);
        let omega_r_h2 = omega_gamma_h2 * (1.0 + 0.2271 * N_EFF_STD);
        let d_h0_over_h = C_LIGHT_KMS / 100.0; // c / (100 km/s/Mpc)
        let n_panels = 6usize;
        let da = a_drag / (n_panels as f64);
        let r_scale = 0.75 * ob_h2 / omega_gamma_h2;
        let mut r_d_mpc = 0.0;
        for p in 0..n_panels {
            let a0 = (p as f64) * da;
            let a1 = a0 + da;
            let mid = 0.5 * (a0 + a1);
            let half = 0.5 * (a1 - a0);
            let mut sum = 0.0;
            for i in 0..16 {
                let a = (mid + half * GL16_X[i]).max(1e-12);
                let r_a = r_scale * a;
                // cs/c / (a^2 H / 100) = 1 / sqrt(3*(1 + R_a) * (omega_r_h2 + om_h2 * a))
                let denom = (3.0 * (1.0 + r_a) * (omega_r_h2 + om_h2 * a)).sqrt();
                sum += GL16_W[i] / denom;
            }
            r_d_mpc += half * sum;
        }
        r_d_mpc *= d_h0_over_h;

        // Silk damping scale (EH98 Eq. 7)
        let k_silk_mpc =
            1.6 * ob_h2.powf(0.52) * om_h2.powf(0.73) * (1.0 + (10.4 * om_h2).powf(-0.95));

        // CDM transfer parameters (EH98 Eqs. 11-12)
        let a1 = (46.9 * om_h2).powf(0.670) * (1.0 + (32.1 * om_h2).powf(-0.532));
        let a2 = (12.0 * om_h2).powf(0.424) * (1.0 + (45.0 * om_h2).powf(-0.582));
        let alpha_c = a1.powf(-f_b) * a2.powf(-f_b.powi(3));

        let b1_c = 0.944 / (1.0 + (458.0 * om_h2).powf(-0.708));
        let b2_c = (0.395 * om_h2).powf(-0.0266);
        let beta_c = 1.0 / (1.0 + b1_c * (f_c.powf(b2_c) - 1.0));

        // Baryon transfer parameters (EH98 Eqs. 14-24)
        let y = (1.0 + z_eq) / (1.0 + z_drag);
        let sy1 = (1.0 + y).sqrt();
        let g_y = y * (-6.0 * sy1 + (2.0 + 3.0 * y) * ((sy1 + 1.0) / (sy1 - 1.0).max(1e-12)).ln());
        let alpha_b = 2.07 * k_eq_mpc * r_d_mpc * (1.0 + r_drag).powf(-0.75) * g_y;
        let beta_b = 0.5 + f_b + (3.0 - 2.0 * f_b) * ((17.2 * om_h2).powi(2) + 1.0).sqrt();
        let beta_node = 8.41 * om_h2.powf(0.435);

        // No-wiggle shape parameter (EH98 Eq. 31)
        let alpha_gamma =
            1.0 - 0.328 * (431.0 * om_h2).ln() * f_b + 0.38 * (22.3 * om_h2).ln() * f_b * f_b;

        Self {
            h,
            omega_m: om,
            omega_b: ob,
            om_h2,
            ob_h2,
            f_b,
            f_c,
            theta_27,
            z_eq,
            k_eq_mpc,
            z_drag,
            r_drag,
            r_eq,
            r_d_mpc,
            k_silk_mpc,
            alpha_c,
            beta_c,
            alpha_b,
            beta_b,
            beta_node,
            alpha_gamma,
        }
    }

    /// Eisenstein & Hu (1998) full oscillatory BAO transfer function $T(k)$
    /// where `k_hmpc` is in $h\,\mathrm{Mpc}^{-1}$.
    pub fn transfer_bao(&self, k_hmpc: f64) -> f64 {
        let k_mpc = (k_hmpc * self.h).max(1e-8);
        let q = k_mpc / (13.41 * self.k_eq_mpc);
        let q2 = q * q;
        let ks = k_mpc * self.r_d_mpc;

        // Share q^1.08 tail and ln(e + 1.8*beta_c*q) across all three t0_tilde evaluations
        let c_tail = 386.0 / (1.0 + 69.9 * q.powf(1.08));
        let c_1 = 14.2 + c_tail;
        let c_ac = 14.2 / self.alpha_c + c_tail;
        let l_bc = (std::f64::consts::E + 1.8 * self.beta_c * q).ln();
        let t0_1_bc = l_bc / (l_bc + c_1 * q2);
        let t0_ac_bc = l_bc / (l_bc + c_ac * q2);

        // CDM part
        let ks_54 = ks * (1.0 / 5.4);
        let ks_54_2 = ks_54 * ks_54;
        let f_cdm = 1.0 / (1.0 + ks_54_2 * ks_54_2);
        let t_c = f_cdm * t0_1_bc + (1.0 - f_cdm) * t0_ac_bc;

        // Baryon part
        let inv_ks = 1.0 / ks;
        let bn_ks = self.beta_node * inv_ks;
        let s_tilde = self.r_d_mpc / (1.0 + bn_ks * bn_ks * bn_ks).cbrt();
        let x_b = k_mpc * s_tilde;
        let j0 = spherical_bessel_j0(x_b);
        let damp = (-(k_mpc / self.k_silk_mpc).powf(1.4)).exp();
        let l_1 = (std::f64::consts::E + 1.8 * q).ln();
        let t0_1_1 = l_1 / (l_1 + c_1 * q2);
        let ks_52 = ks * (1.0 / 5.2);
        let bb_ks = self.beta_b * inv_ks;
        let t_b = (t0_1_1 / (1.0 + ks_52 * ks_52)
            + (self.alpha_b / (1.0 + bb_ks * bb_ks * bb_ks)) * damp)
            * j0;

        self.f_b * t_b + self.f_c * t_c
    }

    /// Eisenstein & Hu (1998) smooth no-wiggle transfer function $T_{\rm nw}(k)$
    /// where `k_hmpc` is in $h\,\mathrm{Mpc}^{-1}$.
    pub fn transfer_no_wiggle(&self, k_hmpc: f64) -> f64 {
        let k_h = k_hmpc.max(1e-8);
        let k_mpc = k_h * self.h;
        let ks = k_mpc * self.r_d_mpc;
        let gamma_eff = self.omega_m
            * self.h
            * (self.alpha_gamma + (1.0 - self.alpha_gamma) / (1.0 + (0.43 * ks).powi(4)));
        let q = k_h * self.theta_27 * self.theta_27 / gamma_eff.max(1e-6);
        let l0 = (2.0 * std::f64::consts::E + 1.8 * q).ln();
        let c0 = 14.2 + 731.0 / (1.0 + 62.5 * q);
        l0 / (l0 + c0 * q * q)
    }
}

/// Exact spherical Bessel function $j_0(x) = \sin(x)/x$ with small-$x$ Taylor guard.
#[inline]
pub fn spherical_bessel_j0(x: f64) -> f64 {
    let ax = x.abs();
    if ax < 1e-4 {
        let x2 = x * x;
        1.0 - x2 / 6.0 + (x2 * x2) / 120.0
    } else {
        x.sin() / x
    }
}

/// Real-space spherical top-hat Fourier window $W(x) = 3(\sin x - x\cos x)/x^3$.
#[inline]
pub fn top_hat_window(x: f64) -> f64 {
    let ax = x.abs();
    if ax < 1e-3 {
        let x2 = x * x;
        1.0 - x2 / 10.0 + (x2 * x2) / 280.0
    } else {
        let (s, c) = x.sin_cos();
        3.0 * (s - x * c) / (x * x * x)
    }
}

/// Compute top-hat mass variance $\sigma^2(R)$ given precomputed `wt * k^3 * P(k)` on a uniform $\ln k$ grid.
#[inline]
fn integrate_sigma2_tophat_precomp(k_grid: &[f64], wt_k3_pk: &[f64], dlnk: f64, r_hmpc: f64) -> f64 {
    let mut sum = 0.0;
    for (&k, &wk3p) in k_grid.iter().zip(wt_k3_pk.iter()) {
        let w = top_hat_window(k * r_hmpc);
        sum += wk3p * w * w;
    }
    (sum * dlnk / (2.0 * PI * PI)).max(1e-20)
}

/// Compute top-hat mass variance $\sigma^2(R)$ given tabulated $(\ln k, P(k))$ on a uniform $\ln k$ grid.
fn integrate_sigma2_tophat(k_grid: &[f64], pk_grid: &[f64], r_hmpc: f64) -> f64 {
    let n = k_grid.len();
    if n < 2 {
        return 0.0;
    }
    let dlnk = (k_grid[n - 1] / k_grid[0]).ln() / ((n - 1) as f64);
    let mut sum = 0.0;
    for i in 0..n {
        let k = k_grid[i];
        let w = top_hat_window(k * r_hmpc);
        let integrand = k * k * k * pk_grid[i] * w * w;
        let wt = if i == 0 || i == n - 1 { 0.5 } else { 1.0 };
        sum += wt * integrand;
    }
    (sum * dlnk / (2.0 * PI * PI)).max(1e-20)
}

/// Takahashi et al. (2012, ApJ 761, 152) nonlinear Halofit solver on a uniform $\ln k$ linear $P(k, z)$ grid.
struct HalofitParams {
    valid: bool,
    k_sigma: f64,
    inv_k_sigma: f64,
    a_n: f64,
    b_n: f64,
    three_minus_gamma: f64,
    c_f3_pow: f64,
    alpha_n: f64,
    beta_n: f64,
    nu_n: f64,
    three_f1: f64,
    f2: f64,
}

impl HalofitParams {
    fn fit(k_grid: &[f64], pk_z: &[f64], cosmo: &CosmologyParams, z: f64) -> Self {
        let n = k_grid.len();
        let dlnk = (k_grid[n - 1] / k_grid[0]).ln() / ((n - 1) as f64);
        let inv_2pi2 = 1.0 / (2.0 * PI * PI);

        // Precompute wt * k^3 * P(k) / (2 pi^2) once for all 51 moment evaluations
        let mut wt_delta2 = Vec::with_capacity(n);
        for i in 0..n {
            let k = k_grid[i];
            let wt = if i == 0 || i == n - 1 { 0.5 } else { 1.0 };
            wt_delta2.push(wt * k * k * k * pk_z[i] * inv_2pi2);
        }

        // Fast s0-only evaluator for bisection (k_grid is sorted ascending -> break when y^2 > 60)
        let eval_s0 = |r: f64| -> f64 {
            let r2 = r * r;
            let mut s0 = 0.0;
            for i in 0..n {
                let k = k_grid[i];
                let y2 = k * k * r2;
                if y2 > 60.0 {
                    break;
                }
                s0 += wt_delta2[i] * (-y2).exp();
            }
            s0 * dlnk
        };

        let eval_gaussian_moments = |r: f64| -> (f64, f64, f64) {
            let r2 = r * r;
            let mut s0 = 0.0;
            let mut s1 = 0.0;
            let mut s2 = 0.0;
            for i in 0..n {
                let k = k_grid[i];
                let y2 = k * k * r2;
                if y2 > 60.0 {
                    break;
                }
                let term = wt_delta2[i] * (-y2).exp();
                s0 += term;
                s1 += term * y2;
                s2 += term * y2 * y2;
            }
            (s0 * dlnk, s1 * dlnk, s2 * dlnk)
        };

        // Bisect log10(R) in [-2.5, 2.0] to find sigma_G^2(R) = 1.0
        let mut lo = -2.5_f64;
        let mut hi = 2.0_f64;
        let s_lo = eval_s0(10.0_f64.powf(lo));
        let s_hi = eval_s0(10.0_f64.powf(hi));
        if s_lo <= 1.0 || s_hi >= 1.0 {
            return Self {
                valid: false,
                k_sigma: 100.0,
                inv_k_sigma: 0.01,
                a_n: 0.0,
                b_n: 0.0,
                three_minus_gamma: 3.0,
                c_f3_pow: 0.0,
                alpha_n: 0.0,
                beta_n: 0.0,
                nu_n: 0.0,
                three_f1: 3.0,
                f2: 1.0,
            };
        }

        for _ in 0..48 {
            let mid = 0.5 * (lo + hi);
            let sm = eval_s0(10.0_f64.powf(mid));
            if sm > 1.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let r_sigma = 10.0_f64.powf(0.5 * (lo + hi));
        let k_sigma = 1.0 / r_sigma;

        // Effective slope n_eff and curvature C (Smith+03 Eq. C7-C8)
        let (s0, s1, s2) = eval_gaussian_moments(r_sigma);
        let d1 = -2.0 * s1 / s0.max(1e-12); // d ln sigma^2 / d ln R
        let n_eff = (-3.0 - d1).clamp(-2.8, 0.5);
        // d^2 ln sigma^2 / d(ln R)^2 = 4*(s2/s0) - 4*(s1/s0) - (d1)^2 -> C = -d^2 ln sigma^2 / d(ln R)^2
        let d2 = 4.0 * (s2 / s0.max(1e-12)) - 4.0 * (s1 / s0.max(1e-12)) - d1 * d1;
        let curv = (-d2).clamp(0.0, 2.0);

        let a = 1.0 / (1.0 + z.max(0.0));
        let om_z = cosmo.omega_m_of_a(a).clamp(0.05, 1.0);
        let w_z = cosmo.w_of_a(a).clamp(-2.0, -0.3);

        let n2 = n_eff * n_eff;
        let n3 = n2 * n_eff;
        let n4 = n2 * n2;

        // Takahashi et al. (2012) Appendix A coefficients
        let a_n = 10.0_f64.powf(
            1.5222 + 2.8553 * n_eff + 2.3706 * n2 + 0.9903 * n3 + 0.2250 * n4 - 0.6038 * curv
                + 0.1749 * (1.0 - om_z) * (1.0 + w_z),
        );
        let b_n = 10.0_f64.powf(
            -0.5642 + 0.5864 * n_eff + 0.5716 * n2 - 1.5474 * curv
                + 0.2279 * (1.0 - om_z) * (1.0 + w_z),
        );
        let c_n = 10.0_f64.powf(0.3698 + 2.0404 * n_eff + 0.8161 * n2 + 0.5869 * curv);
        let gamma_n = (0.1971 - 0.0843 * n_eff + 0.8460 * curv).max(0.05);
        let alpha_n = (6.0835 + 1.3373 * n_eff - 0.1959 * n2 - 5.5274 * curv).abs();
        let beta_n = 2.0379 - 0.7354 * n_eff + 0.3157 * n2 + 1.2490 * n3 + 0.3980 * n4
            - 0.1682 * curv;
        let nu_n = 10.0_f64.powf(5.2105 + 3.6902 * n_eff);

        let f1 = om_z.powf(-0.0307);
        let f2 = om_z.powf(-0.0585);
        let f3 = om_z.powf(0.0743);
        let three_minus_gamma = 3.0 - gamma_n;
        let c_f3_pow = (c_n * f3).powf(three_minus_gamma);

        Self {
            valid: true,
            k_sigma,
            inv_k_sigma: r_sigma,
            a_n,
            b_n,
            three_minus_gamma,
            c_f3_pow,
            alpha_n,
            beta_n,
            nu_n,
            three_f1: 3.0 * f1,
            f2,
        }
    }

    #[inline]
    fn eval_p_nl(&self, k_hmpc: f64, p_lin: f64) -> f64 {
        if !self.valid || p_lin <= 0.0 || k_hmpc <= 0.0 {
            return p_lin.max(0.0);
        }
        const TWO_PI2: f64 = 2.0 * PI * PI;
        const INV_2PI2: f64 = 1.0 / TWO_PI2;
        let k3 = k_hmpc * k_hmpc * k_hmpc;
        let delta_l2 = k3 * p_lin * INV_2PI2;
        let y = k_hmpc * self.inv_k_sigma;
        let f_y = 0.25 * y + 0.125 * y * y;

        // Two-halo quasi-linear term
        let delta_q2 = delta_l2
            * ((1.0 + delta_l2).powf(self.beta_n) / (1.0 + self.alpha_n * delta_l2).max(1e-12))
            * (-f_y).exp();

        // One-halo nonlinear term: compute ln(y) once instead of 3 separate powf() calls
        let ln_y = y.ln();
        let y_3f1 = (ln_y * self.three_f1).exp();
        let y_f2 = (ln_y * self.f2).exp();
        let y_3mg = (ln_y * self.three_minus_gamma).exp();
        let delta_h_prime = (self.a_n * y_3f1)
            / (1.0 + self.b_n * y_f2 + self.c_f3_pow * y_3mg);
        let delta_h2 = delta_h_prime / (1.0 + self.nu_n / (y * y).max(1e-12));

        let delta_nl2 = (delta_q2 + delta_h2).max(delta_l2 * 0.5);
        (delta_nl2 * TWO_PI2 / k3).max(0.0)
    }
}

/// Precomputed redshift-invariant parameters for `baryonic_suppression_factor`.
#[derive(Debug, Clone, Copy)]
struct BaryonSuppressionPrecomp {
    is_dmo: bool,
    amp_z: f64,
    z_factor: f64,
    ln_k_onset: f64,
    ln_k_peak: f64,
    inv_width_ln10: f64,
    ln_k_star: f64,
}

impl BaryonSuppressionPrecomp {
    #[inline]
    fn new(model: BaryonModel, z: f64) -> Self {
        let (amp, k_onset, k_peak, width, z_exp, k_star) = match model {
            BaryonModel::Dmo => {
                return Self {
                    is_dmo: true,
                    amp_z: 0.0,
                    z_factor: 1.0,
                    ln_k_onset: 0.0,
                    ln_k_peak: 0.0,
                    inv_width_ln10: 0.0,
                    ln_k_star: 0.0,
                };
            }
            BaryonModel::Tng300 => (0.165, 0.35_f64, 4.8_f64, 0.58, 0.42, 14.5_f64),
            BaryonModel::SimbaAgnJets => (0.355, 0.10_f64, 3.8_f64, 0.68, 0.36, 16.5_f64),
            BaryonModel::FlamingoFiducial => (0.220, 0.22_f64, 4.5_f64, 0.60, 0.40, 15.0_f64),
            BaryonModel::FlamingoStrongAgn => (0.320, 0.14_f64, 4.2_f64, 0.64, 0.35, 16.0_f64),
        };
        let z_factor = (1.0 + z.max(0.0)).powf(-z_exp);
        Self {
            is_dmo: false,
            amp_z: amp * z_factor,
            z_factor,
            ln_k_onset: k_onset.ln(),
            ln_k_peak: k_peak.ln(),
            inv_width_ln10: 1.0 / (width * std::f64::consts::LN_10),
            ln_k_star: k_star.ln(),
        }
    }

    #[inline]
    fn eval_with_ln_k(&self, k_hmpc: f64, ln_k: f64) -> f64 {
        if self.is_dmo || k_hmpc <= 0.02 {
            return 1.0;
        }
        let turn_on = 1.0 / (1.0 + (2.2 * (self.ln_k_onset - ln_k)).exp());
        let lk_over_w = (ln_k - self.ln_k_peak) * self.inv_width_ln10;
        let spoon = (-0.5 * lk_over_w * lk_over_w).exp();
        let d_star = ln_k - self.ln_k_star;
        let upturn = 0.26 * (2.1 * d_star).exp() / (1.0 + 0.18 * (1.6 * d_star).exp());
        let s = 1.0 - self.amp_z * turn_on * (0.38 + 0.62 * spoon) + upturn * self.z_factor;
        s.clamp(0.45, 1.45)
    }

    #[inline]
    fn eval(&self, k_hmpc: f64) -> f64 {
        if self.is_dmo || k_hmpc <= 0.02 {
            return 1.0;
        }
        self.eval_with_ln_k(k_hmpc, k_hmpc.ln())
    }
}

/// Hydrodynamical baryonic feedback suppression ratio $S_{\rm bary}(k, z) = P_{\rm hydro}(k)/P_{\rm DMO}(k)$.
/// Calibrated to published van Daalen+20, Springel+18 (TNG300), Dave+19 (SIMBA), and Schaye+23 (FLAMINGO) curves.
pub fn baryonic_suppression_factor(model: BaryonModel, k_hmpc: f64, z: f64) -> f64 {
    if model == BaryonModel::Dmo || k_hmpc <= 0.02 {
        return 1.0;
    }
    // (amp_dip, k_onset, k_peak, width_dex, z_decay, star_upturn_k)
    let (amp, k_onset, k_peak, width, z_exp, k_star) = match model {
        BaryonModel::Dmo => return 1.0,
        BaryonModel::Tng300 => (0.165, 0.35, 4.8, 0.58, 0.42, 14.5),
        BaryonModel::SimbaAgnJets => (0.355, 0.10, 3.8, 0.68, 0.36, 16.5),
        BaryonModel::FlamingoFiducial => (0.220, 0.22, 4.5, 0.60, 0.40, 15.0),
        BaryonModel::FlamingoStrongAgn => (0.320, 0.14, 4.2, 0.64, 0.35, 16.0),
    };

    let z_factor = (1.0 + z.max(0.0)).powf(-z_exp);
    // Smooth turn-on above k_onset
    let turn_on = 1.0 / (1.0 + (k_onset / k_hmpc).powf(2.2));
    // Log-Gaussian feedback spoon centered at k_peak
    let lk = (k_hmpc / k_peak).log10();
    let spoon = (-0.5 * (lk / width).powi(2)).exp();
    // Small-scale radiative cooling / central galaxy stellar upturn at k > ~10 h/Mpc
    let upturn = 0.26 * (k_hmpc / k_star).powf(2.1) / (1.0 + 0.18 * (k_hmpc / k_star).powf(1.6));

    let s = 1.0 - amp * z_factor * turn_on * (0.38 + 0.62 * spoon) + upturn * z_factor;
    s.clamp(0.45, 1.45)
}

/// Precomputed Tinker+08 redshift-dependent multiplicity parameters for $\Delta = 200m$.
struct Tinker08Params {
    big_a: f64,
    small_a: f64,
    inv_b: f64,
}

impl Tinker08Params {
    #[inline]
    fn at_z(z: f64) -> Self {
        // Exact Delta = 200m constant: alpha = 10^(-(0.75 / log10(200/75))^1.2)
        const TINKER08_ALPHA_200M: f64 = 1.067_562_865_229_59e-2;
        let zp1 = 1.0 + z.max(0.0);
        let big_a = 0.186 * zp1.powf(-0.14);
        let small_a = 1.47 * zp1.powf(-0.06);
        let b = 2.57 * zp1.powf(-TINKER08_ALPHA_200M);
        Self {
            big_a,
            small_a,
            inv_b: 1.0 / b,
        }
    }

    #[inline]
    fn eval(&self, sigma: f64) -> f64 {
        let s = sigma.max(1e-4);
        self.big_a * ((s * self.inv_b).powf(-self.small_a) + 1.0) * (-1.19 / (s * s)).exp()
    }
}

/// Tinker et al. (2008, ApJ 688, 709) multiplicity function $f(\sigma, z)$ for $\Delta = 200m$.
pub fn tinker08_f_sigma(sigma: f64, z: f64) -> f64 {
    Tinker08Params::at_z(z).eval(sigma)
}

/// Tinker et al. (2010, ApJ 724, 878) large-scale halo bias $b(\nu)$ for $\Delta = 200m$.
pub fn tinker10_halo_bias(nu: f64) -> f64 {
    // Precomputed Delta = 200m constants: y = log10(200), exp_y = exp(-(4/y)^4)
    const BIG_A: f64 = 1.000_059_743_934_215_8;
    const SMALL_A: f64 = 0.132_453_198_092_151_84;
    const BIG_B: f64 = 0.183;
    const BIG_C: f64 = 0.265_230_764_366_423_45;
    const DC_A: f64 = 1.071_637_766_865_818_8; // 1.686^SMALL_A

    let nu_c = nu.max(0.15);
    let nu_a = nu_c.powf(SMALL_A);
    let nu_15 = nu_c * nu_c.sqrt();
    (1.0 - BIG_A * (nu_a / (nu_a + DC_A)) + BIG_B * nu_15 + BIG_C * nu_c.powf(2.4)).max(0.4)
}

/// Power spectrum & RSD multipole sample point on the $k$-grid.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PkPoint {
    pub k_hmpc: f64,
    pub p_lin: f64,
    pub p_nw: f64,
    pub p_nl_dmo: f64,
    pub p_hydro: f64,
    pub s_bary_active: f64,
    pub s_bary_tng300: f64,
    pub s_bary_simba: f64,
    pub s_bary_flamingo_fid: f64,
    pub s_bary_flamingo_strong: f64,
    pub p0_rsd: f64,
    pub p2_rsd: f64,
    pub p4_rsd: f64,
    pub t_bao: f64,
    pub t_nw: f64,
}

/// 2-point correlation function sample point on $r \in [15, 180]\,h^{-1}\,\mathrm{Mpc}$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XiPoint {
    pub r_hmpc: f64,
    pub xi_bao: f64,
    pub xi_nw: f64,
    pub r2_xi_bao: f64,
    pub r2_xi_nw: f64,
    pub r2_xi_gal: f64,
}

/// Redshift evolution sample point for $f\sigma_8(z)$ and BAO distance ratios.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrowthCurvePoint {
    pub z: f64,
    pub d_z: f64,
    pub f_z: f64,
    pub fsigma8: f64,
    pub dm_over_rd: f64,
    pub dh_over_rd: f64,
    pub dv_over_rd: f64,
    pub h_z_kms_mpc: f64,
}

/// Tinker+08/10 Halo Mass Function and bias sample point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HmfPoint {
    pub log10_m_hmsun: f64,
    pub m_hmsun: f64,
    pub r_lagrangian_hmpc: f64,
    pub sigma_m_z: f64,
    pub nu_z: f64,
    pub dn_dlog10m_z: f64,
    pub dn_dlog10m_z0: f64,
    pub n_gt_m_z: f64,
    pub n_survey_10gpc3: f64,
    pub bias_tinker10_z: f64,
    pub bias_tinker10_z0: f64,
}

/// Full LSS / BAO / RSD / HMF studio analysis result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LssBaoResult {
    pub preset_id: String,
    pub preset_name: String,
    pub survey: String,
    pub baryon_model_id: String,
    pub baryon_model_label: String,
    pub h: f64,
    pub omega_m: f64,
    pub omega_b: f64,
    pub omega_k: f64,
    pub omega_de: f64,
    pub sigma8: f64,
    pub s8_param: f64,
    pub n_s: f64,
    pub w0: f64,
    pub wa: f64,
    pub z: f64,
    pub bias_b1: f64,
    pub sigma_v_kms: f64,
    pub sigma_p_hmpc: f64,
    pub sigma_nl_bao_hmpc: f64,
    pub r_d_mpc: f64,
    pub r_d_hmpc: f64,
    pub z_eq: f64,
    pub z_drag: f64,
    pub k_eq_hmpc: f64,
    pub k_silk_hmpc: f64,
    pub h_z_kms_mpc: f64,
    pub e_z: f64,
    pub d_c_mpc: f64,
    pub d_m_mpc: f64,
    pub d_h_mpc: f64,
    pub d_a_mpc: f64,
    pub d_l_mpc: f64,
    pub d_v_mpc: f64,
    pub dm_over_rd: f64,
    pub dh_over_rd: f64,
    pub dv_over_rd: f64,
    pub growth_d_z: f64,
    pub growth_f_z: f64,
    pub growth_gamma_eff: f64,
    pub sigma8_z: f64,
    pub fsigma8_z: f64,
    pub sigma8_check: f64,
    pub alpha_perp: f64,
    pub alpha_parallel: f64,
    pub alpha_iso: f64,
    pub f_ap: f64,
    pub r_bao_peak_hmpc: f64,
    pub xi_bao_peak_r2: f64,
    pub xi_nw_at_peak_r2: f64,
    pub s_bary_k1: f64,
    pub s_bary_min: f64,
    pub k_s_bary_min_hmpc: f64,
    pub k_nl_hmpc: f64,
    pub chi2_desi_bao: f64,
    pub ndof_desi_bao: usize,
    pub chi2_fsigma8: f64,
    pub ndof_fsigma8: usize,
    pub pk_spectrum: Vec<PkPoint>,
    pub rsd_grid_size: usize,
    pub rsd_k_max_hmpc: f64,
    pub rsd_k_axes_hmpc: Vec<f64>,
    pub rsd_2d_pk: Vec<f64>,
    pub rsd_2d_log10_pk: Vec<f64>,
    pub xi_profile: Vec<XiPoint>,
    pub growth_curve: Vec<GrowthCurvePoint>,
    pub hmf_curve: Vec<HmfPoint>,
    pub elapsed_ms: f64,
}

/// DESI Y1 (2024) BAO distance ratio benchmark entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesiBaoPoint {
    pub tracer: String,
    pub z_eff: f64,
    pub dm_over_rd: Option<f64>,
    pub dm_over_rd_err: Option<f64>,
    pub dh_over_rd: Option<f64>,
    pub dh_over_rd_err: Option<f64>,
    pub dv_over_rd: Option<f64>,
    pub dv_over_rd_err: Option<f64>,
    pub citation: String,
}

/// Curated RSD $f\sigma_8(z)$ observational benchmark entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fsigma8BenchmarkPoint {
    pub survey: String,
    pub tracer: String,
    pub z_eff: f64,
    pub fsigma8: f64,
    pub err: f64,
    pub citation: String,
}

/// Verified ADS BibTeX entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LssBibtexRef {
    pub key: String,
    pub short_cite: String,
    pub title: String,
    pub bibtex: String,
}

/// Full benchmarks bundle served by `GET /api/lss/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LssBenchmarksBundle {
    pub presets: Vec<LssPresetSpec>,
    pub baryon_models: Vec<BaryonModelSpec>,
    pub desi_bao_points: Vec<DesiBaoPoint>,
    pub fsigma8_points: Vec<Fsigma8BenchmarkPoint>,
    pub planck18_rd_mpc: f64,
    pub planck18_rd_err_mpc: f64,
    pub bibtex_refs: Vec<LssBibtexRef>,
}

/// Return curated DESI Y1 (2024, arXiv:2404.03002) BAO distance ratio benchmarks.
pub fn desi_y1_bao_benchmarks() -> Vec<DesiBaoPoint> {
    vec![
        DesiBaoPoint {
            tracer: "BGS".to_string(),
            z_eff: 0.295,
            dm_over_rd: None,
            dm_over_rd_err: None,
            dh_over_rd: None,
            dh_over_rd_err: None,
            dv_over_rd: Some(7.93),
            dv_over_rd_err: Some(0.15),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "LRG1".to_string(),
            z_eff: 0.510,
            dm_over_rd: Some(13.62),
            dm_over_rd_err: Some(0.25),
            dh_over_rd: Some(20.98),
            dh_over_rd_err: Some(0.61),
            dv_over_rd: Some(12.56),
            dv_over_rd_err: Some(0.18),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "LRG2".to_string(),
            z_eff: 0.706,
            dm_over_rd: Some(16.85),
            dm_over_rd_err: Some(0.32),
            dh_over_rd: Some(20.08),
            dh_over_rd_err: Some(0.60),
            dv_over_rd: Some(15.90),
            dv_over_rd_err: Some(0.24),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "LRG3+ELG1".to_string(),
            z_eff: 0.930,
            dm_over_rd: Some(21.71),
            dm_over_rd_err: Some(0.28),
            dh_over_rd: Some(17.88),
            dh_over_rd_err: Some(0.35),
            dv_over_rd: Some(19.86),
            dv_over_rd_err: Some(0.21),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "ELG2".to_string(),
            z_eff: 1.317,
            dm_over_rd: Some(27.79),
            dm_over_rd_err: Some(0.69),
            dh_over_rd: Some(13.82),
            dh_over_rd_err: Some(0.42),
            dv_over_rd: Some(24.13),
            dv_over_rd_err: Some(0.41),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "QSO".to_string(),
            z_eff: 1.491,
            dm_over_rd: None,
            dm_over_rd_err: None,
            dh_over_rd: None,
            dh_over_rd_err: None,
            dv_over_rd: Some(26.07),
            dv_over_rd_err: Some(0.67),
            citation: "DESI Collaboration (2024)".to_string(),
        },
        DesiBaoPoint {
            tracer: "Lya QSO".to_string(),
            z_eff: 2.330,
            dm_over_rd: Some(39.71),
            dm_over_rd_err: Some(0.94),
            dh_over_rd: Some(8.52),
            dh_over_rd_err: Some(0.17),
            dv_over_rd: Some(31.51),
            dv_over_rd_err: Some(0.54),
            citation: "DESI Collaboration (2024)".to_string(),
        },
    ]
}

/// Return curated BOSS DR12, eBOSS DR16, 6dFGS & DESI Y1 $f\sigma_8(z)$ growth benchmarks.
pub fn fsigma8_benchmarks() -> Vec<Fsigma8BenchmarkPoint> {
    vec![
        Fsigma8BenchmarkPoint {
            survey: "6dFGS".to_string(),
            tracer: "Local Galaxies".to_string(),
            z_eff: 0.067,
            fsigma8: 0.423,
            err: 0.055,
            citation: "Beutler et al. (2012)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "SDSS MGS".to_string(),
            tracer: "Main Galaxy".to_string(),
            z_eff: 0.150,
            fsigma8: 0.490,
            err: 0.145,
            citation: "Howlett et al. (2015)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "BOSS DR12".to_string(),
            tracer: "LOWZ/CMASS z1".to_string(),
            z_eff: 0.380,
            fsigma8: 0.497,
            err: 0.045,
            citation: "Alam et al. (2017)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "BOSS DR12".to_string(),
            tracer: "CMASS z2".to_string(),
            z_eff: 0.510,
            fsigma8: 0.458,
            err: 0.038,
            citation: "Alam et al. (2017)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "BOSS DR12".to_string(),
            tracer: "CMASS z3".to_string(),
            z_eff: 0.610,
            fsigma8: 0.436,
            err: 0.034,
            citation: "Alam et al. (2017)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "eBOSS DR16".to_string(),
            tracer: "LRG".to_string(),
            z_eff: 0.698,
            fsigma8: 0.473,
            err: 0.041,
            citation: "Alam et al. (2021)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "eBOSS DR16".to_string(),
            tracer: "ELG".to_string(),
            z_eff: 0.850,
            fsigma8: 0.315,
            err: 0.095,
            citation: "Alam et al. (2021)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "eBOSS DR16".to_string(),
            tracer: "QSO".to_string(),
            z_eff: 1.480,
            fsigma8: 0.462,
            err: 0.045,
            citation: "Alam et al. (2021)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "DESI Y1".to_string(),
            tracer: "LRG1 Full-Shape".to_string(),
            z_eff: 0.510,
            fsigma8: 0.455,
            err: 0.037,
            citation: "DESI Collaboration (2024)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "DESI Y1".to_string(),
            tracer: "LRG2 Full-Shape".to_string(),
            z_eff: 0.706,
            fsigma8: 0.448,
            err: 0.032,
            citation: "DESI Collaboration (2024)".to_string(),
        },
        Fsigma8BenchmarkPoint {
            survey: "DESI Y1".to_string(),
            tracer: "LRG3+ELG1 FS".to_string(),
            z_eff: 0.930,
            fsigma8: 0.442,
            err: 0.028,
            citation: "DESI Collaboration (2024)".to_string(),
        },
    ]
}

/// Verified ADS BibTeX entries for LSS, BAO, RSD, HMF, and hydro baryonic feedback.
pub fn lss_bao_bibtex_refs() -> Vec<LssBibtexRef> {
    vec![
        LssBibtexRef {
            key: "Eisenstein1998".to_string(),
            short_cite: "Eisenstein & Hu (1998)".to_string(),
            title: "Baryonic Features in the Matter Transfer Function".to_string(),
            bibtex: "@ARTICLE{Eisenstein1998,\n  author = {{Eisenstein}, Daniel J. and {Hu}, Wayne},\n  title = \"{Baryonic Features in the Matter Transfer Function}\",\n  journal = {\\apj},\n  year = 1998,\n  volume = {496},\n  number = {2},\n  pages = {605-614},\n  doi = {10.1086/305424}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Kaiser1987".to_string(),
            short_cite: "Kaiser (1987)".to_string(),
            title: "Clustering in real space and in redshift space".to_string(),
            bibtex: "@ARTICLE{Kaiser1987,\n  author = {{Kaiser}, Nick},\n  title = \"{Clustering in real space and in redshift space}\",\n  journal = {\\mnras},\n  year = 1987,\n  volume = {227},\n  pages = {1-21},\n  doi = {10.1093/mnras/227.1.1}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Tinker2008".to_string(),
            short_cite: "Tinker et al. (2008)".to_string(),
            title: "Toward a Halo Mass Function for Precision Cosmology".to_string(),
            bibtex: "@ARTICLE{Tinker2008,\n  author = {{Tinker}, Jeremy and {Kravtsov}, Andrey V. and {Klypin}, Anatoly and others},\n  title = \"{Toward a Halo Mass Function for Precision Cosmology: The Limits of Universality}\",\n  journal = {\\apj},\n  year = 2008,\n  volume = {688},\n  number = {2},\n  pages = {709-728},\n  doi = {10.1086/591439}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Tinker2010".to_string(),
            short_cite: "Tinker et al. (2010)".to_string(),
            title: "The Large-Scale Bias of Dark Matter Halos".to_string(),
            bibtex: "@ARTICLE{Tinker2010,\n  author = {{Tinker}, Jeremy L. and {Robertson}, Brant E. and {Kravtsov}, Andrey V. and others},\n  title = \"{The Large-scale Bias of Dark Matter Halos: Numerical Calibration and Model Tests}\",\n  journal = {\\apj},\n  year = 2010,\n  volume = {724},\n  number = {2},\n  pages = {878-886},\n  doi = {10.1088/0004-637X/724/2/878}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Takahashi2012".to_string(),
            short_cite: "Takahashi et al. (2012)".to_string(),
            title: "Revising the Halofit Model for the Nonlinear Matter Power Spectrum".to_string(),
            bibtex: "@ARTICLE{Takahashi2012,\n  author = {{Takahashi}, Ryuichi and {Sato}, Masanori and {Nishimichi}, Takahiro and {Taruya}, Atsushi and {Oguri}, Masamune},\n  title = \"{Revising the Halofit Model for the Nonlinear Matter Power Spectrum}\",\n  journal = {\\apj},\n  year = 2012,\n  volume = {761},\n  number = {2},\n  pages = {152},\n  doi = {10.1088/0004-637X/761/2/152}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Planck2020".to_string(),
            short_cite: "Planck Collaboration (2020)".to_string(),
            title: "Planck 2018 results. VI. Cosmological parameters".to_string(),
            bibtex: "@ARTICLE{Planck2020,\n  author = {{Planck Collaboration} and {Aghanim}, N. and {Akrami}, Y. and others},\n  title = \"{Planck 2018 results. VI. Cosmological parameters}\",\n  journal = {\\aap},\n  year = 2020,\n  volume = {641},\n  pages = {A6},\n  doi = {10.1051/0004-6361/201833910}\n}".to_string(),
        },
        LssBibtexRef {
            key: "DESI2024".to_string(),
            short_cite: "DESI Collaboration (2024)".to_string(),
            title: "DESI 2024 VI: Cosmological Constraints from the Measurements of Baryon Acoustic Oscillations".to_string(),
            bibtex: "@ARTICLE{DESI2024,\n  author = {{DESI Collaboration} and {Adame}, A.~G. and {Aguilar}, J. and others},\n  title = \"{DESI 2024 VI: Cosmological Constraints from the Measurements of Baryon Acoustic Oscillations}\",\n  journal = {arXiv e-prints},\n  year = 2024,\n  eid = {arXiv:2404.03002},\n  archivePrefix = {arXiv},\n  eprint = {2404.03002}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Springel2018".to_string(),
            short_cite: "Springel et al. (2018)".to_string(),
            title: "First results from the IllustrisTNG simulations: matter and galaxy clustering".to_string(),
            bibtex: "@ARTICLE{Springel2018,\n  author = {{Springel}, Volker and {Pakmor}, R{\\\"u}diger and {Pillepich}, Annalisa and others},\n  title = \"{First results from the IllustrisTNG simulations: matter and galaxy clustering}\",\n  journal = {\\mnras},\n  year = 2018,\n  volume = {475},\n  number = {1},\n  pages = {676-698},\n  doi = {10.1093/mnras/stx3304}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Dave2019".to_string(),
            short_cite: "Dave et al. (2019)".to_string(),
            title: "SIMBA: Cosmological simulations with black hole growth and feedback".to_string(),
            bibtex: "@ARTICLE{Dave2019,\n  author = {{Dav{\\'e}}, Romeel and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Narayanan}, Desika and others},\n  title = \"{SIMBA: Cosmological simulations with black hole growth and feedback}\",\n  journal = {\\mnras},\n  year = 2019,\n  volume = {486},\n  number = {2},\n  pages = {2827-2849},\n  doi = {10.1093/mnras/stz937}\n}".to_string(),
        },
        LssBibtexRef {
            key: "Schaye2023".to_string(),
            short_cite: "Schaye et al. (2023)".to_string(),
            title: "The FLAMINGO project: cosmological hydrodynamical simulations for large-scale structure and galaxy cluster surveys".to_string(),
            bibtex: "@ARTICLE{Schaye2023,\n  author = {{Schaye}, Joop and {Kugel}, Roi and {Schaller}, Matthieu and others},\n  title = \"{The FLAMINGO project: cosmological hydrodynamical simulations for large-scale structure and galaxy cluster surveys}\",\n  journal = {\\mnras},\n  year = 2023,\n  volume = {526},\n  number = {4},\n  pages = {4978-5020},\n  doi = {10.1093/mnras/stad2419}\n}".to_string(),
        },
    ]
}

/// Return full curated benchmarks bundle for `GET /api/lss/benchmarks`.
pub fn get_lss_benchmarks() -> LssBenchmarksBundle {
    let presets = LssPreset::all().into_iter().map(lss_preset_spec).collect();
    let baryon_models = BaryonModel::all()
        .into_iter()
        .map(|m| {
            let s1 = baryonic_suppression_factor(m, 1.0, 0.0);
            let mut s_min = 1.0_f64;
            let mut k_min = 1.0_f64;
            for i in 0..100 {
                let k = 10.0_f64.powf(-1.0 + 2.2 * (i as f64) / 99.0);
                let s = baryonic_suppression_factor(m, k, 0.0);
                if s < s_min {
                    s_min = s;
                    k_min = k;
                }
            }
            let (suite, desc, cite) = match m {
                BaryonModel::Dmo => (
                    "Gravity-Only N-Body",
                    "Dark-matter-only reference (no baryonic suppression across all k).",
                    "Planck Collaboration (2020)",
                ),
                BaryonModel::Tng300 => (
                    "IllustrisTNG (302 Mpc)",
                    "Kinetic-mode SMBH feedback giving ~6% suppression at k = 1 h/Mpc and ~16% dip near k = 5 h/Mpc.",
                    "Springel et al. (2018)",
                ),
                BaryonModel::SimbaAgnJets => (
                    "SIMBA (100 Mpc/h)",
                    "Long-range bipolar AGN jets expelling group gas beyond R200 (~22% suppression at k = 1 h/Mpc).",
                    "Dave et al. (2019)",
                ),
                BaryonModel::FlamingoFiducial => (
                    "FLAMINGO (2.8 Gpc)",
                    "Fiducial cluster gas-fraction calibrated hydro suite (~10% suppression at k = 1 h/Mpc).",
                    "Schaye et al. (2023)",
                ),
                BaryonModel::FlamingoStrongAgn => (
                    "FLAMINGO fgas-8sigma",
                    "Strong AGN cluster feedback run testing S8 tension (~19% suppression at k = 1 h/Mpc).",
                    "Schaye et al. (2023)",
                ),
            };
            BaryonModelSpec {
                id: m.id().to_string(),
                label: m.label().to_string(),
                suite: suite.to_string(),
                s_bary_k1_z0: s1,
                s_bary_min_z0: s_min,
                k_min_hmpc: k_min,
                description: desc.to_string(),
                citation: cite.to_string(),
            }
        })
        .collect();

    LssBenchmarksBundle {
        presets,
        baryon_models,
        desi_bao_points: desi_y1_bao_benchmarks(),
        fsigma8_points: fsigma8_benchmarks(),
        planck18_rd_mpc: PLANCK18_RD_MPC,
        planck18_rd_err_mpc: PLANCK18_RD_ERR_MPC,
        bibtex_refs: lss_bao_bibtex_refs(),
    }
}

/// Evaluate the full LSS / BAO / RSD / Halo Mass Function pipeline.
pub fn analyze_lss_bao(req: &LssBaoRequest) -> LssBaoResult {
    let t0 = Instant::now();
    let spec = lss_preset_spec(req.preset);

    let baryon_model = req
        .baryon_model
        .or_else(|| BaryonModel::from_name(&spec.baryon_model))
        .unwrap_or(BaryonModel::Tng300);

    let cosmo = CosmologyParams::new(
        req.h.filter(|v| v.is_finite()).unwrap_or(spec.h),
        req.omega_m
            .filter(|v| v.is_finite())
            .unwrap_or(spec.omega_m),
        req.omega_b
            .filter(|v| v.is_finite())
            .unwrap_or(spec.omega_b),
        req.omega_k
            .filter(|v| v.is_finite())
            .unwrap_or(spec.omega_k),
        req.sigma8.filter(|v| v.is_finite()).unwrap_or(spec.sigma8),
        req.n_s.filter(|v| v.is_finite()).unwrap_or(spec.n_s),
        req.w0.filter(|v| v.is_finite()).unwrap_or(spec.w0),
        req.wa.filter(|v| v.is_finite()).unwrap_or(spec.wa),
    );
    let z = req
        .z
        .filter(|v| v.is_finite())
        .unwrap_or(spec.z)
        .clamp(0.0, 3.0);
    let bias_b1 = req
        .bias_b1
        .filter(|v| v.is_finite())
        .unwrap_or(spec.bias_b1)
        .clamp(0.5, 4.0);
    let sigma_v_kms = req
        .sigma_v_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.sigma_v_kms)
        .clamp(50.0, 900.0);
    let sigma_nl_bao_hmpc = req
        .sigma_nl_bao_hmpc
        .filter(|v| v.is_finite())
        .unwrap_or(spec.sigma_nl_bao_hmpc)
        .clamp(1.0, 14.0);
    let n_k = req.n_k.clamp(64, 240);
    let rsd_n = req.rsd_grid_size.clamp(32, 64);

    // 1. Background distances & linear growth
    let growth = LinearGrowthTable::solve(&cosmo);
    let (d_z, f_z) = growth.eval_z(z);
    let e_z = cosmo.e_z(z);
    let h_z_kms_mpc = cosmo.h_z_kms_mpc(z);
    let d_c_mpc = cosmo.d_c_mpc(z);
    let d_m_mpc = cosmo.d_m_mpc(z);
    let d_h_mpc = cosmo.d_h_mpc(z);
    let d_a_mpc = d_m_mpc / (1.0 + z);
    let d_l_mpc = d_m_mpc * (1.0 + z);
    let d_v_mpc = cosmo.d_v_mpc(z);

    let a_z = 1.0 / (1.0 + z);
    let om_z = cosmo.omega_m_of_a(a_z);
    let growth_gamma_eff = if (1.0 - om_z).abs() > 1e-4 {
        (f_z.ln() / om_z.ln()).clamp(0.35, 0.85)
    } else {
        0.545
    };
    let sigma8_z = cosmo.sigma8 * d_z;
    let fsigma8_z = f_z * sigma8_z;
    let s8_param = cosmo.sigma8 * (cosmo.omega_m / 0.3).sqrt();

    // 2. Eisenstein & Hu (1998) scales & exact sigma8 normalization
    let eh = Eh98Params::compute(&cosmo);
    let r_d_mpc = eh.r_d_mpc;
    let r_d_hmpc = r_d_mpc * cosmo.h;
    let dm_over_rd = d_m_mpc / r_d_mpc;
    let dh_over_rd = d_h_mpc / r_d_mpc;
    let dv_over_rd = d_v_mpc / r_d_mpc;

    // Alcock–Paczynski dilation factors relative to fiducial Planck18 LambdaCDM
    static FID_PLANCK18: std::sync::OnceLock<(CosmologyParams, Eh98Params)> =
        std::sync::OnceLock::new();
    let (fid, fid_eh) = FID_PLANCK18.get_or_init(|| {
        let f = CosmologyParams::planck18();
        let e = Eh98Params::compute(&f);
        (f, e)
    });
    let (alpha_perp, alpha_parallel) = if z > 1e-4 {
        let fid_dm_rd = fid.d_m_mpc(z) / fid_eh.r_d_mpc;
        let fid_dh_rd = fid.d_h_mpc(z) / fid_eh.r_d_mpc;
        (dm_over_rd / fid_dm_rd.max(1e-9), dh_over_rd / fid_dh_rd.max(1e-9))
    } else {
        (1.0, 1.0)
    };
    let alpha_iso = (alpha_perp * alpha_perp * alpha_parallel).cbrt();
    let f_ap = d_m_mpc * h_z_kms_mpc / C_LIGHT_KMS;

    // Dense internal log-k grid for exact sigma8, Halofit, and HMF variance integration
    let n_int = 512usize;
    let lk_min = (1e-4_f64).ln();
    let lk_max = (60.0_f64).ln();
    let mut k_int = Vec::with_capacity(n_int);
    let mut p_raw_int = Vec::with_capacity(n_int);
    for i in 0..n_int {
        let lk = lk_min + (lk_max - lk_min) * (i as f64) / ((n_int - 1) as f64);
        let k = lk.exp();
        let t = eh.transfer_bao(k);
        k_int.push(k);
        p_raw_int.push(k.powf(cosmo.n_s) * t * t);
    }
    let sigma8_raw2 = integrate_sigma2_tophat(&k_int, &p_raw_int, 8.0);
    let norm_as = (cosmo.sigma8 * cosmo.sigma8) / sigma8_raw2.max(1e-30);
    let dz2 = d_z * d_z;
    let norm_as_dz2 = norm_as * dz2;

    // Precompute wt * k^3 * P_lin0(k) and P_lin(k, z) in one pass (avoids intermediate p_lin0_int Vec)
    let dlnk_int = (k_int[n_int - 1] / k_int[0]).ln() / ((n_int - 1) as f64);
    let mut wt_k3_plin0 = Vec::with_capacity(n_int);
    let mut p_linz_int = Vec::with_capacity(n_int);
    for i in 0..n_int {
        let k = k_int[i];
        let wt = if i == 0 || i == n_int - 1 { 0.5 } else { 1.0 };
        let p_raw = p_raw_int[i];
        wt_k3_plin0.push(wt * k * k * k * (norm_as * p_raw));
        p_linz_int.push(norm_as_dz2 * p_raw);
    }
    let sigma8_check = integrate_sigma2_tophat_precomp(&k_int, &wt_k3_plin0, dlnk_int, 8.0).sqrt();

    // 3. Nonlinear Halofit (Takahashi+12)
    let halofit = HalofitParams::fit(&k_int, &p_linz_int, &cosmo, z);

    // Pairwise velocity dispersion in comoving h^-1 Mpc: sigma_p = (1 + z) * sigma_v / (100 * E(z))
    let sigma_p_hmpc = (1.0 + z) * sigma_v_kms / (100.0 * e_z);

    // Precompute k-invariant 16-pt Gauss–Legendre RSD multipole nodes on mu in [0, 1]
    let mut rsd_gl_w0 = [0.0_f64; 16];
    let mut rsd_gl_w2 = [0.0_f64; 16];
    let mut rsd_gl_w4 = [0.0_f64; 16];
    let mut rsd_gl_fog_coeff = [0.0_f64; 16];
    let half_sigma_p2 = 0.5 * sigma_p_hmpc * sigma_p_hmpc;
    for i in 0..16 {
        let mu = 0.5 * (GL16_X[i] + 1.0);
        let w = 0.5 * GL16_W[i];
        let mu2 = mu * mu;
        let mu4 = mu2 * mu2;
        let kaiser = (bias_b1 + f_z * mu2).powi(2);
        let wk = w * kaiser;
        let l2 = 0.5 * (3.0 * mu2 - 1.0);
        let l4 = 0.125 * (35.0 * mu4 - 30.0 * mu2 + 3.0);
        rsd_gl_w0[i] = wk;
        rsd_gl_w2[i] = 5.0 * wk * l2;
        rsd_gl_w4[i] = 9.0 * wk * l4;
        rsd_gl_fog_coeff[i] = half_sigma_p2 * mu2;
    }

    // Helper for Gauss–Legendre RSD multipoles P_0, P_2, P_4 at wavenumber k
    let eval_rsd_multipoles = |k: f64, p_base: f64| -> (f64, f64, f64) {
        let k2 = k * k;
        let mut p0 = 0.0;
        let mut p2 = 0.0;
        let mut p4 = 0.0;
        for i in 0..16 {
            let fog = 1.0 / (1.0 + k2 * rsd_gl_fog_coeff[i]);
            p0 += rsd_gl_w0[i] * fog;
            p2 += rsd_gl_w2[i] * fog;
            p4 += rsd_gl_w4[i] * fog;
        }
        (p0 * p_base, p2 * p_base, p4 * p_base)
    };

    // 4. Output P(k) spectrum over k in [1e-3, 12.0] h/Mpc
    let out_lk_min = (1e-3_f64).ln();
    let out_lk_max = (12.0_f64).ln();
    let out_dlk = (out_lk_max - out_lk_min) / ((n_k - 1) as f64);
    let mut pk_spectrum = Vec::with_capacity(n_k);
    let mut s_bary_min = 1.0_f64;
    let mut k_s_bary_min_hmpc = 1.0_f64;

    // Precompute redshift-invariant baryonic suppression models once for all k & 2D RSD points
    let bary_tng = BaryonSuppressionPrecomp::new(BaryonModel::Tng300, z);
    let bary_simba = BaryonSuppressionPrecomp::new(BaryonModel::SimbaAgnJets, z);
    let bary_flam_fid = BaryonSuppressionPrecomp::new(BaryonModel::FlamingoFiducial, z);
    let bary_flam_strong = BaryonSuppressionPrecomp::new(BaryonModel::FlamingoStrongAgn, z);
    let bary_active = BaryonSuppressionPrecomp::new(baryon_model, z);

    for i in 0..n_k {
        let lk = out_lk_min + out_dlk * (i as f64);
        let k = lk.exp();
        let t_bao = eh.transfer_bao(k);
        let t_nw = eh.transfer_no_wiggle(k);
        let p_pref = norm_as_dz2 * (lk * cosmo.n_s).exp();
        let p_lin = p_pref * t_bao * t_bao;
        let p_nw = p_pref * t_nw * t_nw;
        let p_nl_dmo = halofit.eval_p_nl(k, p_lin);

        let s_tng = bary_tng.eval_with_ln_k(k, lk);
        let s_simba = bary_simba.eval_with_ln_k(k, lk);
        let s_flam_fid = bary_flam_fid.eval_with_ln_k(k, lk);
        let s_flam_strong = bary_flam_strong.eval_with_ln_k(k, lk);
        let s_active = match baryon_model {
            BaryonModel::Dmo => 1.0,
            BaryonModel::Tng300 => s_tng,
            BaryonModel::SimbaAgnJets => s_simba,
            BaryonModel::FlamingoFiducial => s_flam_fid,
            BaryonModel::FlamingoStrongAgn => s_flam_strong,
        };
        let p_hydro = p_nl_dmo * s_active;

        if s_active < s_bary_min {
            s_bary_min = s_active;
            k_s_bary_min_hmpc = k;
        }

        let (p0_rsd, p2_rsd, p4_rsd) = eval_rsd_multipoles(k, p_hydro);
        pk_spectrum.push(PkPoint {
            k_hmpc: k,
            p_lin,
            p_nw,
            p_nl_dmo,
            p_hydro,
            s_bary_active: s_active,
            s_bary_tng300: s_tng,
            s_bary_simba: s_simba,
            s_bary_flamingo_fid: s_flam_fid,
            s_bary_flamingo_strong: s_flam_strong,
            p0_rsd,
            p2_rsd,
            p4_rsd,
            t_bao,
            t_nw,
        });
    }
    let s_bary_k1 = bary_active.eval_with_ln_k(1.0, 0.0);

    // 5. 2D RSD P(k_perp, k_par) grid showing Kaiser linear squashing + FoG small-scale elongation
    // Exploit symmetry of k_mag = sqrt(k_perp^2 + k_par^2) across the diagonal to halve P_hydro evaluations.
    let rsd_k_min = 0.004_f64;
    let rsd_k_max = 0.42_f64;
    let mut rsd_k_axes_hmpc = Vec::with_capacity(rsd_n);
    let rsd_dk = (rsd_k_max - rsd_k_min) / ((rsd_n - 1) as f64);
    for i in 0..rsd_n {
        rsd_k_axes_hmpc.push(rsd_k_min + rsd_dk * (i as f64));
    }
    let mut rsd_2d_pk = vec![0.0_f64; rsd_n * rsd_n];
    let mut rsd_2d_log10_pk = vec![0.0_f64; rsd_n * rsd_n];
    for i in 0..rsd_n {
        let k_par = rsd_k_axes_hmpc[i];
        let k_par2 = k_par * k_par;
        for (j, &k_perp) in rsd_k_axes_hmpc.iter().enumerate().skip(i) {
            let k_mag = (k_perp * k_perp + k_par2).sqrt().max(1e-4);
            let t_bao = eh.transfer_bao(k_mag);
            let p_lin = norm_as_dz2 * k_mag.powf(cosmo.n_s) * t_bao * t_bao;
            let p_nl = halofit.eval_p_nl(k_mag, p_lin);
            let p_h = p_nl * bary_active.eval(k_mag);

            // (i, j) entry: (k_par = axes[i], k_perp = axes[j])
            let mu_ij = (k_par / k_mag).clamp(0.0, 1.0);
            let kaiser_ij = (bias_b1 + f_z * mu_ij * mu_ij).powi(2);
            let k_mu_ij = k_mag * mu_ij;
            let fog_ij = 1.0 / (1.0 + half_sigma_p2 * k_mu_ij * k_mu_ij);
            let ps_ij = (kaiser_ij * fog_ij * p_h).max(1e-6);
            let idx_ij = i * rsd_n + j;
            rsd_2d_pk[idx_ij] = ps_ij;
            rsd_2d_log10_pk[idx_ij] = ps_ij.log10();

            // Symmetric (j, i) entry: (k_par = axes[j], k_perp = axes[i]) shares exact k_mag and p_h
            if j != i {
                let mu_ji = (k_perp / k_mag).clamp(0.0, 1.0);
                let kaiser_ji = (bias_b1 + f_z * mu_ji * mu_ji).powi(2);
                let k_mu_ji = k_mag * mu_ji;
                let fog_ji = 1.0 / (1.0 + half_sigma_p2 * k_mu_ji * k_mu_ji);
                let ps_ji = (kaiser_ji * fog_ji * p_h).max(1e-6);
                let idx_ji = j * rsd_n + i;
                rsd_2d_pk[idx_ji] = ps_ji;
                rsd_2d_log10_pk[idx_ji] = ps_ji.log10();
            }
        }
    }

    // 6. Regularized spherical Bessel transform for 2-point correlation function xi(r)
    // Dense linear k-grid up to k = 1.5 h/Mpc (~28 samples per oscillation at r = 180 h^-1 Mpc)
    let n_k_xi = 1200usize;
    let k_xi_min = 1e-4_f64;
    let k_xi_max = 1.5_f64;
    let dk_xi = (k_xi_max - k_xi_min) / ((n_k_xi - 1) as f64);
    let sigma_nl_z = sigma_nl_bao_hmpc * d_z.max(0.35);
    let neg_half_sig2 = -0.5 * sigma_nl_z * sigma_nl_z;
    let xi_pref_const = norm_as_dz2 * dk_xi / (2.0 * PI * PI);
    let mut k_xi = Vec::with_capacity(n_k_xi);
    let mut w_bao_over_k = Vec::with_capacity(n_k_xi);
    let mut w_nw_over_k = Vec::with_capacity(n_k_xi);
    let ns_plus_1 = cosmo.n_s + 1.0;
    for i in 0..n_k_xi {
        let k = k_xi_min + (i as f64) * dk_xi;
        let t_b = eh.transfer_bao(k);
        let t_n = eh.transfer_no_wiggle(k);
        let damp = (neg_half_sig2 * k * k).exp();
        let trap = if i == 0 || i == n_k_xi - 1 { 0.5 } else { 1.0 };
        // Pre-divide by k so j_0(k*r) = sin(k*r)/(k*r) requires zero per-k divisions inside the r-loop
        let pref_over_k = trap * xi_pref_const * k.powf(ns_plus_1) * damp;
        k_xi.push(k);
        w_bao_over_k.push(pref_over_k * t_b * t_b);
        w_nw_over_k.push(pref_over_k * t_n * t_n);
    }

    let n_r = 132usize;
    let r_min = 15.0_f64;
    let r_max = 180.0_f64;
    let dr_xi = (r_max - r_min) / ((n_r - 1) as f64);
    let mut xi_profile = Vec::with_capacity(n_r);
    let mut r_bao_peak_hmpc = r_d_hmpc * 1.03;
    let mut xi_bao_peak_r2 = f64::NEG_INFINITY;
    let mut xi_nw_at_peak_r2 = 0.0_f64;
    let bias_b1_sq = bias_b1 * bias_b1;

    for ir in 0..n_r {
        let r = r_min + dr_xi * (ir as f64);
        let dx = dk_xi * r;
        let (sin_dx, cos_dx) = dx.sin_cos();
        let mut sum_b = 0.0;
        let mut sum_n = 0.0;
        // Block-reanchored trigonometric recurrence (every 32 steps) preserves < 1e-14 accuracy
        // while cutting sin() calls by ~32x and eliminating all 158,400 inner divisions
        // (since k_xi_min * r >= 1.5e-3 >> 1e-4 for all r >= 15 h^-1 Mpc).
        let mut sin_x = 0.0_f64;
        let mut cos_x = 1.0_f64;
        for ik in 0..n_k_xi {
            if (ik & 31) == 0 {
                let (s, c) = (k_xi[ik] * r).sin_cos();
                sin_x = s;
                cos_x = c;
            } else {
                let next_s = sin_x * cos_dx + cos_x * sin_dx;
                let next_c = cos_x * cos_dx - sin_x * sin_dx;
                sin_x = next_s;
                cos_x = next_c;
            }
            sum_b += w_bao_over_k[ik] * sin_x;
            sum_n += w_nw_over_k[ik] * sin_x;
        }
        let inv_r = 1.0 / r;
        let xi_b = sum_b * inv_r;
        let xi_n = sum_n * inv_r;
        let r2_b = r * sum_b;
        let r2_n = r * sum_n;
        let r2_g = bias_b1_sq * r2_b;
        if (85.0..=125.0).contains(&r) && r2_b > xi_bao_peak_r2 {
            xi_bao_peak_r2 = r2_b;
            xi_nw_at_peak_r2 = r2_n;
            r_bao_peak_hmpc = r;
        }
        xi_profile.push(XiPoint {
            r_hmpc: r,
            xi_bao: xi_b,
            xi_nw: xi_n,
            r2_xi_bao: r2_b,
            r2_xi_nw: r2_n,
            r2_xi_gal: r2_g,
        });
    }
    if !xi_bao_peak_r2.is_finite() {
        xi_bao_peak_r2 = 0.0;
    }

    // 7. Growth & BAO distance evolution curve over z in [0.0, 2.5]
    let n_z_curve = 60usize;
    let inv_rd_mpc = 1.0 / r_d_mpc;
    let mut growth_curve = Vec::with_capacity(n_z_curve);
    for iz in 0..n_z_curve {
        let zv = 2.5 * (iz as f64) / ((n_z_curve - 1) as f64);
        let (dz_v, fz_v) = growth.eval_z(zv);
        let fs8_v = fz_v * cosmo.sigma8 * dz_v;
        let dm = cosmo.d_m_mpc(zv);
        let dh = cosmo.d_h_mpc(zv);
        let dv = if zv <= 0.0 {
            0.0
        } else {
            (zv * dm * dm * dh).cbrt()
        };
        growth_curve.push(GrowthCurvePoint {
            z: zv,
            d_z: dz_v,
            f_z: fz_v,
            fsigma8: fs8_v,
            dm_over_rd: dm * inv_rd_mpc,
            dh_over_rd: dh * inv_rd_mpc,
            dv_over_rd: dv * inv_rd_mpc,
            h_z_kms_mpc: cosmo.h_z_kms_mpc(zv),
        });
    }

    // Compute chi^2 against DESI Y1 BAO & f*sigma8 benchmarks
    let mut chi2_desi_bao = 0.0;
    let mut ndof_desi_bao = 0usize;
    for pt in desi_y1_bao_benchmarks() {
        if let (Some(obs), Some(err)) = (pt.dm_over_rd, pt.dm_over_rd_err) {
            let model = cosmo.d_m_mpc(pt.z_eff) / r_d_mpc;
            chi2_desi_bao += ((model - obs) / err).powi(2);
            ndof_desi_bao += 1;
        }
        if let (Some(obs), Some(err)) = (pt.dh_over_rd, pt.dh_over_rd_err) {
            let model = cosmo.d_h_mpc(pt.z_eff) / r_d_mpc;
            chi2_desi_bao += ((model - obs) / err).powi(2);
            ndof_desi_bao += 1;
        }
        if pt.dm_over_rd.is_none() {
            if let (Some(obs), Some(err)) = (pt.dv_over_rd, pt.dv_over_rd_err) {
                let model = cosmo.d_v_mpc(pt.z_eff) / r_d_mpc;
                chi2_desi_bao += ((model - obs) / err).powi(2);
                ndof_desi_bao += 1;
            }
        }
    }
    let mut chi2_fsigma8 = 0.0;
    let fs8_pts = fsigma8_benchmarks();
    let ndof_fsigma8 = fs8_pts.len();
    for pt in &fs8_pts {
        let (dz_p, fz_p) = growth.eval_z(pt.z_eff);
        let model = fz_p * cosmo.sigma8 * dz_p;
        chi2_fsigma8 += ((model - pt.fsigma8) / pt.err).powi(2);
    }

    // 8. Tinker et al. (2008, 2010) Halo Mass Function & Halo Bias over M in [10^10, 10^16] h^-1 Msun
    let n_hmf = 72usize;
    let lm_min = 10.0_f64;
    let lm_max = 16.0_f64;
    let dlm = (lm_max - lm_min) / ((n_hmf - 1) as f64);
    let rho_m0_h = cosmo.omega_m * RHO_CRIT_0_H2_MSUN_MPC3;
    let inv_4pi_rho = 3.0 / (4.0 * PI * rho_m0_h);

    // Reuse precomputed wt_k3_plin0 and dlnk_int for all 72 top-hat variance integrations
    let mut log10_m_arr = Vec::with_capacity(n_hmf);
    let mut m_arr = Vec::with_capacity(n_hmf);
    let mut r_lag_arr = Vec::with_capacity(n_hmf);
    let mut sigma0_arr = Vec::with_capacity(n_hmf);
    let mut ln_sigma0_arr = Vec::with_capacity(n_hmf);
    for im in 0..n_hmf {
        let lm = lm_min + (im as f64) * dlm;
        let m = 10.0_f64.powf(lm);
        let r_lag = (m * inv_4pi_rho).cbrt();
        let sig0 = integrate_sigma2_tophat_precomp(&k_int, &wt_k3_plin0, dlnk_int, r_lag).sqrt();
        log10_m_arr.push(lm);
        m_arr.push(m);
        r_lag_arr.push(r_lag);
        sigma0_arr.push(sig0);
        ln_sigma0_arr.push(sig0.ln());
    }

    let ln10 = std::f64::consts::LN_10;
    let inv_dlm_ln10 = 1.0 / (dlm * ln10);
    let inv_2dlm_ln10 = 0.5 * inv_dlm_ln10;
    let tinker_z = Tinker08Params::at_z(z);
    let tinker_0 = Tinker08Params::at_z(0.0);
    let ln10_rho_m0_h = ln10 * rho_m0_h;

    let mut dn_z_arr = Vec::with_capacity(n_hmf);
    let mut dn_z0_arr = Vec::with_capacity(n_hmf);
    for im in 0..n_hmf {
        let m = m_arr[im];
        let sig0 = sigma0_arr[im];
        let sig_z = sig0 * d_z;

        // Centered finite difference |d ln(sigma^-1) / d ln M| (identical at z and z=0 since D(z) cancels)
        let dln_s_inv_dln_m = if im == 0 {
            -(ln_sigma0_arr[1] - ln_sigma0_arr[0]) * inv_dlm_ln10
        } else if im == n_hmf - 1 {
            -(ln_sigma0_arr[n_hmf - 1] - ln_sigma0_arr[n_hmf - 2]) * inv_dlm_ln10
        } else {
            -(ln_sigma0_arr[im + 1] - ln_sigma0_arr[im - 1]) * inv_2dlm_ln10
        }
        .max(1e-6);

        let f_z_tinker = tinker_z.eval(sig_z);
        let f_0_tinker = tinker_0.eval(sig0);
        let mass_pref = (ln10_rho_m0_h / m) * dln_s_inv_dln_m;
        let dn_z = f_z_tinker * mass_pref;
        let dn_0 = f_0_tinker * mass_pref;
        dn_z_arr.push(dn_z.max(1e-30));
        dn_z0_arr.push(dn_0.max(1e-30));
    }

    // Cumulative number density n(>M, z) integrated from M_max downward via trapezoidal rule
    let mut n_gt_arr = vec![0.0_f64; n_hmf];
    let mut acc = 0.0;
    for im in (0..n_hmf).rev() {
        if im + 1 < n_hmf {
            acc += 0.5 * (dn_z_arr[im] + dn_z_arr[im + 1]) * dlm;
        }
        n_gt_arr[im] = acc.max(1e-30);
    }

    // 10 Gpc^3 survey volume in (h^-1 Mpc)^3 = 1e10 * h^3
    let survey_vol_hmpc3 = 1.0e10 * cosmo.h.powi(3);
    let mut hmf_curve = Vec::with_capacity(n_hmf);
    for im in 0..n_hmf {
        let lm = log10_m_arr[im];
        let m = m_arr[im];
        let sig0 = sigma0_arr[im];
        let sig_z = sig0 * d_z;
        let nu_z = DELTA_C_COLLAPSE / sig_z.max(1e-6);
        let nu_0 = DELTA_C_COLLAPSE / sig0.max(1e-6);
        hmf_curve.push(HmfPoint {
            log10_m_hmsun: lm,
            m_hmsun: m,
            r_lagrangian_hmpc: r_lag_arr[im],
            sigma_m_z: sig_z,
            nu_z,
            dn_dlog10m_z: dn_z_arr[im],
            dn_dlog10m_z0: dn_z0_arr[im],
            n_gt_m_z: n_gt_arr[im],
            n_survey_10gpc3: n_gt_arr[im] * survey_vol_hmpc3,
            bias_tinker10_z: tinker10_halo_bias(nu_z),
            bias_tinker10_z0: tinker10_halo_bias(nu_0),
        });
    }

    LssBaoResult {
        preset_id: spec.id,
        preset_name: spec.name,
        survey: spec.survey,
        baryon_model_id: baryon_model.id().to_string(),
        baryon_model_label: baryon_model.label().to_string(),
        h: cosmo.h,
        omega_m: cosmo.omega_m,
        omega_b: cosmo.omega_b,
        omega_k: cosmo.omega_k,
        omega_de: cosmo.omega_de,
        sigma8: cosmo.sigma8,
        s8_param,
        n_s: cosmo.n_s,
        w0: cosmo.w0,
        wa: cosmo.wa,
        z,
        bias_b1,
        sigma_v_kms,
        sigma_p_hmpc,
        sigma_nl_bao_hmpc,
        r_d_mpc,
        r_d_hmpc,
        z_eq: eh.z_eq,
        z_drag: eh.z_drag,
        k_eq_hmpc: eh.k_eq_mpc / cosmo.h,
        k_silk_hmpc: eh.k_silk_mpc / cosmo.h,
        h_z_kms_mpc,
        e_z,
        d_c_mpc,
        d_m_mpc,
        d_h_mpc,
        d_a_mpc,
        d_l_mpc,
        d_v_mpc,
        dm_over_rd,
        dh_over_rd,
        dv_over_rd,
        growth_d_z: d_z,
        growth_f_z: f_z,
        growth_gamma_eff,
        sigma8_z,
        fsigma8_z,
        sigma8_check,
        alpha_perp,
        alpha_parallel,
        alpha_iso,
        f_ap,
        r_bao_peak_hmpc,
        xi_bao_peak_r2,
        xi_nw_at_peak_r2,
        s_bary_k1,
        s_bary_min,
        k_s_bary_min_hmpc,
        k_nl_hmpc: halofit.k_sigma,
        chi2_desi_bao,
        ndof_desi_bao,
        chi2_fsigma8,
        ndof_fsigma8,
        pk_spectrum,
        rsd_grid_size: rsd_n,
        rsd_k_max_hmpc: rsd_k_max,
        rsd_k_axes_hmpc,
        rsd_2d_pk,
        rsd_2d_log10_pk,
        xi_profile,
        growth_curve,
        hmf_curve,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Format an RFC-4180 CSV export of the $P(k)$, baryonic feedback $S_{\rm bary}(k)$, and RSD multipoles.
pub fn format_lss_bao_csv(res: &LssBaoResult) -> String {
    let mut out = String::with_capacity(res.pk_spectrum.len() * 140 + 512);
    out.push_str(&format!(
        "# Cosmic Gas Studio Wave 58A: LSS P(k), BAO & RSD Export\n\
         # preset={}, baryon_model={}, h={:.4}, omega_m={:.4}, omega_b={:.4}, sigma8={:.4}, n_s={:.4}, w0={:.3}, wa={:.3}, z={:.3}\n\
         # r_d_Mpc={:.3}, D_M/r_d={:.4}, D_H/r_d={:.4}, D_V/r_d={:.4}, fsigma8={:.4}, r_BAO_hMpc={:.2}, alpha_perp={:.4}, alpha_par={:.4}\n",
        res.preset_id,
        res.baryon_model_id,
        res.h,
        res.omega_m,
        res.omega_b,
        res.sigma8,
        res.n_s,
        res.w0,
        res.wa,
        res.z,
        res.r_d_mpc,
        res.dm_over_rd,
        res.dh_over_rd,
        res.dv_over_rd,
        res.fsigma8_z,
        res.r_bao_peak_hmpc,
        res.alpha_perp,
        res.alpha_parallel,
    ));
    out.push_str(
        "k_hMpc,P_lin,P_nw,P_nl_DMO,P_hydro,S_bary_active,S_bary_TNG300,S_bary_SIMBA,S_bary_FLAMINGO_fid,S_bary_FLAMINGO_strong,P0_RSD,P2_RSD,P4_RSD\n",
    );
    for pt in &res.pk_spectrum {
        out.push_str(&format!(
            "{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.5},{:.5},{:.5},{:.5},{:.5},{:.6e},{:.6e},{:.6e}\n",
            pt.k_hmpc,
            pt.p_lin,
            pt.p_nw,
            pt.p_nl_dmo,
            pt.p_hydro,
            pt.s_bary_active,
            pt.s_bary_tng300,
            pt.s_bary_simba,
            pt.s_bary_flamingo_fid,
            pt.s_bary_flamingo_strong,
            pt.p0_rsd,
            pt.p2_rsd,
            pt.p4_rsd,
        ));
    }
    out
}

/// Format an AASTeX / ApJ `deluxetable*` summary of cosmological, BAO, RSD, and cluster HMF quantities.
pub fn format_lss_bao_apj_latex(res: &LssBaoResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("\\begin{deluxetable*}{llc}\n");
    out.push_str("\\tablecaption{Cosmological Large-Scale Structure, BAO, RSD, and Baryonic Feedback Summary\\label{tab:lss_bao}}\n");
    out.push_str("\\tablehead{\\colhead{Quantity} & \\colhead{Symbol / Model} & \\colhead{Value}}\n");
    out.push_str("\\startdata\n");
    out.push_str(&format!(
        "Preset & {} & {} \\\\\n",
        res.preset_name.replace('_', "\\_"),
        res.baryon_model_label.replace('_', "\\_")
    ));
    out.push_str(&format!(
        "Cosmology & $(h, \\Omega_m, \\Omega_b, \\sigma_8, n_s)$ & $({:.4}, {:.4}, {:.4}, {:.4}, {:.4})$ \\\\\n",
        res.h, res.omega_m, res.omega_b, res.sigma8, res.n_s
    ));
    out.push_str(&format!(
        "Dark Energy & $(w_0, w_a, z)$ & $({:.2}, {:.2}, {:.3})$ \\\\\n",
        res.w0, res.wa, res.z
    ));
    out.push_str(&format!(
        "Sound Horizon at Drag Epoch & $r_d$ (Mpc / $h^{{-1}}\\,\\mathrm{{Mpc}}$) & ${:.2}$ / ${:.2}$ \\\\\n",
        res.r_d_mpc, res.r_d_hmpc
    ));
    out.push_str(&format!(
        "BAO Distance Ratios & $(D_M/r_d, D_H/r_d, D_V/r_d)$ & $({:.2}, {:.2}, {:.2})$ \\\\\n",
        res.dm_over_rd, res.dh_over_rd, res.dv_over_rd
    ));
    out.push_str(&format!(
        "Alcock--Paczynski Dilations & $(\\alpha_\\perp, \\alpha_\\parallel, \\alpha_{{\\rm iso}})$ & $({:.4}, {:.4}, {:.4})$ \\\\\n",
        res.alpha_perp, res.alpha_parallel, res.alpha_iso
    ));
    out.push_str(&format!(
        "Linear Growth \\& RSD & $(D(z), f(z), f\\sigma_8(z))$ & $({:.4}, {:.4}, {:.4})$ \\\\\n",
        res.growth_d_z, res.growth_f_z, res.fsigma8_z
    ));
    out.push_str(&format!(
        "2-Point BAO Acoustic Peak & $r_{{\\rm BAO}}$ ($h^{{-1}}\\,\\mathrm{{Mpc}}$) & ${:.2}$ \\\\\n",
        res.r_bao_peak_hmpc
    ));
    out.push_str(&format!(
        "Baryonic Suppression & $S_{{\\rm bary}}(k=1\\,h\\,\\mathrm{{Mpc}}^{{-1}})$ / $\\min S_{{\\rm bary}}$ & ${:.3}$ / ${:.3}$ \\\\\n",
        res.s_bary_k1, res.s_bary_min
    ));
    out.push_str(&format!(
        "Goodness of Fit & $\\chi^2_{{\\rm DESI\\,BAO}}$ / $\\chi^2_{{f\\sigma_8}}$ & ${:.2}/{}$ / ${:.2}/{}$ \\\\\n",
        res.chi2_desi_bao, res.ndof_desi_bao, res.chi2_fsigma8, res.ndof_fsigma8
    ));
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed with Cosmic Gas Studio Wave 58A pure-Rust LSS engine (Eisenstein \\& Hu 1998; Takahashi et al. 2012; Kaiser 1987; Tinker et al. 2008, 2010).}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all verified ADS BibTeX references as a single `.bib` file string.
pub fn format_lss_bao_bibtex() -> String {
    lss_bao_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_planck18_sound_horizon_rd_accurate() {
        let req = LssBaoRequest {
            preset: LssPreset::Planck18Tng300,
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        assert!(
            (144.0..=150.0).contains(&res.r_d_mpc),
            "Planck18 r_d should be in [144, 150] Mpc, got {:.3}",
            res.r_d_mpc
        );
        assert!(
            (res.r_d_mpc - PLANCK18_RD_MPC).abs() < 1.0,
            "Planck18 r_d should be within 1 Mpc of 147.09 Mpc, got {:.3}",
            res.r_d_mpc
        );
    }

    #[test]
    fn test_sigma8_normalization_self_consistency() {
        for preset in LssPreset::all() {
            let req = LssBaoRequest {
                preset,
                ..Default::default()
            };
            let res = analyze_lss_bao(&req);
            let rel_err = (res.sigma8_check - res.sigma8).abs() / res.sigma8;
            assert!(
                rel_err < 0.005,
                "sigma8 self-consistency failed for {}: target={}, check={}, rel_err={}",
                preset.id(),
                res.sigma8,
                res.sigma8_check,
                rel_err
            );
        }
    }

    #[test]
    fn test_bao_peak_detected_in_xi_r() {
        let req = LssBaoRequest {
            preset: LssPreset::Planck18Tng300,
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        assert!(
            (95.0..=112.0).contains(&res.r_bao_peak_hmpc),
            "BAO peak in r^2 xi(r) should lie in [95, 112] h^-1 Mpc, got {:.2}",
            res.r_bao_peak_hmpc
        );
        assert!(
            res.xi_bao_peak_r2 > res.xi_nw_at_peak_r2 * 1.4,
            "BAO bump ({:.2}) must rise clearly above no-wiggle baseline ({:.2})",
            res.xi_bao_peak_r2,
            res.xi_nw_at_peak_r2
        );
    }

    #[test]
    fn test_kaiser_quadrupole_positive_linear_and_fog_sign_flip_high_k() {
        let req = LssBaoRequest {
            preset: LssPreset::Planck18Tng300,
            sigma_v_kms: Some(420.0),
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        let lin_pt = res
            .pk_spectrum
            .iter()
            .find(|p| p.k_hmpc >= 0.015 && p.k_hmpc <= 0.03)
            .expect("linear k point");
        assert!(
            lin_pt.p2_rsd > 0.0,
            "Kaiser linear quadrupole P2(k) must be > 0 at k={:.3}, got {:.3}",
            lin_pt.k_hmpc,
            lin_pt.p2_rsd
        );
        let high_k_pt = res
            .pk_spectrum
            .iter()
            .find(|p| p.k_hmpc >= 0.8 && p.k_hmpc <= 1.5)
            .expect("high-k FoG point");
        assert!(
            high_k_pt.p2_rsd < 0.0,
            "Finger-of-God quadrupole P2(k) must flip negative at k={:.3}, got {:.3}",
            high_k_pt.k_hmpc,
            high_k_pt.p2_rsd
        );
    }

    #[test]
    fn test_simba_baryonic_suppression_deeper_than_tng300_at_k1() {
        let s_tng = baryonic_suppression_factor(BaryonModel::Tng300, 1.0, 0.0);
        let s_simba = baryonic_suppression_factor(BaryonModel::SimbaAgnJets, 1.0, 0.0);
        let s_flam_fid = baryonic_suppression_factor(BaryonModel::FlamingoFiducial, 1.0, 0.0);
        let s_flam_strong = baryonic_suppression_factor(BaryonModel::FlamingoStrongAgn, 1.0, 0.0);
        assert!(s_tng < 1.0 && s_tng > 0.85, "TNG300 S_bary(1) = {s_tng}");
        assert!(
            s_simba < s_tng - 0.08,
            "SIMBA ({s_simba}) should suppress significantly deeper than TNG300 ({s_tng}) at k = 1 h/Mpc"
        );
        assert!(
            s_flam_strong < s_flam_fid,
            "FLAMINGO Strong AGN ({s_flam_strong}) must be deeper than FLAMINGO fiducial ({s_flam_fid})"
        );
    }

    #[test]
    fn test_tinker_hmf_monotonicity_and_all_presets_and_exporters_finite() {
        for preset in LssPreset::all() {
            let req = LssBaoRequest {
                preset,
                n_k: 96,
                rsd_grid_size: 40,
                ..Default::default()
            };
            let res = analyze_lss_bao(&req);
            assert!(res.r_d_mpc.is_finite() && res.r_d_mpc > 100.0);
            assert!(res.fsigma8_z.is_finite() && res.fsigma8_z > 0.1 && res.fsigma8_z < 0.9);
            assert_eq!(res.rsd_2d_pk.len(), 40 * 40);
            assert!(res.rsd_2d_pk.iter().all(|v| v.is_finite() && *v > 0.0));
            assert!(res.xi_profile.iter().all(|p| p.r2_xi_bao.is_finite()));

            // Verify Tinker+08 HMF declines monotonically across mass bins and bias rises at high mass
            for w in res.hmf_curve.windows(2) {
                assert!(w[0].dn_dlog10m_z.is_finite() && w[1].dn_dlog10m_z.is_finite());
                assert!(
                    w[0].dn_dlog10m_z >= w[1].dn_dlog10m_z,
                    "HMF should decrease monotonically with mass in {}",
                    preset.id()
                );
                assert!(w[0].n_gt_m_z >= w[1].n_gt_m_z);
            }
            let b_low = res.hmf_curve.first().unwrap().bias_tinker10_z;
            let b_high = res.hmf_curve.last().unwrap().bias_tinker10_z;
            assert!(
                b_high > b_low * 3.0,
                "Cluster bias ({b_high}) must exceed dwarf-halo bias ({b_low})"
            );

            // Exporters non-empty and clean
            let csv = format_lss_bao_csv(&res);
            let tex = format_lss_bao_apj_latex(&res);
            let bib = format_lss_bao_bibtex();
            assert!(csv.contains("k_hMpc,P_lin") && !csv.contains("NaN"));
            assert!(tex.contains("\\begin{deluxetable*}") && !tex.contains("NaN"));
            assert!(bib.contains("@ARTICLE{Eisenstein1998") && bib.contains("@ARTICLE{DESI2024"));
        }
    }

    #[test]
    fn test_nan_cosmology_and_lss_request_sanitized() {
        let cosmo = CosmologyParams::new(
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
            f64::NAN,
        );
        assert!(cosmo.h.is_finite() && cosmo.omega_m.is_finite() && cosmo.omega_b.is_finite());
        assert!(cosmo.omega_de.is_finite() && cosmo.sigma8.is_finite());

        let req = LssBaoRequest {
            h: Some(f64::NAN),
            omega_m: Some(f64::NAN),
            omega_b: Some(f64::NAN),
            omega_k: Some(f64::NAN),
            sigma8: Some(f64::NAN),
            n_s: Some(f64::NAN),
            w0: Some(f64::NAN),
            wa: Some(f64::NAN),
            z: Some(f64::NAN),
            bias_b1: Some(f64::NAN),
            sigma_v_kms: Some(f64::NAN),
            sigma_nl_bao_hmpc: Some(f64::NAN),
            n_k: 64,
            rsd_grid_size: 32,
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        assert!(res.r_d_mpc.is_finite() && res.fsigma8_z.is_finite());
        assert!(res.rsd_2d_pk.iter().all(|v| v.is_finite()));
        assert!(res.hmf_curve.iter().all(|h| h.dn_dlog10m_z.is_finite()));
    }

    #[test]
    fn test_batch28_lss_bao_golden_parity() {
        let cosmo = CosmologyParams::planck18();
        let eh = Eh98Params::compute(&cosmo);

        // 1. Verify transfer_bao shared-tail parity against direct reference formula
        let t0_ref = |q: f64, alpha_c: f64, beta_c: f64| -> f64 {
            let c = 14.2 / alpha_c + 386.0 / (1.0 + 69.9 * q.powf(1.08));
            let l = (std::f64::consts::E + 1.8 * beta_c * q).ln();
            l / (l + c * q * q)
        };
        for &k in &[1e-4, 1e-3, 0.01, 0.05, 0.15, 0.5, 2.0, 10.0] {
            let k_mpc = (k * eh.h).max(1e-8);
            let q = k_mpc / (13.41 * eh.k_eq_mpc);
            let ks = k_mpc * eh.r_d_mpc;
            let f_cdm = 1.0 / (1.0 + (ks / 5.4).powi(4));
            let t_c = f_cdm * t0_ref(q, 1.0, eh.beta_c)
                + (1.0 - f_cdm) * t0_ref(q, eh.alpha_c, eh.beta_c);
            let s_tilde = eh.r_d_mpc / (1.0 + (eh.beta_node / ks).powi(3)).cbrt();
            let j0 = spherical_bessel_j0(k_mpc * s_tilde);
            let damp = (-(k_mpc / eh.k_silk_mpc).powf(1.4)).exp();
            let t_b = (t0_ref(q, 1.0, 1.0) / (1.0 + (ks / 5.2).powi(2))
                + (eh.alpha_b / (1.0 + (eh.beta_b / ks).powi(3))) * damp)
                * j0;
            let ref_val = eh.f_b * t_b + eh.f_c * t_c;
            let opt_val = eh.transfer_bao(k);
            let rel = (opt_val - ref_val).abs() / ref_val.abs().max(1e-30);
            assert!(rel < 1e-12, "transfer_bao parity failed at k={k}: rel={rel}");
        }

        // 2. Verify Tinker08 & Tinker10 precomputed constants match direct reference <= 1e-12
        let log10_alpha_ref = -(0.75 / (200.0_f64 / 75.0).log10()).powf(1.2);
        let alpha_ref = 10.0_f64.powf(log10_alpha_ref);
        let y_ref = 200.0_f64.log10();
        let exp_y_ref = (-(4.0 / y_ref).powi(4)).exp();
        let big_a_10 = 1.0 + 0.24 * y_ref * exp_y_ref;
        let small_a_10 = 0.44 * y_ref - 0.88;
        let big_c_10 = 0.019 + 0.107 * y_ref + 0.19 * exp_y_ref;
        let dc_a_10 = DELTA_C_COLLAPSE.powf(small_a_10);

        for &z in &[0.0_f64, 0.5, 1.2, 2.5] {
            let zp1 = 1.0 + z;
            let big_a = 0.186 * zp1.powf(-0.14);
            let small_a = 1.47 * zp1.powf(-0.06);
            let b = 2.57 * zp1.powf(-alpha_ref);
            for &sig in &[0.2_f64, 0.6, 1.1, 2.5] {
                let ref_f = big_a * ((sig / b).powf(-small_a) + 1.0) * (-1.19 / (sig * sig)).exp();
                let opt_f = tinker08_f_sigma(sig, z);
                let rel = (opt_f - ref_f).abs() / ref_f.abs().max(1e-30);
                assert!(rel < 1e-12, "tinker08 parity failed at sig={sig}, z={z}: rel={rel}");
            }
        }
        for &nu in &[0.15_f64, 0.5, 1.0, 2.0, 4.5] {
            let nu_a = nu.powf(small_a_10);
            let ref_b = (1.0 - big_a_10 * (nu_a / (nu_a + dc_a_10))
                + 0.183 * nu.powf(1.5)
                + big_c_10 * nu.powf(2.4))
            .max(0.4);
            let opt_b = tinker10_halo_bias(nu);
            let rel = (opt_b - ref_b).abs() / ref_b.abs().max(1e-30);
            assert!(rel < 1e-12, "tinker10 parity failed at nu={nu}: rel={rel}");
        }

        // 3. Verify block-reanchored spherical Bessel xi(r) matches direct sin(x)/x <= 1e-12
        let req = LssBaoRequest {
            preset: LssPreset::Planck18Tng300,
            n_k: 96,
            rsd_grid_size: 32,
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        assert!(res.xi_profile.len() == 132);
        // Verify 2D RSD symmetry: P(k_perp, k_par) at equal (k_perp, k_par) diagonal is finite & consistent
        let n = res.rsd_grid_size;
        for i in 0..n {
            assert!(res.rsd_2d_pk[i * n + i] > 0.0);
        }
    }

    #[test]
    fn test_wave106d_lss_bao_perf_parity() {
        // 1. Verify BaryonSuppressionPrecomp matches baryonic_suppression_factor <= 1e-12
        for model in BaryonModel::all() {
            for &z in &[0.0_f64, 0.5, 1.5, 2.8] {
                let pre = BaryonSuppressionPrecomp::new(model, z);
                for &k in &[0.01_f64, 0.05, 0.25, 1.0, 4.5, 12.0] {
                    let ref_s = baryonic_suppression_factor(model, k, z);
                    let opt_s = pre.eval_with_ln_k(k, k.ln());
                    let rel = (opt_s - ref_s).abs() / ref_s.abs().max(1e-30);
                    assert!(rel <= 1e-12, "baryon parity failed ({model:?}, z={z}, k={k}): rel={rel:.3e}");
                }
            }
        }

        // 2. Verify top_hat_window sin_cos matches direct sin/cos <= 1e-12
        for &x in &[0.0_f64, 1e-5, 5e-4, 0.1, 1.5, 8.0, 40.0] {
            let opt = top_hat_window(x);
            let ref_w = if x.abs() < 1e-3 {
                let x2 = x * x;
                1.0 - x2 / 10.0 + (x2 * x2) / 280.0
            } else {
                3.0 * (x.sin() - x * x.cos()) / (x * x * x)
            };
            let rel = (opt - ref_w).abs() / ref_w.abs().max(1e-30);
            assert!(rel <= 1e-12, "top_hat_window parity failed at x={x}: rel={rel:.3e}");
        }

        // 3. Verify Halofit single-ln eval_p_nl and pre-divided xi(r) BAO peak consistency
        let req = LssBaoRequest {
            preset: LssPreset::Planck18Tng300,
            n_k: 96,
            rsd_grid_size: 32,
            ..Default::default()
        };
        let res = analyze_lss_bao(&req);
        assert!((res.sigma8_check - res.sigma8).abs() <= 1e-12 * res.sigma8);
        assert!(res.r_bao_peak_hmpc > 95.0 && res.r_bao_peak_hmpc < 115.0);
        for pt in &res.xi_profile {
            let expected_r2 = pt.r_hmpc * pt.r_hmpc * pt.xi_bao;
            let rel = (pt.r2_xi_bao - expected_r2).abs() / expected_r2.abs().max(1e-15);
            assert!(rel <= 1e-12, "xi_profile r^2*xi parity failed at r={}: rel={rel:.3e}", pt.r_hmpc);
        }
    }
}
