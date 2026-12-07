//! Shared Flat Lambda-CDM Cosmology Definitions (`cgs-core`).
//!
//! Centralizes the canonical Planck 2018 (Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing)
//! flat $\Lambda$CDM cosmology used across SED/SPS studios (`sed_fitter`, `prospector_toolkit`,
//! `bagpipes_toolkit`, `cigale_toolkit`, `mock_sps`, `nebular_sed`, `skirt_toolkit`) so that
//! luminosity distances $d_L(z)$ and cosmic ages $t(z)$ agree across all forward models.

/// Exact speed of light in vacuum [km/s].
pub const C_KMS: f64 = 299_792.458;

/// Conversion factor $1\,\mathrm{Mpc} / (1\,\mathrm{km\,s^{-1}})$ in Gyr:
/// $3.085677581491367 \times 10^{19}\,\mathrm{km} / (3.15576 \times 10^{16}\,\mathrm{s/Gyr}) = 977.79222168\,\mathrm{Gyr\cdot km\,s^{-1}\,Mpc^{-1}}$.
pub const HUBBLE_TIME_UNIT_GYR_KMS_MPC: f64 = 977.792_221_68;

/// Canonical Planck 2018 Hubble constant $H_0$ [km/s/Mpc] (Planck Collaboration VI 2020, Table 2).
pub const PLANCK18_H0_KMS_MPC: f64 = 67.36;
/// Canonical Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = 0.3153;
/// Canonical Planck 2018 dark energy density parameter $\Omega_\Lambda = 1 - \Omega_m$.
pub const PLANCK18_OMEGA_L: f64 = 0.6847;

/// Gravitational constant $G$ in $\mathrm{kpc\,(km\,s^{-1})^2\,M_\odot^{-1}}$.
pub const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_036_28e-6;
/// Mean molecular weight $\mu \approx 0.59$ for fully ionized primordial gas ($X = 0.76, Y = 0.24$).
pub const MU_IONIZED_PRIMORDIAL: f64 = 0.59;
/// Conversion factor $m_p / (2 k_B)$ in $\mathrm{K / (km\,s^{-1})^2}$
/// ($1.67262192369 \times 10^{-24} \times 10^{10} / (2 \times 1.380649 \times 10^{-16})$).
pub const MP_OVER_2KB_K_PER_KMS2: f64 =
    (1.672_621_923_69e-24 * 1.0e10) / (2.0 * 1.380_649e-16);
/// Critical density scaling $\rho_{\mathrm{crit},0} / h^2 = 3 (100\,\mathrm{km\,s^{-1}\,Mpc^{-1}})^2 / (8\pi G)$
/// in $M_\odot\,\mathrm{kpc}^{-3}$.
pub const RHO_CRIT_0_H2_MSUN_KPC3: f64 = 277.536_627;
/// Canonical Planck 2018 present-day critical density $\rho_{\mathrm{crit}}(z=0)$ in $M_\odot\,\mathrm{kpc}^{-3}$
/// ($H_0 = 67.36\,\mathrm{km\,s^{-1}\,Mpc^{-1}} \Rightarrow 125.92886\,M_\odot\,\mathrm{kpc}^{-3}$).
pub const PLANCK18_RHO_CRIT_0_MSUN_KPC3: f64 = RHO_CRIT_0_H2_MSUN_KPC3
    * (PLANCK18_H0_KMS_MPC / 100.0)
    * (PLANCK18_H0_KMS_MPC / 100.0);

/// IAU 2015 Resolution B3 nominal solar mass $M_\odot = (GM_\odot)^{\mathrm{N}} / G$ in grams.
pub const MSUN_G: f64 = 1.988_409_870_698_051e33;

/// Exact pure-hydrogen Eddington luminosity per solar mass [$\mathrm{erg\,s^{-1}\,M_\odot^{-1}}$]:
/// $L_{\mathrm{Edd}} / M_\odot = 4 \pi G M_\odot m_p c / \sigma_T \approx 1.257066 \times 10^{38}\,\mathrm{erg\,s^{-1}\,M_\odot^{-1}}$.
pub const L_EDD_PER_MSUN_EXACT_CGS: f64 = (4.0
    * std::f64::consts::PI
    * 6.674_30e-8
    * MSUN_G
    * 1.672_621_923_69e-24
    * 2.997_924_58e10)
    / 6.652_458_732_1e-25;

/// Canonical solar metallicity mass fraction conventions across `cgs-core`:
/// - `Z_SOLAR_WIERSMA09` ($0.0127$): Wiersma et al. (2009) / IllustrisTNG / EAGLE (`GasSnapshot::metallicity_zsun`).
/// - `Z_SOLAR_ASPLUND09_PHOTOSPHERIC` ($0.0134$): Asplund et al. (2009) photospheric (FIRE-2 / GIZMO).
/// - `Z_SOLAR_ASPLUND09_PROTOSOLAR` ($0.0142$): Asplund et al. (2009) protosolar (MIST / MESA / one-zone GCE).
pub const Z_SOLAR_WIERSMA09: f64 = 0.0127;
pub const Z_SOLAR_ASPLUND09_PHOTOSPHERIC: f64 = 0.0134;
pub const Z_SOLAR_ASPLUND09_PROTOSOLAR: f64 = 0.0142;

/// Flat $\Lambda$CDM cosmological parameter set.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct FlatLcdmCosmology {
    /// Hubble constant $H_0$ [km/s/Mpc].
    pub h0_kms_mpc: f64,
    /// Present-day matter density parameter $\Omega_m$.
    pub omega_m: f64,
    /// Present-day dark energy density parameter $\Omega_\Lambda$.
    pub omega_l: f64,
}

/// Positive half of 16-point Gauss-Legendre nodes and weights on `[-1, 1]`.
const GL16_HALF_X: [f64; 8] = [
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
];

const GL16_HALF_W: [f64; 8] = [
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
];

impl FlatLcdmCosmology {
    /// Canonical Planck 2018 flat $\Lambda$CDM cosmology ($H_0 = 67.36$, $\Omega_m = 0.3153$, $\Omega_\Lambda = 0.6847$).
    pub const PLANCK18: Self = Self {
        h0_kms_mpc: PLANCK18_H0_KMS_MPC,
        omega_m: PLANCK18_OMEGA_M,
        omega_l: PLANCK18_OMEGA_L,
    };

    /// Legacy flat concordance cosmology ($H_0 = 70.0$, $\Omega_m = 0.3$, $\Omega_\Lambda = 0.7$).
    pub const CONCORDANCE_H70: Self = Self {
        h0_kms_mpc: 70.0,
        omega_m: 0.3,
        omega_l: 0.7,
    };

    /// Cosmology written in a simulation header (`HubbleParam` = h, `Omega0`, `OmegaLambda`).
    /// `None` when a value is missing or non-physical, or when the header is not flat to 1e-3:
    /// this type has no curvature term. A flat header gets $\Omega_\Lambda = 1 - \Omega_m$ so
    /// that $E(0) = 1$ exactly despite rounding in the stored attributes.
    pub fn from_header(hubble_h: f64, omega_m: f64, omega_l: f64) -> Option<Self> {
        Self::from_h0_om_ol(100.0 * hubble_h, omega_m, omega_l)
    }

    /// Validate and construct a flat $\Lambda$CDM cosmology from `(H0 [km/s/Mpc], Omega_m, Omega_L)`.
    /// Enforces the same physicality and flatness invariants as [`Self::from_header`]:
    /// `0 < H0 < 200`, `0 < Omega_m <= 1`, `Omega_L >= 0`, and `|Omega_m + Omega_L - 1| <= 1e-3`.
    pub fn from_h0_om_ol(h0_kms_mpc: f64, omega_m: f64, omega_l: f64) -> Option<Self> {
        let physical = h0_kms_mpc.is_finite()
            && h0_kms_mpc > 0.0
            && h0_kms_mpc < 200.0
            && omega_m.is_finite()
            && omega_m > 0.0
            && omega_m <= 1.0
            && omega_l.is_finite()
            && omega_l >= 0.0;
        (physical && (omega_m + omega_l - 1.0).abs() <= 1.0e-3).then_some(Self {
            h0_kms_mpc,
            omega_m,
            omega_l: 1.0 - omega_m,
        })
    }

    /// Hubble time $1/H_0$ in Gyr.
    #[inline]
    pub fn t_hubble_gyr(self) -> f64 {
        HUBBLE_TIME_UNIT_GYR_KMS_MPC / self.h0_kms_mpc
    }

    /// Dimensionless squared Hubble parameter $E^2(z) = (H(z)/H_0)^2 = \Omega_m (1+z)^3 + \Omega_\Lambda$.
    #[inline]
    pub fn e_z_sq(self, z: f64) -> f64 {
        if !z.is_finite() || !self.omega_m.is_finite() || !self.omega_l.is_finite() {
            return 0.0;
        }
        let zp1 = 1.0 + z.max(0.0);
        let val = self.omega_m * zp1 * zp1 * zp1 + self.omega_l;
        if val.is_finite() { val } else { 0.0 }
    }

    /// Dimensionless Hubble parameter $E(z) = H(z) / H_0 = \sqrt{\Omega_m (1+z)^3 + \Omega_\Lambda}$.
    #[inline]
    pub fn e_z(self, z: f64) -> f64 {
        self.e_z_sq(z).max(0.0).sqrt()
    }

    /// Luminosity distance $d_L(z)$ in Mpc via 16-point Gauss-Legendre quadrature
    /// in the bounded variable $w = (1 + z')^{-1/2} \in [(1+z)^{-1/2}, 1]$:
    /// $\int_0^z \frac{dz'}{\sqrt{\Omega_m (1+z')^3 + \Omega_\Lambda}} = \int_{(1+z)^{-1/2}}^1 \frac{2\,dw}{\sqrt{\Omega_m + \Omega_\Lambda w^6}}$.
    pub fn luminosity_distance_mpc(self, z: f64) -> f64 {
        self.luminosity_distance_kernel(z, C_KMS / self.h0_kms_mpc)
    }

    /// Shared Gauss-Legendre kernel for [`Self::luminosity_distance_mpc`] with the
    /// redshift-invariant Hubble distance `c / H0` hoisted by the caller.
    #[inline]
    fn luminosity_distance_kernel(self, z: f64, hubble_distance_mpc: f64) -> f64 {
        if !z.is_finite()
            || !hubble_distance_mpc.is_finite()
            || hubble_distance_mpc <= 0.0
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
        {
            return 0.0;
        }
        let z_clamped = z.max(1.0e-5);
        let sqrt_zp1 = (1.0 + z_clamped).sqrt();
        let w_lo = 1.0 / sqrt_zp1;
        // Cancellation-free 1 - (1 + z)^(-1/2) = z / (sqrt(1+z) * (sqrt(1+z) + 1))
        let one_minus_w_lo = z_clamped / (sqrt_zp1 * (sqrt_zp1 + 1.0));
        let w_half = 0.5 * one_minus_w_lo;
        let w_mid = 0.5 * (1.0 + w_lo);
        let om = self.omega_m;
        let ol = self.omega_l;
        let mut sum = 0.0;
        for i in 0..8 {
            let dw = w_half * GL16_HALF_X[i];
            let wm = w_mid - dw;
            let wp = w_mid + dw;
            let wm2 = wm * wm;
            let wp2 = wp * wp;
            let rad_m = om + ol * wm2 * wm2 * wm2;
            let rad_p = om + ol * wp2 * wp2 * wp2;
            if rad_m <= 0.0 || rad_p <= 0.0 {
                return 0.0;
            }
            let sm = rad_m.sqrt();
            let sp = rad_p.sqrt();
            // 1/sm + 1/sp = (sm + sp) / (sm * sp): halves the divisions in the inner loop
            sum += GL16_HALF_W[i] * ((sm + sp) / (sm * sp));
        }
        let dc = 2.0 * w_half * sum;
        (1.0 + z_clamped) * hubble_distance_mpc * dc
    }

    /// Batch luminosity distances $d_L(z_i)$ in Mpc, bit-identical to calling
    /// [`Self::luminosity_distance_mpc`] per element, with `c / H0` hoisted out of the loop.
    /// `out` is cleared and refilled (reusing its allocation across calls).
    pub fn luminosity_distances_mpc_into(self, zs: &[f64], out: &mut Vec<f64>) {
        let hubble_distance_mpc = C_KMS / self.h0_kms_mpc;
        out.clear();
        out.reserve(zs.len());
        out.extend(
            zs.iter()
                .map(|&z| self.luminosity_distance_kernel(z, hubble_distance_mpc)),
        );
    }

    /// Redshift-invariant prefactors of [`Self::cosmic_age_gyr`].
    #[inline]
    fn cosmic_age_kernel(self) -> CosmicAgeKernel {
        if !self.h0_kms_mpc.is_finite()
            || self.h0_kms_mpc <= 0.0
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
        {
            return CosmicAgeKernel::Empty;
        }
        if self.omega_l > 0.0 && self.omega_m > 0.0 {
            let sqrt_ol = self.omega_l.sqrt();
            CosmicAgeKernel::Lcdm {
                prefactor: 2.0 * self.t_hubble_gyr() / (3.0 * sqrt_ol),
                sqrt_ol_over_om: (self.omega_l / self.omega_m).sqrt(),
            }
        } else if self.omega_m > 0.0 {
            CosmicAgeKernel::EinsteinDeSitter {
                prefactor: 2.0 * self.t_hubble_gyr() / (3.0 * self.omega_m.sqrt()),
            }
        } else {
            CosmicAgeKernel::Empty
        }
    }

    /// Batch cosmic ages $t(z_i)$ in Gyr, bit-identical to calling [`Self::cosmic_age_gyr`]
    /// per element, with the `sqrt`/division prefactors hoisted out of the loop.
    /// `out` is cleared and refilled (reusing its allocation across calls).
    pub fn cosmic_ages_gyr_into(self, zs: &[f64], out: &mut Vec<f64>) {
        let kernel = self.cosmic_age_kernel();
        out.clear();
        out.reserve(zs.len());
        out.extend(zs.iter().map(|&z| kernel.eval(z)));
    }

    /// Exact closed-form flat $\Lambda$CDM cosmic age $t(z)$ in Gyr
    /// ($t(z) = \frac{2 t_H}{3\sqrt{\Omega_\Lambda}} \operatorname{asinh}(\sqrt{\Omega_\Lambda / \Omega_m}(1+z)^{-3/2})$),
    /// with Einstein-de Sitter fallback for $\Omega_\Lambda \le 0$.
    #[inline]
    pub fn cosmic_age_gyr(self, z: f64) -> f64 {
        self.cosmic_age_kernel().eval(z)
    }

    /// Exact closed-form inverse redshift $z(t)$ from cosmic age $t$ [Gyr]
    /// ($a(t) = (\Omega_m / \Omega_\Lambda)^{1/3} \sinh^{2/3}(\frac{3}{2}\sqrt{\Omega_\Lambda}\,t/t_H)$),
    /// clamped to `[0.0, 40.0]`.
    #[inline]
    pub fn redshift_from_cosmic_age(self, t_gyr: f64) -> f64 {
        if !t_gyr.is_finite()
            || !self.h0_kms_mpc.is_finite()
            || self.h0_kms_mpc <= 0.0
            || !self.omega_m.is_finite()
            || self.omega_m <= 0.0
            || !self.omega_l.is_finite()
        {
            return 0.0;
        }
        if t_gyr <= 0.0 {
            return 40.0;
        }
        let t_h = self.t_hubble_gyr();
        let a = if self.omega_l > 0.0 {
            let sqrt_ol = self.omega_l.sqrt();
            let sqrt_ol_over_om = (self.omega_l / self.omega_m).sqrt();
            let t0 = (2.0 * t_h / (3.0 * sqrt_ol)) * sqrt_ol_over_om.asinh();
            if t_gyr >= t0 {
                return 0.0;
            }
            let s = (1.5 * sqrt_ol * t_gyr / t_h).sinh();
            let a_3_2 = s / sqrt_ol_over_om;
            (a_3_2 * a_3_2).cbrt()
        } else {
            let sqrt_om = self.omega_m.sqrt();
            let t0 = 2.0 * t_h / (3.0 * sqrt_om);
            if t_gyr >= t0 {
                return 0.0;
            }
            let a_3_2 = 1.5 * sqrt_om * t_gyr / t_h;
            (a_3_2 * a_3_2).cbrt()
        };
        if a <= 0.0 || !a.is_finite() {
            return 40.0;
        }
        (1.0 / a - 1.0).clamp(0.0, 40.0)
    }

    /// Critical density $\rho_{\mathrm{crit}}(z) = 3 H(z)^2 / (8\pi G)$ in $M_\odot\,\mathrm{kpc}^{-3}$.
    #[inline]
    pub fn rho_crit_msun_kpc3(self, z: f64) -> f64 {
        let h = self.h0_kms_mpc * 0.01;
        RHO_CRIT_0_H2_MSUN_KPC3 * h * h * self.e_z_sq(z)
    }

    /// Critical overdensity virial radius $R_{200c}(M_{200c}, z)$ in kpc.
    #[inline]
    pub fn r200c_kpc(self, m200c_msun: f64, z: f64) -> f64 {
        const THREE_OVER_800PI: f64 = 3.0 / (4.0 * std::f64::consts::PI * 200.0);
        if !m200c_msun.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m = m200c_msun.max(1.0);
        let rho_c = self.rho_crit_msun_kpc3(z);
        if !rho_c.is_finite() || rho_c <= 0.0 {
            return 0.0;
        }
        (THREE_OVER_800PI * m / rho_c).cbrt()
    }

    /// Bryan & Norman (1998, ApJ 495, 80, Eq. 6) spherical-collapse virial overdensity
    /// $\Delta_{\mathrm{vir}}(z) = 18\pi^2 + 82 x - 39 x^2$ with $x = \Omega_m(z) - 1$.
    #[inline]
    pub fn bryan_norman_delta_vir(self, z: f64) -> f64 {
        const EIGHTEEN_PI2: f64 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
        let zp1 = 1.0 + z.max(0.0);
        let om_z_num = self.omega_m * zp1 * zp1 * zp1;
        let ez2 = om_z_num + self.omega_l;
        if !ez2.is_finite() || ez2 <= 0.0 {
            return EIGHTEEN_PI2;
        }
        let x = (om_z_num / ez2) - 1.0;
        EIGHTEEN_PI2 + 82.0 * x - 39.0 * x * x
    }

    /// Bryan & Norman (1998) virial radius $R_{\mathrm{vir}}(M_{\mathrm{vir}}, z)$ in kpc.
    #[inline]
    pub fn r_vir_bryan_norman_kpc(self, m_vir_msun: f64, z: f64) -> f64 {
        const THREE_OVER_4PI: f64 = 3.0 / (4.0 * std::f64::consts::PI);
        const EIGHTEEN_PI2: f64 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
        if !m_vir_msun.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m = m_vir_msun.max(1.0);
        let zp1 = 1.0 + z.max(0.0);
        let om_z_num = self.omega_m * zp1 * zp1 * zp1;
        let ez2 = om_z_num + self.omega_l;
        if !ez2.is_finite()
            || ez2 <= 0.0
            || !self.h0_kms_mpc.is_finite()
            || self.h0_kms_mpc <= 0.0
        {
            return 0.0;
        }
        let x = (om_z_num / ez2) - 1.0;
        let delta = EIGHTEEN_PI2 + 82.0 * x - 39.0 * x * x;
        let h = self.h0_kms_mpc * 0.01;
        let rho_c = RHO_CRIT_0_H2_MSUN_KPC3 * h * h * ez2;
        let denom = delta * rho_c;
        if !denom.is_finite() || denom <= 0.0 {
            return 0.0;
        }
        (THREE_OVER_4PI * m / denom).cbrt()
    }

    /// Virial temperature $T_{200c} = \frac{\mu m_p G M_{200c}}{2 k_B R_{200c}}$ in K
    /// ($\Delta = 200\,\rho_{\mathrm{crit}}(z)$, $\mu = 0.59$).
    #[inline]
    pub fn t200c_k(self, m200c_msun: f64, z: f64) -> f64 {
        if !m200c_msun.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m = m200c_msun.max(1.0);
        let r200 = self.r200c_kpc(m, z).max(1.0e-6);
        let v200_sq = (G_KPC_KMS2_MSUN * m) / r200;
        MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * v200_sq
    }

    /// Bryan & Norman (1998) virial temperature
    /// $T_{\mathrm{vir}} = \frac{\mu m_p G M_{\mathrm{vir}}}{2 k_B R_{\mathrm{vir}}}$ in K
    /// ($\Delta = \Delta_{\mathrm{vir}}(z)\,\rho_{\mathrm{crit}}(z)$, $\mu = 0.59$).
    #[inline]
    pub fn t_vir_bryan_norman_k(self, m_vir_msun: f64, z: f64) -> f64 {
        if !m_vir_msun.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m = m_vir_msun.max(1.0);
        let rvir = self.r_vir_bryan_norman_kpc(m, z).max(1.0e-6);
        let vvir_sq = (G_KPC_KMS2_MSUN * m) / rvir;
        MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * vvir_sq
    }
}

impl Default for FlatLcdmCosmology {
    fn default() -> Self {
        Self::PLANCK18
    }
}

/// Hoisted redshift-invariant prefactors for the closed-form cosmic age $t(z)$.
#[derive(Debug, Clone, Copy)]
enum CosmicAgeKernel {
    Lcdm { prefactor: f64, sqrt_ol_over_om: f64 },
    EinsteinDeSitter { prefactor: f64 },
    Empty,
}

impl CosmicAgeKernel {
    #[inline]
    fn eval(self, z: f64) -> f64 {
        if !z.is_finite() {
            return 0.0;
        }
        let zp1 = 1.0 + z.max(0.0);
        let a_3_2 = 1.0 / (zp1 * zp1.sqrt());
        match self {
            Self::Lcdm {
                prefactor,
                sqrt_ol_over_om,
            } => prefactor * (sqrt_ol_over_om * a_3_2).asinh(),
            Self::EinsteinDeSitter { prefactor } => prefactor * a_3_2,
            Self::Empty => 0.0,
        }
    }
}

/// Canonical virial temperature $T_{\mathrm{vir}} = \mu m_p V^2 / (2 k_B)$ in K from circular
/// velocity `v_kms` [km/s], using fully ionized primordial $\mu = 0.59$.
#[inline]
pub fn virial_temperature_from_v_kms(v_kms: f64) -> f64 {
    MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * v_kms * v_kms
}

/// Canonical Planck 2018 critical density $\rho_{\mathrm{crit}}(z)$ in $M_\odot\,\mathrm{kpc}^{-3}$.
#[inline]
pub fn planck18_rho_crit_msun_kpc3(z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.rho_crit_msun_kpc3(z)
}

/// Canonical Planck 2018 critical-overdensity radius $R_{200c}(M_{200c}, z)$ in kpc.
#[inline]
pub fn planck18_r200c_kpc(m200c_msun: f64, z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.r200c_kpc(m200c_msun, z)
}

/// Canonical Planck 2018 $T_{200c}(M_{200c}, z)$ virial temperature in K ($\Delta = 200\rho_{\mathrm{crit}}$).
#[inline]
pub fn planck18_t200c_k(m200c_msun: f64, z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.t200c_k(m200c_msun, z)
}

/// Canonical Planck 2018 Bryan & Norman (1998) virial temperature $T_{\mathrm{vir}}(M_{\mathrm{vir}}, z)$ in K.
#[inline]
pub fn planck18_tvir_bryan_norman_k(m_vir_msun: f64, z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.t_vir_bryan_norman_k(m_vir_msun, z)
}

/// Canonical Planck 2018 luminosity distance $d_L(z)$ in Mpc.
#[inline]
pub fn planck18_luminosity_distance_mpc(z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.luminosity_distance_mpc(z)
}

/// Canonical Planck 2018 cosmic age $t(z)$ in Gyr.
#[inline]
pub fn planck18_cosmic_age_gyr(z: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.cosmic_age_gyr(z)
}

/// Canonical Planck 2018 redshift $z(t)$ for cosmic age `t_gyr`.
#[inline]
pub fn planck18_redshift_from_cosmic_age(t_gyr: f64) -> f64 {
    FlatLcdmCosmology::PLANCK18.redshift_from_cosmic_age(t_gyr)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn from_header_accepts_flat_comoving_headers_only() {
        // TNG header values (Nelson et al. 2019, ComAC 6, 2).
        let tng = FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911).unwrap();
        assert_eq!(tng.h0_kms_mpc, 67.74);
        assert_eq!(tng.omega_m, 0.3089);
        assert!((tng.e_z(0.0) - 1.0).abs() < 1e-15);
        // Isolated-run placeholders, missing Lambda, non-flat and nonsense values are rejected.
        assert_eq!(FlatLcdmCosmology::from_header(0.7, 0.0, 0.0), None);
        assert_eq!(FlatLcdmCosmology::from_header(1.0, 0.3, 0.0), None);
        assert_eq!(FlatLcdmCosmology::from_header(0.7, 0.3, 0.6), None);
        assert_eq!(FlatLcdmCosmology::from_header(f64::NAN, 0.3, 0.7), None);
        assert_eq!(FlatLcdmCosmology::from_header(70.0, 0.3, 0.7), None);
    }

    #[test]
    fn planck18_age_and_luminosity_distance_match_reference() {
        let t0 = planck18_cosmic_age_gyr(0.0);
        assert!(
            (t0 - 13.797).abs() < 0.05,
            "Planck18 t(0) expected ~13.797 Gyr, got {t0}"
        );
        let t1 = planck18_cosmic_age_gyr(1.0);
        assert!(
            (t1 - 5.86).abs() < 0.05,
            "Planck18 t(1) expected ~5.86 Gyr, got {t1}"
        );
        let dl1 = planck18_luminosity_distance_mpc(1.0);
        assert!(
            (dl1 - 6805.385).abs() < 1.0,
            "Planck18 flat LCDM d_L(1) expected ~6805.385 Mpc, got {dl1}"
        );
        let z_rec = planck18_redshift_from_cosmic_age(t1);
        assert!((z_rec - 1.0).abs() < 1e-4, "expected z=1.0, got {z_rec}");
    }

    #[test]
    fn sed_studios_share_planck18_luminosity_distance() {
        for z in [0.1, 0.5, 1.0, 2.0, 6.0] {
            let dl_ref = planck18_luminosity_distance_mpc(z);
            let dl_bagpipes = crate::bagpipes_toolkit::luminosity_distance_mpc(z);
            let dl_cigale = crate::cigale_toolkit::luminosity_distance_mpc(z);
            let dl_prospector = crate::prospector_toolkit::prospector_luminosity_distance_mpc(z);
            let dl_sed_fitter = crate::sed_fitter::luminosity_distance_mpc(z);
            let dl_mock_sps = crate::mock_sps::sps_luminosity_distance_mpc(z);
            let dl_nebular = crate::nebular_sed::luminosity_distance_mpc(z);
            let dl_gw_smbh = crate::gw_smbh::planck18_luminosity_distance_mpc(z);
            let dl_blazar = crate::blazar_neutrino::blazar_luminosity_distance_mpc(z);
            let dl_transients = crate::transients::transient_luminosity_distance_mpc(z);
            let dl_grb = crate::grb_afterglow::grb_luminosity_distance_mpc(z);

            for (name, val, tol) in [
                ("bagpipes", dl_bagpipes, 1e-6),
                ("cigale", dl_cigale, 1e-6),
                ("prospector", dl_prospector, 5e-4),
                ("sed_fitter", dl_sed_fitter, 1e-12),
                ("mock_sps", dl_mock_sps, 1e-12),
                ("nebular_sed", dl_nebular, 1e-12),
                ("gw_smbh", dl_gw_smbh, 1e-12),
                ("blazar_neutrino", dl_blazar, 1e-12),
                ("transients", dl_transients, 1e-12),
                ("grb_afterglow", dl_grb, 1e-12),
            ] {
                assert!(
                    (val - dl_ref).abs() / dl_ref < tol,
                    "{name} d_L({z})={val} != Planck18 {dl_ref}"
                );
            }
        }
    }

    #[test]
    fn cross_module_t_vir_c200c_rho_crit_and_l_edd_parity() {
        // 1. T_200c vs Bryan-Norman T_vir for 1e12 Msun halo at z=0 and z=2
        let t200_z0 = planck18_t200c_k(1.0e12, 0.0);
        let t200_z2 = planck18_t200c_k(1.0e12, 2.0);
        let tvir_bn_z0 = planck18_tvir_bryan_norman_k(1.0e12, 0.0);
        let tvir_bn_z2 = planck18_tvir_bryan_norman_k(1.0e12, 2.0);
        assert!(
            (t200_z0 - 7.263e5).abs() / 7.263e5 < 2e-3,
            "T_200c(1e12, z=0) expected ~7.263e5 K, got {t200_z0}"
        );
        assert!(
            (t200_z2 - 1.522e6).abs() / 1.522e6 < 2e-3,
            "T_200c(1e12, z=2) expected ~1.522e6 K, got {t200_z2}"
        );
        assert!(
            (tvir_bn_z0 - 5.826e5).abs() / 5.826e5 < 2e-3,
            "T_vir_BN(1e12, z=0) expected ~5.826e5 K, got {tvir_bn_z0}"
        );
        assert!(
            (tvir_bn_z2 - 1.446e6).abs() / 1.446e6 < 2e-3,
            "T_vir_BN(1e12, z=2) expected ~1.446e6 K, got {tvir_bn_z2}"
        );
        // E(z)^(2/3) scaling for T_200c
        let ez2 = FlatLcdmCosmology::PLANCK18.e_z(2.0);
        assert!(((t200_z2 / t200_z0) - ez2.powf(2.0 / 3.0)).abs() < 1e-10);

        // 2. Dutton & Maccio (2014) c200c parity across dm_halos & profiles
        for (m, z) in [(1.0e12, 0.0), (1.0e12, 2.0), (1.0e12, 3.0), (1.0e14, 2.0)] {
            let c_dm = crate::dm_halos::dutton_maccio14_c200c(m, z);
            let c_prof = crate::profiles::nfw_concentration_c200(m, z);
            assert!(
                (c_dm - c_prof).abs() < 1e-12,
                "c200c mismatch at M={m:.1e}, z={z}: dm_halos={c_dm} vs profiles={c_prof}"
            );
        }

        // 3. Planck18 rho_crit(0) parity across cosmology, dm_halos, profiles, galactic_dynamics
        let rc0 = planck18_rho_crit_msun_kpc3(0.0);
        assert!((rc0 - 125.929).abs() < 0.02, "rho_crit(0) = {rc0}");
        assert!((crate::dm_halos::rho_crit_dm_msun_kpc3(0.0) - rc0).abs() / rc0 < 1e-5);
        assert!((crate::profiles::rho_crit_msun_kpc3(0.0) - rc0).abs() / rc0 < 1e-5);
        assert!((crate::galactic_dynamics::RHO_CRIT_Z0_MSUN_KPC3 - rc0).abs() / rc0 < 1e-6);

        // 4. Exact pure-H Eddington luminosity parity across agn_smbh, xray_binary, transients
        assert!(
            (L_EDD_PER_MSUN_EXACT_CGS - 1.257_066e38).abs() / 1.257_066e38 < 1e-5,
            "L_Edd exact = {L_EDD_PER_MSUN_EXACT_CGS:.6e}"
        );
        assert_eq!(crate::agn_smbh::L_EDD_PER_MSUN_CGS, L_EDD_PER_MSUN_EXACT_CGS);
        assert_eq!(
            crate::xray_binary::BHXRB_L_EDD_PER_MSUN,
            L_EDD_PER_MSUN_EXACT_CGS
        );
        assert_eq!(
            crate::transients::TRANSIENT_L_EDD_PER_MSUN_CGS,
            L_EDD_PER_MSUN_EXACT_CGS
        );
    }

    #[test]
    fn closed_form_age_inverse_and_gl16_luminosity_distance_parity() {
        let cosmologies = [
            FlatLcdmCosmology::PLANCK18,
            FlatLcdmCosmology::CONCORDANCE_H70,
            FlatLcdmCosmology {
                h0_kms_mpc: 70.0,
                omega_m: 1.0,
                omega_l: 0.0,
            },
        ];

        for cosmo in cosmologies {
            for &z in &[0.0_f64, 0.05, 0.5, 1.0, 2.5, 6.0, 15.0] {
                // High-order Simpson quadrature in singularity-free variable v = u^{3/2}
                let v_max = (1.0 + z).powf(-1.5);
                let n = 4096usize; // even
                let dv = v_max / (n as f64);
                let f = |v: f64| 1.0 / (cosmo.omega_m + cosmo.omega_l * v * v).sqrt();
                let mut integral = f(0.0) + f(v_max);
                for i in 1..n {
                    let w = if i % 2 == 0 { 2.0 } else { 4.0 };
                    integral += w * f((i as f64) * dv);
                }
                integral *= dv / 3.0;
                let t_ref = (2.0 / 3.0) * cosmo.t_hubble_gyr() * integral;
                let t_got = cosmo.cosmic_age_gyr(z);
                let t_rel = (t_got - t_ref).abs() / t_ref.abs().max(1e-12);
                assert!(
                    t_rel <= 1e-12,
                    "cosmic_age_gyr mismatch at z={z} ({cosmo:?}): got={t_got} vs ref={t_ref} (rel={t_rel:.3e})"
                );

                // Exact inverse round-trip (no 0.05 Gyr skip)
                let z_back = cosmo.redshift_from_cosmic_age(t_got);
                let z_err = (z_back - z).abs() / z.abs().max(1.0);
                assert!(
                    z_err <= 1e-12,
                    "redshift_from_cosmic_age round-trip error at z={z} ({cosmo:?}): got={z_back} (err={z_err:.3e})"
                );
            }

            // 16-point Gauss-Legendre luminosity_distance_mpc vs 16384-point Simpson reference
            for &z in &[1.0e-5_f64, 0.01, 0.1, 0.5, 1.0, 2.0, 6.0, 15.0] {
                let n = 16384usize; // even
                let dz = z / (n as f64);
                let mut dc_ref = 1.0 / cosmo.e_z(0.0) + 1.0 / cosmo.e_z(z);
                for i in 1..n {
                    let w = if i % 2 == 0 { 2.0 } else { 4.0 };
                    dc_ref += w / cosmo.e_z((i as f64) * dz);
                }
                dc_ref *= dz / 3.0;
                let dl_ref = (1.0 + z) * (C_KMS / cosmo.h0_kms_mpc) * dc_ref;
                let dl_got = cosmo.luminosity_distance_mpc(z);
                let dl_rel = (dl_got - dl_ref).abs() / dl_ref.abs().max(1e-12);
                assert!(
                    dl_rel <= 1e-12,
                    "luminosity_distance_mpc GL16 mismatch at z={z} ({cosmo:?}): got={dl_got} vs ref={dl_ref} (rel={dl_rel:.3e})"
                );
            }
        }
    }

    #[test]
    fn batch24_hoisted_virial_and_inverse_age_exact_parity() {
        let cosmologies = [
            FlatLcdmCosmology::PLANCK18,
            FlatLcdmCosmology::CONCORDANCE_H70,
            FlatLcdmCosmology {
                h0_kms_mpc: 70.0,
                omega_m: 1.0,
                omega_l: 0.0,
            },
        ];
        for cosmo in cosmologies {
            for &z in &[0.0_f64, 0.25, 1.0, 3.0, 8.0] {
                let h = cosmo.h0_kms_mpc / 100.0;
                let ez_ref = cosmo.e_z(z);
                let rho_ref = RHO_CRIT_0_H2_MSUN_KPC3 * h * h * ez_ref * ez_ref;
                let rho_got = cosmo.rho_crit_msun_kpc3(z);
                assert!(
                    (rho_got - rho_ref).abs() / rho_ref < 1e-14,
                    "rho_crit mismatch at z={z}: {rho_got} vs {rho_ref}"
                );

                for &m in &[1.0e10_f64, 1.0e12, 1.0e15] {
                    let r200_ref = ((3.0 * m) / (4.0 * std::f64::consts::PI * 200.0 * rho_ref)).cbrt();
                    let r200_got = cosmo.r200c_kpc(m, z);
                    assert!(
                        (r200_got - r200_ref).abs() / r200_ref < 1e-14,
                        "r200c mismatch at M={m:.1e}, z={z}: {r200_got} vs {r200_ref}"
                    );

                    let delta_ref = cosmo.bryan_norman_delta_vir(z);
                    let rvir_ref = ((3.0 * m) / (4.0 * std::f64::consts::PI * delta_ref * rho_ref)).cbrt();
                    let rvir_got = cosmo.r_vir_bryan_norman_kpc(m, z);
                    assert!(
                        (rvir_got - rvir_ref).abs() / rvir_ref < 1e-14,
                        "r_vir_bn mismatch at M={m:.1e}, z={z}: {rvir_got} vs {rvir_ref}"
                    );
                }

                // Inverse age boundary & interior checks (no 0.05 Gyr skip)
                let t = cosmo.cosmic_age_gyr(z);
                let z_rec = cosmo.redshift_from_cosmic_age(t);
                assert!(
                    (z_rec - z).abs() <= 1e-12 * (1.0 + z),
                    "redshift_from_cosmic_age parity failed at z={z}: got {z_rec}"
                );
            }
            assert_eq!(cosmo.redshift_from_cosmic_age(100.0), 0.0);
            assert_eq!(cosmo.redshift_from_cosmic_age(0.01), 40.0);
        }
    }

    fn cosmic_age_reference(c: FlatLcdmCosmology, z: f64) -> f64 {
        let zp1 = 1.0 + z.max(0.0);
        let a_3_2 = 1.0 / (zp1 * zp1.sqrt());
        if c.omega_l > 0.0 && c.omega_m > 0.0 {
            let sqrt_ol = c.omega_l.sqrt();
            let arg = (c.omega_l / c.omega_m).sqrt() * a_3_2;
            (2.0 * c.t_hubble_gyr() / (3.0 * sqrt_ol)) * arg.asinh()
        } else if c.omega_m > 0.0 {
            (2.0 * c.t_hubble_gyr() / (3.0 * c.omega_m.sqrt())) * a_3_2
        } else {
            0.0
        }
    }

    fn luminosity_distance_reference(c: FlatLcdmCosmology, z: f64) -> f64 {
        let z_clamped = z.max(1.0e-5);
        let sqrt_zp1 = (1.0 + z_clamped).sqrt();
        let w_lo = 1.0 / sqrt_zp1;
        let one_minus_w_lo = z_clamped / (sqrt_zp1 * (sqrt_zp1 + 1.0));
        let w_half = 0.5 * one_minus_w_lo;
        let w_mid = 0.5 * (1.0 + w_lo);
        let mut sum = 0.0;
        for i in 0..8 {
            let dw = w_half * GL16_HALF_X[i];
            let wm = w_mid - dw;
            let wp = w_mid + dw;
            let wm2 = wm * wm;
            let wp2 = wp * wp;
            let sm = (c.omega_m + c.omega_l * wm2 * wm2 * wm2).sqrt();
            let sp = (c.omega_m + c.omega_l * wp2 * wp2 * wp2).sqrt();
            sum += GL16_HALF_W[i] * ((sm + sp) / (sm * sp));
        }
        let dc = 2.0 * w_half * sum;
        (1.0 + z_clamped) * (C_KMS / c.h0_kms_mpc) * dc
    }

    #[test]
    fn wave114b_cosmology_golden_parity() {
        let cosmologies = [
            FlatLcdmCosmology::PLANCK18,
            FlatLcdmCosmology::CONCORDANCE_H70,
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 1.0, omega_l: 0.0 },
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 0.0, omega_l: 1.0 },
            FlatLcdmCosmology { h0_kms_mpc: 55.5, omega_m: 0.05, omega_l: 0.95 },
        ];
        let zs: Vec<f64> = [-1.0_f64, 0.0, 1.0e-7, 1.0e-5, 0.01, 0.1, 0.5, 1.0, 2.0, 3.7, 6.0, 15.0, 40.0, 1.0e3]
            .into_iter()
            .chain((0..257).map(|i| i as f64 * 0.0371))
            .collect();
        let mut ages = vec![123.0; 3];
        let mut dls = Vec::new();
        for c in cosmologies {
            c.cosmic_ages_gyr_into(&zs, &mut ages);
            c.luminosity_distances_mpc_into(&zs, &mut dls);
            assert_eq!(ages.len(), zs.len());
            assert_eq!(dls.len(), zs.len());
            for (i, &z) in zs.iter().enumerate() {
                let age_ref = cosmic_age_reference(c, z);
                assert_eq!(c.cosmic_age_gyr(z).to_bits(), age_ref.to_bits(), "age z={z} {c:?}");
                assert_eq!(ages[i].to_bits(), age_ref.to_bits(), "batch age z={z} {c:?}");
                let dl_ref = luminosity_distance_reference(c, z);
                assert_eq!(c.luminosity_distance_mpc(z).to_bits(), dl_ref.to_bits(), "dl z={z} {c:?}");
                assert_eq!(dls[i].to_bits(), dl_ref.to_bits(), "batch dl z={z} {c:?}");
            }
        }
        // Empty input clears previous contents.
        FlatLcdmCosmology::PLANCK18.cosmic_ages_gyr_into(&[], &mut ages);
        FlatLcdmCosmology::PLANCK18.luminosity_distances_mpc_into(&[], &mut dls);
        assert!(ages.is_empty() && dls.is_empty());
    }

    #[test]
    fn r23_redshift_from_cosmic_age_sub_005_gyr_and_degenerate_guards() {
        // EdS at z=35 has t(35) = 0.04311 Gyr <= 0.05; must invert to 35.0, not clamp to 40.0.
        let eds = FlatLcdmCosmology {
            h0_kms_mpc: 70.0,
            omega_m: 1.0,
            omega_l: 0.0,
        };
        let t_eds_35 = eds.cosmic_age_gyr(35.0);
        assert!(t_eds_35 < 0.05, "expected EdS t(35) < 0.05 Gyr, got {t_eds_35}");
        let z_eds_35 = eds.redshift_from_cosmic_age(t_eds_35);
        assert!(
            (z_eds_35 - 35.0).abs() < 1e-10,
            "EdS z(t(35)) must be 35.0, got {z_eds_35}"
        );

        // High-H0 flat LCDM (h0=100, om=0.3, ol=0.7) at z=38 and z=40 has t <= 0.05 Gyr.
        let high_h0 = FlatLcdmCosmology {
            h0_kms_mpc: 100.0,
            omega_m: 0.3,
            omega_l: 0.7,
        };
        for z in [38.0_f64, 40.0] {
            let t = high_h0.cosmic_age_gyr(z);
            assert!(t < 0.05, "expected high-H0 t({z}) < 0.05 Gyr, got {t}");
            let z_rt = high_h0.redshift_from_cosmic_age(t);
            assert!(
                (z_rt - z).abs() < 1e-10,
                "high-H0 z(t({z})) must round-trip, got {z_rt}"
            );
        }
        assert_eq!(eds.redshift_from_cosmic_age(0.0), 40.0);
        assert_eq!(eds.redshift_from_cosmic_age(-0.1), 40.0);
        assert_eq!(eds.redshift_from_cosmic_age(f64::NAN), 0.0);

        // Degenerate cosmologies (om=0, ol=0 or negative) must never produce NaN or Inf.
        for deg in [
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 0.0, omega_l: 0.0 },
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: -0.3, omega_l: -0.7 },
            FlatLcdmCosmology { h0_kms_mpc: 0.0, omega_m: 0.3, omega_l: 0.7 },
        ] {
            for z in [0.0, 1.0, 5.0] {
                assert!(deg.e_z(z).is_finite());
                assert!(deg.luminosity_distance_mpc(z).is_finite());
                assert!(deg.bryan_norman_delta_vir(z).is_finite());
                assert!(deg.r_vir_bryan_norman_kpc(1e12, z).is_finite());
                assert!(deg.r200c_kpc(1e12, z).is_finite());
                assert!(deg.t200c_k(1e12, z).is_finite());
                assert!(deg.t_vir_bryan_norman_k(1e12, z).is_finite());
            }
            assert!(deg.redshift_from_cosmic_age(1.0).is_finite());
        }
    }
}
