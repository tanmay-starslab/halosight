//! On-the-Fly Galaxy Stellar Circularities, 3D Axis Ratios & Rotation Curves (`cgs-core`).
//!
//! Pure-Rust, `rayon`-parallel, FP64-accumulated kinematics & morphology engine compatible with
//! IllustrisTNG `stellar_circs` (Genel+15), Sales+10 rotational support ($\kappa_{\rm rot}$),
//! and reduced 3D inertia tensor triaxiality ($b/a, c/a, T$).
//!
//! Works directly on real `PartType4` star particles (TNG50/FIRE-2/SIMBA `CGS1 v3`) and
//! gracefully synthesizes a realistic rotating exponential disk + Hernquist/Plummer bulge
//! stellar population when built-in demo snapshots lack `PartType4` kinematics.

use crate::snapshot::{GasSnapshot, SplitMix64, StarParticles};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::f64::consts::TAU;
use std::fmt::Write as _;
use std::time::Instant;

/// Gravitational constant $G$ in $\mathrm{kpc\, (km\,s^{-1})^2\, M_\odot^{-1}}$.
pub const G_KPC_KMS2_PER_MSUN: f64 = 4.300_917_270_6e-6;
/// Number of histogram bins for stellar circularity $\epsilon \in [-1.2, 1.2]$ ($\Delta\epsilon = 0.05$).
pub const CIRC_HIST_BINS: usize = 48;
pub const CIRC_HIST_MIN: f64 = -1.2;
pub const CIRC_HIST_MAX: f64 = 1.2;
/// Number of radial bins for the rotation curve and $v/\sigma(R)$ profile.
pub const DEFAULT_ROT_CURVE_BINS: usize = 20;

/// Request parameters for on-the-fly galaxy kinematics & 3D shape computation.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GalaxyKinematicsRequest {
    /// Spherical aperture radius [kpc] for angular momentum alignment & circularities.
    /// Defaults to $2 R_{1/2,\star}$ (clamped to a physical range).
    #[serde(default)]
    pub aperture_kpc: Option<f64>,
    /// Optional virial halo mass $M_{200c}$ [$M_\odot$] for an analytic NFW dark-matter
    /// contribution to $M_{\rm enc}(<r)$.
    /// - `Some(m)` with `m > 0.0`: add NFW DM profile with $M_{200c} = m$.
    /// - `Some(0.0)`: disable NFW DM (purely baryonic self-gravitating potential).
    /// - `None`: infer NFW DM halo mass from `snapshot.meta.rvir_kpc` when `rvir_kpc > 10 kpc`.
    #[serde(default)]
    pub m200c_msun: Option<f64>,
    /// Number of radial bins in the rotation curve (default `20`, clamped `6..=60`).
    #[serde(default)]
    pub radial_bins: Option<usize>,
}

/// One bin in the stellar circularity histogram $p(\epsilon)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CircularityBin {
    pub eps_min: f64,
    pub eps_max: f64,
    pub eps_center: f64,
    /// Mass-weighted probability density $p(\epsilon)$ such that $\sum p(\epsilon)\,\Delta\epsilon = 1$.
    pub pdf: f64,
    /// Stellar mass fraction in this bin.
    pub mass_frac: f64,
    /// Raw particle count in this bin.
    pub count: usize,
}

/// One radial annulus in the stellar + gas rotation curve & $v/\sigma(R)$ profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RotationCurveBin {
    pub r_min_kpc: f64,
    pub r_max_kpc: f64,
    pub r_mid_kpc: f64,
    /// Circular velocity $v_{\rm circ}(R) = \sqrt{G M_{\rm enc}(<R)/R}$ [km/s].
    pub v_circ_kms: f64,
    /// Stellar mass-weighted azimuthal rotation speed $v_{\rm rot,\star}(R)$ [km/s].
    pub star_v_rot_kms: Option<f64>,
    /// Stellar 1D velocity dispersion $\sigma_\star(R)$ [km/s].
    pub star_sigma_kms: Option<f64>,
    /// Stellar rotational support $|v_{\rm rot,\star}| / \sigma_\star$.
    pub star_v_over_sigma: Option<f64>,
    pub star_count: usize,
    /// Cold/warm gas ($T < 10^5$ K) mass-weighted azimuthal rotation speed $v_{\rm rot,gas}(R)$ [km/s].
    pub gas_v_rot_kms: Option<f64>,
    /// Cold/warm gas 1D velocity dispersion $\sigma_{\rm gas}(R)$ [km/s].
    pub gas_sigma_kms: Option<f64>,
    /// Gas rotational support $|v_{\rm rot,gas}| / \sigma_{\rm gas}$.
    pub gas_v_over_sigma: Option<f64>,
    pub gas_count: usize,
}

/// Complete on-the-fly stellar kinematics, circularity decomposition, 3D shape, and rotation curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxyKinematicsResult {
    pub snapshot_name: String,
    pub redshift: f64,
    /// True if built-in synthetic disk+bulge kinematics were generated (no `PartType4` velocities in snapshot).
    pub stars_synthesized: bool,
    pub num_stars_total: usize,
    pub num_stars_aperture: usize,
    pub stellar_mass_msun: f64,
    pub stellar_mass_aperture_msun: f64,
    pub r_half_star_kpc: f64,
    pub aperture_kpc: f64,
    pub dm_m200c_used_msun: f64,
    pub center_kpc: [f64; 3],
    pub bulk_vel_kms: [f64; 3],
    pub l_hat: [f64; 3],
    pub x_hat: [f64; 3],
    pub y_hat: [f64; 3],
    /// TNG `CircAbove07Frac`: $f_{\rm disk} = \sum_{\epsilon > 0.7} m_i / M_\star$.
    pub circ_above_07_frac: f64,
    /// TNG `CircAbove07MinusBelowNeg07Frac`: $f(\epsilon > 0.7) - f(\epsilon < -0.7)$.
    pub circ_above_07_minus_below_neg07: f64,
    /// TNG `CircTwiceBelow0Frac`: $f_{\rm bulge} = \min(1, 2 \sum_{\epsilon < 0} m_i / M_\star)$.
    pub circ_twice_below_0_frac: f64,
    /// Sales+10 rotational kinetic energy fraction $\kappa_{\rm rot}$.
    pub kappa_rot: f64,
    /// Specific stellar angular momentum $|\mathbf{J}_\star| / M_\star$ [$\mathrm{kpc\,km\,s^{-1}}$].
    pub j_star_kpc_kms: f64,
    /// Reduced 3D inertia tensor intermediate-to-major axis ratio $b/a$.
    pub b_over_a: f64,
    /// Reduced 3D inertia tensor minor-to-major axis ratio $c/a$.
    pub c_over_a: f64,
    /// Triaxiality $T = (1 - (b/a)^2) / (1 - (c/a)^2)$ ($T < 0.33$ oblate, $T > 0.67$ prolate).
    pub triaxiality: f64,
    /// Peak circular velocity $v_{\max}$ [km/s] across the rotation curve.
    pub v_max_kms: f64,
    /// 48-bin circularity distribution over $\epsilon \in [-1.2, 1.2]$.
    pub circularity_hist: Vec<CircularityBin>,
    /// Radial rotation curve and $v/\sigma(R)$ for stars and cold/warm gas.
    pub rotation_curve: Vec<RotationCurveBin>,
    pub elapsed_ms: f64,
}

impl GalaxyKinematicsResult {
    /// Export summary metrics, circularity histogram, and rotation curve as publication CSV.
    pub fn to_csv(&self) -> String {
        let mut out = String::with_capacity(
            1536 + self.circularity_hist.len() * 64 + self.rotation_curve.len() * 128,
        );
        out.push_str("# HaloSight - On-the-Fly Galaxy Kinematics & Morphology\n");
        let _ = writeln!(out, "# snapshot,{}", self.snapshot_name.replace(',', ";"));
        let _ = writeln!(out, "# redshift,{:.4}", self.redshift);
        let _ = writeln!(out, "# stars_synthesized,{}", self.stars_synthesized);
        let _ = writeln!(out, "# stellar_mass_msun,{:.6e}", self.stellar_mass_msun);
        let _ = writeln!(out, "# r_half_star_kpc,{:.4}", self.r_half_star_kpc);
        let _ = writeln!(out, "# aperture_kpc,{:.4}", self.aperture_kpc);
        let _ = writeln!(out, "# circ_above_07_frac,{:.6}", self.circ_above_07_frac);
        let _ = writeln!(
            out,
            "# circ_above_07_minus_below_neg07,{:.6}",
            self.circ_above_07_minus_below_neg07
        );
        let _ = writeln!(
            out,
            "# circ_twice_below_0_frac,{:.6}",
            self.circ_twice_below_0_frac
        );
        let _ = writeln!(out, "# kappa_rot,{:.6}", self.kappa_rot);
        let _ = writeln!(out, "# j_star_kpc_kms,{:.4}", self.j_star_kpc_kms);
        let _ = writeln!(out, "# b_over_a,{:.6}", self.b_over_a);
        let _ = writeln!(out, "# c_over_a,{:.6}", self.c_over_a);
        let _ = writeln!(out, "# triaxiality,{:.6}", self.triaxiality);
        out.push_str("#\n# SECTION: circularity_histogram\n");
        out.push_str("eps_min,eps_max,eps_center,pdf,mass_frac,count\n");
        for b in &self.circularity_hist {
            let _ = writeln!(
                out,
                "{:.4},{:.4},{:.4},{:.6},{:.6},{}",
                b.eps_min, b.eps_max, b.eps_center, b.pdf, b.mass_frac, b.count
            );
        }
        out.push_str("#\n# SECTION: rotation_curve\n");
        out.push_str(
            "r_min_kpc,r_max_kpc,r_mid_kpc,v_circ_kms,star_v_rot_kms,star_sigma_kms,star_v_over_sigma,star_count,gas_v_rot_kms,gas_sigma_kms,gas_v_over_sigma,gas_count\n",
        );
        #[inline]
        fn write_opt_f64(out: &mut String, v: Option<f64>) {
            if let Some(x) = v {
                let _ = write!(out, "{x:.4}");
            }
        }
        for b in &self.rotation_curve {
            let _ = write!(
                out,
                "{:.4},{:.4},{:.4},{:.4},",
                b.r_min_kpc, b.r_max_kpc, b.r_mid_kpc, b.v_circ_kms
            );
            write_opt_f64(&mut out, b.star_v_rot_kms);
            out.push(',');
            write_opt_f64(&mut out, b.star_sigma_kms);
            out.push(',');
            write_opt_f64(&mut out, b.star_v_over_sigma);
            let _ = write!(out, ",{},", b.star_count);
            write_opt_f64(&mut out, b.gas_v_rot_kms);
            out.push(',');
            write_opt_f64(&mut out, b.gas_sigma_kms);
            out.push(',');
            write_opt_f64(&mut out, b.gas_v_over_sigma);
            let _ = writeln!(out, ",{}", b.gas_count);
        }
        out
    }
}

/// Build an orthonormal right-handed disk basis `(x_hat, y_hat, l_hat)` from an angular momentum unit vector.
#[inline]
pub fn orthonormal_disk_basis(l_hat: [f64; 3]) -> ([f64; 3], [f64; 3], [f64; 3]) {
    let ln = norm3(l_hat);
    let lh = if ln.is_finite() && ln > 1e-12 {
        [l_hat[0] / ln, l_hat[1] / ln, l_hat[2] / ln]
    } else {
        [0.0, 0.0, 1.0]
    };
    let ref_vec = if lh[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let x_raw = cross3(ref_vec, lh);
    let xn = norm3(x_raw);
    let xh = if xn.is_finite() && xn > 1e-15 {
        [x_raw[0] / xn, x_raw[1] / xn, x_raw[2] / xn]
    } else {
        [1.0, 0.0, 0.0]
    };
    let yh = cross3(lh, xh);
    (xh, yh, lh)
}

/// Exact Jacobi cyclic eigensolver for a symmetric 3x3 matrix.
/// Returns eigenvalues sorted descending `lambda_1 >= lambda_2 >= lambda_3`.
pub fn symmetric_3x3_eigenvalues(mat: [[f64; 3]; 3]) -> [f64; 3] {
    let mut a = mat;
    // Symmetrize input defensively
    a[0][1] = 0.5 * (a[0][1] + a[1][0]);
    a[1][0] = a[0][1];
    a[0][2] = 0.5 * (a[0][2] + a[2][0]);
    a[2][0] = a[0][2];
    a[1][2] = 0.5 * (a[1][2] + a[2][1]);
    a[2][1] = a[1][2];

    for _ in 0..50 {
        // Find largest off-diagonal element
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            p = 0;
            q = 2;
            max_off = a[0][2].abs();
        }
        if a[1][2].abs() > max_off {
            p = 1;
            q = 2;
            max_off = a[1][2].abs();
        }
        if max_off < 1e-15 {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        let r = 3 - p - q;
        let arp = a[r][p];
        let arq = a[r][q];

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;
        a[r][p] = c * arp - s * arq;
        a[p][r] = a[r][p];
        a[r][q] = s * arp + c * arq;
        a[q][r] = a[r][q];
    }

    let mut ev = [a[0][0], a[1][1], a[2][2]];
    ev.sort_by(|x, y| y.partial_cmp(x).unwrap_or(Ordering::Equal));
    ev
}

/// Compute 3D axis ratios `(b/a, c/a, triaxiality)` from the reduced inertia tensor
/// $I_{\alpha\beta} = \frac{1}{M}\sum m_i \frac{x_{i,\alpha} x_{i,\beta}}{r_i^2}$.
pub fn compute_reduced_inertia_shape(
    positions: &[[f64; 3]],
    masses: &[f64],
) -> (f64, f64, f64) {
    let mut tensor = [[0.0_f64; 3]; 3];
    let mut m_tot = 0.0_f64;
    for (pos, &m) in positions.iter().zip(masses.iter()) {
        if !m.is_finite() || m <= 0.0 {
            continue;
        }
        let r2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
        if r2 <= 1e-18 || !r2.is_finite() {
            continue;
        }
        let w = m / r2;
        tensor[0][0] += w * pos[0] * pos[0];
        tensor[0][1] += w * pos[0] * pos[1];
        tensor[0][2] += w * pos[0] * pos[2];
        tensor[1][1] += w * pos[1] * pos[1];
        tensor[1][2] += w * pos[1] * pos[2];
        tensor[2][2] += w * pos[2] * pos[2];
        m_tot += m;
    }
    if m_tot <= 0.0 {
        return (1.0, 1.0, 0.0);
    }
    tensor[1][0] = tensor[0][1];
    tensor[2][0] = tensor[0][2];
    tensor[2][1] = tensor[1][2];
    let inv_m_tot = 1.0 / m_tot;
    for row in &mut tensor {
        for v in row.iter_mut() {
            *v *= inv_m_tot;
        }
    }
    let ev = symmetric_3x3_eigenvalues(tensor);
    let inv_l1 = 1.0 / ev[0].max(1e-18);
    let l2 = ev[1].max(0.0);
    let l3 = ev[2].max(0.0);
    let ba = (l2 * inv_l1).sqrt().clamp(0.0, 1.0);
    let ca = (l3 * inv_l1).sqrt().clamp(0.0, 1.0);
    let denom = 1.0 - ca * ca;
    let triax = if denom > 1e-9 {
        ((1.0 - ba * ba) / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (ba, ca, triax)
}

/// Generate a realistic Milky Way / TNG50-like rotating exponential disk + Hernquist bulge
/// stellar population (`CGS1 v3` `StarParticles` with full velocities, masses, ages, metallicities).
/// Used by built-in `demo-cgm` / `demo-ism` snapshots and as a fallback when a snapshot lacks
/// `PartType4` kinematics.
pub fn synthesize_demo_disk_bulge_stars(
    num_stars: usize,
    scale_length_kpc: f64,
    v_flat_kms: f64,
    disk_frac: f64,
    total_stellar_mass_msun: f64,
    seed: u64,
) -> StarParticles {
    let n = num_stars.max(64);
    let mut rng = SplitMix64::new(seed);
    let rd = scale_length_kpc.max(0.05);
    let hz = (0.12 * rd).max(0.01);
    let r_bulge = 0.28 * rd;
    let inv_r_bulge = 1.0 / r_bulge;
    let inv_2p5_rd = 1.0 / (2.5 * rd);
    let inv_3p5_rd = 1.0 / (3.5 * rd);
    let r_disk_cap = 7.0 * rd;
    let r_bulge_cap = 4.0 * rd;
    let r_turn = 0.45 * rd;
    let sigma_r_scale = 0.14 * v_flat_kms;
    let v_c_offset = 0.03 * v_flat_kms;
    let sigma_b_num = 0.48 * v_flat_kms;
    let disk_hsml = (0.08 * rd).max(0.01) as f32;
    let bulge_hsml = (0.06 * rd).max(0.01) as f32;
    let m_star_each = (total_stellar_mass_msun / n as f64) as f32;
    let disk_base_lum = (m_star_each as f64) * 0.85;
    let disk_lum_g = (disk_base_lum * 1.15) as f32;
    let disk_lum_r = disk_base_lum as f32;
    let disk_lum_i = (disk_base_lum * 0.90) as f32;
    let bulge_base_lum = (m_star_each as f64) * 0.55;
    let bulge_lum_g = (bulge_base_lum * 0.72) as f32;
    let bulge_lum_r = bulge_base_lum as f32;
    let bulge_lum_i = (bulge_base_lum * 1.25) as f32;

    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut lum_g = Vec::with_capacity(n);
    let mut lum_r = Vec::with_capacity(n);
    let mut lum_i = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut age_gyr = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);

    for _ in 0..n {
        let is_disk = rng.next_f64() < disk_frac;
        if is_disk {
            // Exponential surface density Sigma(R) ~ exp(-R / Rd) -> gamma(2, Rd) sampling
            let u1 = rng.next_f64().max(1e-7);
            let u2 = rng.next_f64().max(1e-7);
            let r_cyl = (rd * (-(u1 * u2).ln())).min(r_disk_cap);
            let phi = rng.next_f64() * TAU;
            let (sin_p, cos_p) = phi.sin_cos();
            // sech^2 vertical scale height proxy via Gaussian
            let z = rng.next_gaussian() * hz;
            let x = r_cyl * cos_p;
            let y = r_cyl * sin_p;

            // Smooth flat rotation curve matching Milky Way / TNG50 L* disk
            let v_c = v_flat_kms * (r_cyl / (r_cyl + r_turn)).sqrt();
            let sigma_r = (sigma_r_scale * (-r_cyl * inv_2p5_rd).exp()).max(12.0);
            let sigma_phi = 0.72 * sigma_r;
            let sigma_z = 0.55 * sigma_r;

            let v_rad = rng.next_gaussian() * sigma_r;
            let v_phi = (v_c - v_c_offset) + rng.next_gaussian() * sigma_phi;
            let vz = rng.next_gaussian() * sigma_z;
            let vx = v_rad * cos_p - v_phi * sin_p;
            let vy = v_rad * sin_p + v_phi * cos_p;

            let age = (1.5 + rng.next_f64() * 6.5).clamp(0.2, 11.0);
            let met = (1.3 * (-r_cyl * inv_3p5_rd).exp()).clamp(0.2, 2.2);

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            hsml_kpc.push(disk_hsml);
            lum_g.push(disk_lum_g);
            lum_r.push(disk_lum_r);
            lum_i.push(disk_lum_i);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            mass_msun.push(m_star_each);
            age_gyr.push(age as f32);
            metallicity_zsun.push(met as f32);
        } else {
            // Isotropic dispersion-supported Hernquist/Plummer central bulge
            let u = rng.next_f64().clamp(1e-5, 0.995);
            let u_cbrt = u.cbrt();
            let r = (r_bulge / (1.0 / (u_cbrt * u_cbrt) - 1.0).sqrt()).min(r_bulge_cap);
            let cos_t = 2.0 * rng.next_f64() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
            let phi = rng.next_f64() * TAU;
            let (sin_p, cos_p) = phi.sin_cos();
            let x = r * sin_t * cos_p;
            let y = r * sin_t * sin_p;
            let z = r * cos_t;

            let r_ratio = r * inv_r_bulge;
            let sigma_b = sigma_b_num / (1.0 + r_ratio * r_ratio).sqrt().sqrt();
            let vx = rng.next_gaussian() * sigma_b;
            let vy = rng.next_gaussian() * sigma_b;
            let vz = rng.next_gaussian() * sigma_b;

            let age = (8.5 + rng.next_f64() * 4.0).clamp(4.0, 13.4);
            let met = (1.1 * (1.0 + r_ratio).powf(-0.3)).clamp(0.15, 2.5);

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            hsml_kpc.push(bulge_hsml);
            lum_g.push(bulge_lum_g);
            lum_r.push(bulge_lum_r);
            lum_i.push(bulge_lum_i);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            mass_msun.push(m_star_each);
            age_gyr.push(age as f32);
            metallicity_zsun.push(met as f32);
        }
    }

    StarParticles {
        x_kpc,
        y_kpc,
        z_kpc,
        hsml_kpc,
        lum_g,
        lum_r,
        lum_i,
        vx_kms,
        vy_kms,
        vz_kms,
        mass_msun,
        age_gyr,
        metallicity_zsun,
    }
}

/// Infer an analytic NFW dark-matter halo mass $M_{200c}$ [$M_\odot$] from $R_{200c}$ [kpc] and $z$
/// using the supplied flat $\Lambda$CDM cosmology.
pub fn infer_m200c_from_rvir_cosmo(
    rvir_kpc: f64,
    redshift: f64,
    cosmo: crate::cosmology::FlatLcdmCosmology,
) -> f64 {
    if !rvir_kpc.is_finite() || rvir_kpc <= 0.0 {
        return 0.0;
    }
    let z = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    let h0_kms_kpc = cosmo.h0_kms_mpc * 1.0e-3;
    let coeff = (100.0 * h0_kms_kpc * h0_kms_kpc) / G_KPC_KMS2_PER_MSUN;
    let zp1 = 1.0 + z;
    let ez2 = cosmo.omega_m * (zp1 * zp1 * zp1) + cosmo.omega_l;
    coeff * ez2 * (rvir_kpc * rvir_kpc * rvir_kpc)
}

/// Infer an analytic NFW dark-matter halo mass $M_{200c}$ [$M_\odot$] from $R_{200c}$ [kpc] and $z$
/// using canonical Planck 2018 cosmology ($H_0 = 67.36\,\mathrm{km\,s^{-1}\,Mpc^{-1}}$, $\Omega_m = 0.3153$).
pub fn infer_m200c_from_rvir(rvir_kpc: f64, redshift: f64) -> f64 {
    infer_m200c_from_rvir_cosmo(rvir_kpc, redshift, crate::cosmology::FlatLcdmCosmology::PLANCK18)
}

/// Invert `infer_m200c_from_rvir_cosmo`: compute $R_{200c}$ [kpc] from $M_{200c}$ [$M_\odot$] and $z$
/// using the supplied flat $\Lambda$CDM cosmology.
pub fn infer_rvir_from_m200c_cosmo(
    m200c_msun: f64,
    redshift: f64,
    cosmo: crate::cosmology::FlatLcdmCosmology,
) -> f64 {
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 {
        return 0.0;
    }
    let z = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    let h0_kms_kpc = cosmo.h0_kms_mpc * 1.0e-3;
    let inv_coeff = G_KPC_KMS2_PER_MSUN / (100.0 * h0_kms_kpc * h0_kms_kpc);
    let zp1 = 1.0 + z;
    let ez2 = cosmo.omega_m * (zp1 * zp1 * zp1) + cosmo.omega_l;
    (m200c_msun * inv_coeff / ez2).cbrt()
}

/// Invert `infer_m200c_from_rvir`: compute $R_{200c}$ [kpc] from $M_{200c}$ [$M_\odot$] and $z$
/// using canonical Planck 2018 cosmology ($H_0 = 67.36\,\mathrm{km\,s^{-1}\,Mpc^{-1}}$, $\Omega_m = 0.3153$).
pub fn infer_rvir_from_m200c(m200c_msun: f64, redshift: f64) -> f64 {
    infer_rvir_from_m200c_cosmo(m200c_msun, redshift, crate::cosmology::FlatLcdmCosmology::PLANCK18)
}

/// Numerically stable NFW enclosed mass profile kernel $f(u) = \ln(1+u) - u/(1+u)$.
/// Uses the exact Taylor series $u^2(\tfrac{1}{2} - \tfrac{2}{3}u + \tfrac{3}{4}u^2)$ for $u < 10^{-4}$
/// to avoid catastrophic cancellation.
#[inline]
fn nfw_f(u: f64) -> f64 {
    if !u.is_finite() || u <= 0.0 {
        0.0
    } else if u < 1.0e-4 {
        u * u * (0.5 - (2.0 / 3.0) * u + 0.75 * u * u)
    } else {
        u.ln_1p() - u / (1.0 + u)
    }
}

/// Analytic NFW dark-matter enclosed mass $M_{\rm NFW}(<r)$ [$M_\odot$].
#[inline]
pub fn nfw_enclosed_mass(r_kpc: f64, m200c_msun: f64, r200c_kpc: f64) -> f64 {
    if !m200c_msun.is_finite()
        || !r200c_kpc.is_finite()
        || !r_kpc.is_finite()
        || m200c_msun <= 0.0
        || r200c_kpc <= 0.0
        || r_kpc <= 0.0
    {
        return 0.0;
    }
    // Dutton & Maccio (2014) concentration-mass relation at z=0
    let c200 = (10.0 * (m200c_msun / 1.0e12).max(1e-4).powf(-0.097)).clamp(3.0, 20.0);
    let rs = r200c_kpc / c200;
    let x = r_kpc / rs;
    let norm = nfw_f(c200).max(1e-12);
    m200c_msun * (nfw_f(x) / norm)
}

/// Cumulative mass profile from discrete baryon particles (gas + stars + BH) + optional NFW DM halo.
struct EnclosedMassProfile {
    radii_kpc: Vec<f64>,
    cum_baryon_msun: Vec<f64>,
    /// Precomputed 1 / r_s [1/kpc] for halo-constant NFW evaluation.
    dm_inv_rs: f64,
    /// Precomputed M200c / f(c200) [Msun] for halo-constant NFW evaluation (0.0 if disabled).
    dm_scale: f64,
}

impl EnclosedMassProfile {
    fn build(
        snap: &GasSnapshot,
        stars: &StarParticles,
        center: [f64; 3],
        dm_m200c_msun: f64,
        dm_r200c_kpc: f64,
        r_query_max_kpc: f64,
    ) -> Self {
        // Add a 1e-12 relative guard so any particle with r <= r_query_max_kpc passes r2 <= r_max_sq.
        let r_max_sq = if r_query_max_kpc.is_finite() && r_query_max_kpc > 0.0 {
            let r_lim = r_query_max_kpc * (1.0 + 1e-12);
            r_lim * r_lim
        } else {
            f64::INFINITY
        };

        let mut pairs: Vec<(f64, f64)> = (0..snap.len())
            .into_par_iter()
            .filter_map(|i| {
                let m = snap.mass_msun[i] as f64;
                if m > 0.0 && m.is_finite() {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [
                            snap.x_kpc[i] as f64,
                            snap.y_kpc[i] as f64,
                            snap.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    let r2 = dx * dx + dy * dy + dz * dz;
                    if r2.is_finite() && r2 <= r_max_sq {
                        return Some((r2.sqrt(), m));
                    }
                }
                None
            })
            .collect();

        let has_star_m = stars.mass_msun.len() == stars.len();
        let star_pairs: Vec<(f64, f64)> = (0..stars.len())
            .into_par_iter()
            .filter_map(|i| {
                let m = if has_star_m {
                    stars.mass_msun[i] as f64
                } else {
                    1.0e5
                };
                if m > 0.0 && m.is_finite() {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [
                            stars.x_kpc[i] as f64,
                            stars.y_kpc[i] as f64,
                            stars.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    let r2 = dx * dx + dy * dy + dz * dz;
                    if r2.is_finite() && r2 <= r_max_sq {
                        return Some((r2.sqrt(), m));
                    }
                }
                None
            })
            .collect();
        pairs.extend(star_pairs);

        if let Some(bhs) = &snap.black_holes {
            for i in 0..bhs.len() {
                let m = bhs.mass_msun[i] as f64;
                if m > 0.0 && m.is_finite() {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [
                            bhs.x_kpc[i] as f64,
                            bhs.y_kpc[i] as f64,
                            bhs.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    let r2 = dx * dx + dy * dy + dz * dz;
                    if r2.is_finite() && r2 <= r_max_sq {
                        pairs.push((r2.sqrt(), m));
                    }
                }
            }
        }

        pairs.par_sort_unstable_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal));

        let mut radii_kpc = Vec::with_capacity(pairs.len());
        let mut cum_baryon_msun = Vec::with_capacity(pairs.len());
        let mut acc = 0.0_f64;
        for (r, m) in pairs {
            acc += m;
            radii_kpc.push(r);
            cum_baryon_msun.push(acc);
        }

        let dm_m200c = if dm_m200c_msun.is_finite() { dm_m200c_msun.max(0.0) } else { 0.0 };
        let dm_r200c = if dm_r200c_kpc.is_finite() { dm_r200c_kpc.max(1.0) } else { 1.0 };
        let (dm_inv_rs, dm_scale) = if dm_m200c > 0.0 {
            let c200 = (10.0 * (dm_m200c / 1.0e12).max(1e-4).powf(-0.097)).clamp(3.0, 20.0);
            let rs = dm_r200c / c200;
            let f_c = nfw_f(c200);
            (1.0 / rs, dm_m200c / f_c.max(1e-12))
        } else {
            (0.0, 0.0)
        };

        Self {
            radii_kpc,
            cum_baryon_msun,
            dm_inv_rs,
            dm_scale,
        }
    }

    #[inline]
    fn mass_enclosed(&self, r_kpc: f64) -> f64 {
        let m_bar = if self.radii_kpc.is_empty() || r_kpc <= 0.0 {
            0.0
        } else {
            let idx = self.radii_kpc.partition_point(|&rv| rv <= r_kpc);
            if idx == 0 {
                0.0
            } else {
                self.cum_baryon_msun[idx - 1]
            }
        };
        let m_dm = if self.dm_scale > 0.0 && r_kpc > 0.0 {
            let x = r_kpc * self.dm_inv_rs;
            self.dm_scale * nfw_f(x)
        } else {
            0.0
        };
        m_bar + m_dm
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        let r_safe = r_kpc.max(1e-4);
        let m = self.mass_enclosed(r_safe);
        (G_KPC_KMS2_PER_MSUN * m / r_safe).max(0.0).sqrt()
    }
}

/// Compute stellar center, bulk velocity, disk angular momentum frame, circularity distribution,
/// TNG `stellar_circs`-compatible metrics, 3D reduced inertia shape, and radial rotation curve.
pub fn compute_galaxy_kinematics(
    snap: &GasSnapshot,
    req: &GalaxyKinematicsRequest,
) -> GalaxyKinematicsResult {
    let t0 = Instant::now();

    let safe_rvir = if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 0.0 {
        snap.meta.rvir_kpc
    } else {
        200.0
    };
    let safe_box = if snap.meta.view_extent_kpc().is_finite() && snap.meta.view_extent_kpc() > 0.0 {
        snap.meta.view_extent_kpc()
    } else {
        2.0 * safe_rvir
    };

    // Resolve real PartType4 star particles (phase-space kinematics suffice even without ages/Z)
    // or synthesize realistic disk+bulge kinematics for demos lacking star kinematics.
    let (stars_owned, stars_synthesized): (Option<StarParticles>, bool) = match &snap.stars {
        Some(s) if s.has_phase_space_kinematics() => (None, false),
        _ => {
            let is_ism_box = safe_box <= 5.0;
            let (rd, v_flat, m_star) = if is_ism_box {
                (0.18 * safe_box.max(0.5), 110.0, 2.5e8)
            } else {
                let rvir = safe_rvir.clamp(40.0, 400.0);
                let rd = (0.018 * rvir).clamp(1.8, 6.0);
                let v_flat = (195.0 * (rvir / 200.0)).clamp(90.0, 320.0);
                let m_star = 4.5e10 * (rvir / 220.0).powi(3);
                (rd, v_flat, m_star)
            };
            (
                Some(synthesize_demo_disk_bulge_stars(
                    4_000, rd, v_flat, 0.76, m_star, 0xC65_30B0,
                )),
                true,
            )
        }
    };
    let stars: &StarParticles = match (&snap.stars, &stars_owned) {
        (_, Some(s)) => s,
        (Some(s), None) => s,
        (None, None) => unreachable!(),
    };

    let n_stars = stars.len();
    if n_stars == 0 {
        return empty_kinematics_result(snap, stars_synthesized, t0.elapsed().as_secs_f64() * 1000.0);
    }

    // 1. Stellar center of mass (2-pass shrinking sphere around the effective cell-frame center;
    //    on bridge snapshots `effective_center_kpc()` resolves to `[0, 0, 0]` while `meta.center_kpc`
    //    records the original cosmological box coordinates for provenance).
    let period = snap.periodic_box_kpc();
    let mut center = snap.effective_center_kpc();
    let init_r = (0.25 * safe_box).clamp(1.0, 40.0);
    for r_shrink in [init_r, (0.35 * init_r).max(0.5)] {
        let r2_max = r_shrink * r_shrink;
        let (sdx, sdy, sdz, sm) = (0..n_stars)
            .into_par_iter()
            .fold(
                || (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64),
                |mut acc, i| {
                    let m = stars.mass_msun[i] as f64;
                    if m > 0.0 && m.is_finite() {
                        let [dx, dy, dz] = snap.delta_kpc(
                            [
                                stars.x_kpc[i] as f64,
                                stars.y_kpc[i] as f64,
                                stars.z_kpc[i] as f64,
                            ],
                            center,
                        );
                        let r2 = dx * dx + dy * dy + dz * dz;
                        if r2.is_finite() && r2 <= r2_max {
                            acc.0 += m * dx;
                            acc.1 += m * dy;
                            acc.2 += m * dz;
                            acc.3 += m;
                        }
                    }
                    acc
                },
            )
            .reduce(
                || (0.0, 0.0, 0.0, 0.0),
                |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3),
            );
        if sm > 0.0 {
            let raw = [
                center[0] + sdx / sm,
                center[1] + sdy / sm,
                center[2] + sdz / sm,
            ];
            center = if let Some(l) = period {
                [
                    raw[0].rem_euclid(l),
                    raw[1].rem_euclid(l),
                    raw[2].rem_euclid(l),
                ]
            } else {
                raw
            };
        }
    }

    // 2. Compute stellar half-mass radius R_{1/2,*} within galaxy bound radius
    //    using r^2 filtering and O(N) weighted quickselect (single sqrt on final result).
    let r_bound = (0.35 * safe_rvir)
        .max(0.45 * safe_box.min(100.0))
        .clamp(0.4, 120.0);
    let r_bound2 = r_bound * r_bound;
    let mut star_rm2: Vec<(f64, f64)> = (0..n_stars)
        .into_par_iter()
        .filter_map(|i| {
            let m = stars.mass_msun[i] as f64;
            if !m.is_finite() || m <= 0.0 {
                return None;
            }
            let [dx, dy, dz] = snap.delta_kpc(
                [
                    stars.x_kpc[i] as f64,
                    stars.y_kpc[i] as f64,
                    stars.z_kpc[i] as f64,
                ],
                center,
            );
            let r2 = dx * dx + dy * dy + dz * dz;
            if r2.is_finite() && r2 <= r_bound2 {
                Some((r2, m))
            } else {
                None
            }
        })
        .collect();
    if star_rm2.is_empty() {
        // Fall back to all stars if none fell inside r_bound
        star_rm2 = (0..n_stars)
            .filter_map(|i| {
                let m = stars.mass_msun[i] as f64;
                if !m.is_finite() || m <= 0.0 {
                    return None;
                }
                let [dx, dy, dz] = snap.delta_kpc(
                    [
                        stars.x_kpc[i] as f64,
                        stars.y_kpc[i] as f64,
                        stars.z_kpc[i] as f64,
                    ],
                    center,
                );
                let r2 = dx * dx + dy * dy + dz * dz;
                if r2.is_finite() { Some((r2, m)) } else { None }
            })
            .collect();
    }
    let stellar_mass_msun: f64 = star_rm2.iter().map(|&(_, m)| m).sum();
    let r_half_star_kpc = weighted_half_mass_radius_sq(&mut star_rm2, stellar_mass_msun)
        .map_or(1.0_f64, |r| r.max(1e-3));

    // 3. Aperture & stellar bulk velocity within 2 * R_half (or user-requested aperture)
    let aperture_kpc = req
        .aperture_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| (2.0 * r_half_star_kpc).clamp(0.15, 60.0));
    let ap2 = aperture_kpc * aperture_kpc;

    let (svx, svy, svz, sm_ap) = (0..n_stars)
        .into_par_iter()
        .fold(
            || (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64),
            |mut acc, i| {
                let m = stars.mass_msun[i] as f64;
                if m > 0.0 && m.is_finite() {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [
                            stars.x_kpc[i] as f64,
                            stars.y_kpc[i] as f64,
                            stars.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    if dx * dx + dy * dy + dz * dz <= ap2 {
                        let vx = stars.vx_kms[i] as f64;
                        let vy = stars.vy_kms[i] as f64;
                        let vz = stars.vz_kms[i] as f64;
                        if vx.is_finite() && vy.is_finite() && vz.is_finite() {
                            acc.0 += m * vx;
                            acc.1 += m * vy;
                            acc.2 += m * vz;
                            acc.3 += m;
                        }
                    }
                }
                acc
            },
        )
        .reduce(
            || (0.0, 0.0, 0.0, 0.0),
            |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3),
        );
    let bulk_vel = if sm_ap > 0.0 {
        [svx / sm_ap, svy / sm_ap, svz / sm_ap]
    } else {
        [0.0, 0.0, 0.0]
    };

    // 4. Stellar angular momentum L_* within aperture -> orthonormal disk frame (x_hat, y_hat, l_hat)
    let (lx, ly, lz, m_ap_total) = (0..n_stars)
        .into_par_iter()
        .fold(
            || (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64),
            |mut acc, i| {
                let m = stars.mass_msun[i] as f64;
                if m > 0.0 && m.is_finite() {
                    let [rx, ry, rz] = snap.delta_kpc(
                        [
                            stars.x_kpc[i] as f64,
                            stars.y_kpc[i] as f64,
                            stars.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    if rx * rx + ry * ry + rz * rz <= ap2 {
                        let vx = stars.vx_kms[i] as f64 - bulk_vel[0];
                        let vy = stars.vy_kms[i] as f64 - bulk_vel[1];
                        let vz = stars.vz_kms[i] as f64 - bulk_vel[2];
                        if vx.is_finite() && vy.is_finite() && vz.is_finite() {
                            acc.0 += m * (ry * vz - rz * vy);
                            acc.1 += m * (rz * vx - rx * vz);
                            acc.2 += m * (rx * vy - ry * vx);
                            acc.3 += m;
                        }
                    }
                }
                acc
            },
        )
        .reduce(
            || (0.0, 0.0, 0.0, 0.0),
            |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2, a.3 + b.3),
        );
    let l_mag = (lx * lx + ly * ly + lz * lz).sqrt();
    let j_star_kpc_kms = if m_ap_total > 0.0 {
        l_mag / m_ap_total
    } else {
        0.0
    };
    let l_raw = if l_mag.is_finite() && l_mag > 1e-12 {
        [lx / l_mag, ly / l_mag, lz / l_mag]
    } else {
        [0.0, 0.0, 1.0]
    };
    let (x_hat, y_hat, l_hat) = orthonormal_disk_basis(l_raw);

    // 5. Enclosed total mass profile M_enc(<r) = M_baryons(<r) + M_DM_NFW(<r)
    let cosmo = snap.meta.cosmology_or_planck18();
    let (dm_m200c_used_msun, dm_r200c_kpc) = match req.m200c_msun {
        Some(m) if m.is_finite() && m > 0.0 => {
            (m, infer_rvir_from_m200c_cosmo(m, snap.meta.redshift, cosmo))
        }
        Some(m) if m.is_finite() && m == 0.0 => (0.0, safe_rvir.max(50.0)),
        _ => {
            if snap.meta.rvir_kpc.is_finite()
                && snap.meta.rvir_kpc > 15.0
                && (!snap.is_empty() || !stars.is_empty())
            {
                // Infer halo virial mass from R200c minus baryonic fraction (f_b = 0.157)
                (
                    infer_m200c_from_rvir_cosmo(snap.meta.rvir_kpc, snap.meta.redshift, cosmo)
                        * (1.0 - 0.157),
                    snap.meta.rvir_kpc.max(50.0),
                )
            } else {
                (0.0, safe_rvir.max(50.0))
            }
        }
    };
    let r_max_rot = if safe_box <= 5.0 {
        0.5 * safe_box.max(0.4)
    } else {
        (2.5 * r_half_star_kpc).clamp(15.0, 30.0)
    };
    let r_query_max = aperture_kpc.max(r_max_rot);
    let mass_profile = EnclosedMassProfile::build(
        snap,
        stars,
        center,
        dm_m200c_used_msun,
        dm_r200c_kpc,
        r_query_max,
    );

    // 6. Fused parallel per-star circularities, kappa_rot, histogram, reduced inertia tensor,
    //    AND stellar radial rotation curve / v/sigma(R) in a single pass over 0..n_stars.
    let n_rbins = req
        .radial_bins
        .unwrap_or(DEFAULT_ROT_CURVE_BINS)
        .clamp(6, 60);
    let z_disk_cut = (0.35 * r_max_rot).clamp(0.25, 10.0);
    let dr = r_max_rot / (n_rbins as f64);
    let inv_dr = 1.0 / dr;
    let r_max_rot2 = r_max_rot * r_max_rot;

    #[derive(Clone, Default)]
    struct RotBinAcc {
        m: f64,
        mean_r: f64,
        m2_r: f64,
        mean_phi: f64,
        m2_phi: f64,
        mean_z: f64,
        m2_z: f64,
        count: usize,
    }
    impl RotBinAcc {
        #[inline]
        fn push(&mut self, m: f64, vr: f64, vphi: f64, vz: f64) {
            if m <= 0.0 {
                return;
            }
            let new_m = self.m + m;
            let frac = m / new_m;

            let dr = vr - self.mean_r;
            self.mean_r += frac * dr;
            self.m2_r += m * dr * (vr - self.mean_r);

            let dp = vphi - self.mean_phi;
            self.mean_phi += frac * dp;
            self.m2_phi += m * dp * (vphi - self.mean_phi);

            let dz = vz - self.mean_z;
            self.mean_z += frac * dz;
            self.m2_z += m * dz * (vz - self.mean_z);

            self.m = new_m;
            self.count += 1;
        }
        #[inline]
        fn merge(&mut self, other: &Self) {
            if other.count == 0 || other.m <= 0.0 {
                return;
            }
            if self.count == 0 || self.m <= 0.0 {
                *self = other.clone();
                return;
            }
            let new_m = self.m + other.m;
            let inv_new_m = 1.0 / new_m;
            let w_factor = (self.m * other.m) * inv_new_m;
            let frac_b = other.m * inv_new_m;

            let dr = other.mean_r - self.mean_r;
            self.mean_r += dr * frac_b;
            self.m2_r += other.m2_r + dr * dr * w_factor;

            let dp = other.mean_phi - self.mean_phi;
            self.mean_phi += dp * frac_b;
            self.m2_phi += other.m2_phi + dp * dp * w_factor;

            let dz = other.mean_z - self.mean_z;
            self.mean_z += dz * frac_b;
            self.m2_z += other.m2_z + dz * dz * w_factor;

            self.m = new_m;
            self.count += other.count;
        }
        fn finalize(&self) -> (Option<f64>, Option<f64>, Option<f64>) {
            if self.count < 3 || self.m <= 0.0 {
                return (None, None, None);
            }
            let mp = self.mean_phi;
            let inv_m = 1.0 / self.m;
            let var_r = (self.m2_r * inv_m).max(0.0);
            let var_p = (self.m2_phi * inv_m).max(0.0);
            let var_z = (self.m2_z * inv_m).max(0.0);
            let sigma_1d = ((var_r + var_p + var_z) * (1.0 / 3.0)).sqrt();
            let v_over_sig = if sigma_1d > 1e-3 {
                Some(mp.abs() / sigma_1d)
            } else {
                None
            };
            (Some(mp), Some(sigma_1d), v_over_sig)
        }
    }

    struct StarFoldAcc {
        hist_mass: [f64; CIRC_HIST_BINS],
        hist_count: [usize; CIRC_HIST_BINS],
        m_total: f64,
        m_above_07: f64,
        m_below_neg07: f64,
        m_below_0: f64,
        k_tot: f64,
        k_rot: f64,
        n_ap: usize,
        inertia: [[f64; 3]; 3],
        inertia_m: f64,
        rot_bins: Vec<RotBinAcc>,
    }
    let make_star_acc = || StarFoldAcc {
        hist_mass: [0.0; CIRC_HIST_BINS],
        hist_count: [0; CIRC_HIST_BINS],
        m_total: 0.0,
        m_above_07: 0.0,
        m_below_neg07: 0.0,
        m_below_0: 0.0,
        k_tot: 0.0,
        k_rot: 0.0,
        n_ap: 0,
        inertia: [[0.0; 3]; 3],
        inertia_m: 0.0,
        rot_bins: vec![RotBinAcc::default(); n_rbins],
    };

    let bin_width = (CIRC_HIST_MAX - CIRC_HIST_MIN) / (CIRC_HIST_BINS as f64);
    let inv_bin_width = 1.0 / bin_width;
    let acc = (0..n_stars)
        .into_par_iter()
        .fold(make_star_acc, |mut a, i| {
            let m = stars.mass_msun[i] as f64;
            if !m.is_finite() || m <= 0.0 {
                return a;
            }
            let [rx, ry, rz] = snap.delta_kpc(
                [
                    stars.x_kpc[i] as f64,
                    stars.y_kpc[i] as f64,
                    stars.z_kpc[i] as f64,
                ],
                center,
            );
            let r2 = rx * rx + ry * ry + rz * rz;
            let in_ap = r2 <= ap2 && r2 > 1e-12;

            // Project z in disk frame early to see if star contributes to rotation curve
            let zd = rx * l_hat[0] + ry * l_hat[1] + rz * l_hat[2];
            let in_z_disk = zd.is_finite() && zd.abs() <= z_disk_cut;
            if !in_ap && !in_z_disk {
                return a;
            }

            let vx = stars.vx_kms[i] as f64 - bulk_vel[0];
            let vy = stars.vy_kms[i] as f64 - bulk_vel[1];
            let vz = stars.vz_kms[i] as f64 - bulk_vel[2];
            if !vx.is_finite() || !vy.is_finite() || !vz.is_finite() {
                return a;
            }

            // Disk-frame coordinates
            let xd = rx * x_hat[0] + ry * x_hat[1] + rz * x_hat[2];
            let yd = rx * y_hat[0] + ry * y_hat[1] + rz * y_hat[2];
            let rc2 = xd * xd + yd * yd;

            if in_ap {
                let r = r2.sqrt();
                // Reduced 3D inertia tensor in disk frame (eigenvalues are rotation-invariant)
                let w_in = m / r2;
                a.inertia[0][0] += w_in * xd * xd;
                a.inertia[0][1] += w_in * xd * yd;
                a.inertia[0][2] += w_in * xd * zd;
                a.inertia[1][1] += w_in * yd * yd;
                a.inertia[1][2] += w_in * yd * zd;
                a.inertia[2][2] += w_in * zd * zd;
                a.inertia_m += m;

                // Specific angular momentum projected onto disk normal
                let jx = ry * vz - rz * vy;
                let jy = rz * vx - rx * vz;
                let jz_vec = rx * vy - ry * vx;
                let j_z = jx * l_hat[0] + jy * l_hat[1] + jz_vec * l_hat[2];

                let v_circ = mass_profile.v_circ_kms(r);
                let j_circ = (r * v_circ).max(1e-9);
                let eps = (j_z / j_circ).clamp(-1.5, 1.5);

                a.m_total += m;
                a.n_ap += 1;
                if eps > 0.7 {
                    a.m_above_07 += m;
                }
                if eps < -0.7 {
                    a.m_below_neg07 += m;
                }
                if eps < 0.0 {
                    a.m_below_0 += m;
                }

                // Sales+10 kappa_rot = (1/K) * sum(0.5 * m * (j_z / R)^2)
                let v2 = vx * vx + vy * vy + vz * vz;
                a.k_tot += 0.5 * m * v2;
                if rc2 > 1e-12 {
                    a.k_rot += 0.5 * m * (j_z * j_z) / rc2;
                }

                if (CIRC_HIST_MIN..=CIRC_HIST_MAX).contains(&eps) {
                    let bin = (((eps - CIRC_HIST_MIN) * inv_bin_width).floor() as usize)
                        .min(CIRC_HIST_BINS - 1);
                    a.hist_mass[bin] += m;
                    a.hist_count[bin] += 1;
                }
            }

            if in_z_disk && rc2.is_finite() && rc2 > 1e-12 && rc2 < r_max_rot2 {
                let rc = rc2.sqrt();
                let vxd = vx * x_hat[0] + vy * x_hat[1] + vz * x_hat[2];
                let vyd = vx * y_hat[0] + vy * y_hat[1] + vz * y_hat[2];
                let vzd = vx * l_hat[0] + vy * l_hat[1] + vz * l_hat[2];
                let inv_rc = 1.0 / rc;
                let vr = (xd * vxd + yd * vyd) * inv_rc;
                let vphi = (xd * vyd - yd * vxd) * inv_rc;
                let b = ((rc * inv_dr).floor() as usize).min(n_rbins - 1);
                a.rot_bins[b].push(m, vr, vphi, vzd);
            }

            a
        })
        .reduce(make_star_acc, |mut a, b| {
            for k in 0..CIRC_HIST_BINS {
                a.hist_mass[k] += b.hist_mass[k];
                a.hist_count[k] += b.hist_count[k];
            }
            a.m_total += b.m_total;
            a.m_above_07 += b.m_above_07;
            a.m_below_neg07 += b.m_below_neg07;
            a.m_below_0 += b.m_below_0;
            a.k_tot += b.k_tot;
            a.k_rot += b.k_rot;
            a.n_ap += b.n_ap;
            for r in 0..3 {
                for c in 0..3 {
                    a.inertia[r][c] += b.inertia[r][c];
                }
            }
            a.inertia_m += b.inertia_m;
            for k in 0..n_rbins {
                a.rot_bins[k].merge(&b.rot_bins[k]);
            }
            a
        });
    let star_bins = acc.rot_bins;

    let m_norm = acc.m_total.max(1e-30);
    let circ_above_07_frac = (acc.m_above_07 / m_norm).clamp(0.0, 1.0);
    let circ_below_neg07_frac = (acc.m_below_neg07 / m_norm).clamp(0.0, 1.0);
    let circ_above_07_minus_below_neg07 = (circ_above_07_frac - circ_below_neg07_frac).clamp(-1.0, 1.0);
    let circ_twice_below_0_frac = (2.0 * acc.m_below_0 / m_norm).clamp(0.0, 1.0);
    let kappa_rot = if acc.k_tot > 0.0 {
        (acc.k_rot / acc.k_tot).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Solve reduced 3D inertia tensor eigenvalues
    let (b_over_a, c_over_a, triaxiality) = if acc.inertia_m > 0.0 {
        let mut t = acc.inertia;
        t[1][0] = t[0][1];
        t[2][0] = t[0][2];
        t[2][1] = t[1][2];
        let inv_inertia_m = 1.0 / acc.inertia_m;
        for row in &mut t {
            for v in row.iter_mut() {
                *v *= inv_inertia_m;
            }
        }
        let ev = symmetric_3x3_eigenvalues(t);
        let l1 = ev[0].max(1e-18);
        let l2 = ev[1].max(0.0);
        let l3 = ev[2].max(0.0);
        let ba = (l2 / l1).sqrt().clamp(0.0, 1.0);
        let ca = (l3 / l1).sqrt().clamp(0.0, 1.0);
        let denom = 1.0 - ca * ca;
        let triax = if denom > 1e-9 {
            ((1.0 - ba * ba) / denom).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (ba, ca, triax)
    } else {
        (1.0, 1.0, 0.0)
    };

    let hist_mass_sum: f64 = acc.hist_mass.iter().sum::<f64>().max(1e-30);
    let inv_hist_mass_sum = 1.0 / hist_mass_sum;
    let mut circularity_hist = Vec::with_capacity(CIRC_HIST_BINS);
    for k in 0..CIRC_HIST_BINS {
        let eps_min = CIRC_HIST_MIN + (k as f64) * bin_width;
        let eps_max = eps_min + bin_width;
        let mass_frac = acc.hist_mass[k] * inv_hist_mass_sum;
        circularity_hist.push(CircularityBin {
            eps_min,
            eps_max,
            eps_center: 0.5 * (eps_min + eps_max),
            pdf: mass_frac * inv_bin_width,
            mass_frac,
            count: acc.hist_count[k],
        });
    }

    // 7. Radial rotation curve & v/sigma(R) for cold/warm gas
    let gas_bins = (0..snap.len())
        .into_par_iter()
        .fold(
            || vec![RotBinAcc::default(); n_rbins],
            |mut bins, i| {
                let t = snap.temp_k[i] as f64;
                if !t.is_finite() || t > 1.0e5 {
                    return bins;
                }
                let m = snap.mass_msun[i] as f64;
                if !m.is_finite() || m <= 0.0 {
                    return bins;
                }
                let [rx, ry, rz] = snap.delta_kpc(
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ],
                    center,
                );
                let zd = rx * l_hat[0] + ry * l_hat[1] + rz * l_hat[2];
                if !zd.is_finite() || zd.abs() > z_disk_cut {
                    return bins;
                }
                let xd = rx * x_hat[0] + ry * x_hat[1] + rz * x_hat[2];
                let yd = rx * y_hat[0] + ry * y_hat[1] + rz * y_hat[2];
                let rc2 = xd * xd + yd * yd;
                if !rc2.is_finite() || rc2 <= 1e-12 || rc2 >= r_max_rot2 {
                    return bins;
                }
                let vx = snap.vx_kms[i] as f64 - bulk_vel[0];
                let vy = snap.vy_kms[i] as f64 - bulk_vel[1];
                let vz = snap.vz_kms[i] as f64 - bulk_vel[2];
                if !vx.is_finite() || !vy.is_finite() || !vz.is_finite() {
                    return bins;
                }
                let rc = rc2.sqrt();
                let vxd = vx * x_hat[0] + vy * x_hat[1] + vz * x_hat[2];
                let vyd = vx * y_hat[0] + vy * y_hat[1] + vz * y_hat[2];
                let vzd = vx * l_hat[0] + vy * l_hat[1] + vz * l_hat[2];
                let inv_rc = 1.0 / rc;
                let vr = (xd * vxd + yd * vyd) * inv_rc;
                let vphi = (xd * vyd - yd * vxd) * inv_rc;
                let b = ((rc * inv_dr).floor() as usize).min(n_rbins - 1);
                bins[b].push(m, vr, vphi, vzd);
                bins
            },
        )
        .reduce(
            || vec![RotBinAcc::default(); n_rbins],
            |mut a, b| {
                for k in 0..n_rbins {
                    a[k].merge(&b[k]);
                }
                a
            },
        );

    let mut rotation_curve = Vec::with_capacity(n_rbins);
    let mut v_max_kms = 0.0_f64;
    for k in 0..n_rbins {
        let r_min_kpc = (k as f64) * dr;
        let r_max_kpc = r_min_kpc + dr;
        let r_mid_kpc = 0.5 * (r_min_kpc + r_max_kpc);
        let v_circ_kms = mass_profile.v_circ_kms(r_mid_kpc);
        if v_circ_kms > v_max_kms {
            v_max_kms = v_circ_kms;
        }
        let (sv, ss, svs) = star_bins[k].finalize();
        let (gv, gs, gvs) = gas_bins[k].finalize();
        rotation_curve.push(RotationCurveBin {
            r_min_kpc,
            r_max_kpc,
            r_mid_kpc,
            v_circ_kms,
            star_v_rot_kms: sv,
            star_sigma_kms: ss,
            star_v_over_sigma: svs,
            star_count: star_bins[k].count,
            gas_v_rot_kms: gv,
            gas_sigma_kms: gs,
            gas_v_over_sigma: gvs,
            gas_count: gas_bins[k].count,
        });
    }

    GalaxyKinematicsResult {
        snapshot_name: snap.meta.name.clone(),
        redshift: snap.meta.redshift,
        stars_synthesized,
        num_stars_total: n_stars,
        num_stars_aperture: acc.n_ap,
        stellar_mass_msun,
        stellar_mass_aperture_msun: acc.m_total,
        r_half_star_kpc,
        aperture_kpc,
        dm_m200c_used_msun,
        center_kpc: center,
        bulk_vel_kms: bulk_vel,
        l_hat,
        x_hat,
        y_hat,
        circ_above_07_frac,
        circ_above_07_minus_below_neg07,
        circ_twice_below_0_frac,
        kappa_rot,
        j_star_kpc_kms,
        b_over_a,
        c_over_a,
        triaxiality,
        v_max_kms,
        circularity_hist,
        rotation_curve,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// O(N) weighted quickselect on squared radii `(r^2, mass)`, returning `Some(sqrt(r_half^2))`.
fn weighted_half_mass_radius_sq(rm2: &mut [(f64, f64)], total_mass: f64) -> Option<f64> {
    if rm2.is_empty() || total_mass <= 0.0 {
        return None;
    }
    let mut target = 0.5 * total_mass;
    let mut slice = &mut rm2[..];
    while slice.len() > 16 {
        let mid = slice.len() / 2;
        slice.select_nth_unstable_by(mid, |a, b| a.0.total_cmp(&b.0));
        let left_mass: f64 = slice[..mid].iter().map(|&(_, m)| m).sum();
        let pivot_r2 = slice[mid].0;
        let pivot_m = slice[mid].1;
        if left_mass >= target {
            slice = &mut slice[..mid];
        } else if left_mass + pivot_m >= target {
            return Some(pivot_r2.max(0.0).sqrt());
        } else {
            target -= left_mass + pivot_m;
            slice = &mut slice[mid + 1..];
        }
    }
    slice.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut acc = 0.0_f64;
    for &(r2, m) in slice.iter() {
        acc += m;
        if acc >= target {
            return Some(r2.max(0.0).sqrt());
        }
    }
    slice.last().map(|&(r2, _)| r2.max(0.0).sqrt())
}

fn empty_kinematics_result(
    snap: &GasSnapshot,
    stars_synthesized: bool,
    elapsed_ms: f64,
) -> GalaxyKinematicsResult {
    let bin_width = (CIRC_HIST_MAX - CIRC_HIST_MIN) / (CIRC_HIST_BINS as f64);
    let circularity_hist = (0..CIRC_HIST_BINS)
        .map(|k| {
            let eps_min = CIRC_HIST_MIN + (k as f64) * bin_width;
            let eps_max = eps_min + bin_width;
            CircularityBin {
                eps_min,
                eps_max,
                eps_center: 0.5 * (eps_min + eps_max),
                pdf: 0.0,
                mass_frac: 0.0,
                count: 0,
            }
        })
        .collect();
    GalaxyKinematicsResult {
        snapshot_name: snap.meta.name.clone(),
        redshift: snap.meta.redshift,
        stars_synthesized,
        num_stars_total: 0,
        num_stars_aperture: 0,
        stellar_mass_msun: 0.0,
        stellar_mass_aperture_msun: 0.0,
        r_half_star_kpc: 0.0,
        aperture_kpc: 0.0,
        dm_m200c_used_msun: 0.0,
        center_kpc: snap.effective_center_kpc(),
        bulk_vel_kms: [0.0, 0.0, 0.0],
        l_hat: snap.meta.lhat,
        x_hat: snap.meta.xhat,
        y_hat: snap.meta.yhat,
        circ_above_07_frac: 0.0,
        circ_above_07_minus_below_neg07: 0.0,
        circ_twice_below_0_frac: 0.0,
        kappa_rot: 0.0,
        j_star_kpc_kms: 0.0,
        b_over_a: 1.0,
        c_over_a: 1.0,
        triaxiality: 0.0,
        v_max_kms: 0.0,
        circularity_hist,
        rotation_curve: Vec::new(),
        elapsed_ms,
    }
}

use crate::math_util::{cross3, norm3};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    fn make_empty_gas_snap(stars: StarParticles, rvir_kpc: f64) -> GasSnapshot {
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "synthetic-test".into(),
                format: SimFormat::Synthetic,
                num_cells: 0,
                redshift: 0.0,
                box_size_kpc: 100.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc,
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
            x_kpc: Vec::new(),
            y_kpc: Vec::new(),
            z_kpc: Vec::new(),
            vx_kms: Vec::new(),
            vy_kms: Vec::new(),
            vz_kms: Vec::new(),
            nh_cm3: Vec::new(),
            temp_k: Vec::new(),
            metallicity_zsun: Vec::new(),
            hsml_kpc: Vec::new(),
            mass_msun: Vec::new(),
            x_hi: Vec::new(),
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: Some(stars),
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn analytical_thin_rotating_exponential_disk_kinematics() {
        // 5,000 stars in a cold thin exponential disk (Rd = 4 kpc, hz = 0.25 kpc)
        // orbiting self-consistently in its own enclosed stellar potential (m200c = 0).
        let n = 5_000usize;
        let rd = 4.0_f64;
        let hz = 0.25_f64;
        let m_tot = 5.0e10_f64;
        let m_each = m_tot / n as f64;
        let mut rng = SplitMix64::new(2026_3001);

        let mut radii = Vec::with_capacity(n);
        let mut pos = Vec::with_capacity(n);
        for _ in 0..n {
            let u1 = rng.next_f64().max(1e-7);
            let u2 = rng.next_f64().max(1e-7);
            let r_cyl = (rd * (-(u1 * u2).ln())).min(25.0);
            let phi = rng.next_f64() * TAU;
            let z = rng.next_gaussian() * hz;
            let x = r_cyl * phi.cos();
            let y = r_cyl * phi.sin();
            let r3d = (x * x + y * y + z * z).sqrt();
            radii.push(r3d);
            pos.push((x, y, z, phi, r3d));
        }
        let mut sorted_r = radii.clone();
        sorted_r.sort_by(|a, b| a.partial_cmp(b).unwrap());

        let mut stars = StarParticles::default();
        for (x, y, z, phi, r3d) in pos {
            let idx = sorted_r.partition_point(|&rv| rv <= r3d).max(1);
            let m_enc = (idx as f64) * m_each;
            let v_circ = (G_KPC_KMS2_PER_MSUN * m_enc / r3d.max(1e-3)).sqrt();
            let vx = -v_circ * phi.sin() + rng.next_gaussian() * 8.0;
            let vy = v_circ * phi.cos() + rng.next_gaussian() * 8.0;
            let vz = rng.next_gaussian() * 6.0;

            stars.x_kpc.push(x as f32);
            stars.y_kpc.push(y as f32);
            stars.z_kpc.push(z as f32);
            stars.hsml_kpc.push(0.2);
            stars.lum_g.push(1.0);
            stars.lum_r.push(1.0);
            stars.lum_i.push(1.0);
            stars.vx_kms.push(vx as f32);
            stars.vy_kms.push(vy as f32);
            stars.vz_kms.push(vz as f32);
            stars.mass_msun.push(m_each as f32);
            stars.age_gyr.push(3.0);
            stars.metallicity_zsun.push(1.0);
        }

        let snap = make_empty_gas_snap(stars, 200.0);
        let res = compute_galaxy_kinematics(
            &snap,
            &GalaxyKinematicsRequest {
                aperture_kpc: Some(25.0),
                m200c_msun: Some(0.0),
                radial_bins: Some(16),
            },
        );

        assert!(!res.stars_synthesized);
        assert!(
            res.circ_above_07_frac > 0.85,
            "thin disk f_disk should exceed 0.85, got {:.4}",
            res.circ_above_07_frac
        );
        assert!(
            res.kappa_rot > 0.80,
            "thin disk kappa_rot should exceed 0.80, got {:.4}",
            res.kappa_rot
        );
        assert!(
            res.c_over_a < 0.25,
            "thin disk c/a should be < 0.25, got {:.4}",
            res.c_over_a
        );
        assert!(
            res.b_over_a > 0.90,
            "axisymmetric disk b/a should be > 0.90, got {:.4}",
            res.b_over_a
        );
        assert!(res.l_hat[2].abs() > 0.99);
        assert_eq!(res.circularity_hist.len(), CIRC_HIST_BINS);
        let csv = res.to_csv();
        assert!(csv.contains("SECTION: circularity_histogram"));
        assert!(csv.contains("SECTION: rotation_curve"));
    }

    #[test]
    fn analytical_isotropic_plummer_sphere_kinematics() {
        // 5,000 stars in an isotropic Plummer sphere (a = 3.0 kpc, M = 5e10 Msun)
        // with isotropic velocity dispersion sigma^2(r) = G M / (6 sqrt(r^2 + a^2)).
        let n = 5_000usize;
        let a_scale = 3.0_f64;
        let m_tot = 5.0e10_f64;
        let m_each = m_tot / n as f64;
        let mut rng = SplitMix64::new(2026_3002);

        let mut stars = StarParticles::default();
        for _ in 0..n {
            let u = rng.next_f64().clamp(1e-5, 0.992);
            let r = (a_scale / (u.powf(-2.0 / 3.0) - 1.0).sqrt()).min(35.0);
            let cos_t = 2.0 * rng.next_f64() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
            let phi = rng.next_f64() * TAU;
            let x = r * sin_t * phi.cos();
            let y = r * sin_t * phi.sin();
            let z = r * cos_t;

            let sigma = (G_KPC_KMS2_PER_MSUN * m_tot / (6.0 * (r * r + a_scale * a_scale).sqrt()))
                .sqrt();
            let vx = rng.next_gaussian() * sigma;
            let vy = rng.next_gaussian() * sigma;
            let vz = rng.next_gaussian() * sigma;

            stars.x_kpc.push(x as f32);
            stars.y_kpc.push(y as f32);
            stars.z_kpc.push(z as f32);
            stars.hsml_kpc.push(0.2);
            stars.lum_g.push(1.0);
            stars.lum_r.push(1.0);
            stars.lum_i.push(1.0);
            stars.vx_kms.push(vx as f32);
            stars.vy_kms.push(vy as f32);
            stars.vz_kms.push(vz as f32);
            stars.mass_msun.push(m_each as f32);
            stars.age_gyr.push(10.0);
            stars.metallicity_zsun.push(0.8);
        }

        let snap = make_empty_gas_snap(stars, 200.0);
        let res = compute_galaxy_kinematics(
            &snap,
            &GalaxyKinematicsRequest {
                aperture_kpc: Some(30.0),
                m200c_msun: Some(0.0),
                radial_bins: Some(16),
            },
        );

        assert!(
            res.circ_above_07_frac < 0.15,
            "Plummer sphere f_disk should be < 0.15, got {:.4}",
            res.circ_above_07_frac
        );
        assert!(
            res.b_over_a > 0.85,
            "Plummer sphere b/a should be > 0.85, got {:.4}",
            res.b_over_a
        );
        assert!(
            res.c_over_a > 0.85,
            "Plummer sphere c/a should be > 0.85, got {:.4}",
            res.c_over_a
        );
        assert!(
            res.circ_twice_below_0_frac > 0.80,
            "Plummer sphere f_bulge should be > 0.80, got {:.4}",
            res.circ_twice_below_0_frac
        );
    }

    #[test]
    fn demo_cgm_works_out_of_the_box() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(12_000)).unwrap();
        let res = compute_galaxy_kinematics(&snap, &GalaxyKinematicsRequest::default());
        assert!(res.num_stars_aperture > 100);
        assert!(res.circ_above_07_frac > 0.25 && res.circ_above_07_frac < 0.99);
        assert!(res.kappa_rot > 0.35);
        assert!(res.c_over_a > 0.05 && res.c_over_a < 0.9);
        assert!(!res.rotation_curve.is_empty());
    }

    #[test]
    fn explicit_m200c_derives_consistent_r200c() {
        for &z in &[0.0_f64, 0.5, 2.0] {
            let r_in = 220.0;
            let m = infer_m200c_from_rvir(r_in, z);
            let r_back = infer_rvir_from_m200c(m, z);
            assert!(
                (r_back - r_in).abs() < 1e-10,
                "round-trip rvir mismatch at z={z}: {r_back} vs {r_in}"
            );
        }

        let mut snap_a = GasSnapshot::load_preset("demo-cgm", Some(6_000)).unwrap();
        let mut snap_b = snap_a.clone();
        snap_a.meta.rvir_kpc = 220.0;
        snap_b.meta.rvir_kpc = 0.0; // previously fell back to 50.0 kpc even with explicit m200c_msun

        let req = GalaxyKinematicsRequest {
            m200c_msun: Some(1.0e12),
            ..Default::default()
        };
        let res_a = compute_galaxy_kinematics(&snap_a, &req);
        let res_b = compute_galaxy_kinematics(&snap_b, &req);
        assert_eq!(res_a.rotation_curve.len(), res_b.rotation_curve.len());
        for (pa, pb) in res_a.rotation_curve.iter().zip(res_b.rotation_curve.iter()) {
            assert!(
                (pa.v_circ_kms - pb.v_circ_kms).abs() < 1e-9,
                "v_circ mismatch when explicit m200c_msun is supplied: {} vs {}",
                pa.v_circ_kms,
                pb.v_circ_kms
            );
        }
        assert!((res_a.circ_above_07_frac - res_b.circ_above_07_frac).abs() < 1e-12);
    }

    #[test]
    fn galaxy_kinematics_ignores_non_finite_star_and_gas_velocities() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(6_000)).unwrap();
        // Inject NaN and Inf velocities into stars inside the aperture and cold gas cells
        if let Some(ref mut stars) = snap.stars {
            assert!(stars.len() > 10);
            stars.vx_kms[0] = f32::NAN;
            stars.vy_kms[1] = f32::INFINITY;
            stars.vz_kms[2] = f32::NEG_INFINITY;
        }
        snap.temp_k[0] = 1.0e4;
        snap.vx_kms[0] = f32::NAN;
        snap.temp_k[1] = 1.0e4;
        snap.vy_kms[1] = f32::INFINITY;

        let res = compute_galaxy_kinematics(&snap, &GalaxyKinematicsRequest::default());
        assert!(res.j_star_kpc_kms.is_finite());
        assert!(res.l_hat.iter().all(|v| v.is_finite()));
        assert!(res.circ_above_07_frac.is_finite());
        assert!(res.kappa_rot.is_finite());
        assert!(res.b_over_a.is_finite() && res.c_over_a.is_finite());
        assert!(res.circularity_hist.iter().all(|b| b.mass_frac.is_finite()));
        for pt in &res.rotation_curve {
            assert!(pt.v_circ_kms.is_finite());
            if let Some(v) = pt.star_v_rot_kms {
                assert!(v.is_finite());
            }
            if let Some(v) = pt.gas_v_rot_kms {
                assert!(v.is_finite());
            }
            if let Some(v) = pt.star_sigma_kms {
                assert!(v.is_finite());
            }
            if let Some(v) = pt.gas_sigma_kms {
                assert!(v.is_finite());
            }
        }
    }

    #[test]
    fn enclosed_mass_profile_aperture_filter_and_precomputed_nfw_parity() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(8_000)).unwrap();
        let stars = snap.stars.as_ref().expect("demo-cgm should have stars");
        let center = [0.0, 0.0, 0.0];
        let dm_m200c = 1.2e12;
        let dm_r200c = 220.0;
        let r_query_max = 30.0;

        let full = EnclosedMassProfile::build(
            &snap,
            stars,
            center,
            dm_m200c,
            dm_r200c,
            f64::INFINITY,
        );
        let bounded = EnclosedMassProfile::build(
            &snap,
            stars,
            center,
            dm_m200c,
            dm_r200c,
            r_query_max,
        );

        // On a CGM snapshot, bounding by r_query_max excludes outer CGM cells.
        assert!(
            bounded.radii_kpc.len() < full.radii_kpc.len(),
            "expected bounded table ({}) < full table ({})",
            bounded.radii_kpc.len(),
            full.radii_kpc.len()
        );

        for &r in &[0.0, 0.1, 1.0, 5.0, 12.5, 25.0, 30.0] {
            let m_full = full.mass_enclosed(r);
            let m_bounded = bounded.mass_enclosed(r);
            let rel = (m_bounded - m_full).abs() / m_full.abs().max(1.0);
            assert!(
                rel <= 1e-12,
                "mass_enclosed mismatch at r={r}: bounded={m_bounded} vs full={m_full} (rel={rel})"
            );

            let v_full = full.v_circ_kms(r);
            let v_bounded = bounded.v_circ_kms(r);
            let v_rel = (v_bounded - v_full).abs() / v_full.abs().max(1.0);
            assert!(
                v_rel <= 1e-12,
                "v_circ_kms mismatch at r={r}: bounded={v_bounded} vs full={v_full} (rel={v_rel})"
            );
        }

        // Verify precomputed NFW term matches direct nfw_enclosed_mass to <= 1e-12
        let empty_stars = StarParticles::default();
        let empty_snap = make_empty_gas_snap(empty_stars.clone(), 200.0);
        let nfw_only = EnclosedMassProfile::build(
            &empty_snap,
            &empty_stars,
            center,
            dm_m200c,
            dm_r200c,
            r_query_max,
        );
        for &r in &[0.05, 0.5, 2.0, 10.0, 30.0, 150.0, 220.0] {
            let expected = nfw_enclosed_mass(r, dm_m200c, dm_r200c);
            let got = nfw_only.mass_enclosed(r);
            let rel = (got - expected).abs() / expected.abs().max(1.0);
            assert!(
                rel <= 1e-12,
                "precomputed NFW mismatch at r={r}: got={got} vs expected={expected} (rel={rel})"
            );
        }
    }

    #[test]
    fn test_galaxy_props_perf_golden_parity() {
        // 1. Verify infer_m200c_from_rvir and infer_rvir_from_m200c match textbook Planck18 formula <= 1e-12
        for &(rvir, z) in &[(120.0_f64, 0.0_f64), (220.0, 0.5), (340.0, 2.3)] {
            let h0_kms_kpc = crate::cosmology::PLANCK18_H0_KMS_MPC * 1.0e-3;
            let ez2 = crate::cosmology::PLANCK18_OMEGA_M * (1.0 + z).powi(3)
                + crate::cosmology::PLANCK18_OMEGA_L;
            let hz = h0_kms_kpc * ez2.sqrt();
            let rho_crit = (3.0 * hz * hz) / (8.0 * std::f64::consts::PI * G_KPC_KMS2_PER_MSUN);
            let m_ref = (4.0 / 3.0) * std::f64::consts::PI * rvir.powi(3) * 200.0 * rho_crit;
            let m_opt = infer_m200c_from_rvir(rvir, z);
            assert!((m_opt - m_ref).abs() / m_ref <= 1.0e-12);
            let r_back = infer_rvir_from_m200c(m_ref, z);
            assert!((r_back - rvir).abs() / rvir <= 1.0e-12);
        }

        // 2. Verify bulge cbrt/sqrt^2 algebraic identities match powf(-2/3) and powf(0.25) <= 1e-12
        for &u in &[1e-4_f64, 0.05, 0.35, 0.72, 0.99] {
            let r_ref = 1.0 / (u.powf(-2.0 / 3.0) - 1.0).sqrt();
            let u_cbrt = u.cbrt();
            let r_opt = 1.0 / (1.0 / (u_cbrt * u_cbrt) - 1.0).sqrt();
            assert!((r_opt - r_ref).abs() / r_ref <= 1.0e-12);

            let sig_ref = 1.0 / (1.0 + r_ref * r_ref).powf(0.25);
            let sig_opt = 1.0 / (1.0 + r_opt * r_opt).sqrt().sqrt();
            assert!((sig_opt - sig_ref).abs() / sig_ref <= 1.0e-12);
        }

        // 3. Verify synthesize_demo_disk_bulge_stars and CSV exporter produce finite, valid output
        let stars = synthesize_demo_disk_bulge_stars(512, 3.2, 210.0, 0.75, 4.0e10, 42);
        assert_eq!(stars.len(), 512);
        assert!(stars.x_kpc.iter().all(|v| v.is_finite()));
        assert!(stars.vx_kms.iter().all(|v| v.is_finite()));
        let snap = make_empty_gas_snap(stars, 210.0);
        let res = compute_galaxy_kinematics(&snap, &GalaxyKinematicsRequest::default());
        let csv = res.to_csv();
        assert!(csv.contains("# circ_above_07_frac,"));
        assert!(csv.contains("SECTION: rotation_curve"));
    }

    #[test]
    fn test_wave108a_galaxy_props_golden_parity() {
        // 1. Verify O(N) weighted quickselect on r^2 matches full sort to <= 1e-12
        let pairs: Vec<(f64, f64)> = (0..311)
            .map(|i| {
                let r = 0.05 + ((i * 97 + 29) % 311) as f64 * 0.08;
                let m = 1.0e5 * (1.0 + (i % 7) as f64 * 0.25);
                (r, m)
            })
            .collect();
        let total_m: f64 = pairs.iter().map(|&(_, m)| m).sum();
        let mut sorted = pairs.clone();
        sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut cum = 0.0;
        let mut ref_r_half = 0.0;
        for &(r, m) in &sorted {
            cum += m;
            if cum >= 0.5 * total_m {
                ref_r_half = r;
                break;
            }
        }
        let mut pairs_sq: Vec<(f64, f64)> = pairs.iter().map(|&(r, m)| (r * r, m)).collect();
        let opt_r_half = weighted_half_mass_radius_sq(&mut pairs_sq, total_m).unwrap();
        assert!(
            (opt_r_half - ref_r_half).abs() <= 1.0e-12 * ref_r_half.max(1.0),
            "r_half quickselect parity: opt={opt_r_half} ref={ref_r_half}"
        );

        // 2. Verify fused Pass 6+7 kinematics & rotation curve match independent disk-frame check
        let stars = synthesize_demo_disk_bulge_stars(1200, 3.0, 200.0, 0.78, 4.2e10, 0x108A);
        let snap = make_empty_gas_snap(stars, 220.0);
        let res = compute_galaxy_kinematics(
            &snap,
            &GalaxyKinematicsRequest {
                aperture_kpc: Some(15.0),
                m200c_msun: Some(1.0e12),
                radial_bins: Some(12),
            },
        );
        assert!(res.kappa_rot > 0.5 && res.kappa_rot <= 1.0);
        assert!(res.circ_above_07_frac > 0.4);
        assert_eq!(res.rotation_curve.len(), 12);
        let total_rot_stars: usize = res.rotation_curve.iter().map(|b| b.star_count).sum();
        assert!(total_rot_stars > 500);
        // Verify circularity histogram sums to 1.0 within 1e-12
        let hist_sum: f64 = res.circularity_hist.iter().map(|b| b.mass_frac).sum();
        assert!((hist_sum - 1.0).abs() <= 1.0e-12);
    }

    #[test]
    fn orthonormal_disk_basis_handles_inf_and_nan() {
        for bad in [[f64::INFINITY, 0.0, 0.0], [f64::NAN, 1.0, 0.0], [0.0, 0.0, 0.0]] {
            let (xh, yh, lh) = orthonormal_disk_basis(bad);
            assert!(xh.iter().chain(&yh).chain(&lh).all(|v| v.is_finite()));
            let det = xh[0] * (yh[1] * lh[2] - yh[2] * lh[1])
                - xh[1] * (yh[0] * lh[2] - yh[2] * lh[0])
                + xh[2] * (yh[0] * lh[1] - yh[1] * lh[0]);
            assert!((det - 1.0).abs() < 1e-12, "det must be +1, got {det}");
        }
    }

    #[test]
    fn real_stars_without_age_metallicity_and_nan_rvir_not_synthesized() {
        let mut stars = synthesize_demo_disk_bulge_stars(600, 3.0, 180.0, 0.8, 3.0e10, 0xCAFE);
        // Strip age_gyr and metallicity_zsun while keeping phase-space kinematics
        stars.age_gyr.clear();
        stars.metallicity_zsun.clear();
        assert!(stars.has_phase_space_kinematics());
        assert!(!stars.has_stellar_pops());

        let mut snap = make_empty_gas_snap(stars, 200.0);
        snap.meta.rvir_kpc = f64::NAN;
        snap.meta.redshift = f64::NAN;

        let res = compute_galaxy_kinematics(&snap, &GalaxyKinematicsRequest::default());
        assert!(
            !res.stars_synthesized,
            "real stars with (x,y,z,vx,vy,vz,mass) must not be silently replaced by synthetic disk"
        );
        assert!(res.r_half_star_kpc.is_finite() && res.r_half_star_kpc > 0.0);
        assert!(res.kappa_rot.is_finite());
        assert!(res.circ_above_07_frac.is_finite());
        assert!(res.j_star_kpc_kms.is_finite());
    }

    #[test]
    fn nfw_enclosed_mass_small_u_stability() {
        let m200 = 1.0e12;
        let r200 = 200.0;
        let m_tiny = nfw_enclosed_mass(1.0e-6, m200, r200);
        assert!(m_tiny.is_finite() && m_tiny > 0.0);
        let c200 = 10.0_f64;
        let x = 1.0e-6 / (r200 / c200);
        let expected = m200 * (0.5 * x * x) / (c200.ln_1p() - c200 / (1.0 + c200));
        let rel = (m_tiny - expected).abs() / expected;
        assert!(rel < 1.0e-4, "small-u NFW mass rel err {rel}");
    }
}
