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

/// Canonical Planck 2018 Hubble constant $H_0$ [km/s/Mpc].
pub const PLANCK18_H0_KMS_MPC: f64 = 67.4;
/// Canonical Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = 0.315;
/// Canonical Planck 2018 dark energy density parameter $\Omega_\Lambda = 1 - \Omega_m$.
pub const PLANCK18_OMEGA_L: f64 = 0.685;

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

    /// Luminosity distance $d_L(z)$ in Mpc via 256-point midpoint quadrature.
    pub fn luminosity_distance_mpc(self, z: f64) -> f64 {
        let z_clamped = z.max(1.0e-5);
        let n = 256usize;
        let dz = z_clamped / n as f64;
        let mut dc = 0.0;
        for i in 0..n {
            let zi = (i as f64 + 0.5) * dz;
            dc += dz / self.e_z(zi);
        }
        (1.0 + z_clamped) * (C_KMS / self.h0_kms_mpc) * dc
    }

    /// Cosmic age $t(z)$ in Gyr via 128-point midpoint quadrature in scale factor $u = 1/(1+z')$.
    pub fn cosmic_age_gyr(self, z: f64) -> f64 {
        let z_clamped = z.max(0.0);
        let u_max = 1.0 / (1.0 + z_clamped);
        let n = 128usize;
        let du = u_max / n as f64;
        let mut sum = 0.0;
        for i in 0..n {
            let u = (i as f64 + 0.5) * du;
            let denom = (self.omega_m / u + self.omega_l * u * u).sqrt();
            sum += du / denom;
        }
        self.t_hubble_gyr() * sum
    }

    /// Invert cosmic age $t$ [Gyr] to redshift $z$ via 48-step bisection.
    pub fn redshift_from_cosmic_age(self, t_gyr: f64) -> f64 {
        let t0 = self.cosmic_age_gyr(0.0);
        if t_gyr >= t0 {
            return 0.0;
        }
        if t_gyr <= 0.05 {
            return 40.0;
        }
        let mut lo = 0.0_f64;
        let mut hi = 40.0_f64;
        for _ in 0..48 {
            let mid = 0.5 * (lo + hi);
            if self.cosmic_age_gyr(mid) > t_gyr {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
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
            (dl1 - 6802.525).abs() < 1.0,
            "Planck18 flat LCDM d_L(1) expected ~6802.525 Mpc, got {dl1}"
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
}
