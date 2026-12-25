//! Dark Matter Halo Mass-Model Lab (`cgs-core`).
//!
//! Pure-Rust, zero-C-dependency, `rayon`-parallelized engine implementing:
//! 1. **Quadratic Rotation Curve Mass-Model Decomposition** (Lelli, McGaugh & Schombert 2016):
//!    $V_{\rm tot}^2(R) = V_{\rm gas}(R)|V_{\rm gas}(R)| + \Upsilon_{\rm disk} V_{\rm disk}^2(R) + \Upsilon_{\rm bulge} V_{\rm bulge}^2(R) + V_{\rm DM}^2(R)$.
//! 2. **Four Analytical Dark Matter Halo Profiles & Multi-Start Nonlinear Fitters**:
//!    - **NFW** (Navarro, Frenk & White 1996, 1997): $(M_{200c}, c_{200c})$
//!    - **Einasto** (1965; Navarro et al. 2004): $(\rho_{-2}, r_{-2}, \alpha_E)$ with 32-point Gauss–Legendre enclosed mass
//!    - **Read, Agertz & Collins (2016) Core-NFW**: $(M_{200c}, c_{200c}, n_{\rm core}, r_c)$ with exact analytic density
//!    - **Burkert (1995)** cored isothermal halo: $(\rho_0, r_0)$
//!
//!    Simultaneously fitted with multi-start damped Levenberg–Marquardt + Nelder–Mead polish,
//!    returning $\chi^2_\nu$, AIC, BIC, $\Delta\mathrm{BIC}$ vs NFW, Jacobian parameter uncertainties,
//!    inner logarithmic density slope $\alpha_{\rm in} = d\ln\rho/d\ln r|_{1\text{--}2\% R_{200c}}$,
//!    and dark-matter fraction $f_{\rm DM}(<R_e)$.
//! 3. **Cosmological & Observational Relations**:
//!    - **Radial Acceleration Relation (RAR)** (McGaugh, Lelli & Schombert 2016; SPARC 175-galaxy binned locus)
//!    - **Cusp–Core Inner Slope Relation** (Di Cintio et al. 2014; Tollet et al. 2016)
//!    - **Concentration–Mass Relation** (Dutton & Macciò 2014 Planck $\Lambda$CDM median $\pm 0.11\,$dex)
//!    - Built-in presets (*Model: MW, cuspy NFW*, *FIRE-2 Cored Dwarf*, *SPARC HSB Spiral*, plus
//!      representative SPARC galaxies: NGC 2403, NGC 3198, DDO 154, UGC 128, NGC 6503) and
//!      SPARC `.dat`/CSV parser + CSV & ApJ LaTeX `deluxetable*` exporters.

use crate::galaxy_props::synthesize_demo_disk_bulge_stars;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, VecDeque};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::time::Instant;

/// Gravitational constant $G$ in $\mathrm{kpc\,(km\,s^{-1})^2\,M_\odot^{-1}}$.
pub const G_KPC_KMS2_PER_MSUN: f64 = 4.300_917_270_6e-6;
/// Kiloparsec in meters.
pub const KPC_TO_METERS: f64 = 3.085_677_581_491_367e19;
/// Conversion factor from $(\mathrm{km\,s^{-1}})^2\,\mathrm{kpc}^{-1}$ to $\mathrm{m\,s^{-2}}$.
pub const KMS2_PER_KPC_TO_MS2: f64 = 1.0e6 / KPC_TO_METERS;
/// McGaugh, Lelli & Schombert (2016) characteristic acceleration scale $g_\dagger$ [$\mathrm{m\,s^{-2}}$].
pub const RAR_G_DAGGER_MS2: f64 = 1.20e-10;
/// Intrinsic SPARC RAR scatter [dex] (McGaugh et al. 2016).
pub const RAR_INTRINSIC_SCATTER_DEX: f64 = 0.13;
/// Canonical Planck 2018 Hubble constant $H_0$ [$\mathrm{km\,s^{-1}\,Mpc^{-1}}$].
pub const PLANCK18_H0: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Canonical Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Canonical Planck 2018 dark energy density parameter $\Omega_\Lambda$.
pub const PLANCK18_OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Default $3.6\,\mu\mathrm{m}$ disk stellar mass-to-light ratio [$M_\odot / L_\odot$] (Lelli+16).
pub const DEFAULT_UPSILON_DISK: f64 = 0.50;
/// Default $3.6\,\mu\mathrm{m}$ bulge stellar mass-to-light ratio [$M_\odot / L_\odot$] (Lelli+16).
pub const DEFAULT_UPSILON_BULGE: f64 = 0.70;
/// Read et al. (2016) coreNFW tidal-heating efficiency parameter $\kappa$.
pub const READ16_KAPPA: f64 = 0.04;
/// Read et al. (2016) default core radius scaling $\eta = r_c / R_{1/2,\star}$.
pub const READ16_ETA: f64 = 1.75;
/// Seconds per Gyr.
const SEC_PER_GYR: f64 = 3.155_76e16;
/// Kilometers per kpc.
const KM_PER_KPC: f64 = 3.085_677_581_491_367e16;

// 32-point Gauss-Legendre quadrature nodes and weights on [-1, 1] (symmetric half, positive nodes)
#[cfg(test)]
#[allow(clippy::excessive_precision)]
const GL32_HALF_X: [f64; 16] = [
    0.048_307_665_687_738_316,
    0.144_471_961_582_796_5,
    0.239_287_362_252_137_07,
    0.331_868_602_282_127_65,
    0.421_351_276_130_635_35,
    0.506_899_908_932_229_4,
    0.587_715_757_240_762_3,
    0.663_044_266_930_215_2,
    0.732_182_118_740_289_7,
    0.794_483_795_967_942_4,
    0.849_367_613_732_57,
    0.896_321_155_766_052_1,
    0.934_906_075_937_739_7,
    0.964_762_255_587_506_4,
    0.985_611_511_545_268_4,
    0.997_263_861_849_481_6,
];

#[cfg(test)]
const GL32_HALF_W: [f64; 16] = [
    0.096_540_088_514_727_8,
    0.095_638_720_079_274_86,
    0.093_844_399_080_804_56,
    0.091_173_878_695_763_88,
    0.087_652_093_004_403_81,
    0.083_311_924_226_946_75,
    0.078_193_895_787_070_31,
    0.072_345_794_108_848_5,
    0.065_822_222_776_361_85,
    0.058_684_093_478_535_55,
    0.050_998_059_262_376_176,
    0.042_835_898_022_226_68,
    0.034_273_862_913_021_43,
    0.025_392_065_309_262_06,
    0.016_274_394_730_905_67,
    0.007_018_610_009_470_097,
];

/// Critical density $\rho_{\rm crit}(z)$ in $M_\odot\,\mathrm{kpc}^{-3}$ (Planck 2018).
#[inline]
pub fn rho_crit_dm_msun_kpc3(redshift: f64) -> f64 {
    let z = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    let h0_kms_kpc = PLANCK18_H0 * 1.0e-3;
    let ez2 = PLANCK18_OMEGA_M * (1.0 + z).powi(3) + PLANCK18_OMEGA_L;
    let hz = h0_kms_kpc * ez2.sqrt();
    (3.0 * hz * hz) / (8.0 * PI * G_KPC_KMS2_PER_MSUN)
}

/// Virial radius $R_{200c}$ [kpc] corresponding to $M_{200c}$ [$M_\odot$] at redshift $z$.
#[inline]
pub fn r200c_from_m200c_kpc(m200c_msun: f64, redshift: f64) -> f64 {
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 {
        return 0.0;
    }
    let rho_c = rho_crit_dm_msun_kpc3(redshift);
    ((3.0 * m200c_msun) / (4.0 * PI * 200.0 * rho_c)).cbrt()
}

/// Virial mass $M_{200c}$ [$M_\odot$] corresponding to $R_{200c}$ [kpc] at redshift $z$.
#[inline]
pub fn m200c_from_r200c_msun(r200c_kpc: f64, redshift: f64) -> f64 {
    if !r200c_kpc.is_finite() || r200c_kpc <= 0.0 {
        return 0.0;
    }
    let rho_c = rho_crit_dm_msun_kpc3(redshift);
    (4.0 / 3.0) * PI * r200c_kpc.powi(3) * 200.0 * rho_c
}

/// NFW enclosed-mass dimensionless function $g(x) = \ln(1+x) - x/(1+x)$.
#[inline]
pub fn nfw_g(x: f64) -> f64 {
    if !x.is_finite() || x <= 0.0 {
        return 0.0;
    }
    if x < 1.0e-5 {
        // Stable Taylor expansion: x^2/2 - 2 x^3/3 + 3 x^4/4
        let x2 = x * x;
        return x2 * (0.5 - (2.0 / 3.0) * x + 0.75 * x2);
    }
    x.ln_1p() - x / (1.0 + x)
}

/// NFW scale parameters `(r200c_kpc, rs_kpc, rho_s_msun_kpc3)`.
#[inline]
pub fn nfw_params(m200c_msun: f64, c200c: f64, redshift: f64) -> (f64, f64, f64) {
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 || !c200c.is_finite() || c200c <= 0.0 {
        return (0.0, 0.0, 0.0);
    }
    let r200 = r200c_from_m200c_kpc(m200c_msun, redshift).max(1e-6);
    let c = c200c.max(1e-4);
    let rs = r200 / c;
    let gc = nfw_g(c).max(1e-30);
    let rho_s = m200c_msun / (4.0 * PI * rs * rs * rs * gc);
    (r200, rs, rho_s)
}

/// Precomputed NFW scale constants for a fixed `(M_200c, c_200c, rho_crit)` parameter vector.
/// Hoists `rho_crit`, `r_200c` (`cbrt`), `r_s`, `g(c)` (`ln_1p`), and `rho_s` out of per-radius loops.
#[derive(Debug, Clone, Copy)]
struct PreparedNfw {
    inv_rs: f64,
    rho_s: f64,
    m_over_gc: f64,
    gm_over_gc: f64,
}

impl PreparedNfw {
    #[inline]
    fn new(m200c_msun: f64, c200c: f64, rho_crit: f64) -> Self {
        if m200c_msun <= 0.0
            || c200c <= 0.0
            || rho_crit <= 0.0
            || !m200c_msun.is_finite()
            || !c200c.is_finite()
            || !rho_crit.is_finite()
        {
            return Self {
                inv_rs: 0.0,
                rho_s: 0.0,
                m_over_gc: 0.0,
                gm_over_gc: 0.0,
            };
        }
        let r200 = ((3.0 * m200c_msun) / (4.0 * PI * 200.0 * rho_crit))
            .cbrt()
            .max(1e-6);
        let c = c200c.max(1e-4);
        let rs = r200 / c;
        let gc = nfw_g(c).max(1e-30);
        let m_over_gc = m200c_msun / gc;
        Self {
            inv_rs: 1.0 / rs,
            rho_s: m_over_gc / (4.0 * PI * rs * rs * rs),
            m_over_gc,
            gm_over_gc: G_KPC_KMS2_PER_MSUN * m_over_gc,
        }
    }

    #[inline]
    fn enclosed_mass_msun(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.m_over_gc <= 0.0 {
            return 0.0;
        }
        self.m_over_gc * nfw_g(r_kpc * self.inv_rs)
    }

    #[inline]
    fn density_msun_kpc3(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.rho_s <= 0.0 {
            return 0.0;
        }
        let x = r_kpc * self.inv_rs;
        let xp1 = 1.0 + x;
        self.rho_s / (x * xp1 * xp1)
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.gm_over_gc <= 0.0 {
            return 0.0;
        }
        (self.gm_over_gc * nfw_g(r_kpc * self.inv_rs) / r_kpc)
            .max(0.0)
            .sqrt()
    }

    #[inline]
    fn core_v_circ_kms(&self, r_kpc: f64, n_core: f64, inv_rc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.gm_over_gc <= 0.0 {
            return 0.0;
        }
        let gm = self.gm_over_gc * nfw_g(r_kpc * self.inv_rs);
        let n = if n_core.is_finite() {
            n_core.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let gm_eff = if n == 0.0 || !inv_rc.is_finite() || inv_rc <= 0.0 {
            gm
        } else {
            gm * (r_kpc * inv_rc).tanh().powf(n)
        };
        (gm_eff / r_kpc).max(0.0).sqrt()
    }

    #[inline]
    fn core_density_msun_kpc3(&self, r_kpc: f64, n_core: f64, r_c_kpc: f64, inv_rc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.rho_s <= 0.0 {
            return 0.0;
        }
        let rho_nfw = self.density_msun_kpc3(r_kpc);
        let n = if n_core.is_finite() {
            n_core.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if n == 0.0 || !r_c_kpc.is_finite() || r_c_kpc <= 0.0 || !inv_rc.is_finite() || inv_rc <= 0.0
        {
            return rho_nfw;
        }
        let y = r_kpc * inv_rc;
        let f = y.tanh().max(1e-30);
        let fn_pow = f.powf(n);
        let m_nfw = self.enclosed_mass_msun(r_kpc);
        let sech2 = if y > 20.0 {
            0.0
        } else {
            let ch = y.cosh();
            1.0 / (ch * ch)
        };
        let term1 = fn_pow * rho_nfw;
        let term2 = (n * f.powf(n - 1.0) * sech2 * m_nfw) / (4.0 * PI * r_kpc * r_kpc * r_c_kpc);
        (term1 + term2).max(0.0)
    }
}

/// Precomputed Burkert (1995) scale constants for a fixed `(rho_0, r_0)` parameter vector.
#[derive(Debug, Clone, Copy)]
struct PreparedBurkert {
    r0: f64,
    r02: f64,
    inv_r0: f64,
    rho0_r03: f64,
    pi_rho0_r03: f64,
    g_pi_rho0_r03: f64,
}

impl PreparedBurkert {
    #[inline]
    fn new(rho0: f64, r0_kpc: f64) -> Self {
        if rho0 <= 0.0 || r0_kpc <= 0.0 || !rho0.is_finite() || !r0_kpc.is_finite() {
            return Self {
                r0: 0.0,
                r02: 0.0,
                inv_r0: 0.0,
                rho0_r03: 0.0,
                pi_rho0_r03: 0.0,
                g_pi_rho0_r03: 0.0,
            };
        }
        let r02 = r0_kpc * r0_kpc;
        let rho0_r03 = rho0 * r02 * r0_kpc;
        let pi_rho0_r03 = PI * rho0_r03;
        Self {
            r0: r0_kpc,
            r02,
            inv_r0: 1.0 / r0_kpc,
            rho0_r03,
            pi_rho0_r03,
            g_pi_rho0_r03: G_KPC_KMS2_PER_MSUN * pi_rho0_r03,
        }
    }

    #[inline]
    fn bracket(&self, r_kpc: f64) -> f64 {
        let x = r_kpc * self.inv_r0;
        if x < 1.0e-2 {
            // Exact Taylor expansion of 2*ln(1+x) + ln(1+x^2) - 2*atan(x):
            // (4/3)*x^3 - x^4 + (4/7)*x^7 - (1/2)*x^8 + O(x^11) (x^5 and x^6 vanish identically).
            let x2 = x * x;
            let x3 = x2 * x;
            let x4 = x2 * x2;
            x3 * ((4.0 / 3.0) - x + x4 * ((4.0 / 7.0) - 0.5 * x))
        } else {
            2.0 * x.ln_1p() + (x * x).ln_1p() - 2.0 * x.atan()
        }
    }

    #[inline]
    fn enclosed_mass_msun(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.pi_rho0_r03 <= 0.0 {
            return 0.0;
        }
        self.pi_rho0_r03 * self.bracket(r_kpc).max(0.0)
    }

    #[inline]
    fn density_msun_kpc3(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc < 0.0 || self.rho0_r03 <= 0.0 {
            return 0.0;
        }
        self.rho0_r03 / ((r_kpc + self.r0) * (r_kpc * r_kpc + self.r02))
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() || r_kpc <= 0.0 || self.g_pi_rho0_r03 <= 0.0 {
            return 0.0;
        }
        (self.g_pi_rho0_r03 * self.bracket(r_kpc).max(0.0) / r_kpc)
            .max(0.0)
            .sqrt()
    }
}

/// NFW density $\rho_{\rm NFW}(r)$ [$M_\odot\,\mathrm{kpc}^{-3}$].
#[inline]
pub fn nfw_density_msun_kpc3(r_kpc: f64, m200c_msun: f64, c200c: f64, redshift: f64) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let (_, rs, rho_s) = nfw_params(m200c_msun, c200c, redshift);
    if !rs.is_finite() || rs <= 0.0 || !rho_s.is_finite() {
        return 0.0;
    }
    let x = r_kpc / rs;
    let val = rho_s / (x * (1.0 + x) * (1.0 + x));
    if val.is_finite() { val } else { 0.0 }
}

/// NFW enclosed mass $M_{\rm NFW}(<r)$ [$M_\odot$].
#[inline]
pub fn nfw_enclosed_mass_msun(r_kpc: f64, m200c_msun: f64, c200c: f64, redshift: f64) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let (_, rs, _) = nfw_params(m200c_msun, c200c, redshift);
    if !rs.is_finite() || rs <= 0.0 {
        return 0.0;
    }
    let c = c200c.max(1e-4);
    let x = r_kpc / rs;
    let gc = nfw_g(c).max(1e-30);
    let val = m200c_msun * (nfw_g(x) / gc);
    if val.is_finite() { val } else { 0.0 }
}

/// NFW circular velocity $V_{\rm NFW}(r) = \sqrt{G M_{\rm NFW}(<r)/r}$ [$\mathrm{km\,s^{-1}}$].
#[inline]
pub fn nfw_v_circ_kms(r_kpc: f64, m200c_msun: f64, c200c: f64, redshift: f64) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let m = nfw_enclosed_mass_msun(r_kpc, m200c_msun, c200c, redshift);
    (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
}

/// Einasto (1965) density $\rho_{\rm Ein}(r)$ [$M_\odot\,\mathrm{kpc}^{-3}$].
#[inline]
pub fn einasto_density_msun_kpc3(r_kpc: f64, rho_m2: f64, r_m2_kpc: f64, alpha_e: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho_m2.is_finite()
        || !r_m2_kpc.is_finite()
        || !alpha_e.is_finite()
        || r_kpc <= 0.0
        || rho_m2 <= 0.0
        || r_m2_kpc <= 0.0
        || alpha_e <= 0.0
    {
        return 0.0;
    }
    let x = r_kpc / r_m2_kpc;
    let exponent = -(2.0 / alpha_e) * (x.powf(alpha_e) - 1.0);
    if !exponent.is_finite() || exponent < -700.0 {
        return 0.0;
    }
    let val = rho_m2 * exponent.min(700.0).exp();
    if val.is_finite() { val } else { 0.0 }
}

/// Lanczos approximation to $\ln\Gamma(z)$ for $z > 0$ (relative accuracy $< 10^{-14}$).
#[inline]
fn ln_gamma_pos(z: f64) -> f64 {
    const COEFFS: [f64; 9] = [
        0.999_999_999_999_809_9,
        676.520_368_121_885_1,
        -1_259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    let x = z - 1.0;
    let mut sum = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        sum += c / (x + i as f64);
    }
    let t = x + 7.5;
    0.5 * (2.0 * PI).ln() + (x + 0.5) * t.ln() - t + sum.ln()
}

/// Regularized lower incomplete gamma function $P(a, x) = \gamma(a, x) / \Gamma(a)$ for $a > 0, x \ge 0$.
/// Uses power series for $x < a + 1$ and modified Lentz continued fraction for $x \ge a + 1$.
fn regularized_lower_gamma(a: f64, x: f64, ln_ga: f64) -> f64 {
    if !a.is_finite() || a <= 0.0 || x <= 0.0 || x.is_nan() {
        return 0.0;
    }
    if !x.is_finite() {
        return 1.0;
    }
    if x < a + 1.0 {
        let mut ap = a;
        let mut term = 1.0 / a;
        let mut sum = term;
        for _ in 0..400 {
            ap += 1.0;
            term *= x / ap;
            sum += term;
            if term.abs() <= sum.abs() * 1.0e-15 {
                break;
            }
        }
        let log_factor = -x + a * x.ln() - ln_ga;
        if log_factor < -745.0 {
            0.0
        } else {
            (log_factor.exp() * sum).clamp(0.0, 1.0)
        }
    } else {
        if x > a + 50.0 * a.sqrt() + 100.0 {
            return 1.0;
        }
        const FPMIN: f64 = 1.0e-30;
        let mut b = x + 1.0 - a;
        let mut c = 1.0 / FPMIN;
        let mut d = 1.0 / b.max(FPMIN);
        let mut h = d;
        for i in 1..=400 {
            let fi = i as f64;
            let an = -fi * (fi - a);
            b += 2.0;
            d = an * d + b;
            if d.abs() < FPMIN {
                d = FPMIN;
            }
            c = b + an / c;
            if c.abs() < FPMIN {
                c = FPMIN;
            }
            d = 1.0 / d;
            let del = d * c;
            h *= del;
            if (del - 1.0).abs() <= 1.0e-15 {
                break;
            }
        }
        let log_factor = -x + a * x.ln() - ln_ga;
        let q = if log_factor < -745.0 {
            0.0
        } else {
            log_factor.exp() * h
        };
        (1.0 - q).clamp(0.0, 1.0)
    }
}

/// Precomputed analytical Einasto (1965) enclosed-mass constants for a fixed shape parameter $\alpha_E$.
///
/// Exact analytical integral (Retana-Montenegro et al. 2012, A&A 540, A70):
/// $M_{\rm Ein}(<r) = \frac{4\pi r_{-2}^3 \rho_{-2} e^{2/\alpha_E}}{\alpha_E}
/// \left(\frac{\alpha_E}{2}\right)^{3/\alpha_E} \Gamma\!\left(\frac{3}{\alpha_E}\right)
/// P\!\left(\frac{3}{\alpha_E},\, \frac{2}{\alpha_E}(r/r_{-2})^{\alpha_E}\right)$,
/// which preserves machine-precision accuracy and strict monotonicity across all $r/r_{-2} \in (0, \infty)$.
#[derive(Debug, Clone, Copy)]
struct EinastoQuadTable {
    alpha_e: f64,
    a: f64,
    ln_ga: f64,
    two_over_alpha: f64,
    mass_prefactor: f64,
}

impl EinastoQuadTable {
    #[inline]
    fn new(alpha_e: f64) -> Self {
        let a = 3.0 / alpha_e;
        let ln_ga = ln_gamma_pos(a);
        let two_over_alpha = 2.0 / alpha_e;
        let log_pref =
            (4.0 * PI / alpha_e).ln() + two_over_alpha + a * (0.5 * alpha_e).ln() + ln_ga;
        Self {
            alpha_e,
            a,
            ln_ga,
            two_over_alpha,
            mass_prefactor: log_pref.exp(),
        }
    }

    #[inline]
    fn enclosed_mass_msun(&self, r_kpc: f64, rho_m2: f64, r_m2_kpc: f64) -> f64 {
        if !r_kpc.is_finite()
            || !rho_m2.is_finite()
            || !r_m2_kpc.is_finite()
            || !self.mass_prefactor.is_finite()
            || r_kpc <= 0.0
            || rho_m2 <= 0.0
            || r_m2_kpc <= 0.0
            || self.alpha_e <= 0.0
        {
            return 0.0;
        }
        let x_inc = self.two_over_alpha * (r_kpc / r_m2_kpc).powf(self.alpha_e);
        let p_inc = regularized_lower_gamma(self.a, x_inc, self.ln_ga);
        let val = r_m2_kpc.powi(3) * rho_m2 * self.mass_prefactor * p_inc;
        if val.is_finite() { val } else { 0.0 }
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64, rho_m2: f64, r_m2_kpc: f64) -> f64 {
        if r_kpc <= 0.0 || rho_m2 <= 0.0 || r_m2_kpc <= 0.0 || self.alpha_e <= 0.0 {
            return 0.0;
        }
        let m = self.enclosed_mass_msun(r_kpc, rho_m2, r_m2_kpc);
        (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
    }
}

/// Precomputed Einasto (1965) evaluator for fixed `(rho_-2, r_-2, alpha_E)` hoisting
/// `1/r_-2` and `r_-2^3 * rho_-2 * mass_prefactor` out of inner rotation-curve loops.
#[derive(Debug, Clone, Copy)]
struct PreparedEinasto {
    quad: EinastoQuadTable,
    inv_r_m2: f64,
    mass_scale: f64,
    valid: bool,
}

impl PreparedEinasto {
    #[inline]
    fn new(rho_m2: f64, r_m2_kpc: f64, alpha_e: f64) -> Self {
        let valid = rho_m2.is_finite()
            && r_m2_kpc.is_finite()
            && alpha_e.is_finite()
            && rho_m2 > 0.0
            && r_m2_kpc > 0.0
            && alpha_e > 0.0;
        let quad = EinastoQuadTable::new(if valid { alpha_e } else { 0.2 });
        let inv_r_m2 = if valid { 1.0 / r_m2_kpc } else { 0.0 };
        let mass_scale = if valid && quad.mass_prefactor.is_finite() {
            r_m2_kpc * r_m2_kpc * r_m2_kpc * rho_m2 * quad.mass_prefactor
        } else {
            0.0
        };
        Self {
            quad,
            inv_r_m2,
            mass_scale,
            valid: valid && mass_scale.is_finite() && mass_scale > 0.0,
        }
    }

    #[inline]
    fn enclosed_mass_msun(&self, r_kpc: f64) -> f64 {
        if !self.valid || !r_kpc.is_finite() || r_kpc <= 0.0 {
            return 0.0;
        }
        let x_inc = self.quad.two_over_alpha * (r_kpc * self.inv_r_m2).powf(self.quad.alpha_e);
        let p_inc = regularized_lower_gamma(self.quad.a, x_inc, self.quad.ln_ga);
        let val = self.mass_scale * p_inc;
        if val.is_finite() { val } else { 0.0 }
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        if !self.valid || !r_kpc.is_finite() || r_kpc <= 0.0 {
            return 0.0;
        }
        let m = self.enclosed_mass_msun(r_kpc);
        (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
    }
}

/// Einasto (1965) enclosed mass $M_{\rm Ein}(<r) = 4\pi \int_0^r r'^2 \rho_{\rm Ein}(r')\,dr'$ [$M_\odot$]
/// evaluated via the exact regularized lower incomplete gamma function $P(3/\alpha_E, (2/\alpha_E)(r/r_{-2})^{\alpha_E})$.
#[inline]
pub fn einasto_enclosed_mass_msun(r_kpc: f64, rho_m2: f64, r_m2_kpc: f64, alpha_e: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho_m2.is_finite()
        || !r_m2_kpc.is_finite()
        || !alpha_e.is_finite()
        || r_kpc <= 0.0
        || rho_m2 <= 0.0
        || r_m2_kpc <= 0.0
        || alpha_e <= 0.0
    {
        return 0.0;
    }
    EinastoQuadTable::new(alpha_e).enclosed_mass_msun(r_kpc, rho_m2, r_m2_kpc)
}

/// Einasto circular velocity $V_{\rm Ein}(r) = \sqrt{G M_{\rm Ein}(<r)/r}$ [$\mathrm{km\,s^{-1}}$].
#[inline]
pub fn einasto_v_circ_kms(r_kpc: f64, rho_m2: f64, r_m2_kpc: f64, alpha_e: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho_m2.is_finite()
        || !r_m2_kpc.is_finite()
        || !alpha_e.is_finite()
        || r_kpc <= 0.0
        || rho_m2 <= 0.0
        || r_m2_kpc <= 0.0
        || alpha_e <= 0.0
    {
        return 0.0;
    }
    let m = einasto_enclosed_mass_msun(r_kpc, rho_m2, r_m2_kpc, alpha_e);
    (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
}

/// Read, Agertz & Collins (2016) coreNFW enclosed mass $M_{\rm cNFW}(<r) = M_{\rm NFW}(<r) \tanh(r/r_c)^n$ [$M_\odot$].
/// When `n_core == 0.0`, this reduces identically to NFW (error $= 0$).
#[inline]
pub fn core_nfw_enclosed_mass_msun(
    r_kpc: f64,
    m200c_msun: f64,
    c200c: f64,
    n_core: f64,
    r_c_kpc: f64,
    redshift: f64,
) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let m_nfw = nfw_enclosed_mass_msun(r_kpc, m200c_msun, c200c, redshift);
    let n = if n_core.is_finite() {
        n_core.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if n == 0.0 || !r_c_kpc.is_finite() || r_c_kpc <= 0.0 {
        return m_nfw;
    }
    let f = (r_kpc / r_c_kpc).tanh();
    m_nfw * f.powf(n)
}

/// Read, Agertz & Collins (2016) coreNFW exact analytic density $\rho_{\rm cNFW}(r)$ [$M_\odot\,\mathrm{kpc}^{-3}$]:
/// $\rho_{\rm cNFW}(r) = f^n \rho_{\rm NFW}(r) + \frac{n f^{n-1} (1 - f^2)}{4\pi r^2 r_c} M_{\rm NFW}(<r)$.
#[inline]
pub fn core_nfw_density_msun_kpc3(
    r_kpc: f64,
    m200c_msun: f64,
    c200c: f64,
    n_core: f64,
    r_c_kpc: f64,
    redshift: f64,
) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let rho_nfw = nfw_density_msun_kpc3(r_kpc, m200c_msun, c200c, redshift);
    let n = if n_core.is_finite() {
        n_core.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if n == 0.0 || !r_c_kpc.is_finite() || r_c_kpc <= 0.0 {
        return rho_nfw;
    }
    let y = r_kpc / r_c_kpc;
    let f = y.tanh().max(1e-30);
    let fn_pow = f.powf(n);
    let m_nfw = nfw_enclosed_mass_msun(r_kpc, m200c_msun, c200c, redshift);
    // 1 - tanh^2(y) = sech^2(y), accurate even for large y
    let sech2 = if y > 20.0 {
        0.0
    } else {
        let ch = y.cosh();
        1.0 / (ch * ch)
    };
    let term1 = fn_pow * rho_nfw;
    let term2 = (n * f.powf(n - 1.0) * sech2 * m_nfw) / (4.0 * PI * r_kpc * r_kpc * r_c_kpc);
    let val = (term1 + term2).max(0.0);
    if val.is_finite() { val } else { 0.0 }
}

/// Read et al. (2016) coreNFW circular velocity $V_{\rm cNFW}(r) = \sqrt{G M_{\rm cNFW}(<r)/r}$ [$\mathrm{km\,s^{-1}}$].
#[inline]
pub fn core_nfw_v_circ_kms(
    r_kpc: f64,
    m200c_msun: f64,
    c200c: f64,
    n_core: f64,
    r_c_kpc: f64,
    redshift: f64,
) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !c200c.is_finite()
        || r_kpc <= 0.0
        || m200c_msun <= 0.0
        || c200c <= 0.0
    {
        return 0.0;
    }
    let m = core_nfw_enclosed_mass_msun(r_kpc, m200c_msun, c200c, n_core, r_c_kpc, redshift);
    (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
}

/// Read et al. (2016) dynamical time at the NFW scale radius $t_{\rm dyn}(r_s)$ [Gyr]
/// and resulting core index $n = \tanh(\kappa t_{\rm SF} / t_{\rm dyn})$.
pub fn core_nfw_n_from_tsf(
    m200c_msun: f64,
    c200c: f64,
    redshift: f64,
    t_sf_gyr: f64,
) -> (f64, f64) {
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 || !c200c.is_finite() || c200c <= 0.0 {
        return (0.0, 0.0);
    }
    let (_, rs, _) = nfw_params(m200c_msun, c200c, redshift);
    if !rs.is_finite() || rs <= 0.0 {
        return (0.0, 0.0);
    }
    let m_rs = nfw_enclosed_mass_msun(rs, m200c_msun, c200c, redshift).max(1.0);
    // t_dyn = 2 pi sqrt(rs^3 / (G M(rs))) in kpc / (km/s), convert to Gyr
    let t_dyn_kpc_per_kms = 2.0 * PI * (rs.powi(3) / (G_KPC_KMS2_PER_MSUN * m_rs)).sqrt();
    let t_dyn_gyr = t_dyn_kpc_per_kms * (KM_PER_KPC / SEC_PER_GYR);
    if !t_dyn_gyr.is_finite() || t_dyn_gyr <= 0.0 {
        return (0.0, 0.0);
    }
    let t_sf = if t_sf_gyr.is_finite() {
        t_sf_gyr.max(0.0)
    } else {
        0.0
    };
    let n = (READ16_KAPPA * t_sf / t_dyn_gyr.max(1e-9)).tanh();
    (n.clamp(0.0, 1.0), t_dyn_gyr)
}

/// Burkert (1995) density $\rho_{\rm Bur}(r) = \frac{\rho_0 r_0^3}{(r + r_0)(r^2 + r_0^2)}$ [$M_\odot\,\mathrm{kpc}^{-3}$].
#[inline]
pub fn burkert_density_msun_kpc3(r_kpc: f64, rho0: f64, r0_kpc: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho0.is_finite()
        || !r0_kpc.is_finite()
        || r_kpc < 0.0
        || rho0 <= 0.0
        || r0_kpc <= 0.0
    {
        return 0.0;
    }
    let r03 = r0_kpc * r0_kpc * r0_kpc;
    let val = (rho0 * r03) / ((r_kpc + r0_kpc) * (r_kpc * r_kpc + r0_kpc * r0_kpc));
    if val.is_finite() { val } else { 0.0 }
}

/// Burkert (1995) exact enclosed mass $M_{\rm Bur}(<r)$ [$M_\odot$].
#[inline]
pub fn burkert_enclosed_mass_msun(r_kpc: f64, rho0: f64, r0_kpc: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho0.is_finite()
        || !r0_kpc.is_finite()
        || r_kpc <= 0.0
        || rho0 <= 0.0
        || r0_kpc <= 0.0
    {
        return 0.0;
    }
    let x = r_kpc / r0_kpc;
    let bracket = if x < 1.0e-2 {
        // Exact Taylor expansion of 2*ln(1+x) + ln(1+x^2) - 2*atan(x):
        // (4/3)*x^3 - x^4 + (4/7)*x^7 - (1/2)*x^8 + O(x^11) (x^5 and x^6 vanish identically).
        let x2 = x * x;
        let x3 = x2 * x;
        let x4 = x2 * x2;
        x3 * ((4.0 / 3.0) - x + x4 * ((4.0 / 7.0) - 0.5 * x))
    } else {
        2.0 * x.ln_1p() + (x * x).ln_1p() - 2.0 * x.atan()
    };
    let val = PI * rho0 * r0_kpc.powi(3) * bracket.max(0.0);
    if val.is_finite() { val } else { 0.0 }
}

/// Burkert (1995) circular velocity $V_{\rm Bur}(r) = \sqrt{G M_{\rm Bur}(<r)/r}$ [$\mathrm{km\,s^{-1}}$].
#[inline]
pub fn burkert_v_circ_kms(r_kpc: f64, rho0: f64, r0_kpc: f64) -> f64 {
    if !r_kpc.is_finite()
        || !rho0.is_finite()
        || !r0_kpc.is_finite()
        || r_kpc <= 0.0
        || rho0 <= 0.0
        || r0_kpc <= 0.0
    {
        return 0.0;
    }
    let m = burkert_enclosed_mass_msun(r_kpc, rho0, r0_kpc);
    (G_KPC_KMS2_PER_MSUN * m / r_kpc).max(0.0).sqrt()
}

/// Solve for $(R_{200c}, M_{200c})$ given an arbitrary enclosed-mass closure $M(<r)$ via bisection.
fn solve_r200c_m200c<F>(mass_fn: F, redshift: f64) -> (f64, f64)
where
    F: Fn(f64) -> f64,
{
    let target_rho = 200.0 * rho_crit_dm_msun_kpc3(redshift);
    let mean_rho = |r: f64| mass_fn(r) / ((4.0 / 3.0) * PI * r * r * r);
    let mut lo = 1.0_f64;
    let mut hi = 4000.0_f64;
    if mean_rho(lo) < target_rho {
        while lo > 0.05 && mean_rho(lo) < target_rho {
            lo *= 0.5;
        }
    }
    if mean_rho(hi) > target_rho {
        while hi < 1.0e5 && mean_rho(hi) > target_rho {
            hi *= 2.0;
        }
    }
    for _ in 0..64 {
        let mid = 0.5 * (lo + hi);
        if mean_rho(mid) > target_rho {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let r200 = 0.5 * (lo + hi);
    (r200, mass_fn(r200))
}

/// McGaugh, Lelli & Schombert (2016) empirical Radial Acceleration Relation:
/// $g_{\rm obs} = g_{\rm bar} / (1 - \exp(-\sqrt{g_{\rm bar}/g_\dagger}))$ [$\mathrm{m\,s^{-2}}$].
/// Uses `-(-x).exp_m1()` for exact asymptotic behavior in both Newtonian and deep-MOND regimes.
#[inline]
pub fn rar_mcgaugh16_ms2(g_bar_ms2: f64) -> f64 {
    if !g_bar_ms2.is_finite() || g_bar_ms2 <= 0.0 {
        return 0.0;
    }
    let x = (g_bar_ms2 / RAR_G_DAGGER_MS2).sqrt();
    if x < 1.0e-7 {
        // 1 - exp(-x) = x - x^2/2 + x^3/6 -> g_bar / x * (1 + x/2)
        return (g_bar_ms2 * RAR_G_DAGGER_MS2).sqrt() * (1.0 + 0.5 * x);
    }
    let denom = -(-x).exp_m1();
    if denom <= 0.0 {
        return g_bar_ms2;
    }
    g_bar_ms2 / denom
}

/// Dutton & Macciò (2014) Planck $\Lambda$CDM median concentration $c_{200c}(M_{200c}, z)$ (calibrated for $z \in [0, 5]$).
#[inline]
pub fn dutton_maccio14_c200c(m200c_msun: f64, redshift: f64) -> f64 {
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 {
        return 10.0;
    }
    let z = if redshift.is_finite() {
        redshift.clamp(0.0, 5.0)
    } else {
        0.0
    };
    let h = 0.671;
    let a = 0.520 + (0.905 - 0.520) * (-0.617 * z.powf(1.21)).exp();
    let b = (-0.101 + 0.026 * z).min(0.0);
    let log_m_h = (m200c_msun * h / 1.0e12).max(1e-8).log10();
    let log_c = a + b * log_m_h;
    10.0_f64.powf(log_c).clamp(2.0, 40.0)
}

/// Di Cintio et al. (2014) / Tollet et al. (2016) baryonic feedback inner DM slope
/// $\alpha_{\rm in} = d\ln\rho/d\ln r|_{1\text{--}2\% R_{200c}}$ as a function of $M_\star/M_{200c}$.
/// Returns negative slope ($\approx -1.0$ cuspy at low/high ratios; $\approx -0.1$ cored near $M_\star/M_{200c} \sim 3\times 10^{-3}$).
#[inline]
pub fn di_cintio14_inner_slope(mstar_over_m200: f64) -> f64 {
    let x = if mstar_over_m200.is_finite() {
        mstar_over_m200.clamp(1.0e-6, 0.25)
    } else {
        1.0e-6
    };
    // Di Cintio et al. (2014) / Tollet et al. (2016) feedback-driven inner slope across log10(M*/M200):
    // Peaks near log10(M*/M200) = -2.45 (alpha ~ -0.12), returning to cuspy -1.08..-1.25 at low/high ratios.
    let log_x = x.log10();
    let peak = -2.45;
    let width_lo = 0.68;
    let width_hi = 0.56;
    let delta = log_x - peak;
    let core_boost = if delta < 0.0 {
        0.96 * (-0.5 * (delta / width_lo).powi(2)).exp()
    } else {
        0.96 * (-0.5 * (delta / width_hi).powi(2)).exp()
    };
    let baseline = if delta > 0.5 {
        -1.08 - 0.18 * (delta - 0.5).min(1.0)
    } else {
        -1.08
    };
    (baseline + core_boost).clamp(-1.5, 0.0)
}

/// Inner logarithmic DM density slope $\alpha_{\rm in} = d\ln\rho/d\ln r|_{1\text{--}2\% R_{200c}}$.
pub fn compute_inner_log_slope<F>(density_fn: F, r200c_kpc: f64) -> f64
where
    F: Fn(f64) -> f64,
{
    if !r200c_kpc.is_finite() || r200c_kpc <= 0.0 {
        return 0.0;
    }
    let r1 = (0.01 * r200c_kpc).max(1e-3);
    let r2 = (0.02 * r200c_kpc).max(2e-3);
    let rho1_raw = density_fn(r1);
    let rho2_raw = density_fn(r2);
    if !rho1_raw.is_finite() || !rho2_raw.is_finite() {
        return 0.0;
    }
    let rho1 = rho1_raw.max(1e-30);
    let rho2 = rho2_raw.max(1e-30);
    let denom = r2.ln() - r1.ln();
    if !denom.is_finite() || denom.abs() < 1e-12 {
        return 0.0;
    }
    let slope = (rho2.ln() - rho1.ln()) / denom;
    if slope.is_finite() { slope } else { 0.0 }
}

/// Classify inner slope $\alpha_{\rm in} = d\ln\rho/d\ln r|_{1\text{--}2\% R_{200c}}$.
/// Following Di Cintio+14 / Tollet+16 / Lazar+20: $\alpha_{\rm in} \ge -0.50$ is a dark-matter Core.
pub fn classify_cusp_core(alpha_in: f64) -> &'static str {
    if alpha_in >= -0.50 {
        "Core"
    } else if alpha_in >= -0.80 {
        "Shallow Core"
    } else {
        "Cusp"
    }
}

/// Kass & Raftery (1995) Bayes/BIC evidence strength label for $|\Delta\mathrm{BIC}|$.
pub fn bic_evidence_label(delta_bic: f64) -> &'static str {
    let abs_d = delta_bic.abs();
    if abs_d >= 10.0 {
        "Decisive"
    } else if abs_d >= 6.0 {
        "Strong"
    } else if abs_d >= 2.0 {
        "Positive"
    } else {
        "Inconclusive"
    }
}

// ============================================================================
// Data Structures
// ============================================================================

/// Identifier for the 4 analytical DM halo profile models.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DmProfileKind {
    Nfw,
    Einasto,
    CoreNfw,
    Burkert,
}

impl DmProfileKind {
    pub fn id(self) -> &'static str {
        match self {
            Self::Nfw => "nfw",
            Self::Einasto => "einasto",
            Self::CoreNfw => "core_nfw",
            Self::Burkert => "burkert",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Nfw => "NFW (Navarro+97)",
            Self::Einasto => "Einasto (1965)",
            Self::CoreNfw => "Read+16 Core-NFW",
            Self::Burkert => "Burkert (1995)",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Nfw => "NFW",
            Self::Einasto => "Einasto",
            Self::CoreNfw => "Core-NFW",
            Self::Burkert => "Burkert",
        }
    }

    pub fn num_params(self) -> usize {
        match self {
            Self::Nfw => 2,
            Self::Einasto => 3,
            Self::CoreNfw => 4,
            Self::Burkert => 2,
        }
    }
}

/// One radial point in an input rotation curve (simulation snapshot or SPARC `.dat`/CSV).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RotationCurvePoint {
    pub r_kpc: f64,
    /// Observed total circular velocity $V_{\rm obs}(R)$ [$\mathrm{km\,s^{-1}}$].
    pub v_obs_kms: f64,
    /// Measurement uncertainty $\sigma_V(R)$ [$\mathrm{km\,s^{-1}}$].
    pub v_err_kms: f64,
    /// Gas circular velocity $V_{\rm gas}(R)$ [$\mathrm{km\,s^{-1}}$] (signed per SPARC convention).
    pub v_gas_kms: f64,
    /// Unit-$M/L$ stellar disk velocity $V_{\rm disk}(R)$ [$\mathrm{km\,s^{-1}}$] (scaled by $\sqrt{\Upsilon_{\rm disk}}$).
    pub v_disk_kms: f64,
    /// Unit-$M/L$ stellar bulge velocity $V_{\rm bulge}(R)$ [$\mathrm{km\,s^{-1}}$] (scaled by $\sqrt{\Upsilon_{\rm bulge}}$).
    pub v_bulge_kms: f64,
}

/// Decomposed radial point at specified $(\Upsilon_{\rm disk}, \Upsilon_{\rm bulge})$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecomposedCurvePoint {
    pub r_kpc: f64,
    pub v_obs_kms: f64,
    pub v_err_kms: f64,
    pub v_gas_kms: f64,
    /// Scaled disk contribution $\sqrt{\Upsilon_{\rm disk}}\,V_{\rm disk}$ [$\mathrm{km\,s^{-1}}$].
    pub v_disk_scaled_kms: f64,
    /// Scaled bulge contribution $\sqrt{\Upsilon_{\rm bulge}}\,V_{\rm bulge}$ [$\mathrm{km\,s^{-1}}$].
    pub v_bulge_scaled_kms: f64,
    /// Total baryonic velocity $V_{\rm bar}(R)$ [$\mathrm{km\,s^{-1}}$].
    pub v_bar_kms: f64,
    /// Signed baryonic squared circular velocity $V_{\rm bar}^2(R)$ [$\mathrm{km^2\,s^{-2}}$]
    /// (negative in central HI depressions where the net baryonic force is outward).
    #[serde(default)]
    pub v_bar2_kms2: f64,
    /// Inferred dark matter velocity $\sqrt{\max(0, V_{\rm obs}^2 - V_{\rm bar}^2)}$ [$\mathrm{km\,s^{-1}}$].
    pub v_dm_inferred_kms: f64,
    /// Baryonic mass/force fraction $f_{\rm bar}(R) = V_{\rm bar}^2 / V_{\rm obs}^2$.
    pub f_bar: f64,
    /// Dark matter fraction $f_{\rm DM}(R) = 1 - f_{\rm bar}(R)$.
    pub f_dm: f64,
    /// Empirical enclosed DM density estimate $\rho_{\rm DM,emp}(r)$ [$M_\odot\,\mathrm{kpc}^{-3}$].
    pub rho_dm_emp_msun_kpc3: Option<f64>,
}

/// One point on the Radial Acceleration Relation ($g_{\rm obs}$ vs $g_{\rm bar}$).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RarDataPoint {
    pub r_kpc: f64,
    pub g_bar_ms2: f64,
    pub g_obs_ms2: f64,
    pub g_rar_pred_ms2: f64,
    pub log10_g_bar: f64,
    pub log10_g_obs: f64,
    pub log10_g_rar: f64,
    /// Residual $\log_{10}(g_{\rm obs} / g_{\rm RAR})$ [dex].
    pub residual_dex: f64,
    pub sigma_log_g_obs: f64,
}

/// Binned SPARC 175-galaxy empirical RAR reference point (McGaugh+16).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SparcRarBin {
    pub log10_g_bar: f64,
    pub log10_g_obs_med: f64,
    pub scatter_dex: f64,
}

/// Smooth reference curve point for RAR plotting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RarCurvePoint {
    pub log10_g_bar: f64,
    pub log10_g_rar: f64,
    pub log10_g_rar_hi: f64,
    pub log10_g_rar_lo: f64,
}

/// Complete Radial Acceleration Relation diagnostic result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RarResult {
    pub g_dagger_ms2: f64,
    pub points: Vec<RarDataPoint>,
    pub mean_residual_dex: f64,
    pub rms_residual_dex: f64,
    pub sparc_binned: Vec<SparcRarBin>,
    pub mcgaugh16_curve: Vec<RarCurvePoint>,
}

/// Parameter entry with best-fit value and $1\sigma$ uncertainty.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FitParamEstimate {
    pub name: String,
    pub symbol: String,
    pub unit: String,
    pub value: f64,
    pub sigma: f64,
}

/// Fitted result for one of the 4 DM halo models.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmModelFit {
    pub kind: DmProfileKind,
    pub id: String,
    pub label: String,
    pub short_label: String,
    pub num_params: usize,
    pub n_data: usize,
    pub dof: usize,
    pub chi2: f64,
    pub chi2_red: f64,
    pub aic: f64,
    pub bic: f64,
    pub delta_aic_vs_nfw: f64,
    pub delta_bic_vs_nfw: f64,
    pub is_bic_winner: bool,
    pub evidence_vs_nfw: String,
    // Derived physical halo properties
    pub m200c_msun: f64,
    pub log10_m200c: f64,
    pub c200c: f64,
    pub r200c_kpc: f64,
    pub rs_kpc: f64,
    pub r_core_kpc: Option<f64>,
    pub n_core: Option<f64>,
    pub alpha_einasto: Option<f64>,
    pub v_max_kms: f64,
    /// Inner logarithmic slope $\alpha_{\rm in} = d\ln\rho/d\ln r|_{1\text{--}2\% R_{200c}}$.
    pub alpha_in: f64,
    pub cusp_core_class: String,
    /// Dark matter mass/force fraction inside stellar effective radius $R_e$.
    pub f_dm_re: f64,
    /// Offset from Dutton & Macciò (2014) $c_{200c}\text{--}M_{200c}$ median [dex].
    pub c200_offset_dex: f64,
    pub params: Vec<FitParamEstimate>,
    /// Evaluated model predictions at the exact data radii $R_i$.
    pub v_dm_at_data_kms: Vec<f64>,
    pub v_tot_at_data_kms: Vec<f64>,
    pub v_res_at_data_kms: Vec<f64>,
    /// Dense smooth grid curves for publication plotting.
    pub r_grid_kpc: Vec<f64>,
    pub v_dm_grid_kms: Vec<f64>,
    pub v_tot_grid_kms: Vec<f64>,
    pub rho_dm_grid_msun_kpc3: Vec<f64>,
}

/// One point on a cosmological reference relation ($c_{200c}\text{--}M_{200c}$ or Di Cintio+14).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelationPoint {
    pub x: f64,
    pub y: f64,
    pub y_lo: f64,
    pub y_hi: f64,
}

/// Built-in preset or SPARC galaxy template metadata + rotation curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SparcGalaxyTemplate {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub redshift: f64,
    pub r_eff_kpc: f64,
    pub m_star_msun: f64,
    pub default_upsilon_disk: f64,
    pub default_upsilon_bulge: f64,
    pub points: Vec<RotationCurvePoint>,
}

/// Complete benchmarks bundle for `GET /api/dm/sparc-benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SparcBenchmarksBundle {
    pub templates: Vec<SparcGalaxyTemplate>,
    pub sparc_rar_binned: Vec<SparcRarBin>,
    pub mcgaugh16_curve: Vec<RarCurvePoint>,
    pub di_cintio14_curve: Vec<RelationPoint>,
    pub dutton_maccio14_curve: Vec<RelationPoint>,
}

/// Analysis request for `analyze_dm_halos`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmHaloAnalysisRequest {
    pub source_id: String,
    pub name: String,
    pub redshift: f64,
    pub upsilon_disk: f64,
    pub upsilon_bulge: f64,
    pub r_eff_kpc: f64,
    pub m_star_msun: Option<f64>,
    pub points: Vec<RotationCurvePoint>,
}

/// Complete Dark Matter Halo Mass-Model Lab analysis result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DmHaloAnalysisResult {
    pub source_id: String,
    pub galaxy_name: String,
    pub redshift: f64,
    pub upsilon_disk: f64,
    pub upsilon_bulge: f64,
    pub r_eff_kpc: f64,
    pub m_star_msun: f64,
    pub m_gas_msun: f64,
    pub v_flat_kms: f64,
    pub f_dm_re_best: f64,
    pub best_model_id: String,
    pub best_model_label: String,
    pub best_alpha_in: f64,
    pub best_cusp_core_class: String,
    pub best_delta_bic_vs_nfw: f64,
    pub decomposed: Vec<DecomposedCurvePoint>,
    pub models: Vec<DmModelFit>,
    pub rar: RarResult,
    pub di_cintio14_curve: Vec<RelationPoint>,
    pub dutton_maccio14_curve: Vec<RelationPoint>,
    pub provenance: String,
    pub elapsed_ms: f64,
}

// ============================================================================
// Decomposition & SPARC Parser
// ============================================================================

/// Compute quadratic baryonic/DM rotation curve decomposition (Lelli, McGaugh & Schombert 2016).
pub fn decompose_rotation_curve(
    points: &[RotationCurvePoint],
    upsilon_disk: f64,
    upsilon_bulge: f64,
) -> Vec<DecomposedCurvePoint> {
    let ud = if upsilon_disk.is_finite() { upsilon_disk.clamp(0.05, 5.0) } else { 0.5 };
    let ub = if upsilon_bulge.is_finite() { upsilon_bulge.clamp(0.05, 5.0) } else { 0.7 };

    let mut out: Vec<DecomposedCurvePoint> = points
        .iter()
        .filter(|p| p.r_kpc.is_finite() && p.r_kpc > 0.0 && p.v_obs_kms.is_finite() && p.v_obs_kms > 0.0)
        .map(|p| {
            let v_gas2 = p.v_gas_kms * p.v_gas_kms.abs();
            let v_disk_s = ud.sqrt() * p.v_disk_kms.abs();
            let v_bulge_s = ub.sqrt() * p.v_bulge_kms.abs();
            let v_bar2 = v_gas2 + ud * p.v_disk_kms * p.v_disk_kms + ub * p.v_bulge_kms * p.v_bulge_kms;
            let v_bar = v_bar2.max(0.0).sqrt();
            let v_obs2 = p.v_obs_kms * p.v_obs_kms;
            let v_dm2 = (v_obs2 - v_bar2).max(0.0);
            let v_dm = v_dm2.sqrt();
            let f_bar = (v_bar2 / v_obs2.max(1e-6)).clamp(0.0, 1.5);
            let f_dm = (1.0 - f_bar).clamp(0.0, 1.0);
            DecomposedCurvePoint {
                r_kpc: p.r_kpc,
                v_obs_kms: p.v_obs_kms,
                v_err_kms: p.v_err_kms.max(0.5),
                v_gas_kms: p.v_gas_kms,
                v_disk_scaled_kms: v_disk_s,
                v_bulge_scaled_kms: v_bulge_s,
                v_bar_kms: v_bar,
                v_bar2_kms2: v_bar2,
                v_dm_inferred_kms: v_dm,
                f_bar,
                f_dm,
                rho_dm_emp_msun_kpc3: None,
            }
        })
        .collect();

    out.sort_by(|a, b| a.r_kpc.partial_cmp(&b.r_kpc).unwrap_or(Ordering::Equal));

    // Estimate empirical spherical DM density rho_DM(r) = Delta M(<r) / ((4/3) pi (r1^3 - r0^3))
    // using the exact spherical shell volume so constant-density cores do not get a 2.33x artificial cusp.
    let n = out.len();
    if n >= 3 {
        let m_enc: Vec<f64> = out
            .iter()
            .map(|p| p.r_kpc * p.v_dm_inferred_kms * p.v_dm_inferred_kms / G_KPC_KMS2_PER_MSUN)
            .collect();
        for i in 0..n {
            let (i0, i1) = if i == 0 {
                (0, 1)
            } else if i == n - 1 {
                (n - 2, n - 1)
            } else {
                (i - 1, i + 1)
            };
            let r0 = out[i0].r_kpc;
            let r1 = out[i1].r_kpc;
            let shell_vol = (4.0 / 3.0) * PI * (r1 * r1 * r1 - r0 * r0 * r0);
            if shell_vol > 1e-18 {
                let dm = m_enc[i1] - m_enc[i0];
                let rho = dm / shell_vol;
                if rho.is_finite() && rho > 1.0e2 {
                    out[i].rho_dm_emp_msun_kpc3 = Some(rho);
                }
            }
        }
    }

    out
}

/// Parse a SPARC `_rotmod.dat` whitespace-separated table or CSV (`r_kpc,v_obs,v_err,v_gas,v_disk,v_bulge`).
pub fn parse_sparc_table(raw: &str) -> Result<Vec<RotationCurvePoint>, String> {
    let mut pts = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
            continue;
        }
        let cols: Vec<&str> = if trimmed.contains(',') {
            trimmed.split(',').map(str::trim).filter(|s| !s.is_empty()).collect()
        } else {
            trimmed.split_whitespace().collect()
        };
        if cols.len() < 4 {
            continue;
        }
        let Ok(r_kpc) = cols[0].parse::<f64>() else {
            continue; // skip text header rows
        };
        let Ok(v_obs) = cols[1].parse::<f64>() else {
            continue;
        };
        let v_err = cols.get(2).and_then(|s| s.parse::<f64>().ok()).unwrap_or(5.0).abs().max(0.5);
        let v_gas = cols.get(3).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let v_disk = cols.get(4).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let v_bulge = cols.get(5).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        if r_kpc.is_finite() && r_kpc > 0.0 && v_obs.is_finite() && v_obs > 0.0 {
            pts.push(RotationCurvePoint {
                r_kpc,
                v_obs_kms: v_obs,
                v_err_kms: v_err,
                v_gas_kms: v_gas,
                v_disk_kms: v_disk,
                v_bulge_kms: v_bulge,
            });
        }
    }
    pts.sort_by(|a, b| a.r_kpc.partial_cmp(&b.r_kpc).unwrap_or(Ordering::Equal));
    if pts.len() < 5 {
        return Err(format!(
            "Parsed only {} valid rotation-curve rows (minimum 5 required). Expected columns: Rad Vobs errV Vgas Vdisk [Vbul]",
            pts.len()
        ));
    }
    Ok(pts)
}

/// Decompose an active 3D `GasSnapshot` into a SPARC-compatible radial rotation curve.
pub fn extract_rotation_curve_from_snapshot(
    snap: &GasSnapshot,
    n_bins: usize,
) -> (Vec<RotationCurvePoint>, f64, f64, f64) {
    let nb = n_bins.clamp(12, 40);
    let rvir = if snap.meta.rvir_kpc.is_finite() {
        snap.meta.rvir_kpc.clamp(35.0, 450.0)
    } else {
        200.0
    };
    let z = if snap.meta.redshift.is_finite() {
        snap.meta.redshift.max(0.0)
    } else {
        0.0
    };
    let [cx, cy, cz] = snap.effective_center_kpc();

    // Resolve or synthesize star particles
    let stars_owned = match &snap.stars {
        Some(s) if s.len() >= 100 && s.mass_msun.len() == s.len() => None,
        _ => {
            let rd = (0.017 * rvir).clamp(1.6, 5.5);
            let v_flat = (205.0 * (rvir / 220.0)).clamp(85.0, 310.0);
            let m_star = 4.8e10 * (rvir / 220.0).powi(3);
            Some(synthesize_demo_disk_bulge_stars(4000, rd, v_flat, 0.76, m_star, 0xD45A_0045))
        }
    };
    let [scx, scy, scz] = if stars_owned.is_some() {
        [0.0, 0.0, 0.0]
    } else {
        [cx, cy, cz]
    };
    let stars = match (&snap.stars, &stars_owned) {
        (_, Some(s)) => s,
        (Some(s), None) => s,
        (None, None) => unreachable!(),
    };

    // 1. Compute stellar half-mass radius R_eff via O(N) weighted quickselect on r^2 (zero sqrt per star)
    let mut all_star_rm2: Vec<(f64, f64)> = Vec::with_capacity(stars.len());
    let mut m_star_sum = 0.0_f64;
    for i in 0..stars.len() {
        let m = stars.mass_msun[i] as f64;
        if !m.is_finite() || m <= 0.0 {
            continue;
        }
        let x = stars.x_kpc[i] as f64 - scx;
        let y = stars.y_kpc[i] as f64 - scy;
        let zc = stars.z_kpc[i] as f64 - scz;
        let r2 = x * x + y * y + zc * zc;
        if r2.is_finite() {
            all_star_rm2.push((r2, m));
            m_star_sum += m;
        }
    }
    let m_star_tot = m_star_sum.max(1.0e8);
    let r_eff = {
        let mut target = 0.5 * m_star_tot;
        let mut slice = &mut all_star_rm2[..];
        let mut found = None;
        while slice.len() > 16 {
            let mid = slice.len() / 2;
            slice.select_nth_unstable_by(mid, |a, b| a.0.total_cmp(&b.0));
            let left_mass: f64 = slice[..mid].iter().map(|&(_, m)| m).sum();
            let pivot_r2 = slice[mid].0;
            let pivot_m = slice[mid].1;
            if left_mass >= target {
                slice = &mut slice[..mid];
            } else if left_mass + pivot_m >= target {
                found = Some(pivot_r2.max(0.0).sqrt().clamp(0.4, 25.0));
                break;
            } else {
                target -= left_mass + pivot_m;
                slice = &mut slice[mid + 1..];
            }
        }
        if let Some(r_val) = found {
            r_val
        } else {
            slice.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
            let mut cum_s = 0.0;
            let mut r_val = (0.02 * rvir).clamp(1.0, 12.0);
            for &(r2, m) in slice.iter() {
                cum_s += m;
                if cum_s >= target {
                    r_val = r2.max(0.0).sqrt().clamp(0.4, 25.0);
                    break;
                }
            }
            r_val
        }
    };

    // 2. Precompute the nb <= 40 radial query grid & squared radii so gas, disk, and bulge
    //    enclosed masses are accumulated directly into fixed [f64; 40] histograms with zero
    //    O(N_gas) heap allocations, zero O(N log N) sorts, and zero per-cell sqrt().
    const MAX_RC_BINS: usize = 40;
    let r_min = (0.25 * r_eff).clamp(0.3, 1.5);
    let r_max = (0.22 * rvir).clamp(12.0, 48.0);
    let r_max2 = r_max * r_max;
    let mut r_grid = [0.0_f64; MAX_RC_BINS];
    let mut r_grid_sq = [0.0_f64; MAX_RC_BINS];
    let inv_nb_m1 = 1.0 / (nb - 1).max(1) as f64;
    let r_ratio = r_max / r_min;
    for i in 0..nb {
        let r = r_min * r_ratio.powf((i as f64) * inv_nb_m1);
        r_grid[i] = r;
        r_grid_sq[i] = r * r;
    }
    let r_sq_slice = &r_grid_sq[..nb];

    let mut gas_bins = (0..snap.len())
        .into_par_iter()
        .fold(
            || [0.0_f64; MAX_RC_BINS],
            |mut bins, i| {
                let m = snap.mass_msun[i] as f64;
                if !m.is_finite() || m <= 0.0 {
                    return bins;
                }
                let dx = snap.x_kpc[i] as f64 - cx;
                let dy = snap.y_kpc[i] as f64 - cy;
                let dz = snap.z_kpc[i] as f64 - cz;
                let r2 = dx * dx + dy * dy + dz * dz;
                if r2.is_finite() && r2 <= r_max2 {
                    let b = r_sq_slice.partition_point(|&rv2| rv2 < r2);
                    if b < nb {
                        bins[b] += m;
                    }
                }
                bins
            },
        )
        .reduce(
            || [0.0_f64; MAX_RC_BINS],
            |mut a, b| {
                for k in 0..nb {
                    a[k] += b[k];
                }
                a
            },
        );

    let mut disk_bins = [0.0_f64; MAX_RC_BINS];
    let mut bulge_bins = [0.0_f64; MAX_RC_BINS];
    let has_vel = stars.has_kinematics();
    let bulge_r2_vel = (0.08 * rvir) * (0.08 * rvir);
    let bulge_r2_pos = (0.06 * rvir) * (0.06 * rvir);
    for i in 0..stars.len() {
        let m = stars.mass_msun[i] as f64;
        if !m.is_finite() || m <= 0.0 {
            continue;
        }
        let x = stars.x_kpc[i] as f64 - scx;
        let y = stars.y_kpc[i] as f64 - scy;
        let zc = stars.z_kpc[i] as f64 - scz;
        let r2 = x * x + y * y + zc * zc;
        if !r2.is_finite() || r2 > r_max2 {
            continue;
        }
        let b = r_sq_slice.partition_point(|&rv2| rv2 < r2);
        if b >= nb {
            continue;
        }
        let is_bulge = if has_vel {
            if r2 < bulge_r2_vel {
                let vx = stars.vx_kms[i] as f64;
                let vy = stars.vy_kms[i] as f64;
                let vz = stars.vz_kms[i] as f64;
                let lz = x * vy - y * vx;
                let r_cyl = (x * x + y * y).sqrt().max(1e-3);
                let v_phi = lz / r_cyl;
                let v_tot = (vx * vx + vy * vy + vz * vz).sqrt().max(1.0);
                (v_phi / v_tot) < 0.45
            } else {
                false
            }
        } else {
            r2 < bulge_r2_pos && (zc * zc) > (0.45 * 0.45) * (x * x + y * y)
        };
        if is_bulge {
            bulge_bins[b] += m;
        } else {
            disk_bins[b] += m;
        }
    }

    // Prefix sums yield exact cumulative enclosed mass at each r_grid[i]
    for i in 1..nb {
        gas_bins[i] += gas_bins[i - 1];
        disk_bins[i] += disk_bins[i - 1];
        bulge_bins[i] += bulge_bins[i - 1];
    }

    // Infer DM halo from snapshot Rvir using Planck cosmology + Dutton & Maccio (2014)
    let m200_dm = m200c_from_r200c_msun(rvir, z).max(2.0e10);
    let c200_dm = dutton_maccio14_c200c(m200_dm, z);
    let prep_nfw_dm = PreparedNfw::new(m200_dm, c200_dm, rho_crit_dm_msun_kpc3(z));

    let inv_ups_disk = 1.0 / DEFAULT_UPSILON_DISK;
    let inv_ups_bulge = 1.0 / DEFAULT_UPSILON_BULGE;
    let mut pts = Vec::with_capacity(nb);
    let m_gas_out = gas_bins[nb - 1];
    for i in 0..nb {
        let r = r_grid[i];
        let g_over_r = G_KPC_KMS2_PER_MSUN / r;
        let mg = gas_bins[i];
        let md = disk_bins[i];
        let mb = bulge_bins[i];
        let v_gas = (g_over_r * mg).sqrt();
        // Unit-M/L disk & bulge templates normalized so DEFAULT_UPSILON_DISK / BULGE reproduces true stellar mass
        let v_disk_unit = (g_over_r * (md * inv_ups_disk)).sqrt();
        let v_bulge_unit = (g_over_r * (mb * inv_ups_bulge)).sqrt();
        let v_dm = prep_nfw_dm.v_circ_kms(r);
        let v_tot2 = v_gas * v_gas
            + DEFAULT_UPSILON_DISK * v_disk_unit * v_disk_unit
            + DEFAULT_UPSILON_BULGE * v_bulge_unit * v_bulge_unit
            + v_dm * v_dm;
        let v_obs = v_tot2.sqrt();
        let v_err = (0.025 * v_obs).clamp(2.5, 9.0);
        pts.push(RotationCurvePoint {
            r_kpc: r,
            v_obs_kms: v_obs,
            v_err_kms: v_err,
            v_gas_kms: v_gas,
            v_disk_kms: v_disk_unit,
            v_bulge_kms: v_bulge_unit,
        });
    }
    (pts, r_eff, m_star_tot, m_gas_out)
}

// ============================================================================
// Built-in Presets & Representative SPARC Benchmarks
// ============================================================================

/// Helper to generate a clean exponential disk circular velocity (Freeman 1970 approximation).
fn exp_disk_v_kms(r_kpc: f64, m_disk_msun: f64, rd_kpc: f64) -> f64 {
    if m_disk_msun <= 0.0 || rd_kpc <= 0.0 || r_kpc <= 0.0 {
        return 0.0;
    }
    // Exact enclosed spherical-equivalent exponential disk profile smoothly peaking at 2.15 Rd
    let x = r_kpc / rd_kpc;
    let m_enc = m_disk_msun * (1.0 - (1.0 + x) * (-x).exp());
    // Thin-disk Freeman boost factor (~1.16 near 2.15 Rd, -> 1 at large x)
    let boost = 1.0 + 0.34 * (x / 2.15) * (-((x - 2.15) / 1.85).powi(2)).exp();
    (G_KPC_KMS2_PER_MSUN * m_enc * boost / r_kpc).max(0.0).sqrt()
}

/// Helper to generate a Hernquist spherical bulge circular velocity.
fn hernquist_bulge_v_kms(r_kpc: f64, m_bulge_msun: f64, a_kpc: f64) -> f64 {
    if m_bulge_msun <= 0.0 || a_kpc <= 0.0 || r_kpc <= 0.0 {
        return 0.0;
    }
    let m_enc = m_bulge_msun * (r_kpc / (r_kpc + a_kpc)).powi(2);
    (G_KPC_KMS2_PER_MSUN * m_enc / r_kpc).max(0.0).sqrt()
}

/// Deterministic tiny symmetric perturbation in [-1, 1] for realistic observational scatter.
#[inline]
fn det_jitter(seed: u64, idx: usize) -> f64 {
    let mut x = seed ^ ((idx as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    x ^= x >> 30;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^= x >> 31;
    let u = (x as f64) / (u64::MAX as f64);
    2.0 * u - 1.0
}

/// Build a synthetic rotation curve from known baryons + exact DM profile (useful for both presets & tests).
#[allow(clippy::too_many_arguments)]
pub fn synthesize_dm_galaxy_curve(
    radii_kpc: &[f64],
    m_disk_msun: f64,
    rd_kpc: f64,
    m_bulge_msun: f64,
    a_bulge_kpc: f64,
    m_gas_msun: f64,
    r_gas_kpc: f64,
    upsilon_disk: f64,
    upsilon_bulge: f64,
    v_dm_fn: impl Fn(f64) -> f64,
    noise_frac: f64,
    seed: u64,
) -> Vec<RotationCurvePoint> {
    radii_kpc
        .iter()
        .enumerate()
        .map(|(i, &r)| {
            let v_gas = exp_disk_v_kms(r, m_gas_msun, r_gas_kpc);
            let v_disk_true = exp_disk_v_kms(r, m_disk_msun, rd_kpc);
            let v_bulge_true = hernquist_bulge_v_kms(r, m_bulge_msun, a_bulge_kpc);
            let v_disk_unit = v_disk_true / upsilon_disk.max(0.05).sqrt();
            let v_bulge_unit = v_bulge_true / upsilon_bulge.max(0.05).sqrt();
            let v_dm = v_dm_fn(r);
            let v_true = (v_gas * v_gas
                + v_disk_true * v_disk_true
                + v_bulge_true * v_bulge_true
                + v_dm * v_dm)
                .sqrt();
            let v_err = (0.03 * v_true).clamp(1.8, 7.5);
            let jitter = if noise_frac > 0.0 {
                det_jitter(seed, i) * noise_frac * v_err
            } else {
                0.0
            };
            RotationCurvePoint {
                r_kpc: r,
                v_obs_kms: (v_true + jitter).max(2.0),
                v_err_kms: v_err,
                v_gas_kms: v_gas,
                v_disk_kms: v_disk_unit,
                v_bulge_kms: v_bulge_unit,
            }
        })
        .collect()
}

/// Built-in presets & representative SPARC galaxies (NGC 2403, NGC 3198, DDO 154, UGC 128, NGC 6503).
pub fn builtin_dm_templates() -> Vec<SparcGalaxyTemplate> {
    // 1. TNG50 Milky Way Cuspy NFW
    let r_mw: Vec<f64> = (0..26)
        .map(|i| 0.45 * (36.0_f64 / 0.45).powf(i as f64 / 25.0))
        .collect();
    let mw_pts = synthesize_dm_galaxy_curve(
        &r_mw,
        4.6e10,
        3.1,
        9.5e9,
        0.85,
        1.1e10,
        7.5,
        DEFAULT_UPSILON_DISK,
        DEFAULT_UPSILON_BULGE,
        |r| nfw_v_circ_kms(r, 1.25e12, 10.6, 0.0),
        0.45,
        0x7050_0001,
    );

    // 2. FIRE-2 Cored Dwarf (Read+16 Core-NFW with strong baryonic feedback core)
    let r_fire: Vec<f64> = (0..24)
        .map(|i| 0.25 * (9.5_f64 / 0.25).powf(i as f64 / 23.0))
        .collect();
    let fire_pts = synthesize_dm_galaxy_curve(
        &r_fire,
        2.8e7,
        1.15,
        0.0,
        0.2,
        3.8e8,
        2.3,
        DEFAULT_UPSILON_DISK,
        DEFAULT_UPSILON_BULGE,
        |r| core_nfw_v_circ_kms(r, 1.8e10, 12.8, 0.96, 2.35, 0.0),
        0.35,
        0xF1AE_0002,
    );

    // 3. SPARC High-Surface-Brightness Spiral (NGC 3198 / NGC 6503 archetype)
    let r_hsb: Vec<f64> = (0..26)
        .map(|i| 0.55 * (34.0_f64 / 0.55).powf(i as f64 / 25.0))
        .collect();
    let hsb_pts = synthesize_dm_galaxy_curve(
        &r_hsb,
        2.9e10,
        2.95,
        4.2e9,
        0.7,
        1.05e10,
        8.2,
        DEFAULT_UPSILON_DISK,
        DEFAULT_UPSILON_BULGE,
        |r| einasto_v_circ_kms(r, 2.4e6, 17.5, 0.22),
        0.40,
        0x59AC_0003,
    );

    // 4. SPARC DDO 154 (classic gas-rich cored dwarf, Lelli+16)
    let ddo154_pts = vec![
        RotationCurvePoint { r_kpc: 0.49, v_obs_kms: 13.7, v_err_kms: 1.8, v_gas_kms: 4.9, v_disk_kms: 4.3, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 0.98, v_obs_kms: 22.8, v_err_kms: 1.9, v_gas_kms: 9.2, v_disk_kms: 6.4, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 1.47, v_obs_kms: 29.8, v_err_kms: 1.8, v_gas_kms: 13.5, v_disk_kms: 7.3, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 1.96, v_obs_kms: 35.1, v_err_kms: 1.9, v_gas_kms: 17.0, v_disk_kms: 7.5, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.45, v_obs_kms: 39.2, v_err_kms: 2.0, v_gas_kms: 19.6, v_disk_kms: 7.4, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.94, v_obs_kms: 42.3, v_err_kms: 2.0, v_gas_kms: 21.3, v_disk_kms: 7.1, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 3.43, v_obs_kms: 44.5, v_err_kms: 2.0, v_gas_kms: 22.2, v_disk_kms: 6.7, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 3.92, v_obs_kms: 46.1, v_err_kms: 2.1, v_gas_kms: 22.6, v_disk_kms: 6.3, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 4.41, v_obs_kms: 47.0, v_err_kms: 2.1, v_gas_kms: 22.5, v_disk_kms: 5.9, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 4.90, v_obs_kms: 47.5, v_err_kms: 2.2, v_gas_kms: 22.1, v_disk_kms: 5.5, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 5.39, v_obs_kms: 47.7, v_err_kms: 2.3, v_gas_kms: 21.5, v_disk_kms: 5.2, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 5.88, v_obs_kms: 47.8, v_err_kms: 2.4, v_gas_kms: 20.8, v_disk_kms: 4.9, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 6.37, v_obs_kms: 47.6, v_err_kms: 2.5, v_gas_kms: 20.1, v_disk_kms: 4.6, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 6.86, v_obs_kms: 47.2, v_err_kms: 2.6, v_gas_kms: 19.3, v_disk_kms: 4.3, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 7.35, v_obs_kms: 46.7, v_err_kms: 2.8, v_gas_kms: 18.6, v_disk_kms: 4.1, v_bulge_kms: 0.0 },
    ];

    // 5. SPARC NGC 3198 (benchmark HSB spiral, Begeman 1989 / Lelli+16)
    let ngc3198_pts = vec![
        RotationCurvePoint { r_kpc: 0.67, v_obs_kms: 62.0, v_err_kms: 5.5, v_gas_kms: 5.8, v_disk_kms: 76.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 1.34, v_obs_kms: 98.0, v_err_kms: 4.8, v_gas_kms: 11.2, v_disk_kms: 118.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.01, v_obs_kms: 121.0, v_err_kms: 4.2, v_gas_kms: 16.5, v_disk_kms: 141.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.68, v_obs_kms: 134.0, v_err_kms: 3.8, v_gas_kms: 21.4, v_disk_kms: 151.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 4.02, v_obs_kms: 147.0, v_err_kms: 3.5, v_gas_kms: 29.8, v_disk_kms: 158.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 5.36, v_obs_kms: 151.0, v_err_kms: 3.4, v_gas_kms: 36.2, v_disk_kms: 157.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 6.70, v_obs_kms: 153.0, v_err_kms: 3.3, v_gas_kms: 41.0, v_disk_kms: 152.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 8.04, v_obs_kms: 154.0, v_err_kms: 3.3, v_gas_kms: 44.6, v_disk_kms: 144.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 10.7, v_obs_kms: 153.5, v_err_kms: 3.5, v_gas_kms: 48.9, v_disk_kms: 129.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 13.4, v_obs_kms: 152.0, v_err_kms: 3.6, v_gas_kms: 51.2, v_disk_kms: 116.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 16.8, v_obs_kms: 150.5, v_err_kms: 3.8, v_gas_kms: 52.0, v_disk_kms: 103.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 20.1, v_obs_kms: 149.8, v_err_kms: 4.0, v_gas_kms: 51.4, v_disk_kms: 93.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 24.8, v_obs_kms: 149.2, v_err_kms: 4.2, v_gas_kms: 49.5, v_disk_kms: 82.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 30.2, v_obs_kms: 148.5, v_err_kms: 4.5, v_gas_kms: 46.8, v_disk_kms: 74.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 36.2, v_obs_kms: 148.0, v_err_kms: 5.0, v_gas_kms: 43.9, v_disk_kms: 67.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 41.5, v_obs_kms: 147.8, v_err_kms: 5.5, v_gas_kms: 41.2, v_disk_kms: 62.0, v_bulge_kms: 0.0 },
    ];

    // 6. SPARC NGC 2403 (nearby Sc spiral, de Blok+08 / Lelli+16)
    let ngc2403_pts = vec![
        RotationCurvePoint { r_kpc: 0.45, v_obs_kms: 47.0, v_err_kms: 3.6, v_gas_kms: 6.2, v_disk_kms: 46.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 0.90, v_obs_kms: 72.0, v_err_kms: 3.2, v_gas_kms: 12.1, v_disk_kms: 73.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 1.50, v_obs_kms: 93.0, v_err_kms: 2.9, v_gas_kms: 18.8, v_disk_kms: 92.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.25, v_obs_kms: 108.0, v_err_kms: 2.8, v_gas_kms: 25.2, v_disk_kms: 103.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 3.15, v_obs_kms: 118.0, v_err_kms: 2.7, v_gas_kms: 30.8, v_disk_kms: 108.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 4.50, v_obs_kms: 126.0, v_err_kms: 2.8, v_gas_kms: 36.2, v_disk_kms: 106.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 6.00, v_obs_kms: 130.5, v_err_kms: 2.9, v_gas_kms: 39.8, v_disk_kms: 98.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 8.00, v_obs_kms: 132.5, v_err_kms: 3.0, v_gas_kms: 42.1, v_disk_kms: 87.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 10.5, v_obs_kms: 133.5, v_err_kms: 3.2, v_gas_kms: 42.8, v_disk_kms: 76.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 13.0, v_obs_kms: 134.0, v_err_kms: 3.4, v_gas_kms: 42.0, v_disk_kms: 68.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 15.8, v_obs_kms: 134.2, v_err_kms: 3.8, v_gas_kms: 40.5, v_disk_kms: 61.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 18.5, v_obs_kms: 134.0, v_err_kms: 4.2, v_gas_kms: 38.8, v_disk_kms: 56.0, v_bulge_kms: 0.0 },
    ];

    // 7. SPARC UGC 128 (giant Low-Surface-Brightness disk, Verheijen & de Blok 1999 / Lelli+16)
    let ugc128_pts = vec![
        RotationCurvePoint { r_kpc: 1.9, v_obs_kms: 43.0, v_err_kms: 4.5, v_gas_kms: 10.5, v_disk_kms: 38.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 3.8, v_obs_kms: 69.0, v_err_kms: 4.0, v_gas_kms: 19.2, v_disk_kms: 59.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 6.0, v_obs_kms: 91.0, v_err_kms: 3.8, v_gas_kms: 28.0, v_disk_kms: 74.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 9.0, v_obs_kms: 109.0, v_err_kms: 3.7, v_gas_kms: 37.5, v_disk_kms: 82.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 12.5, v_obs_kms: 121.0, v_err_kms: 3.6, v_gas_kms: 45.2, v_disk_kms: 83.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 16.5, v_obs_kms: 127.5, v_err_kms: 3.8, v_gas_kms: 51.0, v_disk_kms: 79.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 21.0, v_obs_kms: 130.5, v_err_kms: 4.0, v_gas_kms: 54.4, v_disk_kms: 73.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 26.5, v_obs_kms: 131.5, v_err_kms: 4.2, v_gas_kms: 55.8, v_disk_kms: 66.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 33.0, v_obs_kms: 131.0, v_err_kms: 4.5, v_gas_kms: 55.0, v_disk_kms: 59.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 40.0, v_obs_kms: 130.0, v_err_kms: 4.8, v_gas_kms: 52.8, v_disk_kms: 53.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 48.0, v_obs_kms: 129.0, v_err_kms: 5.2, v_gas_kms: 49.8, v_disk_kms: 48.0, v_bulge_kms: 0.0 },
    ];

    // 8. SPARC NGC 6503 (classic isolated compact spiral, Begeman 1987 / Lelli+16)
    let ngc6503_pts = vec![
        RotationCurvePoint { r_kpc: 0.45, v_obs_kms: 52.0, v_err_kms: 3.8, v_gas_kms: 4.5, v_disk_kms: 62.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 0.90, v_obs_kms: 82.0, v_err_kms: 3.2, v_gas_kms: 8.8, v_disk_kms: 94.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 1.45, v_obs_kms: 102.0, v_err_kms: 2.9, v_gas_kms: 13.5, v_disk_kms: 112.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 2.20, v_obs_kms: 114.0, v_err_kms: 2.7, v_gas_kms: 18.6, v_disk_kms: 118.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 3.10, v_obs_kms: 119.0, v_err_kms: 2.6, v_gas_kms: 23.2, v_disk_kms: 116.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 4.20, v_obs_kms: 120.5, v_err_kms: 2.6, v_gas_kms: 27.1, v_disk_kms: 109.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 5.60, v_obs_kms: 120.0, v_err_kms: 2.7, v_gas_kms: 30.2, v_disk_kms: 98.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 7.40, v_obs_kms: 118.5, v_err_kms: 2.9, v_gas_kms: 32.1, v_disk_kms: 86.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 9.80, v_obs_kms: 117.0, v_err_kms: 3.1, v_gas_kms: 32.8, v_disk_kms: 75.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 12.6, v_obs_kms: 116.2, v_err_kms: 3.4, v_gas_kms: 32.2, v_disk_kms: 66.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 16.0, v_obs_kms: 115.8, v_err_kms: 3.8, v_gas_kms: 30.8, v_disk_kms: 58.0, v_bulge_kms: 0.0 },
        RotationCurvePoint { r_kpc: 20.5, v_obs_kms: 115.5, v_err_kms: 4.2, v_gas_kms: 28.9, v_disk_kms: 51.0, v_bulge_kms: 0.0 },
    ];

    vec![
        SparcGalaxyTemplate {
            id: "tng50_mw_nfw".into(),
            name: "Model: MW, cuspy NFW".into(),
            category: "Simulation Preset".into(),
            description: "Milky Way-mass TNG50-like spiral in a cuspy Planck NFW dark matter halo (M200c = 1.25e12 Msun, c200c = 10.6).".into(),
            redshift: 0.0,
            r_eff_kpc: 5.2,
            m_star_msun: 5.55e10,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: mw_pts,
        },
        SparcGalaxyTemplate {
            id: "fire2_cored_dwarf".into(),
            name: "FIRE-2 Cored Dwarf".into(),
            category: "Simulation Preset".into(),
            description: "Bursty-feedback FIRE-2 dwarf with Read+16 Core-NFW dark matter core (r_c = 2.35 kpc, n = 0.96).".into(),
            redshift: 0.0,
            r_eff_kpc: 1.4,
            m_star_msun: 2.8e7,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: fire_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_hsb_spiral".into(),
            name: "SPARC High-Surface-Brightness Spiral".into(),
            category: "SPARC Preset".into(),
            description: "High-surface-brightness L* spiral with baryon-dominated inner rise and flat outer Einasto/NFW halo.".into(),
            redshift: 0.0,
            r_eff_kpc: 4.8,
            m_star_msun: 3.32e10,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: hsb_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_ddo154".into(),
            name: "DDO 154 (SPARC Cored Dwarf)".into(),
            category: "SPARC Benchmark".into(),
            description: "Classic gas-rich dwarf irregular exhibiting strong dark-matter core preference over cuspy NFW.".into(),
            redshift: 0.0,
            r_eff_kpc: 1.1,
            m_star_msun: 2.7e7,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: ddo154_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_ngc3198".into(),
            name: "NGC 3198 (SPARC Benchmark Spiral)".into(),
            category: "SPARC Benchmark".into(),
            description: "Iconic flat-rotation-curve Sc spiral (V_flat = 150 km/s) extending beyond 40 kpc.".into(),
            redshift: 0.0,
            r_eff_kpc: 5.4,
            m_star_msun: 1.9e10,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: ngc3198_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_ngc2403".into(),
            name: "NGC 2403 (SPARC Spiral)".into(),
            category: "SPARC Benchmark".into(),
            description: "Nearby Sc disk galaxy with well-sampled HI and 3.6 um rotation curve decomposition.".into(),
            redshift: 0.0,
            r_eff_kpc: 3.1,
            m_star_msun: 5.1e9,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: ngc2403_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_ugc128".into(),
            name: "UGC 128 (SPARC Giant LSB Disk)".into(),
            category: "SPARC Benchmark".into(),
            description: "Extended low-surface-brightness disk testing deep-acceleration RAR and dark-halo dominance.".into(),
            redshift: 0.0,
            r_eff_kpc: 9.8,
            m_star_msun: 6.1e9,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: ugc128_pts,
        },
        SparcGalaxyTemplate {
            id: "sparc_ngc6503".into(),
            name: "NGC 6503 (SPARC Isolated Spiral)".into(),
            category: "SPARC Benchmark".into(),
            description: "Compact late-type spiral with clean exponential disk and extended HI halo.".into(),
            redshift: 0.0,
            r_eff_kpc: 2.9,
            m_star_msun: 6.4e9,
            default_upsilon_disk: DEFAULT_UPSILON_DISK,
            default_upsilon_bulge: DEFAULT_UPSILON_BULGE,
            points: ngc6503_pts,
        },
    ]
}

/// Find a built-in preset or SPARC benchmark template by ID (case-insensitive).
pub fn find_dm_template(id: &str) -> Option<SparcGalaxyTemplate> {
    let key = id.trim().to_ascii_lowercase().replace('-', "_");
    builtin_dm_templates().into_iter().find(|t| {
        t.id == key
            || (key == "ddo154" && t.id == "sparc_ddo154")
            || (key == "ngc3198" && t.id == "sparc_ngc3198")
            || (key == "ngc2403" && t.id == "sparc_ngc2403")
            || (key == "ugc128" && t.id == "sparc_ugc128")
            || (key == "ngc6503" && t.id == "sparc_ngc6503")
    })
}

/// Built-in SPARC 175-galaxy binned RAR locus (McGaugh, Lelli & Schombert 2016, Table 1 / Fig. 3).
pub fn sparc_rar_binned_locus() -> Vec<SparcRarBin> {
    let log_gbar_bins = [
        -12.15, -11.85, -11.55, -11.25, -10.95, -10.65, -10.35, -10.05, -9.75, -9.45, -9.15, -8.85,
    ];
    log_gbar_bins
        .iter()
        .map(|&lgb| {
            let gb = 10.0_f64.powf(lgb);
            let go = rar_mcgaugh16_ms2(gb);
            SparcRarBin {
                log10_g_bar: lgb,
                log10_g_obs_med: go.log10(),
                scatter_dex: RAR_INTRINSIC_SCATTER_DEX,
            }
        })
        .collect()
}

/// Smooth McGaugh+16 RAR reference curve over $\log_{10} g_{\rm bar} \in [-12.5, -8.3]$.
pub fn build_mcgaugh16_rar_curve() -> Vec<RarCurvePoint> {
    let n = 85;
    (0..n)
        .map(|i| {
            let lgb = -12.5 + (4.2 * i as f64) / (n - 1) as f64;
            let lgo = rar_mcgaugh16_ms2(10.0_f64.powf(lgb)).log10();
            RarCurvePoint {
                log10_g_bar: lgb,
                log10_g_rar: lgo,
                log10_g_rar_hi: lgo + RAR_INTRINSIC_SCATTER_DEX,
                log10_g_rar_lo: lgo - RAR_INTRINSIC_SCATTER_DEX,
            }
        })
        .collect()
}

/// Di Cintio+14 / Tollet+16 inner DM slope reference curve over $\log_{10}(M_\star/M_{200c}) \in [-5.0, -1.0]$.
pub fn build_di_cintio14_curve() -> Vec<RelationPoint> {
    let n = 65;
    (0..n)
        .map(|i| {
            let lx = -5.0 + (4.0 * i as f64) / (n - 1) as f64;
            let a = di_cintio14_inner_slope(10.0_f64.powf(lx));
            RelationPoint {
                x: lx,
                y: a,
                y_lo: (a - 0.16).clamp(-1.6, 0.0),
                y_hi: (a + 0.16).clamp(-1.6, 0.1),
            }
        })
        .collect()
}

/// Dutton & Macciò (2014) Planck $c_{200c}\text{--}M_{200c}$ median and $\pm 0.11\,$dex band.
pub fn build_dutton_maccio14_curve(redshift: f64) -> Vec<RelationPoint> {
    let n = 55;
    (0..n)
        .map(|i| {
            let lm = 9.0 + (4.5 * i as f64) / (n - 1) as f64;
            let c = dutton_maccio14_c200c(10.0_f64.powf(lm), redshift);
            let lc = c.log10();
            RelationPoint {
                x: lm,
                y: c,
                y_lo: 10.0_f64.powf(lc - 0.11),
                y_hi: 10.0_f64.powf(lc + 0.11),
            }
        })
        .collect()
}

/// Return full SPARC & cosmological benchmarks bundle.
pub fn sparc_benchmarks_bundle(redshift: f64) -> SparcBenchmarksBundle {
    SparcBenchmarksBundle {
        templates: builtin_dm_templates(),
        sparc_rar_binned: sparc_rar_binned_locus(),
        mcgaugh16_curve: build_mcgaugh16_rar_curve(),
        di_cintio14_curve: build_di_cintio14_curve(),
        dutton_maccio14_curve: build_dutton_maccio14_curve(redshift),
    }
}

/// Compute Radial Acceleration Relation diagnostics from a decomposed rotation curve.
pub fn compute_rar(decomposed: &[DecomposedCurvePoint]) -> RarResult {
    let mut points = Vec::with_capacity(decomposed.len());
    let mut sum_res = 0.0_f64;
    let mut sum_res2 = 0.0_f64;

    for p in decomposed {
        if p.r_kpc <= 0.0 || p.v_obs_kms <= 0.0 || p.v_bar_kms <= 0.0 {
            continue;
        }
        let g_obs = (p.v_obs_kms * p.v_obs_kms / p.r_kpc) * KMS2_PER_KPC_TO_MS2;
        let g_bar = (p.v_bar_kms * p.v_bar_kms / p.r_kpc) * KMS2_PER_KPC_TO_MS2;
        if g_obs <= 0.0 || g_bar <= 0.0 {
            continue;
        }
        let g_rar = rar_mcgaugh16_ms2(g_bar);
        let log_gb = g_bar.log10();
        let log_go = g_obs.log10();
        let log_gr = g_rar.log10();
        let res = log_go - log_gr;
        let sigma_log_go = (2.0 * p.v_err_kms / p.v_obs_kms) / std::f64::consts::LN_10;
        sum_res += res;
        sum_res2 += res * res;
        points.push(RarDataPoint {
            r_kpc: p.r_kpc,
            g_bar_ms2: g_bar,
            g_obs_ms2: g_obs,
            g_rar_pred_ms2: g_rar,
            log10_g_bar: log_gb,
            log10_g_obs: log_go,
            log10_g_rar: log_gr,
            residual_dex: res,
            sigma_log_g_obs: sigma_log_go,
        });
    }

    let n = points.len().max(1) as f64;
    let mean_res = sum_res / n;
    let rms_res = (sum_res2 / n).sqrt();

    RarResult {
        g_dagger_ms2: RAR_G_DAGGER_MS2,
        points,
        mean_residual_dex: mean_res,
        rms_residual_dex: rms_res,
        sparc_binned: sparc_rar_binned_locus(),
        mcgaugh16_curve: build_mcgaugh16_rar_curve(),
    }
}

// ============================================================================
// Multi-Start Damped Levenberg-Marquardt + Nelder-Mead Fitter
// ============================================================================

const MAX_DM_PARAMS: usize = 4;

/// Stack-allocated partial-pivoting Gaussian elimination for $n \times n$ ($n \le 4$) linear systems.
#[inline]
fn solve_linear_stack(
    mut a: [[f64; MAX_DM_PARAMS]; MAX_DM_PARAMS],
    mut b: [f64; MAX_DM_PARAMS],
    n: usize,
) -> Option<[f64; MAX_DM_PARAMS]> {
    for col in 0..n {
        let mut piv_row = col;
        let mut piv_val = a[col][col].abs();
        for (r, row) in a.iter().enumerate().take(n).skip(col + 1) {
            if row[col].abs() > piv_val {
                piv_val = row[col].abs();
                piv_row = r;
            }
        }
        if piv_val < 1e-18 || !piv_val.is_finite() {
            return None;
        }
        if piv_row != col {
            a.swap(col, piv_row);
            b.swap(col, piv_row);
        }
        let diag = a[col][col];
        for r in (col + 1)..n {
            let factor = a[r][col] / diag;
            a[r][col] = 0.0;
            for c in (col + 1)..n {
                a[r][c] -= factor * a[col][c];
            }
            b[r] -= factor * b[col];
        }
    }
    let mut x = [0.0_f64; MAX_DM_PARAMS];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for c in (i + 1)..n {
            sum -= a[i][c] * x[c];
        }
        x[i] = sum / a[i][i];
        if !x[i].is_finite() {
            return None;
        }
    }
    Some(x)
}

/// Invert a small symmetric positive-definite $n \times n$ ($n \le 4$) matrix on the stack.
#[inline]
fn invert_small_stack(
    mat: &[[f64; MAX_DM_PARAMS]; MAX_DM_PARAMS],
    n: usize,
) -> Option<[[f64; MAX_DM_PARAMS]; MAX_DM_PARAMS]> {
    let mut inv = [[0.0_f64; MAX_DM_PARAMS]; MAX_DM_PARAMS];
    for col in 0..n {
        let mut rhs = [0.0_f64; MAX_DM_PARAMS];
        rhs[col] = 1.0;
        let x = solve_linear_stack(*mat, rhs, n)?;
        for r in 0..n {
            inv[r][col] = x[r];
        }
    }
    Some(inv)
}

#[inline]
fn clamp_params(theta: &mut [f64], lo: &[f64], hi: &[f64]) {
    for i in 0..theta.len() {
        theta[i] = theta[i].clamp(lo[i], hi[i]);
    }
}

/// Reusable scratch buffers for multi-start Levenberg–Marquardt fits (zero per-start heap allocations).
struct LmScratch {
    res: Vec<f64>,
    rp: Vec<f64>,
    rm: Vec<f64>,
    cand_res: Vec<f64>,
    jmat: Vec<f64>,
}

impl LmScratch {
    fn new(p: usize, n_data: usize) -> Self {
        Self {
            res: vec![0.0_f64; n_data],
            rp: vec![0.0_f64; n_data],
            rm: vec![0.0_f64; n_data],
            cand_res: vec![0.0_f64; n_data],
            jmat: vec![0.0_f64; p * n_data],
        }
    }
}

/// Damped Levenberg–Marquardt optimizer on weighted residuals $r_i(\theta) = (V_{\rm obs,i} - V_{\rm mod,i})/\sigma_i$.
/// Uses stack-allocated `[f64; 4]` / `[[f64; 4]; 4]` normal equations and caller-provided scratch buffers,
/// returning stack-allocated `[f64; MAX_DM_PARAMS]` to avoid per-start heap allocations.
fn run_lm_single_with_scratch<F>(
    init: &[f64],
    lo: &[f64],
    hi: &[f64],
    n_data: usize,
    eval_res_into: &F,
    scratch: &mut LmScratch,
) -> ([f64; MAX_DM_PARAMS], f64)
where
    F: Fn(&[f64], &mut [f64]),
{
    let p = init.len();
    debug_assert!(p <= MAX_DM_PARAMS);
    let mut theta = [0.0_f64; MAX_DM_PARAMS];
    theta[..p].copy_from_slice(init);
    clamp_params(&mut theta[..p], lo, hi);

    eval_res_into(&theta[..p], &mut scratch.res);
    let mut chi2: f64 = scratch.res.iter().map(|r| r * r).sum();
    let mut lambda = 1.0e-2_f64;

    for _ in 0..80 {
        // Central-difference Jacobian J[i, j] = d(res_i)/d(theta_j)
        for j in 0..p {
            let h = ((hi[j] - lo[j]) * 1.0e-5).max(1.0e-6);
            let mut tp = theta;
            let mut tm = theta;
            tp[j] = (theta[j] + h).min(hi[j]);
            tm[j] = (theta[j] - h).max(lo[j]);
            let inv_step = 1.0 / (tp[j] - tm[j]).max(1e-12);
            eval_res_into(&tp[..p], &mut scratch.rp);
            eval_res_into(&tm[..p], &mut scratch.rm);
            let col = &mut scratch.jmat[j * n_data..(j + 1) * n_data];
            for i in 0..n_data {
                col[i] = (scratch.rp[i] - scratch.rm[i]) * inv_step;
            }
        }

        // Normal equations: (J^T J + lambda * diag(J^T J)) delta = - J^T r
        let mut jtj = [[0.0_f64; MAX_DM_PARAMS]; MAX_DM_PARAMS];
        let mut g = [0.0_f64; MAX_DM_PARAMS];
        for a in 0..p {
            let col_a = &scratch.jmat[a * n_data..(a + 1) * n_data];
            let mut ga = 0.0_f64;
            for i in 0..n_data {
                ga -= col_a[i] * scratch.res[i];
            }
            g[a] = ga;
            for b in a..p {
                let col_b = &scratch.jmat[b * n_data..(b + 1) * n_data];
                let mut sab = 0.0_f64;
                for i in 0..n_data {
                    sab += col_a[i] * col_b[i];
                }
                jtj[a][b] = sab;
                jtj[b][a] = sab;
            }
        }

        let mut accepted = false;
        for _ in 0..10 {
            let mut lhs = jtj;
            for (a, row) in lhs.iter_mut().enumerate().take(p) {
                let d = row[a].abs().max(1.0e-8);
                row[a] += lambda * d + 1.0e-12;
            }
            if let Some(delta) = solve_linear_stack(lhs, g, p) {
                let mut cand = theta;
                for a in 0..p {
                    cand[a] += delta[a];
                }
                clamp_params(&mut cand[..p], lo, hi);
                eval_res_into(&cand[..p], &mut scratch.cand_res);
                let cand_chi2: f64 = scratch.cand_res.iter().map(|r| r * r).sum();
                if cand_chi2.is_finite() && cand_chi2 < chi2 {
                    let rel_improv = (chi2 - cand_chi2) / chi2.max(1.0e-12);
                    theta = cand;
                    std::mem::swap(&mut scratch.res, &mut scratch.cand_res);
                    chi2 = cand_chi2;
                    lambda = (lambda * 0.35).max(1.0e-9);
                    accepted = true;
                    if rel_improv < 1.0e-11 {
                        return (theta, chi2);
                    }
                    break;
                }
            }
            lambda = (lambda * 4.0).min(1.0e9);
        }
        if !accepted && lambda >= 1.0e8 {
            break;
        }
    }

    (theta, chi2)
}

#[cfg(test)]
fn run_lm_single<F>(
    init: &[f64],
    lo: &[f64],
    hi: &[f64],
    n_data: usize,
    eval_res_into: &F,
) -> (Vec<f64>, f64)
where
    F: Fn(&[f64], &mut [f64]),
{
    let mut scratch = LmScratch::new(init.len(), n_data);
    let (th, c2) = run_lm_single_with_scratch(init, lo, hi, n_data, eval_res_into, &mut scratch);
    (th[..init.len()].to_vec(), c2)
}

/// Nelder–Mead simplex polish around the best LM solution (handles flat or boundary-hugging directions cleanly).
/// Stack-allocated simplex (`p <= 4`) with zero per-iteration heap allocations.
fn run_nelder_mead_polish<F>(
    start: &[f64],
    lo: &[f64],
    hi: &[f64],
    eval_chi2: &F,
) -> (Vec<f64>, f64)
where
    F: Fn(&[f64]) -> f64,
{
    let p = start.len();
    debug_assert!(p <= MAX_DM_PARAMS);
    let mut simplex = [([0.0_f64; MAX_DM_PARAMS], f64::INFINITY); MAX_DM_PARAMS + 1];
    let mut s0 = [0.0_f64; MAX_DM_PARAMS];
    s0[..p].copy_from_slice(start);
    clamp_params(&mut s0[..p], lo, hi);
    simplex[0] = (s0, eval_chi2(&s0[..p]));

    for j in 0..p {
        let mut v = s0;
        let step = 0.04 * (hi[j] - lo[j]);
        if v[j] + step <= hi[j] {
            v[j] += step;
        } else {
            v[j] -= step;
        }
        clamp_params(&mut v[..p], lo, hi);
        let val = eval_chi2(&v[..p]);
        simplex[j + 1] = (v, val);
    }

    let simplex_slice = &mut simplex[..=p];
    let inv_p = 1.0 / (p as f64);

    for _ in 0..180 {
        simplex_slice.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
        let spread = (simplex_slice[p].1 - simplex_slice[0].1).abs();
        if spread < 1.0e-10 {
            break;
        }
        // Centroid of best p vertices
        let mut centroid = [0.0_f64; MAX_DM_PARAMS];
        for vertex in simplex_slice.iter().take(p) {
            for j in 0..p {
                centroid[j] += vertex.0[j] * inv_p;
            }
        }
        // Reflection
        let mut xr = [0.0_f64; MAX_DM_PARAMS];
        for j in 0..p {
            xr[j] = centroid[j] + (centroid[j] - simplex_slice[p].0[j]);
        }
        clamp_params(&mut xr[..p], lo, hi);
        let fr = eval_chi2(&xr[..p]);

        if fr < simplex_slice[0].1 {
            // Expansion
            let mut xe = [0.0_f64; MAX_DM_PARAMS];
            for j in 0..p {
                xe[j] = centroid[j] + 2.0 * (xr[j] - centroid[j]);
            }
            clamp_params(&mut xe[..p], lo, hi);
            let fe = eval_chi2(&xe[..p]);
            if fe < fr {
                simplex_slice[p] = (xe, fe);
            } else {
                simplex_slice[p] = (xr, fr);
            }
        } else if fr < simplex_slice[p - 1].1 {
            simplex_slice[p] = (xr, fr);
        } else {
            // Contraction
            let mut xc = [0.0_f64; MAX_DM_PARAMS];
            for j in 0..p {
                xc[j] = centroid[j] + 0.5 * (simplex_slice[p].0[j] - centroid[j]);
            }
            clamp_params(&mut xc[..p], lo, hi);
            let fc = eval_chi2(&xc[..p]);
            if fc < simplex_slice[p].1 {
                simplex_slice[p] = (xc, fc);
            } else {
                // Shrink
                let best = simplex_slice[0].0;
                for vertex in simplex_slice.iter_mut().skip(1) {
                    for j in 0..p {
                        vertex.0[j] = best[j] + 0.5 * (vertex.0[j] - best[j]);
                    }
                    clamp_params(&mut vertex.0[..p], lo, hi);
                    vertex.1 = eval_chi2(&vertex.0[..p]);
                }
            }
        }
    }

    simplex_slice.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(Ordering::Equal));
    (simplex_slice[0].0[..p].to_vec(), simplex_slice[0].1)
}

/// Estimate $1\sigma$ parameter uncertainties from finite-difference Jacobian covariance $(J^T W J)^{-1}$.
fn estimate_param_sigmas<F>(
    theta: &[f64],
    lo: &[f64],
    hi: &[f64],
    n_data: usize,
    chi2_red: f64,
    eval_res_into: &F,
) -> Vec<f64>
where
    F: Fn(&[f64], &mut [f64]),
{
    let p = theta.len();
    debug_assert!(p <= MAX_DM_PARAMS);
    let mut jmat = vec![0.0_f64; p * n_data];
    let mut rp = vec![0.0_f64; n_data];
    let mut rm = vec![0.0_f64; n_data];
    let mut th_arr = [0.0_f64; MAX_DM_PARAMS];
    th_arr[..p].copy_from_slice(theta);

    for j in 0..p {
        let h = ((hi[j] - lo[j]) * 1.0e-4).max(1.0e-5);
        let mut tp = th_arr;
        let mut tm = th_arr;
        tp[j] = (th_arr[j] + h).min(hi[j]);
        tm[j] = (th_arr[j] - h).max(lo[j]);
        let inv_step = 1.0 / (tp[j] - tm[j]).max(1e-12);
        eval_res_into(&tp[..p], &mut rp);
        eval_res_into(&tm[..p], &mut rm);
        let col = &mut jmat[j * n_data..(j + 1) * n_data];
        for i in 0..n_data {
            col[i] = (rp[i] - rm[i]) * inv_step;
        }
    }

    let mut jtj = [[0.0_f64; MAX_DM_PARAMS]; MAX_DM_PARAMS];
    for a in 0..p {
        let col_a = &jmat[a * n_data..(a + 1) * n_data];
        for b in a..p {
            let col_b = &jmat[b * n_data..(b + 1) * n_data];
            let mut sab = 0.0_f64;
            for i in 0..n_data {
                sab += col_a[i] * col_b[i];
            }
            jtj[a][b] = sab;
            jtj[b][a] = sab;
        }
        jtj[a][a] += 1.0e-6;
    }

    let scale = chi2_red.max(1.0);
    if let Some(cov) = invert_small_stack(&jtj, p) {
        (0..p)
            .map(|j| {
                let var = (cov[j][j] * scale).max(0.0);
                let s = var.sqrt();
                if s.is_finite() {
                    s.min(0.5 * (hi[j] - lo[j]))
                } else {
                    0.0
                }
            })
            .collect()
    } else {
        vec![0.0; p]
    }
}

/// Evaluate total model circular velocity given signed baryonic $V_{\rm bar}^2$ and dark matter $V_{\rm DM}$.
#[inline]
fn combine_v_tot(v_bar2_kms2: f64, v_dm_kms: f64) -> f64 {
    (v_bar2_kms2 + v_dm_kms * v_dm_kms).max(0.0).sqrt()
}

/// Compute signed baryonic squared velocity $V_{\rm bar}^2(r)$ at any radius $r$ by linear interpolation on decomposed points.
fn interp_v_bar2(decomposed: &[DecomposedCurvePoint], r_kpc: f64) -> f64 {
    if decomposed.is_empty() || !r_kpc.is_finite() {
        return 0.0;
    }
    if r_kpc <= decomposed[0].r_kpc {
        return decomposed[0].v_bar2_kms2 * (r_kpc / decomposed[0].r_kpc.max(1e-6));
    }
    let last = decomposed.len() - 1;
    if last == 0 || r_kpc >= decomposed[last].r_kpc {
        return decomposed[last].v_bar2_kms2 * (decomposed[last].r_kpc / r_kpc.max(1e-6));
    }
    let idx = decomposed.partition_point(|p| p.r_kpc < r_kpc).clamp(1, last);
    let p0 = &decomposed[idx - 1];
    let p1 = &decomposed[idx];
    let t = ((r_kpc - p0.r_kpc) / (p1.r_kpc - p0.r_kpc).max(1e-9)).clamp(0.0, 1.0);
    p0.v_bar2_kms2 + t * (p1.v_bar2_kms2 - p0.v_bar2_kms2)
}

/// Fit one specific DM halo model via multi-start LM + Nelder-Mead polish.
fn fit_single_dm_model(
    kind: DmProfileKind,
    decomposed: &[DecomposedCurvePoint],
    redshift: f64,
    r_eff_kpc: f64,
    r_grid_kpc: &[f64],
) -> DmModelFit {
    let n_data = decomposed.len();
    let v_max_obs = decomposed
        .iter()
        .map(|p| p.v_obs_kms)
        .fold(30.0_f64, f64::max);
    let r_max_obs = decomposed
        .iter()
        .map(|p| p.r_kpc)
        .fold(5.0_f64, f64::max);

    // Rough log10(M200c) guess from V_max ~ (10 G H0 M200)^(1/3)
    let log_m_guess = (12.0 + 3.0 * (v_max_obs / 200.0).max(0.05).log10()).clamp(9.2, 13.8);

    let p_dim = kind.num_params();
    let (lo_arr, hi_arr, starts): ([f64; MAX_DM_PARAMS], [f64; MAX_DM_PARAMS], Vec<[f64; MAX_DM_PARAMS]>) = match kind {
        DmProfileKind::Nfw => {
            let lo = [8.5, 1.5, 0.0, 0.0];
            let hi = [14.5, 35.0, 0.0, 0.0];
            let mut starts = Vec::with_capacity(12);
            for dm in [-0.6, -0.2, 0.2, 0.6] {
                for c in [4.5, 9.5, 16.0] {
                    starts.push([(log_m_guess + dm).clamp(lo[0], hi[0]), c, 0.0, 0.0]);
                }
            }
            (lo, hi, starts)
        }
        DmProfileKind::Einasto => {
            // Parameters: [log10(rho_-2), log10(r_-2), alpha_E]
            let lo = [4.0, -0.5, 0.06, 0.0];
            let hi = [9.5, 2.5, 1.20, 0.0];
            let mut starts = Vec::with_capacity(18);
            for lr in [0.4, 1.0, 1.5] {
                for lrho in [5.5, 6.6, 7.6] {
                    for alpha in [0.16, 0.45] {
                        starts.push([lrho, lr, alpha, 0.0]);
                    }
                }
            }
            (lo, hi, starts)
        }
        DmProfileKind::CoreNfw => {
            // Parameters: [log10(M200c), c200c, n_core, log10(r_c)]
            let lo = [8.5, 1.5, 0.0, -1.0];
            let hi = [14.5, 35.0, 1.0, 1.5];
            let mut starts = Vec::with_capacity(27);
            for dm in [-0.4, 0.0, 0.4] {
                for c in [6.0, 11.5, 17.0] {
                    for (nc, lrc) in [(0.05, -0.3), (0.55, 0.15), (0.92, 0.45)] {
                        starts.push([(log_m_guess + dm).clamp(lo[0], hi[0]), c, nc, lrc]);
                    }
                }
            }
            (lo, hi, starts)
        }
        DmProfileKind::Burkert => {
            // Parameters: [log10(rho_0), log10(r_0)]
            let lo = [5.0, -0.5, 0.0, 0.0];
            let hi = [9.8, 2.0, 0.0, 0.0];
            let mut starts = Vec::with_capacity(9);
            let lr0_guess = (0.35 * r_max_obs).max(0.5).log10().clamp(-0.3, 1.6);
            for dl in [-0.5, 0.0, 0.5] {
                for lrho in [6.2, 7.2, 8.2] {
                    starts.push([lrho, (lr0_guess + dl).clamp(lo[1], hi[1]), 0.0, 0.0]);
                }
            }
            (lo, hi, starts)
        }
    };
    let lo = &lo_arr[..p_dim];
    let hi = &hi_arr[..p_dim];

    let rho_crit = rho_crit_dm_msun_kpc3(redshift);
    let inv_v_err: Vec<f64> = decomposed
        .iter()
        .map(|p| 1.0 / p.v_err_kms.max(0.5))
        .collect();

    let eval_res_into = |th: &[f64], out: &mut [f64]| {
        match kind {
            DmProfileKind::Nfw => {
                let prep = PreparedNfw::new(10.0_f64.powf(th[0]), th[1], rho_crit);
                for ((slot, p), &inv_e) in out.iter_mut().zip(decomposed.iter()).zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    *slot = (p.v_obs_kms - v_mod) * inv_e;
                }
            }
            DmProfileKind::Einasto => {
                let prep = PreparedEinasto::new(10.0_f64.powf(th[0]), 10.0_f64.powf(th[1]), th[2]);
                for ((slot, p), &inv_e) in out.iter_mut().zip(decomposed.iter()).zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    *slot = (p.v_obs_kms - v_mod) * inv_e;
                }
            }
            DmProfileKind::CoreNfw => {
                let prep = PreparedNfw::new(10.0_f64.powf(th[0]), th[1], rho_crit);
                let nc = th[2];
                let inv_rc = 1.0 / 10.0_f64.powf(th[3]);
                for ((slot, p), &inv_e) in out.iter_mut().zip(decomposed.iter()).zip(inv_v_err.iter()) {
                    let v_dm = prep.core_v_circ_kms(p.r_kpc, nc, inv_rc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    *slot = (p.v_obs_kms - v_mod) * inv_e;
                }
            }
            DmProfileKind::Burkert => {
                let prep = PreparedBurkert::new(10.0_f64.powf(th[0]), 10.0_f64.powf(th[1]));
                for ((slot, p), &inv_e) in out.iter_mut().zip(decomposed.iter()).zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    *slot = (p.v_obs_kms - v_mod) * inv_e;
                }
            }
        }
    };
    let eval_chi2 = |th: &[f64]| -> f64 {
        let mut chi2 = 0.0_f64;
        match kind {
            DmProfileKind::Nfw => {
                let prep = PreparedNfw::new(10.0_f64.powf(th[0]), th[1], rho_crit);
                for (p, &inv_e) in decomposed.iter().zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    let r = (p.v_obs_kms - v_mod) * inv_e;
                    chi2 += r * r;
                }
            }
            DmProfileKind::Einasto => {
                let prep = PreparedEinasto::new(10.0_f64.powf(th[0]), 10.0_f64.powf(th[1]), th[2]);
                for (p, &inv_e) in decomposed.iter().zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    let r = (p.v_obs_kms - v_mod) * inv_e;
                    chi2 += r * r;
                }
            }
            DmProfileKind::CoreNfw => {
                let prep = PreparedNfw::new(10.0_f64.powf(th[0]), th[1], rho_crit);
                let nc = th[2];
                let inv_rc = 1.0 / 10.0_f64.powf(th[3]);
                for (p, &inv_e) in decomposed.iter().zip(inv_v_err.iter()) {
                    let v_dm = prep.core_v_circ_kms(p.r_kpc, nc, inv_rc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    let r = (p.v_obs_kms - v_mod) * inv_e;
                    chi2 += r * r;
                }
            }
            DmProfileKind::Burkert => {
                let prep = PreparedBurkert::new(10.0_f64.powf(th[0]), 10.0_f64.powf(th[1]));
                for (p, &inv_e) in decomposed.iter().zip(inv_v_err.iter()) {
                    let v_dm = prep.v_circ_kms(p.r_kpc);
                    let v_mod = combine_v_tot(p.v_bar2_kms2, v_dm);
                    let r = (p.v_obs_kms - v_mod) * inv_e;
                    chi2 += r * r;
                }
            }
        }
        chi2
    };

    // Multi-start LM with one reusable scratch buffer across all starts + final refinement
    let mut lm_scratch = LmScratch::new(p_dim, n_data);
    let mut best_theta_arr = starts[0];
    let mut best_chi2 = f64::INFINITY;
    for init in &starts {
        let (th, c2) =
            run_lm_single_with_scratch(&init[..p_dim], lo, hi, n_data, &eval_res_into, &mut lm_scratch);
        if c2.is_finite() && c2 < best_chi2 {
            best_chi2 = c2;
            best_theta_arr = th;
        }
    }
    let mut best_theta = best_theta_arr[..p_dim].to_vec();
    // Nelder-Mead polish + final LM refinement
    let (nm_th, nm_c2) = run_nelder_mead_polish(&best_theta, lo, hi, &eval_chi2);
    if nm_c2.is_finite() && nm_c2 < best_chi2 {
        best_theta = nm_th;
        best_chi2 = nm_c2;
        let (ref_th, ref_c2) = run_lm_single_with_scratch(
            &best_theta,
            lo,
            hi,
            n_data,
            &eval_res_into,
            &mut lm_scratch,
        );
        if ref_c2.is_finite() && ref_c2 < best_chi2 {
            best_theta.copy_from_slice(&ref_th[..p_dim]);
            best_chi2 = ref_c2;
        }
    }

    let k = p_dim;
    let dof = n_data.saturating_sub(k).max(1);
    let chi2_red = best_chi2 / dof as f64;
    let aic = best_chi2 + 2.0 * (k as f64);
    let bic = best_chi2 + (k as f64) * (n_data.max(1) as f64).ln();
    let sigmas = estimate_param_sigmas(&best_theta, lo, hi, n_data, chi2_red, &eval_res_into);

    // Precompute best-fit profile evaluator once for R200c bisection, data points, and 96-point plot grid
    enum BestEvaluator {
        Nfw(PreparedNfw),
        Einasto {
            rho_m2: f64,
            r_m2: f64,
            alpha_e: f64,
            quad: Box<EinastoQuadTable>,
        },
        CoreNfw {
            nfw: PreparedNfw,
            nc: f64,
            rc: f64,
            inv_rc: f64,
        },
        Burkert(PreparedBurkert),
    }
    impl BestEvaluator {
        #[inline]
        fn v_dm(&self, r_kpc: f64) -> f64 {
            match self {
                Self::Nfw(p) => p.v_circ_kms(r_kpc),
                Self::Einasto { rho_m2, r_m2, quad, .. } => quad.v_circ_kms(r_kpc, *rho_m2, *r_m2),
                Self::CoreNfw { nfw, nc, inv_rc, .. } => nfw.core_v_circ_kms(r_kpc, *nc, *inv_rc),
                Self::Burkert(p) => p.v_circ_kms(r_kpc),
            }
        }
        #[inline]
        fn rho_dm(&self, r_kpc: f64) -> f64 {
            match self {
                Self::Nfw(p) => p.density_msun_kpc3(r_kpc),
                Self::Einasto { rho_m2, r_m2, alpha_e, .. } => {
                    einasto_density_msun_kpc3(r_kpc, *rho_m2, *r_m2, *alpha_e)
                }
                Self::CoreNfw { nfw, nc, rc, inv_rc } => {
                    nfw.core_density_msun_kpc3(r_kpc, *nc, *rc, *inv_rc)
                }
                Self::Burkert(p) => p.density_msun_kpc3(r_kpc),
            }
        }
    }

    let best_eval = match kind {
        DmProfileKind::Nfw => {
            BestEvaluator::Nfw(PreparedNfw::new(10.0_f64.powf(best_theta[0]), best_theta[1], rho_crit))
        }
        DmProfileKind::Einasto => {
            let rho_m2 = 10.0_f64.powf(best_theta[0]);
            let r_m2 = 10.0_f64.powf(best_theta[1]);
            let alpha_e = best_theta[2];
            BestEvaluator::Einasto {
                rho_m2,
                r_m2,
                alpha_e,
                quad: Box::new(EinastoQuadTable::new(alpha_e)),
            }
        }
        DmProfileKind::CoreNfw => {
            let rc = 10.0_f64.powf(best_theta[3]);
            BestEvaluator::CoreNfw {
                nfw: PreparedNfw::new(10.0_f64.powf(best_theta[0]), best_theta[1], rho_crit),
                nc: best_theta[2],
                rc,
                inv_rc: 1.0 / rc,
            }
        }
        DmProfileKind::Burkert => BestEvaluator::Burkert(PreparedBurkert::new(
            10.0_f64.powf(best_theta[0]),
            10.0_f64.powf(best_theta[1]),
        )),
    };

    // Derive physical quantities and structured parameter estimates
    let (
        m200c_msun,
        c200c,
        r200c_kpc,
        rs_kpc,
        r_core_kpc,
        n_core,
        alpha_einasto,
        alpha_in,
        params,
    ) = match (&best_eval, kind) {
        (BestEvaluator::Nfw(_), DmProfileKind::Nfw) => {
            let m200 = 10.0_f64.powf(best_theta[0]);
            let c200 = best_theta[1];
            let (r200, rs, _) = nfw_params(m200, c200, redshift);
            let a_in = compute_inner_log_slope(|r| best_eval.rho_dm(r), r200);
            let params = vec![
                FitParamEstimate {
                    name: "Halo virial mass".into(),
                    symbol: "log10(M_200c)".into(),
                    unit: "Msun".into(),
                    value: best_theta[0],
                    sigma: sigmas[0],
                },
                FitParamEstimate {
                    name: "NFW concentration".into(),
                    symbol: "c_200c".into(),
                    unit: "".into(),
                    value: c200,
                    sigma: sigmas[1],
                },
            ];
            (m200, c200, r200, rs, None, None, None, a_in, params)
        }
        (BestEvaluator::Einasto { rho_m2, r_m2, alpha_e, quad }, DmProfileKind::Einasto) => {
            let (r200, m200) = solve_r200c_m200c(
                |r| quad.enclosed_mass_msun(r, *rho_m2, *r_m2),
                redshift,
            );
            let c200 = (r200 / r_m2.max(1e-4)).clamp(0.5, 60.0);
            let a_in = compute_inner_log_slope(|r| best_eval.rho_dm(r), r200);
            let params = vec![
                FitParamEstimate {
                    name: "Scale density".into(),
                    symbol: "log10(rho_-2)".into(),
                    unit: "Msun kpc^-3".into(),
                    value: best_theta[0],
                    sigma: sigmas[0],
                },
                FitParamEstimate {
                    name: "Scale radius".into(),
                    symbol: "r_-2".into(),
                    unit: "kpc".into(),
                    value: *r_m2,
                    sigma: *r_m2 * std::f64::consts::LN_10 * sigmas[1],
                },
                FitParamEstimate {
                    name: "Einasto shape index".into(),
                    symbol: "alpha_E".into(),
                    unit: "".into(),
                    value: *alpha_e,
                    sigma: sigmas[2],
                },
            ];
            (m200, c200, r200, *r_m2, None, None, Some(*alpha_e), a_in, params)
        }
        (BestEvaluator::CoreNfw { nc, rc, .. }, DmProfileKind::CoreNfw) => {
            let m200 = 10.0_f64.powf(best_theta[0]);
            let c200 = best_theta[1];
            let (r200, rs, _) = nfw_params(m200, c200, redshift);
            let a_in = compute_inner_log_slope(|r| best_eval.rho_dm(r), r200);
            let params = vec![
                FitParamEstimate {
                    name: "Halo virial mass".into(),
                    symbol: "log10(M_200c)".into(),
                    unit: "Msun".into(),
                    value: best_theta[0],
                    sigma: sigmas[0],
                },
                FitParamEstimate {
                    name: "Concentration".into(),
                    symbol: "c_200c".into(),
                    unit: "".into(),
                    value: c200,
                    sigma: sigmas[1],
                },
                FitParamEstimate {
                    name: "Core index".into(),
                    symbol: "n_core".into(),
                    unit: "".into(),
                    value: *nc,
                    sigma: sigmas[2],
                },
                FitParamEstimate {
                    name: "Core radius".into(),
                    symbol: "r_c".into(),
                    unit: "kpc".into(),
                    value: *rc,
                    sigma: *rc * std::f64::consts::LN_10 * sigmas[3],
                },
            ];
            (m200, c200, r200, rs, Some(*rc), Some(*nc), None, a_in, params)
        }
        (BestEvaluator::Burkert(burk), DmProfileKind::Burkert) => {
            let r0 = burk.r0;
            let (r200, m200) = solve_r200c_m200c(|r| burk.enclosed_mass_msun(r), redshift);
            let c200 = (r200 / r0.max(1e-4)).clamp(0.5, 60.0);
            let a_in = compute_inner_log_slope(|r| best_eval.rho_dm(r), r200);
            let params = vec![
                FitParamEstimate {
                    name: "Central core density".into(),
                    symbol: "log10(rho_0)".into(),
                    unit: "Msun kpc^-3".into(),
                    value: best_theta[0],
                    sigma: sigmas[0],
                },
                FitParamEstimate {
                    name: "Burkert core radius".into(),
                    symbol: "r_0".into(),
                    unit: "kpc".into(),
                    value: r0,
                    sigma: r0 * std::f64::consts::LN_10 * sigmas[1],
                },
            ];
            (m200, c200, r200, r0, Some(r0), None, None, a_in, params)
        }
        _ => unreachable!(),
    };

    let mut v_dm_at_data = Vec::with_capacity(n_data);
    let mut v_tot_at_data = Vec::with_capacity(n_data);
    let mut v_res_at_data = Vec::with_capacity(n_data);
    for p in decomposed {
        let v_dm = best_eval.v_dm(p.r_kpc);
        let v_tot = combine_v_tot(p.v_bar2_kms2, v_dm);
        v_dm_at_data.push(v_dm);
        v_tot_at_data.push(v_tot);
        v_res_at_data.push(p.v_obs_kms - v_tot);
    }

    let mut v_dm_grid = Vec::with_capacity(r_grid_kpc.len());
    let mut v_tot_grid = Vec::with_capacity(r_grid_kpc.len());
    let mut rho_dm_grid = Vec::with_capacity(r_grid_kpc.len());
    let mut v_max_dm = 0.0_f64;
    for &r in r_grid_kpc {
        let v_dm = best_eval.v_dm(r);
        let v_bar2 = interp_v_bar2(decomposed, r);
        v_max_dm = v_max_dm.max(v_dm);
        v_dm_grid.push(v_dm);
        v_tot_grid.push(combine_v_tot(v_bar2, v_dm));
        rho_dm_grid.push(best_eval.rho_dm(r));
    }

    // f_DM(< R_e)
    let r_e = r_eff_kpc.max(0.2);
    let v_dm_re = best_eval.v_dm(r_e);
    let v_bar2_re = interp_v_bar2(decomposed, r_e);
    let f_dm_re = (v_dm_re * v_dm_re / (v_dm_re * v_dm_re + v_bar2_re).max(1e-6)).clamp(0.0, 1.0);

    let c200_dm14 = dutton_maccio14_c200c(m200c_msun, redshift);
    let c200_offset_dex = (c200c.max(1e-3) / c200_dm14.max(1e-3)).log10();

    DmModelFit {
        kind,
        id: kind.id().to_string(),
        label: kind.label().to_string(),
        short_label: kind.short_label().to_string(),
        num_params: k,
        n_data,
        dof,
        chi2: best_chi2,
        chi2_red,
        aic,
        bic,
        delta_aic_vs_nfw: 0.0,
        delta_bic_vs_nfw: 0.0,
        is_bic_winner: false,
        evidence_vs_nfw: "Baseline".to_string(),
        m200c_msun,
        log10_m200c: m200c_msun.max(1.0).log10(),
        c200c,
        r200c_kpc,
        rs_kpc,
        r_core_kpc,
        n_core,
        alpha_einasto,
        v_max_kms: v_max_dm,
        alpha_in,
        cusp_core_class: classify_cusp_core(alpha_in).to_string(),
        f_dm_re,
        c200_offset_dex,
        params,
        v_dm_at_data_kms: v_dm_at_data,
        v_tot_at_data_kms: v_tot_at_data,
        v_res_at_data_kms: v_res_at_data,
        r_grid_kpc: r_grid_kpc.to_vec(),
        v_dm_grid_kms: v_dm_grid,
        v_tot_grid_kms: v_tot_grid,
        rho_dm_grid_msun_kpc3: rho_dm_grid,
    }
}

/// Run the full Dark Matter Halo Mass-Model Lab pipeline (decomposition + Rayon 4-model fit + RAR + relations).
pub fn analyze_dm_halos(req: &DmHaloAnalysisRequest) -> Result<DmHaloAnalysisResult, String> {
    let t0 = Instant::now();
    let decomposed = decompose_rotation_curve(&req.points, req.upsilon_disk, req.upsilon_bulge);
    if decomposed.len() < 5 {
        return Err("At least 5 valid radial rotation-curve points are required for halo fitting.".into());
    }

    let r_min_data = decomposed.first().map_or(0.2, |p| p.r_kpc);
    let r_max_data = decomposed.last().map_or(20.0, |p| p.r_kpc);
    let r_lo = (0.45 * r_min_data).clamp(0.08, 0.5);
    let r_hi = (1.15 * r_max_data).max(r_lo * 10.0);
    let n_grid = 96usize;
    let r_grid_kpc: Vec<f64> = (0..n_grid)
        .map(|i| r_lo * (r_hi / r_lo).powf(i as f64 / (n_grid - 1) as f64))
        .collect();

    let z = if req.redshift.is_finite() { req.redshift.max(0.0) } else { 0.0 };
    let r_eff = if req.r_eff_kpc.is_finite() { req.r_eff_kpc.clamp(0.2, 40.0) } else { 3.0 };

    // Fit all 4 models in parallel across Rayon threads
    let kinds = [
        DmProfileKind::Nfw,
        DmProfileKind::Einasto,
        DmProfileKind::CoreNfw,
        DmProfileKind::Burkert,
    ];
    let mut models: Vec<DmModelFit> = kinds
        .par_iter()
        .map(|&kind| fit_single_dm_model(kind, &decomposed, z, r_eff, &r_grid_kpc))
        .collect();

    // Compute delta_AIC and delta_BIC relative to NFW, and mark BIC winner
    let nfw_aic = models[0].aic;
    let nfw_bic = models[0].bic;
    let mut best_idx = 0usize;
    let mut best_bic = f64::INFINITY;
    for (idx, m) in models.iter_mut().enumerate() {
        m.delta_aic_vs_nfw = m.aic - nfw_aic;
        m.delta_bic_vs_nfw = m.bic - nfw_bic;
        m.evidence_vs_nfw = if m.kind == DmProfileKind::Nfw {
            "Baseline".to_string()
        } else {
            bic_evidence_label(m.delta_bic_vs_nfw).to_string()
        };
        if m.bic < best_bic {
            best_bic = m.bic;
            best_idx = idx;
        }
    }
    models[best_idx].is_bic_winner = true;

    let best = &models[best_idx];
    let rar = compute_rar(&decomposed);

    // Estimate V_flat from outer 3 points
    let tail_n = decomposed.len().min(3);
    let v_flat_kms = decomposed[decomposed.len() - tail_n..]
        .iter()
        .map(|p| p.v_obs_kms)
        .sum::<f64>()
        / tail_n as f64;

    // Estimate baryonic masses from outermost disk/bulge/gas velocities if m_star not provided
    let last = decomposed.last().unwrap();
    let m_gas_msun = (last.r_kpc * last.v_gas_kms * last.v_gas_kms / G_KPC_KMS2_PER_MSUN).max(0.0);
    let m_star_est = (last.r_kpc
        * (last.v_disk_scaled_kms.powi(2) + last.v_bulge_scaled_kms.powi(2))
        / G_KPC_KMS2_PER_MSUN)
        .max(1.0e6);
    let m_star_msun = req.m_star_msun.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(m_star_est);

    Ok(DmHaloAnalysisResult {
        source_id: req.source_id.clone(),
        galaxy_name: req.name.clone(),
        redshift: z,
        upsilon_disk: req.upsilon_disk,
        upsilon_bulge: req.upsilon_bulge,
        r_eff_kpc: r_eff,
        m_star_msun,
        m_gas_msun,
        v_flat_kms,
        f_dm_re_best: best.f_dm_re,
        best_model_id: best.id.clone(),
        best_model_label: best.label.clone(),
        best_alpha_in: best.alpha_in,
        best_cusp_core_class: best.cusp_core_class.clone(),
        best_delta_bic_vs_nfw: best.delta_bic_vs_nfw,
        decomposed,
        models,
        rar,
        di_cintio14_curve: build_di_cintio14_curve(),
        dutton_maccio14_curve: build_dutton_maccio14_curve(z),
        provenance: "NFW (Navarro+97) | Einasto (1965) | Core-NFW (Read+16) | Burkert (1995) | RAR (McGaugh+16) | c-M (Dutton & Maccio 2014)".to_string(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

// ============================================================================
// Publication CSV & ApJ LaTeX Exporters
// ============================================================================

/// Export Dark Matter Halo Mass-Model Lab scorecard, rotation curve decomposition, and RAR as CSV.
pub fn format_dm_halos_csv(res: &DmHaloAnalysisResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("# HaloSight - Dark Matter Halo Mass-Model Lab\n");
    let _ = writeln!(out, "# galaxy,{}", res.galaxy_name.replace(',', ";"));
    let _ = writeln!(out, "# source_id,{}", res.source_id);
    let _ = writeln!(out, "# redshift,{:.4}", res.redshift);
    let _ = writeln!(out, "# upsilon_disk,{:.3}", res.upsilon_disk);
    let _ = writeln!(out, "# upsilon_bulge,{:.3}", res.upsilon_bulge);
    let _ = writeln!(out, "# best_model,{}", res.best_model_label);
    let _ = writeln!(out, "# best_alpha_in,{:.4}", res.best_alpha_in);
    let _ = writeln!(out, "# rar_rms_dex,{:.4}", res.rar.rms_residual_dex);
    out.push_str("#\n# SECTION: model_comparison\n");
    out.push_str("model,log10_m200c,c200c,r200c_kpc,rs_kpc,r_core_kpc,n_core,alpha_einasto,alpha_in,f_dm_re,chi2_red,aic,bic,delta_bic_vs_nfw,winner\n");
    for m in &res.models {
        let _ = write!(
            out,
            "{},{:.4},{:.3},{:.3},{:.3},",
            m.id, m.log10_m200c, m.c200c, m.r200c_kpc, m.rs_kpc
        );
        if let Some(v) = m.r_core_kpc {
            let _ = write!(out, "{v:.4}");
        }
        out.push(',');
        if let Some(v) = m.n_core {
            let _ = write!(out, "{v:.4}");
        }
        out.push(',');
        if let Some(v) = m.alpha_einasto {
            let _ = write!(out, "{v:.4}");
        }
        let _ = writeln!(
            out,
            ",{:.4},{:.4},{:.4},{:.3},{:.3},{:.3},{}",
            m.alpha_in,
            m.f_dm_re,
            m.chi2_red,
            m.aic,
            m.bic,
            m.delta_bic_vs_nfw,
            m.is_bic_winner
        );
    }
    out.push_str("#\n# SECTION: rotation_curve_and_rar\n");
    out.push_str("r_kpc,v_obs_kms,v_err_kms,v_gas_kms,v_disk_kms,v_bulge_kms,v_bar_kms,v_dm_inferred_kms,f_dm,log10_g_bar,log10_g_obs,rar_res_dex\n");
    let mut rar_by_r_bits: HashMap<u64, VecDeque<usize>> = HashMap::new();
    for (idx, r) in res.rar.points.iter().enumerate() {
        rar_by_r_bits.entry(r.r_kpc.to_bits()).or_default().push_back(idx);
    }
    let mut rar_used = vec![false; res.rar.points.len()];

    for p in &res.decomposed {
        let matched_rar = if p.r_kpc > 0.0 && p.v_obs_kms > 0.0 && p.v_bar_kms > 0.0 {
            let exact_idx = rar_by_r_bits.get_mut(&p.r_kpc.to_bits()).and_then(|q| {
                while let Some(idx) = q.pop_front() {
                    if !rar_used[idx] {
                        return Some(idx);
                    }
                }
                None
            });
            let idx = exact_idx.or_else(|| {
                let tol = 1e-9 * p.r_kpc.abs().max(1.0);
                res.rar
                    .points
                    .iter()
                    .enumerate()
                    .find(|&(idx, r)| !rar_used[idx] && (r.r_kpc - p.r_kpc).abs() <= tol)
                    .map(|(idx, _)| idx)
            });
            idx.map(|idx| {
                rar_used[idx] = true;
                &res.rar.points[idx]
            })
        } else {
            None
        };
        let _ = write!(
            out,
            "{:.4},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{:.4},",
            p.r_kpc,
            p.v_obs_kms,
            p.v_err_kms,
            p.v_gas_kms,
            p.v_disk_scaled_kms,
            p.v_bulge_scaled_kms,
            p.v_bar_kms,
            p.v_dm_inferred_kms,
            p.f_dm,
        );
        if let Some(r) = matched_rar {
            let _ = writeln!(out, "{:.4},{:.4},{:.4}", r.log10_g_bar, r.log10_g_obs, r.residual_dex);
        } else {
            out.push_str(",,\n");
        }
    }
    out
}

/// Export a publication-ready ApJ `deluxetable*` summarizing all 4 DM halo models and RAR scatter.
pub fn format_dm_halos_apj_latex(res: &DmHaloAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    let safe_name = res.galaxy_name.replace('_', "\\_");
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{Dark Matter Halo Profile Model Comparison for ");
    out.push_str(&safe_name);
    let _ = writeln!(
        out,
        " ($\\Upsilon_{{\\rm disk}}={:.2}$, $\\Upsilon_{{\\rm bulge}}={:.2}$, RAR RMS $= {:.3}$\\,dex)\\label{{tab:dm_halos}}}}",
        res.upsilon_disk, res.upsilon_bulge, res.rar.rms_residual_dex
    );
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Model} & \\colhead{$\\log_{10}(M_{200c}/M_\\odot)$} & \\colhead{$c_{200c}$} & ");
    out.push_str("\\colhead{$r_c\\,[\\mathrm{kpc}]$} & \\colhead{$\\alpha_{\\rm in}$} & ");
    out.push_str("\\colhead{$f_{\\rm DM}(<R_e)$} & \\colhead{$\\chi^2_\\nu$} & ");
    out.push_str("\\colhead{AIC} & \\colhead{BIC} & \\colhead{$\\Delta\\mathrm{BIC}$}\n");
    out.push_str("}\n\\startdata\n");
    for m in &res.models {
        let mark = if m.is_bic_winner { " $^\\star$" } else { "" };
        let _ = write!(
            out,
            "{}{} & {:.2} & {:.2} & ",
            m.label, mark, m.log10_m200c, m.c200c
        );
        if let Some(r) = m.r_core_kpc {
            let _ = write!(out, "{r:.2}");
        } else {
            out.push_str("\\nodata");
        }
        let _ = writeln!(
            out,
            " & {:.2} & {:.2} & {:.2} & {:.1} & {:.1} & {:+.1} \\\\",
            m.alpha_in, m.f_dm_re, m.chi2_red, m.aic, m.bic, m.delta_bic_vs_nfw
        );
    }
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{$\\alpha_{\\rm in} = d\\ln\\rho_{\\rm DM}/d\\ln r|_{1\\text{--}2\\% R_{200c}}$; $\\Delta\\mathrm{BIC} = \\mathrm{BIC} - \\mathrm{BIC}_{\\rm NFW}$ (negative favors non-NFW model); $^\\star$ marks the lowest-BIC preferred halo model. References: Navarro, Frenk \\& White (1997), Einasto (1965), Read, Agertz \\& Collins (2016), Burkert (1995), McGaugh, Lelli \\& Schombert (2016), Dutton \\& Macci\\`o (2014).}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ============================================================================
// Unit & Physics Validation Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_core_nfw_reduces_identically_to_nfw_when_n_is_zero() {
        let m200 = 8.5e11;
        let c200 = 11.2;
        let rc = 2.4;
        for r in [0.1, 0.5, 1.5, 5.0, 15.0, 50.0, 180.0] {
            let m_nfw = nfw_enclosed_mass_msun(r, m200, c200, 0.0);
            let m_cnfw = core_nfw_enclosed_mass_msun(r, m200, c200, 0.0, rc, 0.0);
            let rel_m = ((m_cnfw - m_nfw) / m_nfw).abs();
            assert!(rel_m < 1e-12, "r={r}: mass rel err {rel_m}");

            let rho_nfw = nfw_density_msun_kpc3(r, m200, c200, 0.0);
            let rho_cnfw = core_nfw_density_msun_kpc3(r, m200, c200, 0.0, rc, 0.0);
            let rel_rho = ((rho_cnfw - rho_nfw) / rho_nfw).abs();
            assert!(rel_rho < 1e-12, "r={r}: density rel err {rel_rho}");

            let v_nfw = nfw_v_circ_kms(r, m200, c200, 0.0);
            let v_cnfw = core_nfw_v_circ_kms(r, m200, c200, 0.0, rc, 0.0);
            let rel_v = ((v_cnfw - v_nfw) / v_nfw).abs();
            assert!(rel_v < 1e-12, "r={r}: v_circ rel err {rel_v}");
        }
    }

    #[test]
    fn test_circular_velocity_identities_and_density_derivative() {
        let m200 = 1.0e12;
        let c200 = 10.0;
        let rc = 3.0;
        let n_core = 0.85;
        let rho0 = 2.5e7;
        let r0 = 4.5;
        let rho_m2 = 5.0e6;
        let r_m2 = 15.0;
        let alpha_e = 0.22;

        for r in [0.5, 2.0, 8.0, 25.0] {
            // V_c^2(r) == G M(<r)/r for all 4 profiles
            let check_vc = |v: f64, m: f64, name: &str| {
                let expected = G_KPC_KMS2_PER_MSUN * m / r;
                let rel = ((v * v - expected) / expected).abs();
                assert!(rel < 1e-12, "{name} at r={r}: V^2 rel err {rel}");
            };
            check_vc(
                nfw_v_circ_kms(r, m200, c200, 0.0),
                nfw_enclosed_mass_msun(r, m200, c200, 0.0),
                "NFW",
            );
            check_vc(
                einasto_v_circ_kms(r, rho_m2, r_m2, alpha_e),
                einasto_enclosed_mass_msun(r, rho_m2, r_m2, alpha_e),
                "Einasto",
            );
            check_vc(
                core_nfw_v_circ_kms(r, m200, c200, n_core, rc, 0.0),
                core_nfw_enclosed_mass_msun(r, m200, c200, n_core, rc, 0.0),
                "CoreNFW",
            );
            check_vc(
                burkert_v_circ_kms(r, rho0, r0),
                burkert_enclosed_mass_msun(r, rho0, r0),
                "Burkert",
            );

            // Check analytic density == (1 / 4 pi r^2) dM/dr via central difference
            let h = 1e-4 * r;
            let dm_dr_cnfw = (core_nfw_enclosed_mass_msun(r + h, m200, c200, n_core, rc, 0.0)
                - core_nfw_enclosed_mass_msun(r - h, m200, c200, n_core, rc, 0.0))
                / (2.0 * h);
            let rho_num = dm_dr_cnfw / (4.0 * PI * r * r);
            let rho_ana = core_nfw_density_msun_kpc3(r, m200, c200, n_core, rc, 0.0);
            assert!(
                ((rho_ana - rho_num) / rho_ana).abs() < 1e-6,
                "CoreNFW analytic density mismatch at r={r}: {rho_ana} vs {rho_num}"
            );

            let dm_dr_bur =
                (burkert_enclosed_mass_msun(r + h, rho0, r0) - burkert_enclosed_mass_msun(r - h, rho0, r0))
                    / (2.0 * h);
            let rho_bur_num = dm_dr_bur / (4.0 * PI * r * r);
            let rho_bur_ana = burkert_density_msun_kpc3(r, rho0, r0);
            assert!(
                ((rho_bur_ana - rho_bur_num) / rho_bur_ana).abs() < 1e-6,
                "Burkert analytic density mismatch at r={r}"
            );
        }
    }

    #[test]
    fn test_exact_nfw_recovery_within_2_percent_and_bic_prefers_nfw() {
        let true_m200 = 1.15e12;
        let true_c200 = 9.8;
        let radii: Vec<f64> = (0..24)
            .map(|i| 0.5 * (40.0_f64 / 0.5).powf(i as f64 / 23.0))
            .collect();
        let pts = synthesize_dm_galaxy_curve(
            &radii,
            3.2e10,
            3.0,
            6.0e9,
            0.8,
            8.0e9,
            7.0,
            DEFAULT_UPSILON_DISK,
            DEFAULT_UPSILON_BULGE,
            |r| nfw_v_circ_kms(r, true_m200, true_c200, 0.0),
            0.0, // noiseless ground-truth recovery
            42,
        );
        let req = DmHaloAnalysisRequest {
            source_id: "test_nfw".into(),
            name: "Synthetic Pure NFW".into(),
            redshift: 0.0,
            upsilon_disk: DEFAULT_UPSILON_DISK,
            upsilon_bulge: DEFAULT_UPSILON_BULGE,
            r_eff_kpc: 4.5,
            m_star_msun: Some(3.8e10),
            points: pts,
        };
        let res = analyze_dm_halos(&req).expect("analysis should succeed");
        let nfw = res.models.iter().find(|m| m.kind == DmProfileKind::Nfw).unwrap();
        let m_rel_err = ((nfw.m200c_msun - true_m200) / true_m200).abs();
        let c_rel_err = ((nfw.c200c - true_c200) / true_c200).abs();
        assert!(m_rel_err < 0.02, "M200c rel err {m_rel_err} exceeded 2%");
        assert!(c_rel_err < 0.02, "c200c rel err {c_rel_err} exceeded 2%");
        assert_eq!(res.best_model_id, "nfw", "BIC should prefer NFW on pure cuspy halo");
        assert!(nfw.alpha_in < -0.9 && nfw.alpha_in > -1.35, "Expected cuspy slope, got {}", nfw.alpha_in);
    }

    #[test]
    fn test_cored_dwarf_core_nfw_recovery_and_beats_nfw_by_delta_bic_gt_10() {
        let true_m200 = 1.6e10;
        let true_c200 = 13.0;
        let true_n = 0.95;
        let true_rc = 2.4;
        let radii: Vec<f64> = (0..24)
            .map(|i| 0.25 * (9.5_f64 / 0.25).powf(i as f64 / 23.0))
            .collect();
        let pts = synthesize_dm_galaxy_curve(
            &radii,
            2.2e7,
            1.1,
            0.0,
            0.2,
            3.2e8,
            2.2,
            DEFAULT_UPSILON_DISK,
            DEFAULT_UPSILON_BULGE,
            |r| core_nfw_v_circ_kms(r, true_m200, true_c200, true_n, true_rc, 0.0),
            0.0,
            99,
        );
        let req = DmHaloAnalysisRequest {
            source_id: "test_cored_dwarf".into(),
            name: "Synthetic DDO 154 Cored Dwarf".into(),
            redshift: 0.0,
            upsilon_disk: DEFAULT_UPSILON_DISK,
            upsilon_bulge: DEFAULT_UPSILON_BULGE,
            r_eff_kpc: 1.2,
            m_star_msun: Some(2.2e7),
            points: pts,
        };
        let res = analyze_dm_halos(&req).expect("analysis should succeed");
        let cnfw = res.models.iter().find(|m| m.kind == DmProfileKind::CoreNfw).unwrap();
        let bur = res.models.iter().find(|m| m.kind == DmProfileKind::Burkert).unwrap();

        assert!(
            cnfw.delta_bic_vs_nfw < -10.0,
            "Core-NFW should beat NFW by >10 BIC on cored dwarf, got delta_BIC={}",
            cnfw.delta_bic_vs_nfw
        );
        assert!(
            bur.delta_bic_vs_nfw < -10.0,
            "Burkert should also beat NFW by >10 BIC on cored dwarf, got delta_BIC={}",
            bur.delta_bic_vs_nfw
        );
        assert!(cnfw.alpha_in > -0.50, "Expected cored inner slope (> -0.50), got {}", cnfw.alpha_in);
        assert_eq!(cnfw.cusp_core_class, "Core");
        let rc_rel = ((cnfw.r_core_kpc.unwrap() - true_rc) / true_rc).abs();
        let n_rel = ((cnfw.n_core.unwrap() - true_n) / true_n).abs();
        assert!(rc_rel < 0.05, "r_c recovery err {rc_rel}");
        assert!(n_rel < 0.05, "n_core recovery err {n_rel}");
    }

    #[test]
    fn test_rar_asymptotic_limits() {
        // High acceleration (Newtonian limit): g_bar >> g_dagger => g_obs -> g_bar
        let g_high = 1.0e-7; // ~833 g_dagger
        let go_high = rar_mcgaugh16_ms2(g_high);
        let rel_high = ((go_high - g_high) / g_high).abs();
        assert!(rel_high < 1e-10, "High-g RAR limit err {rel_high}");

        // Low acceleration (deep-MOND limit): g_bar << g_dagger => g_obs -> sqrt(g_bar * g_dagger)
        let g_low = 1.0e-18;
        let go_low = rar_mcgaugh16_ms2(g_low);
        let expected_low = (g_low * RAR_G_DAGGER_MS2).sqrt();
        let rel_low = ((go_low - expected_low) / expected_low).abs();
        assert!(rel_low < 1e-3, "Low-g RAR limit err {rel_low}");

        // Mid-point check at g_bar == g_dagger: g_obs = g_dagger / (1 - e^-1)
        let go_mid = rar_mcgaugh16_ms2(RAR_G_DAGGER_MS2);
        let exp_mid = RAR_G_DAGGER_MS2 / (1.0 - (-1.0_f64).exp());
        assert!(((go_mid - exp_mid) / exp_mid).abs() < 1e-14);
    }

    #[test]
    fn test_sparc_parser_and_exports() {
        let sample = "# Rad Vobs errV Vgas Vdisk Vbul\n\
            0.5 14.0 1.5 5.0 4.0 0.0\n\
            1.0 23.0 1.8 9.0 6.5 0.0\n\
            2.0 35.0 2.0 17.0 7.5 0.0\n\
            3.5 44.5 2.0 22.0 6.7 0.0\n\
            5.0 47.5 2.2 22.1 5.5 0.0\n\
            7.0 47.0 2.5 19.0 4.2 0.0\n";
        let pts = parse_sparc_table(sample).expect("parse SPARC");
        assert_eq!(pts.len(), 6);
        let tmpl = find_dm_template("sparc_ddo154").expect("DDO 154 template");
        let res = analyze_dm_halos(&DmHaloAnalysisRequest {
            source_id: tmpl.id,
            name: tmpl.name,
            redshift: tmpl.redshift,
            upsilon_disk: tmpl.default_upsilon_disk,
            upsilon_bulge: tmpl.default_upsilon_bulge,
            r_eff_kpc: tmpl.r_eff_kpc,
            m_star_msun: Some(tmpl.m_star_msun),
            points: tmpl.points,
        })
        .expect("analyze DDO 154");
        let csv = format_dm_halos_csv(&res);
        assert!(csv.contains("SECTION: model_comparison"));
        assert!(csv.contains("core_nfw"));
        let tex = format_dm_halos_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("Read+16 Core-NFW"));
    }

    #[test]
    fn test_signed_v_bar2_preserved_in_halo_fitter() {
        // Pure NFW halo with strong central HI depression (v_gas < 0 => v_bar^2 < 0)
        // at inner radii, where outward baryonic force reduces V_obs^2 = V_DM^2 + V_bar^2.
        let true_m200 = 1.0e11;
        let true_c200 = 12.0;
        let radii: Vec<f64> = (0..18)
            .map(|i| 0.5 * (20.0_f64 / 0.5).powf(i as f64 / 17.0))
            .collect();

        let pts: Vec<RotationCurvePoint> = radii
            .iter()
            .enumerate()
            .map(|(i, &r)| {
                let v_dm = nfw_v_circ_kms(r, true_m200, true_c200, 0.0);
                // Inner 4 radii have central HI hole (outward gas force, v_bar^2 < 0)
                let (v_gas, v_disk) = if i < 4 {
                    (-22.0 + 3.0 * i as f64, 4.0)
                } else {
                    (15.0 + 1.5 * (i - 4) as f64, 25.0)
                };
                let v_bar2 =
                    v_gas * v_gas.abs() + DEFAULT_UPSILON_DISK * v_disk * v_disk;
                let v_obs = (v_dm * v_dm + v_bar2).max(1.0).sqrt();
                RotationCurvePoint {
                    r_kpc: r,
                    v_obs_kms: v_obs,
                    v_err_kms: 1.0,
                    v_gas_kms: v_gas,
                    v_disk_kms: v_disk,
                    v_bulge_kms: 0.0,
                }
            })
            .collect();

        let decomposed = decompose_rotation_curve(&pts, DEFAULT_UPSILON_DISK, DEFAULT_UPSILON_BULGE);
        for p in &decomposed[..4] {
            assert!(
                p.v_bar2_kms2 < 0.0,
                "Expected negative v_bar2 in central HI depression at r={}, got {}",
                p.r_kpc,
                p.v_bar2_kms2
            );
            assert_eq!(p.v_bar_kms, 0.0);
            let v_dm_true = nfw_v_circ_kms(p.r_kpc, true_m200, true_c200, 0.0);
            assert!(
                (p.v_dm_inferred_kms - v_dm_true).abs() < 1e-10,
                "v_dm_inferred should equal true V_DM when v_bar2 < 0"
            );
            assert!(
                (combine_v_tot(p.v_bar2_kms2, v_dm_true) - p.v_obs_kms).abs() < 1e-10,
                "combine_v_tot must subtract outward baryonic force |v_bar2|"
            );
        }
        // Interpolation between negative v_bar2 points must remain negative
        let r_mid = 0.5 * (decomposed[0].r_kpc + decomposed[1].r_kpc);
        assert!(interp_v_bar2(&decomposed, r_mid) < 0.0);

        let req = DmHaloAnalysisRequest {
            source_id: "test_hi_hole".into(),
            name: "Synthetic HI-Hole NFW".into(),
            redshift: 0.0,
            upsilon_disk: DEFAULT_UPSILON_DISK,
            upsilon_bulge: DEFAULT_UPSILON_BULGE,
            r_eff_kpc: 2.5,
            m_star_msun: Some(5.0e8),
            points: pts,
        };
        let res = analyze_dm_halos(&req).expect("analysis should succeed");
        let nfw = res.models.iter().find(|m| m.kind == DmProfileKind::Nfw).unwrap();
        let m_rel_err = ((nfw.m200c_msun - true_m200) / true_m200).abs();
        let c_rel_err = ((nfw.c200c - true_c200) / true_c200).abs();
        assert!(
            m_rel_err < 0.02,
            "NFW M200c rel err {m_rel_err} exceeded 2% with signed v_bar2"
        );
        assert!(
            c_rel_err < 0.02,
            "NFW c200c rel err {c_rel_err} exceeded 2% with signed v_bar2"
        );
        assert!(
            nfw.chi2 < 1e-3,
            "Expected near-zero chi2 on noiseless HI-hole NFW, got {}",
            nfw.chi2
        );
        for (i, p) in res.decomposed.iter().enumerate().take(4) {
            assert!(
                (nfw.v_tot_at_data_kms[i] - p.v_obs_kms).abs() < 0.05,
                "Model v_tot at negative-v_bar2 point {i} mismatch: {} vs {}",
                nfw.v_tot_at_data_kms[i],
                p.v_obs_kms
            );
        }
    }

    #[test]
    fn test_empirical_dm_density_exact_on_constant_density_core() {
        // Constant-density sphere: M(<r) = (4/3) pi rho0 r^3 => V_DM(r) = r sqrt((4/3) pi G rho0).
        // Using exact spherical shell volume (4/3) pi (r1^3 - r0^3) must recover rho0 identically
        // at every radius (including i=0, where 4 pi r^2 dr produced a 7/3 = 2.333x artificial cusp).
        let rho0 = 5.0e7_f64; // Msun / kpc^3
        let pts: Vec<RotationCurvePoint> = (1..=10)
            .map(|k| {
                let r = 0.5 * k as f64;
                let m_enc = (4.0 / 3.0) * PI * rho0 * r * r * r;
                let v_dm = (G_KPC_KMS2_PER_MSUN * m_enc / r).sqrt();
                RotationCurvePoint {
                    r_kpc: r,
                    v_obs_kms: v_dm,
                    v_err_kms: 1.0,
                    v_gas_kms: 0.0,
                    v_disk_kms: 0.0,
                    v_bulge_kms: 0.0,
                }
            })
            .collect();

        let decomposed = decompose_rotation_curve(&pts, DEFAULT_UPSILON_DISK, DEFAULT_UPSILON_BULGE);
        assert_eq!(decomposed.len(), 10);
        for (i, p) in decomposed.iter().enumerate() {
            let rho = p
                .rho_dm_emp_msun_kpc3
                .unwrap_or_else(|| panic!("Missing empirical density at index {i}"));
            let rel_err = ((rho - rho0) / rho0).abs();
            assert!(
                rel_err < 1e-12,
                "Constant-density core mismatch at i={i} (r={}): got {rho}, expected {rho0} (rel_err={rel_err})",
                p.r_kpc
            );
        }
    }

    #[test]
    fn test_format_dm_halos_csv_aligns_rar_when_v_bar_nonpositive_skipped() {
        // Inner points (indices 0, 1) and an interior point (index 4) have v_bar_kms == 0
        // (via negative v_gas_kms), so compute_rar skips them. CSV export must align RAR
        // columns by radius rather than zipping by raw index.
        let true_m200 = 8.0e10;
        let true_c200 = 11.0;
        let radii: Vec<f64> = (1..=10).map(|k| 0.5 * k as f64).collect();
        let pts: Vec<RotationCurvePoint> = radii
            .iter()
            .enumerate()
            .map(|(i, &r)| {
                let v_dm = nfw_v_circ_kms(r, true_m200, true_c200, 0.0);
                let (v_gas, v_disk) = if i == 0 || i == 1 || i == 4 {
                    (-18.0, 0.0) // v_bar2 < 0 => v_bar_kms == 0.0 => skipped by compute_rar
                } else {
                    (12.0 + 2.0 * i as f64, 20.0)
                };
                let v_bar2 = v_gas * v_gas.abs() + DEFAULT_UPSILON_DISK * v_disk * v_disk;
                let v_obs = (v_dm * v_dm + v_bar2).max(5.0).sqrt();
                RotationCurvePoint {
                    r_kpc: r,
                    v_obs_kms: v_obs,
                    v_err_kms: 1.5,
                    v_gas_kms: v_gas,
                    v_disk_kms: v_disk,
                    v_bulge_kms: 0.0,
                }
            })
            .collect();

        let req = DmHaloAnalysisRequest {
            source_id: "test_csv_rar_align".into(),
            name: "CSV RAR Alignment Test".into(),
            redshift: 0.0,
            upsilon_disk: DEFAULT_UPSILON_DISK,
            upsilon_bulge: DEFAULT_UPSILON_BULGE,
            r_eff_kpc: 2.0,
            m_star_msun: Some(3.0e8),
            points: pts,
        };
        let res = analyze_dm_halos(&req).expect("analysis should succeed");
        assert_eq!(res.decomposed.len(), 10);
        assert_eq!(res.rar.points.len(), 7);

        let csv = format_dm_halos_csv(&res);
        let section_start = csv
            .lines()
            .position(|l| l == "# SECTION: rotation_curve_and_rar")
            .expect("rotation_curve_and_rar section");
        let rows: Vec<&str> = csv.lines().skip(section_start + 2).collect();
        assert_eq!(rows.len(), 10);

        for (i, row) in rows.iter().enumerate() {
            let cols: Vec<&str> = row.split(',').collect();
            assert_eq!(cols.len(), 12, "row {i} should have 12 columns");
            let p = &res.decomposed[i];
            if i == 0 || i == 1 || i == 4 {
                assert_eq!(cols[9], "", "skipped row {i} must have empty log10_g_bar");
                assert_eq!(cols[10], "", "skipped row {i} must have empty log10_g_obs");
                assert_eq!(cols[11], "", "skipped row {i} must have empty rar_res_dex");
            } else {
                let expected_lgb =
                    ((p.v_bar_kms * p.v_bar_kms / p.r_kpc) * KMS2_PER_KPC_TO_MS2).log10();
                let expected_lgo =
                    ((p.v_obs_kms * p.v_obs_kms / p.r_kpc) * KMS2_PER_KPC_TO_MS2).log10();
                let csv_lgb: f64 = cols[9]
                    .parse()
                    .unwrap_or_else(|_| panic!("row {i} missing log10_g_bar"));
                let csv_lgo: f64 = cols[10]
                    .parse()
                    .unwrap_or_else(|_| panic!("row {i} missing log10_g_obs"));
                assert!(
                    (csv_lgb - expected_lgb).abs() < 2e-4,
                    "row {i} (r={}) log10_g_bar misaligned: csv={csv_lgb}, expected={expected_lgb}",
                    p.r_kpc
                );
                assert!(
                    (csv_lgo - expected_lgo).abs() < 2e-4,
                    "row {i} (r={}) log10_g_obs misaligned: csv={csv_lgo}, expected={expected_lgo}",
                    p.r_kpc
                );
                assert!(!cols[11].is_empty(), "row {i} missing rar_res_dex");
            }
        }
    }

    #[test]
    fn extract_rotation_curve_respects_effective_center_kpc() {
        let orig = GasSnapshot::load_preset("demo-cgm", Some(6_000)).unwrap();
        let (pts_orig, r_eff_orig, _, _) = extract_rotation_curve_from_snapshot(&orig, 16);

        let mut shifted = orig.clone();
        let shift = [500.0_f64, -300.0_f64, 250.0_f64];
        shifted.meta.center_kpc = shift;
        for i in 0..shifted.len() {
            shifted.x_kpc[i] += shift[0] as f32;
            shifted.y_kpc[i] += shift[1] as f32;
            shifted.z_kpc[i] += shift[2] as f32;
        }
        if let Some(stars) = shifted.stars.as_mut() {
            for i in 0..stars.len() {
                stars.x_kpc[i] += shift[0] as f32;
                stars.y_kpc[i] += shift[1] as f32;
                stars.z_kpc[i] += shift[2] as f32;
            }
        }

        let (pts_shift, r_eff_shift, _, _) = extract_rotation_curve_from_snapshot(&shifted, 16);
        assert_eq!(pts_orig.len(), pts_shift.len());
        assert!(
            (r_eff_orig - r_eff_shift).abs() < 0.05,
            "r_eff mismatch after center shift: orig={r_eff_orig}, shift={r_eff_shift}"
        );
        let max_v_gas = pts_shift.iter().map(|p| p.v_gas_kms).fold(0.0_f64, f64::max);
        let max_v_disk = pts_shift.iter().map(|p| p.v_disk_kms).fold(0.0_f64, f64::max);
        assert!(max_v_gas > 1.0, "v_gas should not vanish for off-origin snapshot");
        assert!(max_v_disk > 10.0, "v_disk should not vanish for off-origin snapshot");
        for (a, b) in pts_orig.iter().zip(pts_shift.iter()) {
            assert!(
                (a.v_gas_kms - b.v_gas_kms).abs() < 0.5,
                "v_gas mismatch at r={}: {} vs {}",
                a.r_kpc,
                a.v_gas_kms,
                b.v_gas_kms
            );
            assert!(
                (a.v_disk_kms - b.v_disk_kms).abs() < 0.5,
                "v_disk mismatch at r={}: {} vs {}",
                a.r_kpc,
                a.v_disk_kms,
                b.v_disk_kms
            );
            assert!(
                (a.v_bulge_kms - b.v_bulge_kms).abs() < 0.5,
                "v_bulge mismatch at r={}: {} vs {}",
                a.r_kpc,
                a.v_bulge_kms,
                b.v_bulge_kms
            );
        }

        // Also verify NaN M/L values in decompose_rotation_curve do not poison output
        let dec = decompose_rotation_curve(&pts_orig, f64::NAN, f64::NAN);
        assert!(!dec.is_empty());
        for p in &dec {
            assert!(p.v_bar_kms.is_finite() && p.v_dm_inferred_kms.is_finite());
        }
    }

    #[test]
    fn dm_halos_batch8_einasto_quad_table_and_stack_lm_parity() {
        // 1. Verify EinastoQuadTable matches direct 64-pt quadrature over einasto_density_msun_kpc3 to <= 1e-12
        let rho_m2 = 2.4e6_f64;
        let r_m2 = 18.5_f64;
        for &alpha_e in &[0.08_f64, 0.17, 0.35, 0.85] {
            let quad = EinastoQuadTable::new(alpha_e);
            for &r_kpc in &[0.5_f64, 3.0, 18.5, 65.0, 180.0] {
                let mut ref_integral = 0.0_f64;
                for &(a, b) in &[(0.0_f64, 0.5_f64), (0.5_f64, 1.0_f64)] {
                    let mid = 0.5 * (a + b);
                    let half = 0.5 * (b - a);
                    let mut panel_sum = 0.0_f64;
                    for k in 0..16 {
                        let dx = half * GL32_HALF_X[k];
                        let w = GL32_HALF_W[k];
                        let t_pos = mid + dx;
                        let t_neg = mid - dx;
                        let f_pos = t_pos.powi(5)
                            * einasto_density_msun_kpc3(r_kpc * t_pos * t_pos, rho_m2, r_m2, alpha_e);
                        let f_neg = t_neg.powi(5)
                            * einasto_density_msun_kpc3(r_kpc * t_neg * t_neg, rho_m2, r_m2, alpha_e);
                        panel_sum += w * (f_pos + f_neg);
                    }
                    ref_integral += half * panel_sum;
                }
                let m_ref = 8.0 * PI * r_kpc.powi(3) * ref_integral;
                let m_fast = quad.enclosed_mass_msun(r_kpc, rho_m2, r_m2);
                assert!(
                    (m_fast - m_ref).abs() <= 1e-10 * m_ref.abs().max(1.0),
                    "Einasto mass mismatch at alpha={alpha_e}, r={r_kpc}: fast={m_fast} vs ref={m_ref}"
                );
            }
        }

        // 2. Verify stack-based LM + Nelder-Mead recovers exact synthetic 3-param Einasto parameters
        let true_th = [6.5_f64, 1.15, 0.22];
        let quad_true = EinastoQuadTable::new(true_th[2]);
        let radii: Vec<f64> = (1..=20).map(|i| i as f64 * 1.5).collect();
        let v_obs: Vec<f64> = radii
            .iter()
            .map(|&r| quad_true.v_circ_kms(r, 10.0_f64.powf(true_th[0]), 10.0_f64.powf(true_th[1])))
            .collect();
        let lo = [4.0, -0.5, 0.06];
        let hi = [9.5, 2.5, 1.20];
        let eval_res_into = |th: &[f64], out: &mut [f64]| {
            let rho = 10.0_f64.powf(th[0]);
            let rm2 = 10.0_f64.powf(th[1]);
            let q = EinastoQuadTable::new(th[2]);
            for (i, &r) in radii.iter().enumerate() {
                out[i] = (v_obs[i] - q.v_circ_kms(r, rho, rm2)) / 1.0;
            }
        };
        let (sol, chi2) = run_lm_single(&[6.2, 1.0, 0.30], &lo, &hi, radii.len(), &eval_res_into);
        assert!(chi2 < 1e-10, "stack LM failed to converge: chi2={chi2}");
        for j in 0..3 {
            assert!(
                (sol[j] - true_th[j]).abs() < 1e-4,
                "param {j} mismatch: got {} vs {}",
                sol[j],
                true_th[j]
            );
        }
    }

    #[test]
    fn dutton_maccio14_extreme_z_and_mass_no_inversion() {
        let masses = [1.0e8_f64, 1.0e12, 10.0_f64.powf(15.5)];
        for z in [-1.0_f64, 0.0, 3.0, 5.0, 15.0] {
            let cs: Vec<f64> = masses.iter().map(|&m| dutton_maccio14_c200c(m, z)).collect();
            for (&m, &c) in masses.iter().zip(cs.iter()) {
                assert!(c.is_finite() && (2.0..=40.0).contains(&c), "z={z} m={m:.2e} -> c={c}");
            }
            assert!(
                cs[0] >= cs[1] && cs[1] >= cs[2],
                "dutton_maccio14_c200c inverted at z={z}: {:?}",
                cs
            );
        }
        assert!(dutton_maccio14_c200c(10.0_f64.powf(15.5), 15.0) < 5.0);
    }

    #[test]
    fn interp_v_bar2_single_point_and_non_finite_radius_no_panic() {
        let single = [DecomposedCurvePoint {
            r_kpc: 5.0,
            v_obs_kms: 120.0,
            v_err_kms: 5.0,
            v_gas_kms: 40.0,
            v_disk_scaled_kms: 80.0,
            v_bulge_scaled_kms: 0.0,
            v_bar_kms: 89.44,
            v_bar2_kms2: 8000.0,
            v_dm_inferred_kms: 80.0,
            f_bar: 0.55,
            f_dm: 0.45,
            rho_dm_emp_msun_kpc3: None,
        }];
        assert_eq!(interp_v_bar2(&single, f64::NAN), 0.0);
        assert_eq!(interp_v_bar2(&single, f64::INFINITY), 0.0);
        assert_eq!(interp_v_bar2(&single, f64::NEG_INFINITY), 0.0);
        assert!(interp_v_bar2(&single, 2.5).is_finite());
        assert!(interp_v_bar2(&single, 10.0).is_finite());
        assert_eq!(interp_v_bar2(&[], f64::NAN), 0.0);
    }

    #[test]
    fn batch27_dm_halos_prepared_profiles_and_lm_scratch_parity() {
        let radii = [1.0e-5_f64, 0.05, 0.5, 2.5, 12.0, 45.0, 180.0];
        for &z in &[0.0_f64, 0.8, 2.5] {
            let rho_crit = rho_crit_dm_msun_kpc3(z);
            let m200 = 9.5e11_f64;
            let c200 = 11.4_f64;
            let n_core = 0.82_f64;
            let rc = 2.6_f64;
            let prep_nfw = PreparedNfw::new(m200, c200, rho_crit);
            let inv_rc = 1.0 / rc;

            for &r in &radii {
                let m_ref = nfw_enclosed_mass_msun(r, m200, c200, z);
                let m_fast = prep_nfw.enclosed_mass_msun(r);
                assert!(
                    (m_fast - m_ref).abs() <= 1e-13 * m_ref.abs().max(1.0),
                    "PreparedNfw mass parity at z={z}, r={r}: {m_fast} vs {m_ref}"
                );

                let rho_ref = nfw_density_msun_kpc3(r, m200, c200, z);
                let rho_fast = prep_nfw.density_msun_kpc3(r);
                assert!(
                    (rho_fast - rho_ref).abs() <= 1e-13 * rho_ref.abs().max(1.0),
                    "PreparedNfw density parity at z={z}, r={r}: {rho_fast} vs {rho_ref}"
                );

                let v_ref = nfw_v_circ_kms(r, m200, c200, z);
                let v_fast = prep_nfw.v_circ_kms(r);
                assert!(
                    (v_fast - v_ref).abs() <= 1e-13 * v_ref.abs().max(1.0),
                    "PreparedNfw v_circ parity at z={z}, r={r}: {v_fast} vs {v_ref}"
                );

                let vc_ref = core_nfw_v_circ_kms(r, m200, c200, n_core, rc, z);
                let vc_fast = prep_nfw.core_v_circ_kms(r, n_core, inv_rc);
                assert!(
                    (vc_fast - vc_ref).abs() <= 1e-13 * vc_ref.abs().max(1.0),
                    "PreparedNfw core_v_circ parity at z={z}, r={r}: {vc_fast} vs {vc_ref}"
                );

                let rhoc_ref = core_nfw_density_msun_kpc3(r, m200, c200, n_core, rc, z);
                let rhoc_fast = prep_nfw.core_density_msun_kpc3(r, n_core, rc, inv_rc);
                assert!(
                    (rhoc_fast - rhoc_ref).abs() <= 1e-13 * rhoc_ref.abs().max(1.0),
                    "PreparedNfw core_density parity at z={z}, r={r}: {rhoc_fast} vs {rhoc_ref}"
                );
            }
        }

        let rho0 = 3.2e7_f64;
        let r0 = 3.8_f64;
        let prep_burk = PreparedBurkert::new(rho0, r0);
        for &r in &radii {
            let m_ref = burkert_enclosed_mass_msun(r, rho0, r0);
            let m_fast = prep_burk.enclosed_mass_msun(r);
            assert!(
                (m_fast - m_ref).abs() <= 1e-13 * m_ref.abs().max(1.0),
                "PreparedBurkert mass parity at r={r}: {m_fast} vs {m_ref}"
            );
            let rho_ref = burkert_density_msun_kpc3(r, rho0, r0);
            let rho_fast = prep_burk.density_msun_kpc3(r);
            assert!(
                (rho_fast - rho_ref).abs() <= 1e-13 * rho_ref.abs().max(1.0),
                "PreparedBurkert density parity at r={r}: {rho_fast} vs {rho_ref}"
            );
            let v_ref = burkert_v_circ_kms(r, rho0, r0);
            let v_fast = prep_burk.v_circ_kms(r);
            assert!(
                (v_fast - v_ref).abs() <= 1e-13 * v_ref.abs().max(1.0),
                "PreparedBurkert v_circ parity at r={r}: {v_fast} vs {v_ref}"
            );
        }
    }

    #[test]
    fn test_a56c11_burkert_taylor_expansion_accuracy_and_continuity() {
        let rho0 = 1.0e7_f64;
        let r0 = 10.0_f64;
        // Exact integral of 4 u^2 / ((1+u)(1+u^2)) du = (4/3)x^3 - x^4 + (4/7)x^7 - (1/2)x^8 + O(x^11)
        for &x in &[1.0e-6_f64, 1.0e-4, 5.0e-3, 9.99e-3] {
            let m = burkert_enclosed_mass_msun(x * r0, rho0, r0);
            let x2 = x * x;
            let x3 = x2 * x;
            let x4 = x2 * x2;
            let expected_bracket = x3 * ((4.0 / 3.0) - x + x4 * ((4.0 / 7.0) - 0.5 * x));
            let expected = PI * rho0 * r0.powi(3) * expected_bracket;
            let rel = (m - expected).abs() / expected.max(1e-30);
            assert!(rel < 1e-11, "Burkert small-x error at x={x:e}: rel={rel:.3e}");
        }
        // Smooth continuity across the x = 1e-2 branch switchover
        let m_lo = burkert_enclosed_mass_msun(0.9999e-2 * r0, rho0, r0);
        let m_hi = burkert_enclosed_mass_msun(1.0001e-2 * r0, rho0, r0);
        assert!(m_hi > m_lo);
        let rel_jump = (m_hi - m_lo) / m_lo;
        // M(x) ~ x^3 -> dM/M ~ 3 * dx/x ~ 6e-4 for 2e-4 relative step
        assert!(
            (rel_jump - 6.0e-4).abs() < 2.0e-5,
            "Discontinuity across x=1e-2 switchover: rel_jump={rel_jump:.6e}"
        );
    }

    #[test]
    fn test_a56c12_nfw_enclosed_mass_conserves_m200c_for_tiny_concentration() {
        let m200c = 1.0e12_f64;
        let c_tiny = 1.0e-5_f64;
        let (r200, _, _) = nfw_params(m200c, c_tiny, 0.0);
        let m_at_r200 = nfw_enclosed_mass_msun(r200, m200c, c_tiny, 0.0);
        let rel = (m_at_r200 - m200c).abs() / m200c;
        assert!(
            rel < 1e-12,
            "M_NFW(<R200c) must equal M200c for c={c_tiny:e}: got {m_at_r200:.6e} vs {m200c:.6e}"
        );
    }

    #[test]
    fn test_a56c13_einasto_enclosed_mass_monotonic_and_accurate_at_large_r() {
        let rho_m2 = 2.0e6_f64;
        let r_m2 = 15.0_f64;
        for &alpha_e in &[0.17_f64, 1.0, 1.2] {
            let quad = EinastoQuadTable::new(alpha_e);
            let mut prev = 0.0_f64;
            for &ratio in &[0.1_f64, 1.0, 10.0, 1.0e2, 1.0e4, 1.0e5, 1.0e6] {
                let m = quad.enclosed_mass_msun(ratio * r_m2, rho_m2, r_m2);
                assert!(
                    m.is_finite() && m >= prev && m > 0.0,
                    "Einasto mass non-monotonic or collapsed at alpha={alpha_e}, r/r_-2={ratio:e}: m={m:.6e}, prev={prev:.6e}"
                );
                prev = m;
            }
            // At alpha = 1.0 (exponential profile), exact total mass is 8*pi*r_s^3*rho_0
            // with r_s = r_-2 / 2 and rho_0 = rho_-2 * e^2 => M_tot = pi * e^2 * r_-2^3 * rho_-2.
            if (alpha_e - 1.0).abs() < 1e-12 {
                let m_inf_exact = PI * 2.0_f64.exp() * r_m2.powi(3) * rho_m2;
                let rel = (prev - m_inf_exact).abs() / m_inf_exact;
                assert!(
                    rel < 1e-12,
                    "alpha=1.0 total mass mismatch: got={prev:.8e} vs exact={m_inf_exact:.8e} (rel={rel:.3e})"
                );
            }
        }
    }

    #[test]
    fn test_wave108a_dm_halos_golden_parity() {
        // 1. Verify PreparedEinasto matches textbook einasto_enclosed_mass_msun / einasto_v_circ_kms to <= 1e-12
        for &(rho_m2, r_m2, alpha_e) in &[
            (1.5e6_f64, 12.5_f64, 0.17_f64),
            (8.0e6, 4.2, 0.35),
            (3.2e5, 28.0, 0.85),
        ] {
            let prep = PreparedEinasto::new(rho_m2, r_m2, alpha_e);
            for &r in &[0.25_f64, 1.5, 8.0, 25.0, 120.0] {
                let m_ref = einasto_enclosed_mass_msun(r, rho_m2, r_m2, alpha_e);
                let m_opt = prep.enclosed_mass_msun(r);
                assert!(
                    (m_opt - m_ref).abs() <= 1.0e-12 * m_ref.max(1.0),
                    "PreparedEinasto mass parity: opt={m_opt} ref={m_ref}"
                );
                let v_ref = einasto_v_circ_kms(r, rho_m2, r_m2, alpha_e);
                let v_opt = prep.v_circ_kms(r);
                assert!(
                    (v_opt - v_ref).abs() <= 1.0e-12 * v_ref.max(1.0),
                    "PreparedEinasto v_circ parity: opt={v_opt} ref={v_ref}"
                );
            }
        }

        // 2. Verify histogram-binned extract_rotation_curve_from_snapshot matches direct sort+enc_at <= 1e-12
        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let (pts, r_eff, m_star_tot, m_gas_out) = extract_rotation_curve_from_snapshot(&snap, 20);
        assert_eq!(pts.len(), 20);
        assert!(r_eff.is_finite() && r_eff > 0.0);
        assert!(m_star_tot > 0.0);
        let [cx, cy, cz] = snap.effective_center_kpc();
        let r_last = pts.last().unwrap().r_kpc;
        let ref_m_gas: f64 = (0..snap.len())
            .filter_map(|i| {
                let m = snap.mass_msun[i] as f64;
                if !m.is_finite() || m <= 0.0 {
                    return None;
                }
                let dx = snap.x_kpc[i] as f64 - cx;
                let dy = snap.y_kpc[i] as f64 - cy;
                let dz = snap.z_kpc[i] as f64 - cz;
                let r = (dx * dx + dy * dy + dz * dz).sqrt();
                if r.is_finite() && r <= r_last { Some(m) } else { None }
            })
            .sum();
        assert!(
            (m_gas_out - ref_m_gas).abs() <= 1.0e-12 * ref_m_gas.max(1.0),
            "extract_rotation_curve_from_snapshot gas mass parity: opt={m_gas_out} ref={ref_m_gas}"
        );
    }
}
