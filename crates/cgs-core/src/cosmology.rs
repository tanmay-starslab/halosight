//! Shared Flat Lambda-CDM Cosmology Definitions (`cgs-core`).
//!
//! Centralizes the canonical Planck 2018 (Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing)
//! flat $\Lambda$CDM cosmology used across SED/SPS studios (`sed_fitter`, `prospector_toolkit`,
//! `bagpipes_toolkit`, `cigale_toolkit`, `mock_sps`, `nebular_sed`, `skirt_toolkit`) so that
//! luminosity distances $d_L(z)$ and cosmic ages $t(z)$ agree across all forward models.
//!
//! Distance, Hubble, and lookback-time definitions follow Hogg (1999, arXiv:astro-ph/9905116).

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

    /// WMAP 9-year flat $\Lambda$CDM cosmology ($H_0 = 69.32$, $\Omega_m = 0.2865$, $\Omega_\Lambda = 0.7135$;
    /// Hinshaw et al. 2013, ApJS 208, 19).
    pub const WMAP9: Self = Self {
        h0_kms_mpc: 69.32,
        omega_m: 0.2865,
        omega_l: 0.7135,
    };

    /// IllustrisTNG / Planck 2015 flat $\Lambda$CDM cosmology ($H_0 = 67.74$, $\Omega_m = 0.3089$, $\Omega_\Lambda = 0.6911$;
    /// Planck Collaboration XIII 2016; Nelson et al. 2019, ComAC 6, 2).
    pub const TNG_PLANCK15: Self = Self {
        h0_kms_mpc: 67.74,
        omega_m: 0.3089,
        omega_l: 0.6911,
    };

    /// FIRE-2 flat $\Lambda$CDM cosmology ($H_0 = 70.2$, $\Omega_m = 0.272$, $\Omega_\Lambda = 0.728$;
    /// Hopkins et al. 2018, MNRAS 480, 800).
    pub const FIRE2: Self = Self {
        h0_kms_mpc: 70.2,
        omega_m: 0.272,
        omega_l: 0.728,
    };

    /// SIMBA flat $\Lambda$CDM cosmology ($H_0 = 68.0$, $\Omega_m = 0.30$, $\Omega_\Lambda = 0.70$;
    /// Davé et al. 2019, MNRAS 486, 2827).
    pub const SIMBA: Self = Self {
        h0_kms_mpc: 68.0,
        omega_m: 0.30,
        omega_l: 0.70,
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

    /// Hubble time $t_H = 1/H_0$ in Gyr (Hogg 1999, Eq. 3).
    /// Returns `0.0` for non-finite, non-positive, or overflow-inducing $H_0$.
    #[inline]
    pub fn t_hubble_gyr(self) -> f64 {
        if !self.h0_kms_mpc.is_finite() || self.h0_kms_mpc <= 0.0 {
            return 0.0;
        }
        let val = HUBBLE_TIME_UNIT_GYR_KMS_MPC / self.h0_kms_mpc;
        if val.is_finite() { val } else { 0.0 }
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

    /// Hubble parameter $H(z) = H_0 E(z)$ in $\mathrm{km\,s^{-1}\,Mpc^{-1}}$ ($E(z)$ from Hogg 1999, Eq. 14).
    /// Returns `0.0` for non-finite/overflowing results or non-positive $H_0$.
    #[inline]
    pub fn hubble_kms_mpc(self, z: f64) -> f64 {
        if !self.h0_kms_mpc.is_finite() || self.h0_kms_mpc <= 0.0 || !z.is_finite() {
            return 0.0;
        }
        let val = self.h0_kms_mpc * self.e_z(z);
        if val.is_finite() { val } else { 0.0 }
    }

    /// Differential absorption path length $dX/dz = (1+z)^2 / E(z)$ (Bahcall & Peebles 1969).
    /// Returns `0.0` for non-finite/overflowing results or degenerate cosmologies with $E(z) \le 0$.
    #[inline]
    pub fn dx_dz(self, z: f64) -> f64 {
        if !z.is_finite() {
            return 0.0;
        }
        let ez = self.e_z(z);
        if !ez.is_finite() || ez <= 0.0 {
            return 0.0;
        }
        let zp1 = 1.0 + z.max(0.0);
        let val = (zp1 * zp1) / ez;
        if val.is_finite() { val } else { 0.0 }
    }

    /// Dimensionless line-of-sight comoving distance $\int_0^z dz' / E(z')$ via 16-point
    /// Gauss-Legendre quadrature in the bounded variable $w = (1 + z')^{-1/2} \in [(1+z)^{-1/2}, 1]$.
    #[inline]
    fn comoving_dimensionless_gl16(self, z_pos: f64) -> f64 {
        let sqrt_zp1 = (1.0 + z_pos).sqrt();
        let w_lo = 1.0 / sqrt_zp1;
        // Cancellation-free 1 - (1 + z)^(-1/2) = z / (sqrt(1+z) * (sqrt(1+z) + 1));
        // for z > 1e100, w_lo < 1e-50 so `1.0 - w_lo` has zero cancellation and avoids
        // `sqrt_zp1 * (sqrt_zp1 + 1.0)` overflowing to +Inf at extreme z (e.g. f64::MAX).
        let one_minus_w_lo = if z_pos > 1.0e100 {
            1.0 - w_lo
        } else {
            z_pos / (sqrt_zp1 * (sqrt_zp1 + 1.0))
        };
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
            if !rad_m.is_finite() || !rad_p.is_finite() || rad_m <= 0.0 || rad_p <= 0.0 {
                return 0.0;
            }
            let sm = rad_m.sqrt();
            let sp = rad_p.sqrt();
            // 1/sm + 1/sp = (sm + sp) / (sm * sp): halves the divisions in the inner loop
            sum += GL16_HALF_W[i] * ((sm + sp) / (sm * sp));
        }
        2.0 * w_half * sum
    }

    /// Line-of-sight / transverse comoving distance $D_C(z) = (c/H_0) \int_0^z dz'/E(z')$ in Mpc
    /// (Hogg 1999, Eq. 15; flat geometry has $D_M = D_C$).
    /// Returns `0.0` for `z <= 0.0` or non-finite/degenerate/overflowing inputs.
    pub fn comoving_distance_mpc(self, z: f64) -> f64 {
        if !z.is_finite()
            || z <= 0.0
            || !self.h0_kms_mpc.is_finite()
            || self.h0_kms_mpc <= 0.0
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
        {
            return 0.0;
        }
        let hubble_distance_mpc = C_KMS / self.h0_kms_mpc;
        if !hubble_distance_mpc.is_finite() {
            return 0.0;
        }
        let dc = hubble_distance_mpc * self.comoving_dimensionless_gl16(z);
        if dc.is_finite() { dc } else { 0.0 }
    }

    /// Angular diameter distance $D_A(z) = D_C(z) / (1 + z)$ in Mpc (Hogg 1999, Eq. 18).
    /// Returns `0.0` for `z <= 0.0` or non-finite/degenerate inputs.
    #[inline]
    pub fn angular_diameter_distance_mpc(self, z: f64) -> f64 {
        if !z.is_finite() || z <= 0.0 {
            return 0.0;
        }
        let da = self.comoving_distance_mpc(z) / (1.0 + z);
        if da.is_finite() { da } else { 0.0 }
    }

    /// Luminosity distance $d_L(z) = (1+z) D_C(z)$ in Mpc (Etherington 1933; Hogg 1999, Eq. 21)
    /// via 16-point Gauss-Legendre quadrature in the bounded variable
    /// $w = (1 + z')^{-1/2} \in [(1+z)^{-1/2}, 1]$:
    /// $\int_0^z \frac{dz'}{\sqrt{\Omega_m (1+z')^3 + \Omega_\Lambda}} = \int_{(1+z)^{-1/2}}^1 \frac{2\,dw}{\sqrt{\Omega_m + \Omega_\Lambda w^6}}$.
    ///
    /// Note: intentionally floors `z` at `1.0e-5` so downstream flux / distance-modulus callers
    /// do not hit a $d_L = 0$ singularity at $z \le 0$. Etherington duality
    /// $d_L(z) = (1+z) D_C(z) = (1+z)^2 D_A(z)$ holds for all finite $z \ge 10^{-5}$
    /// where $(1+z) D_C(z)$ does not overflow `f64`.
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
        let dc = self.comoving_dimensionless_gl16(z_clamped);
        let dl = (1.0 + z_clamped) * hubble_distance_mpc * dc;
        if dl.is_finite() { dl } else { 0.0 }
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

    /// Lookback time $t_{\mathrm{lb}}(z) = t(0) - t(z)$ in Gyr (Hogg 1999, Eq. 30).
    ///
    /// For $0 < z < 10^{-4}$, uses exact cancellation-free algebraic / hyperbolic identities
    /// (zero approximation) to avoid losing precision in $t(0) - t(z)$:
    /// - flat $\Lambda$CDM: $\operatorname{asinh}(u) - \operatorname{asinh}(v) = \operatorname{asinh}\!\left(\frac{u^2 - v^2}{u\sqrt{1+v^2} + v\sqrt{1+u^2}}\right)$
    ///   with $u = \sqrt{\Omega_\Lambda / \Omega_m}$, $v = u (1+z)^{-3/2}$, and
    ///   $u^2 - v^2 = (\Omega_\Lambda / \Omega_m)\,z(3 + 3z + z^2)/(1+z)^3$;
    /// - Einstein-de Sitter ($\Omega_\Lambda \le 0$): $1 - (1+z)^{-3/2} = \frac{z(3 + 3z + z^2)}{(1+z)^{3/2}((1+z)^{3/2}+1)}$.
    ///
    /// Returns `0.0` for `z <= 0.0` or non-finite/degenerate/overflowing inputs.
    #[inline]
    pub fn lookback_time_gyr(self, z: f64) -> f64 {
        if !z.is_finite() || z <= 0.0 {
            return 0.0;
        }
        let kernel = self.cosmic_age_kernel();
        let val = if z < 1.0e-4 {
            let zp1 = 1.0 + z;
            let zp1_3_2 = zp1 * zp1.sqrt();
            let z_poly = z * (3.0 + z * (3.0 + z));
            match kernel {
                CosmicAgeKernel::Lcdm {
                    prefactor,
                    sqrt_ol_over_om,
                } => {
                    let zp1_3 = zp1 * zp1 * zp1;
                    let arg = if self.omega_l >= self.omega_m {
                        // Rescale numerator and denominator by 1 / u^2 = omega_m / omega_l so
                        // vacuum-dominated cosmologies (e.g. omega_m = 1e-308, omega_l = 1.0)
                        // never overflow the denominator to +Inf.
                        let inv_u2 = self.omega_m / self.omega_l;
                        let num = z_poly / zp1_3;
                        let denom =
                            (inv_u2 + 1.0 / zp1_3).sqrt() + (inv_u2 + 1.0).sqrt() / zp1_3_2;
                        num / denom
                    } else {
                        let u = sqrt_ol_over_om;
                        let u2 = self.omega_l / self.omega_m;
                        let v = u / zp1_3_2;
                        let v2 = v * v;
                        let diff_sq = u2 * z_poly / zp1_3;
                        let denom = u * (1.0 + v2).sqrt() + v * (1.0 + u2).sqrt();
                        diff_sq / denom
                    };
                    prefactor * arg.asinh()
                }
                CosmicAgeKernel::EinsteinDeSitter { prefactor } => {
                    prefactor * (z_poly / (zp1_3_2 * (zp1_3_2 + 1.0)))
                }
                CosmicAgeKernel::Empty => 0.0,
            }
        } else {
            kernel.eval(0.0) - kernel.eval(z)
        };
        if val.is_finite() { val.max(0.0) } else { 0.0 }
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
        if !self.h0_kms_mpc.is_finite() || self.h0_kms_mpc <= 0.0 {
            return 0.0;
        }
        let h = self.h0_kms_mpc * 0.01;
        let val = RHO_CRIT_0_H2_MSUN_KPC3 * h * h * self.e_z_sq(z);
        if val.is_finite() { val } else { 0.0 }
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
        let r = (THREE_OVER_800PI * m / rho_c).cbrt();
        if r.is_finite() { r } else { 0.0 }
    }

    /// Bryan & Norman (1998, ApJ 495, 80, Eq. 6) spherical-collapse virial overdensity
    /// $\Delta_{\mathrm{vir}}(z) = 18\pi^2 + 82 x - 39 x^2$ with $x = \Omega_m(z) - 1$.
    #[inline]
    pub fn bryan_norman_delta_vir(self, z: f64) -> f64 {
        const EIGHTEEN_PI2: f64 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
        if !z.is_finite()
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
            || self.omega_m < 0.0
            || self.omega_l < 0.0
        {
            return EIGHTEEN_PI2;
        }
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
        if !m_vir_msun.is_finite()
            || !z.is_finite()
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
            || self.omega_m < 0.0
            || self.omega_l < 0.0
        {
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
        let r = (THREE_OVER_4PI * m / denom).cbrt();
        if r.is_finite() { r } else { 0.0 }
    }

    /// Virial temperature $T_{200c} = \frac{\mu m_p G M_{200c}}{2 k_B R_{200c}}$ in K
    /// ($\Delta = 200\,\rho_{\mathrm{crit}}(z)$, $\mu = 0.59$).
    #[inline]
    pub fn t200c_k(self, m200c_msun: f64, z: f64) -> f64 {
        if !m200c_msun.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m = m200c_msun.max(1.0);
        let r200_raw = self.r200c_kpc(m, z);
        if !r200_raw.is_finite() || r200_raw <= 0.0 {
            return 0.0;
        }
        let r200 = r200_raw.max(1.0e-6);
        let v200_sq = (G_KPC_KMS2_MSUN * m) / r200;
        let t = MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * v200_sq;
        if t.is_finite() { t } else { 0.0 }
    }

    /// Bryan & Norman (1998) virial temperature
    /// $T_{\mathrm{vir}} = \frac{\mu m_p G M_{\mathrm{vir}}}{2 k_B R_{\mathrm{vir}}}$ in K
    /// ($\Delta = \Delta_{\mathrm{vir}}(z)\,\rho_{\mathrm{crit}}(z)$, $\mu = 0.59$).
    #[inline]
    pub fn t_vir_bryan_norman_k(self, m_vir_msun: f64, z: f64) -> f64 {
        if !m_vir_msun.is_finite()
            || !z.is_finite()
            || !self.omega_m.is_finite()
            || !self.omega_l.is_finite()
            || self.omega_m < 0.0
            || self.omega_l < 0.0
        {
            return 0.0;
        }
        let m = m_vir_msun.max(1.0);
        let rvir_raw = self.r_vir_bryan_norman_kpc(m, z);
        if !rvir_raw.is_finite() || rvir_raw <= 0.0 {
            return 0.0;
        }
        let rvir = rvir_raw.max(1.0e-6);
        let vvir_sq = (G_KPC_KMS2_MSUN * m) / rvir;
        let t = MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * vvir_sq;
        if t.is_finite() { t } else { 0.0 }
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
    if !v_kms.is_finite() {
        return 0.0;
    }
    let t = MU_IONIZED_PRIMORDIAL * MP_OVER_2KB_K_PER_KMS2 * v_kms * v_kms;
    if t.is_finite() { t } else { 0.0 }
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
                assert!(deg.hubble_kms_mpc(z).is_finite());
                assert!(deg.comoving_distance_mpc(z).is_finite());
                assert!(deg.angular_diameter_distance_mpc(z).is_finite());
                assert!(deg.luminosity_distance_mpc(z).is_finite());
                assert!(deg.lookback_time_gyr(z).is_finite());
                assert!(deg.dx_dz(z).is_finite());
                assert!(deg.bryan_norman_delta_vir(z).is_finite());
                assert!(deg.r_vir_bryan_norman_kpc(1e12, z).is_finite());
                assert!(deg.r200c_kpc(1e12, z).is_finite());
                assert!(deg.t200c_k(1e12, z).is_finite());
                assert!(deg.t_vir_bryan_norman_k(1e12, z).is_finite());
            }
            assert!(deg.redshift_from_cosmic_age(1.0).is_finite());
        }
    }

    #[test]
    fn wave160a_astropy_cosmology_golden_parity_z0_to_z15() {
        // Golden reference values generated with `astropy.cosmology.FlatLambdaCDM(H0=..., Om0=..., Tcmb0=0.0)`
        // (astropy 6.1.3) for (z, H(z) [km/s/Mpc], D_C(z) [Mpc], D_A(z) [Mpc], D_L(z) [Mpc],
        // t_lb(z) [Gyr], rho_crit(z) [Msun/kpc^3], dX/dz, X(z)).
        type GoldenRow = (f64, f64, f64, f64, f64, f64, f64, f64, f64);

        const ASTROPY_PLANCK18: &[GoldenRow] = &[
            (0.0, 6.736000000000e+01, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 1.259286255352e+02, 1.000000000000e+00, 0.000000000000e+00),
            (0.01, 6.768101062683e+01, 4.440055954682e+01, 4.396095004635e+01, 4.484456514229e+01, 1.440965397356e-01, 1.271317356981e+02, 1.015261671828e+00, 1.007632348388e-02),
            (0.1, 7.078777438333e+01, 4.343590836345e+02, 3.948718942132e+02, 4.777949919980e+02, 1.350781864759e+00, 1.390710783891e+02, 1.151407862587e+00, 1.075957012917e-01),
            (0.5, 8.907930235380e+01, 1.952345897901e+03, 1.301563931934e+03, 2.928518846852e+03, 5.212561423709e+00, 2.202287026594e+02, 1.701405332049e+00, 6.817553628060e-01),
            (1.0, 1.206308337207e+02, 3.402692537398e+03, 1.701346268699e+03, 6.805385074797e+03, 7.954106828322e+00, 4.038656949539e+02, 2.233591459906e+00, 1.672138265707e+00),
            (2.0, 2.042885657762e+02, 5.313909618676e+03, 1.771303206225e+03, 1.594172885603e+04, 1.052692442803e+01, 1.158266311947e+03, 2.967566969285e+00, 4.298102329373e+00),
            (3.0, 3.076803952114e+02, 6.508079650734e+03, 1.627019912684e+03, 2.603231860294e+04, 1.165844950101e+01, 2.627362250303e+03, 3.502855615027e+00, 7.543507409129e+00),
            (6.0, 7.027188134161e+02, 8.426349246775e+03, 1.203764178111e+03, 5.898444472742e+04, 1.287114422308e+01, 1.370513973142e+04, 4.696956929265e+00, 1.994351712115e+01),
            (10.0, 1.381042640178e+03, 9.636145439884e+03, 8.760132218076e+02, 1.059975998387e+05, 1.332846138898e+01, 5.293397181509e+04, 5.901743916428e+00, 4.123567923027e+01),
            (15.0, 2.421358711433e+03, 1.045230151321e+04, 6.532688445758e+02, 1.672368242114e+05, 1.353146403038e+01, 1.627191142355e+05, 7.121687471822e+00, 7.389055225695e+01),
        ];

        const ASTROPY_WMAP9: &[GoldenRow] = &[
            (0.0, 6.932000000000e+01, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 1.333636319527e+02, 1.000000000000e+00, 0.000000000000e+00),
            (0.01, 6.962024144844e+01, 4.315446750071e+01, 4.272719554526e+01, 4.358601217572e+01, 1.400524514764e-01, 1.345213931822e+02, 1.015700757837e+00, 1.007850712461e-02),
            (0.1, 7.253242475807e+01, 4.229861525117e+02, 3.845328659197e+02, 4.652847677628e+02, 1.315368717838e+00, 1.460107052162e+02, 1.156409706139e+00, 1.078346976403e-01),
            (0.5, 8.986068736828e+01, 1.916161406910e+03, 1.277440937940e+03, 2.874242110365e+03, 5.112490390698e+00, 2.241092482695e+02, 1.735686700913e+00, 6.895099429539e-01),
            (1.0, 1.201757718644e+02, 3.363392514154e+03, 1.681696257077e+03, 6.726785028307e+03, 7.847325252812e+00, 4.008243958339e+02, 2.307287032139e+00, 1.707126919776e+00),
            (2.0, 2.014935781051e+02, 5.292647870858e+03, 1.764215956953e+03, 1.587794361257e+04, 1.044355363309e+01, 1.126789326369e+03, 3.096277339790e+00, 4.436803631021e+00),
            (3.0, 3.025522204328e+02, 6.505415742965e+03, 1.626353935741e+03, 2.602166297186e+04, 1.159261792374e+01, 2.540510506883e+03, 3.665879557630e+00, 7.829140871592e+00),
            (6.0, 6.896660700217e+02, 8.458503649992e+03, 1.208357664285e+03, 5.920952554995e+04, 1.282721549458e+01, 1.320073238158e+04, 4.925108175748e+00, 2.082378138975e+01),
            (10.0, 1.354926741048e+03, 9.691445768074e+03, 8.810405243704e+02, 1.066059034488e+05, 1.329327620806e+01, 5.095090876938e+04, 6.190533957216e+00, 4.315525643267e+01),
            (15.0, 2.375378538712e+03, 1.052337173044e+04, 6.577107331524e+02, 1.683739476870e+05, 1.350020078291e+01, 1.565979105024e+05, 7.470775588309e+00, 7.740978979753e+01),
        ];

        const ASTROPY_TNG_PLANCK15: &[GoldenRow] = &[
            (0.0, 6.774000000000e+01, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 1.273534430721e+02, 1.000000000000e+00, 0.000000000000e+00),
            (0.01, 6.805628410598e+01, 4.415360492341e+01, 4.371644051822e+01, 4.459514097264e+01, 1.432950675510e-01, 1.285454686121e+02, 1.015359197284e+00, 1.007680857403e-02),
            (0.1, 7.111880298767e+01, 4.321283550123e+02, 3.928439591021e+02, 4.753411905136e+02, 1.343834435190e+00, 1.403748104771e+02, 1.152513773526e+00, 1.076486306837e-01),
            (0.5, 8.919167882653e+01, 1.945651591712e+03, 1.297101061141e+03, 2.918477387568e+03, 5.193918815884e+00, 2.207847046640e+02, 1.708847753572e+00, 6.834502810523e-01),
            (1.0, 1.204610727309e+02, 3.396210970841e+03, 1.698105485420e+03, 6.792421941681e+03, 7.935690773050e+00, 4.027297930270e+02, 2.249357355511e+00, 1.679692870040e+00),
            (2.0, 2.035741973302e+02, 5.312378251382e+03, 1.770792750461e+03, 1.593713475415e+04, 1.051499078635e+01, 1.150179885762e+03, 2.994780320863e+00, 4.327676220242e+00),
            (3.0, 3.064117647730e+02, 6.511156066472e+03, 1.627789016618e+03, 2.604462426589e+04, 1.165086490936e+01, 2.605740592666e+03, 3.537200997497e+00, 7.604080129693e+00),
            (6.0, 6.995407175804e+02, 8.437837747891e+03, 1.205405392556e+03, 5.906486423523e+04, 1.286885545896e+01, 1.358145511230e+04, 4.744913221750e+00, 2.012916478431e+01),
            (10.0, 1.374699811545e+03, 9.653180827465e+03, 8.775618934059e+02, 1.061849891021e+05, 1.332826821715e+01, 5.244885993450e+04, 5.962421709209e+00, 4.163972702312e+01),
            (15.0, 2.410197862632e+03, 1.047311047981e+04, 6.545694049880e+02, 1.675697676769e+05, 1.353220935713e+01, 1.612225181667e+05, 7.195027540628e+00, 7.463068496947e+01),
        ];

        const ASTROPY_FIRE2: &[GoldenRow] = &[
            (0.0, 7.020000000000e+01, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 1.367711600533e+02, 1.000000000000e+00, 0.000000000000e+00),
            (0.01, 7.048869607881e+01, 4.261813589272e+01, 4.219617415121e+01, 4.304431725165e+01, 1.383118290334e-01, 1.378984104477e+02, 1.015922041173e+00, 1.007960724297e-02),
            (0.1, 7.329202751514e+01, 4.181383450841e+02, 3.801257682583e+02, 4.599521795926e+02, 1.300270703578e+00, 1.490849411352e+02, 1.158952793091e+00, 1.079558235273e-01),
            (0.5, 9.006416512687e+01, 1.901888069204e+03, 1.267925379469e+03, 2.852832103806e+03, 5.072625950495e+00, 2.251253294477e+02, 1.753749671443e+00, 6.935424392097e-01),
            (1.0, 1.196287095977e+02, 3.351019473129e+03, 1.675509736564e+03, 6.702038946258e+03, 7.810603218746e+00, 3.971834487947e+02, 2.347262634065e+00, 1.725766353753e+00),
            (2.0, 1.994470829067e+02, 5.295231863669e+03, 1.765077287890e+03, 1.588569559101e+04, 1.042646306857e+01, 1.104016803950e+03, 3.167757536446e+00, 4.512565041992e+00),
            (3.0, 2.989564072570e+02, 6.521628049800e+03, 1.630407012450e+03, 2.608651219920e+04, 1.158839142379e+01, 2.480481758726e+03, 3.757069501556e+00, 7.986858529446e+00),
            (6.0, 6.807011333618e+02, 8.499562738574e+03, 1.214223248368e+03, 5.949693917002e+04, 1.283863135189e+01, 1.285977155285e+04, 5.053319043281e+00, 2.131518956210e+01),
            (10.0, 1.337047415165e+03, 9.748890060550e+03, 8.862627327772e+02, 1.072377906660e+05, 1.331088231015e+01, 4.961510602092e+04, 6.352953458236e+00, 4.423102812571e+01),
            (15.0, 2.343923231166e+03, 1.059196360562e+04, 6.619977253511e+02, 1.694714176899e+05, 1.352057931450e+01, 1.524779600738e+05, 7.667145306231e+00, 7.938534268917e+01),
        ];

        const ASTROPY_SIMBA: &[GoldenRow] = &[
            (0.0, 6.800000000000e+01, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 0.000000000000e+00, 1.283329364385e+02, 1.000000000000e+00, 0.000000000000e+00),
            (0.01, 6.830837098921e+01, 4.398771774949e+01, 4.355219579158e+01, 4.442759492699e+01, 1.427566854157e-01, 1.294995213306e+02, 1.015494865350e+00, 1.007748330762e-02),
            (0.1, 7.129630565464e+01, 4.307619725579e+02, 3.916017932345e+02, 4.738381698137e+02, 1.339571015120e+00, 1.410763970268e+02, 1.154056991376e+00, 1.077224070144e-01),
            (0.5, 8.898651583246e+01, 1.944173201696e+03, 1.296115467797e+03, 2.916259802544e+03, 5.188891986055e+00, 2.197701536509e+02, 1.719361619777e+00, 6.858338507339e-01),
            (1.0, 1.197263546593e+02, 3.401000241355e+03, 1.700500120677e+03, 6.802000482709e+03, 7.942258680190e+00, 3.978321029593e+02, 2.271847336988e+00, 1.690403747035e+00),
            (2.0, 2.017205988490e+02, 5.332210958951e+03, 1.777403652984e+03, 1.599663287685e+04, 1.054154385426e+01, 1.129329840659e+03, 3.033899381085e+00, 4.369954210752e+00),
            (3.0, 3.033440291155e+02, 6.542617360894e+03, 1.635654340224e+03, 2.617046944358e+04, 1.168841136664e+01, 2.553825435126e+03, 3.586686717298e+00, 7.690981343642e+00),
            (6.0, 6.921317793600e+02, 8.489476499664e+03, 1.212782357095e+03, 5.942633549765e+04, 1.291912485218e+01, 1.329529221503e+04, 4.814112137838e+00, 2.039646337778e+01),
            (10.0, 1.360000000000e+03, 9.717904027177e+03, 8.834458206524e+02, 1.068969442989e+05, 1.338348190623e+01, 5.133317457539e+04, 6.050000000000e+00, 4.222222222222e+01),
            (15.0, 2.384367421351e+03, 1.054670764659e+04, 6.591692279122e+02, 1.687473223455e+05, 1.358963011425e+01, 1.577853453511e+05, 7.300888212160e+00, 7.569828174350e+01),
        ];

        let suites: &[(&str, FlatLcdmCosmology, &[GoldenRow])] = &[
            ("Planck18", FlatLcdmCosmology::PLANCK18, ASTROPY_PLANCK18),
            ("WMAP9", FlatLcdmCosmology::WMAP9, ASTROPY_WMAP9),
            ("TNG_PLANCK15", FlatLcdmCosmology::TNG_PLANCK15, ASTROPY_TNG_PLANCK15),
            ("FIRE2", FlatLcdmCosmology::FIRE2, ASTROPY_FIRE2),
            ("SIMBA", FlatLcdmCosmology::SIMBA, ASTROPY_SIMBA),
        ];

        let assert_rel = |preset: &str, qty: &str, z: f64, got: f64, expected: f64, tol: f64| {
            let rel = (got - expected).abs() / expected.abs().max(1.0e-30);
            assert!(
                rel < tol,
                "{preset} {qty}(z={z}) drifted vs astropy: got={got:.12e}, expected={expected:.12e} (rel={rel:.3e} >= {tol:.1e})"
            );
        };

        for &(name, cosmo, table) in suites {
            // Verify flatness invariant on every preset.
            assert!(
                (cosmo.omega_m + cosmo.omega_l - 1.0).abs() < 1e-15,
                "{name} must be flat"
            );
            assert_eq!(cosmo.comoving_distance_mpc(-0.5), 0.0);
            assert_eq!(cosmo.angular_diameter_distance_mpc(-0.5), 0.0);
            assert_eq!(cosmo.lookback_time_gyr(-0.5), 0.0);

            for &(z, h_ref, dc_ref, da_ref, dl_ref, tlb_ref, rho_ref, dxdz_ref, x_ref) in table {
                assert_rel(name, "H(z)", z, cosmo.hubble_kms_mpc(z), h_ref, 1e-10);
                assert_rel(name, "rho_crit(z)", z, cosmo.rho_crit_msun_kpc3(z), rho_ref, 1e-8);
                assert_rel(name, "dX/dz", z, cosmo.dx_dz(z), dxdz_ref, 1e-10);

                if z == 0.0 {
                    assert_eq!(cosmo.comoving_distance_mpc(z), 0.0);
                    assert_eq!(cosmo.angular_diameter_distance_mpc(z), 0.0);
                    assert_eq!(cosmo.lookback_time_gyr(z), 0.0);
                    assert_eq!(crate::raycast::absorption_path_length_dx(cosmo, 0.0, z), 0.0);
                } else {
                    let dc = cosmo.comoving_distance_mpc(z);
                    let da = cosmo.angular_diameter_distance_mpc(z);
                    let dl = cosmo.luminosity_distance_mpc(z);
                    let tlb = cosmo.lookback_time_gyr(z);
                    let x = crate::raycast::absorption_path_length_dx(cosmo, 0.0, z);

                    assert_rel(name, "D_C(z)", z, dc, dc_ref, 1e-10);
                    assert_rel(name, "D_A(z)", z, da, da_ref, 1e-10);
                    assert_rel(name, "D_L(z)", z, dl, dl_ref, 1e-10);
                    assert_rel(name, "t_lb(z)", z, tlb, tlb_ref, 1e-10);
                    assert_rel(name, "X(z)", z, x, x_ref, 1e-7);

                    // Etherington distance-duality identity: D_L = (1+z) D_C = (1+z)^2 D_A.
                    assert_rel(name, "D_L/(1+z)-D_C", z, dl / (1.0 + z), dc, 1e-13);
                    assert_rel(name, "D_L/(1+z)^2-D_A", z, dl / ((1.0 + z) * (1.0 + z)), da, 1e-13);
                }
            }
        }
    }

    #[test]
    fn r6_t1w5_redshift_edge_cases_and_extreme_bounds() {
        let planck = FlatLcdmCosmology::PLANCK18;
        let eds = FlatLcdmCosmology {
            h0_kms_mpc: 70.0,
            omega_m: 1.0,
            omega_l: 0.0,
        };
        let tng = FlatLcdmCosmology::TNG_PLANCK15;

        // 1. z = 0 and -0.0 invariants across all functions (Hogg 1999; Planck Collaboration VI 2020).
        for c in [planck, eds, tng] {
            for z0 in [0.0_f64, -0.0_f64] {
                assert_eq!(c.e_z_sq(z0), c.omega_m + c.omega_l);
                assert!((c.e_z(z0) - 1.0).abs() < 1e-15);
                assert!((c.hubble_kms_mpc(z0) - c.h0_kms_mpc).abs() < 1e-14);
                assert!((c.dx_dz(z0) - 1.0).abs() < 1e-15);
                assert_eq!(c.comoving_distance_mpc(z0), 0.0);
                assert_eq!(c.angular_diameter_distance_mpc(z0), 0.0);
                assert_eq!(c.lookback_time_gyr(z0), 0.0);
                // Intentional z >= 1e-5 floor on luminosity_distance_mpc prevents d_L = 0 singularities.
                assert_eq!(
                    c.luminosity_distance_mpc(z0).to_bits(),
                    c.luminosity_distance_mpc(1.0e-5).to_bits()
                );
                assert!(c.cosmic_age_gyr(z0) > 0.0 && c.cosmic_age_gyr(z0).is_finite());
            }
        }

        // 2. Tiny positive z: exact Hubble-law asymptotics (Hogg 1999, Eqs. 14-15, 18, 30)
        //    with zero catastrophic cancellation in lookback_time_gyr and comoving_distance_mpc.
        for c in [planck, eds, tng] {
            let dh = C_KMS / c.h0_kms_mpc;
            let th = c.t_hubble_gyr();
            for &z in &[1.0e-300_f64, 1.0e-16, 1.0e-12, 1.0e-8, 1.0e-6, 1.0e-5, 9.9999e-5] {
                let dc = c.comoving_distance_mpc(z);
                let da = c.angular_diameter_distance_mpc(z);
                let tlb = c.lookback_time_gyr(z);
                let dc_asymp = dh * z;
                let tlb_asymp = th * z;
                let tol = (10.0 * z).max(1.0e-12);
                assert!(
                    (dc - dc_asymp).abs() / dc_asymp < tol,
                    "D_C low-z Hubble law failed at z={z:e} ({c:?}): got={dc:e}, exp={dc_asymp:e}"
                );
                assert!(
                    (da - dc / (1.0 + z)).abs() / da.max(1e-308) < 1.0e-14,
                    "D_A != D_C/(1+z) at z={z:e} ({c:?})"
                );
                assert!(
                    (tlb - tlb_asymp).abs() / tlb_asymp < tol,
                    "t_lb low-z Hubble law failed at z={z:e} ({c:?}): got={tlb:e}, exp={tlb_asymp:e}"
                );
            }
            // Continuity across the z = 1e-4 branch boundary in lookback_time_gyr.
            let tlb_lo = c.lookback_time_gyr(1.0e-4 * (1.0 - 1.0e-9));
            let tlb_hi = c.lookback_time_gyr(1.0e-4);
            assert!(
                (tlb_lo - tlb_hi).abs() / tlb_hi < 1.0e-8,
                "lookback_time_gyr discontinuity across z=1e-4 ({c:?}): lo={tlb_lo:e}, hi={tlb_hi:e}"
            );
        }

        // 3. Negative, NaN, +Inf, -Inf redshift guards.
        for &z_neg in &[-1.0e-12_f64, -1.0e-6, -0.5, -1.0, -10.0] {
            assert_eq!(planck.comoving_distance_mpc(z_neg), 0.0);
            assert_eq!(planck.angular_diameter_distance_mpc(z_neg), 0.0);
            assert_eq!(planck.lookback_time_gyr(z_neg), 0.0);
            assert_eq!(
                planck.luminosity_distance_mpc(z_neg).to_bits(),
                planck.luminosity_distance_mpc(1.0e-5).to_bits()
            );
            assert_eq!(planck.e_z(z_neg), planck.e_z(0.0));
            assert_eq!(planck.hubble_kms_mpc(z_neg), planck.hubble_kms_mpc(0.0));
            assert_eq!(planck.dx_dz(z_neg), planck.dx_dz(0.0));
            assert_eq!(planck.cosmic_age_gyr(z_neg), planck.cosmic_age_gyr(0.0));
            assert_eq!(planck.rho_crit_msun_kpc3(z_neg), planck.rho_crit_msun_kpc3(0.0));
            assert_eq!(planck.bryan_norman_delta_vir(z_neg), planck.bryan_norman_delta_vir(0.0));
        }
        let eighteen_pi2 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
        for &z_bad in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(planck.e_z_sq(z_bad), 0.0);
            assert_eq!(planck.e_z(z_bad), 0.0);
            assert_eq!(planck.hubble_kms_mpc(z_bad), 0.0);
            assert_eq!(planck.dx_dz(z_bad), 0.0);
            assert_eq!(planck.comoving_distance_mpc(z_bad), 0.0);
            assert_eq!(planck.angular_diameter_distance_mpc(z_bad), 0.0);
            assert_eq!(planck.luminosity_distance_mpc(z_bad), 0.0);
            assert_eq!(planck.cosmic_age_gyr(z_bad), 0.0);
            assert_eq!(planck.lookback_time_gyr(z_bad), 0.0);
            assert_eq!(planck.rho_crit_msun_kpc3(z_bad), 0.0);
            assert_eq!(planck.r200c_kpc(1.0e12, z_bad), 0.0);
            assert_eq!(planck.bryan_norman_delta_vir(z_bad), eighteen_pi2);
            assert_eq!(planck.r_vir_bryan_norman_kpc(1.0e12, z_bad), 0.0);
            assert_eq!(planck.t200c_k(1.0e12, z_bad), 0.0);
            assert_eq!(planck.t_vir_bryan_norman_k(1.0e12, z_bad), 0.0);
        }

        // 4. High-z accuracy (GL16 vs independent Simpson quadrature in w=(1+z')^(-1/2)),
        //    Etherington duality, age + lookback conservation, and Bryan & Norman (1998) EdS limit.
        for c in [planck, eds, tng] {
            let t0 = c.cosmic_age_gyr(0.0);
            let mut prev_dc = -1.0_f64;
            let mut prev_tlb = -1.0_f64;
            let mut prev_t = f64::INFINITY;
            for &z in &[10.0_f64, 40.0, 100.0, 1000.0, 1.0e4, 1.0e6, 1.0e12] {
                let w_lo = 1.0 / (1.0 + z).sqrt();
                let n = 4096usize;
                let dw = (1.0 - w_lo) / (n as f64);
                let f = |w: f64| 2.0 / (c.omega_m + c.omega_l * w.powi(6)).sqrt();
                let mut ref_int = f(w_lo) + f(1.0);
                for i in 1..n {
                    let wt = if i % 2 == 0 { 2.0 } else { 4.0 };
                    ref_int += wt * f(w_lo + (i as f64) * dw);
                }
                ref_int *= dw / 3.0;
                let dc_ref = (C_KMS / c.h0_kms_mpc) * ref_int;
                let dc = c.comoving_distance_mpc(z);
                let da = c.angular_diameter_distance_mpc(z);
                let dl = c.luminosity_distance_mpc(z);
                assert!(
                    (dc - dc_ref).abs() / dc_ref < 1.0e-11,
                    "high-z D_C GL16 mismatch at z={z:e} ({c:?}): got={dc:.12e}, ref={dc_ref:.12e}"
                );
                assert!((dl / (1.0 + z) - dc).abs() / dc < 1.0e-13);
                assert!((dl / ((1.0 + z) * (1.0 + z)) - da).abs() / da < 1.0e-13);

                let t = c.cosmic_age_gyr(z);
                let tlb = c.lookback_time_gyr(z);
                assert!(((t + tlb) - t0).abs() / t0 < 1.0e-13);
                assert!(dc > prev_dc && tlb >= prev_tlb && t <= prev_t);
                prev_dc = dc;
                prev_tlb = tlb;
                prev_t = t;
            }
            // Bryan & Norman (1998, ApJ 495, 80, Eq. 6): Delta_vir(z) -> 18*pi^2 at high z.
            assert!((c.bryan_norman_delta_vir(1000.0) - eighteen_pi2).abs() < 1.0e-4);
            assert!((c.bryan_norman_delta_vir(1.0e100) - eighteen_pi2).abs() < 1.0e-12);
        }

        // 5. Extreme high-z and extreme-parameter overflow guards: always finite, never NaN/Inf.
        for &z_hi in &[1.0e50_f64, 1.0e100, 1.0e150, 1.0e200, f64::MAX] {
            assert!(planck.e_z_sq(z_hi).is_finite());
            assert!(planck.e_z(z_hi).is_finite());
            assert!(planck.hubble_kms_mpc(z_hi).is_finite());
            assert!(planck.dx_dz(z_hi).is_finite());
            assert!(planck.comoving_distance_mpc(z_hi).is_finite());
            assert!(planck.angular_diameter_distance_mpc(z_hi).is_finite());
            assert!(planck.luminosity_distance_mpc(z_hi).is_finite());
            assert!(planck.cosmic_age_gyr(z_hi).is_finite());
            assert!(planck.lookback_time_gyr(z_hi).is_finite());
            assert!(planck.rho_crit_msun_kpc3(z_hi).is_finite());
            assert!(planck.r200c_kpc(1.0e12, z_hi).is_finite());
            assert!(planck.bryan_norman_delta_vir(z_hi).is_finite());
            assert!(planck.r_vir_bryan_norman_kpc(1.0e12, z_hi).is_finite());
            assert!(planck.t200c_k(1.0e12, z_hi).is_finite());
            assert!(planck.t_vir_bryan_norman_k(1.0e12, z_hi).is_finite());
        }
        // Particle horizon limit at f64::MAX matches exact w in [0, 1] integral for Planck18.
        let dc_max = planck.comoving_distance_mpc(f64::MAX);
        assert!(dc_max > 1.4e4 && dc_max < 1.5e4, "unexpected particle horizon {dc_max}");

        // Extreme H0 and Omega overflow guards, plus negative-density guard on r_vir_bryan_norman_kpc.
        let extremes = [
            FlatLcdmCosmology { h0_kms_mpc: 1.0e-320, omega_m: 0.3, omega_l: 0.7 },
            FlatLcdmCosmology { h0_kms_mpc: 1.0e308, omega_m: 0.3, omega_l: 0.7 },
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 1.0e308, omega_l: 1.0e308 },
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 1.0e-320, omega_l: 0.0 },
            FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: -0.1, omega_l: 1.1 },
        ];
        for c in extremes {
            for &z in &[0.0_f64, 1.0, 1.0e160] {
                assert!(c.t_hubble_gyr().is_finite());
                assert!(c.e_z_sq(z).is_finite());
                assert!(c.e_z(z).is_finite());
                assert!(c.hubble_kms_mpc(z).is_finite());
                assert!(c.dx_dz(z).is_finite());
                assert!(c.comoving_distance_mpc(z).is_finite());
                assert!(c.angular_diameter_distance_mpc(z).is_finite());
                assert!(c.luminosity_distance_mpc(z).is_finite());
                assert!(c.cosmic_age_gyr(z).is_finite());
                assert!(c.lookback_time_gyr(z).is_finite());
                assert!(c.rho_crit_msun_kpc3(z).is_finite());
                assert!(c.r200c_kpc(1.0e12, z).is_finite());
                assert!(c.bryan_norman_delta_vir(z).is_finite());
                assert!(c.r_vir_bryan_norman_kpc(1.0e12, z).is_finite());
                assert!(c.t200c_k(1.0e12, z).is_finite());
                assert!(c.t_vir_bryan_norman_k(1.0e12, z).is_finite());
            }
        }
        let neg_om = FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: -0.1, omega_l: 1.1 };
        assert_eq!(neg_om.r_vir_bryan_norman_kpc(1.0e12, 0.0), 0.0);
        assert_eq!(neg_om.bryan_norman_delta_vir(0.0), eighteen_pi2);
        // Vacuum-dominated cosmology near the de Sitter limit (Codex P2 regression):
        // must not overflow the low-z denominator when omega_l / omega_m ~ 1e308.
        let vac_dom = FlatLcdmCosmology::from_h0_om_ol(70.0, 1.0e-308, 1.0)
            .expect("from_h0_om_ol must accept vacuum-dominated flat cosmology");
        let z_vac = 1.0e-5_f64;
        let tlb_vac = vac_dom.lookback_time_gyr(z_vac);
        let tlb_vac_exact = vac_dom.t_hubble_gyr() * z_vac.ln_1p();
        assert!(
            (tlb_vac - tlb_vac_exact).abs() / tlb_vac_exact < 1.0e-14,
            "vacuum-dominated low-z lookback_time_gyr regression: got={tlb_vac:.16e}, exact={tlb_vac_exact:.16e}"
        );
        let tlb_vac_lo = vac_dom.lookback_time_gyr(1.0e-4 * (1.0 - 1.0e-9));
        let tlb_vac_hi = vac_dom.lookback_time_gyr(1.0e-4);
        assert!(
            (tlb_vac_lo - tlb_vac_hi).abs() / tlb_vac_hi < 1.0e-8,
            "vacuum-dominated lookback_time_gyr discontinuity across z=1e-4: lo={tlb_vac_lo:.16e}, hi={tlb_vac_hi:.16e}"
        );

        // Non-finite redshift_from_cosmic_age guards.
        assert_eq!(planck.redshift_from_cosmic_age(f64::INFINITY), 0.0);
        assert_eq!(planck.redshift_from_cosmic_age(f64::NEG_INFINITY), 0.0);
        assert_eq!(planck.redshift_from_cosmic_age(1.0e-200), 40.0);
    }
}
