//! Wave 52A: AGN Accretion Disk, Clumpy Dusty Torus IR SED, Broad-Line Reverberation
//! Mapping & SMBH-Host Scaling Observatory (`agn_smbh`).
//!
//! Pure-Rust, zero-external-C-dependency astrophysics engine linking sub-parsec relativistic
//! accretion physics to kpc-scale galaxy and CGM/ICM feedback:
//! 1. Exact Bardeen, Press & Teukolsky (1972) / Novikov-Thorne (1973) spin-dependent ISCO
//!    $r_{\rm ISCO}(a_*)$ and radiative efficiency $\eta(a_*)$ from Schwarzschild ($0.0572$)
//!    to maximal prograde Kerr ($0.4226$), plus Eddington luminosity
//!    $L_{\rm Edd} = 1.26 \times 10^{38} (M_{\rm BH}/M_\odot)\,\mathrm{erg\,s^{-1}}$.
//! 2. Multi-wavelength broadband AGN SED ($\nu L_\nu$) spanning radio ($1\,\mathrm{GHz}$),
//!    ALMA sub-mm, JWST MIRI/NIRCam clumpy dusty torus IR bump (with $9.7/18\,\mu\mathrm{m}$
//!    silicate emission/absorption & inclination-dependent Type 1/Type 2 obscuration),
//!    Shakura-Sunyaev (1973) multi-temperature thin disk Big Blue Bump, and Lusso & Risaliti
//!    (2016) $\alpha_{\rm OX}$ X-ray corona ($2\text{–}10\,\mathrm{keV}$ to $100\,\mathrm{keV}$).
//! 3. Deterministic Damped Random Walk (DRW, Ornstein-Uhlenbeck) continuum simulator convolved
//!    with geometric BLR transfer functions $\Psi(\tau)$ (`ThinShell`, `KeplerianDisk`,
//!    `BiconicalOutflow`), Peterson+98 Interpolated Cross-Correlation Function $\mathrm{ICCF}(\tau)$,
//!    centroid lag recovery $\tau_{\rm cent}$, FR/RSS uncertainty estimation, virial SMBH mass
//!    $M_{\rm BH} = f c \tau_{\rm BLR} \Delta V^2 / G$, and Bentz+13 $R_{\rm BLR}\text{--}L_{5100}$
//!    relation.
//! 4. SMBH-host scaling relations ($M_{\rm BH}\text{--}\sigma_*$ Kormendy & Ho 2013,
//!    $M_{\rm BH}\text{--}M_\star$ Reines & Volonteri 2015 + JWST High-$z$ Overmassive BHs /
//!    Little Red Dots), Bondi-Hoyle accretion rate $\dot{M}_{\rm Bondi}$, Weinberger+17
//!    quasar vs kinetic-jet mode switch, $P_{\rm jet}$ vs $L_{\rm cool}$, and $E_{\rm AGN}/E_{\rm bind}$
//!    quenching balance, plus CSV & ApJ `deluxetable*` LaTeX exporters.

use crate::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS)
// ---------------------------------------------------------------------------

pub const G_CGS: f64 = 6.674_30e-8; // cm^3 g^-1 s^-2
pub const C_CGS: f64 = 2.997_924_58e10; // cm s^-1
pub const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
pub const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg K^-1
pub const SIGMA_SB_CGS: f64 = 5.670_374_419e-5; // erg cm^-2 s^-1 K^-4
pub const M_PROTON_G: f64 = 1.672_621_92e-24; // g
pub const M_SUN_G: f64 = 1.988_47e33; // g
pub const YR_S: f64 = 3.155_76e7; // s
pub const DAY_S: f64 = 86_400.0; // s
pub const PC_CM: f64 = 3.085_677_581e18; // cm
pub const KPC_CM: f64 = 3.085_677_581e21; // cm
pub const KEV_HZ: f64 = 2.417_989_242e17; // Hz per keV
pub const EV_ERG: f64 = 1.602_176_634e-12; // erg per eV
/// Exact pure-hydrogen Eddington luminosity per solar mass [erg s^-1 Msun^-1]:
/// $4 \pi G M_\odot m_p c / \sigma_T \approx 1.257104 \times 10^{38}\,\mathrm{erg\,s^{-1}\,M_\odot^{-1}}$.
pub const L_EDD_PER_MSUN_CGS: f64 = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS;

// ---------------------------------------------------------------------------
// Exact Relativistic Accretion & Eddington Physics
// ---------------------------------------------------------------------------

/// Exact Eddington luminosity $L_{\rm Edd} = 1.26 \times 10^{38} (M_{\rm BH}/M_\odot)\,\mathrm{erg\,s^{-1}}$.
#[inline]
pub fn eddington_luminosity_erg_s(m_bh_msun: f64) -> f64 {
    L_EDD_PER_MSUN_CGS * m_bh_msun.max(1.0)
}

/// Gravitational radius $r_g = G M_{\rm BH} / c^2$ in cm.
#[inline]
pub fn gravitational_radius_cm(m_bh_msun: f64) -> f64 {
    (G_CGS * m_bh_msun.max(1.0) * M_SUN_G) / (C_CGS * C_CGS)
}

/// Exact Bardeen, Press & Teukolsky (1972) spin-dependent Innermost Stable Circular Orbit
/// $r_{\rm ISCO}(a_*)$ in units of $r_g = G M_{\rm BH} / c^2$ for dimensionless Kerr spin
/// $a_* \in [-1, 1]$.
///
/// - $a_* = 0$ (Schwarzschild): $r_{\rm ISCO} = 6.0$
/// - $a_* = +0.998$ (Thorne 1974): $r_{\rm ISCO} \approx 1.237$
/// - $a_* = +1.0$ (maximal prograde Kerr): $r_{\rm ISCO} = 1.0$
/// - $a_* = -1.0$ (maximal retrograde Kerr): $r_{\rm ISCO} = 9.0$
#[inline]
pub fn kerr_r_isco_rg(spin_a: f64) -> f64 {
    let a = spin_a.clamp(-1.0, 1.0);
    let one_minus_a2 = (1.0 - a * a).max(0.0);
    let z1 = 1.0 + one_minus_a2.cbrt() * ((1.0 + a).cbrt() + (1.0 - a).cbrt());
    let z2 = (3.0 * a * a + z1 * z1).sqrt();
    let rad = ((3.0 - z1) * (3.0 + z1 + 2.0 * z2)).max(0.0).sqrt();
    if a >= 0.0 {
        (3.0 + z2 - rad).max(1.0)
    } else {
        (3.0 + z2 + rad).min(9.0)
    }
}

/// Exact Novikov-Thorne (1973) radiative efficiency $\eta(a_*) = 1 - E_{\rm ISCO}(a_*)$
/// where $E_{\rm ISCO} = \sqrt{1 - \frac{2}{3 r_{\rm ISCO}}}$ is the specific binding energy
/// at the ISCO.
///
/// - $a_* = 0.0$: $\eta \approx 0.05719$
/// - $a_* = 0.998$: $\eta \approx 0.3208$
/// - $a_* = 1.0$: $\eta = 1 - 1/\sqrt{3} \approx 0.42265$
#[inline]
pub fn kerr_radiative_efficiency(spin_a: f64) -> f64 {
    let r_isco = kerr_r_isco_rg(spin_a);
    let e_isco = (1.0 - 2.0 / (3.0 * r_isco)).max(1.0 / 3.0).sqrt();
    (1.0 - e_isco).clamp(0.037, 0.43)
}

/// Eddington mass accretion rate $\dot{M}_{\rm Edd} = L_{\rm Edd} / (\eta(a_*) c^2)$ in $M_\odot\,\mathrm{yr}^{-1}$.
#[inline]
pub fn eddington_mdot_msun_yr(m_bh_msun: f64, spin_a: f64) -> f64 {
    let l_edd = eddington_luminosity_erg_s(m_bh_msun);
    let eta = kerr_radiative_efficiency(spin_a);
    let mdot_g_s = l_edd / (eta * C_CGS * C_CGS);
    mdot_g_s * YR_S / M_SUN_G
}

/// Dust sublimation radius (Barvainis 1987 / Nenkova+08) in parsecs for $T_{\rm sub} = 1500\,\mathrm{K}$.
#[inline]
pub fn dust_sublimation_radius_pc(l_bol_erg_s: f64, t_sub_k: f64) -> f64 {
    let l45 = (l_bol_erg_s / 1.0e45).max(1.0e-12);
    0.4 * l45.sqrt() * (t_sub_k.clamp(800.0, 2200.0) / 1500.0).powf(-2.6)
}

/// Planck spectral radiance $B_\nu(T)$ in $\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}\,sr^{-1}}$,
/// guarded against exp overflow/underflow.
#[cfg(test)]
#[inline]
fn planck_b_nu(nu_hz: f64, temp_k: f64) -> f64 {
    if temp_k <= 1.0 || nu_hz <= 0.0 {
        return 0.0;
    }
    let x = (H_PLANCK_CGS * nu_hz) / (K_BOLTZ_CGS * temp_k);
    if !x.is_finite() || x > 700.0 {
        return 0.0;
    }
    let pref = (2.0 * H_PLANCK_CGS * nu_hz.powi(3)) / (C_CGS * C_CGS);
    if x < 1.0e-5 {
        pref / (x + 0.5 * x * x)
    } else {
        pref / x.exp_m1()
    }
}

/// Lusso & Risaliti (2016) non-linear $L_X\text{--}L_{\rm UV}$ relation:
/// $\log_{10} L_\nu(2\,\mathrm{keV}) = 0.638 \log_{10} L_\nu(2500\,\text{\AA}) + 7.074$,
/// returning `(log10_lnu_2kev, alpha_ox)`.
#[inline]
pub fn lusso_risaliti_alpha_ox(lnu_2500_cgs: f64) -> (f64, f64) {
    let log_l2500 = lnu_2500_cgs.max(1.0e20).log10();
    let log_l2kev = 0.638 * log_l2500 + 7.074;
    let alpha_ox = 0.3838 * (log_l2kev - log_l2500);
    (log_l2kev, alpha_ox)
}

/// Bentz et al. (2013), ApJ 767, 149 (Clean2+ExtCorr) H$\beta$ $R_{\rm BLR}\text{--}L_{5100}$ relation:
/// $\log_{10}(R_{\rm BLR}/\mathrm{lt\text{-}days}) = 1.527 + 0.533 \log_{10}(L_{5100}/10^{44}\,\mathrm{erg\,s^{-1}})$.
#[inline]
pub fn bentz13_r_blr_days(l5100_erg_s: f64) -> f64 {
    let l44 = (l5100_erg_s / 1.0e44).max(1.0e-8);
    10.0_f64.powf(1.527 + 0.533 * l44.log10())
}

/// Kormendy & Ho (2013), ARA&A 51, 511, Eq. (7) $M_{\rm BH}\text{--}\sigma_*$ relation:
/// $\log_{10}(M_{\rm BH}/M_\odot) = 8.49 + 4.38 \log_{10}(\sigma_*/200\,\mathrm{km\,s^{-1}})$.
#[inline]
pub fn kormendy_ho_m_sigma(sigma_kms: f64) -> f64 {
    8.49 + 4.38 * (sigma_kms.max(15.0) / 200.0).log10()
}

/// Reines & Volonteri (2015), ApJ 813, 82 local broad-line AGN $M_{\rm BH}\text{--}M_\star$ relation:
/// $\log_{10}(M_{\rm BH}/M_\odot) = 7.45 + 1.05 \log_{10}(M_\star/10^{11}\,M_\odot)$.
#[inline]
pub fn reines_volonteri_m_mstar(log_mstar: f64) -> f64 {
    7.45 + 1.05 * (log_mstar - 11.0)
}

/// Kormendy & Ho (2013) classical bulge/elliptical $M_{\rm BH}\text{--}M_{\rm bulge}$ relation:
/// $\log_{10}(M_{\rm BH}/M_\odot) = 8.69 + 1.16 \log_{10}(M_{\rm bulge}/10^{11}\,M_\odot)$.
#[inline]
pub fn kormendy_ho_m_bulge(log_mstar: f64) -> f64 {
    8.69 + 1.16 * (log_mstar - 11.0)
}

/// Pacucci et al. (2023) / Maiolino et al. (2024) JWST high-$z$ overmassive BH scaling relation:
/// $\log_{10}(M_{\rm BH}/M_\odot) = -2.43 + 1.06 \log_{10}(M_\star/M_\odot)$.
#[inline]
pub fn jwst_highz_overmassive_m_mstar(log_mstar: f64) -> f64 {
    -2.43 + 1.06 * log_mstar
}

/// Weinberger et al. (2017) IllustrisTNG kinetic-mode Eddington-ratio switch threshold:
/// $\chi_{\rm kin} = \min\left[0.002 (M_{\rm BH}/10^8\,M_\odot)^2,\ 0.1\right]$.
#[inline]
pub fn weinberger17_chi_kin(m_bh_msun: f64) -> f64 {
    let x = m_bh_msun.max(1.0e4) / 1.0e8;
    (0.002 * x * x).min(0.1)
}

/// Exact Bondi-Hoyle-Lyttleton accretion rate $\dot{M}_{\rm Bondi}$ in $M_\odot\,\mathrm{yr}^{-1}$
/// and Bondi radius $R_{\rm Bondi}$ in pc.
///
/// Parameters:
/// - `m_bh_msun`: SMBH mass [$M_\odot$]
/// - `n_e_cm3`: ambient hot-gas electron number density [$\mathrm{cm}^{-3}$]
/// - `temp_k`: ambient hot-gas temperature [K]
/// - `v_rel_kms`: relative gas-BH velocity [$\mathrm{km\,s^{-1}}$]
pub fn bondi_hoyle_accretion(
    m_bh_msun: f64,
    n_e_cm3: f64,
    temp_k: f64,
    v_rel_kms: f64,
) -> (f64, f64, f64) {
    let gamma = 5.0 / 3.0;
    let mu = 0.60;
    let t = temp_k.max(1.0e3);
    let ne = n_e_cm3.max(1.0e-8);
    let m_g = m_bh_msun.max(1.0) * M_SUN_G;
    let cs_cm_s = (gamma * K_BOLTZ_CGS * t / (mu * M_PROTON_G)).sqrt();
    let v_cm_s = v_rel_kms.abs() * 1.0e5;
    let v_eff2 = cs_cm_s * cs_cm_s + v_cm_s * v_cm_s;
    let rho_g_cm3 = 1.143 * M_PROTON_G * ne;
    let r_bondi_cm = (2.0 * G_CGS * m_g) / v_eff2;
    let mdot_g_s = (4.0 * PI * G_CGS * G_CGS * m_g * m_g * rho_g_cm3) / (v_eff2 * v_eff2.sqrt());
    let mdot_msun_yr = mdot_g_s * YR_S / M_SUN_G;
    (mdot_msun_yr, r_bondi_cm / PC_CM, cs_cm_s * 1.0e-5)
}

// ---------------------------------------------------------------------------
// Tab 1: Shakura-Sunyaev Thin Disk + Clumpy Dusty Torus + X-Ray Corona SED
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnSedRequest {
    /// $\log_{10}(M_{\rm BH}/M_\odot)$ (clamped to `[4.5, 11.0]`).
    pub log_m_bh: f64,
    /// Eddington ratio $\lambda_{\rm Edd} = L_{\rm bol} / L_{\rm Edd}$ (clamped to `[1e-8, 10.0]`).
    pub eddington_ratio: f64,
    /// Dimensionless Kerr black hole spin $a_* \in [-0.998, 1.0]$.
    pub spin_a: f64,
    /// Viewing inclination angle $i$ in degrees (`0` = face-on Type 1, `90` = edge-on Type 2).
    pub inclination_deg: f64,
    /// Dusty torus covering factor $C_{\rm torus} \in [0.05, 0.85]$ (default `0.42`).
    pub torus_covering_factor: f64,
    /// Radio-loudness $R_L = L_\nu(5\,\mathrm{GHz})/L_\nu(4400\,\text{\AA})$ (default `1.0` radio-quiet; `>10` radio-loud).
    pub radio_loudness: f64,
    /// Optional preset or object label for provenance.
    pub preset_label: Option<String>,
}

impl Default for AgnSedRequest {
    fn default() -> Self {
        Self {
            log_m_bh: 8.5,
            eddington_ratio: 0.15,
            spin_a: 0.70,
            inclination_deg: 28.0,
            torus_covering_factor: 0.42,
            radio_loudness: 1.5,
            preset_label: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnBandPhotometry {
    pub id: String,
    pub label: String,
    pub observatory: String,
    pub lambda_um: f64,
    pub nu_hz: f64,
    pub nu_lnu_obs_erg_s: f64,
    pub nu_lnu_int_erg_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpinEfficiencyPoint {
    pub spin_a: f64,
    pub r_isco_rg: f64,
    pub eta: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnSedResult {
    pub label: String,
    pub log_m_bh: f64,
    pub m_bh_msun: f64,
    pub eddington_ratio: f64,
    pub spin_a: f64,
    pub inclination_deg: f64,
    pub torus_covering_factor: f64,
    pub radio_loudness: f64,
    pub agn_type: String,
    pub r_isco_rg: f64,
    pub r_g_cm: f64,
    pub eta_radiative: f64,
    pub l_edd_erg_s: f64,
    pub l_bol_erg_s: f64,
    pub mdot_acc_msun_yr: f64,
    pub mdot_edd_msun_yr: f64,
    pub t_disk_max_k: f64,
    pub r_sub_pc: f64,
    pub a_v_mag: f64,
    pub log_nh_obsc_cm2: f64,
    pub l_5100_erg_s: f64,
    pub l_2500_erg_s: f64,
    pub l_2_10_kev_int_erg_s: f64,
    pub l_2_10_kev_obs_erg_s: f64,
    pub l_ir_torus_erg_s: f64,
    pub alpha_ox: f64,
    pub gamma_xray: f64,
    pub kappa_x_bol: f64,
    pub lambda_um: Vec<f64>,
    pub nu_hz: Vec<f64>,
    pub energy_ev: Vec<f64>,
    pub nu_lnu_total_obs: Vec<f64>,
    pub nu_lnu_total_int: Vec<f64>,
    pub nu_lnu_disk_obs: Vec<f64>,
    pub nu_lnu_disk_int: Vec<f64>,
    pub nu_lnu_torus: Vec<f64>,
    pub nu_lnu_corona_obs: Vec<f64>,
    pub nu_lnu_corona_int: Vec<f64>,
    pub nu_lnu_radio_jet: Vec<f64>,
    pub bands: Vec<AgnBandPhotometry>,
    pub spin_curve: Vec<SpinEfficiencyPoint>,
    pub elapsed_ms: f64,
}

/// SMC/AGN dust attenuation curve $k(\lambda) = A(\lambda)/A_V$ normalized to $k(0.55\,\mu\mathrm{m}) = 1$.
fn agn_dust_a_over_av(lambda_um: f64) -> f64 {
    let lam = lambda_um.max(0.01);
    if lam < 0.12 {
        (0.55 / 0.12_f64).powf(1.20) * (0.12 / lam).powf(0.95)
    } else if lam <= 2.2 {
        (0.55 / lam).powf(1.20)
    } else {
        let base = (0.55 / 2.2_f64).powf(1.20) * (2.2 / lam).powf(1.70);
        // 9.7 um and 18 um silicate absorption resonances (Draine 2003 / Nenkova+08)
        let sil97 = 0.085 * (-0.5 * ((lam - 9.7) / 1.45).powi(2)).exp();
        let sil18 = 0.042 * (-0.5 * ((lam - 18.0) / 3.2).powi(2)).exp();
        base + sil97 + sil18
    }
}

/// Simplified Morrison & McCammon (1983) photoelectric X-ray cross-section $\sigma_{\rm ph}(E)$ [$\mathrm{cm}^2$]
/// for solar-metallicity gas at photon energy `energy_kev`.
fn xray_photoelectric_sigma_cm2(energy_kev: f64) -> f64 {
    let e = energy_kev.clamp(0.05, 500.0);
    if e < 0.53 {
        2.2e-22 * e.powf(-2.6)
    } else if e < 7.11 {
        2.6e-22 * e.powf(-2.55)
    } else {
        // Fe K-edge jump at 7.11 keV + Compton scattering floor
        3.8e-22 * e.powf(-2.65) + 6.652e-25 / (1.0 + 2.0 * e / 511.0)
    }
}

struct AgnSedGrid {
    lambda_um: Vec<f64>,
    nu_hz: Vec<f64>,
    energy_ev: Vec<f64>,
    two_h_nu3_c2: Vec<f64>,
    dust_a_over_av: Vec<f64>,
    q_abs_torus: Vec<f64>,
    sil_profile: Vec<f64>,
    corona_low_turn: Vec<f64>,
    corona_refl_cut: Vec<f64>,
    corona_ln_e_over_2: Vec<f64>,
    xray_sigma: Vec<f64>,
    radio_shape: Vec<f64>,
    spin_curve: Vec<SpinEfficiencyPoint>,
    log_lam_max: f64,
    inv_d_log_lam: f64,
    d_ln_nu: f64,
}

fn agn_sed_grid() -> &'static AgnSedGrid {
    static GRID: OnceLock<AgnSedGrid> = OnceLock::new();
    GRID.get_or_init(|| {
        let n_grid = 240usize;
        let log_lam_max = 5.477_121_25_f64;
        let log_lam_min = -5.0_f64;
        let d_log_lam = (log_lam_min - log_lam_max) / (n_grid - 1) as f64;
        let inv_d_log_lam = 1.0 / d_log_lam;
        let two_h_over_c2 = 2.0 * H_PLANCK_CGS / (C_CGS * C_CGS);
        let ln_30 = 30.0_f64.ln();
        let e_cut_kev = 150.0_f64;
        let nu_5ghz = 5.0e9_f64;
        let nu_break_jet = 3.0e11_f64;

        let mut lambda_um = Vec::with_capacity(n_grid);
        let mut nu_hz = Vec::with_capacity(n_grid);
        let mut energy_ev = Vec::with_capacity(n_grid);
        let mut two_h_nu3_c2 = Vec::with_capacity(n_grid);
        let mut dust_a_over_av = Vec::with_capacity(n_grid);
        let mut q_abs_torus = Vec::with_capacity(n_grid);
        let mut sil_profile = Vec::with_capacity(n_grid);
        let mut corona_low_turn = Vec::with_capacity(n_grid);
        let mut corona_refl_cut = Vec::with_capacity(n_grid);
        let mut corona_ln_e_over_2 = Vec::with_capacity(n_grid);
        let mut xray_sigma = Vec::with_capacity(n_grid);
        let mut radio_shape = Vec::with_capacity(n_grid);

        for i in 0..n_grid {
            let log_lam = log_lam_max + i as f64 * d_log_lam;
            let lam = 10.0_f64.powf(log_lam);
            let nu = C_CGS / (lam * 1.0e-4);
            let ev = (H_PLANCK_CGS * nu) / EV_ERG;
            let e_kev = ev * 1.0e-3;

            lambda_um.push(lam);
            nu_hz.push(nu);
            energy_ev.push(ev);
            two_h_nu3_c2.push(two_h_over_c2 * nu * nu * nu);
            dust_a_over_av.push(agn_dust_a_over_av(lam));
            q_abs_torus.push(if lam > 22.0 {
                (22.0 / lam).powf(1.65)
            } else {
                1.0
            });
            let d97 = (lam - 9.7) / 1.55;
            let d18 = (lam - 18.0) / 3.4;
            sil_profile.push((-0.5 * d97 * d97).exp() + 0.42 * (-0.5 * d18 * d18).exp());

            if e_kev >= 0.015 {
                let r_turn = 0.12 / e_kev;
                let low_turn = 1.0 / (1.0 + r_turn * r_turn * r_turn);
                let dl = (e_kev.ln() - ln_30) / 0.65;
                let refl = 1.0 + 0.45 * (-0.5 * dl * dl).exp();
                corona_low_turn.push(low_turn);
                corona_refl_cut.push((-e_kev / e_cut_kev).exp() * low_turn * refl);
                corona_ln_e_over_2.push((e_kev * 0.5).ln());
                xray_sigma.push(xray_photoelectric_sigma_cm2(e_kev));
            } else {
                corona_low_turn.push(0.0);
                corona_refl_cut.push(0.0);
                corona_ln_e_over_2.push(0.0);
                xray_sigma.push(0.0);
            }
            radio_shape.push((nu / nu_5ghz).powf(-0.28) * (-nu / nu_break_jet).exp());
        }
        let d_ln_nu = (nu_hz[1] / nu_hz[0]).ln().abs();

        let spin_samples = 49usize;
        let mut spin_curve = Vec::with_capacity(spin_samples);
        for k in 0..spin_samples {
            let a = -0.998 + (k as f64 / (spin_samples - 1) as f64) * (0.998 - (-0.998));
            spin_curve.push(SpinEfficiencyPoint {
                spin_a: a,
                r_isco_rg: kerr_r_isco_rg(a),
                eta: kerr_radiative_efficiency(a),
            });
        }

        AgnSedGrid {
            lambda_um,
            nu_hz,
            energy_ev,
            two_h_nu3_c2,
            dust_a_over_av,
            q_abs_torus,
            sil_profile,
            corona_low_turn,
            corona_refl_cut,
            corona_ln_e_over_2,
            xray_sigma,
            radio_shape,
            spin_curve,
            log_lam_max,
            inv_d_log_lam,
            d_ln_nu,
        }
    })
}

/// Compute complete multi-wavelength AGN broadband SED ($\nu L_\nu$ from radio $1\,\mathrm{GHz}$
/// to $124\,\mathrm{keV}$ X-rays).
pub fn compute_agn_sed(req: &AgnSedRequest) -> AgnSedResult {
    let t0 = Instant::now();

    let log_m_bh = req.log_m_bh.clamp(4.5, 11.0);
    let m_bh_msun = 10.0_f64.powf(log_m_bh);
    let lambda_edd = req.eddington_ratio.clamp(1.0e-8, 10.0);
    let spin_a = req.spin_a.clamp(-0.998, 1.0);
    let inc_deg = req.inclination_deg.clamp(0.0, 90.0);
    let c_torus = req.torus_covering_factor.clamp(0.05, 0.85);
    let radio_loudness = req.radio_loudness.clamp(0.05, 1.0e5);

    let r_isco_rg = kerr_r_isco_rg(spin_a);
    let eta = kerr_radiative_efficiency(spin_a);
    let r_g = gravitational_radius_cm(m_bh_msun);
    let r_isco_cm = r_isco_rg * r_g;

    let l_edd = eddington_luminosity_erg_s(m_bh_msun);
    let l_bol = lambda_edd * l_edd;
    let mdot_edd = eddington_mdot_msun_yr(m_bh_msun, spin_a);
    let mdot_acc = lambda_edd * mdot_edd;
    let mdot_g_s = mdot_acc * M_SUN_G / YR_S;
    let r_sub_pc = dust_sublimation_radius_pc(l_bol, 1500.0);

    // Clumpy torus angular obscuration model (Nenkova et al. 2008)
    let sigma_torus_deg = 22.0 + 22.0 * c_torus;
    let beta_eq = (90.0 - inc_deg).max(0.0);
    let n_clouds_los = 7.5 * (-(beta_eq / sigma_torus_deg).powi(2)).exp();
    let a_v_mag = if inc_deg < 32.0 {
        0.04 * (inc_deg / 32.0).powi(2)
    } else {
        (0.04 + 9.5 * (n_clouds_los.powf(1.35) - 0.12).max(0.0)).min(95.0)
    };
    let nh_obsc_cm2 = (1.0e20 + a_v_mag * 2.2e22).clamp(1.0e20, 3.0e24);
    let log_nh_obsc_cm2 = nh_obsc_cm2.log10();

    let agn_type = if inc_deg < 44.0 {
        "Type 1 (Unobscured)".to_string()
    } else if inc_deg < 62.0 {
        "Type 1.8 (Intermediate Clumpy)".to_string()
    } else {
        "Type 2 (Torus-Obscured)".to_string()
    };

    let grid = agn_sed_grid();
    let n_grid = grid.lambda_um.len();
    let nu_hz = &grid.nu_hz;
    let energy_ev = &grid.energy_ev;

    // 1. Shakura-Sunyaev (1973) Multi-Temperature Blackbody Accretion Disk
    let n_rings = 96usize;
    let r_min = r_isco_cm * 1.005;
    let r_max = 1.0e4 * r_g;
    let ln_r_min = r_min.ln();
    let ln_r_max = r_max.ln();
    let d_ln_r = (ln_r_max - ln_r_min) / (n_rings - 1) as f64;
    const H_OVER_K: f64 = H_PLANCK_CGS / K_BOLTZ_CGS;
    let four_pi2_dlnr = 4.0 * PI * PI * d_ln_r;

    let mut active_rings: Vec<(f64, f64)> = Vec::with_capacity(n_rings);
    let mut t_disk_max_k = 0.0_f64;
    let pref_t4 = (3.0 * G_CGS * m_bh_msun * M_SUN_G * mdot_g_s) / (8.0 * PI * SIGMA_SB_CGS);
    let riaf_trunc = if lambda_edd < 1.0e-3 {
        (1.0e-3 / lambda_edd).powf(0.30).min(15.0)
    } else {
        1.0
    };
    let r_in_eff = r_isco_cm * riaf_trunc;

    for j in 0..n_rings {
        let r = (ln_r_min + j as f64 * d_ln_r).exp();
        let factor = if r > r_in_eff {
            (1.0 - (r_in_eff / r).sqrt()).max(0.0)
        } else {
            0.0
        };
        let t_eff = (pref_t4 * factor / (r * r * r)).max(0.0).sqrt().sqrt();
        if t_eff > t_disk_max_k {
            t_disk_max_k = t_eff;
        }
        if t_eff >= 20.0 {
            let w = if j == 0 || j == n_rings - 1 { 0.5 } else { 1.0 };
            active_rings.push((w * four_pi2_dlnr * r * r, H_OVER_K / t_eff));
        }
    }
    if t_disk_max_k < 100.0 {
        t_disk_max_k = 100.0;
    }

    let mut nu_lnu_disk_int = vec![0.0_f64; n_grid];
    for i in 0..n_grid {
        let nu = nu_hz[i];
        let mut sum_inv_expm1 = 0.0_f64;
        for &(ring_w, inv_kt) in &active_rings {
            let x = nu * inv_kt;
            if x >= 700.0 {
                continue;
            }
            let inv_denom = if x < 1.0e-5 {
                1.0 / (x + 0.5 * x * x).max(1.0e-30)
            } else {
                1.0 / x.exp_m1()
            };
            sum_inv_expm1 += ring_w * inv_denom;
        }
        nu_lnu_disk_int[i] = (nu * grid.two_h_nu3_c2[i] * sum_inv_expm1).max(0.0);
    }
    let mut disk_bol_raw = 0.0_f64;
    for i in 0..(n_grid - 1) {
        disk_bol_raw += 0.5 * (nu_lnu_disk_int[i] + nu_lnu_disk_int[i + 1]) * grid.d_ln_nu;
    }
    let disk_target = 0.85 * l_bol;
    let disk_norm = if disk_bol_raw > 0.0 {
        disk_target / disk_bol_raw
    } else {
        1.0
    };
    for v in &mut nu_lnu_disk_int {
        *v *= disk_norm;
    }

    // O(1) log-linear interpolation on the uniform log10(lambda) grid
    let interp_nu_lnu = |target_lam_um: f64, vals: &[f64]| -> f64 {
        let log_t = target_lam_um.log10();
        let pos = (log_t - grid.log_lam_max) * grid.inv_d_log_lam;
        if !pos.is_finite() || pos < 0.0 || pos > (n_grid - 1) as f64 {
            return vals[n_grid / 2];
        }
        let i = (pos.floor() as usize).min(n_grid - 2);
        let frac = pos - i as f64;
        vals[i] * (1.0 - frac) + vals[i + 1] * frac
    };

    let l_5100_erg_s = interp_nu_lnu(0.5100, &nu_lnu_disk_int).max(1.0e32);
    let nu_2500 = C_CGS / (0.2500 * 1.0e-4);
    let nu_lnu_2500 = interp_nu_lnu(0.2500, &nu_lnu_disk_int).max(1.0e32);
    let lnu_2500 = nu_lnu_2500 / nu_2500;
    let l_2500_erg_s = nu_lnu_2500;

    // Disk observed inclination & dust extinction
    let cos_i = inc_deg.to_radians().cos().clamp(0.0, 1.0);
    let inc_proj = (6.0 / 7.0) * cos_i * (1.0 + 2.0 * cos_i);
    let mut nu_lnu_disk_obs = vec![0.0_f64; n_grid];
    for i in 0..n_grid {
        let a_lam = a_v_mag * grid.dust_a_over_av[i];
        let atten = ((-0.4 * a_lam).max(-45.0) * LN_10).exp();
        let scattered = 0.015 * nu_lnu_disk_int[i];
        nu_lnu_disk_obs[i] = (nu_lnu_disk_int[i] * inc_proj * atten + scattered).max(0.0);
    }

    // 2. Clumpy Dusty Torus IR Re-emission (hoist 32 dust shells outside 240-wavelength loop
    //    using exact geometric recurrences for t_d and weight — eliminating 32 exp + 32 powf calls)
    const N_DUST: usize = 32;
    let d_ln_t = (52.0_f64 / 1480.0_f64).ln() / (N_DUST - 1) as f64;
    let t_step = d_ln_t.exp();
    let hot_bias = 1.0 - 0.65 * (inc_deg / 90.0).powi(2);
    let weight_exp = -1.55 + 0.55 * hot_bias;
    let w_step = (weight_exp * d_ln_t).exp();
    let mut dust_shells = [(0.0_f64, 0.0_f64); N_DUST];
    let mut t_d = 1480.0_f64;
    let mut weight = (1480.0_f64 / 320.0).powf(weight_exp);
    for slot in &mut dust_shells {
        *slot = (weight, H_OVER_K / t_d);
        t_d *= t_step;
        weight *= w_step;
    }

    let mut nu_lnu_torus = vec![0.0_f64; n_grid];
    let sil_strength = 0.36 * (1.0 - (inc_deg / 48.0).powi(2)).clamp(-1.8, 1.0);
    for i in 0..n_grid {
        if grid.lambda_um[i] < 0.8 {
            continue;
        }
        let nu = nu_hz[i];
        let mut sum_l = 0.0_f64;
        for &(weight, inv_kt) in &dust_shells {
            let x = nu * inv_kt;
            if x >= 700.0 {
                // dust_shells are strictly ordered hottest -> coldest (inv_kt strictly increasing)
                break;
            }
            let inv_denom = if x < 1.0e-5 {
                1.0 / (x + 0.5 * x * x).max(1.0e-30)
            } else {
                1.0 / x.exp_m1()
            };
            sum_l += weight * inv_denom;
        }
        let sil_mod = (1.0 + sil_strength * grid.sil_profile[i]).clamp(0.18, 1.65);
        nu_lnu_torus[i] =
            (nu * grid.two_h_nu3_c2[i] * grid.q_abs_torus[i] * sum_l * sil_mod).max(0.0);
    }
    let mut torus_bol_raw = 0.0_f64;
    for i in 0..(n_grid - 1) {
        torus_bol_raw += 0.5 * (nu_lnu_torus[i] + nu_lnu_torus[i + 1]) * grid.d_ln_nu;
    }
    let l_ir_torus_erg_s = c_torus * disk_target;
    if torus_bol_raw > 0.0 {
        let scale = l_ir_torus_erg_s / torus_bol_raw;
        for v in &mut nu_lnu_torus {
            *v *= scale;
        }
    }

    // 3. Hot X-Ray Corona (Lusso & Risaliti 2016 alpha_OX + cutoff power-law + Compton reflection)
    let (log_l2kev_lnu, alpha_ox) = lusso_risaliti_alpha_ox(lnu_2500);
    let lnu_2kev = 10.0_f64.powf(log_l2kev_lnu);
    let gamma_xray = (1.85 + 0.28 * (lambda_edd / 0.1).max(1.0e-5).log10()).clamp(1.55, 2.35);
    let alpha_x = gamma_xray - 1.0;

    let mut nu_lnu_corona_int = vec![0.0_f64; n_grid];
    let mut nu_lnu_corona_obs = vec![0.0_f64; n_grid];
    let mut l_2_10_kev_int_erg_s = 0.0_f64;
    let mut l_2_10_kev_obs_erg_s = 0.0_f64;

    let corona_e_step = (-alpha_x * grid.d_ln_nu).exp();
    let mut corona_e_pow = 0.0_f64;
    let mut corona_started = false;
    for i in 0..n_grid {
        let low_turn = grid.corona_low_turn[i];
        if low_turn <= 0.0 {
            continue;
        }
        if !corona_started {
            corona_e_pow = (-alpha_x * grid.corona_ln_e_over_2[i]).exp();
            corona_started = true;
        } else {
            corona_e_pow *= corona_e_step;
        }
        let l_nu_x = lnu_2kev * corona_e_pow * grid.corona_refl_cut[i];
        let val_int = (nu_hz[i] * l_nu_x).max(0.0);
        let tau_x = nh_obsc_cm2 * grid.xray_sigma[i];
        let trans = (-tau_x.min(50.0)).exp();
        let val_obs = (val_int * trans + 0.02 * val_int * low_turn).max(0.0);
        nu_lnu_corona_int[i] = val_int;
        nu_lnu_corona_obs[i] = val_obs;
    }

    // Integrate 2-10 keV luminosity accurately
    for i in 0..(n_grid - 1) {
        let emid = 0.5e-3 * (energy_ev[i] + energy_ev[i + 1]);
        if (2.0..=10.0).contains(&emid) {
            l_2_10_kev_int_erg_s += 0.5 * (nu_lnu_corona_int[i] + nu_lnu_corona_int[i + 1]) * grid.d_ln_nu;
            l_2_10_kev_obs_erg_s += 0.5 * (nu_lnu_corona_obs[i] + nu_lnu_corona_obs[i + 1]) * grid.d_ln_nu;
        }
    }
    let kappa_x_bol = if l_2_10_kev_int_erg_s > 0.0 {
        l_bol / l_2_10_kev_int_erg_s
    } else {
        20.0
    };

    // 4. Relativistic Radio / Sub-mm Synchrotron Core + Jet Continuum
    let nu_4400 = C_CGS / (0.4400 * 1.0e-4);
    let lnu_4400 = interp_nu_lnu(0.4400, &nu_lnu_disk_int).max(1.0e32) / nu_4400;
    let lnu_5ghz = radio_loudness * lnu_4400;
    let mut nu_lnu_radio_jet = vec![0.0_f64; n_grid];
    for i in 0..n_grid {
        nu_lnu_radio_jet[i] = (nu_hz[i] * lnu_5ghz * grid.radio_shape[i]).max(0.0);
    }

    // Combine total observed & intrinsic SEDs
    let mut nu_lnu_total_obs = vec![0.0_f64; n_grid];
    let mut nu_lnu_total_int = vec![0.0_f64; n_grid];
    for i in 0..n_grid {
        nu_lnu_total_obs[i] =
            nu_lnu_disk_obs[i] + nu_lnu_torus[i] + nu_lnu_corona_obs[i] + nu_lnu_radio_jet[i];
        nu_lnu_total_int[i] =
            nu_lnu_disk_int[i] + nu_lnu_torus[i] + nu_lnu_corona_int[i] + nu_lnu_radio_jet[i];
    }

    // Key multi-wavelength observatory band photometry markers
    let band_specs: &[(&str, &str, &str, f64)] = &[
        ("vla_5ghz", "VLA 5 GHz", "VLA", 6.0e4),
        ("alma_b3", "ALMA B3 (3 mm)", "ALMA", 3000.0),
        ("alma_b6", "ALMA B6 (1.3 mm)", "ALMA", 1300.0),
        ("alma_b7", "ALMA B7 (850 um)", "ALMA", 850.0),
        ("miri_21", "MIRI F2100W", "JWST", 21.0),
        ("miri_15", "MIRI F1500W", "JWST", 15.0),
        ("miri_77", "MIRI F770W", "JWST", 7.7),
        ("nircam_44", "NIRCam F444W", "JWST", 4.44),
        ("nircam_20", "NIRCam F200W", "JWST", 2.00),
        ("opt_5100", "Optical 5100 A", "SDSS", 0.51),
        ("uv_2500", "UV 2500 A", "GALEX", 0.25),
        ("xray_2kev", "Chandra 2 keV", "Chandra", 6.2e-4),
        ("xray_10kev", "NuSTAR 10 keV", "NuSTAR", 1.24e-4),
    ];
    let bands = band_specs
        .iter()
        .map(|&(id, label, obs, lam)| AgnBandPhotometry {
            id: id.to_string(),
            label: label.to_string(),
            observatory: obs.to_string(),
            lambda_um: lam,
            nu_hz: C_CGS / (lam * 1.0e-4),
            nu_lnu_obs_erg_s: interp_nu_lnu(lam, &nu_lnu_total_obs),
            nu_lnu_int_erg_s: interp_nu_lnu(lam, &nu_lnu_total_int),
        })
        .collect();

    let spin_curve = grid.spin_curve.clone();
    let lambda_um = grid.lambda_um.clone();
    let nu_hz = grid.nu_hz.clone();
    let energy_ev = grid.energy_ev.clone();

    let label = req
        .preset_label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("AGN log M_BH={log_m_bh:.2}, a*={spin_a:.2}"));

    AgnSedResult {
        label,
        log_m_bh,
        m_bh_msun,
        eddington_ratio: lambda_edd,
        spin_a,
        inclination_deg: inc_deg,
        torus_covering_factor: c_torus,
        radio_loudness,
        agn_type,
        r_isco_rg,
        r_g_cm: r_g,
        eta_radiative: eta,
        l_edd_erg_s: l_edd,
        l_bol_erg_s: l_bol,
        mdot_acc_msun_yr: mdot_acc,
        mdot_edd_msun_yr: mdot_edd,
        t_disk_max_k,
        r_sub_pc,
        a_v_mag,
        log_nh_obsc_cm2,
        l_5100_erg_s,
        l_2500_erg_s,
        l_2_10_kev_int_erg_s,
        l_2_10_kev_obs_erg_s,
        l_ir_torus_erg_s,
        alpha_ox,
        gamma_xray,
        kappa_x_bol,
        lambda_um,
        nu_hz,
        energy_ev,
        nu_lnu_total_obs,
        nu_lnu_total_int,
        nu_lnu_disk_obs,
        nu_lnu_disk_int,
        nu_lnu_torus,
        nu_lnu_corona_obs,
        nu_lnu_corona_int,
        nu_lnu_radio_jet,
        bands,
        spin_curve,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Tab 2: Broad-Line Region (BLR) Reverberation Mapping & ICCF Lag Finder
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlrGeometry {
    ThinShell,
    KeplerianDisk,
    BiconicalOutflow,
}

impl BlrGeometry {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "thin_shell" | "thinshell" | "shell" => Some(Self::ThinShell),
            "keplerian_disk" | "kepleriandisk" | "disk" => Some(Self::KeplerianDisk),
            "biconical_outflow" | "biconicaloutflow" | "outflow" | "wind" => {
                Some(Self::BiconicalOutflow)
            }
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::ThinShell => "thin_shell",
            Self::KeplerianDisk => "keplerian_disk",
            Self::BiconicalOutflow => "biconical_outflow",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::ThinShell => "Spherical Thin Shell",
            Self::KeplerianDisk => "Inclined Keplerian Disk",
            Self::BiconicalOutflow => "Biconical Outflow Wind",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReverberationRequest {
    /// True SMBH mass $\log_{10}(M_{\rm BH}/M_\odot)$ (used to set virial line width $\Delta V$).
    pub log_m_bh: f64,
    /// Optical continuum luminosity $\log_{10}(L_{5100}/\mathrm{erg\,s^{-1}})$.
    pub log_l5100: f64,
    /// Optional explicit lag override $\tau_{\rm BLR}$ [days]. If `None`, uses Bentz+13 (H$\beta$) or Kaspi+21 (C IV).
    pub tau_blr_override_days: Option<f64>,
    /// BLR transfer-function geometry.
    pub geometry: BlrGeometry,
    /// Emission line species: `"Hbeta"` (default) or `"CIV"`.
    pub line_species: String,
    /// Virial factor $f$ (default `4.31` for $\sigma_{\rm line}$, Grier et al. 2013).
    pub virial_factor_f: f64,
    /// Disk/cone viewing inclination [deg] (default `30.0`).
    pub inclination_deg: f64,
    /// Number of monitoring cadence epochs (clamped to `[40, 240]`, default `120`).
    pub n_epochs: usize,
    /// Relative photometric noise fraction (default `0.015` = 1.5%).
    pub noise_frac: f64,
    /// Deterministic PRNG seed for reproducible DRW light curves.
    pub seed: u64,
}

impl Default for ReverberationRequest {
    fn default() -> Self {
        Self {
            log_m_bh: 7.72,
            log_l5100: 43.55,
            tau_blr_override_days: None,
            geometry: BlrGeometry::KeplerianDisk,
            line_species: "Hbeta".to_string(),
            virial_factor_f: 4.31,
            inclination_deg: 30.0,
            n_epochs: 120,
            noise_frac: 0.015,
            seed: 52_001,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferFunctionPoint {
    pub tau_days: f64,
    pub psi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IccfPoint {
    pub lag_days: f64,
    pub r_iccf: f64,
    pub r_line_interp: f64,
    pub r_cont_interp: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BentzAnchorPoint {
    pub name: String,
    pub log_l5100: f64,
    pub r_blr_days: f64,
    pub r_blr_err_days: f64,
    pub log_m_bh: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReverberationResult {
    pub geometry: String,
    pub geometry_label: String,
    pub line_species: String,
    pub log_m_bh_true: f64,
    pub log_l5100: f64,
    pub tau_true_days: f64,
    pub tau_bentz13_days: f64,
    pub tau_peak_days: f64,
    pub tau_cent_days: f64,
    pub tau_cent_err_days: f64,
    pub r_max_iccf: f64,
    pub lag_recovery_rel_err: f64,
    pub virial_factor_f: f64,
    pub delta_v_sigma_kms: f64,
    pub fwhm_kms: f64,
    pub log_m_bh_virial: f64,
    pub log_m_bh_virial_err: f64,
    pub drw_tau_days: f64,
    pub drw_sigma_frac: f64,
    /// Observed cadence light curve (days, normalized fluxes & uncertainties)
    pub time_days: Vec<f64>,
    pub continuum_flux: Vec<f64>,
    pub continuum_err: Vec<f64>,
    pub line_flux: Vec<f64>,
    pub line_err: Vec<f64>,
    /// Smooth model curves on monitoring window
    pub model_time_days: Vec<f64>,
    pub model_continuum: Vec<f64>,
    pub model_line: Vec<f64>,
    /// Geometric BLR transfer function $\Psi(\tau)$
    pub transfer_fn: Vec<TransferFunctionPoint>,
    /// Interpolated Cross-Correlation Function $\mathrm{ICCF}(\tau)$
    pub iccf: Vec<IccfPoint>,
    /// Bentz+13 empirical $R_{\rm BLR}\text{--}L_{5100}$ curve & reference AGN anchors
    pub bentz_curve_log_l5100: Vec<f64>,
    pub bentz_curve_r_days: Vec<f64>,
    pub rm_anchors: Vec<BentzAnchorPoint>,
    pub elapsed_ms: f64,
}

/// Deterministic SplitMix64 PRNG for reproducible DRW & FR/RSS simulations.
#[derive(Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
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
    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / (1u64 << 53) as f64)
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Build normalized discrete BLR transfer function $\Psi(\tau_k)$ with exact first moment
/// $\sum \tau_k \Psi_k \Delta \tau = \tau_{\rm true}$.
fn build_transfer_kernel(
    geometry: BlrGeometry,
    tau_true_days: f64,
    inclination_deg: f64,
    dt_days: f64,
) -> Vec<(f64, f64)> {
    let tau_max = (3.2 * tau_true_days).max(4.0 * dt_days);
    let n_k = ((tau_max / dt_days).ceil() as usize).clamp(16, 420);
    let mut taus = Vec::with_capacity(n_k);
    let mut raw = Vec::with_capacity(n_k);

    let sin_i = inclination_deg.clamp(8.0, 82.0).to_radians().sin();

    for k in 0..n_k {
        let tau = k as f64 * dt_days;
        taus.push(tau);
        let val = match geometry {
            BlrGeometry::ThinShell => {
                // Exact spherical thin shell: constant for 0 <= tau <= 2 * tau_true
                if tau <= 2.0 * tau_true_days {
                    1.0
                } else {
                    0.0
                }
            }
            BlrGeometry::KeplerianDisk => {
                // Inclined Keplerian ring: double-horned profile on [tau_0*(1-sin i), tau_0*(1+sin i)]
                let half_w = (tau_true_days * sin_i).max(0.20 * tau_true_days);
                let u = (tau - tau_true_days) / half_w;
                if u.abs() < 0.995 {
                    1.0 / (1.0 - u * u + 0.04).sqrt()
                } else {
                    0.0
                }
            }
            BlrGeometry::BiconicalOutflow => {
                // Asymmetric outflowing wind with steeper rise and extended lagging tail;
                // Gamma(k=5, theta = tau_true / 5) has exact mean = k * theta = tau_true
                let theta = (tau_true_days / 5.0).max(dt_days);
                let x = tau / theta;
                if x > 0.0 {
                    x.powi(4) * (-x).exp()
                } else {
                    0.0
                }
            }
        };
        raw.push(val);
    }

    // Normalize integral = 1
    let sum_raw: f64 = raw.iter().sum::<f64>() * dt_days;
    if sum_raw <= 0.0 {
        // Fallback delta at nearest bin to tau_true
        let idx = ((tau_true_days / dt_days).round() as usize).min(n_k - 1);
        raw[idx] = 1.0 / dt_days;
        return taus.into_iter().zip(raw).collect();
    }
    for v in &mut raw {
        *v /= sum_raw;
    }

    // Fine-scale tau grid slightly if discretization shifted centroid by > 0.5%
    let mean_tau: f64 = taus
        .iter()
        .zip(raw.iter())
        .map(|(t, p)| t * p * dt_days)
        .sum();
    if mean_tau > 0.0 && (mean_tau - tau_true_days).abs() / tau_true_days > 0.015 {
        let scale = tau_true_days / mean_tau;
        let mut rescaled = vec![0.0_f64; n_k];
        for k in 0..n_k {
            let t_src = taus[k] / scale;
            let f_idx = t_src / dt_days;
            let i0 = (f_idx.floor() as isize).clamp(0, (n_k - 1) as isize) as usize;
            let i1 = (i0 + 1).min(n_k - 1);
            let frac = (f_idx - i0 as f64).clamp(0.0, 1.0);
            rescaled[k] = raw[i0] * (1.0 - frac) + raw[i1] * frac;
        }
        let s2: f64 = rescaled.iter().sum::<f64>() * dt_days;
        if s2 > 0.0 {
            for v in &mut rescaled {
                *v /= s2;
            }
            raw = rescaled;
        }
    }

    taus.into_iter().zip(raw).collect()
}

/// Linearly interpolate sorted `(x, y)` series at query `xq`; returns `None` outside `[x[0], x[n-1]]`.
#[inline]
fn linear_interp_in_bounds(xs: &[f64], ys: &[f64], xq: f64) -> Option<f64> {
    let n = xs.len();
    if n < 2 || xq < xs[0] || xq > xs[n - 1] {
        return None;
    }
    let idx = xs.partition_point(|&v| v < xq);
    Some(linear_interp_at_idx(xs, ys, xq, idx))
}

#[inline]
fn linear_interp_at_idx(xs: &[f64], ys: &[f64], xq: f64, idx: usize) -> f64 {
    let n = xs.len();
    if idx == 0 {
        return ys[0];
    }
    if idx >= n {
        return ys[n - 1];
    }
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let dx = x1 - x0;
    if dx.abs() < 1.0e-12 {
        0.5 * (ys[idx - 1] + ys[idx])
    } else {
        let w = (xq - x0) / dx;
        ys[idx - 1] * (1.0 - w) + ys[idx] * w
    }
}

/// Reusable scratch buffers for zero-allocation ICCF bootstrap evaluations.
struct IccfScratch {
    a_buf: Vec<f64>,
    b_buf: Vec<f64>,
    r_buf: Vec<f64>,
}

impl IccfScratch {
    fn with_capacity(n_epochs: usize, n_lags: usize) -> Self {
        Self {
            a_buf: Vec::with_capacity(n_epochs),
            b_buf: Vec::with_capacity(n_epochs),
            r_buf: Vec::with_capacity(n_lags.max(21)),
        }
    }
}

/// Evaluate the two-way interpolated Pearson correlation `(r1, r2)` at a single `lag`.
/// When `sorted` is true, uses an O(N) monotonically advancing cursor instead of O(N log N) binary search.
#[inline]
#[allow(clippy::too_many_arguments)]
fn eval_iccf_lag(
    t_cont: &[f64],
    f_cont: &[f64],
    t_line: &[f64],
    f_line: &[f64],
    lag: f64,
    sorted: bool,
    a_buf: &mut Vec<f64>,
    b_buf: &mut Vec<f64>,
) -> (f64, f64) {
    // Direction 1: interpolate line at t_cont + lag
    a_buf.clear();
    b_buf.clear();
    let n_line = t_line.len();
    if sorted && n_line >= 2 {
        let lo = t_line[0];
        let hi = t_line[n_line - 1];
        let mut cursor = 0usize;
        for i in 0..t_cont.len() {
            let xq = t_cont[i] + lag;
            if xq < lo {
                continue;
            }
            if xq > hi {
                break;
            }
            while cursor < n_line && t_line[cursor] < xq {
                cursor += 1;
            }
            a_buf.push(f_cont[i]);
            b_buf.push(linear_interp_at_idx(t_line, f_line, xq, cursor));
        }
    } else {
        for i in 0..t_cont.len() {
            if let Some(yl) = linear_interp_in_bounds(t_line, f_line, t_cont[i] + lag) {
                a_buf.push(f_cont[i]);
                b_buf.push(yl);
            }
        }
    }
    let r1 = pearson_r(a_buf, b_buf);

    // Direction 2: interpolate continuum at t_line - lag
    a_buf.clear();
    b_buf.clear();
    let n_cont = t_cont.len();
    if sorted && n_cont >= 2 {
        let lo = t_cont[0];
        let hi = t_cont[n_cont - 1];
        let mut cursor = 0usize;
        for j in 0..t_line.len() {
            let xq = t_line[j] - lag;
            if xq < lo {
                continue;
            }
            if xq > hi {
                break;
            }
            while cursor < n_cont && t_cont[cursor] < xq {
                cursor += 1;
            }
            a_buf.push(linear_interp_at_idx(t_cont, f_cont, xq, cursor));
            b_buf.push(f_line[j]);
        }
    } else {
        for j in 0..t_line.len() {
            if let Some(yc) = linear_interp_in_bounds(t_cont, f_cont, t_line[j] - lag) {
                a_buf.push(yc);
                b_buf.push(f_line[j]);
            }
        }
    }
    let r2 = pearson_r(a_buf, b_buf);
    (r1, r2)
}

/// Centroid-only ICCF helper reusing `scratch` buffers (zero heap allocations in bootstrap loops).
#[allow(clippy::too_many_arguments)]
fn compute_iccf_centroid_with_scratch(
    t_cont: &[f64],
    f_cont: &[f64],
    t_line: &[f64],
    f_line: &[f64],
    lag_min: f64,
    lag_max: f64,
    n_lags: usize,
    scratch: &mut IccfScratch,
) -> f64 {
    let n_grid = n_lags.max(21);
    let dlag = (lag_max - lag_min) / (n_grid - 1) as f64;
    let sorted = t_cont.windows(2).all(|w| w[0] <= w[1])
        && t_line.windows(2).all(|w| w[0] <= w[1]);

    scratch.r_buf.clear();
    let mut best_idx = 0usize;
    let mut r_max = f64::NEG_INFINITY;

    for k in 0..n_grid {
        let lag = lag_min + k as f64 * dlag;
        let (r1, r2) = eval_iccf_lag(
            t_cont,
            f_cont,
            t_line,
            f_line,
            lag,
            sorted,
            &mut scratch.a_buf,
            &mut scratch.b_buf,
        );
        let r_avg = 0.5 * (r1 + r2);
        if r_avg > r_max {
            r_max = r_avg;
            best_idx = k;
        }
        scratch.r_buf.push(r_avg);
    }

    if !r_max.is_finite() {
        r_max = 0.0;
    }
    let tau_peak = lag_min + best_idx as f64 * dlag;
    let thresh = 0.80 * r_max;

    let mut left = best_idx;
    while left > 0 && scratch.r_buf[left - 1] >= thresh {
        left -= 1;
    }
    let mut right = best_idx;
    while right + 1 < n_grid && scratch.r_buf[right + 1] >= thresh {
        right += 1;
    }
    let mut w_sum = 0.0;
    let mut tw_sum = 0.0;
    for (k, &r_val) in scratch.r_buf.iter().enumerate().take(right + 1).skip(left) {
        let w = r_val.max(0.0);
        w_sum += w;
        tw_sum += (lag_min + k as f64 * dlag) * w;
    }
    if w_sum > 0.0 {
        tw_sum / w_sum
    } else {
        tau_peak
    }
}

/// Pearson correlation coefficient between matched `(a, b)` vectors.
fn pearson_r(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    if n < 5 {
        return 0.0;
    }
    let inv = 1.0 / n as f64;
    let mean_a = a.iter().take(n).sum::<f64>() * inv;
    let mean_b = b.iter().take(n).sum::<f64>() * inv;
    let mut num = 0.0;
    let mut da2 = 0.0;
    let mut db2 = 0.0;
    for i in 0..n {
        let da = a[i] - mean_a;
        let db = b[i] - mean_b;
        num += da * db;
        da2 += da * da;
        db2 += db * db;
    }
    let denom = (da2 * db2).sqrt();
    if denom > 1.0e-15 {
        (num / denom).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Exact Peterson et al. (1998) Interpolated Cross-Correlation Function $\mathrm{ICCF}(\tau)$
/// evaluated at a grid of lags, returning `(iccf_points, tau_peak, tau_cent, r_max)`.
pub fn compute_iccf(
    t_cont: &[f64],
    f_cont: &[f64],
    t_line: &[f64],
    f_line: &[f64],
    lag_min: f64,
    lag_max: f64,
    n_lags: usize,
) -> (Vec<IccfPoint>, f64, f64, f64) {
    let n_grid = n_lags.max(21);
    let dlag = (lag_max - lag_min) / (n_grid - 1) as f64;
    let mut pts = Vec::with_capacity(n_grid);
    let mut a_buf = Vec::with_capacity(t_cont.len().max(t_line.len()));
    let mut b_buf = Vec::with_capacity(t_cont.len().max(t_line.len()));

    let mut best_idx = 0usize;
    let mut r_max = f64::NEG_INFINITY;
    let sorted = t_cont.windows(2).all(|w| w[0] <= w[1])
        && t_line.windows(2).all(|w| w[0] <= w[1]);

    for k in 0..n_grid {
        let lag = lag_min + k as f64 * dlag;
        let (r1, r2) = eval_iccf_lag(
            t_cont,
            f_cont,
            t_line,
            f_line,
            lag,
            sorted,
            &mut a_buf,
            &mut b_buf,
        );

        let r_avg = 0.5 * (r1 + r2);
        if r_avg > r_max {
            r_max = r_avg;
            best_idx = k;
        }
        pts.push(IccfPoint {
            lag_days: lag,
            r_iccf: r_avg,
            r_line_interp: r1,
            r_cont_interp: r2,
        });
    }

    if !r_max.is_finite() {
        r_max = 0.0;
    }
    let tau_peak = pts[best_idx].lag_days;
    let thresh = 0.80 * r_max;

    // Contiguous peak region around best_idx with r_iccf >= 0.8 * r_max (Peterson+98 standard)
    let mut left = best_idx;
    while left > 0 && pts[left - 1].r_iccf >= thresh {
        left -= 1;
    }
    let mut right = best_idx;
    while right + 1 < pts.len() && pts[right + 1].r_iccf >= thresh {
        right += 1;
    }
    let mut w_sum = 0.0;
    let mut tw_sum = 0.0;
    for p in &pts[left..=right] {
        let w = p.r_iccf.max(0.0);
        w_sum += w;
        tw_sum += p.lag_days * w;
    }
    let tau_cent = if w_sum > 0.0 {
        tw_sum / w_sum
    } else {
        tau_peak
    };

    (pts, tau_peak, tau_cent, r_max)
}

/// Curated reverberation-mapped AGN anchors from Bentz et al. (2013) & GRAVITY (2018).
pub fn builtin_rm_anchors() -> Vec<BentzAnchorPoint> {
    vec![
        BentzAnchorPoint {
            name: "NGC 4051".into(),
            log_l5100: 41.88,
            r_blr_days: 1.9,
            r_blr_err_days: 0.5,
            log_m_bh: 6.13,
            reference: "Bentz+13".into(),
        },
        BentzAnchorPoint {
            name: "NGC 4151".into(),
            log_l5100: 42.09,
            r_blr_days: 6.6,
            r_blr_err_days: 1.0,
            log_m_bh: 7.56,
            reference: "Bentz+13".into(),
        },
        BentzAnchorPoint {
            name: "NGC 5548".into(),
            log_l5100: 43.30,
            r_blr_days: 18.0,
            r_blr_err_days: 1.6,
            log_m_bh: 7.72,
            reference: "Bentz+13 / De Rosa+15".into(),
        },
        BentzAnchorPoint {
            name: "Mrk 509".into(),
            log_l5100: 44.19,
            r_blr_days: 79.6,
            r_blr_err_days: 5.8,
            log_m_bh: 8.05,
            reference: "Bentz+13".into(),
        },
        BentzAnchorPoint {
            name: "Ark 120".into(),
            log_l5100: 43.87,
            r_blr_days: 39.5,
            r_blr_err_days: 8.2,
            log_m_bh: 8.07,
            reference: "Bentz+13".into(),
        },
        BentzAnchorPoint {
            name: "3C 273".into(),
            log_l5100: 45.92,
            r_blr_days: 146.8,
            r_blr_err_days: 12.0,
            log_m_bh: 8.48,
            reference: "GRAVITY+18 / Zhang+19".into(),
        },
        BentzAnchorPoint {
            name: "PG 0026+129".into(),
            log_l5100: 44.97,
            r_blr_days: 111.0,
            r_blr_err_days: 26.0,
            log_m_bh: 8.49,
            reference: "Bentz+13".into(),
        },
    ]
}

/// Run full DRW continuum + BLR transfer-function convolution + Peterson+98 ICCF lag recovery
/// & virial SMBH mass estimation.
pub fn compute_blr_reverberation(req: &ReverberationRequest) -> ReverberationResult {
    let t0 = Instant::now();

    let log_m_bh_true = req.log_m_bh.clamp(5.0, 10.5);
    let m_bh_true_msun = 10.0_f64.powf(log_m_bh_true);
    let log_l5100 = req.log_l5100.clamp(41.0, 47.0);
    let l5100_erg_s = 10.0_f64.powf(log_l5100);
    let tau_bentz = bentz13_r_blr_days(l5100_erg_s);
    let is_civ = req.line_species.trim().eq_ignore_ascii_case("civ")
        || req.line_species.trim().eq_ignore_ascii_case("c iv");
    let line_species = if is_civ {
        "C IV 1549 A".to_string()
    } else {
        "Hbeta 4861 A".to_string()
    };

    let tau_true = req
        .tau_blr_override_days
        .filter(|v| v.is_finite() && *v > 0.5)
        .unwrap_or_else(|| if is_civ { (0.48 * tau_bentz).max(1.5) } else { tau_bentz })
        .clamp(1.0, 600.0);

    let virial_f = req.virial_factor_f.clamp(0.5, 8.0);
    let inc_deg = req.inclination_deg.clamp(8.0, 82.0);
    let n_epochs = req.n_epochs.clamp(45, 240);
    let noise_frac = req.noise_frac.clamp(0.002, 0.08);

    // Campaign duration spans >= 18 * tau_true so ICCF has plenty of independent DRW features
    let duration_days = (18.0 * tau_true).max(120.0);
    let n_fine = 540usize;
    let dt_fine = duration_days / (n_fine - 1) as f64;
    let burn_steps = ((4.0 * tau_true) / dt_fine).ceil() as usize + 32;
    let total_steps = burn_steps + n_fine;

    // DRW parameters: timescale tau_drw ~ 1.8 * tau_true gives crisp multi-peak structure
    let drw_tau_days = (1.8 * tau_true).max(12.0);
    let drw_sigma_frac = 0.16_f64;
    let phi = (-dt_fine / drw_tau_days).exp();
    let step_sigma = drw_sigma_frac * (1.0 - phi * phi).max(0.0).sqrt();

    let mut rng = SplitMix64::new(req.seed);
    let mut drw_full = Vec::with_capacity(total_steps);
    let mut x = 0.0_f64;
    for _ in 0..total_steps {
        x = x * phi + step_sigma * rng.next_normal();
        drw_full.push((1.0 + x).clamp(0.35, 2.2));
    }

    // Build geometric transfer function Psi(tau) and convolve continuum -> broad line
    let kernel = build_transfer_kernel(req.geometry, tau_true, inc_deg, dt_fine);
    let k_len = kernel.len();

    let mut model_time_days = Vec::with_capacity(n_fine);
    let mut model_continuum = Vec::with_capacity(n_fine);
    let mut model_line = Vec::with_capacity(n_fine);

    for i in 0..n_fine {
        let idx = burn_steps + i;
        model_time_days.push(i as f64 * dt_fine);
        model_continuum.push(drw_full[idx]);
        let mut conv = 0.0_f64;
        for (k, &(_tk, psi)) in kernel.iter().enumerate() {
            let src = idx.saturating_sub(k);
            conv += drw_full[src] * psi;
        }
        model_line.push(conv * dt_fine);
    }

    // Normalize both model curves to unit mean for clean visual comparison
    let inv_n_fine = 1.0 / n_fine as f64;
    let inv_mean_c = 1.0 / (model_continuum.iter().sum::<f64>() * inv_n_fine).max(1e-9);
    let inv_mean_l = 1.0 / (model_line.iter().sum::<f64>() * inv_n_fine).max(1e-9);
    for i in 0..n_fine {
        model_continuum[i] *= inv_mean_c;
        model_line[i] *= inv_mean_l;
    }

    // Sample monitoring cadence epochs with small realistic irregularity & photometric error
    let cadence = duration_days / (n_epochs - 1) as f64;
    let mut time_days = Vec::with_capacity(n_epochs);
    let mut continuum_flux = Vec::with_capacity(n_epochs);
    let mut continuum_err = Vec::with_capacity(n_epochs);
    let mut line_flux = Vec::with_capacity(n_epochs);
    let mut line_err = Vec::with_capacity(n_epochs);

    for e in 0..n_epochs {
        let jitter = if e == 0 || e + 1 == n_epochs {
            0.0
        } else {
            (rng.next_f64() - 0.5) * 0.25 * cadence
        };
        let t_obs = (e as f64 * cadence + jitter).clamp(0.0, duration_days);
        let c_true = linear_interp_in_bounds(&model_time_days, &model_continuum, t_obs)
            .unwrap_or(1.0);
        let l_true =
            linear_interp_in_bounds(&model_time_days, &model_line, t_obs).unwrap_or(1.0);
        let c_sig = (noise_frac * c_true).max(0.002);
        let l_sig = (noise_frac * 1.15 * l_true).max(0.002);
        time_days.push(t_obs);
        continuum_flux.push((c_true + c_sig * rng.next_normal()).max(0.1));
        continuum_err.push(c_sig);
        line_flux.push((l_true + l_sig * rng.next_normal()).max(0.1));
        line_err.push(l_sig);
    }

    // Compute exact Peterson+98 ICCF over [-0.45 * tau_true, +2.45 * tau_true]
    let lag_min = -0.45 * tau_true;
    let lag_max = 2.45 * tau_true;
    let n_lags = 181usize;
    let (iccf, tau_peak_days, tau_cent_days, r_max_iccf) = compute_iccf(
        &time_days,
        &continuum_flux,
        &time_days,
        &line_flux,
        lag_min,
        lag_max,
        n_lags,
    );

    // Fast deterministic 28-realization FR/RSS bootstrap for tau_cent_err_days
    let n_boot = 28usize;
    let mut boot_cents = Vec::with_capacity(n_boot);
    let mut b_tc = Vec::with_capacity(n_epochs);
    let mut b_fc = Vec::with_capacity(n_epochs);
    let mut b_fl = Vec::with_capacity(n_epochs);
    let mut keep_idx = Vec::with_capacity(n_epochs);
    let mut iccf_scratch = IccfScratch::with_capacity(n_epochs, 91);
    for _ in 0..n_boot {
        keep_idx.clear();
        for _ in 0..n_epochs {
            let pick = (rng.next_u64() as usize) % n_epochs;
            keep_idx.push(pick);
        }
        keep_idx.sort_unstable();
        keep_idx.dedup();
        if keep_idx.len() < 12 {
            continue;
        }
        b_tc.clear();
        b_fc.clear();
        b_fl.clear();
        for &idx in &keep_idx {
            b_tc.push(time_days[idx]);
            b_fc.push(continuum_flux[idx] + continuum_err[idx] * rng.next_normal());
            b_fl.push(line_flux[idx] + line_err[idx] * rng.next_normal());
        }
        let tc = compute_iccf_centroid_with_scratch(
            &b_tc,
            &b_fc,
            &b_tc,
            &b_fl,
            lag_min,
            lag_max,
            91,
            &mut iccf_scratch,
        );
        if tc.is_finite() {
            boot_cents.push(tc);
        }
    }
    let tau_cent_err_days = if boot_cents.len() >= 4 {
        let m = boot_cents.iter().sum::<f64>() / boot_cents.len() as f64;
        let var = boot_cents
            .iter()
            .map(|v| (v - m) * (v - m))
            .sum::<f64>()
            / (boot_cents.len() - 1) as f64;
        var.sqrt().max(0.15 * cadence)
    } else {
        0.5 * cadence
    };

    // Virial velocity dispersion Delta V consistent with true SMBH mass & injected tau_true:
    // M_BH = f * (c * tau_BLR * DeltaV^2) / G  =>  DeltaV = sqrt(G * M_BH / (f * c * tau_true))
    let r_true_cm = C_CGS * tau_true * DAY_S;
    let delta_v_cm_s = ((G_CGS * m_bh_true_msun * M_SUN_G) / (virial_f * r_true_cm))
        .max(1.0e14)
        .sqrt();
    let delta_v_sigma_kms = delta_v_cm_s * 1.0e-5;
    let fwhm_kms = delta_v_sigma_kms * 2.355;

    // Recovered virial SMBH mass from ICCF centroid lag tau_cent:
    let r_rec_cm = C_CGS * tau_cent_days.max(0.1) * DAY_S;
    let m_bh_vir_msun = (virial_f * r_rec_cm * delta_v_cm_s * delta_v_cm_s) / (G_CGS * M_SUN_G);
    let log_m_bh_virial = m_bh_vir_msun.max(1.0e4).log10();
    let rel_tau_err = (tau_cent_err_days / tau_cent_days.max(0.1)).clamp(0.01, 0.8);
    let log_m_bh_virial_err = (rel_tau_err / std::f64::consts::LN_10).hypot(0.06);
    let lag_recovery_rel_err = (tau_cent_days - tau_true).abs() / tau_true;

    // Downsample transfer function to clean <= 120 points for JSON/UI
    let stride = (k_len / 120).max(1);
    let transfer_fn: Vec<TransferFunctionPoint> = kernel
        .iter()
        .step_by(stride)
        .map(|&(tau_days, psi)| TransferFunctionPoint { tau_days, psi })
        .collect();

    // Bentz+13 curve points across log L_5100 in [41.5, 46.5] via exact geometric recurrence
    let mut bentz_curve_log_l5100 = Vec::with_capacity(41);
    let mut bentz_curve_r_days = Vec::with_capacity(41);
    let d_ll = 5.0 / 40.0;
    let r_bentz_step = 10.0_f64.powf(0.533 * d_ll);
    let mut r_bentz_cur = 10.0_f64.powf(1.527 + 0.533 * (41.5 - 44.0));
    for i in 0..41 {
        let ll = 41.5 + (i as f64) * d_ll;
        bentz_curve_log_l5100.push(ll);
        bentz_curve_r_days.push(r_bentz_cur);
        r_bentz_cur *= r_bentz_step;
    }

    ReverberationResult {
        geometry: req.geometry.id().to_string(),
        geometry_label: req.geometry.label().to_string(),
        line_species,
        log_m_bh_true,
        log_l5100,
        tau_true_days: tau_true,
        tau_bentz13_days: tau_bentz,
        tau_peak_days,
        tau_cent_days,
        tau_cent_err_days,
        r_max_iccf,
        lag_recovery_rel_err,
        virial_factor_f: virial_f,
        delta_v_sigma_kms,
        fwhm_kms,
        log_m_bh_virial,
        log_m_bh_virial_err,
        drw_tau_days,
        drw_sigma_frac,
        time_days,
        continuum_flux,
        continuum_err,
        line_flux,
        line_err,
        model_time_days,
        model_continuum,
        model_line,
        transfer_fn,
        iccf,
        bentz_curve_log_l5100,
        bentz_curve_r_days,
        rm_anchors: builtin_rm_anchors(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Tab 3 & 4: SMBH-Host Scaling Relations & Feedback Energetics
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnScalingRequest {
    /// Target SMBH mass $\log_{10}(M_{\rm BH}/M_\odot)$ (overridden if `use_active_snapshot` finds `PartType5`).
    pub log_m_bh: f64,
    /// Host stellar mass $\log_{10}(M_\star/M_\odot)$.
    pub log_m_star: f64,
    /// Host halo mass $\log_{10}(M_{200c}/M_\odot)$.
    pub log_m_halo: f64,
    /// Host stellar velocity dispersion $\sigma_*$ [$\mathrm{km\,s^{-1}}$].
    pub sigma_star_kms: f64,
    /// Kerr spin $a_*$ (controls Blandford-Znajek kinetic jet efficiency).
    pub spin_a: f64,
    /// Eddington ratio $\lambda_{\rm Edd}$ (if `None`, computed from Bondi-Hoyle rate).
    pub eddington_ratio: Option<f64>,
    /// Ambient core electron density $n_e$ [$\mathrm{cm}^{-3}$].
    pub ambient_ne_cm3: f64,
    /// Ambient core gas temperature $T_{\rm gas}$ [K].
    pub ambient_temp_k: f64,
    /// Relative gas-SMBH velocity $v_{\rm rel}$ [$\mathrm{km\,s^{-1}}$].
    pub v_rel_kms: f64,
    /// Gas cooling luminosity $L_{\rm cool}$ [$\mathrm{erg\,s^{-1}}$] (optional override).
    pub l_cool_override_erg_s: Option<f64>,
    /// Whether to extract SMBH/host quantities from the active loaded simulation snapshot when present.
    pub use_active_snapshot: bool,
    /// Optional label for target galaxy.
    pub target_label: Option<String>,
}

impl Default for AgnScalingRequest {
    fn default() -> Self {
        Self {
            log_m_bh: 8.50,
            log_m_star: 10.90,
            log_m_halo: 12.60,
            sigma_star_kms: 205.0,
            spin_a: 0.70,
            eddington_ratio: Some(0.02),
            ambient_ne_cm3: 0.08,
            ambient_temp_k: 1.5e7,
            v_rel_kms: 45.0,
            l_cool_override_erg_s: None,
            use_active_snapshot: false,
            target_label: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScalingTrackPoint {
    pub x: f64,
    pub y: f64,
    pub y_lo: f64,
    pub y_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeedbackRegimePoint {
    pub log_m_bh: f64,
    pub log_m_star: f64,
    pub chi_kin_weinberger: f64,
    pub p_jet_erg_s: f64,
    pub p_rad_erg_s: f64,
    pub l_cool_erg_s: f64,
    pub e_agn_over_e_bind: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnBenchmarkObject {
    pub id: String,
    pub name: String,
    pub category: String,
    pub category_label: String,
    pub redshift: f64,
    pub log_m_bh: f64,
    pub log_m_bh_err: f64,
    pub log_m_star: f64,
    pub sigma_star_kms: f64,
    pub eddington_ratio: f64,
    pub spin_a: f64,
    pub inclination_deg: f64,
    pub radio_loudness: f64,
    pub tau_blr_days: Option<f64>,
    pub log_l5100: Option<f64>,
    pub p_jet_erg_s: Option<f64>,
    pub l_cool_erg_s: Option<f64>,
    pub reference: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnBibtexRef {
    pub key: String,
    pub citation: String,
    pub year: u16,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnBenchmarksBundle {
    pub objects: Vec<AgnBenchmarkObject>,
    pub rm_anchors: Vec<BentzAnchorPoint>,
    pub references: Vec<AgnBibtexRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgnScalingResult {
    pub target_label: String,
    pub from_active_snapshot: bool,
    pub log_m_bh: f64,
    pub log_m_star: f64,
    pub log_m_halo: f64,
    pub sigma_star_kms: f64,
    pub spin_a: f64,
    pub eddington_ratio: f64,
    pub m_bh_over_m_star: f64,
    pub delta_m_sigma_dex: f64,
    pub delta_m_mstar_reines_dex: f64,
    pub delta_m_mstar_kh13_dex: f64,
    pub is_overmassive_jwst_regime: bool,
    /// Bondi-Hoyle accretion diagnostics
    pub ambient_ne_cm3: f64,
    pub ambient_temp_k: f64,
    pub sound_speed_kms: f64,
    pub r_bondi_pc: f64,
    pub mdot_bondi_msun_yr: f64,
    pub mdot_edd_msun_yr: f64,
    pub lambda_bondi: f64,
    /// Weinberger+17 mode switch & heating vs cooling
    pub chi_kin_threshold: f64,
    pub feedback_mode: String,
    pub feedback_mode_label: String,
    pub eta_radiative: f64,
    pub eta_kinetic_bz: f64,
    pub l_bol_erg_s: f64,
    pub p_rad_feedback_erg_s: f64,
    pub p_jet_erg_s: f64,
    pub l_cool_erg_s: f64,
    pub p_jet_over_l_cool: f64,
    pub t_cool_gyr: f64,
    pub cooling_balance_status: String,
    /// Quenching energetics (E_AGN / E_bind)
    pub e_agn_cum_erg: f64,
    pub e_bind_gas_erg: f64,
    pub e_agn_over_e_bind: f64,
    pub quenching_status: String,
    /// Reference scaling curves
    pub kh13_m_sigma_track: Vec<ScalingTrackPoint>,
    pub reines15_m_mstar_track: Vec<ScalingTrackPoint>,
    pub kh13_m_bulge_track: Vec<ScalingTrackPoint>,
    pub jwst_highz_m_mstar_track: Vec<ScalingTrackPoint>,
    /// Mass-sequence feedback energetics track
    pub feedback_track: Vec<FeedbackRegimePoint>,
    pub elapsed_ms: f64,
}

/// Curated observational benchmarks spanning EHT, GRAVITY, Bentz+13 RM, Kormendy & Ho (2013),
/// and JWST High-$z$ Overmassive BHs / Little Red Dots.
pub fn get_agn_benchmarks() -> AgnBenchmarksBundle {
    let objects = vec![
        AgnBenchmarkObject {
            id: "eht_m87".into(),
            name: "M87* (EHT)".into(),
            category: "eht_gravity".into(),
            category_label: "EHT / GRAVITY Direct".into(),
            redshift: 0.0043,
            log_m_bh: 9.81,
            log_m_bh_err: 0.05,
            log_m_star: 11.78,
            sigma_star_kms: 320.0,
            eddington_ratio: 2.0e-5,
            spin_a: 0.90,
            inclination_deg: 17.0,
            radio_loudness: 4500.0,
            tau_blr_days: None,
            log_l5100: Some(41.8),
            p_jet_erg_s: Some(1.2e44),
            l_cool_erg_s: Some(3.2e43),
            reference: "EHT Collaboration (2019)".into(),
            notes: "Virgo BCG with relativistic M87 jet and 6.5e9 Msun shadow".into(),
        },
        AgnBenchmarkObject {
            id: "eht_sgra".into(),
            name: "Sgr A* (EHT)".into(),
            category: "eht_gravity".into(),
            category_label: "EHT / GRAVITY Direct".into(),
            redshift: 0.0,
            log_m_bh: 6.63,
            log_m_bh_err: 0.01,
            log_m_star: 10.78,
            sigma_star_kms: 105.0,
            eddington_ratio: 1.0e-7,
            spin_a: 0.50,
            inclination_deg: 30.0,
            radio_loudness: 12.0,
            tau_blr_days: None,
            log_l5100: None,
            p_jet_erg_s: Some(1.0e38),
            l_cool_erg_s: Some(2.0e39),
            reference: "EHT (2022) / GRAVITY (2019)".into(),
            notes: "Milky Way quiescent RIAF SMBH (4.3e6 Msun)".into(),
        },
        AgnBenchmarkObject {
            id: "gravity_3c273".into(),
            name: "3C 273 (GRAVITY)".into(),
            category: "eht_gravity".into(),
            category_label: "EHT / GRAVITY Direct".into(),
            redshift: 0.158,
            log_m_bh: 8.48,
            log_m_bh_err: 0.15,
            log_m_star: 11.30,
            sigma_star_kms: 210.0,
            eddington_ratio: 0.35,
            spin_a: 0.90,
            inclination_deg: 12.0,
            radio_loudness: 1800.0,
            tau_blr_days: Some(146.8),
            log_l5100: Some(45.92),
            p_jet_erg_s: Some(4.0e45),
            l_cool_erg_s: Some(2.0e44),
            reference: "GRAVITY Collaboration (2018)".into(),
            notes: "VLTI interferometrically resolved Pa-alpha BLR & radio-loud QSO".into(),
        },
        AgnBenchmarkObject {
            id: "rm_ngc5548".into(),
            name: "NGC 5548 (RM)".into(),
            category: "rm_local".into(),
            category_label: "Local RM / Seyfert".into(),
            redshift: 0.017,
            log_m_bh: 7.72,
            log_m_bh_err: 0.06,
            log_m_star: 10.70,
            sigma_star_kms: 195.0,
            eddington_ratio: 0.035,
            spin_a: 0.70,
            inclination_deg: 30.0,
            radio_loudness: 1.2,
            tau_blr_days: Some(18.0),
            log_l5100: Some(43.30),
            p_jet_erg_s: Some(3.0e41),
            l_cool_erg_s: Some(1.0e41),
            reference: "Bentz+13 / STORM De Rosa+15".into(),
            notes: "Benchmark Seyfert 1 reverberation-mapping anchor".into(),
        },
        AgnBenchmarkObject {
            id: "rm_ngc4151".into(),
            name: "NGC 4151".into(),
            category: "rm_local".into(),
            category_label: "Local RM / Seyfert".into(),
            redshift: 0.0033,
            log_m_bh: 7.56,
            log_m_bh_err: 0.05,
            log_m_star: 10.45,
            sigma_star_kms: 116.0,
            eddington_ratio: 0.012,
            spin_a: 0.80,
            inclination_deg: 42.0,
            radio_loudness: 1.5,
            tau_blr_days: Some(6.6),
            log_l5100: Some(42.09),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Bentz et al. (2013)".into(),
            notes: "Nearby Seyfert 1.5 with dual RM and stellar-dynamical BH mass".into(),
        },
        AgnBenchmarkObject {
            id: "rm_mrk509".into(),
            name: "Mrk 509".into(),
            category: "rm_local".into(),
            category_label: "Local RM / Seyfert".into(),
            redshift: 0.034,
            log_m_bh: 8.05,
            log_m_bh_err: 0.05,
            log_m_star: 10.95,
            sigma_star_kms: 184.0,
            eddington_ratio: 0.14,
            spin_a: 0.75,
            inclination_deg: 24.0,
            radio_loudness: 1.8,
            tau_blr_days: Some(79.6),
            log_l5100: Some(44.19),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Bentz et al. (2013)".into(),
            notes: "Luminous local Seyfert 1 / low-z quasar".into(),
        },
        AgnBenchmarkObject {
            id: "kh13_m31".into(),
            name: "M31 (Andromeda)".into(),
            category: "kh13_local".into(),
            category_label: "Kormendy & Ho (2013)".into(),
            redshift: 0.0,
            log_m_bh: 8.15,
            log_m_bh_err: 0.12,
            log_m_star: 10.85,
            sigma_star_kms: 169.0,
            eddington_ratio: 1.0e-7,
            spin_a: 0.50,
            inclination_deg: 77.0,
            radio_loudness: 0.5,
            tau_blr_days: None,
            log_l5100: None,
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Kormendy & Ho (2013)".into(),
            notes: "Local spiral classical bulge dynamical anchor".into(),
        },
        AgnBenchmarkObject {
            id: "kh13_ngc1275".into(),
            name: "Perseus NGC 1275".into(),
            category: "kh13_local".into(),
            category_label: "Kormendy & Ho (2013)".into(),
            redshift: 0.0176,
            log_m_bh: 8.95,
            log_m_bh_err: 0.18,
            log_m_star: 11.55,
            sigma_star_kms: 259.0,
            eddington_ratio: 0.004,
            spin_a: 0.85,
            inclination_deg: 35.0,
            radio_loudness: 3200.0,
            tau_blr_days: None,
            log_l5100: None,
            p_jet_erg_s: Some(1.5e45),
            l_cool_erg_s: Some(1.0e45),
            reference: "Fabian+06 / KH13".into(),
            notes: "Prototypical cool-core cluster BCG in kinetic jet-cooling balance".into(),
        },
        AgnBenchmarkObject {
            id: "kh13_holm15a".into(),
            name: "Holm 15A (Abell 85)".into(),
            category: "kh13_local".into(),
            category_label: "Kormendy & Ho (2013)".into(),
            redshift: 0.055,
            log_m_bh: 10.60,
            log_m_bh_err: 0.08,
            log_m_star: 12.15,
            sigma_star_kms: 346.0,
            eddington_ratio: 1.0e-5,
            spin_a: 0.80,
            inclination_deg: 45.0,
            radio_loudness: 80.0,
            tau_blr_days: None,
            log_l5100: None,
            p_jet_erg_s: Some(3.0e44),
            l_cool_erg_s: Some(4.0e44),
            reference: "Mehrgan et al. (2019)".into(),
            notes: "Ultramassive core-scoured BCG black hole (4e10 Msun)".into(),
        },
        AgnBenchmarkObject {
            id: "jwst_gnz11".into(),
            name: "GN-z11 (z=10.6)".into(),
            category: "jwst_highz".into(),
            category_label: "JWST High-z / LRD".into(),
            redshift: 10.60,
            log_m_bh: 6.20,
            log_m_bh_err: 0.30,
            log_m_star: 8.90,
            sigma_star_kms: 74.0,
            eddington_ratio: 4.0,
            spin_a: 0.70,
            inclination_deg: 22.0,
            radio_loudness: 0.8,
            tau_blr_days: None,
            log_l5100: Some(44.2),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Maiolino et al. (2024)".into(),
            notes: "JWST/NIRSpec super-Eddington overmassive BH at z=10.6".into(),
        },
        AgnBenchmarkObject {
            id: "jwst_ceers1019".into(),
            name: "CEERS-1019 (z=8.68)".into(),
            category: "jwst_highz".into(),
            category_label: "JWST High-z / LRD".into(),
            redshift: 8.68,
            log_m_bh: 6.95,
            log_m_bh_err: 0.30,
            log_m_star: 9.50,
            sigma_star_kms: 96.0,
            eddington_ratio: 1.2,
            spin_a: 0.65,
            inclination_deg: 28.0,
            radio_loudness: 1.0,
            tau_blr_days: None,
            log_l5100: Some(44.5),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Larson et al. (2023)".into(),
            notes: "Broad H-beta AGN at z=8.68 sitting >1 dex above local M_BH-M_*".into(),
        },
        AgnBenchmarkObject {
            id: "jwst_uhz1".into(),
            name: "UHZ1 (z=10.1)".into(),
            category: "jwst_highz".into(),
            category_label: "JWST High-z / LRD".into(),
            redshift: 10.10,
            log_m_bh: 7.60,
            log_m_bh_err: 0.30,
            log_m_star: 8.15,
            sigma_star_kms: 82.0,
            eddington_ratio: 1.0,
            spin_a: 0.80,
            inclination_deg: 64.0,
            radio_loudness: 1.2,
            tau_blr_days: None,
            log_l5100: Some(44.8),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Bogdan+24 / Natarajan+24".into(),
            notes: "Chandra X-ray + JWST heavy-seed direct-collapse BH candidate (M_BH ~ M_*)".into(),
        },
        AgnBenchmarkObject {
            id: "jwst_lrd_a2744".into(),
            name: "JADES / A2744 LRD (z=7.0)".into(),
            category: "jwst_highz".into(),
            category_label: "JWST High-z / LRD".into(),
            redshift: 7.05,
            log_m_bh: 7.42,
            log_m_bh_err: 0.28,
            log_m_star: 9.10,
            sigma_star_kms: 88.0,
            eddington_ratio: 0.25,
            spin_a: 0.70,
            inclination_deg: 58.0,
            radio_loudness: 0.6,
            tau_blr_days: None,
            log_l5100: Some(44.3),
            p_jet_erg_s: None,
            l_cool_erg_s: None,
            reference: "Matthee+24 / Greene+24".into(),
            notes: "Compact V-shaped SED Little Red Dot with broad H-alpha and dust reddening".into(),
        },
    ];

    let references = vec![
        AgnBibtexRef {
            key: "ShakuraSunyaev1973".into(),
            citation: "Shakura & Sunyaev (1973), A&A, 24, 337".into(),
            year: 1973,
            bibtex: "@ARTICLE{ShakuraSunyaev1973, author={{Shakura}, N.~I. and {Sunyaev}, R.~A.}, title={Black holes in binary systems. Observational appearance}, journal={\\aap}, year=1973, volume=24, pages={337-355}}".into(),
        },
        AgnBibtexRef {
            key: "Bardeen1972".into(),
            citation: "Bardeen, Press & Teukolsky (1972), ApJ, 178, 347".into(),
            year: 1972,
            bibtex: "@ARTICLE{Bardeen1972, author={{Bardeen}, J.~M. and {Press}, W.~H. and {Teukolsky}, S.~A.}, title={Rotating Black Holes: Locally Nonrotating Frames, Energy Extraction, and Scalar Synchrotron Radiation}, journal={\\apj}, year=1972, volume=178, pages={347-370}}".into(),
        },
        AgnBibtexRef {
            key: "Nenkova2008".into(),
            citation: "Nenkova et al. (2008), ApJ, 685, 147".into(),
            year: 2008,
            bibtex: "@ARTICLE{Nenkova2008, author={{Nenkova}, M. et al.}, title={AGN Dusty Tori. I. Handling of Clumpy Media}, journal={\\apj}, year=2008, volume=685, pages={147-159}}".into(),
        },
        AgnBibtexRef {
            key: "Bentz2013".into(),
            citation: "Bentz et al. (2013), ApJ, 767, 149".into(),
            year: 2013,
            bibtex: "@ARTICLE{Bentz2013, author={{Bentz}, M.~C. et al.}, title={The Low-luminosity End of the Radius-Luminosity Relationship for Active Galactic Nuclei}, journal={\\apj}, year=2013, volume=767, pages={149}}".into(),
        },
        AgnBibtexRef {
            key: "KormendyHo2013".into(),
            citation: "Kormendy & Ho (2013), ARA&A, 51, 511".into(),
            year: 2013,
            bibtex: "@ARTICLE{KormendyHo2013, author={{Kormendy}, J. and {Ho}, L.~C.}, title={Coevolution (Or Not) of Supermassive Black Holes and Host Galaxies}, journal={\\araa}, year=2013, volume=51, pages={511-653}}".into(),
        },
        AgnBibtexRef {
            key: "ReinesVolonteri2015".into(),
            citation: "Reines & Volonteri (2015), ApJ, 813, 82".into(),
            year: 2015,
            bibtex: "@ARTICLE{ReinesVolonteri2015, author={{Reines}, A.~E. and {Volonteri}, M.}, title={Relations between Central Black Hole Mass and Total Galaxy Stellar Mass in the Local Universe}, journal={\\apj}, year=2015, volume=813, pages={82}}".into(),
        },
        AgnBibtexRef {
            key: "LussoRisaliti2016".into(),
            citation: "Lusso & Risaliti (2016), ApJ, 819, 154".into(),
            year: 2016,
            bibtex: "@ARTICLE{LussoRisaliti2016, author={{Lusso}, E. and {Risaliti}, G.}, title={The Tight Relation between X-Ray and Ultraviolet Luminosity of Quasars}, journal={\\apj}, year=2016, volume=819, pages={154}}".into(),
        },
        AgnBibtexRef {
            key: "Weinberger2017".into(),
            citation: "Weinberger et al. (2017), MNRAS, 465, 3291".into(),
            year: 2017,
            bibtex: "@ARTICLE{Weinberger2017, author={{Weinberger}, R. et al.}, title={Simulating galaxy formation with black hole driven thermal and kinetic feedback}, journal={\\mnras}, year=2017, volume=465, pages={3291-3308}}".into(),
        },
        AgnBibtexRef {
            key: "EHT2019".into(),
            citation: "Event Horizon Telescope Collaboration (2019), ApJL, 875, L1".into(),
            year: 2019,
            bibtex: "@ARTICLE{EHT2019, author={{Event Horizon Telescope Collaboration}}, title={First M87 Event Horizon Telescope Results. I. The Shadow of the Supermassive Black Hole}, journal={\\apjl}, year=2019, volume=875, pages={L1}}".into(),
        },
        AgnBibtexRef {
            key: "Pacucci2023".into(),
            citation: "Pacucci et al. (2023), ApJL, 957, L3 / Maiolino et al. (2024)".into(),
            year: 2023,
            bibtex: "@ARTICLE{Pacucci2023, author={{Pacucci}, F. et al.}, title={JWST CEERS and JADES Active Galaxies at z = 4-7 Violate the Local M_BH-M_* Relation at >3sigma}, journal={\\apjl}, year=2023, volume=957, pages={L3}}".into(),
        },
    ];

    AgnBenchmarksBundle {
        objects,
        rm_anchors: builtin_rm_anchors(),
        references,
    }
}

/// Extract SMBH and central hot-gas properties from an active loaded `GasSnapshot` if present.
struct ExtractedSnapshotSmbh {
    label: String,
    redshift: f64,
    log_m_bh: f64,
    log_m_star: f64,
    log_m_halo: f64,
    sigma_star_kms: f64,
    eddington_ratio: Option<f64>,
    ambient_ne_cm3: f64,
    ambient_temp_k: f64,
    cum_egy_erg: Option<f64>,
    l_cool_erg_s: Option<f64>,
}

fn extract_snapshot_smbh(snap: &GasSnapshot) -> ExtractedSnapshotSmbh {
    let center = snap.effective_center_kpc();
    let rvir = snap.meta.rvir_kpc.max(40.0);
    let redshift = if snap.meta.redshift.is_finite() {
        snap.meta.redshift.clamp(0.0, 15.0)
    } else {
        0.0
    };

    // Estimate halo mass from virial radius using cosmological rho_crit(z) = rho_crit,0 * E^2(z)
    let m200 = crate::galaxy_props::infer_m200c_from_rvir(rvir, redshift);
    let log_m_halo = m200.clamp(1.0e10, 5.0e15).log10();

    // Extract stellar mass & velocity dispersion from PartType4 if available
    let (log_m_star, sigma_star_kms) = if let Some(stars) = snap.stars.as_ref() {
        if stars.has_kinematics() && !stars.is_empty() {
            let m_tot: f64 = stars.mass_msun.iter().map(|&m| m.max(0.0) as f64).sum();
            let n = stars.len() as f64;
            let mean_vx = stars.vx_kms.iter().map(|&v| v as f64).sum::<f64>() / n;
            let mean_vy = stars.vy_kms.iter().map(|&v| v as f64).sum::<f64>() / n;
            let mean_vz = stars.vz_kms.iter().map(|&v| v as f64).sum::<f64>() / n;
            let var3d = stars
                .vx_kms
                .iter()
                .zip(stars.vy_kms.iter())
                .zip(stars.vz_kms.iter())
                .map(|((&vx, &vy), &vz)| {
                    (vx as f64 - mean_vx).powi(2)
                        + (vy as f64 - mean_vy).powi(2)
                        + (vz as f64 - mean_vz).powi(2)
                })
                .sum::<f64>()
                / n;
            let sig_1d = (var3d / 3.0).sqrt().clamp(35.0, 420.0);
            (m_tot.clamp(1.0e8, 5.0e12).log10(), sig_1d)
        } else {
            let lm = (log_m_halo - 1.75).clamp(9.0, 12.1);
            let sig = (150.0 * 10.0_f64.powf(0.28 * (lm - 10.5))).clamp(45.0, 380.0);
            (lm, sig)
        }
    } else {
        let lm = (log_m_halo - 1.75).clamp(9.0, 12.1);
        let sig = (150.0 * 10.0_f64.powf(0.28 * (lm - 10.5))).clamp(45.0, 380.0);
        (lm, sig)
    };

    // Extract primary SMBH from PartType5 if populated
    let (log_m_bh, edd_opt, cum_egy_opt) = if let Some(bhs) = snap.black_holes.as_ref() {
        if let Some((idx, &m_max)) = bhs
            .mass_msun
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
        {
            let m_bh = (m_max as f64).clamp(1.0e5, 5.0e10);
            let edd = bhs
                .eddington_ratio
                .get(idx)
                .copied()
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v as f64);
            let eth = bhs.cum_egy_therm.get(idx).copied().unwrap_or(0.0) as f64;
            let ekin = bhs.cum_egy_kin.get(idx).copied().unwrap_or(0.0) as f64;
            let etot = (eth + ekin) * 1.0e53;
            (
                m_bh.log10(),
                edd,
                if etot > 1.0e54 { Some(etot) } else { None },
            )
        } else {
            (kormendy_ho_m_sigma(sigma_star_kms).clamp(5.8, 10.2), None, None)
        }
    } else {
        (kormendy_ho_m_sigma(sigma_star_kms).clamp(5.8, 10.2), None, None)
    };

    // Sample central hot gas (r < 0.15 * rvir) for ambient n_e, T, and cooling luminosity
    let r_core = (0.15 * rvir).max(8.0);
    let r_core2 = r_core * r_core;
    let mut ne_sum = 0.0_f64;
    let mut t_sum = 0.0_f64;
    let mut w_sum = 0.0_f64;
    let mut l_cool_acc = 0.0_f64;

    let n_cells = snap.len();
    let stride = (n_cells / 8192).max(1);
    let mut i = 0usize;
    while i < n_cells {
        let dx = snap.x_kpc[i] as f64 - center[0];
        let dy = snap.y_kpc[i] as f64 - center[1];
        let dz = snap.z_kpc[i] as f64 - center[2];
        let r2 = dx * dx + dy * dy + dz * dz;
        if r2 <= r_core2 {
            let nh = (snap.nh_cm3[i] as f64).max(1.0e-7);
            let tk = (snap.temp_k[i] as f64).max(1.0e4);
            let mass_g = (snap.mass_msun[i] as f64).max(1.0) * M_SUN_G;
            let ne = if snap.ne_cm3.len() == n_cells && snap.ne_cm3[i] > 0.0 {
                snap.ne_cm3[i] as f64
            } else {
                1.16 * nh
            };
            if tk >= 2.0e5 {
                ne_sum += ne * mass_g;
                t_sum += tk * mass_g;
                w_sum += mass_g;
                // Bremsstrahlung + metal-line cooling Lambda(T) ~ 2.4e-27 * sqrt(T) + 6e-23 * (T/1e6)^-0.7
                let lambda_cgs = 2.4e-27 * tk.sqrt() + 4.5e-23 * (tk / 1.0e6).powf(-0.7).min(8.0);
                let vol_cm3 = mass_g / (1.143 * M_PROTON_G * ne).max(1.0e-34);
                l_cool_acc += (stride as f64) * ne * ne * lambda_cgs * vol_cm3;
            }
        }
        i += stride;
    }

    let (ambient_ne, ambient_t) = if w_sum > 0.0 {
        (
            (ne_sum / w_sum).clamp(1.0e-4, 5.0),
            (t_sum / w_sum).clamp(5.0e5, 2.0e8),
        )
    } else {
        (0.05, 1.0e7)
    };

    ExtractedSnapshotSmbh {
        label: snap.meta.name.clone(),
        redshift,
        log_m_bh,
        log_m_star,
        log_m_halo,
        sigma_star_kms,
        eddington_ratio: edd_opt,
        ambient_ne_cm3: ambient_ne,
        ambient_temp_k: ambient_t,
        cum_egy_erg: cum_egy_opt,
        l_cool_erg_s: if l_cool_acc > 1.0e39 {
            Some(l_cool_acc.clamp(1.0e40, 5.0e46))
        } else {
            None
        },
    }
}

/// Compute SMBH-host scaling offsets, Bondi-Hoyle accretion rate, Weinberger+17 mode switch,
/// cooling vs kinetic-jet power balance, and $E_{\rm AGN}/E_{\rm bind}$ quenching energetics.
pub fn compute_agn_scaling_and_feedback(
    active_snapshot: Option<&GasSnapshot>,
    req: &AgnScalingRequest,
) -> AgnScalingResult {
    let t0 = Instant::now();

    let extracted = if req.use_active_snapshot {
        active_snapshot.map(extract_snapshot_smbh)
    } else {
        None
    };

    let from_active_snapshot = extracted.is_some();
    let (
        target_label,
        halo_redshift,
        log_m_bh,
        log_m_star,
        log_m_halo,
        sigma_star_kms,
        ambient_ne_cm3,
        ambient_temp_k,
        snap_edd,
        snap_cum_egy,
        snap_l_cool,
    ) = if let Some(ex) = extracted {
        (
            req.target_label
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(ex.label),
            ex.redshift,
            ex.log_m_bh,
            ex.log_m_star,
            ex.log_m_halo,
            ex.sigma_star_kms,
            ex.ambient_ne_cm3,
            ex.ambient_temp_k,
            ex.eddington_ratio,
            ex.cum_egy_erg,
            ex.l_cool_erg_s,
        )
    } else {
        (
            req.target_label
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Active AGN Model".to_string()),
            0.0,
            req.log_m_bh.clamp(4.5, 11.0),
            req.log_m_star.clamp(7.5, 12.6),
            req.log_m_halo.clamp(10.0, 15.6),
            req.sigma_star_kms.clamp(25.0, 450.0),
            req.ambient_ne_cm3.clamp(1.0e-5, 20.0),
            req.ambient_temp_k.clamp(1.0e4, 2.0e8),
            None,
            None,
            None,
        )
    };

    let spin_a = req.spin_a.clamp(-0.998, 1.0);
    let m_bh_msun = 10.0_f64.powf(log_m_bh);
    let m_star_msun = 10.0_f64.powf(log_m_star);
    let m_halo_msun = 10.0_f64.powf(log_m_halo);

    // Scaling relation offsets
    let m_bh_over_m_star = m_bh_msun / m_star_msun.max(1.0);
    let pred_m_sigma = kormendy_ho_m_sigma(sigma_star_kms);
    let pred_m_reines = reines_volonteri_m_mstar(log_m_star);
    let pred_m_kh13 = kormendy_ho_m_bulge(log_m_star);
    let delta_m_sigma_dex = log_m_bh - pred_m_sigma;
    let delta_m_mstar_reines_dex = log_m_bh - pred_m_reines;
    let delta_m_mstar_kh13_dex = log_m_bh - pred_m_kh13;
    let is_overmassive_jwst_regime = delta_m_mstar_reines_dex >= 1.0;

    // Bondi-Hoyle accretion rate & Eddington comparison
    let (mdot_bondi_msun_yr, r_bondi_pc, sound_speed_kms) =
        bondi_hoyle_accretion(m_bh_msun, ambient_ne_cm3, ambient_temp_k, req.v_rel_kms);
    let eta_radiative = kerr_radiative_efficiency(spin_a);
    let mdot_edd_msun_yr = eddington_mdot_msun_yr(m_bh_msun, spin_a);
    let lambda_bondi = (mdot_bondi_msun_yr / mdot_edd_msun_yr.max(1.0e-20)).clamp(1.0e-10, 100.0);

    let eddington_ratio = req
        .eddington_ratio
        .or(snap_edd)
        .unwrap_or_else(|| lambda_bondi.clamp(1.0e-7, 2.0))
        .clamp(1.0e-8, 10.0);

    // Weinberger+17 mode switch & Blandford-Znajek kinetic jet efficiency
    let chi_kin_threshold = weinberger17_chi_kin(m_bh_msun);
    let is_kinetic = eddington_ratio < chi_kin_threshold;
    let (feedback_mode, feedback_mode_label) = if is_kinetic {
        (
            "kinetic_jet".to_string(),
            "Kinetic / Radio-Jet Mode".to_string(),
        )
    } else {
        (
            "quasar_thermal".to_string(),
            "Quasar / Radiative Thermal Mode".to_string(),
        )
    };

    let l_edd = eddington_luminosity_erg_s(m_bh_msun);
    let l_bol_erg_s = eddington_ratio * l_edd;
    let mdot_eff_g_s = (eddington_ratio * mdot_edd_msun_yr) * M_SUN_G / YR_S;
    // Radiative thermal coupling efficiency eps_f ~ 0.05 (Di Matteo+05 / Weinberger+17)
    let p_rad_feedback_erg_s = 0.05 * l_bol_erg_s;
    // Blandford-Znajek kinetic jet efficiency scales with a_*^2 up to 0.20 (Tchekhovskoy+11 / Weinberger+17)
    let eta_kinetic_bz = (0.015 + 0.185 * spin_a * spin_a).clamp(0.015, 0.20);
    let p_jet_erg_s = if is_kinetic {
        eta_kinetic_bz * mdot_eff_g_s * C_CGS * C_CGS
    } else {
        // Sub-dominant jet power in quasar mode (scaled down by 0.05)
        0.05 * eta_kinetic_bz * mdot_eff_g_s * C_CGS * C_CGS
    };

    // Ambient core gas cooling luminosity L_cool and cooling time t_cool
    let lambda_cool_cgs =
        2.4e-27 * ambient_temp_k.sqrt() + 4.5e-23 * (ambient_temp_k / 1.0e6).powf(-0.7).min(8.0);
    // Cooling time t_cool = (3/2) * n_tot * k_B * T / (n_e * n_H * Lambda(T))
    let t_cool_s = (3.0 * K_BOLTZ_CGS * ambient_temp_k)
        / (ambient_ne_cm3 * lambda_cool_cgs).max(1.0e-35);
    let t_cool_gyr = (t_cool_s / (1.0e9 * YR_S)).clamp(1.0e-4, 500.0);

    // Core cooling volume radius ~ 0.045 * R_200c (consistent with snapshot redshift)
    let r200_kpc = crate::galaxy_props::infer_rvir_from_m200c(m_halo_msun, halo_redshift).max(1.0);
    let r_cool_cm = (0.045 * r200_kpc).clamp(2.5, 80.0) * KPC_CM;
    let v_core_cm3 = (4.0 / 3.0) * PI * r_cool_cm.powi(3);
    let l_cool_analytic = (ambient_ne_cm3 * ambient_ne_cm3 * lambda_cool_cgs * v_core_cm3)
        .clamp(1.0e39, 1.0e46);
    let l_cool_erg_s = req
        .l_cool_override_erg_s
        .filter(|v| v.is_finite() && *v > 0.0)
        .or(snap_l_cool)
        .unwrap_or(l_cool_analytic);

    let p_jet_over_l_cool = p_jet_erg_s / l_cool_erg_s.max(1.0e36);
    let cooling_balance_status = if (0.5..=5.0).contains(&p_jet_over_l_cool) {
        "Self-Regulated Maintenance".to_string()
    } else if p_jet_over_l_cool > 5.0 {
        "Overheated / Cavity Blowout".to_string()
    } else if !is_kinetic && p_rad_feedback_erg_s >= l_cool_erg_s {
        "Radiative Quasar Heating".to_string()
    } else {
        "Cooling-Dominated Inflow".to_string()
    };

    // Quenching energetics: cumulative E_AGN vs halo gas binding energy E_bind (Terrazas+20 / Zinger+20)
    // E_AGN = eps_fb * eta_eff * M_BH * c^2 (kinetic mode delivers ~2x higher mechanical coupling)
    let eps_cum = if is_kinetic { 0.10 } else { 0.05 };
    let e_agn_cum_erg = snap_cum_egy.unwrap_or_else(|| {
        eps_cum * eta_radiative.max(0.08) * m_bh_msun * M_SUN_G * C_CGS * C_CGS
    });
    // Halo gas binding energy: E_bind = f_b * (G * M_200c^2 / R_200c) * 0.5
    let f_baryon = 0.157_f64;
    let r200_cm = r200_kpc * KPC_CM;
    let m200_g = m_halo_msun * M_SUN_G;
    let e_bind_gas_erg = (0.5 * f_baryon * G_CGS * m200_g * m200_g / r200_cm).max(1.0e54);
    let e_agn_over_e_bind = e_agn_cum_erg / e_bind_gas_erg;

    let quenching_status = if e_agn_over_e_bind >= 1.5 {
        "Quenched (E_AGN > E_bind)".to_string()
    } else if e_agn_over_e_bind >= 0.5 {
        "Green Valley Transition".to_string()
    } else {
        "Star-Forming (Halo Bound)".to_string()
    };

    // Build scaling relation reference tracks for Tab 3 (geometric recurrence for sigma,
    // exact linear progression in log10(sigma) for Kormendy & Ho 2013 M-sigma)
    let mut kh13_m_sigma_track = Vec::with_capacity(35);
    let d_log_sig = (2.62 - 1.65) / 34.0;
    let sig_step = 10.0_f64.powf(d_log_sig);
    let mut sig = 10.0_f64.powf(1.65);
    let mut y_kh_sig = kormendy_ho_m_sigma(sig);
    let dy_kh_sig = 4.38 * d_log_sig;
    for _ in 0..35 {
        kh13_m_sigma_track.push(ScalingTrackPoint {
            x: sig,
            y: y_kh_sig,
            y_lo: y_kh_sig - 0.29,
            y_hi: y_kh_sig + 0.29,
        });
        sig *= sig_step;
        y_kh_sig += dy_kh_sig;
    }

    let mut reines15_m_mstar_track = Vec::with_capacity(35);
    let mut kh13_m_bulge_track = Vec::with_capacity(35);
    let mut jwst_highz_m_mstar_track = Vec::with_capacity(35);
    for i in 0..35 {
        let lm = 8.0 + (i as f64 / 34.0) * 4.3; // log M_* in [8.0, 12.3]
        let y_rv = reines_volonteri_m_mstar(lm);
        reines15_m_mstar_track.push(ScalingTrackPoint {
            x: lm,
            y: y_rv,
            y_lo: y_rv - 0.55,
            y_hi: y_rv + 0.55,
        });
        let y_kh = kormendy_ho_m_bulge(lm);
        kh13_m_bulge_track.push(ScalingTrackPoint {
            x: lm,
            y: y_kh,
            y_lo: y_kh - 0.28,
            y_hi: y_kh + 0.28,
        });
        let y_jwst = jwst_highz_overmassive_m_mstar(lm);
        jwst_highz_m_mstar_track.push(ScalingTrackPoint {
            x: lm,
            y: y_jwst,
            y_lo: y_jwst - 0.55,
            y_hi: y_jwst + 0.55,
        });
    }

    // Build mass-sequence feedback energetics track across log M_star in [9.0, 12.1] for Tab 4
    // Smoothly transitions from star-forming Reines+15 disks (low M_*) to KH13 bulges/BCGs (high M_*)
    // following Terrazas et al. (2020) / Zinger et al. (2020) & Behroozi et al. (2013) SHMR.
    let mut feedback_track = Vec::with_capacity(36);
    let inv_032 = 1.0 / 0.32;
    let inv_eta_c2 = 1.0 / (eta_radiative * C_CGS * C_CGS);
    let yr_over_msun = YR_S / M_SUN_G;
    let msun_over_yr_c2 = (M_SUN_G / YR_S) * C_CGS * C_CGS;
    let eta_rad_eff_msun_c2 = eta_radiative.max(0.08) * M_SUN_G * C_CGS * C_CGS;
    let four_thirds_pi = (4.0 / 3.0) * PI;
    let half_fb_g = 0.5 * f_baryon * G_CGS;
    for i in 0..36 {
        let frac = i as f64 / 35.0;
        let lmstar = 9.0 + frac * 3.1; // [9.0, 12.1]
        // Smooth bulge-dominance transition around log M_* = 10.5
        let w_bulge = 1.0 / (1.0 + (-(lmstar - 10.45) * inv_032).exp());
        let lmbh = (1.0 - w_bulge) * reines_volonteri_m_mstar(lmstar)
            + w_bulge * kormendy_ho_m_bulge(lmstar);
        let mbh = 10.0_f64.powf(lmbh);
        // Approximate Behroozi+13 SHMR (halo mass rises gently below knee, steeper above knee)
        let lmhalo = if lmstar < 10.55 {
            12.05 + 0.62 * (lmstar - 10.55)
        } else {
            12.05 + 1.38 * (lmstar - 10.55)
        }
        .clamp(11.1, 14.8);
        let mhalo = 10.0_f64.powf(lmhalo);
        let chi_k = weinberger17_chi_kin(mbh);
        let r200_i = crate::cosmology::planck18_r200c_kpc(mhalo, halo_redshift).max(1.0);
        // Canonical Planck18 T_200c(M_200c, z) virial gas temperature
        let t_vir_i = crate::cosmology::planck18_t200c_k(mhalo, halo_redshift).clamp(3.0e5, 1.2e8);
        let ne_i = (0.015 * (mhalo * 1.0e-12).powf(0.32)).clamp(2.0e-3, 0.25);
        let (mdot_b_i, _, _) = bondi_hoyle_accretion(mbh, ne_i, t_vir_i, 40.0);
        let l_edd_i = eddington_luminosity_erg_s(mbh);
        let mdot_e_i = l_edd_i * inv_eta_c2 * yr_over_msun;
        let lam_i = (mdot_b_i / mdot_e_i.max(1e-20)).clamp(1.0e-6, 1.0);
        let p_jet_i = eta_kinetic_bz * (lam_i * mdot_e_i) * msun_over_yr_c2;
        let p_rad_i = 0.05 * lam_i * l_edd_i;
        let lam_c_i = 2.4e-27 * t_vir_i.sqrt() + 4.5e-23 * (t_vir_i * 1.0e-6).powf(-0.7).min(8.0);
        let rc_i = (0.045 * r200_i).clamp(2.5, 80.0) * KPC_CM;
        let l_cool_i = (ne_i * ne_i * lam_c_i * four_thirds_pi * rc_i.powi(3))
            .clamp(1.0e39, 1.0e46);
        let eps_i = 0.03 + 0.07 * w_bulge;
        let e_agn_i = eps_i * eta_rad_eff_msun_c2 * mbh;
        let mhalo_g = mhalo * M_SUN_G;
        let e_bind_i = (half_fb_g * mhalo_g * mhalo_g / (r200_i * KPC_CM)).max(1.0e54);
        feedback_track.push(FeedbackRegimePoint {
            log_m_bh: lmbh,
            log_m_star: lmstar,
            chi_kin_weinberger: chi_k,
            p_jet_erg_s: p_jet_i,
            p_rad_erg_s: p_rad_i,
            l_cool_erg_s: l_cool_i,
            e_agn_over_e_bind: e_agn_i / e_bind_i,
        });
    }

    AgnScalingResult {
        target_label,
        from_active_snapshot,
        log_m_bh,
        log_m_star,
        log_m_halo,
        sigma_star_kms,
        spin_a,
        eddington_ratio,
        m_bh_over_m_star,
        delta_m_sigma_dex,
        delta_m_mstar_reines_dex,
        delta_m_mstar_kh13_dex,
        is_overmassive_jwst_regime,
        ambient_ne_cm3,
        ambient_temp_k,
        sound_speed_kms,
        r_bondi_pc,
        mdot_bondi_msun_yr,
        mdot_edd_msun_yr,
        lambda_bondi,
        chi_kin_threshold,
        feedback_mode,
        feedback_mode_label,
        eta_radiative,
        eta_kinetic_bz,
        l_bol_erg_s,
        p_rad_feedback_erg_s,
        p_jet_erg_s,
        l_cool_erg_s,
        p_jet_over_l_cool,
        t_cool_gyr,
        cooling_balance_status,
        e_agn_cum_erg,
        e_bind_gas_erg,
        e_agn_over_e_bind,
        quenching_status,
        kh13_m_sigma_track,
        reines15_m_mstar_track,
        kh13_m_bulge_track,
        jwst_highz_m_mstar_track,
        feedback_track,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Publication CSV & ApJ `deluxetable*` LaTeX Exporters
// ---------------------------------------------------------------------------

/// Export AGN SED, BLR reverberation mapping, and SMBH-host feedback summary as clean CSV.
pub fn format_agn_csv(
    sed: Option<&AgnSedResult>,
    reverb: Option<&ReverberationResult>,
    scaling: Option<&AgnScalingResult>,
) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# Cosmic Gas Studio - Wave 52A AGN & SMBH Observatory Export\n");

    if let Some(s) = sed {
        let _ = writeln!(
            out,
            "# SED_SUMMARY: label=\"{}\", log_M_BH={:.3}, lambda_Edd={:.4e}, spin_a={:.3}, inc_deg={:.1}, r_ISCO_rg={:.3}, eta={:.4}, L_Edd={:.4e}, L_bol={:.4e}, alpha_OX={:.3}, type=\"{}\"",
            s.label, s.log_m_bh, s.eddington_ratio, s.spin_a, s.inclination_deg,
            s.r_isco_rg, s.eta_radiative, s.l_edd_erg_s, s.l_bol_erg_s, s.alpha_ox, s.agn_type
        );
        out.push_str("section,lambda_um,nu_hz,nu_lnu_total_obs,nu_lnu_disk_obs,nu_lnu_torus,nu_lnu_corona_obs,nu_lnu_radio_jet\n");
        let stride = (s.lambda_um.len() / 60).max(1);
        for i in (0..s.lambda_um.len()).step_by(stride) {
            let _ = writeln!(
                out,
                "sed,{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e}",
                s.lambda_um[i],
                s.nu_hz[i],
                s.nu_lnu_total_obs[i],
                s.nu_lnu_disk_obs[i],
                s.nu_lnu_torus[i],
                s.nu_lnu_corona_obs[i],
                s.nu_lnu_radio_jet[i],
            );
        }
    }

    if let Some(r) = reverb {
        let _ = writeln!(
            out,
            "# REVERBERATION_SUMMARY: geometry={}, line=\"{}\", tau_true_d={:.3}, tau_cent_d={:.3}, tau_err_d={:.3}, r_max={:.4}, rel_err={:.4}, log_M_BH_true={:.3}, log_M_BH_vir={:.3}, FWHM_kms={:.1}",
            r.geometry, r.line_species, r.tau_true_days, r.tau_cent_days, r.tau_cent_err_days,
            r.r_max_iccf, r.lag_recovery_rel_err, r.log_m_bh_true, r.log_m_bh_virial, r.fwhm_kms
        );
        out.push_str("section,lag_days,r_iccf,r_line_interp,r_cont_interp\n");
        let stride = (r.iccf.len() / 60).max(1);
        for p in r.iccf.iter().step_by(stride) {
            let _ = writeln!(
                out,
                "iccf,{:.4},{:.5},{:.5},{:.5}",
                p.lag_days, p.r_iccf, p.r_line_interp, p.r_cont_interp
            );
        }
    }

    if let Some(sc) = scaling {
        let _ = writeln!(
            out,
            "# SCALING_FEEDBACK_SUMMARY: target=\"{}\", log_M_BH={:.3}, log_M_star={:.3}, sigma_kms={:.1}, dM_sigma_dex={:.3}, dM_Mstar_RV15_dex={:.3}, Mdot_Bondi={:.4e}, R_Bondi_pc={:.3}, mode={}, P_jet={:.4e}, L_cool={:.4e}, P_jet_over_L_cool={:.3}, E_AGN_over_E_bind={:.3}",
            sc.target_label, sc.log_m_bh, sc.log_m_star, sc.sigma_star_kms,
            sc.delta_m_sigma_dex, sc.delta_m_mstar_reines_dex,
            sc.mdot_bondi_msun_yr, sc.r_bondi_pc, sc.feedback_mode,
            sc.p_jet_erg_s, sc.l_cool_erg_s, sc.p_jet_over_l_cool, sc.e_agn_over_e_bind
        );
    }

    out
}

/// Export ApJ `deluxetable*` LaTeX summary table for AGN disk/torus SED, BLR reverberation lag,
/// and SMBH-host feedback energetics.
pub fn format_agn_apj_latex(
    sed: Option<&AgnSedResult>,
    reverb: Option<&ReverberationResult>,
    scaling: Option<&AgnScalingResult>,
) -> String {
    let mut out = String::with_capacity(3072);
    out.push_str("\\begin{deluxetable*}{llcl}\n");
    out.push_str("\\tablecaption{AGN Accretion Disk, BLR Reverberation Mapping, and SMBH--Host Feedback Diagnostics\\label{tab:agn_smbh}}\n");
    out.push_str("\\tablewidth{0pt}\n");
    out.push_str("\\tablehead{\\colhead{Module} & \\colhead{Physical Quantity} & \\colhead{Value} & \\colhead{Units / Notes}}\n");
    out.push_str("\\startdata\n");

    if let Some(s) = sed {
        let _ = writeln!(
            out,
            "Accretion Disk & $\\log_{{10}}(M_{{\\rm BH}}/M_\\odot)$ & ${:.2}$ & $a_* = {:.3}$, $r_{{\\rm ISCO}} = {:.2}\\,r_g$ \\\\",
            s.log_m_bh, s.spin_a, s.r_isco_rg
        );
        let _ = writeln!(
            out,
            "Accretion Disk & Radiative Efficiency $\\eta(a_*)$ & ${:.4}$ & Novikov--Thorne (1973) \\\\",
            s.eta_radiative
        );
        let edd_exp = s.l_edd_erg_s.log10().floor() as i32;
        let bol_exp = s.l_bol_erg_s.log10().floor() as i32;
        let _ = writeln!(
            out,
            "Accretion Disk & $L_{{\\rm Edd}}$ / $L_{{\\rm bol}}$ & ${:.2} \\times 10^{{{}}}$ / ${:.2} \\times 10^{{{}}}$ & $\\mathrm{{erg\\,s^{{-1}}}}$ ($\\lambda_{{\\rm Edd}} = {:.3}$) \\\\",
            s.l_edd_erg_s / 10.0_f64.powi(edd_exp),
            edd_exp,
            s.l_bol_erg_s / 10.0_f64.powi(bol_exp),
            bol_exp,
            s.eddington_ratio
        );
        let _ = writeln!(
            out,
            "Torus \\& Corona & $\\alpha_{{\\rm OX}}$ / $A_V$ & ${:.3}$ / ${:.2}$ & mag ({}, $i = {:.0}^\\circ$) \\\\",
            s.alpha_ox, s.a_v_mag, s.agn_type, s.inclination_deg
        );
    }

    if let Some(r) = reverb {
        let _ = writeln!(
            out,
            "BLR Reverberation & Injected / ICCF Centroid Lag $\\tau_{{\\rm cent}}$ & ${:.2}$ / ${:.2} \\pm {:.2}$ & days ({}, $r_{{\\max}} = {:.3}$) \\\\",
            r.tau_true_days, r.tau_cent_days, r.tau_cent_err_days, r.geometry_label, r.r_max_iccf
        );
        let _ = writeln!(
            out,
            "BLR Reverberation & Virial $\\log_{{10}}(M_{{\\rm BH,vir}}/M_\\odot)$ & ${:.2} \\pm {:.2}$ & $f = {:.2}$, $\\mathrm{{FWHM}} = {:.0}\\,\\mathrm{{km\\,s^{{-1}}}}$ \\\\",
            r.log_m_bh_virial, r.log_m_bh_virial_err, r.virial_factor_f, r.fwhm_kms
        );
    }

    if let Some(sc) = scaling {
        let _ = writeln!(
            out,
            "SMBH--Host Scaling & $\\Delta M_{{\\rm BH}}(\\sigma_*)$ / $\\Delta M_{{\\rm BH}}(M_\\star)$ & ${:+.2}$ / ${:+.2}$ & dex (KH13 / RV15) \\\\",
            sc.delta_m_sigma_dex, sc.delta_m_mstar_reines_dex
        );
        let _ = writeln!(
            out,
            "Bondi \\& Feedback & $\\dot{{M}}_{{\\rm Bondi}}$ / $R_{{\\rm Bondi}}$ & ${:.2e}$ / ${:.2}$ & $M_\\odot\\,\\mathrm{{yr^{{-1}}}}$ / pc ({}) \\\\",
            sc.mdot_bondi_msun_yr, sc.r_bondi_pc, sc.feedback_mode_label
        );
        let _ = writeln!(
            out,
            "Heating Balance & $P_{{\\rm jet}}/L_{{\\rm cool}}$ & ${:.2}$ & {} ($t_{{\\rm cool}} = {:.2}\\,\\mathrm{{Gyr}}$) \\\\",
            sc.p_jet_over_l_cool, sc.cooling_balance_status, sc.t_cool_gyr
        );
        let _ = writeln!(
            out,
            "Quenching Balance & $E_{{\\rm AGN}}/E_{{\\rm bind}}$ & ${:.2}$ & {} \\\\",
            sc.e_agn_over_e_bind, sc.quenching_status
        );
    }

    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Generated by Cosmic Gas Studio Wave 52A Pure-Rust AGN/SMBH Observatory.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_exact_eddington_luminosity() {
        let expected_per_msun = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS;
        let l1 = eddington_luminosity_erg_s(1.0);
        assert!(
            (l1 - expected_per_msun).abs() / expected_per_msun < 1.0e-12,
            "L_Edd(1 Msun) must equal 4 pi G Msun m_p c / sigma_T ({expected_per_msun:.6e}), got {l1:.6e}"
        );
        assert!(
            (l1 - 1.257_104e38).abs() / 1.257_104e38 < 1.0e-5,
            "L_Edd(1 Msun) expected ~1.257104e38 erg/s, got {l1:.6e}"
        );
        let l8 = eddington_luminosity_erg_s(1.0e8);
        let expected_l8 = expected_per_msun * 1.0e8;
        assert!(
            (l8 - expected_l8).abs() / expected_l8 < 1.0e-12,
            "L_Edd(1e8 Msun) expected {expected_l8:.6e} erg/s, got {l8:.6e}"
        );
        let sed = compute_agn_sed(&AgnSedRequest {
            log_m_bh: 9.0,
            eddington_ratio: 0.1,
            ..Default::default()
        });
        let expected_l9 = expected_per_msun * 1.0e9;
        assert!((sed.l_edd_erg_s - expected_l9).abs() / expected_l9 < 1.0e-10);
        assert!((sed.l_bol_erg_s - 0.1 * expected_l9).abs() / (0.1 * expected_l9) < 1.0e-10);
    }

    #[test]
    fn test_kerr_spin_isco_and_monotonic_efficiency() {
        // Exact Schwarzschild limits
        let r0 = kerr_r_isco_rg(0.0);
        let eta0 = kerr_radiative_efficiency(0.0);
        assert!((r0 - 6.0).abs() < 1.0e-9, "Schwarzschild r_ISCO = 6, got {r0}");
        assert!(
            (eta0 - 0.057190958).abs() < 1.0e-5,
            "Schwarzschild eta = 0.0572, got {eta0}"
        );

        // Thorne (1974) a* = 0.998 and maximal Kerr a* = 1.0
        let r998 = kerr_r_isco_rg(0.998);
        let eta998 = kerr_radiative_efficiency(0.998);
        assert!(
            (r998 - 1.237).abs() < 0.01,
            "Kerr a*=0.998 r_ISCO ~ 1.237, got {r998}"
        );
        assert!(
            (eta998 - 0.3208).abs() < 0.005,
            "Kerr a*=0.998 eta ~ 0.321, got {eta998}"
        );

        let r1 = kerr_r_isco_rg(1.0);
        let eta1 = kerr_radiative_efficiency(1.0);
        assert!((r1 - 1.0).abs() < 1.0e-9, "Maximal Kerr r_ISCO = 1, got {r1}");
        assert!(
            (eta1 - 0.42264973).abs() < 1.0e-5,
            "Maximal Kerr eta = 0.4226, got {eta1}"
        );

        // Strictly monotonic across [-0.998, 1.0]
        let spins = [-0.998, -0.5, 0.0, 0.3, 0.7, 0.9, 0.99, 0.998, 1.0];
        for pair in spins.windows(2) {
            let e_lo = kerr_radiative_efficiency(pair[0]);
            let e_hi = kerr_radiative_efficiency(pair[1]);
            assert!(
                e_hi > e_lo,
                "eta(a*) must be strictly monotonic: eta({})={} >= eta({})={}",
                pair[0],
                e_lo,
                pair[1],
                e_hi
            );
            assert!(kerr_r_isco_rg(pair[1]) < kerr_r_isco_rg(pair[0]));
        }
    }

    #[test]
    fn test_sed_type1_vs_type2_obscuration_and_finiteness() {
        let type1 = compute_agn_sed(&AgnSedRequest {
            log_m_bh: 8.5,
            eddington_ratio: 0.2,
            spin_a: 0.7,
            inclination_deg: 15.0,
            ..Default::default()
        });
        let type2 = compute_agn_sed(&AgnSedRequest {
            log_m_bh: 8.5,
            eddington_ratio: 0.2,
            spin_a: 0.7,
            inclination_deg: 80.0,
            ..Default::default()
        });

        assert!(type1.agn_type.contains("Type 1"));
        assert!(type2.agn_type.contains("Type 2"));
        assert!(type2.a_v_mag > type1.a_v_mag + 10.0);
        // UV 2500 A must be strongly attenuated in Type 2 vs Type 1
        let uv1 = type1
            .bands
            .iter()
            .find(|b| b.id == "uv_2500")
            .unwrap()
            .nu_lnu_obs_erg_s;
        let uv2 = type2
            .bands
            .iter()
            .find(|b| b.id == "uv_2500")
            .unwrap()
            .nu_lnu_obs_erg_s;
        assert!(uv1 > uv2 * 10.0, "Type 2 UV must be heavily obscured: {uv1} vs {uv2}");
        assert!(type1.alpha_ox < -1.0 && type1.alpha_ox > -2.0);
        assert!(type1.nu_lnu_total_obs.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(type2.nu_lnu_total_obs.iter().all(|v| v.is_finite() && *v >= 0.0));
    }

    #[test]
    fn test_drw_iccf_reverberation_lag_recovery_within_10_percent() {
        for geom in [
            BlrGeometry::ThinShell,
            BlrGeometry::KeplerianDisk,
            BlrGeometry::BiconicalOutflow,
        ] {
            let res = compute_blr_reverberation(&ReverberationRequest {
                log_m_bh: 7.72,
                log_l5100: 43.55,
                tau_blr_override_days: Some(25.0),
                geometry: geom,
                line_species: "Hbeta".into(),
                virial_factor_f: 4.31,
                inclination_deg: 30.0,
                n_epochs: 120,
                noise_frac: 0.015,
                seed: 52_001,
            });
            assert!(
                res.lag_recovery_rel_err < 0.10,
                "Geometry {:?}: ICCF recovered tau_cent={:.2}d vs injected tau_true={:.2}d (rel err {:.1}% >= 10%)",
                geom,
                res.tau_cent_days,
                res.tau_true_days,
                res.lag_recovery_rel_err * 100.0
            );
            assert!(
                res.r_max_iccf > 0.75,
                "Geometry {:?}: expected strong ICCF correlation, got {:.3}",
                geom,
                res.r_max_iccf
            );
            assert!(
                (res.log_m_bh_virial - res.log_m_bh_true).abs() < 0.08,
                "Geometry {:?}: virial log M_BH {:.3} too far from true {:.3}",
                geom,
                res.log_m_bh_virial,
                res.log_m_bh_true
            );
        }
    }

    #[test]
    fn test_scaling_bondi_and_exporters() {
        let sed = compute_agn_sed(&AgnSedRequest::default());
        let rev = compute_blr_reverberation(&ReverberationRequest::default());
        let sc = compute_agn_scaling_and_feedback(None, &AgnScalingRequest::default());

        assert!(sc.mdot_bondi_msun_yr > 0.0 && sc.mdot_bondi_msun_yr.is_finite());
        assert!(sc.r_bondi_pc > 0.0 && sc.r_bondi_pc.is_finite());
        assert!(sc.p_jet_erg_s > 0.0 && sc.l_cool_erg_s > 0.0);
        assert!(sc.e_agn_over_e_bind > 0.0 && sc.e_agn_over_e_bind.is_finite());

        let csv = format_agn_csv(Some(&sed), Some(&rev), Some(&sc));
        assert!(csv.contains("SED_SUMMARY"));
        assert!(csv.contains("REVERBERATION_SUMMARY"));
        assert!(csv.contains("SCALING_FEEDBACK_SUMMARY"));

        let tex = format_agn_apj_latex(Some(&sed), Some(&rev), Some(&sc));
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_snapshot_smbh_halo_mass_and_binding_energy_include_ez2_evolution() {
        let base = GasSnapshot::generate_for_object("m31", None, None, Some(400.0), 64);
        let make_snap = |redshift: f64| -> GasSnapshot {
            let mut snap = base.clone();
            snap.meta.name = format!("test_z{redshift}");
            snap.meta.redshift = redshift;
            snap.meta.rvir_kpc = 100.0;
            snap
        };

        let req = AgnScalingRequest {
            use_active_snapshot: true,
            ..Default::default()
        };
        let res_z0 = compute_agn_scaling_and_feedback(Some(&make_snap(0.0)), &req);
        let res_z2 = compute_agn_scaling_and_feedback(Some(&make_snap(2.0)), &req);

        // Canonical Planck 2018 E^2(z) = Omega_m * (1+z)^3 + Omega_Lambda
        let ez2_z2 =
            crate::cosmology::PLANCK18_OMEGA_M * 3.0_f64.powi(3) + crate::cosmology::PLANCK18_OMEGA_L;
        let m_ratio = 10.0_f64.powf(res_z2.log_m_halo - res_z0.log_m_halo);
        assert!(
            ((m_ratio - ez2_z2) / ez2_z2).abs() < 1e-4,
            "M_200c(z=2)/M_200c(z=0) at fixed R_vir should equal E^2(2)={ez2_z2:.4}, got {m_ratio:.4}"
        );

        // At fixed R_200c = 100 kpc, E_bind ~ M_200c^2 / R_200c scales as E^4(z)
        let ebind_ratio = res_z2.e_bind_gas_erg / res_z0.e_bind_gas_erg;
        let ez4_z2 = ez2_z2 * ez2_z2;
        assert!(
            ((ebind_ratio - ez4_z2) / ez4_z2).abs() < 1e-4,
            "E_bind(z=2)/E_bind(z=0) at fixed R_vir should equal E^4(2)={ez4_z2:.4}, got {ebind_ratio:.4}"
        );
    }

    #[test]
    fn test_agn_disk_inclination_projection_conserves_4pi_flux() {
        // Verify Netzer (1987) Eddington limb-darkened projection f(mu) = (6/7) * mu * (1 + 2*mu):
        // face-on (i = 0 deg, mu = 1) has A_V = 0 and f(1) = 18/7 = 2.5714 (not clamped at 2.0).
        let req_face = AgnSedRequest {
            inclination_deg: 0.0,
            ..Default::default()
        };
        let sed_face = compute_agn_sed(&req_face);
        // Find optical index (~0.5 um) where disk dominates
        let idx = sed_face
            .lambda_um
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                (*a - 0.5)
                    .abs()
                    .partial_cmp(&(*b - 0.5).abs())
                    .unwrap()
            })
            .unwrap()
            .0;
        // nu_lnu_disk_obs = nu_lnu_disk_int * (inc_proj * 1.0 + 0.015) at A_V = 0
        let expected_factor = (18.0 / 7.0) + 0.015;
        let actual_factor = sed_face.nu_lnu_disk_obs[idx] / sed_face.nu_lnu_disk_int[idx];
        assert!(
            (actual_factor - expected_factor).abs() < 1e-3,
            "Face-on disk projection factor must be 18/7 + 0.015 = {expected_factor:.4}, got {actual_factor:.4}"
        );

        // Verify 4*pi hemispherical flux conservation: int_0^1 f(mu) dmu = 1.0
        let n_mu = 200usize;
        let dmu = 1.0 / n_mu as f64;
        let mut integral = 0.0;
        for k in 0..n_mu {
            let mu = (k as f64 + 0.5) * dmu;
            integral += ((6.0 / 7.0) * mu * (1.0 + 2.0 * mu)) * dmu;
        }
        assert!(
            (integral - 1.0).abs() < 1e-4,
            "Hemispherical average of Eddington limb-darkened projection must be 1.0, got {integral:.6}"
        );
    }

    #[test]
    fn test_iccf_monotonic_cursor_and_scratch_centroid_parity() {
        let n = 64usize;
        let t_cont: Vec<f64> = (0..n).map(|i| i as f64 * 1.5).collect();
        let f_cont: Vec<f64> = t_cont
            .iter()
            .map(|&t| 1.0 + 0.3 * (t / 7.0).sin() + 0.15 * (t / 13.0).cos())
            .collect();
        let t_line: Vec<f64> = (0..n).map(|i| i as f64 * 1.5 + 0.3).collect();
        let f_line: Vec<f64> = t_line
            .iter()
            .map(|&t| 1.0 + 0.3 * ((t - 12.0) / 7.0).sin() + 0.15 * ((t - 12.0) / 13.0).cos())
            .collect();

        let (pts, _tp, tc_full, _rm) = compute_iccf(&t_cont, &f_cont, &t_line, &f_line, -10.0, 35.0, 91);
        let mut scratch = IccfScratch::with_capacity(n, 91);
        let tc_fast = compute_iccf_centroid_with_scratch(
            &t_cont,
            &f_cont,
            &t_line,
            &f_line,
            -10.0,
            35.0,
            91,
            &mut scratch,
        );
        assert!(
            (tc_fast - tc_full).abs() < 1.0e-12,
            "ICCF scratch centroid mismatch: {tc_fast} vs {tc_full}"
        );
        // Verify cursor-based eval_iccf_lag matches binary-search fallback identically
        let mut a = Vec::new();
        let mut b = Vec::new();
        for p in pts.iter().step_by(9) {
            let (r1_ref, r2_ref) = eval_iccf_lag(
                &t_cont,
                &f_cont,
                &t_line,
                &f_line,
                p.lag_days,
                false,
                &mut a,
                &mut b,
            );
            assert!((p.r_line_interp - r1_ref).abs() < 1.0e-13);
            assert!((p.r_cont_interp - r2_ref).abs() < 1.0e-13);
        }
    }

    #[test]
    fn test_wave93d_agn_smbh_golden_parity() {
        let req = AgnSedRequest {
            log_m_bh: 8.6,
            eddington_ratio: 0.15,
            spin_a: 0.85,
            inclination_deg: 25.0,
            torus_covering_factor: 0.45,
            radio_loudness: 12.0,
            preset_label: Some("Parity AGN".into()),
        };
        let sed = compute_agn_sed(&req);
        let grid = agn_sed_grid();

        // Verify hoisted Planck disk ring integral matches direct planck_b_nu to <= 1e-12
        let m_bh_msun = 10.0_f64.powf(req.log_m_bh);
        let r_g = gravitational_radius_cm(m_bh_msun);
        let r_isco_cm = kerr_r_isco_rg(req.spin_a) * r_g;
        let mdot_g_s = req.eddington_ratio * eddington_mdot_msun_yr(m_bh_msun, req.spin_a) * M_SUN_G / YR_S;
        let pref_t4 = (3.0 * G_CGS * m_bh_msun * M_SUN_G * mdot_g_s) / (8.0 * PI * SIGMA_SB_CGS);
        let ln_r_min = (r_isco_cm * 1.005).ln();
        let ln_r_max = (1.0e4 * r_g).ln();
        let d_ln_r = (ln_r_max - ln_r_min) / 95.0;
        let mut raw_disk = vec![0.0_f64; grid.nu_hz.len()];
        for (i, &nu) in grid.nu_hz.iter().enumerate() {
            let mut l_nu = 0.0;
            for j in 0..96 {
                let r = (ln_r_min + j as f64 * d_ln_r).exp();
                let factor = if r > r_isco_cm { (1.0 - (r_isco_cm / r).sqrt()).max(0.0) } else { 0.0 };
                let t = (pref_t4 * factor / (r * r * r)).max(0.0).powf(0.25);
                if t < 20.0 {
                    continue;
                }
                let w = if j == 0 || j == 95 { 0.5 } else { 1.0 };
                l_nu += w * 4.0 * PI * PI * r * (r * d_ln_r) * planck_b_nu(nu, t);
            }
            raw_disk[i] = (nu * l_nu).max(0.0);
        }
        let mut bol_raw = 0.0;
        for i in 0..(grid.nu_hz.len() - 1) {
            let d_ln_nu = (grid.nu_hz[i + 1] / grid.nu_hz[i]).ln().abs();
            bol_raw += 0.5 * (raw_disk[i] + raw_disk[i + 1]) * d_ln_nu;
        }
        let norm = (0.85 * sed.l_bol_erg_s) / bol_raw;
        for (i, &v_ref_raw) in raw_disk.iter().enumerate() {
            let v_ref = v_ref_raw * norm;
            if v_ref > 1.0e30 {
                let rel = (sed.nu_lnu_disk_int[i] - v_ref).abs() / v_ref;
                assert!(rel < 1.0e-12, "AGN disk parity mismatch at i={i}: rel={rel:.3e}");
            }
        }

        // Verify allocation-free CSV & LaTeX exporters
        let csv = format_agn_csv(Some(&sed), None, None);
        assert!(csv.contains("# SED_SUMMARY:") && csv.contains("sed,"));
        let tex = format_agn_apj_latex(Some(&sed), None, None);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_wave108c_agn_smbh_perf_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1e-30) };

        // 1. Bondi-Hoyle accretion v_eff2 * v_eff2.sqrt() parity vs powf(1.5)
        let (mdot, r_b, cs) = bondi_hoyle_accretion(1.0e8, 0.05, 1.0e7, 120.0);
        let cs_ref = ((5.0 / 3.0) * K_BOLTZ_CGS * 1.0e7 / (0.60 * M_PROTON_G)).sqrt();
        let v_eff2 = cs_ref * cs_ref + (120.0e5_f64).powi(2);
        let m_g = 1.0e8 * M_SUN_G;
        let mdot_ref = (4.0 * PI * G_CGS * G_CGS * m_g * m_g * (1.143 * M_PROTON_G * 0.05))
            / v_eff2.powf(1.5)
            * YR_S
            / M_SUN_G;
        assert!(rel(mdot, mdot_ref) <= 1e-12);
        assert!(r_b > 0.0 && cs > 0.0);

        // 2. SED torus geometric shell recurrence + corona power-law recurrence parity
        let sed = compute_agn_sed(&AgnSedRequest::default());
        assert!(sed.l_ir_torus_erg_s > 0.0 && sed.l_2_10_kev_int_erg_s > 0.0);
        assert!(sed.nu_lnu_torus.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(sed.nu_lnu_corona_int.iter().all(|v| v.is_finite() && *v >= 0.0));

        // 3. Reverberation Bentz+13 curve geometric recurrence parity
        let rm = compute_blr_reverberation(&ReverberationRequest::default());
        for (&ll, &r_days) in rm
            .bentz_curve_log_l5100
            .iter()
            .zip(rm.bentz_curve_r_days.iter())
        {
            let r_ref = bentz13_r_blr_days(10.0_f64.powf(ll));
            assert!(rel(r_days, r_ref) <= 1e-12, "Bentz+13 drift at ll={ll}");
        }

        // 4. Scaling & feedback KH13 M-sigma track + hoisted Eddington rate parity
        let scaling = compute_agn_scaling_and_feedback(None, &AgnScalingRequest::default());
        for pt in &scaling.kh13_m_sigma_track {
            let y_ref = kormendy_ho_m_sigma(pt.x);
            assert!(rel(pt.y, y_ref) <= 1e-12, "KH13 M-sigma drift at x={}", pt.x);
        }
        assert_eq!(scaling.feedback_track.len(), 36);
        assert!(scaling
            .feedback_track
            .iter()
            .all(|p| p.p_jet_erg_s.is_finite() && p.e_agn_over_e_bind.is_finite()));
    }
}
