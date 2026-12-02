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

/// Flat $\Lambda$CDM cosmological parameter set.
#[derive(Debug, Clone, Copy, PartialEq)]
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
    /// Canonical Planck 2018 flat $\Lambda$CDM cosmology ($H_0 = 67.4$, $\Omega_m = 0.315$, $\Omega_\Lambda = 0.685$).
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

    /// Hubble time $1/H_0$ in Gyr.
    #[inline]
    pub fn t_hubble_gyr(self) -> f64 {
        HUBBLE_TIME_UNIT_GYR_KMS_MPC / self.h0_kms_mpc
    }

    /// Dimensionless Hubble parameter $E(z) = H(z) / H_0 = \sqrt{\Omega_m (1+z)^3 + \Omega_\Lambda}$.
    #[inline]
    pub fn e_z(self, z: f64) -> f64 {
        let zp1 = 1.0 + z.max(0.0);
        (self.omega_m * zp1 * zp1 * zp1 + self.omega_l).sqrt()
    }

    /// Luminosity distance $d_L(z)$ in Mpc via 16-point Gauss-Legendre quadrature
    /// in the bounded variable $w = (1 + z')^{-1/2} \in [(1+z)^{-1/2}, 1]$:
    /// $\int_0^z \frac{dz'}{\sqrt{\Omega_m (1+z')^3 + \Omega_\Lambda}} = \int_{(1+z)^{-1/2}}^1 \frac{2\,dw}{\sqrt{\Omega_m + \Omega_\Lambda w^6}}$.
    pub fn luminosity_distance_mpc(self, z: f64) -> f64 {
        let z_clamped = z.max(1.0e-5);
        let sqrt_zp1 = (1.0 + z_clamped).sqrt();
        let w_lo = 1.0 / sqrt_zp1;
        // Cancellation-free 1 - (1 + z)^(-1/2) = z / (sqrt(1+z) * (sqrt(1+z) + 1))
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
            let fm = 1.0 / (self.omega_m + self.omega_l * wm2 * wm2 * wm2).sqrt();
            let fp = 1.0 / (self.omega_m + self.omega_l * wp2 * wp2 * wp2).sqrt();
            sum += GL16_HALF_W[i] * (fm + fp);
        }
        let dc = 2.0 * w_half * sum;
        (1.0 + z_clamped) * (C_KMS / self.h0_kms_mpc) * dc
    }

    /// Exact closed-form flat $\Lambda$CDM cosmic age $t(z)$ in Gyr
    /// ($t(z) = \frac{2 t_H}{3\sqrt{\Omega_\Lambda}} \operatorname{asinh}(\sqrt{\Omega_\Lambda / \Omega_m}(1+z)^{-3/2})$),
    /// with Einstein-de Sitter fallback for $\Omega_\Lambda \le 0$.
    #[inline]
    pub fn cosmic_age_gyr(self, z: f64) -> f64 {
        let zp1 = 1.0 + z.max(0.0);
        let a_3_2 = 1.0 / (zp1 * zp1.sqrt());
        if self.omega_l > 0.0 && self.omega_m > 0.0 {
            let sqrt_ol = self.omega_l.sqrt();
            let arg = (self.omega_l / self.omega_m).sqrt() * a_3_2;
            (2.0 * self.t_hubble_gyr() / (3.0 * sqrt_ol)) * arg.asinh()
        } else if self.omega_m > 0.0 {
            (2.0 * self.t_hubble_gyr() / (3.0 * self.omega_m.sqrt())) * a_3_2
        } else {
            0.0
        }
    }

    /// Exact closed-form inverse redshift $z(t)$ from cosmic age $t$ [Gyr]
    /// ($a(t) = (\Omega_m / \Omega_\Lambda)^{1/3} \sinh^{2/3}(\frac{3}{2}\sqrt{\Omega_\Lambda}\,t/t_H)$),
    /// clamped to `[0.0, 40.0]`.
    #[inline]
    pub fn redshift_from_cosmic_age(self, t_gyr: f64) -> f64 {
        let t0 = self.cosmic_age_gyr(0.0);
        if t_gyr >= t0 {
            return 0.0;
        }
        if t_gyr <= 0.05 {
            return 40.0;
        }
        let a = if self.omega_l > 0.0 && self.omega_m > 0.0 {
            let sqrt_ol = self.omega_l.sqrt();
            let s = (1.5 * sqrt_ol * t_gyr / self.t_hubble_gyr()).sinh();
            let a_3_2 = (self.omega_m / self.omega_l).sqrt() * s;
            (a_3_2 * a_3_2).cbrt()
        } else if self.omega_m > 0.0 {
            let a_3_2 = 1.5 * self.omega_m.sqrt() * t_gyr / self.t_hubble_gyr();
            (a_3_2 * a_3_2).cbrt()
        } else {
            return 0.0;
        };
        if a <= 0.0 || !a.is_finite() {
            return 40.0;
        }
        (1.0 / a - 1.0).clamp(0.0, 40.0)
    }
}

impl Default for FlatLcdmCosmology {
    fn default() -> Self {
        Self::PLANCK18
    }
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
            assert!(
                (dl_bagpipes - dl_ref).abs() / dl_ref < 1e-6,
                "bagpipes d_L({z})={dl_bagpipes} != Planck18 {dl_ref}"
            );
            assert!(
                (dl_cigale - dl_ref).abs() / dl_ref < 1e-6,
                "cigale d_L({z})={dl_cigale} != Planck18 {dl_ref}"
            );
            assert!(
                (dl_prospector - dl_ref).abs() / dl_ref < 5e-4,
                "prospector d_L({z})={dl_prospector} != Planck18 {dl_ref}"
            );
        }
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

                // Exact inverse round-trip for ages above the 0.05 Gyr clamp
                if t_got > 0.05 {
                    let z_back = cosmo.redshift_from_cosmic_age(t_got);
                    let z_err = (z_back - z).abs() / z.abs().max(1.0);
                    assert!(
                        z_err <= 1e-12,
                        "redshift_from_cosmic_age round-trip error at z={z} ({cosmo:?}): got={z_back} (err={z_err:.3e})"
                    );
                }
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
}
