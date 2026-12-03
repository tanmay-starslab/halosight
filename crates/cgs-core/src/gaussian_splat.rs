//! Astrophysical 3D Gaussian Splatting (Astro-3DGS) Core Engine.
//!
//! Implements scientifically exact, mass- and flux-conserving anisotropic 3D Gaussian
//! splatting for astrophysical simulations (SPH, GIZMO, AREPO/Voronoi, AMR) with:
//!
//! 1. **Exact 3D Anisotropic Gaussian Primitive ([`AstroGaussianSplat`]):**
//!    Each gas element, star particle, dust clump, or cosmic-web filament is parameterized
//!    by its 3D position $\boldsymbol{\mu}$, strictly positive principal $1\sigma$ semi-axes
//!    $\mathbf{s} = (s_x, s_y, s_z)$, unit quaternion orientation $\mathbf{q} = (x, y, z, w)$,
//!    physical weight $w$ ($M_\odot$, particle count, or $\mathrm{erg\,s^{-1}}$),
//!    thermodynamic metadata $(T, Z/Z_\odot)$, absorption opacity $\kappa$, and astrophysical
//!    [`SplatPhase`].
//! 2. **Exact Analytical 3D $\to$ 2D Covariance Projection (Zwicker et al. 2001 / EWA):**
//!    Under any orthonormal viewing rotation $R$, the exact line-of-sight integral of a
//!    normalized 3D Gaussian along viewing axis $\hat{z}$ is the 2D Gaussian with marginal
//!    covariance $\boldsymbol{\Sigma}_{2\mathrm{D}} = (R \boldsymbol{\Sigma}_{3\mathrm{D}} R^T)_{xy}$
//!    and analytic normalization $1 / (2\pi \sqrt{\det \boldsymbol{\Sigma}_{2\mathrm{D}}})$,
//!    guaranteeing $\iint_{\mathbb{R}^2} G_2(\mathbf{x}_\perp)\,dx\,dy = 1$ for any camera angle.
//! 3. **Dual Physically-Exact Projection Evaluators:**
//!    - [`render_optically_thin_map`]: order-independent additive column density / surface
//!      brightness projection conserving total mass or luminosity.
//!    - [`render_beer_lambert_map`]: depth-sorted front-to-back Beer-Lambert radiative transfer
//!      ($\alpha_i = 1 - e^{-\tau_i}$, $T_{i+1} = T_i (1 - \alpha_i)$) supporting pure absorbers
//!      ([`SplatPhase::Dust`]), optically thin emitters, and self-absorbing slabs.
//! 4. **Progressive Importance-Sorted Binary Pack Format (`CGSSPLT1`):**
//!    40-byte little-endian header with header & payload IEEE 802.3 CRC32 checksums, fixed
//!    64-byte splat records deterministically sorted by descending physical importance,
//!    bounded safety limits, and `O(k)` prefix streaming via [`read_splat_pack_prefix`].

use crate::packfile::crc32_ieee;
use crate::snapshot::GasSnapshot;
use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::f64::consts::PI;
use std::io::{self, Read, Write};
use thiserror::Error;

/// 8-byte magic header identifying the `CGSSPLT1` progressive splat pack format.
pub const SPLAT_PACK_MAGIC: [u8; 8] = *b"CGSSPLT1";

/// Current `CGSSPLT1` format version.
pub const SPLAT_PACK_VERSION: u16 = 1;

/// Fixed byte length of the `CGSSPLT1` file header (40 bytes, little-endian).
pub const SPLAT_PACK_HEADER_SIZE: usize = 40;

/// Fixed byte length of each serialized [`AstroGaussianSplat`] record (64 bytes, little-endian).
pub const SPLAT_RECORD_BYTES: u32 = 64;

/// Default maximum splat count accepted when reading a `CGSSPLT1` pack (50 million splats).
pub const DEFAULT_MAX_SPLAT_COUNT: u32 = 50_000_000;

/// Minimum strictly positive 1-sigma semi-axis clamp (kpc) to guarantee SPD covariances.
pub const MIN_SCALE_KPC: f64 = 1.0e-12;

/// Default elliptical cutoff radius in units of sigma for map projection.
pub const DEFAULT_CUTOFF_SIGMA: f64 = 6.0;

/// Errors returned by Astro-3DGS validation and `CGSSPLT1` serialization/deserialization.
#[derive(Debug, Error)]
pub enum SplatError {
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),
    #[error("invalid splat parameter: {0}")]
    InvalidSplat(String),
    #[error("invalid CGSSPLT1 magic header")]
    InvalidMagic,
    #[error("unsupported CGSSPLT1 version: {0}")]
    UnsupportedVersion(u16),
    #[error("unsupported CGSSPLT1 flags: 0x{0:04x}")]
    UnsupportedFlags(u16),
    #[error("invalid CGSSPLT1 record size: expected {expected}, got {actual}")]
    InvalidRecordSize { expected: u32, actual: u32 },
    #[error("splat count {count} exceeds configured limit {limit}")]
    SplatCountLimitExceeded { count: u32, limit: u32 },
    #[error("invalid splat phase discriminant: {0}")]
    InvalidPhase(u8),
    #[error("header CRC32 mismatch: expected 0x{expected:08x}, computed 0x{actual:08x}")]
    HeaderCrcMismatch { expected: u32, actual: u32 },
    #[error("payload CRC32 mismatch: expected 0x{expected:08x}, computed 0x{actual:08x}")]
    PayloadCrcMismatch { expected: u32, actual: u32 },
    #[error("truncated CGSSPLT1 stream: {0}")]
    Truncated(String),
    #[error("trailing bytes after CGSSPLT1 payload")]
    TrailingBytes,
    #[error("non-zero reserved bytes in CGSSPLT1 record")]
    NonZeroReserved,
}

/// Astrophysical component phase of a 3D Gaussian splat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum SplatPhase {
    /// Diffuse or dense astrophysical gas (ISM, CGM, ICM, IGM).
    Gas = 0,
    /// Stellar particle or stellar population clump.
    Star = 1,
    /// Pure absorbing dust lane / clump (contributes optical depth $\tau$ without optical emission).
    Dust = 2,
    /// Anisotropic cosmic-web filament, outflow, or tidal stream.
    Filament = 3,
}

impl SplatPhase {
    /// Convert a serialized `u8` discriminant into a [`SplatPhase`].
    #[inline]
    pub const fn from_u8(v: u8) -> Result<Self, SplatError> {
        match v {
            0 => Ok(Self::Gas),
            1 => Ok(Self::Star),
            2 => Ok(Self::Dust),
            3 => Ok(Self::Filament),
            other => Err(SplatError::InvalidPhase(other)),
        }
    }

    /// Return the canonical `u8` discriminant.
    #[inline]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }
}

/// Scientifically exact anisotropic 3D Gaussian splat primitive.
///
/// The quaternion [`Self::quat`] uses scalar-last `[x, y, z, w]` convention
/// (identity `[0.0, 0.0, 0.0, 1.0]`), matching WebGL2 / glTF / `gaussianSplatRenderer.js`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AstroGaussianSplat {
    /// 3D center position in physical kpc.
    pub position_kpc: [f32; 3],
    /// Strictly positive principal $1\sigma$ semi-axes `[sx, sy, sz]` in physical kpc.
    pub scale_kpc: [f32; 3],
    /// Unit quaternion `[x, y, z, w]` orienting local principal axes into world coordinates.
    pub quat: [f32; 4],
    /// Physical weight (mass in $M_\odot$, particle count, or luminosity in $\mathrm{erg\,s^{-1}}$).
    pub weight: f64,
    /// Physical temperature in Kelvin.
    pub temperature_k: f32,
    /// Metallicity in solar units ($Z / Z_\odot$).
    pub metallicity_zsun: f32,
    /// Dust / absorption opacity cross-section $\kappa$ (such that $\tau = \kappa \, w \, G_2$).
    pub opacity_kappa: f32,
    /// Astrophysical component phase.
    pub phase: SplatPhase,
}

/// Exact analytical 2D orthographic projection of an [`AstroGaussianSplat`] (Zwicker+01 / EWA).
///
/// Depth convention: `depth_z` increases away from the observer (smaller `depth_z` is closer
/// to the viewer / in front; larger `depth_z` is farther from the viewer / behind).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ProjectedGaussian2D {
    /// Projected 2D center `(x, y)` in camera/image plane coordinates (kpc).
    pub center: [f64; 2],
    /// Line-of-sight depth `z` in camera coordinates (kpc; smaller = closer to viewer).
    pub depth_z: f64,
    /// Marginal 2D covariance $\Sigma_{xx}$ ($\mathrm{kpc}^2$).
    pub cxx: f64,
    /// Marginal 2D covariance $\Sigma_{xy} = \Sigma_{yx}$ ($\mathrm{kpc}^2$).
    pub cxy: f64,
    /// Marginal 2D covariance $\Sigma_{yy}$ ($\mathrm{kpc}^2$).
    pub cyy: f64,
    /// Determinant $\det(\boldsymbol{\Sigma}_{2\mathrm{D}}) = \Sigma_{xx}\Sigma_{yy} - \Sigma_{xy}^2 > 0$.
    pub det: f64,
    /// Precision matrix ($\boldsymbol{\Sigma}_{2\mathrm{D}}^{-1}$) `xx` component ($\mathrm{kpc}^{-2}$).
    pub inv_xx: f64,
    /// Precision matrix ($\boldsymbol{\Sigma}_{2\mathrm{D}}^{-1}$) `xy` component ($\mathrm{kpc}^{-2}$).
    pub inv_xy: f64,
    /// Precision matrix ($\boldsymbol{\Sigma}_{2\mathrm{D}}^{-1}$) `yy` component ($\mathrm{kpc}^{-2}$).
    pub inv_yy: f64,
    /// Exact analytic 2D Gaussian normalization $1 / (2\pi \sqrt{\det \boldsymbol{\Sigma}_{2\mathrm{D}}})$ ($\mathrm{kpc}^{-2}$),
    /// ensuring $\iint_{\mathbb{R}^2} G_2(x, y)\,dx\,dy = 1$.
    pub norm_2d: f64,
    /// Major principal $1\sigma$ semi-axis of the projected 2D ellipse (kpc).
    pub sigma_major: f64,
    /// Minor principal $1\sigma$ semi-axis of the projected 2D ellipse (kpc).
    pub sigma_minor: f64,
}

impl ProjectedGaussian2D {
    /// Evaluate the normalized 2D Gaussian probability density $G_2(x, y)$ ($\mathrm{kpc}^{-2}$).
    #[inline]
    pub fn evaluate_density(&self, x: f64, y: f64) -> f64 {
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        let q = self.inv_xx * dx * dx + 2.0 * self.inv_xy * dx * dy + self.inv_yy * dy * dy;
        if q > 100.0 {
            return 0.0;
        }
        self.norm_2d * (-0.5 * q).exp()
    }

    /// Exact axis-aligned bounding box half-extents `(half_x, half_y)` (kpc) of the
    /// `n_sigma` Mahalanobis ellipse $(\mathbf{x} - \boldsymbol{\mu})^T \boldsymbol{\Sigma}^{-1} (\mathbf{x} - \boldsymbol{\mu}) \le n_\sigma^2$.
    #[inline]
    pub fn bounding_half_extents(&self, n_sigma: f64) -> (f64, f64) {
        let s = n_sigma.max(0.0);
        (s * self.cxx.max(0.0).sqrt(), s * self.cyy.max(0.0).sqrt())
    }
}

/// Normalize a scalar-last quaternion `[x, y, z, w]` in `f64`, falling back to identity
/// `[0.0, 0.0, 0.0, 1.0]` if degenerate or non-finite.
#[inline]
pub fn normalize_quat_f64(q: [f32; 4]) -> [f64; 4] {
    let x = q[0] as f64;
    let y = q[1] as f64;
    let z = q[2] as f64;
    let w = q[3] as f64;
    let norm_sq = x * x + y * y + z * z + w * w;
    if !norm_sq.is_finite() || norm_sq <= 1.0e-30 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let inv = norm_sq.sqrt().recip();
    [x * inv, y * inv, z * inv, w * inv]
}

/// Construct a unit scalar-last quaternion `[x, y, z, w]` from a 3D rotation axis and angle (radians).
pub fn quat_from_axis_angle(axis: [f64; 3], angle_rad: f64) -> [f32; 4] {
    let len = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    if !len.is_finite() || len <= 1.0e-30 || !angle_rad.is_finite() {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let half = 0.5 * angle_rad;
    let (s, c) = half.sin_cos();
    let inv = s / len;
    [
        (axis[0] * inv) as f32,
        (axis[1] * inv) as f32,
        (axis[2] * inv) as f32,
        c as f32,
    ]
}

/// Convert a scalar-last quaternion `[x, y, z, w]` into an exact orthonormal $3\times 3$
/// rotation matrix $R$ ($\det R = +1$, $R^T R = I$).
#[inline]
pub fn quat_to_rotation_matrix(q: [f32; 4]) -> [[f64; 3]; 3] {
    let [x, y, z, w] = normalize_quat_f64(q);
    let xx = x * x;
    let yy = y * y;
    let zz = z * z;
    let xy = x * y;
    let xz = x * z;
    let yz = y * z;
    let wx = w * x;
    let wy = w * y;
    let wz = w * z;
    [
        [1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)],
        [2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)],
        [2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy)],
    ]
}

/// Build an orthonormal $3\times 3$ rotation matrix from intrinsic Z-Y-X Euler angles (yaw, pitch, roll) in radians.
pub fn rotation_matrix_from_euler_zyx(yaw_z: f64, pitch_y: f64, roll_x: f64) -> [[f64; 3]; 3] {
    let (sz, cz) = yaw_z.sin_cos();
    let (sy, cy) = pitch_y.sin_cos();
    let (sx, cx) = roll_x.sin_cos();
    [
        [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
        [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
        [-sy, cy * sx, cy * cx],
    ]
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn mat3_mul_vec3(m: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    [dot3(m[0], v), dot3(m[1], v), dot3(m[2], v)]
}

impl AstroGaussianSplat {
    /// Construct an isotropic 3D Gaussian splat with identity orientation.
    pub fn isotropic(
        position_kpc: [f32; 3],
        sigma_kpc: f32,
        weight: f64,
        temperature_k: f32,
        metallicity_zsun: f32,
        opacity_kappa: f32,
        phase: SplatPhase,
    ) -> Self {
        Self {
            position_kpc,
            scale_kpc: [sigma_kpc, sigma_kpc, sigma_kpc],
            quat: [0.0, 0.0, 0.0, 1.0],
            weight,
            temperature_k,
            metallicity_zsun,
            opacity_kappa,
            phase,
        }
    }

    /// Validate that all splat fields are finite, principal scales are strictly positive,
    /// quaternion has non-zero norm, and opacity/temperature/metallicity are non-negative.
    pub fn validate(&self) -> Result<(), SplatError> {
        if !self.position_kpc.iter().all(|v| v.is_finite()) {
            return Err(SplatError::InvalidSplat(
                "position_kpc contains non-finite value".into(),
            ));
        }
        if !self.scale_kpc.iter().all(|v| v.is_finite() && *v > 0.0) {
            return Err(SplatError::InvalidSplat(
                "scale_kpc must be finite and strictly positive".into(),
            ));
        }
        if !self.quat.iter().all(|v| v.is_finite()) {
            return Err(SplatError::InvalidSplat(
                "quat contains non-finite value".into(),
            ));
        }
        let q_norm_sq = self.quat.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>();
        if q_norm_sq <= 1.0e-20 {
            return Err(SplatError::InvalidSplat(
                "quat must have non-zero norm".into(),
            ));
        }
        if !self.weight.is_finite() {
            return Err(SplatError::InvalidSplat("weight must be finite".into()));
        }
        if !self.temperature_k.is_finite() || self.temperature_k < 0.0 {
            return Err(SplatError::InvalidSplat(
                "temperature_k must be finite and non-negative".into(),
            ));
        }
        if !self.metallicity_zsun.is_finite() || self.metallicity_zsun < 0.0 {
            return Err(SplatError::InvalidSplat(
                "metallicity_zsun must be finite and non-negative".into(),
            ));
        }
        if !self.opacity_kappa.is_finite() || self.opacity_kappa < 0.0 {
            return Err(SplatError::InvalidSplat(
                "opacity_kappa must be finite and non-negative".into(),
            ));
        }
        Ok(())
    }

    /// Rotation-invariant physical importance score $w \cdot (s_x s_y s_z)^{2/3}$
    /// used to sort splats for progressive `CGSSPLT1` prefix streaming.
    #[inline]
    pub fn importance_score(&self) -> f64 {
        let sx = (self.scale_kpc[0] as f64).max(MIN_SCALE_KPC);
        let sy = (self.scale_kpc[1] as f64).max(MIN_SCALE_KPC);
        let sz = (self.scale_kpc[2] as f64).max(MIN_SCALE_KPC);
        let area_proxy = (sx * sy * sz).powf(2.0 / 3.0);
        self.weight.abs() * area_proxy
    }

    /// Exact 3D symmetric positive-definite covariance matrix
    /// $\boldsymbol{\Sigma}_{3\mathrm{D}} = R \, \mathrm{diag}(s_x^2, s_y^2, s_z^2) \, R^T$.
    pub fn covariance_3d(&self) -> [[f64; 3]; 3] {
        let r = quat_to_rotation_matrix(self.quat);
        let sx = (self.scale_kpc[0] as f64).max(MIN_SCALE_KPC);
        let sy = (self.scale_kpc[1] as f64).max(MIN_SCALE_KPC);
        let sz = (self.scale_kpc[2] as f64).max(MIN_SCALE_KPC);
        let d = [sx * sx, sy * sy, sz * sz];

        let mut c = [[0.0_f64; 3]; 3];
        for i in 0..3 {
            for j in i..3 {
                let val = r[i][0] * r[j][0] * d[0]
                    + r[i][1] * r[j][1] * d[1]
                    + r[i][2] * r[j][2] * d[2];
                c[i][j] = val;
                c[j][i] = val;
            }
        }
        c
    }

    /// Exact analytical 3D $\to$ 2D orthographic projection (Zwicker et al. 2001 / EWA)
    /// under an orthonormal viewing rotation matrix `view_rot`.
    ///
    /// Transforms $\boldsymbol{\mu}_{\mathrm{cam}} = R_{\mathrm{view}} \boldsymbol{\mu}$ and
    /// computes the exact marginal 2D covariance
    /// $\boldsymbol{\Sigma}_{2\mathrm{D}} = (R_{\mathrm{view}} \boldsymbol{\Sigma}_{3\mathrm{D}} R_{\mathrm{view}}^T)_{xy}$,
    /// its determinant, inverse, principal semi-axes, and exact analytic normalization
    /// $1 / (2\pi \sqrt{\det \boldsymbol{\Sigma}_{2\mathrm{D}}})$.
    pub fn project_orthographic(&self, view_rot: &[[f64; 3]; 3]) -> ProjectedGaussian2D {
        let pos = [
            self.position_kpc[0] as f64,
            self.position_kpc[1] as f64,
            self.position_kpc[2] as f64,
        ];
        let p_cam = mat3_mul_vec3(view_rot, pos);
        let cov3 = self.covariance_3d();

        let r0 = view_rot[0];
        let r1 = view_rot[1];
        let cov_r0 = mat3_mul_vec3(&cov3, r0);
        let cov_r1 = mat3_mul_vec3(&cov3, r1);

        let min_var = MIN_SCALE_KPC * MIN_SCALE_KPC;
        let min_det = min_var * min_var;
        let mut cxx = dot3(r0, cov_r0).max(min_var);
        let cxy = dot3(r0, cov_r1);
        let mut cyy = dot3(r1, cov_r1).max(min_var);

        let mut det = cxx * cyy - cxy * cxy;
        if !(det.is_finite() && det >= min_det) {
            // Regularize the 2D covariance isotropically so (cxx, cxy, cyy), det,
            // precision matrix, and norm_2d remain mutually exact and SPD.
            let trace = cxx + cyy;
            let deficit = (min_det - det).max(min_det);
            let quad_eps = 0.5 * (-trace + (trace * trace + 4.0 * deficit).sqrt());
            let eps = quad_eps.max(min_var).max(trace * 1.0e-12);
            cxx += eps;
            cyy += eps;
            det = cxx * cyy - cxy * cxy;
        }
        let inv_det = det.recip();
        let inv_xx = cyy * inv_det;
        let inv_xy = -cxy * inv_det;
        let inv_yy = cxx * inv_det;
        let norm_2d = 1.0 / (2.0 * PI * det.sqrt());

        let trace = cxx + cyy;
        let disc = (cxx - cyy).hypot(2.0 * cxy);
        let lambda_max = (0.5 * (trace + disc)).max(0.0);
        let lambda_min = (0.5 * (trace - disc)).max(0.0);

        ProjectedGaussian2D {
            center: [p_cam[0], p_cam[1]],
            depth_z: p_cam[2],
            cxx,
            cxy,
            cyy,
            det,
            inv_xx,
            inv_xy,
            inv_yy,
            norm_2d,
            sigma_major: lambda_max.sqrt(),
            sigma_minor: lambda_min.sqrt(),
        }
    }
}

/// Physical 2D projection map grid specification.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ProjectionGridSpec {
    /// Number of pixels along X.
    pub nx: usize,
    /// Number of pixels along Y.
    pub ny: usize,
    /// Minimum X coordinate of the map domain (kpc).
    pub x_min_kpc: f64,
    /// Maximum X coordinate of the map domain (kpc).
    pub x_max_kpc: f64,
    /// Minimum Y coordinate of the map domain (kpc).
    pub y_min_kpc: f64,
    /// Maximum Y coordinate of the map domain (kpc).
    pub y_max_kpc: f64,
    /// Elliptical evaluation cutoff radius in units of sigma (default `6.0`).
    pub cutoff_sigma: f64,
}

impl ProjectionGridSpec {
    /// Create a square grid centered at `(0, 0)` spanning `[-half_extent_kpc, +half_extent_kpc]`.
    pub fn centered(nx: usize, ny: usize, half_extent_kpc: f64) -> Self {
        let h = half_extent_kpc.abs().max(MIN_SCALE_KPC);
        Self {
            nx,
            ny,
            x_min_kpc: -h,
            x_max_kpc: h,
            y_min_kpc: -h,
            y_max_kpc: h,
            cutoff_sigma: DEFAULT_CUTOFF_SIGMA,
        }
    }

    /// Pixel width $\Delta x$ (kpc).
    #[inline]
    pub fn dx(&self) -> f64 {
        if self.nx == 0 {
            0.0
        } else {
            (self.x_max_kpc - self.x_min_kpc) / self.nx as f64
        }
    }

    /// Pixel height $\Delta y$ (kpc).
    #[inline]
    pub fn dy(&self) -> f64 {
        if self.ny == 0 {
            0.0
        } else {
            (self.y_max_kpc - self.y_min_kpc) / self.ny as f64
        }
    }

    /// Pixel area $\Delta x \, \Delta y$ ($\mathrm{kpc}^2$).
    #[inline]
    pub fn pixel_area(&self) -> f64 {
        self.dx() * self.dy()
    }
}

/// Output of [`render_optically_thin_map`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpticallyThinMapResult {
    pub nx: usize,
    pub ny: usize,
    pub dx_kpc: f64,
    pub dy_kpc: f64,
    /// Row-major (`ny * nx`) projected surface density / surface brightness map ($\text{weight} / \mathrm{kpc}^2$).
    pub map: Vec<f64>,
    /// Discrete surface integral $\sum_{i,j} I_{ij} \Delta x \Delta y$.
    pub integrated_weight: f64,
    /// Exact sum of input splat weights $\sum_k w_k$.
    pub input_total_weight: f64,
}

/// Output of [`render_beer_lambert_map`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BeerLambertMapResult {
    pub nx: usize,
    pub ny: usize,
    pub dx_kpc: f64,
    pub dy_kpc: f64,
    /// Row-major (`ny * nx`) dust-attenuated surface brightness / intensity map.
    pub intensity: Vec<f64>,
    /// Row-major (`ny * nx`) final line-of-sight transmittance $T(x, y) = e^{-\tau_{\mathrm{tot}}(x, y)} \in [0, 1]$.
    pub transmittance: Vec<f64>,
    /// Row-major (`ny * nx`) cumulative line-of-sight optical depth $\tau_{\mathrm{tot}}(x, y)$.
    pub optical_depth: Vec<f64>,
}

/// Compute the inclusive pixel index bounds `(ix_min, ix_max, iy_min, iy_max)` overlapped
/// by a projected Gaussian within `cutoff_sigma`, returning `None` if completely outside.
#[inline]
fn projected_pixel_bounds(
    proj: &ProjectedGaussian2D,
    grid: &ProjectionGridSpec,
    dx: f64,
    dy: f64,
) -> Option<(usize, usize, usize, usize)> {
    if grid.nx == 0 || grid.ny == 0 || dx <= 0.0 || dy <= 0.0 {
        return None;
    }
    let cutoff = if grid.cutoff_sigma.is_finite() && grid.cutoff_sigma > 0.0 {
        grid.cutoff_sigma
    } else {
        DEFAULT_CUTOFF_SIGMA
    };
    let (half_x, half_y) = proj.bounding_half_extents(cutoff);

    let x_lo = proj.center[0] - half_x;
    let x_hi = proj.center[0] + half_x;
    let y_lo = proj.center[1] - half_y;
    let y_hi = proj.center[1] + half_y;

    if x_hi < grid.x_min_kpc
        || x_lo > grid.x_max_kpc
        || y_hi < grid.y_min_kpc
        || y_lo > grid.y_max_kpc
    {
        return None;
    }

    let ix_min = (((x_lo - grid.x_min_kpc) / dx).floor().max(0.0) as usize).min(grid.nx - 1);
    let ix_max = (((x_hi - grid.x_min_kpc) / dx).ceil().max(0.0) as usize).min(grid.nx - 1);
    let iy_min = (((y_lo - grid.y_min_kpc) / dy).floor().max(0.0) as usize).min(grid.ny - 1);
    let iy_max = (((y_hi - grid.y_min_kpc) / dy).ceil().max(0.0) as usize).min(grid.ny - 1);
    if ix_min > ix_max || iy_min > iy_max {
        return None;
    }
    Some((ix_min, ix_max, iy_min, iy_max))
}

/// Render an exact order-independent additive optically thin column density / surface
/// brightness map:
///
/// $$I(\mathbf{x}_\perp) = \sum_{i} w_i \, G_2(\mathbf{x}_\perp; \boldsymbol{\mu}_{\perp,i}, \boldsymbol{\Sigma}_{2\mathrm{D},i})$$
///
/// Conserves total weight $\sum_{p} I_p \, \Delta x \, \Delta y = \sum_i w_i$ to high
/// precision whenever the grid resolves each splat's minor axis and spans $\pm 5\sigma$.
pub fn render_optically_thin_map(
    splats: &[AstroGaussianSplat],
    view_rot: &[[f64; 3]; 3],
    grid: &ProjectionGridSpec,
) -> OpticallyThinMapResult {
    let dx = grid.dx();
    let dy = grid.dy();
    let n_pix = grid.nx.saturating_mul(grid.ny);
    let mut map = vec![0.0_f64; n_pix];
    let mut input_total_weight = 0.0_f64;

    if n_pix == 0 || dx <= 0.0 || dy <= 0.0 {
        for s in splats {
            input_total_weight += s.weight;
        }
        return OpticallyThinMapResult {
            nx: grid.nx,
            ny: grid.ny,
            dx_kpc: dx,
            dy_kpc: dy,
            map,
            integrated_weight: 0.0,
            input_total_weight,
        };
    }

    for splat in splats {
        input_total_weight += splat.weight;
        if splat.weight == 0.0 || !splat.weight.is_finite() {
            continue;
        }
        let proj = splat.project_orthographic(view_rot);
        let Some((ix_min, ix_max, iy_min, iy_max)) = projected_pixel_bounds(&proj, grid, dx, dy)
        else {
            continue;
        };

        let weight = splat.weight;
        for iy in iy_min..=iy_max {
            let y = grid.y_min_kpc + (iy as f64 + 0.5) * dy;
            let row_offset = iy * grid.nx;
            for ix in ix_min..=ix_max {
                let x = grid.x_min_kpc + (ix as f64 + 0.5) * dx;
                map[row_offset + ix] += weight * proj.evaluate_density(x, y);
            }
        }
    }

    let pixel_area = dx * dy;
    let integrated_weight = map.iter().sum::<f64>() * pixel_area;

    OpticallyThinMapResult {
        nx: grid.nx,
        ny: grid.ny,
        dx_kpc: dx,
        dy_kpc: dy,
        map,
        integrated_weight,
        input_total_weight,
    }
}

/// Render an exact depth-sorted front-to-back Beer-Lambert radiative transfer map.
///
/// Splats are sorted by ascending camera `depth_z` (closest to observer first). At each
/// pixel $\mathbf{x}_\perp$ with projected column density $\Sigma_i = w_i G_2(\mathbf{x}_\perp)$
/// and optical depth $\tau_i = \max(\kappa_i, 0) \, \Sigma_i$:
///
/// - Absorption fraction: $\alpha_i = 1 - e^{-\tau_i}$
/// - Pure absorbers ([`SplatPhase::Dust`]): emit zero optical intensity and attenuate
///   background transmittance via $T_{\mathrm{next}} = T_{\mathrm{curr}} (1 - \alpha_i)$.
/// - Emitters ([`SplatPhase::Star`], [`SplatPhase::Gas`], [`SplatPhase::Filament`]):
///   - When $\tau_i = 0$ (optically thin emitter): $\Delta I_i = T_{\mathrm{curr}} \, \Sigma_i$,
///     recovering exact $I = I_0 e^{-\tau_{\mathrm{fg}}}$ behind foreground dust!
///   - When $\tau_i > 0$ (self-absorbing slab): $\Delta I_i = T_{\mathrm{curr}} \, \Sigma_i \, \frac{1 - e^{-\tau_i}}{\tau_i}$,
///     matching the exact formal solution of radiative transfer $S_i (1 - e^{-\tau_i})$.
///   - Transmittance updates via $T_{\mathrm{next}} = T_{\mathrm{curr}} (1 - \alpha_i)$.
pub fn render_beer_lambert_map(
    splats: &[AstroGaussianSplat],
    view_rot: &[[f64; 3]; 3],
    grid: &ProjectionGridSpec,
) -> BeerLambertMapResult {
    let dx = grid.dx();
    let dy = grid.dy();
    let n_pix = grid.nx.saturating_mul(grid.ny);
    let mut intensity = vec![0.0_f64; n_pix];
    let mut transmittance = vec![1.0_f64; n_pix];
    let mut optical_depth = vec![0.0_f64; n_pix];

    if n_pix == 0 || dx <= 0.0 || dy <= 0.0 || splats.is_empty() {
        return BeerLambertMapResult {
            nx: grid.nx,
            ny: grid.ny,
            dx_kpc: dx,
            dy_kpc: dy,
            intensity,
            transmittance,
            optical_depth,
        };
    }

    // Project all splats and sort front-to-back by ascending depth_z (deterministic tie-break by index).
    let mut projected: Vec<(usize, ProjectedGaussian2D)> = splats
        .iter()
        .enumerate()
        .map(|(idx, s)| (idx, s.project_orthographic(view_rot)))
        .collect();
    projected.sort_by(|(ia, pa), (ib, pb)| pa.depth_z.total_cmp(&pb.depth_z).then_with(|| ia.cmp(ib)));

    for (idx, proj) in projected {
        let splat = &splats[idx];
        if splat.weight == 0.0 || !splat.weight.is_finite() {
            continue;
        }
        let Some((ix_min, ix_max, iy_min, iy_max)) = projected_pixel_bounds(&proj, grid, dx, dy)
        else {
            continue;
        };

        let weight = splat.weight;
        let kappa = (splat.opacity_kappa as f64).max(0.0);
        let is_dust = splat.phase == SplatPhase::Dust;

        for iy in iy_min..=iy_max {
            let y = grid.y_min_kpc + (iy as f64 + 0.5) * dy;
            let row_offset = iy * grid.nx;
            for ix in ix_min..=ix_max {
                let x = grid.x_min_kpc + (ix as f64 + 0.5) * dx;
                let g2 = proj.evaluate_density(x, y);
                if g2 <= 0.0 {
                    continue;
                }
                let sigma = weight * g2;
                let p_idx = row_offset + ix;
                let t_curr = transmittance[p_idx];
                let tau = (kappa * sigma).max(0.0);

                if tau > 0.0 {
                    let alpha = -(-tau).exp_m1();
                    if !is_dust {
                        // Exact uniform-slab self-absorption factor (1 - exp(-tau)) / tau.
                        let self_abs = if tau < 1.0e-7 {
                            1.0 - 0.5 * tau + (tau * tau) / 6.0
                        } else {
                            alpha / tau
                        };
                        intensity[p_idx] += t_curr * sigma * self_abs;
                    }
                    transmittance[p_idx] = t_curr * (1.0 - alpha);
                    optical_depth[p_idx] += tau;
                } else if !is_dust {
                    intensity[p_idx] += t_curr * sigma;
                }
            }
        }
    }

    BeerLambertMapResult {
        nx: grid.nx,
        ny: grid.ny,
        dx_kpc: dx,
        dy_kpc: dy,
        intensity,
        transmittance,
        optical_depth,
    }
}

// ============================================================================
// Compact Importance-Sorted Progressive Binary Format (CGSSPLT1)
// ============================================================================

/// Configurable safety bounds enforced when reading `CGSSPLT1` packs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SplatPackLimits {
    /// Maximum number of splats permitted in a single packfile.
    pub max_splats: u32,
}

impl Default for SplatPackLimits {
    fn default() -> Self {
        Self {
            max_splats: DEFAULT_MAX_SPLAT_COUNT,
        }
    }
}

/// Decoded 40-byte little-endian `CGSSPLT1` file header.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SplatPackHeader {
    pub version: u16,
    pub flags: u16,
    pub splat_count: u32,
    pub record_bytes: u32,
    pub payload_crc32: u32,
    /// Exact total physical weight across all `splat_count` splats in the full file.
    pub total_weight: f64,
    /// Bounding sphere radius (kpc) enclosing `|position| + 3 * max(scale)`.
    pub bounding_radius_kpc: f32,
    pub header_crc32: u32,
}

/// Deterministic comparator ordering splats by descending physical importance,
/// with total-order tie-breakers across all serialized fields so equivalent input
/// permutations always produce byte-for-byte identical `CGSSPLT1` packs.
fn compare_splat_importance_desc(a: &AstroGaussianSplat, b: &AstroGaussianSplat) -> Ordering {
    let qa = normalize_quat_f64(a.quat);
    let qb = normalize_quat_f64(b.quat);
    b.importance_score()
        .total_cmp(&a.importance_score())
        .then_with(|| b.weight.total_cmp(&a.weight))
        .then_with(|| a.position_kpc[0].total_cmp(&b.position_kpc[0]))
        .then_with(|| a.position_kpc[1].total_cmp(&b.position_kpc[1]))
        .then_with(|| a.position_kpc[2].total_cmp(&b.position_kpc[2]))
        .then_with(|| a.phase.as_u8().cmp(&b.phase.as_u8()))
        .then_with(|| a.scale_kpc[0].total_cmp(&b.scale_kpc[0]))
        .then_with(|| a.scale_kpc[1].total_cmp(&b.scale_kpc[1]))
        .then_with(|| a.scale_kpc[2].total_cmp(&b.scale_kpc[2]))
        .then_with(|| (qa[0] as f32).total_cmp(&(qb[0] as f32)))
        .then_with(|| (qa[1] as f32).total_cmp(&(qb[1] as f32)))
        .then_with(|| (qa[2] as f32).total_cmp(&(qb[2] as f32)))
        .then_with(|| (qa[3] as f32).total_cmp(&(qb[3] as f32)))
        .then_with(|| a.temperature_k.total_cmp(&b.temperature_k))
        .then_with(|| a.metallicity_zsun.total_cmp(&b.metallicity_zsun))
        .then_with(|| a.opacity_kappa.total_cmp(&b.opacity_kappa))
}

/// Deterministically sort splats in-place by descending physical importance.
pub fn sort_splats_by_importance(splats: &mut [AstroGaussianSplat]) {
    splats.sort_by(compare_splat_importance_desc);
}

fn encode_splat_record(splat: &AstroGaussianSplat, buf: &mut [u8; 64]) -> Result<(), SplatError> {
    let mut cursor = &mut buf[..];
    for &v in &splat.position_kpc {
        cursor.write_f32::<LittleEndian>(v)?;
    }
    for &v in &splat.scale_kpc {
        cursor.write_f32::<LittleEndian>(v)?;
    }
    let q = normalize_quat_f64(splat.quat);
    for v in q {
        cursor.write_f32::<LittleEndian>(v as f32)?;
    }
    cursor.write_f64::<LittleEndian>(splat.weight)?;
    cursor.write_f32::<LittleEndian>(splat.temperature_k)?;
    cursor.write_f32::<LittleEndian>(splat.metallicity_zsun)?;
    cursor.write_f32::<LittleEndian>(splat.opacity_kappa)?;
    cursor.write_u8(splat.phase.as_u8())?;
    cursor.write_all(&[0u8; 3])?;
    Ok(())
}

fn decode_splat_record(buf: &[u8; 64]) -> Result<AstroGaussianSplat, SplatError> {
    let mut cursor = &buf[..];
    let position_kpc = [
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
    ];
    let scale_kpc = [
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
    ];
    let quat = [
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
        cursor.read_f32::<LittleEndian>()?,
    ];
    let weight = cursor.read_f64::<LittleEndian>()?;
    let temperature_k = cursor.read_f32::<LittleEndian>()?;
    let metallicity_zsun = cursor.read_f32::<LittleEndian>()?;
    let opacity_kappa = cursor.read_f32::<LittleEndian>()?;
    let phase = SplatPhase::from_u8(cursor.read_u8()?)?;
    let mut reserved = [0u8; 3];
    cursor.read_exact(&mut reserved)?;
    if reserved != [0u8; 3] {
        return Err(SplatError::NonZeroReserved);
    }

    let splat = AstroGaussianSplat {
        position_kpc,
        scale_kpc,
        quat,
        weight,
        temperature_k,
        metallicity_zsun,
        opacity_kappa,
        phase,
    };
    splat.validate()?;
    Ok(splat)
}

fn read_header<R: Read>(
    reader: &mut R,
    limits: SplatPackLimits,
) -> Result<SplatPackHeader, SplatError> {
    let mut hdr_bytes = [0u8; SPLAT_PACK_HEADER_SIZE];
    reader.read_exact(&mut hdr_bytes).map_err(|e| {
        if e.kind() == io::ErrorKind::UnexpectedEof {
            SplatError::Truncated("incomplete 40-byte CGSSPLT1 header".into())
        } else {
            SplatError::Io(e)
        }
    })?;

    if hdr_bytes[0..8] != SPLAT_PACK_MAGIC {
        return Err(SplatError::InvalidMagic);
    }

    let mut cursor = &hdr_bytes[8..];
    let version = cursor.read_u16::<LittleEndian>()?;
    let flags = cursor.read_u16::<LittleEndian>()?;
    let splat_count = cursor.read_u32::<LittleEndian>()?;
    let record_bytes = cursor.read_u32::<LittleEndian>()?;
    let payload_crc32 = cursor.read_u32::<LittleEndian>()?;
    let total_weight = cursor.read_f64::<LittleEndian>()?;
    let bounding_radius_kpc = cursor.read_f32::<LittleEndian>()?;
    let header_crc32 = cursor.read_u32::<LittleEndian>()?;

    let computed_header_crc = crc32_ieee(&hdr_bytes[0..36]);
    if computed_header_crc != header_crc32 {
        return Err(SplatError::HeaderCrcMismatch {
            expected: header_crc32,
            actual: computed_header_crc,
        });
    }
    if version != SPLAT_PACK_VERSION {
        return Err(SplatError::UnsupportedVersion(version));
    }
    if flags != 0 {
        return Err(SplatError::UnsupportedFlags(flags));
    }
    if record_bytes != SPLAT_RECORD_BYTES {
        return Err(SplatError::InvalidRecordSize {
            expected: SPLAT_RECORD_BYTES,
            actual: record_bytes,
        });
    }
    if splat_count > limits.max_splats {
        return Err(SplatError::SplatCountLimitExceeded {
            count: splat_count,
            limit: limits.max_splats,
        });
    }
    if !total_weight.is_finite() || !bounding_radius_kpc.is_finite() || bounding_radius_kpc < 0.0 {
        return Err(SplatError::InvalidSplat(
            "non-finite summary metadata in CGSSPLT1 header".into(),
        ));
    }

    Ok(SplatPackHeader {
        version,
        flags,
        splat_count,
        record_bytes,
        payload_crc32,
        total_weight,
        bounding_radius_kpc,
        header_crc32,
    })
}

/// Write splats into a deterministic, importance-sorted `CGSSPLT1` binary pack.
///
/// Validates every splat, sorts a copy by descending physical importance, computes
/// payload and header IEEE 802.3 CRC32 checksums, and writes the 40-byte little-endian
/// header followed by `splats.len()` 64-byte records.
pub fn write_splat_pack<W: Write>(
    writer: &mut W,
    splats: &[AstroGaussianSplat],
) -> Result<SplatPackHeader, SplatError> {
    if splats.len() > DEFAULT_MAX_SPLAT_COUNT as usize {
        return Err(SplatError::SplatCountLimitExceeded {
            count: u32::try_from(splats.len()).unwrap_or(u32::MAX),
            limit: DEFAULT_MAX_SPLAT_COUNT,
        });
    }

    let mut sorted = Vec::with_capacity(splats.len());
    let mut total_weight = 0.0_f64;
    let mut bounding_radius_kpc = 0.0_f64;

    for s in splats {
        s.validate()?;
        total_weight += s.weight;
        let r = ((s.position_kpc[0] as f64).powi(2)
            + (s.position_kpc[1] as f64).powi(2)
            + (s.position_kpc[2] as f64).powi(2))
        .sqrt();
        let max_s = (s.scale_kpc[0] as f64)
            .max(s.scale_kpc[1] as f64)
            .max(s.scale_kpc[2] as f64);
        bounding_radius_kpc = bounding_radius_kpc.max(r + 3.0 * max_s);
        sorted.push(*s);
    }

    sort_splats_by_importance(&mut sorted);

    let mut payload = Vec::with_capacity(sorted.len() * SPLAT_RECORD_BYTES as usize);
    let mut rec = [0u8; 64];
    for s in &sorted {
        encode_splat_record(s, &mut rec)?;
        payload.extend_from_slice(&rec);
    }

    let splat_count = sorted.len() as u32;
    let payload_crc32 = crc32_ieee(&payload);
    let bounding_radius_f32 = bounding_radius_kpc as f32;
    if !total_weight.is_finite() || !bounding_radius_f32.is_finite() {
        return Err(SplatError::InvalidSplat(
            "summary metadata overflowed to non-finite value".into(),
        ));
    }

    let mut hdr_bytes = [0u8; SPLAT_PACK_HEADER_SIZE];
    {
        let mut cursor = &mut hdr_bytes[..36];
        cursor.write_all(&SPLAT_PACK_MAGIC)?;
        cursor.write_u16::<LittleEndian>(SPLAT_PACK_VERSION)?;
        cursor.write_u16::<LittleEndian>(0)?; // flags
        cursor.write_u32::<LittleEndian>(splat_count)?;
        cursor.write_u32::<LittleEndian>(SPLAT_RECORD_BYTES)?;
        cursor.write_u32::<LittleEndian>(payload_crc32)?;
        cursor.write_f64::<LittleEndian>(total_weight)?;
        cursor.write_f32::<LittleEndian>(bounding_radius_f32)?;
    }
    let header_crc32 = crc32_ieee(&hdr_bytes[..36]);
    (&mut hdr_bytes[36..40]).write_u32::<LittleEndian>(header_crc32)?;

    writer.write_all(&hdr_bytes)?;
    writer.write_all(&payload)?;

    Ok(SplatPackHeader {
        version: SPLAT_PACK_VERSION,
        flags: 0,
        splat_count,
        record_bytes: SPLAT_RECORD_BYTES,
        payload_crc32,
        total_weight,
        bounding_radius_kpc: bounding_radius_f32,
        header_crc32,
    })
}

/// Convenience helper encoding splats directly into an in-memory `CGSSPLT1` byte vector.
pub fn write_splat_pack_to_bytes(splats: &[AstroGaussianSplat]) -> Result<Vec<u8>, SplatError> {
    let mut buf = Vec::with_capacity(
        SPLAT_PACK_HEADER_SIZE + splats.len() * SPLAT_RECORD_BYTES as usize,
    );
    write_splat_pack(&mut buf, splats)?;
    Ok(buf)
}

/// Read and fully verify a `CGSSPLT1` binary pack (header CRC32 + full payload CRC32 +
/// exact byte length) using default safety limits.
pub fn read_splat_pack<R: Read>(
    reader: &mut R,
) -> Result<(SplatPackHeader, Vec<AstroGaussianSplat>), SplatError> {
    read_splat_pack_with_limits(reader, SplatPackLimits::default())
}

/// Read and fully verify a `CGSSPLT1` binary pack with custom [`SplatPackLimits`].
pub fn read_splat_pack_with_limits<R: Read>(
    reader: &mut R,
    limits: SplatPackLimits,
) -> Result<(SplatPackHeader, Vec<AstroGaussianSplat>), SplatError> {
    let header = read_header(reader, limits)?;
    let expected_payload_bytes = (header.splat_count as usize)
        .checked_mul(SPLAT_RECORD_BYTES as usize)
        .ok_or_else(|| SplatError::InvalidSplat("payload size overflow".into()))?;

    let mut payload = vec![0u8; expected_payload_bytes];
    reader.read_exact(&mut payload).map_err(|e| {
        if e.kind() == io::ErrorKind::UnexpectedEof {
            SplatError::Truncated("incomplete CGSSPLT1 payload".into())
        } else {
            SplatError::Io(e)
        }
    })?;

    // Reject trailing bytes beyond the declared payload.
    let mut extra = [0u8; 1];
    if reader.read(&mut extra)? > 0 {
        return Err(SplatError::TrailingBytes);
    }

    let computed_crc = crc32_ieee(&payload);
    if computed_crc != header.payload_crc32 {
        return Err(SplatError::PayloadCrcMismatch {
            expected: header.payload_crc32,
            actual: computed_crc,
        });
    }

    let mut splats = Vec::with_capacity(header.splat_count as usize);
    let (records, _) = payload.as_chunks::<64>();
    for rec in records {
        splats.push(decode_splat_record(rec)?);
    }

    Ok((header, splats))
}

/// Read only the top `max_splats` most important splats from a `CGSSPLT1` stream for
/// instant progressive loading (Google-Earth LOD).
///
/// Always verifies the 40-byte header CRC32 and validates every decoded splat record.
/// When `max_splats >= header.splat_count`, also verifies the full payload CRC32.
pub fn read_splat_pack_prefix<R: Read>(
    reader: &mut R,
    max_splats: usize,
) -> Result<(SplatPackHeader, Vec<AstroGaussianSplat>), SplatError> {
    read_splat_pack_prefix_with_limits(reader, max_splats, SplatPackLimits::default())
}

/// Prefix reader with custom [`SplatPackLimits`].
pub fn read_splat_pack_prefix_with_limits<R: Read>(
    reader: &mut R,
    max_splats: usize,
    limits: SplatPackLimits,
) -> Result<(SplatPackHeader, Vec<AstroGaussianSplat>), SplatError> {
    let header = read_header(reader, limits)?;
    let to_read = max_splats.min(header.splat_count as usize);
    let prefix_bytes = to_read
        .checked_mul(SPLAT_RECORD_BYTES as usize)
        .ok_or_else(|| SplatError::InvalidSplat("prefix byte size overflow".into()))?;

    let mut buf = vec![0u8; prefix_bytes];
    reader.read_exact(&mut buf).map_err(|e| {
        if e.kind() == io::ErrorKind::UnexpectedEof {
            SplatError::Truncated(format!(
                "incomplete CGSSPLT1 prefix (requested {to_read} splats)"
            ))
        } else {
            SplatError::Io(e)
        }
    })?;

    // If the prefix covers the entire pack, verify payload CRC32 as well.
    if to_read == header.splat_count as usize {
        let computed_crc = crc32_ieee(&buf);
        if computed_crc != header.payload_crc32 {
            return Err(SplatError::PayloadCrcMismatch {
                expected: header.payload_crc32,
                actual: computed_crc,
            });
        }
    }

    let mut splats = Vec::with_capacity(to_read);
    let (records, _) = buf.as_chunks::<64>();
    for rec in records {
        splats.push(decode_splat_record(rec)?);
    }

    Ok((header, splats))
}

// ============================================================================
// SPH / Voronoi GasSnapshot -> AstroGaussianSplat Builder
// ============================================================================

/// Configuration for converting a [`GasSnapshot`] into [`AstroGaussianSplat`] primitives.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SnapshotSplatConfig {
    /// Gaussian sigma as a fraction of the SPH smoothing length `hsml_kpc` (default `0.5`).
    pub hsml_to_sigma: f32,
    /// Minimum floor on semi-axis scale in kpc (default `1e-3`).
    pub min_scale_kpc: f32,
    /// Maximum velocity-aligned elongation aspect ratio (`>= 1.0`; `1.0` = purely isotropic).
    pub max_anisotropy: f32,
    /// Velocity scale (km/s) at which elongation reaches half of `max_anisotropy`.
    pub shear_v_scale_kms: f32,
    /// Whether to include `PartType4` star particles (if present in the snapshot).
    pub include_stars: bool,
    /// Whether to emit dedicated [`SplatPhase::Dust`] splats for cells with `dust_msun > 0`.
    pub include_dust: bool,
    /// Default dust opacity cross-section $\kappa$ applied to dust splats ($\mathrm{kpc}^2 / M_\odot$).
    pub dust_opacity_kappa: f32,
}

impl Default for SnapshotSplatConfig {
    fn default() -> Self {
        Self {
            hsml_to_sigma: 0.5,
            min_scale_kpc: 1.0e-3,
            max_anisotropy: 2.5,
            shear_v_scale_kms: 150.0,
            include_stars: true,
            include_dust: true,
            dust_opacity_kappa: 1.0e-7,
        }
    }
}

/// Build a unit quaternion rotating local `+x` onto the normalized direction `dir`.
fn quat_align_x_to_dir(dir: [f64; 3]) -> [f32; 4] {
    let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if !len.is_finite() || len <= 1.0e-12 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let u = [dir[0] / len, dir[1] / len, dir[2] / len];
    let dot = u[0].clamp(-1.0, 1.0);
    if dot > 1.0 - 1.0e-10 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    if dot < -1.0 + 1.0e-10 {
        // 180-degree rotation around +y
        return [0.0, 1.0, 0.0, 0.0];
    }
    // cross([1, 0, 0], u) = [0, -u_z, u_y]
    let axis = [0.0, -u[2], u[1]];
    let angle = dot.acos();
    quat_from_axis_angle(axis, angle)
}

/// Convert an SPH/GIZMO/Voronoi [`GasSnapshot`] into mass-conserving [`AstroGaussianSplat`]s.
///
/// Volume of each anisotropic ellipsoid $s_x s_y s_z = s_0^3$ is preserved when elongating
/// along the local bulk velocity vector (filaments / outflows / streams), and total gas mass
/// is conserved identically.
pub fn splats_from_snapshot(
    snapshot: &GasSnapshot,
    config: &SnapshotSplatConfig,
) -> Vec<AstroGaussianSplat> {
    let n_gas = snapshot.x_kpc.len();
    let has_dust = config.include_dust && snapshot.dust_msun.len() == n_gas;
    let n_stars = if config.include_stars {
        snapshot.stars.as_ref().map_or(0, |s| s.len())
    } else {
        0
    };

    let mut out = Vec::with_capacity(n_gas + n_stars);
    let min_scale = config.min_scale_kpc.max(1.0e-6);
    let max_aniso = config.max_anisotropy.max(1.0) as f64;
    let v_scale = config.shear_v_scale_kms.max(1.0) as f64;
    let hsml_factor = config.hsml_to_sigma.max(1.0e-4);

    for i in 0..n_gas {
        let mass = snapshot.mass_msun.get(i).copied().unwrap_or(0.0) as f64;
        if !mass.is_finite() || mass <= 0.0 {
            continue;
        }
        let pos = [snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]];
        if !pos.iter().all(|v| v.is_finite()) {
            continue;
        }
        let hsml = snapshot
            .hsml_kpc
            .get(i)
            .copied()
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(1.0);
        let s0 = (hsml * hsml_factor).max(min_scale) as f64;
        let vx = snapshot
            .vx_kms
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0) as f64;
        let vy = snapshot
            .vy_kms
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0) as f64;
        let vz = snapshot
            .vz_kms
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0) as f64;
        let v_mag = (vx * vx + vy * vy + vz * vz).sqrt();

        let (scale_kpc, quat, phase) = if max_aniso > 1.0 && v_mag > 1.0e-3 {
            let stretch = 1.0 + (max_aniso - 1.0) * (v_mag / (v_mag + v_scale));
            // Preserve ellipsoid volume: (s_major) * (s_perp)^2 = s0^3
            let s_major = s0 * stretch.powf(2.0 / 3.0);
            let s_perp = (s0 / stretch.powf(1.0 / 3.0)).max(min_scale as f64);
            let q = quat_align_x_to_dir([vx, vy, vz]);
            let ph = if stretch >= 1.5 {
                SplatPhase::Filament
            } else {
                SplatPhase::Gas
            };
            ([s_major as f32, s_perp as f32, s_perp as f32], q, ph)
        } else {
            ([s0 as f32; 3], [0.0, 0.0, 0.0, 1.0], SplatPhase::Gas)
        };

        let temp_k = snapshot
            .temp_k
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(1.0e4)
            .max(0.0);
        let z_zsun = snapshot
            .metallicity_zsun
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
            .max(0.0);

        out.push(AstroGaussianSplat {
            position_kpc: pos,
            scale_kpc,
            quat,
            weight: mass,
            temperature_k: temp_k,
            metallicity_zsun: z_zsun,
            opacity_kappa: 0.0,
            phase,
        });

        if has_dust {
            let dust_m = snapshot.dust_msun[i] as f64;
            if dust_m.is_finite() && dust_m > 0.0 {
                out.push(AstroGaussianSplat {
                    position_kpc: pos,
                    scale_kpc,
                    quat,
                    weight: dust_m,
                    temperature_k: temp_k.min(100.0),
                    metallicity_zsun: z_zsun,
                    opacity_kappa: config.dust_opacity_kappa.max(0.0),
                    phase: SplatPhase::Dust,
                });
            }
        }
    }

    if config.include_stars {
        if let Some(stars) = &snapshot.stars {
            for i in 0..stars.len() {
                let pos = [stars.x_kpc[i], stars.y_kpc[i], stars.z_kpc[i]];
                if !pos.iter().all(|v| v.is_finite()) {
                    continue;
                }
                let s0 = (stars.hsml_kpc.get(i).copied().unwrap_or(0.2) * hsml_factor)
                    .max(min_scale);
                let weight = stars
                    .mass_msun
                    .get(i)
                    .copied()
                    .filter(|&m| m.is_finite() && m > 0.0)
                    .map(|m| m as f64)
                    .unwrap_or_else(|| {
                        let lum = stars.lum_r.get(i).copied().unwrap_or(1.0) as f64;
                        if lum.is_finite() && lum > 0.0 {
                            lum
                        } else {
                            1.0
                        }
                    });
                let z_zsun = stars
                    .metallicity_zsun
                    .get(i)
                    .copied()
                    .unwrap_or(1.0)
                    .max(0.0);
                out.push(AstroGaussianSplat::isotropic(
                    pos,
                    s0,
                    weight,
                    5778.0,
                    z_zsun,
                    0.0,
                    SplatPhase::Star,
                ));
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::environment::eigenvalues_sym3x3;
    use std::io::Cursor;

    fn det3(m: &[[f64; 3]; 3]) -> f64 {
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    }

    fn identity_rot() -> [[f64; 3]; 3] {
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    }

    #[test]
    fn test_covariance_3d_rotation_invariance_eigenvalues_and_determinant() {
        let scales = [5.0_f32, 1.2_f32, 0.4_f32];
        let expected_eigs = [
            (scales[2] as f64).powi(2),
            (scales[1] as f64).powi(2),
            (scales[0] as f64).powi(2),
        ];
        let expected_det = expected_eigs[0] * expected_eigs[1] * expected_eigs[2];
        let expected_trace = expected_eigs[0] + expected_eigs[1] + expected_eigs[2];

        let axes = [
            ([1.0, 0.0, 0.0], 0.0),
            ([0.0, 0.0, 1.0], 0.7),
            ([1.0, 2.0, -3.0], 1.234),
            ([-0.4, 0.9, 0.2], 2.51),
            ([0.7, -0.7, 0.5], PI * 0.5),
        ];

        for (axis, angle) in axes {
            let splat = AstroGaussianSplat {
                position_kpc: [1.5, -2.0, 3.25],
                scale_kpc: scales,
                quat: quat_from_axis_angle(axis, angle),
                weight: 1.0e8,
                temperature_k: 1.0e5,
                metallicity_zsun: 0.3,
                opacity_kappa: 0.0,
                phase: SplatPhase::Filament,
            };
            let cov = splat.covariance_3d();

            // Exact symmetry
            assert_eq!(cov[0][1], cov[1][0]);
            assert_eq!(cov[0][2], cov[2][0]);
            assert_eq!(cov[1][2], cov[2][1]);

            // Trace invariance
            let trace = cov[0][0] + cov[1][1] + cov[2][2];
            assert!(
                (trace - expected_trace).abs() < 1.0e-12 * expected_trace,
                "trace mismatch: got {trace}, expected {expected_trace}"
            );

            // Determinant invariance
            let d = det3(&cov);
            assert!(
                (d - expected_det).abs() < 1.0e-11 * expected_det,
                "det mismatch: got {d}, expected {expected_det}"
            );

            // Eigenvalue invariance
            let mut eigs = eigenvalues_sym3x3(
                cov[0][0], cov[1][1], cov[2][2], cov[0][1], cov[0][2], cov[1][2],
            );
            eigs.sort_by(|a, b| a.total_cmp(b));
            for (got, exp) in eigs.iter().zip(expected_eigs.iter()) {
                assert!(
                    (got - exp).abs() < 1.0e-10 * exp.max(1.0),
                    "eigenvalue mismatch: got {got}, expected {exp}"
                );
            }
        }
    }

    #[test]
    fn test_anisotropic_filament_mass_conservation_under_arbitrary_rotations() {
        let filament = AstroGaussianSplat {
            position_kpc: [0.0, 0.0, 0.0],
            scale_kpc: [5.0, 0.5, 0.5],
            quat: quat_from_axis_angle([0.3, -0.8, 0.5], 0.91),
            weight: 2.5e9,
            temperature_k: 2.0e4,
            metallicity_zsun: 0.5,
            opacity_kappa: 0.0,
            phase: SplatPhase::Filament,
        };

        // Domain covers +/- 30 kpc = +/- 6 sigma of the 5.0 kpc major axis,
        // with 300x300 grid -> dx = 0.2 kpc = 0.4 * sigma_minor (well resolved).
        let grid = ProjectionGridSpec::centered(300, 300, 30.0);

        let camera_angles = [
            (0.0, 0.0, 0.0),
            (0.45, 0.72, -0.31),
            (std::f64::consts::FRAC_PI_2, 0.0, 0.0),
            (0.0, std::f64::consts::FRAC_PI_2, 0.0),
            (2.1, -0.85, 1.15),
            (-1.2, 0.63, 2.4),
        ];

        for (yaw, pitch, roll) in camera_angles {
            let rot = rotation_matrix_from_euler_zyx(yaw, pitch, roll);
            let res = render_optically_thin_map(&[filament], &rot, &grid);

            let rel_err = (res.integrated_weight - filament.weight).abs() / filament.weight;
            assert!(
                rel_err < 1.0e-4,
                "mass conservation violated for angles ({yaw}, {pitch}, {roll}): rel_err = {rel_err:.3e}"
            );
            assert!((res.input_total_weight - filament.weight).abs() < 1.0e-6);
        }
    }

    #[test]
    fn test_beer_lambert_exact_analytic_star_behind_dust() {
        // Dust Gaussian at z = 0.0 (in front), Star Gaussian at z = +5.0 (behind).
        let dust = AstroGaussianSplat::isotropic(
            [0.0, 0.0, 0.0],
            2.0,
            100.0,
            30.0,
            1.0,
            0.25,
            SplatPhase::Dust,
        );
        let star = AstroGaussianSplat::isotropic(
            [0.3, -0.2, 5.0],
            1.0,
            50.0,
            5800.0,
            1.0,
            0.0,
            SplatPhase::Star,
        );

        let rot = identity_rot();
        let grid = ProjectionGridSpec::centered(64, 64, 12.0);

        // Pass in reverse order (star first, dust second) to verify depth sorting!
        let bl = render_beer_lambert_map(&[star, dust], &rot, &grid);
        let unattenuated = render_optically_thin_map(&[star], &rot, &grid);
        let dust_col = render_optically_thin_map(&[dust], &rot, &grid);

        let mut max_rel_err = 0.0_f64;
        let mut tested_nonzero = 0usize;
        for i in 0..bl.intensity.len() {
            let i0 = unattenuated.map[i];
            let tau_expected = (dust.opacity_kappa as f64) * dust_col.map[i];
            let t_expected = (-tau_expected).exp();
            let i_expected = i0 * t_expected;

            assert!(
                (bl.optical_depth[i] - tau_expected).abs() < 1.0e-13,
                "tau mismatch at pixel {i}"
            );
            assert!(
                (bl.transmittance[i] - t_expected).abs() < 1.0e-13,
                "transmittance mismatch at pixel {i}"
            );
            if i_expected > 1.0e-12 {
                let rel = (bl.intensity[i] - i_expected).abs() / i_expected;
                max_rel_err = max_rel_err.max(rel);
                tested_nonzero += 1;
            }
        }
        assert!(tested_nonzero > 100);
        assert!(
            max_rel_err < 1.0e-13,
            "Beer-Lambert analytic parity error {max_rel_err:.3e}"
        );

        // Now place the star IN FRONT of the dust (z = -5.0): star must be completely unattenuated!
        let mut star_front = star;
        star_front.position_kpc[2] = -5.0;
        let bl_front = render_beer_lambert_map(&[dust, star_front], &rot, &grid);
        for i in 0..bl_front.intensity.len() {
            assert!(
                (bl_front.intensity[i] - unattenuated.map[i]).abs() < 1.0e-13,
                "foreground star was erroneously attenuated at pixel {i}"
            );
        }
    }

    #[test]
    fn test_beer_lambert_matches_optically_thin_when_kappa_zero_and_self_absorption_slab() {
        let gas_a = AstroGaussianSplat {
            position_kpc: [-1.0, 0.5, 0.0],
            scale_kpc: [1.5, 0.8, 1.0],
            quat: quat_from_axis_angle([0.0, 1.0, 0.0], 0.4),
            weight: 10.0,
            temperature_k: 1.0e4,
            metallicity_zsun: 0.5,
            opacity_kappa: 0.0,
            phase: SplatPhase::Gas,
        };
        let gas_b = AstroGaussianSplat::isotropic(
            [1.0, -0.5, 2.0],
            1.2,
            25.0,
            5.0e4,
            0.2,
            0.0,
            SplatPhase::Gas,
        );
        let rot = rotation_matrix_from_euler_zyx(0.3, -0.2, 0.5);
        let grid = ProjectionGridSpec::centered(48, 48, 10.0);

        let thin = render_optically_thin_map(&[gas_a, gas_b], &rot, &grid);
        let bl = render_beer_lambert_map(&[gas_a, gas_b], &rot, &grid);
        for i in 0..thin.map.len() {
            assert!((thin.map[i] - bl.intensity[i]).abs() < 1.0e-13);
            assert!((bl.transmittance[i] - 1.0).abs() < 1.0e-15);
        }

        // Single self-absorbing gas cloud: exact slab I = (Sigma / tau) * (1 - exp(-tau))
        let mut self_abs_gas = gas_b;
        self_abs_gas.opacity_kappa = 0.8;
        let bl_sa = render_beer_lambert_map(&[self_abs_gas], &rot, &grid);
        let col_sa = render_optically_thin_map(&[self_abs_gas], &rot, &grid);
        for i in 0..col_sa.map.len() {
            let sigma = col_sa.map[i];
            let tau = (self_abs_gas.opacity_kappa as f64) * sigma;
            let expected = if tau > 0.0 {
                (sigma / tau) * (1.0 - (-tau).exp())
            } else {
                0.0
            };
            assert!(
                (bl_sa.intensity[i] - expected).abs() < 1.0e-13,
                "self-absorption slab mismatch at pixel {i}"
            );
        }
    }

    #[test]
    fn test_cgssplt1_roundtrip_importance_sorting_and_prefix_loading() {
        let s_small = AstroGaussianSplat::isotropic(
            [10.0, 0.0, 0.0],
            0.5,
            1.0e4,
            1.0e4,
            0.1,
            0.0,
            SplatPhase::Gas,
        );
        let s_huge = AstroGaussianSplat {
            position_kpc: [-2.0, 3.0, -1.0],
            scale_kpc: [4.0, 2.0, 1.0],
            quat: quat_from_axis_angle([1.0, 1.0, 1.0], 0.8),
            weight: 1.0e9,
            temperature_k: 5.0e5,
            metallicity_zsun: 0.7,
            opacity_kappa: 0.05,
            phase: SplatPhase::Filament,
        };
        let s_mid = AstroGaussianSplat::isotropic(
            [0.5, -1.5, 2.0],
            1.5,
            5.0e6,
            5800.0,
            1.0,
            0.0,
            SplatPhase::Star,
        );
        let s_dust = AstroGaussianSplat::isotropic(
            [0.0, 0.0, 0.0],
            2.0,
            2.0e5,
            25.0,
            1.2,
            0.4,
            SplatPhase::Dust,
        );

        let bytes_a = write_splat_pack_to_bytes(&[s_small, s_huge, s_mid, s_dust]).unwrap();
        let bytes_b = write_splat_pack_to_bytes(&[s_dust, s_mid, s_small, s_huge]).unwrap();

        // Exact header + payload byte size and deterministic permutation invariance
        assert_eq!(bytes_a.len(), SPLAT_PACK_HEADER_SIZE + 4 * 64);
        assert_eq!(bytes_a, bytes_b);
        assert_eq!(&bytes_a[0..8], &SPLAT_PACK_MAGIC);

        // Full read
        let (hdr, decoded) = read_splat_pack(&mut Cursor::new(&bytes_a)).unwrap();
        assert_eq!(hdr.version, SPLAT_PACK_VERSION);
        assert_eq!(hdr.splat_count, 4);
        assert_eq!(hdr.record_bytes, 64);
        assert!((hdr.total_weight - (1.0e4 + 1.0e9 + 5.0e6 + 2.0e5)).abs() < 1.0e-3);
        assert_eq!(decoded.len(), 4);

        // Strictly descending physical importance
        for w in decoded.windows(2) {
            assert!(w[0].importance_score() >= w[1].importance_score());
        }
        assert_eq!(decoded[0].phase, SplatPhase::Filament);
        assert_eq!(decoded[1].phase, SplatPhase::Star);
        assert_eq!(decoded[2].phase, SplatPhase::Dust);
        assert_eq!(decoded[3].phase, SplatPhase::Gas);

        // Progressive prefix read: truncate stream to header + 2 splats ONLY!
        let prefix_only_stream = &bytes_a[..SPLAT_PACK_HEADER_SIZE + 2 * 64];
        let (p_hdr, p_splats) =
            read_splat_pack_prefix(&mut Cursor::new(prefix_only_stream), 2).unwrap();
        assert_eq!(p_hdr.splat_count, 4);
        assert_eq!(p_splats.len(), 2);
        assert_eq!(p_splats[0], decoded[0]);
        assert_eq!(p_splats[1], decoded[1]);
    }

    #[test]
    fn test_cgssplt1_corruption_crc32_and_limits_rejection() {
        let s = AstroGaussianSplat::isotropic(
            [1.0, 2.0, 3.0],
            1.0,
            1.0e6,
            1.0e4,
            0.5,
            0.0,
            SplatPhase::Gas,
        );
        let bytes = write_splat_pack_to_bytes(&[s, s]).unwrap();

        // Bad magic
        let mut bad_magic = bytes.clone();
        bad_magic[0] = b'X';
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_magic)),
            Err(SplatError::InvalidMagic)
        ));

        // Corrupt header byte -> HeaderCrcMismatch
        let mut bad_hdr = bytes.clone();
        bad_hdr[15] ^= 0x01;
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_hdr)),
            Err(SplatError::HeaderCrcMismatch { .. })
        ));

        // Corrupt payload byte -> PayloadCrcMismatch
        let mut bad_payload = bytes.clone();
        let last = bad_payload.len() - 1;
        bad_payload[last] ^= 0x80;
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_payload)),
            Err(SplatError::PayloadCrcMismatch { .. })
        ));

        // Truncated payload
        let truncated = &bytes[..bytes.len() - 10];
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(truncated)),
            Err(SplatError::Truncated(_))
        ));

        // Trailing garbage
        let mut trailing = bytes.clone();
        trailing.push(0xAA);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&trailing)),
            Err(SplatError::TrailingBytes)
        ));

        // Limit enforcement
        let strict_limits = SplatPackLimits { max_splats: 1 };
        assert!(matches!(
            read_splat_pack_with_limits(&mut Cursor::new(&bytes), strict_limits),
            Err(SplatError::SplatCountLimitExceeded { count: 2, limit: 1 })
        ));
    }

    #[test]
    fn test_splats_from_snapshot_conserves_gas_mass() {
        let snap = GasSnapshot::generate_synthetic_cgm(64, 42);
        let total_gas_mass: f64 = snap.mass_msun.iter().map(|&m| m as f64).sum();
        let cfg = SnapshotSplatConfig {
            include_stars: false,
            include_dust: false,
            ..SnapshotSplatConfig::default()
        };
        let splats = splats_from_snapshot(&snap, &cfg);
        assert_eq!(splats.len(), snap.x_kpc.len());
        let splat_mass: f64 = splats.iter().map(|s| s.weight).sum();
        assert!((splat_mass - total_gas_mass).abs() / total_gas_mass < 1.0e-12);
    }

    #[test]
    fn test_small_au_scale_projected_splat_conserves_mass_and_inverse_consistency() {
        // 1e-9 kpc (~0.2 AU): determinant is ~1e-36, well below 1e-30 but valid SPD.
        let au_splat = AstroGaussianSplat {
            position_kpc: [0.0, 0.0, 0.0],
            scale_kpc: [2.0e-9, 1.0e-9, 0.5e-9],
            quat: quat_from_axis_angle([0.4, -0.7, 0.6], 1.1),
            weight: 1.0,
            temperature_k: 300.0,
            metallicity_zsun: 1.0,
            opacity_kappa: 0.0,
            phase: SplatPhase::Dust,
        };
        let rot = rotation_matrix_from_euler_zyx(0.5, -0.4, 0.8);
        let proj = au_splat.project_orthographic(&rot);

        // Exact determinant and inverse consistency: Sigma * Sigma^{-1} == I.
        let det_check = proj.cxx * proj.cyy - proj.cxy * proj.cxy;
        assert!(det_check < 1.0e-30 && det_check > 0.0);
        assert!((proj.det - det_check).abs() <= 1.0e-12 * det_check);
        assert!((proj.cxx * proj.inv_xx + proj.cxy * proj.inv_xy - 1.0).abs() < 1.0e-12);
        assert!((proj.cxy * proj.inv_xy + proj.cyy * proj.inv_yy - 1.0).abs() < 1.0e-12);
        assert!((proj.cxx * proj.inv_xy + proj.cxy * proj.inv_yy).abs() < 1.0e-12);

        // 2D integral over a well-resolved AU-scale grid must equal 1.0.
        let grid = ProjectionGridSpec::centered(200, 200, 1.2e-8);
        let res = render_optically_thin_map(&[au_splat], &rot, &grid);
        let rel_err = (res.integrated_weight - au_splat.weight).abs() / au_splat.weight;
        assert!(
            rel_err < 1.0e-4,
            "AU-scale splat mass conservation violated: integrated = {}, rel_err = {rel_err:.3e}",
            res.integrated_weight
        );
    }

    #[test]
    fn test_cgssplt1_total_order_tie_breakers_permutation_invariance() {
        // Construct splats with identical importance_score, weight, position, and phase,
        // differing only in scale_kpc, quat, temperature_k, metallicity_zsun, or opacity_kappa.
        let base = AstroGaussianSplat {
            position_kpc: [1.0, -2.0, 3.0],
            scale_kpc: [2.0, 1.0, 0.5], // product = 1.0
            quat: [0.0, 0.0, 0.0, 1.0],
            weight: 1.0e6,
            temperature_k: 1.0e4,
            metallicity_zsun: 0.5,
            opacity_kappa: 0.1,
            phase: SplatPhase::Gas,
        };
        let mut diff_scale = base;
        diff_scale.scale_kpc = [1.0, 2.0, 0.5]; // same product = 1.0 -> same importance_score
        let mut diff_quat = base;
        diff_quat.quat = quat_from_axis_angle([0.0, 0.0, 1.0], 0.5);
        let mut diff_temp = base;
        diff_temp.temperature_k = 2.5e4;
        let mut diff_metal = base;
        diff_metal.metallicity_zsun = 1.2;
        let mut diff_opacity = base;
        diff_opacity.opacity_kappa = 0.35;

        let forward = [base, diff_scale, diff_quat, diff_temp, diff_metal, diff_opacity];
        let reverse = [diff_opacity, diff_metal, diff_temp, diff_quat, diff_scale, base];
        let shuffled = [diff_temp, diff_scale, diff_opacity, base, diff_metal, diff_quat];

        let bytes_fwd = write_splat_pack_to_bytes(&forward).unwrap();
        let bytes_rev = write_splat_pack_to_bytes(&reverse).unwrap();
        let bytes_shf = write_splat_pack_to_bytes(&shuffled).unwrap();

        assert_eq!(bytes_fwd, bytes_rev);
        assert_eq!(bytes_fwd, bytes_shf);
    }
}
