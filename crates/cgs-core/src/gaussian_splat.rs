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

use crate::packfile::{crc32_ieee, crc32_ieee_update};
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
        if !x.is_finite()
            || !y.is_finite()
            || !self.center[0].is_finite()
            || !self.center[1].is_finite()
            || !self.det.is_finite()
            || self.det <= 0.0
            || !self.norm_2d.is_finite()
            || self.norm_2d <= 0.0
            || !self.inv_xx.is_finite()
            || !self.inv_xy.is_finite()
            || !self.inv_yy.is_finite()
        {
            return 0.0;
        }
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        let q = self.inv_xx * dx * dx + 2.0 * self.inv_xy * dx * dy + self.inv_yy * dy * dy;
        if !q.is_finite() || q > 100.0 {
            return 0.0;
        }
        let val = self.norm_2d * (-0.5 * q.max(0.0)).exp();
        if val.is_finite() { val } else { 0.0 }
    }

    /// Exact axis-aligned bounding box half-extents `(half_x, half_y)` (kpc) of the
    /// `n_sigma` Mahalanobis ellipse $(\mathbf{x} - \boldsymbol{\mu})^T \boldsymbol{\Sigma}^{-1} (\mathbf{x} - \boldsymbol{\mu}) \le n_\sigma^2$.
    #[inline]
    pub fn bounding_half_extents(&self, n_sigma: f64) -> (f64, f64) {
        if !n_sigma.is_finite() || n_sigma <= 0.0 {
            return (0.0, 0.0);
        }
        let hx = if self.cxx.is_finite() && self.cxx > 0.0 {
            n_sigma * self.cxx.sqrt()
        } else {
            0.0
        };
        let hy = if self.cyy.is_finite() && self.cyy > 0.0 {
            n_sigma * self.cyy.sqrt()
        } else {
            0.0
        };
        (
            if hx.is_finite() { hx } else { 0.0 },
            if hy.is_finite() { hy } else { 0.0 },
        )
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
    if !axis.iter().all(|v| v.is_finite()) || !angle_rad.is_finite() {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let len_raw = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    let len = if len_raw.is_finite() {
        len_raw
    } else {
        axis[0].hypot(axis[1]).hypot(axis[2])
    };
    if !len.is_finite() || len <= 1.0e-30 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let half = 0.5 * angle_rad;
    let (s, c) = half.sin_cos();
    let inv = s / len;
    let out = [
        (axis[0] * inv) as f32,
        (axis[1] * inv) as f32,
        (axis[2] * inv) as f32,
        c as f32,
    ];
    if out.iter().all(|v| v.is_finite()) {
        out
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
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
    let yaw = if yaw_z.is_finite() { yaw_z } else { 0.0 };
    let pitch = if pitch_y.is_finite() { pitch_y } else { 0.0 };
    let roll = if roll_x.is_finite() { roll_x } else { 0.0 };
    let (sz, cz) = yaw.sin_cos();
    let (sy, cy) = pitch.sin_cos();
    let (sx, cx) = roll.sin_cos();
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
        if !self.weight.is_finite() || !self.scale_kpc.iter().all(|v| v.is_finite()) {
            return 0.0;
        }
        let sx = (self.scale_kpc[0] as f64).max(MIN_SCALE_KPC);
        let sy = (self.scale_kpc[1] as f64).max(MIN_SCALE_KPC);
        let sz = (self.scale_kpc[2] as f64).max(MIN_SCALE_KPC);
        let cbrt_vol = (sx * sy * sz).cbrt();
        let score = self.weight.abs() * (cbrt_vol * cbrt_vol);
        if score.is_finite() { score } else { f64::MAX }
    }

    /// Exact 3D symmetric positive-definite covariance matrix
    /// $\boldsymbol{\Sigma}_{3\mathrm{D}} = R \, \mathrm{diag}(s_x^2, s_y^2, s_z^2) \, R^T$.
    pub fn covariance_3d(&self) -> [[f64; 3]; 3] {
        let r = quat_to_rotation_matrix(self.quat);
        let sx = if self.scale_kpc[0].is_finite() {
            (self.scale_kpc[0] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
        let sy = if self.scale_kpc[1].is_finite() {
            (self.scale_kpc[1] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
        let sz = if self.scale_kpc[2].is_finite() {
            (self.scale_kpc[2] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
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

        // Compute marginal 2D covariance directly via u = R^T r0, v = R^T r1:
        // (r_a^T Sigma_3D r_b) = (R^T r_a)^T diag(s_x^2, s_y^2, s_z^2) (R^T r_b),
        // skipping full 3x3 covariance materialization and preserving exact SPD symmetry.
        let r = quat_to_rotation_matrix(self.quat);
        let sx = if self.scale_kpc[0].is_finite() {
            (self.scale_kpc[0] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
        let sy = if self.scale_kpc[1].is_finite() {
            (self.scale_kpc[1] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
        let sz = if self.scale_kpc[2].is_finite() {
            (self.scale_kpc[2] as f64).max(MIN_SCALE_KPC)
        } else {
            MIN_SCALE_KPC
        };
        let d0 = sx * sx;
        let d1 = sy * sy;
        let d2 = sz * sz;

        let r0 = view_rot[0];
        let r1 = view_rot[1];
        let u0 = r[0][0] * r0[0] + r[1][0] * r0[1] + r[2][0] * r0[2];
        let u1 = r[0][1] * r0[0] + r[1][1] * r0[1] + r[2][1] * r0[2];
        let u2 = r[0][2] * r0[0] + r[1][2] * r0[1] + r[2][2] * r0[2];
        let v0 = r[0][0] * r1[0] + r[1][0] * r1[1] + r[2][0] * r1[2];
        let v1 = r[0][1] * r1[0] + r[1][1] * r1[1] + r[2][1] * r1[2];
        let v2 = r[0][2] * r1[0] + r[1][2] * r1[1] + r[2][2] * r1[2];

        let min_var = MIN_SCALE_KPC * MIN_SCALE_KPC;
        let min_det = min_var * min_var;
        let mut cxx = (u0 * u0 * d0 + u1 * u1 * d1 + u2 * u2 * d2).max(min_var);
        let mut cxy = u0 * v0 * d0 + u1 * v1 * d1 + u2 * v2 * d2;
        let mut cyy = (v0 * v0 * d0 + v1 * v1 * d1 + v2 * v2 * d2).max(min_var);

        if !cxx.is_finite() || !cxy.is_finite() || !cyy.is_finite() {
            cxx = min_var;
            cxy = 0.0;
            cyy = min_var;
        }

        let mut det = cxx * cyy - cxy * cxy;
        if !(det.is_finite() && det >= min_det) {
            // Regularize the 2D covariance isotropically so (cxx, cxy, cyy), det,
            // precision matrix, and norm_2d remain mutually exact and SPD.
            let trace = cxx + cyy;
            let deficit = if det.is_finite() {
                (min_det - det).max(min_det)
            } else {
                min_det
            };
            let quad_eps = 0.5 * (-trace + trace.hypot(2.0 * deficit.sqrt()));
            let eps = quad_eps.max(min_var).max(trace * 1.0e-12);
            if eps.is_finite() && (cxx + eps).is_finite() && (cyy + eps).is_finite() {
                cxx += eps;
                cyy += eps;
                det = cxx * cyy - cxy * cxy;
            }
            if !(det.is_finite() && det >= min_det) {
                cxx = min_var;
                cxy = 0.0;
                cyy = min_var;
                det = min_det;
            }
        }
        let mut inv_det = det.recip();
        let mut inv_xx = cyy * inv_det;
        let mut inv_xy = -cxy * inv_det;
        let mut inv_yy = cxx * inv_det;
        let mut norm_2d = 1.0 / (2.0 * PI * det.sqrt());
        if !(inv_det.is_finite()
            && inv_xx.is_finite()
            && inv_xy.is_finite()
            && inv_yy.is_finite()
            && norm_2d.is_finite()
            && norm_2d > 0.0)
        {
            cxx = min_var;
            cxy = 0.0;
            cyy = min_var;
            det = min_det;
            inv_det = det.recip();
            inv_xx = cyy * inv_det;
            inv_xy = 0.0;
            inv_yy = cxx * inv_det;
            norm_2d = 1.0 / (2.0 * PI * det.sqrt());
        }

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
/// by a projected Gaussian within `cutoff`, using precomputed `inv_dx` and `inv_dy`.
#[inline]
fn projected_pixel_bounds_inv(
    proj: &ProjectedGaussian2D,
    grid: &ProjectionGridSpec,
    inv_dx: f64,
    inv_dy: f64,
    cutoff: f64,
) -> Option<(usize, usize, usize, usize)> {
    if grid.nx == 0
        || grid.ny == 0
        || !inv_dx.is_finite()
        || !inv_dy.is_finite()
        || inv_dx <= 0.0
        || inv_dy <= 0.0
        || !grid.x_min_kpc.is_finite()
        || !grid.x_max_kpc.is_finite()
        || !grid.y_min_kpc.is_finite()
        || !grid.y_max_kpc.is_finite()
    {
        return None;
    }
    if !proj.center[0].is_finite()
        || !proj.center[1].is_finite()
        || !proj.det.is_finite()
        || proj.det <= 0.0
        || !proj.norm_2d.is_finite()
        || !proj.inv_xx.is_finite()
        || !proj.inv_xy.is_finite()
        || !proj.inv_yy.is_finite()
    {
        return None;
    }
    let (half_x, half_y) = proj.bounding_half_extents(cutoff);
    if !half_x.is_finite() || !half_y.is_finite() {
        return None;
    }

    let x_lo = proj.center[0] - half_x;
    let x_hi = proj.center[0] + half_x;
    let y_lo = proj.center[1] - half_y;
    let y_hi = proj.center[1] + half_y;
    if !x_lo.is_finite() || !x_hi.is_finite() || !y_lo.is_finite() || !y_hi.is_finite() {
        return None;
    }

    if !x_lo.is_finite()
        || !x_hi.is_finite()
        || !y_lo.is_finite()
        || !y_hi.is_finite()
        || x_hi < grid.x_min_kpc
        || x_lo > grid.x_max_kpc
        || y_hi < grid.y_min_kpc
        || y_lo > grid.y_max_kpc
    {
        return None;
    }

    let max_x = grid.nx - 1;
    let max_y = grid.ny - 1;
    let ix_min = (((x_lo - grid.x_min_kpc) * inv_dx).floor().max(0.0) as usize).min(max_x);
    let ix_max = (((x_hi - grid.x_min_kpc) * inv_dx).ceil().max(0.0) as usize).min(max_x);
    let iy_min = (((y_lo - grid.y_min_kpc) * inv_dy).floor().max(0.0) as usize).min(max_y);
    let iy_max = (((y_hi - grid.y_min_kpc) * inv_dy).ceil().max(0.0) as usize).min(max_y);
    if ix_min > ix_max || iy_min > iy_max {
        return None;
    }
    Some((ix_min, ix_max, iy_min, iy_max))
}

#[inline]
fn saturating_finite_add(acc: &mut f64, delta: f64) {
    if delta.is_finite() {
        let sum = *acc + delta;
        *acc = if sum.is_finite() {
            sum
        } else if sum.is_sign_positive() {
            f64::MAX
        } else {
            f64::MIN
        };
    }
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
    let Some(n_pix) = grid.nx.checked_mul(grid.ny) else {
        let mut input_total_weight = 0.0_f64;
        for s in splats {
            saturating_finite_add(&mut input_total_weight, s.weight);
        }
        return OpticallyThinMapResult {
            nx: grid.nx,
            ny: grid.ny,
            dx_kpc: dx,
            dy_kpc: dy,
            map: Vec::new(),
            integrated_weight: 0.0,
            input_total_weight,
        };
    };
    let mut map = vec![0.0_f64; n_pix];
    let mut input_total_weight = 0.0_f64;

    if n_pix == 0
        || !dx.is_finite()
        || !dy.is_finite()
        || dx <= 0.0
        || dy <= 0.0
        || !grid.x_min_kpc.is_finite()
        || !grid.x_max_kpc.is_finite()
        || !grid.y_min_kpc.is_finite()
        || !grid.y_max_kpc.is_finite()
        || !view_rot.iter().flatten().all(|v| v.is_finite())
    {
        for s in splats {
            saturating_finite_add(&mut input_total_weight, s.weight);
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

    let inv_dx = 1.0 / dx;
    let inv_dy = 1.0 / dy;
    let x_origin = grid.x_min_kpc + 0.5 * dx;
    let y_origin = grid.y_min_kpc + 0.5 * dy;
    let cutoff = if grid.cutoff_sigma.is_finite() && grid.cutoff_sigma > 0.0 {
        grid.cutoff_sigma
    } else {
        DEFAULT_CUTOFF_SIGMA
    };

    for splat in splats {
        if !splat.weight.is_finite()
            || splat.weight == 0.0
            || !splat.position_kpc.iter().all(|v| v.is_finite())
            || !splat.scale_kpc.iter().all(|v| v.is_finite())
            || !splat.quat.iter().all(|v| v.is_finite())
        {
            continue;
        }
        let proj = splat.project_orthographic(view_rot);
        if !proj.center[0].is_finite()
            || !proj.center[1].is_finite()
            || !proj.det.is_finite()
            || proj.det <= 0.0
            || !proj.norm_2d.is_finite()
        {
            continue;
        }
        let w_norm = splat.weight * proj.norm_2d;
        if !w_norm.is_finite() {
            continue;
        }
        saturating_finite_add(&mut input_total_weight, splat.weight);
        let Some((ix_min, ix_max, iy_min, iy_max)) =
            projected_pixel_bounds_inv(&proj, grid, inv_dx, inv_dy, cutoff)
        else {
            continue;
        };

        let cx = proj.center[0];
        let cy = proj.center[1];
        let inv_xx = proj.inv_xx;
        let two_inv_xy = 2.0 * proj.inv_xy;
        let inv_yy = proj.inv_yy;
        let dx_start = (x_origin + (ix_min as f64) * dx) - cx;

        for iy in iy_min..=iy_max {
            let dy_c = (y_origin + (iy as f64) * dy) - cy;
            let q_yy = inv_yy * dy_c * dy_c;
            let b_x = two_inv_xy * dy_c;
            let row = &mut map[iy * grid.nx + ix_min..=iy * grid.nx + ix_max];
            let mut dx_c = dx_start;
            for slot in row.iter_mut() {
                let q = dx_c * (inv_xx * dx_c + b_x) + q_yy;
                if q.is_finite() && q <= 100.0 {
                    let contrib = w_norm * (-0.5 * q.max(0.0)).exp();
                    saturating_finite_add(slot, contrib);
                }
                dx_c += dx;
            }
        }
    }

    let pixel_area = dx * dy;
    let mut map_sum = 0.0_f64;
    for &v in &map {
        saturating_finite_add(&mut map_sum, v);
    }
    let raw_integrated = map_sum * pixel_area;
    let integrated_weight = if raw_integrated.is_finite() {
        raw_integrated
    } else if !pixel_area.is_finite() || pixel_area == 0.0 || map_sum == 0.0 {
        0.0
    } else if raw_integrated.is_sign_positive() {
        f64::MAX
    } else {
        f64::MIN
    };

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
    let Some(n_pix) = grid.nx.checked_mul(grid.ny) else {
        return BeerLambertMapResult {
            nx: grid.nx,
            ny: grid.ny,
            dx_kpc: dx,
            dy_kpc: dy,
            intensity: Vec::new(),
            transmittance: Vec::new(),
            optical_depth: Vec::new(),
        };
    };
    let mut intensity = vec![0.0_f64; n_pix];
    let mut transmittance = vec![1.0_f64; n_pix];
    let mut optical_depth = vec![0.0_f64; n_pix];

    if n_pix == 0
        || !dx.is_finite()
        || !dy.is_finite()
        || dx <= 0.0
        || dy <= 0.0
        || !grid.x_min_kpc.is_finite()
        || !grid.x_max_kpc.is_finite()
        || !grid.y_min_kpc.is_finite()
        || !grid.y_max_kpc.is_finite()
        || !view_rot.iter().flatten().all(|v| v.is_finite())
        || splats.is_empty()
    {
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

    let inv_dx = 1.0 / dx;
    let inv_dy = 1.0 / dy;
    let x_origin = grid.x_min_kpc + 0.5 * dx;
    let y_origin = grid.y_min_kpc + 0.5 * dy;
    let cutoff = if grid.cutoff_sigma.is_finite() && grid.cutoff_sigma > 0.0 {
        grid.cutoff_sigma
    } else {
        DEFAULT_CUTOFF_SIGMA
    };

    // Project, frustum-cull, and skip no-op splats before front-to-back depth sorting.
    type ProjectedBounded = (usize, ProjectedGaussian2D, (usize, usize, usize, usize));
    let mut projected: Vec<ProjectedBounded> = Vec::with_capacity(splats.len());
    for (idx, s) in splats.iter().enumerate() {
        if s.weight == 0.0
            || !s.weight.is_finite()
            || !s.opacity_kappa.is_finite()
            || !s.position_kpc.iter().all(|v| v.is_finite())
            || !s.scale_kpc.iter().all(|v| v.is_finite())
            || !s.quat.iter().all(|v| v.is_finite())
        {
            continue;
        }
        let kappa = (s.opacity_kappa as f64).max(0.0);
        if s.phase == SplatPhase::Dust && kappa == 0.0 {
            continue;
        }
        let proj = s.project_orthographic(view_rot);
        if !proj.depth_z.is_finite() || !(s.weight * proj.norm_2d).is_finite() {
            continue;
        }
        if let Some(bounds) = projected_pixel_bounds_inv(&proj, grid, inv_dx, inv_dy, cutoff) {
            projected.push((idx, proj, bounds));
        }
    }
    projected.sort_unstable_by(|(ia, pa, _), (ib, pb, _)| {
        pa.depth_z.total_cmp(&pb.depth_z).then_with(|| ia.cmp(ib))
    });

    for (idx, proj, (ix_min, ix_max, iy_min, iy_max)) in projected {
        let splat = &splats[idx];
        let w_norm = splat.weight * proj.norm_2d;
        let kappa = (splat.opacity_kappa as f64).max(0.0);
        let is_dust = splat.phase == SplatPhase::Dust;
        let cx = proj.center[0];
        let cy = proj.center[1];
        let inv_xx = proj.inv_xx;
        let two_inv_xy = 2.0 * proj.inv_xy;
        let inv_yy = proj.inv_yy;
        let dx_start = (x_origin + (ix_min as f64) * dx) - cx;

        if is_dust {
            // Pure absorber (kappa > 0.0 guaranteed)
            let kappa_w_norm = kappa * w_norm;
            let kappa_w_finite = kappa_w_norm.is_finite();
            for iy in iy_min..=iy_max {
                let dy_c = (y_origin + (iy as f64) * dy) - cy;
                let q_yy = inv_yy * dy_c * dy_c;
                let b_x = two_inv_xy * dy_c;
                let row_start = iy * grid.nx + ix_min;
                let row_end = iy * grid.nx + ix_max;
                let mut dx_c = dx_start;
                for p_idx in row_start..=row_end {
                    let q = dx_c * (inv_xx * dx_c + b_x) + q_yy;
                    if q.is_finite() && q <= 100.0 {
                        let e = (-0.5 * q.max(0.0)).exp();
                        let tau_raw = if kappa_w_finite {
                            kappa_w_norm * e
                        } else {
                            kappa * (w_norm * e)
                        };
                        let tau = tau_raw.max(0.0);
                        if tau > 0.0 {
                            if tau.is_finite() {
                                let alpha = -(-tau).exp_m1();
                                transmittance[p_idx] *= 1.0 - alpha;
                                saturating_finite_add(&mut optical_depth[p_idx], tau);
                            } else {
                                // Finite kappa * sigma overflowed to +inf -> opaque slab limit.
                                transmittance[p_idx] = 0.0;
                                optical_depth[p_idx] = f64::MAX;
                            }
                        }
                    }
                    dx_c += dx;
                }
            }
        } else if kappa == 0.0 {
            // Optically thin emitter (tau == 0 everywhere; skip exp_m1 and transmittance updates)
            for iy in iy_min..=iy_max {
                let dy_c = (y_origin + (iy as f64) * dy) - cy;
                let q_yy = inv_yy * dy_c * dy_c;
                let b_x = two_inv_xy * dy_c;
                let row_start = iy * grid.nx + ix_min;
                let row_end = iy * grid.nx + ix_max;
                let mut dx_c = dx_start;
                for p_idx in row_start..=row_end {
                    let q = dx_c * (inv_xx * dx_c + b_x) + q_yy;
                    if q.is_finite() && q <= 100.0 {
                        let sigma = w_norm * (-0.5 * q.max(0.0)).exp();
                        if sigma.is_finite() && sigma != 0.0 {
                            let contrib = transmittance[p_idx] * sigma;
                            saturating_finite_add(&mut intensity[p_idx], contrib);
                        }
                    }
                    dx_c += dx;
                }
            }
        } else {
            // Self-absorbing emitter (kappa > 0.0)
            for iy in iy_min..=iy_max {
                let dy_c = (y_origin + (iy as f64) * dy) - cy;
                let q_yy = inv_yy * dy_c * dy_c;
                let b_x = two_inv_xy * dy_c;
                let row_start = iy * grid.nx + ix_min;
                let row_end = iy * grid.nx + ix_max;
                let mut dx_c = dx_start;
                for p_idx in row_start..=row_end {
                    let q = dx_c * (inv_xx * dx_c + b_x) + q_yy;
                    if q.is_finite() && q <= 100.0 {
                        let sigma = w_norm * (-0.5 * q.max(0.0)).exp();
                        if sigma.is_finite() && sigma != 0.0 {
                            let t_curr = transmittance[p_idx];
                            let tau = (kappa * sigma).max(0.0);
                            if tau > 0.0 {
                                if tau.is_finite() {
                                    let alpha = -(-tau).exp_m1();
                                    let self_abs = if tau < 1.0e-7 {
                                        1.0 - 0.5 * tau + (tau * tau) / 6.0
                                    } else {
                                        alpha / tau
                                    };
                                    let contrib = t_curr * sigma * self_abs;
                                    saturating_finite_add(&mut intensity[p_idx], contrib);
                                    transmittance[p_idx] = t_curr * (1.0 - alpha);
                                    saturating_finite_add(&mut optical_depth[p_idx], tau);
                                } else {
                                    // Opaque-slab limit (tau -> +inf): sigma * (1 - exp(-tau)) / tau -> 1 / kappa.
                                    let inv_kappa = 1.0 / kappa;
                                    if inv_kappa.is_finite() {
                                        saturating_finite_add(
                                            &mut intensity[p_idx],
                                            t_curr * inv_kappa,
                                        );
                                    }
                                    transmittance[p_idx] = 0.0;
                                    optical_depth[p_idx] = f64::MAX;
                                }
                            } else {
                                let contrib = t_curr * sigma;
                                saturating_finite_add(&mut intensity[p_idx], contrib);
                            }
                        }
                    }
                    dx_c += dx;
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

#[inline]
fn splat_is_finite(s: &AstroGaussianSplat) -> bool {
    s.weight.is_finite()
        && s.position_kpc.iter().all(|v| v.is_finite())
        && s.scale_kpc.iter().all(|v| v.is_finite())
        && s.quat.iter().all(|v| v.is_finite())
        && s.temperature_k.is_finite()
        && s.metallicity_zsun.is_finite()
        && s.opacity_kappa.is_finite()
}

/// Deterministic comparator ordering splats by descending physical importance,
/// with total-order tie-breakers across all serialized fields so equivalent input
/// permutations always produce byte-for-byte identical `CGSSPLT1` packs.
fn compare_splat_importance_desc(a: &AstroGaussianSplat, b: &AstroGaussianSplat) -> Ordering {
    let qa = normalize_quat_f64(a.quat);
    let qb = normalize_quat_f64(b.quat);
    splat_is_finite(b)
        .cmp(&splat_is_finite(a))
        .then_with(|| b.importance_score().total_cmp(&a.importance_score()))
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

/// Decode and validate a single 64-byte little-endian `CGSSPLT1` splat record.
pub fn decode_splat_record_bytes(buf: &[u8; 64]) -> Result<AstroGaussianSplat, SplatError> {
    decode_splat_record(buf)
}

/// Read and validate the 40-byte little-endian `CGSSPLT1` header from `reader`.
pub fn read_splat_pack_header<R: Read>(
    reader: &mut R,
    limits: SplatPackLimits,
) -> Result<SplatPackHeader, SplatError> {
    read_header(reader, limits)
}

/// Encode a valid 40-byte little-endian `CGSSPLT1` header with computed IEEE 802.3 header CRC32.
pub fn encode_splat_pack_header(
    splat_count: u32,
    payload_crc32: u32,
    total_weight: f64,
    bounding_radius_kpc: f32,
) -> Result<[u8; SPLAT_PACK_HEADER_SIZE], SplatError> {
    if !total_weight.is_finite() || !bounding_radius_kpc.is_finite() || bounding_radius_kpc < 0.0 {
        return Err(SplatError::InvalidSplat(
            "summary metadata overflowed to non-finite or negative value".into(),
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
        cursor.write_f32::<LittleEndian>(bounding_radius_kpc)?;
    }
    let header_crc32 = crc32_ieee(&hdr_bytes[..36]);
    (&mut hdr_bytes[36..40]).write_u32::<LittleEndian>(header_crc32)?;
    Ok(hdr_bytes)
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

/// Fixed number of 64-byte splat records streamed per I/O chunk (1024 * 64 = 64 KiB).
const STREAM_CHUNK_RECORDS: usize = 1024;
const STREAM_CHUNK_BYTES: usize = STREAM_CHUNK_RECORDS * (SPLAT_RECORD_BYTES as usize);

/// Read and fully verify a `CGSSPLT1` binary pack with custom [`SplatPackLimits`].
pub fn read_splat_pack_with_limits<R: Read>(
    reader: &mut R,
    limits: SplatPackLimits,
) -> Result<(SplatPackHeader, Vec<AstroGaussianSplat>), SplatError> {
    let header = read_header(reader, limits)?;
    let total_records = header.splat_count as usize;
    let _expected_payload_bytes = total_records
        .checked_mul(SPLAT_RECORD_BYTES as usize)
        .ok_or_else(|| SplatError::InvalidSplat("payload size overflow".into()))?;

    let mut chunk = vec![0u8; STREAM_CHUNK_BYTES];
    let mut splats = Vec::with_capacity(total_records.min(STREAM_CHUNK_RECORDS));
    let mut computed_crc = 0u32;
    let mut remaining = total_records;
    let mut first_decode_err: Option<SplatError> = None;

    while remaining > 0 {
        let batch_records = remaining.min(STREAM_CHUNK_RECORDS);
        let batch_bytes = batch_records * (SPLAT_RECORD_BYTES as usize);
        reader.read_exact(&mut chunk[..batch_bytes]).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                SplatError::Truncated("incomplete CGSSPLT1 payload".into())
            } else {
                SplatError::Io(e)
            }
        })?;

        computed_crc = crc32_ieee_update(computed_crc, &chunk[..batch_bytes]);
        if first_decode_err.is_none() {
            let (records, _) = chunk[..batch_bytes].as_chunks::<64>();
            for rec in records {
                match decode_splat_record(rec) {
                    Ok(s) => splats.push(s),
                    Err(e) => {
                        first_decode_err = Some(e);
                        break;
                    }
                }
            }
        }
        remaining -= batch_records;
    }

    // Reject trailing bytes beyond the declared payload.
    let mut extra = [0u8; 1];
    if reader.read(&mut extra)? > 0 {
        return Err(SplatError::TrailingBytes);
    }

    if computed_crc != header.payload_crc32 {
        return Err(SplatError::PayloadCrcMismatch {
            expected: header.payload_crc32,
            actual: computed_crc,
        });
    }

    if let Some(err) = first_decode_err {
        return Err(err);
    }

    Ok((header, splats))
}

/// Read only the top `max_splats` most important splats from a `CGSSPLT1` stream for
/// instant progressive loading (Google-Earth LOD).
///
/// Always verifies the 40-byte header CRC32 and validates every decoded splat record.
/// When `max_splats >= header.splat_count`, also verifies the full payload CRC32 and
/// rejects trailing bytes beyond the declared payload.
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
    let _prefix_bytes = to_read
        .checked_mul(SPLAT_RECORD_BYTES as usize)
        .ok_or_else(|| SplatError::InvalidSplat("prefix byte size overflow".into()))?;

    let verify_full_crc = to_read == header.splat_count as usize;
    let mut chunk = vec![0u8; STREAM_CHUNK_BYTES];
    let mut splats = Vec::with_capacity(to_read.min(STREAM_CHUNK_RECORDS));
    let mut computed_crc = 0u32;
    let mut remaining = to_read;
    let mut first_decode_err: Option<SplatError> = None;

    while remaining > 0 {
        let batch_records = remaining.min(STREAM_CHUNK_RECORDS);
        let batch_bytes = batch_records * (SPLAT_RECORD_BYTES as usize);
        reader.read_exact(&mut chunk[..batch_bytes]).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                SplatError::Truncated(format!(
                    "incomplete CGSSPLT1 prefix (requested {to_read} splats)"
                ))
            } else {
                SplatError::Io(e)
            }
        })?;

        if verify_full_crc {
            computed_crc = crc32_ieee_update(computed_crc, &chunk[..batch_bytes]);
        }
        if first_decode_err.is_none() {
            let (records, _) = chunk[..batch_bytes].as_chunks::<64>();
            for rec in records {
                match decode_splat_record(rec) {
                    Ok(s) => splats.push(s),
                    Err(e) => {
                        if verify_full_crc {
                            first_decode_err = Some(e);
                            break;
                        } else {
                            return Err(e);
                        }
                    }
                }
            }
        }
        remaining -= batch_records;
    }

    // If the prefix covers the entire pack, reject trailing bytes and verify payload CRC32.
    if verify_full_crc {
        let mut extra = [0u8; 1];
        if reader.read(&mut extra)? > 0 {
            return Err(SplatError::TrailingBytes);
        }
        if computed_crc != header.payload_crc32 {
            return Err(SplatError::PayloadCrcMismatch {
                expected: header.payload_crc32,
                actual: computed_crc,
            });
        }
    }

    if let Some(err) = first_decode_err {
        return Err(err);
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

    let mut out = Vec::with_capacity(n_gas.saturating_add(n_stars));
    let min_scale = if config.min_scale_kpc.is_finite() {
        config.min_scale_kpc.max(MIN_SCALE_KPC as f32)
    } else {
        MIN_SCALE_KPC as f32
    };
    let dust_kappa = if config.dust_opacity_kappa.is_finite() {
        config.dust_opacity_kappa.max(0.0)
    } else {
        0.0
    };
    let max_aniso = if config.max_anisotropy.is_finite() {
        config.max_anisotropy.max(1.0) as f64
    } else {
        1.0
    };
    let v_scale = if config.shear_v_scale_kms.is_finite() {
        config.shear_v_scale_kms.max(1.0) as f64
    } else {
        SnapshotSplatConfig::default().shear_v_scale_kms.max(1.0) as f64
    };
    let hsml_factor = if config.hsml_to_sigma.is_finite() {
        config.hsml_to_sigma.max(1.0e-4)
    } else {
        SnapshotSplatConfig::default().hsml_to_sigma.max(1.0e-4)
    };

    for i in 0..n_gas {
        let mass = snapshot.mass_msun.get(i).copied().unwrap_or(0.0) as f64;
        if !mass.is_finite() || mass <= 0.0 {
            continue;
        }
        let (Some(&x), Some(&y), Some(&z)) = (
            snapshot.x_kpc.get(i),
            snapshot.y_kpc.get(i),
            snapshot.z_kpc.get(i),
        ) else {
            continue;
        };
        let pos = [x, y, z];
        if !pos.iter().all(|v| v.is_finite()) {
            continue;
        }
        let hsml = snapshot
            .hsml_kpc
            .get(i)
            .copied()
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(1.0);
        let s0 = ((hsml as f64) * (hsml_factor as f64)).max(min_scale as f64);
        if !s0.is_finite() {
            continue;
        }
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
            let stretch_cbrt = stretch.cbrt();
            let s_major = (s0 * (stretch_cbrt * stretch_cbrt)).min(f32::MAX as f64);
            let s_perp = (s0 / stretch_cbrt)
                .max(min_scale as f64)
                .min(f32::MAX as f64);
            let q = quat_align_x_to_dir([vx, vy, vz]);
            let ph = if stretch >= 1.5 {
                SplatPhase::Filament
            } else {
                SplatPhase::Gas
            };
            ([s_major as f32, s_perp as f32, s_perp as f32], q, ph)
        } else {
            let s_iso = s0.min(f32::MAX as f64) as f32;
            ([s_iso; 3], [0.0, 0.0, 0.0, 1.0], SplatPhase::Gas)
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
                    opacity_kappa: dust_kappa,
                    phase: SplatPhase::Dust,
                });
            }
        }
    }

    if config.include_stars {
        if let Some(stars) = &snapshot.stars {
            for i in 0..stars.len() {
                let (Some(&x), Some(&y), Some(&z)) = (
                    stars.x_kpc.get(i),
                    stars.y_kpc.get(i),
                    stars.z_kpc.get(i),
                ) else {
                    continue;
                };
                let pos = [x, y, z];
                if !pos.iter().all(|v| v.is_finite()) {
                    continue;
                }
                let star_hsml = stars
                    .hsml_kpc
                    .get(i)
                    .copied()
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .unwrap_or(0.2);
                let s0_f64 = ((star_hsml as f64) * (hsml_factor as f64)).max(min_scale as f64);
                if !s0_f64.is_finite() {
                    continue;
                }
                let s0 = s0_f64.min(f32::MAX as f64) as f32;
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
                    .filter(|v| v.is_finite())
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

// ============================================================================
// Training-Free Moment-Conserving Hierarchical Octree Merger (Wave 96A)
// ============================================================================

/// Exact double-precision 0th, 1st, and 2nd spatial moments of an ensemble of
/// 3D Gaussian splats:
/// - 0th moment: total physical weight $W = \sum_k w_k$
/// - 1st moment: center of mass $\boldsymbol{\mu} = \frac{1}{W} \sum_k w_k \boldsymbol{\mu}_k$
/// - 2nd moment: global anisotropic covariance
///   $\boldsymbol{\Sigma} = \frac{1}{W} \sum_k w_k \left(\boldsymbol{\Sigma}_k + (\boldsymbol{\mu}_k - \boldsymbol{\mu})(\boldsymbol{\mu}_k - \boldsymbol{\mu})^T\right)$
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GaussianMoments64 {
    pub weight: f64,
    pub mean_kpc: [f64; 3],
    pub cov_kpc2: [[f64; 3]; 3],
}

impl GaussianMoments64 {
    /// Compute exact moments for a single validated splat.
    pub fn from_splat(splat: &AstroGaussianSplat) -> Result<Self, SplatError> {
        splat.validate()?;
        if !splat.weight.is_finite() || splat.weight <= 0.0 {
            return Err(SplatError::InvalidSplat(
                "moment-conserving merge requires strictly positive finite weights".into(),
            ));
        }
        Ok(Self {
            weight: splat.weight,
            mean_kpc: [
                splat.position_kpc[0] as f64,
                splat.position_kpc[1] as f64,
                splat.position_kpc[2] as f64,
            ],
            cov_kpc2: splat.covariance_3d(),
        })
    }

    /// Combine a non-empty slice of [`GaussianMoments64`] via the exact parallel-axis
    /// (Huygens–Steiner) theorem, conserving 0th, 1st, and 2nd moments identically.
    pub fn combine(children: &[Self]) -> Result<Self, SplatError> {
        if children.is_empty() {
            return Err(SplatError::InvalidSplat(
                "cannot combine empty moment slice".into(),
            ));
        }
        let mut total_w = 0.0_f64;
        let mut weighted_mu = [0.0_f64; 3];
        for c in children {
            if !c.weight.is_finite() || c.weight <= 0.0 {
                return Err(SplatError::InvalidSplat(
                    "moment-conserving merge requires strictly positive finite weights".into(),
                ));
            }
            if !c.mean_kpc.iter().all(|v| v.is_finite())
                || !c.cov_kpc2.iter().flatten().all(|v| v.is_finite())
            {
                return Err(SplatError::InvalidSplat(
                    "moment-conserving merge requires finite mean and covariance".into(),
                ));
            }
            total_w += c.weight;
            weighted_mu[0] += c.weight * c.mean_kpc[0];
            weighted_mu[1] += c.weight * c.mean_kpc[1];
            weighted_mu[2] += c.weight * c.mean_kpc[2];
        }
        if !total_w.is_finite() || total_w <= 0.0 {
            return Err(SplatError::InvalidSplat(
                "total merged weight must be finite and strictly positive".into(),
            ));
        }
        let inv_w = total_w.recip();
        let mean_kpc = [
            weighted_mu[0] * inv_w,
            weighted_mu[1] * inv_w,
            weighted_mu[2] * inv_w,
        ];

        let mut cov = [[0.0_f64; 3]; 3];
        for c in children {
            let d = [
                c.mean_kpc[0] - mean_kpc[0],
                c.mean_kpc[1] - mean_kpc[1],
                c.mean_kpc[2] - mean_kpc[2],
            ];
            let w = c.weight;
            for i in 0..3 {
                for j in i..3 {
                    cov[i][j] += w * (c.cov_kpc2[i][j] + d[i] * d[j]);
                }
            }
        }
        for i in 0..3 {
            for j in i..3 {
                let v = cov[i][j] * inv_w;
                cov[i][j] = v;
                cov[j][i] = v;
            }
        }

        if !mean_kpc.iter().all(|v| v.is_finite())
            || !cov.iter().flatten().all(|v| v.is_finite())
        {
            return Err(SplatError::InvalidSplat(
                "combined moments overflowed to non-finite value".into(),
            ));
        }

        Ok(Self {
            weight: total_w,
            mean_kpc,
            cov_kpc2: cov,
        })
    }
}

/// Compute exact double-precision global 0th, 1st, and 2nd moments of a splat ensemble.
pub fn compute_splat_moments_f64(
    splats: &[AstroGaussianSplat],
) -> Result<GaussianMoments64, SplatError> {
    if splats.is_empty() {
        return Err(SplatError::InvalidSplat(
            "cannot compute moments of empty splat slice".into(),
        ));
    }
    let mut total_w = 0.0_f64;
    let mut weighted_mu = [0.0_f64; 3];
    for s in splats {
        s.validate()?;
        if !s.weight.is_finite() || s.weight <= 0.0 {
            return Err(SplatError::InvalidSplat(
                "moment computation requires strictly positive finite weights".into(),
            ));
        }
        total_w += s.weight;
        weighted_mu[0] += s.weight * (s.position_kpc[0] as f64);
        weighted_mu[1] += s.weight * (s.position_kpc[1] as f64);
        weighted_mu[2] += s.weight * (s.position_kpc[2] as f64);
    }
    if !total_w.is_finite() || total_w <= 0.0 {
        return Err(SplatError::InvalidSplat(
            "total weight must be finite and strictly positive".into(),
        ));
    }
    let inv_w = total_w.recip();
    let mean_kpc = [
        weighted_mu[0] * inv_w,
        weighted_mu[1] * inv_w,
        weighted_mu[2] * inv_w,
    ];

    let mut cov = [[0.0_f64; 3]; 3];
    for s in splats {
        let scov = s.covariance_3d();
        let d = [
            (s.position_kpc[0] as f64) - mean_kpc[0],
            (s.position_kpc[1] as f64) - mean_kpc[1],
            (s.position_kpc[2] as f64) - mean_kpc[2],
        ];
        let w = s.weight;
        for i in 0..3 {
            for j in i..3 {
                cov[i][j] += w * (scov[i][j] + d[i] * d[j]);
            }
        }
    }
    for i in 0..3 {
        for j in i..3 {
            let v = cov[i][j] * inv_w;
            cov[i][j] = v;
            cov[j][i] = v;
        }
    }

    if !mean_kpc.iter().all(|v| v.is_finite())
        || !cov.iter().flatten().all(|v| v.is_finite())
    {
        return Err(SplatError::InvalidSplat(
            "computed moments overflowed to non-finite value".into(),
        ));
    }

    Ok(GaussianMoments64 {
        weight: total_w,
        mean_kpc,
        cov_kpc2: cov,
    })
}

/// Exact symmetric $3 \times 3$ Jacobi eigendecomposition.
///
/// Returns `(eigenvalues_desc, rot)` where `eigenvalues_desc[0] >= eigenvalues_desc[1] >= eigenvalues_desc[2]`,
/// columns of `rot` are orthonormal eigenvectors (`rot^T * rot = I`), `det(rot) = +1` (proper right-handed
/// rotation), and `rot * diag(eigenvalues_desc) * rot^T = sym` to double-precision accuracy.
pub fn jacobi_eigen_sym3x3(sym: &[[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    if !sym.iter().flatten().all(|v| v.is_finite()) {
        return (
            [0.0, 0.0, 0.0],
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        );
    }
    // Symmetrize input defensively.
    let mut a = [
        [sym[0][0], 0.5 * (sym[0][1] + sym[1][0]), 0.5 * (sym[0][2] + sym[2][0])],
        [0.5 * (sym[0][1] + sym[1][0]), sym[1][1], 0.5 * (sym[1][2] + sym[2][1])],
        [0.5 * (sym[0][2] + sym[2][0]), 0.5 * (sym[1][2] + sym[2][1]), sym[2][2]],
    ];
    let mut v = [
        [1.0_f64, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    ];

    const MAX_SWEEPS: usize = 64;
    for _ in 0..MAX_SWEEPS {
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

        let diag_scale = (a[0][0].abs() + a[1][1].abs() + a[2][2].abs()).max(1.0e-30);
        if !max_off.is_finite() || !diag_scale.is_finite() || max_off <= 1.0e-15 * diag_scale {
            break;
        }

        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        if !apq.is_finite() || apq == 0.0 {
            break;
        }
        let tau = (aqq - app) / (2.0 * apq);
        if !tau.is_finite() {
            break;
        }
        let t = if tau >= 0.0 {
            1.0 / (tau + tau.hypot(1.0))
        } else {
            -1.0 / (-tau + tau.hypot(1.0))
        };
        let c = (1.0 + t * t).sqrt().recip();
        let s = t * c;
        if !c.is_finite() || !s.is_finite() {
            break;
        }

        // Update A = J^T A J
        let r = 3 - p - q;
        let arp = a[r][p];
        let arq = a[r][q];

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        let new_arp = c * arp - s * arq;
        let new_arq = s * arp + c * arq;
        a[r][p] = new_arp;
        a[p][r] = new_arp;
        a[r][q] = new_arq;
        a[q][r] = new_arq;

        // Accumulate eigenvectors V = V J
        for row in &mut v {
            let vp = row[p];
            let vq = row[q];
            row[p] = c * vp - s * vq;
            row[q] = s * vp + c * vq;
        }
    }

    // Sort eigenpairs by descending eigenvalue.
    let mut order = [0usize, 1, 2];
    let diag = [a[0][0], a[1][1], a[2][2]];
    order.sort_by(|&i, &j| diag[j].total_cmp(&diag[i]).then_with(|| i.cmp(&j)));

    let eigenvalues = [diag[order[0]], diag[order[1]], diag[order[2]]];
    let mut rot = [[0.0_f64; 3]; 3];
    for row in 0..3 {
        for col in 0..3 {
            rot[row][col] = v[row][order[col]];
        }
    }

    // Enforce right-handedness: det(rot) == +1.
    let det = rot[0][0] * (rot[1][1] * rot[2][2] - rot[1][2] * rot[2][1])
        - rot[0][1] * (rot[1][0] * rot[2][2] - rot[1][2] * rot[2][0])
        + rot[0][2] * (rot[1][0] * rot[2][1] - rot[1][1] * rot[2][0]);
    if det.is_finite() && det < 0.0 {
        for row in &mut rot {
            row[2] = -row[2];
        }
    }

    (eigenvalues, rot)
}

/// Convert a proper right-handed $3 \times 3$ rotation matrix ($\det R = +1$) into a
/// canonical unit scalar-last quaternion `[x, y, z, w]` (`w >= 0`) via Shepperd's method.
pub fn rotation_matrix_to_quat_f64(r: &[[f64; 3]; 3]) -> [f64; 4] {
    if !r.iter().flatten().all(|v| v.is_finite()) {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let frob_sq: f64 = r.iter().flatten().map(|&v| v * v).sum();
    if !frob_sq.is_finite() || frob_sq <= 1.0e-12 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let trace = r[0][0] + r[1][1] + r[2][2];
    let (x, y, z, w) = if trace > 0.0 {
        let s = (trace + 1.0).max(0.0).sqrt() * 2.0;
        if s <= 1.0e-30 {
            return [0.0, 0.0, 0.0, 1.0];
        }
        (
            (r[2][1] - r[1][2]) / s,
            (r[0][2] - r[2][0]) / s,
            (r[1][0] - r[0][1]) / s,
            0.25 * s,
        )
    } else if r[0][0] > r[1][1] && r[0][0] > r[2][2] {
        let s = (1.0 + r[0][0] - r[1][1] - r[2][2]).max(0.0).sqrt() * 2.0;
        if s <= 1.0e-30 {
            return [0.0, 0.0, 0.0, 1.0];
        }
        (
            0.25 * s,
            (r[0][1] + r[1][0]) / s,
            (r[0][2] + r[2][0]) / s,
            (r[2][1] - r[1][2]) / s,
        )
    } else if r[1][1] > r[2][2] {
        let s = (1.0 + r[1][1] - r[0][0] - r[2][2]).max(0.0).sqrt() * 2.0;
        if s <= 1.0e-30 {
            return [0.0, 0.0, 0.0, 1.0];
        }
        (
            (r[0][1] + r[1][0]) / s,
            0.25 * s,
            (r[1][2] + r[2][1]) / s,
            (r[0][2] - r[2][0]) / s,
        )
    } else {
        let s = (1.0 + r[2][2] - r[0][0] - r[1][1]).max(0.0).sqrt() * 2.0;
        if s <= 1.0e-30 {
            return [0.0, 0.0, 0.0, 1.0];
        }
        (
            (r[0][2] + r[2][0]) / s,
            (r[1][2] + r[2][1]) / s,
            0.25 * s,
            (r[1][0] - r[0][1]) / s,
        )
    };

    let norm = (x * x + y * y + z * z + w * w).sqrt();
    if !norm.is_finite() || norm <= 1.0e-30 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let inv = norm.recip();
    let sign = if w < 0.0 { -1.0 } else { 1.0 };
    [x * inv * sign, y * inv * sign, z * inv * sign, w * inv * sign]
}

/// Merge a non-empty slice of [`AstroGaussianSplat`] primitives into a single anisotropic
/// 3D Gaussian via **exact training-free analytical moment matching**:
///
/// - 0th moment: $W = \sum_k w_k$
/// - 1st moment: $\boldsymbol{\mu} = \frac{1}{W} \sum_k w_k \boldsymbol{\mu}_k$
/// - 2nd moment: $\boldsymbol{\Sigma} = \frac{1}{W} \sum_k w_k \left(\boldsymbol{\Sigma}_k + (\boldsymbol{\mu}_k - \boldsymbol{\mu})(\boldsymbol{\mu}_k - \boldsymbol{\mu})^T\right)$
///
/// Performs exact symmetric $3 \times 3$ Jacobi eigendecomposition of $\boldsymbol{\Sigma}$
/// to recover strictly positive principal semi-axes `scale_kpc` and a proper right-handed
/// unit rotation quaternion `quat` ($\det R = +1$), along with weight-averaged
/// `temperature_k`, `metallicity_zsun`, `opacity_kappa`, and dominant-weight `phase`.
pub fn merge_splats_moment_conserving(
    children: &[AstroGaussianSplat],
) -> Result<AstroGaussianSplat, SplatError> {
    let (splat, _moments) = merge_splats_moment_conserving_with_moments(children)?;
    Ok(splat)
}

fn merge_splats_moment_conserving_with_moments(
    children: &[AstroGaussianSplat],
) -> Result<(AstroGaussianSplat, GaussianMoments64), SplatError> {
    if children.is_empty() {
        return Err(SplatError::InvalidSplat(
            "cannot merge empty splat slice".into(),
        ));
    }

    if children.len() == 1 {
        let c = children[0];
        let m = GaussianMoments64::from_splat(&c)?;
        let q = normalize_quat_f64(c.quat);
        let out = AstroGaussianSplat {
            quat: [q[0] as f32, q[1] as f32, q[2] as f32, q[3] as f32],
            ..c
        };
        return Ok((out, m));
    }

    let moments = compute_splat_moments_f64(children)?;
    let inv_w = moments.weight.recip();

    let mut sum_temp = 0.0_f64;
    let mut sum_metal = 0.0_f64;
    let mut sum_kappa = 0.0_f64;
    let mut phase_weights = [0.0_f64; 4];

    for c in children {
        let w = c.weight;
        sum_temp += w * (c.temperature_k as f64);
        sum_metal += w * (c.metallicity_zsun as f64);
        sum_kappa += w * (c.opacity_kappa as f64);
        phase_weights[c.phase.as_u8() as usize] += w;
    }

    let dominant_phase_idx = phase_weights
        .iter()
        .enumerate()
        .max_by(|(ia, wa), (ib, wb)| wa.total_cmp(wb).then_with(|| ib.cmp(ia)))
        .map_or(0, |(idx, _)| idx);
    let phase = SplatPhase::from_u8(dominant_phase_idx as u8)?;

    let (eigs, rot) = jacobi_eigen_sym3x3(&moments.cov_kpc2);
    let min_var = MIN_SCALE_KPC * MIN_SCALE_KPC;
    let scale_kpc = [
        eigs[0].max(min_var).sqrt() as f32,
        eigs[1].max(min_var).sqrt() as f32,
        eigs[2].max(min_var).sqrt() as f32,
    ];
    let q = rotation_matrix_to_quat_f64(&rot);

    let merged = AstroGaussianSplat {
        position_kpc: [
            moments.mean_kpc[0] as f32,
            moments.mean_kpc[1] as f32,
            moments.mean_kpc[2] as f32,
        ],
        scale_kpc: [
            scale_kpc[0].max(MIN_SCALE_KPC as f32),
            scale_kpc[1].max(MIN_SCALE_KPC as f32),
            scale_kpc[2].max(MIN_SCALE_KPC as f32),
        ],
        quat: [q[0] as f32, q[1] as f32, q[2] as f32, q[3] as f32],
        weight: moments.weight,
        temperature_k: (sum_temp * inv_w).max(0.0) as f32,
        metallicity_zsun: (sum_metal * inv_w).max(0.0) as f32,
        opacity_kappa: (sum_kappa * inv_w).max(0.0) as f32,
        phase,
    };
    merged.validate()?;
    Ok((merged, moments))
}

#[derive(Debug, Clone)]
struct OctreeNode {
    start: usize,
    end: usize,
    children: Vec<usize>,
    split_priority: f64,
}

#[derive(Debug, Clone, Copy)]
struct HeapItem {
    priority: f64,
    node_idx: usize,
}

impl PartialEq for HeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.priority.to_bits() == other.priority.to_bits() && self.node_idx == other.node_idx
    }
}

impl Eq for HeapItem {}

impl PartialOrd for HeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        // Max-heap by split_priority; deterministic tie-break by smaller node_idx first.
        self.priority
            .total_cmp(&other.priority)
            .then_with(|| other.node_idx.cmp(&self.node_idx))
    }
}

#[derive(Debug, Clone, Copy)]
struct Aabb3 {
    min: [f64; 3],
    max: [f64; 3],
}

#[allow(clippy::too_many_arguments)]
fn build_octree_recursive(
    splats: &[AstroGaussianSplat],
    indices: &mut [usize],
    scratch: &mut [usize],
    start: usize,
    end: usize,
    bounds: Aabb3,
    depth: usize,
    nodes: &mut Vec<OctreeNode>,
) -> usize {
    const MAX_OCTREE_DEPTH: usize = 20;
    let bmin = bounds.min;
    let bmax = bounds.max;

    let count = end - start;
    let node_idx = nodes.len();
    nodes.push(OctreeNode {
        start,
        end,
        children: Vec::new(),
        split_priority: 0.0,
    });

    if count <= 1 {
        return node_idx;
    }

    let extent = [
        bmax[0] - bmin[0],
        bmax[1] - bmin[1],
        bmax[2] - bmin[2],
    ];
    let max_extent = extent[0].max(extent[1]).max(extent[2]);
    let box_area_proxy = (max_extent * max_extent).max(MIN_SCALE_KPC * MIN_SCALE_KPC);

    let mut total_w = 0.0_f64;
    for &idx in &indices[start..end] {
        total_w += splats[idx].weight;
    }
    // High-mass, spatially extended internal nodes get expanded first;
    // low-importance / coarsest octants remain merged.
    nodes[node_idx].split_priority = total_w * box_area_proxy;

    if depth >= MAX_OCTREE_DEPTH || !max_extent.is_finite() || max_extent <= 1.0e-12 {
        return node_idx;
    }

    let mut use_min = bmin;
    let mut use_max = bmax;
    let mut use_mid = [
        0.5 * (bmin[0] + bmax[0]),
        0.5 * (bmin[1] + bmax[1]),
        0.5 * (bmin[2] + bmax[2]),
    ];

    // Stable zero-allocation 2-pass counting partition into 8 octants.
    let mut counts = [0usize; 8];
    for &idx in &indices[start..end] {
        let p = splats[idx].position_kpc;
        let oct = usize::from((p[0] as f64) >= use_mid[0])
            | (usize::from((p[1] as f64) >= use_mid[1]) << 1)
            | (usize::from((p[2] as f64) >= use_mid[2]) << 2);
        counts[oct] += 1;
    }

    let mut non_empty = counts.iter().filter(|&&c| c > 0).count();
    if non_empty <= 1 {
        // All splats landed in a single octant; tighten to exact bounding box and retry once.
        let mut tight_min = [f64::INFINITY; 3];
        let mut tight_max = [f64::NEG_INFINITY; 3];
        for &idx in &indices[start..end] {
            let p = splats[idx].position_kpc;
            for axis in 0..3 {
                let v = p[axis] as f64;
                if v < tight_min[axis] {
                    tight_min[axis] = v;
                }
                if v > tight_max[axis] {
                    tight_max[axis] = v;
                }
            }
        }
        let tight_ext = (tight_max[0] - tight_min[0])
            .max(tight_max[1] - tight_min[1])
            .max(tight_max[2] - tight_min[2]);
        if tight_ext <= 1.0e-12 {
            return node_idx;
        }
        use_min = tight_min;
        use_max = tight_max;
        use_mid = [
            0.5 * (tight_min[0] + tight_max[0]),
            0.5 * (tight_min[1] + tight_max[1]),
            0.5 * (tight_min[2] + tight_max[2]),
        ];
        counts = [0usize; 8];
        for &idx in &indices[start..end] {
            let p = splats[idx].position_kpc;
            let oct = usize::from((p[0] as f64) >= use_mid[0])
                | (usize::from((p[1] as f64) >= use_mid[1]) << 1)
                | (usize::from((p[2] as f64) >= use_mid[2]) << 2);
            counts[oct] += 1;
        }
        non_empty = counts.iter().filter(|&&c| c > 0).count();
        if non_empty <= 1 {
            return node_idx;
        }
    }

    let mut offsets = [0usize; 8];
    let mut acc = start;
    for oct in 0..8 {
        offsets[oct] = acc;
        acc += counts[oct];
    }
    let mut cursors = offsets;
    for &idx in &indices[start..end] {
        let p = splats[idx].position_kpc;
        let oct = usize::from((p[0] as f64) >= use_mid[0])
            | (usize::from((p[1] as f64) >= use_mid[1]) << 1)
            | (usize::from((p[2] as f64) >= use_mid[2]) << 2);
        scratch[cursors[oct]] = idx;
        cursors[oct] += 1;
    }
    indices[start..end].copy_from_slice(&scratch[start..end]);

    let mut child_ids = Vec::with_capacity(non_empty);
    for oct in 0..8 {
        let c_len = counts[oct];
        if c_len == 0 {
            continue;
        }
        let c_start = offsets[oct];
        let c_end = c_start + c_len;
        let c_min = [
            if (oct & 1) == 0 { use_min[0] } else { use_mid[0] },
            if (oct & 2) == 0 { use_min[1] } else { use_mid[1] },
            if (oct & 4) == 0 { use_min[2] } else { use_mid[2] },
        ];
        let c_max = [
            if (oct & 1) == 0 { use_mid[0] } else { use_max[0] },
            if (oct & 2) == 0 { use_mid[1] } else { use_max[1] },
            if (oct & 4) == 0 { use_mid[2] } else { use_max[2] },
        ];
        let child = build_octree_recursive(
            splats,
            indices,
            scratch,
            c_start,
            c_end,
            Aabb3 { min: c_min, max: c_max },
            depth + 1,
            nodes,
        );
        child_ids.push(child);
    }
    nodes[node_idx].children = child_ids;
    node_idx
}

/// Internal helper returning both the quantized [`AstroGaussianSplat`] LOD hierarchy and
/// the exact pre-quantization `f64` [`GaussianMoments64`] for every surviving LOD node.
pub fn build_hierarchical_splat_lod_with_moments(
    splats: &[AstroGaussianSplat],
    target_count: usize,
) -> (Vec<AstroGaussianSplat>, Vec<GaussianMoments64>) {
    if splats.is_empty() || target_count == 0 {
        return (Vec::new(), Vec::new());
    }

    // Filter to valid, strictly positive-weight splats so moment conservation is exact.
    let valid_indices: Vec<usize> = splats
        .iter()
        .enumerate()
        .filter(|(_, s)| s.validate().is_ok() && s.weight.is_finite() && s.weight > 0.0)
        .map(|(i, _)| i)
        .collect();

    if valid_indices.is_empty() {
        return (Vec::new(), Vec::new());
    }

    if valid_indices.len() <= target_count {
        let mut out: Vec<AstroGaussianSplat> = valid_indices.iter().map(|&i| splats[i]).collect();
        sort_splats_by_importance(&mut out);
        let moments: Vec<GaussianMoments64> = out
            .iter()
            .filter_map(|s| GaussianMoments64::from_splat(s).ok())
            .collect();
        return (out, moments);
    }

    // Compute global bounding box of valid splats.
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    for &idx in &valid_indices {
        let p = splats[idx].position_kpc;
        for axis in 0..3 {
            let v = p[axis] as f64;
            if v < bmin[axis] {
                bmin[axis] = v;
            }
            if v > bmax[axis] {
                bmax[axis] = v;
            }
        }
    }

    let mut indices = valid_indices;
    let n_valid = indices.len();
    let mut partition_scratch = vec![0usize; n_valid];
    let mut nodes = Vec::with_capacity(n_valid.saturating_mul(2));
    let root = build_octree_recursive(
        splats,
        &mut indices,
        &mut partition_scratch,
        0,
        n_valid,
        Aabb3 { min: bmin, max: bmax },
        0,
        &mut nodes,
    );

    // Top-down deterministic priority expansion:
    // Start with the root (1 node <= target_count) and expand highest-importance
    // internal nodes while keeping total frontier size <= target_count.
    // Lowest-importance / coarsest octants remain merged via exact moment conservation.
    let mut frontier: Vec<usize> = Vec::with_capacity(target_count);
    let mut heap = std::collections::BinaryHeap::new();
    let mut active_count: usize = 1;

    if nodes[root].children.len() > 1 {
        heap.push(HeapItem {
            priority: nodes[root].split_priority,
            node_idx: root,
        });
    } else {
        frontier.push(root);
    }

    while let Some(item) = heap.pop() {
        let node = &nodes[item.node_idx];
        let k = node.children.len();
        if k > 1
            && (active_count - 1)
                .checked_add(k)
                .is_some_and(|next| next <= target_count)
        {
            active_count = active_count - 1 + k;
            for &child_idx in &node.children {
                if nodes[child_idx].children.len() > 1 {
                    heap.push(HeapItem {
                        priority: nodes[child_idx].split_priority,
                        node_idx: child_idx,
                    });
                } else {
                    frontier.push(child_idx);
                }
            }
        } else {
            frontier.push(item.node_idx);
        }
    }

    let mut out_splats = Vec::with_capacity(frontier.len());
    let mut out_moments = Vec::with_capacity(frontier.len());
    let mut scratch = Vec::new();

    for node_idx in frontier {
        let node = &nodes[node_idx];
        let slice = &indices[node.start..node.end];
        if slice.len() == 1 {
            let s = splats[slice[0]];
            if let Ok(m) = GaussianMoments64::from_splat(&s) {
                out_splats.push(s);
                out_moments.push(m);
            }
        } else {
            scratch.clear();
            scratch.extend(slice.iter().map(|&i| splats[i]));
            match merge_splats_moment_conserving_with_moments(&scratch) {
                Ok((merged, m)) => {
                    out_splats.push(merged);
                    out_moments.push(m);
                }
                Err(_) => {
                    for &s in &scratch {
                        if let Ok(m) = GaussianMoments64::from_splat(&s) {
                            out_splats.push(s);
                            out_moments.push(m);
                        }
                    }
                }
            }
        }
    }

    // Sort output splats and matching moments in descending physical importance order.
    let mut perm: Vec<usize> = (0..out_splats.len()).collect();
    perm.sort_by(|&a, &b| compare_splat_importance_desc(&out_splats[a], &out_splats[b]));
    let sorted_splats = perm.iter().map(|&i| out_splats[i]).collect();
    let sorted_moments = perm.iter().map(|&i| out_moments[i]).collect();
    (sorted_splats, sorted_moments)
}

/// Deterministic $O(N \log N)$ **training-free** spatial octree LOD builder.
///
/// Partitions input splats into an axis-aligned octree and merges the lowest-importance /
/// coarsest octants via [`merge_splats_moment_conserving`] until `len <= target_count`.
/// Strictly conserves total weight $W$, center of mass $\boldsymbol{\mu}$, and global
/// $3 \times 3$ anisotropic covariance tensor $\boldsymbol{\Sigma}$ with zero neural
/// training and deterministic importance-sorted output ready for `CGSSPLT1` streaming.
pub fn build_hierarchical_splat_lod(
    splats: &[AstroGaussianSplat],
    target_count: usize,
) -> Vec<AstroGaussianSplat> {
    build_hierarchical_splat_lod_with_moments(splats, target_count).0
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

    #[test]
    fn test_jacobi_eigen_sym3x3_and_rotation_matrix_to_quat_parity() {
        let test_cases = [
            ([5.0_f64, 1.5, 0.3], [0.3, -0.7, 0.6], 1.13),
            ([2.0, 2.0, 0.4], [0.0, 1.0, 0.0], 0.85), // oblate degenerate
            ([1.2, 1.2, 1.2], [1.0, 0.0, 0.0], 0.0),  // isotropic
            ([8.0, 0.5, 0.2], [1.0, 0.0, 0.0], PI),   // 180-deg rotation (trace = -1)
            ([3.5, 2.1, 0.7], [0.0, 1.0, 0.0], PI),   // 180-deg around y
            ([4.2, 1.1, 0.6], [0.0, 0.0, 1.0], PI),   // 180-deg around z
        ];

        for (scales, axis, angle) in test_cases {
            let splat = AstroGaussianSplat {
                position_kpc: [0.0, 0.0, 0.0],
                scale_kpc: [scales[0] as f32, scales[1] as f32, scales[2] as f32],
                quat: quat_from_axis_angle(axis, angle),
                weight: 1.0,
                temperature_k: 1.0e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.0,
                phase: SplatPhase::Filament,
            };
            let cov = splat.covariance_3d();
            let (eigs, rot) = jacobi_eigen_sym3x3(&cov);

            // Eigenvalues strictly descending
            assert!(eigs[0] >= eigs[1] && eigs[1] >= eigs[2]);
            // Right-handed proper rotation: det(R) == +1
            let d = det3(&rot);
            assert!(
                (d - 1.0).abs() < 1.0e-12,
                "expected det(R) = +1, got {d}"
            );
            // Exact reconstruction R * diag(eigs) * R^T == cov
            let mut max_err = 0.0_f64;
            for i in 0..3 {
                for j in 0..3 {
                    let recon = rot[i][0] * rot[j][0] * eigs[0]
                        + rot[i][1] * rot[j][1] * eigs[1]
                        + rot[i][2] * rot[j][2] * eigs[2];
                    max_err = max_err.max((recon - cov[i][j]).abs());
                }
            }
            assert!(
                max_err < 1.0e-12 * eigs[0].max(1.0),
                "Jacobi reconstruction error {max_err:.3e}"
            );

            // Quaternion round-trip parity
            let q = rotation_matrix_to_quat_f64(&rot);
            let q_norm = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
            assert!((q_norm - 1.0).abs() < 1.0e-14);
            let r_from_q = quat_to_rotation_matrix([q[0] as f32, q[1] as f32, q[2] as f32, q[3] as f32]);
            let mut max_rot_err = 0.0_f64;
            for i in 0..3 {
                for j in 0..3 {
                    max_rot_err = max_rot_err.max((r_from_q[i][j] - rot[i][j]).abs());
                }
            }
            assert!(
                max_rot_err < 1.0e-6,
                "quaternion roundtrip error {max_rot_err:.3e}"
            );
        }
    }

    #[test]
    fn test_merge_splats_moment_conserving_exact_moments_and_validation() {
        // Empty input rejected
        assert!(merge_splats_moment_conserving(&[]).is_err());

        let s1 = AstroGaussianSplat {
            position_kpc: [-3.0, 1.5, -0.5],
            scale_kpc: [2.0, 0.8, 0.4],
            quat: quat_from_axis_angle([0.2, 0.9, -0.4], 0.7),
            weight: 3.0e7,
            temperature_k: 1.0e4,
            metallicity_zsun: 0.4,
            opacity_kappa: 0.1,
            phase: SplatPhase::Filament,
        };
        let s2 = AstroGaussianSplat {
            position_kpc: [4.5, -2.0, 1.25],
            scale_kpc: [1.5, 1.0, 0.5],
            quat: quat_from_axis_angle([-0.5, 0.3, 0.8], 1.4),
            weight: 1.0e7,
            temperature_k: 5.0e5,
            metallicity_zsun: 1.2,
            opacity_kappa: 0.5,
            phase: SplatPhase::Gas,
        };

        let expected = compute_splat_moments_f64(&[s1, s2]).unwrap();
        let (merged, merged_f64) = merge_splats_moment_conserving_with_moments(&[s1, s2]).unwrap();

        assert!((merged.weight - expected.weight).abs() / expected.weight < 1.0e-14);
        assert!((merged_f64.weight - expected.weight).abs() / expected.weight < 1.0e-14);
        for axis in 0..3 {
            assert!((merged_f64.mean_kpc[axis] - expected.mean_kpc[axis]).abs() < 1.0e-13);
            assert!(merged.scale_kpc[axis] > 0.0);
        }
        assert_eq!(merged.phase, SplatPhase::Filament);
        // Weight-averaged thermodynamics: (3*1e4 + 1*5e5)/4 = 1.325e5
        assert!((merged.temperature_k as f64 - 1.325e5).abs() < 1.0);
        // (3*0.4 + 1*1.2)/4 = 0.6
        assert!((merged.metallicity_zsun as f64 - 0.6).abs() < 1.0e-5);
        // (3*0.1 + 1*0.5)/4 = 0.2
        assert!((merged.opacity_kappa as f64 - 0.2).abs() < 1.0e-5);
        // Proper right-handed rotation
        let r = quat_to_rotation_matrix(merged.quat);
        assert!((det3(&r) - 1.0).abs() < 1.0e-6);
    }

    #[test]
    fn test_hierarchical_splat_lod_4x_and_16x_moment_conservation_disk_plus_filament() {
        // Build a deterministic anisotropic disk + cosmic-web filament ensemble (1024 splats).
        let mut splats = Vec::with_capacity(1024);
        let mut state: u64 = 0x5EED_96A0_1234_5678;
        let mut next_u01 = || -> f64 {
            // SplitMix64 deterministic PRNG
            state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            ((z >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
        };

        let disk_tilt = rotation_matrix_from_euler_zyx(0.42, -0.35, 0.28);
        // 768 tilted exponential-disk gas/star/dust splats
        for i in 0..768usize {
            let r = 1.0 + 18.0 * (-next_u01().max(1.0e-6).ln()).min(4.0);
            let theta = 2.0 * PI * next_u01();
            let z_local = (next_u01() - 0.5) * 1.4;
            let p_local = [r * theta.cos(), r * theta.sin(), z_local];
            let p = mat3_mul_vec3(&disk_tilt, p_local);
            let phase = match i % 10 {
                0 => SplatPhase::Dust,
                1 | 2 => SplatPhase::Star,
                _ => SplatPhase::Gas,
            };
            splats.push(AstroGaussianSplat {
                position_kpc: [p[0] as f32, p[1] as f32, p[2] as f32],
                scale_kpc: [
                    (0.8 + 1.5 * next_u01()) as f32,
                    (0.4 + 0.6 * next_u01()) as f32,
                    (0.15 + 0.25 * next_u01()) as f32,
                ],
                quat: quat_from_axis_angle(
                    [next_u01() - 0.5, next_u01() - 0.5, next_u01() - 0.5],
                    2.0 * PI * next_u01(),
                ),
                weight: 1.0e6 * (0.2 + 5.0 * next_u01()),
                temperature_k: (1.0e4 * (0.5 + 10.0 * next_u01())) as f32,
                metallicity_zsun: (0.1 + 1.5 * next_u01()) as f32,
                opacity_kappa: if phase == SplatPhase::Dust { 0.3 } else { 0.0 },
                phase,
            });
        }
        // 256 elongated cosmic-web filament splats extending to 120 kpc
        for _ in 0..256usize {
            let t = (next_u01() - 0.5) * 200.0;
            let perp1 = (next_u01() - 0.5) * 6.0;
            let perp2 = (next_u01() - 0.5) * 6.0;
            let p = [0.6 * t + perp1, -0.5 * t + perp2, 0.62 * t - 0.5 * perp1];
            splats.push(AstroGaussianSplat {
                position_kpc: [p[0] as f32, p[1] as f32, p[2] as f32],
                scale_kpc: [
                    (3.5 + 3.0 * next_u01()) as f32,
                    (0.6 + 0.4 * next_u01()) as f32,
                    (0.5 + 0.3 * next_u01()) as f32,
                ],
                quat: quat_from_axis_angle([0.6, -0.5, 0.62], 0.9 * next_u01()),
                weight: 5.0e6 * (0.5 + 3.0 * next_u01()),
                temperature_k: 1.5e5,
                metallicity_zsun: 0.15,
                opacity_kappa: 0.0,
                phase: SplatPhase::Filament,
            });
        }

        let orig = compute_splat_moments_f64(&splats).unwrap();
        let orig_cov_norm = (0..3)
            .flat_map(|i| (0..3).map(move |j| orig.cov_kpc2[i][j].powi(2)))
            .sum::<f64>()
            .sqrt();
        let orig_mu_norm = (orig.mean_kpc[0].powi(2)
            + orig.mean_kpc[1].powi(2)
            + orig.mean_kpc[2].powi(2))
        .sqrt()
        .max(1.0);

        for (label, target_count) in [("4x", 256usize), ("16x", 64usize)] {
            let (lod_splats, lod_moments) =
                build_hierarchical_splat_lod_with_moments(&splats, target_count);

            assert!(
                !lod_splats.is_empty() && lod_splats.len() <= target_count,
                "{label}: expected 1..={target_count} splats, got {}",
                lod_splats.len()
            );
            assert_eq!(lod_splats.len(), lod_moments.len());

            // Determinism check: second call produces identical output
            let lod_repeat = build_hierarchical_splat_lod(&splats, target_count);
            assert_eq!(lod_splats, lod_repeat, "{label}: LOD builder must be deterministic");

            // 1. Exact f64 hierarchical moment conservation: < 1e-10 across W, mu, and 3x3 Sigma!
            let combined = GaussianMoments64::combine(&lod_moments).unwrap();
            let rel_w = (combined.weight - orig.weight).abs() / orig.weight;
            let rel_mu = ((combined.mean_kpc[0] - orig.mean_kpc[0]).powi(2)
                + (combined.mean_kpc[1] - orig.mean_kpc[1]).powi(2)
                + (combined.mean_kpc[2] - orig.mean_kpc[2]).powi(2))
            .sqrt()
                / orig_mu_norm;
            let cov_diff = (0..3)
                .flat_map(|i| {
                    (0..3).map(move |j| (combined.cov_kpc2[i][j] - orig.cov_kpc2[i][j]).powi(2))
                })
                .sum::<f64>()
                .sqrt();
            let rel_cov = cov_diff / orig_cov_norm;

            assert!(
                rel_w < 1.0e-10,
                "{label}: total mass W error {rel_w:.3e} >= 1e-10"
            );
            assert!(
                rel_mu < 1.0e-10,
                "{label}: center of mass mu error {rel_mu:.3e} >= 1e-10"
            );
            assert!(
                rel_cov < 1.0e-10,
                "{label}: global 3x3 covariance error {rel_cov:.3e} >= 1e-10"
            );

            // 2. Quantized f32 AstroGaussianSplat output conservation:
            //    total mass W (f64) < 1e-10, and f32-stored mu/Sigma within tight f32 bounds (< 1e-5).
            let quant = compute_splat_moments_f64(&lod_splats).unwrap();
            let q_rel_w = (quant.weight - orig.weight).abs() / orig.weight;
            let q_rel_mu = ((quant.mean_kpc[0] - orig.mean_kpc[0]).powi(2)
                + (quant.mean_kpc[1] - orig.mean_kpc[1]).powi(2)
                + (quant.mean_kpc[2] - orig.mean_kpc[2]).powi(2))
            .sqrt()
                / orig_mu_norm;
            let q_cov_diff = (0..3)
                .flat_map(|i| {
                    (0..3).map(move |j| (quant.cov_kpc2[i][j] - orig.cov_kpc2[i][j]).powi(2))
                })
                .sum::<f64>()
                .sqrt();
            let q_rel_cov = q_cov_diff / orig_cov_norm;

            assert!(q_rel_w < 1.0e-10, "{label} quantized W err {q_rel_w:.3e}");
            assert!(q_rel_mu < 1.0e-5, "{label} quantized mu err {q_rel_mu:.3e}");
            assert!(q_rel_cov < 1.0e-5, "{label} quantized cov err {q_rel_cov:.3e}");
        }
    }

    #[test]
    fn wave103d_gaussian_splat_projection_and_render_golden_parity() {
        let view = rotation_matrix_from_euler_zyx(0.41, -0.27, 0.63);
        let q1 = quat_from_axis_angle([0.3, -0.7, 0.6], 1.15);
        let q2 = quat_from_axis_angle([-0.5, 0.4, 0.8], -0.82);

        let splats = vec![
            AstroGaussianSplat {
                position_kpc: [-1.2, 0.8, -0.5],
                scale_kpc: [1.4, 0.7, 0.45],
                quat: q1,
                weight: 12.5,
                opacity_kappa: 0.4,
                temperature_k: 1.5e4,
                metallicity_zsun: 0.8,
                phase: SplatPhase::Dust,
            },
            AstroGaussianSplat {
                position_kpc: [0.4, -0.6, 0.9],
                scale_kpc: [1.1, 0.9, 0.6],
                quat: q2,
                weight: 18.0,
                opacity_kappa: 0.0,
                temperature_k: 1.2e5,
                metallicity_zsun: 0.4,
                phase: SplatPhase::Gas,
            },
            AstroGaussianSplat {
                position_kpc: [1.8, 1.3, 0.2],
                scale_kpc: [0.85, 1.6, 0.5],
                quat: q1,
                weight: 9.0,
                opacity_kappa: 0.25,
                temperature_k: 1.0e6,
                metallicity_zsun: 0.2,
                phase: SplatPhase::Filament,
            },
        ];

        // 1. Verify direct R^T r_a projection matches full 3x3 covariance_3d() reference to <= 1e-12
        for s in &splats {
            let proj = s.project_orthographic(&view);
            let cov3 = s.covariance_3d();
            let r0 = view[0];
            let r1 = view[1];
            let cov_r0 = mat3_mul_vec3(&cov3, r0);
            let cov_r1 = mat3_mul_vec3(&cov3, r1);
            let ref_cxx = dot3(r0, cov_r0);
            let ref_cxy = dot3(r0, cov_r1);
            let ref_cyy = dot3(r1, cov_r1);
            assert!((proj.cxx - ref_cxx).abs() / ref_cxx.abs().max(1.0) <= 1e-12);
            assert!((proj.cxy - ref_cxy).abs() / ref_cxy.abs().max(1.0) <= 1e-12);
            assert!((proj.cyy - ref_cyy).abs() / ref_cyy.abs().max(1.0) <= 1e-12);

            let sx = s.scale_kpc[0] as f64;
            let sy = s.scale_kpc[1] as f64;
            let sz = s.scale_kpc[2] as f64;
            let ref_imp = s.weight.abs() * (sx * sy * sz).powf(2.0 / 3.0);
            assert!((s.importance_score() - ref_imp).abs() / ref_imp <= 1e-12);
        }

        // 2. Verify row-hoisted optically thin renderer matches direct evaluate_density() pixel-by-pixel
        let grid = ProjectionGridSpec::centered(32, 28, 6.0);
        let thin = render_optically_thin_map(&splats, &view, &grid);
        let dx = grid.dx();
        let dy = grid.dy();
        let inv_dx = 1.0 / dx;
        let inv_dy = 1.0 / dy;
        let mut ref_map = vec![0.0_f64; grid.nx * grid.ny];
        for s in &splats {
            let proj = s.project_orthographic(&view);
            if let Some((ix_min, ix_max, iy_min, iy_max)) =
                projected_pixel_bounds_inv(&proj, &grid, inv_dx, inv_dy, grid.cutoff_sigma)
            {
                for iy in iy_min..=iy_max {
                    let y = grid.y_min_kpc + (iy as f64 + 0.5) * dy;
                    for ix in ix_min..=ix_max {
                        let x = grid.x_min_kpc + (ix as f64 + 0.5) * dx;
                        ref_map[iy * grid.nx + ix] += s.weight * proj.evaluate_density(x, y);
                    }
                }
            }
        }
        let max_val = ref_map.iter().copied().fold(1.0_f64, f64::max);
        for (i, (&got, &expected)) in thin.map.iter().zip(ref_map.iter()).enumerate() {
            let rel = (got - expected).abs() / max_val;
            assert!(
                rel <= 1e-12,
                "optically thin pixel parity mismatch at i={i}: got={got} expected={expected} rel={rel}"
            );
        }

        // 3. Verify Beer-Lambert specialized paths satisfy T = exp(-tau) identically
        let bl = render_beer_lambert_map(&splats, &view, &grid);
        for i in 0..(grid.nx * grid.ny) {
            let expected_t = (-bl.optical_depth[i]).exp();
            assert!(
                (bl.transmittance[i] - expected_t).abs() <= 1e-12,
                "Beer-Lambert T != exp(-tau) at i={i}: T={} exp(-tau)={expected_t}",
                bl.transmittance[i]
            );
        }
    }

    #[test]
    fn test_f02_truncated_50m_splat_bomb_rejects_without_preallocation() {
        // Construct a valid 40-byte header claiming 50,000,000 splats (3.2 GiB) with 0 payload bytes.
        let hdr = encode_splat_pack_header(DEFAULT_MAX_SPLAT_COUNT, 0, 1.0, 100.0)
            .expect("valid header");
        let err_full = read_splat_pack(&mut Cursor::new(&hdr));
        assert!(
            matches!(err_full, Err(SplatError::Truncated(_))),
            "expected Truncated on 40-byte 50M-splat bomb, got {err_full:?}"
        );
        let err_prefix = read_splat_pack_prefix(&mut Cursor::new(&hdr), DEFAULT_MAX_SPLAT_COUNT as usize);
        assert!(
            matches!(err_prefix, Err(SplatError::Truncated(_))),
            "expected Truncated on prefix 50M-splat bomb, got {err_prefix:?}"
        );
    }

    #[test]
    fn test_f04_nan_inf_splats_do_not_poison_2d_maps() {
        let valid = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], 1.5, 42.0, 1e4, 0.5, 0.1, SplatPhase::Gas);
        let nan_pos = AstroGaussianSplat::isotropic([f32::NAN, 0.0, 0.0], 1.0, 10.0, 1e4, 0.5, 0.1, SplatPhase::Gas);
        let inf_scale = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], f32::INFINITY, 10.0, 1e4, 0.5, 0.1, SplatPhase::Gas);
        let nan_weight = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], 1.0, f64::NAN, 1e4, 0.5, 0.1, SplatPhase::Gas);
        let nan_kappa = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], 1.0, 10.0, 1e4, 0.5, f32::NAN, SplatPhase::Dust);

        let grid = ProjectionGridSpec::centered(16, 16, 10.0);
        let rot = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

        let thin_clean = render_optically_thin_map(&[valid], &rot, &grid);
        let thin_dirty = render_optically_thin_map(&[valid, nan_pos, inf_scale, nan_weight], &rot, &grid);
        assert!(thin_dirty.input_total_weight.is_finite());
        assert!((thin_dirty.input_total_weight - 42.0).abs() < 1e-12);
        assert!(thin_dirty.integrated_weight.is_finite());
        assert!(thin_dirty.map.iter().all(|v| v.is_finite()));
        assert!((thin_dirty.map[0] - thin_clean.map[0]).abs() < 1e-12);

        let bl_dirty = render_beer_lambert_map(&[valid, nan_pos, inf_scale, nan_weight, nan_kappa], &rot, &grid);
        assert!(bl_dirty.intensity.iter().all(|v| v.is_finite()));
        assert!(bl_dirty.transmittance.iter().all(|v| v.is_finite()));
        assert!(bl_dirty.optical_depth.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_f07_au_scale_floor_star_inf_filter_and_octree_merge_fallback() {
        use crate::snapshot::StarParticles;

        let mut snap = GasSnapshot::generate_synthetic_cgm(1, 42);
        snap.x_kpc = vec![0.0];
        snap.y_kpc = vec![0.0];
        snap.z_kpc = vec![0.0];
        snap.vx_kms = vec![0.0];
        snap.vy_kms = vec![0.0];
        snap.vz_kms = vec![0.0];
        snap.mass_msun = vec![1.0];
        snap.hsml_kpc = vec![1.0e-8];
        snap.temp_k = vec![1.0e4];
        snap.metallicity_zsun = vec![0.5];
        snap.stars = Some(StarParticles {
            x_kpc: vec![1.0],
            y_kpc: vec![2.0],
            z_kpc: vec![3.0],
            hsml_kpc: vec![f32::INFINITY],
            lum_g: vec![1.0],
            lum_r: vec![1.0],
            lum_i: vec![1.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![10.0],
            age_gyr: vec![1.0],
            metallicity_zsun: vec![f32::INFINITY],
        });

        let cfg = SnapshotSplatConfig {
            hsml_to_sigma: 0.5,
            min_scale_kpc: 5.0e-9, // ~1 AU
            max_anisotropy: 1.0,
            include_stars: true,
            include_dust: false,
            ..SnapshotSplatConfig::default()
        };
        let splats = splats_from_snapshot(&snap, &cfg);
        assert_eq!(splats.len(), 2);
        // AU-scale gas splat is not inflated to 1e-6 kpc (206 AU)
        assert!(splats[0].scale_kpc[0] < 1.0e-7, "AU scale inflated: {}", splats[0].scale_kpc[0]);
        assert!(splats[0].scale_kpc[0] >= 5.0e-9 * 0.99);
        // Star with Inf hsml/metallicity produces a valid finite splat
        splats[1].validate().expect("star splat with Inf inputs must be sanitized");

        // Octree merge error fallback: two splats whose combined f64 weight overflows f64::MAX
        let huge_a = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], 1.0, f64::MAX * 0.75, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let huge_b = AstroGaussianSplat::isotropic([0.1, 0.0, 0.0], 1.0, f64::MAX * 0.75, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let (lod_splats, lod_moments) = build_hierarchical_splat_lod_with_moments(&[huge_a, huge_b], 1);
        assert_eq!(lod_splats.len(), 2, "unmergeable node must preserve children rather than silently dropping mass");
        assert_eq!(lod_moments.len(), 2);
    }

    #[test]
    fn test_gaussian_splat_perf_batch46_golden_parity() {
        // Verify row-hoisted optically-thin & Beer-Lambert rasterizers, cbrt importance score,
        // and zero-alloc counting-partition octree LOD preserve <= 1e-12 relative parity.
        let view_rot = rotation_matrix_from_euler_zyx(0.42, -0.31, 0.17);
        let grid = ProjectionGridSpec::centered(24, 24, 18.0);
        let splats = vec![
            AstroGaussianSplat {
                position_kpc: [-3.2, 1.8, -2.5],
                scale_kpc: [2.8, 1.4, 0.9],
                quat: quat_from_axis_angle([0.3, 0.7, 0.6], 0.8),
                weight: 4.5,
                temperature_k: 3.2e4,
                metallicity_zsun: 0.4,
                opacity_kappa: 0.35,
                phase: SplatPhase::Gas,
            },
            AstroGaussianSplat {
                position_kpc: [1.5, -2.1, -6.0],
                scale_kpc: [3.2, 2.0, 1.1],
                quat: quat_from_axis_angle([0.8, -0.2, 0.5], 1.2),
                weight: 6.2,
                temperature_k: 100.0,
                metallicity_zsun: 1.0,
                opacity_kappa: 0.9,
                phase: SplatPhase::Dust,
            },
            AstroGaussianSplat {
                position_kpc: [0.8, 0.4, 3.1],
                scale_kpc: [1.9, 1.2, 0.7],
                quat: quat_from_axis_angle([-0.4, 0.9, 0.1], 0.5),
                weight: 9.0,
                temperature_k: 6500.0,
                metallicity_zsun: 0.9,
                opacity_kappa: 0.0,
                phase: SplatPhase::Star,
            },
        ];

        // 1. importance_score cbrt^2 vs powf(2/3)
        for s in &splats {
            let sx = (s.scale_kpc[0] as f64).max(MIN_SCALE_KPC);
            let sy = (s.scale_kpc[1] as f64).max(MIN_SCALE_KPC);
            let sz = (s.scale_kpc[2] as f64).max(MIN_SCALE_KPC);
            let ref_imp = s.weight.abs() * (sx * sy * sz).powf(2.0 / 3.0);
            let got_imp = s.importance_score();
            assert!(
                (got_imp - ref_imp).abs() <= 1e-12 * ref_imp.max(1e-12),
                "importance_score mismatch: got={got_imp}, ref={ref_imp}"
            );
        }

        // 2. Optically thin map vs direct evaluate_density loop
        let thin_opt = render_optically_thin_map(&splats, &view_rot, &grid);
        let dx = grid.dx();
        let dy = grid.dy();
        let inv_dx = 1.0 / dx;
        let inv_dy = 1.0 / dy;
        let mut thin_ref = vec![0.0_f64; grid.nx * grid.ny];
        for s in &splats {
            let proj = s.project_orthographic(&view_rot);
            if let Some((ix_min, ix_max, iy_min, iy_max)) =
                projected_pixel_bounds_inv(&proj, &grid, inv_dx, inv_dy, grid.cutoff_sigma)
            {
                for iy in iy_min..=iy_max {
                    let y = grid.y_min_kpc + (iy as f64 + 0.5) * dy;
                    for ix in ix_min..=ix_max {
                        let x = grid.x_min_kpc + (ix as f64 + 0.5) * dx;
                        thin_ref[iy * grid.nx + ix] += s.weight * proj.evaluate_density(x, y);
                    }
                }
            }
        }
        for (p, (&o, &r)) in thin_opt.map.iter().zip(thin_ref.iter()).enumerate() {
            assert!(
                (o - r).abs() <= 1e-12 * r.abs().max(1e-12),
                "optically thin pixel {p} mismatch: opt={o}, ref={r}"
            );
        }

        // 3. Beer-Lambert map vs direct evaluate_density loop
        let bl_opt = render_beer_lambert_map(&splats, &view_rot, &grid);
        let mut proj_sorted: Vec<(usize, ProjectedGaussian2D)> = splats
            .iter()
            .enumerate()
            .map(|(i, s)| (i, s.project_orthographic(&view_rot)))
            .collect();
        proj_sorted.sort_by(|(ia, pa), (ib, pb)| pa.depth_z.total_cmp(&pb.depth_z).then_with(|| ia.cmp(ib)));
        let mut i_ref = vec![0.0_f64; grid.nx * grid.ny];
        let mut t_ref = vec![1.0_f64; grid.nx * grid.ny];
        let mut tau_ref = vec![0.0_f64; grid.nx * grid.ny];
        for (idx, proj) in proj_sorted {
            let s = &splats[idx];
            let kappa = (s.opacity_kappa as f64).max(0.0);
            let is_dust = s.phase == SplatPhase::Dust;
            if let Some((ix_min, ix_max, iy_min, iy_max)) =
                projected_pixel_bounds_inv(&proj, &grid, inv_dx, inv_dy, grid.cutoff_sigma)
            {
                for iy in iy_min..=iy_max {
                    let y = grid.y_min_kpc + (iy as f64 + 0.5) * dy;
                    for ix in ix_min..=ix_max {
                        let x = grid.x_min_kpc + (ix as f64 + 0.5) * dx;
                        let g2 = proj.evaluate_density(x, y);
                        if g2 <= 0.0 {
                            continue;
                        }
                        let sigma = s.weight * g2;
                        let p = iy * grid.nx + ix;
                        let tc = t_ref[p];
                        let tau = (kappa * sigma).max(0.0);
                        if tau > 0.0 {
                            let alpha = -(-tau).exp_m1();
                            if !is_dust {
                                let sa = if tau < 1e-7 {
                                    1.0 - 0.5 * tau + (tau * tau) / 6.0
                                } else {
                                    alpha / tau
                                };
                                i_ref[p] += tc * sigma * sa;
                            }
                            t_ref[p] = tc * (1.0 - alpha);
                            tau_ref[p] += tau;
                        } else if !is_dust {
                            i_ref[p] += tc * sigma;
                        }
                    }
                }
            }
        }
        for p in 0..(grid.nx * grid.ny) {
            assert!(
                (bl_opt.intensity[p] - i_ref[p]).abs() <= 1e-12 * i_ref[p].abs().max(1e-12),
                "Beer-Lambert intensity mismatch at pixel {p}"
            );
            assert!(
                (bl_opt.transmittance[p] - t_ref[p]).abs() <= 1e-12 * t_ref[p].abs().max(1e-12),
                "Beer-Lambert transmittance mismatch at pixel {p}"
            );
            assert!(
                (bl_opt.optical_depth[p] - tau_ref[p]).abs() <= 1e-12 * tau_ref[p].abs().max(1e-12),
                "Beer-Lambert optical_depth mismatch at pixel {p}"
            );
        }

        // 4. NaN/Inf splat safety in both rasterizers (must not poison finite pixels)
        let mut splats_with_bad = splats.clone();
        splats_with_bad.push(AstroGaussianSplat {
            position_kpc: [f32::NAN, 0.0, 0.0],
            scale_kpc: [1.0, 1.0, 1.0],
            quat: [0.0, 0.0, 0.0, 1.0],
            weight: 5.0,
            temperature_k: 1.0e4,
            metallicity_zsun: 0.5,
            opacity_kappa: 0.4,
            phase: SplatPhase::Gas,
        });
        splats_with_bad.push(AstroGaussianSplat {
            position_kpc: [f32::INFINITY, 0.0, 0.0],
            scale_kpc: [1.0, 1.0, 1.0],
            quat: [0.0, 0.0, 0.0, 1.0],
            weight: 5.0,
            temperature_k: 1.0e4,
            metallicity_zsun: 0.5,
            opacity_kappa: 0.4,
            phase: SplatPhase::Dust,
        });
        let thin_bad = render_optically_thin_map(&splats_with_bad, &view_rot, &grid);
        let bl_bad = render_beer_lambert_map(&splats_with_bad, &view_rot, &grid);
        assert_eq!(thin_bad.map, thin_opt.map);
        assert_eq!(bl_bad.intensity, bl_opt.intensity);
        assert_eq!(bl_bad.transmittance, bl_opt.transmittance);
        assert_eq!(bl_bad.optical_depth, bl_opt.optical_depth);
    }

    #[test]
    fn test_read_splat_pack_prefix_rejects_trailing_bytes_on_full_read() {
        let splats = vec![
            AstroGaussianSplat::isotropic([1.0, 2.0, 3.0], 0.5, 10.0, 1.0e4, 0.5, 0.1, SplatPhase::Gas),
            AstroGaussianSplat::isotropic([-1.0, 0.0, 2.0], 0.25, 2.0, 5.0e3, 0.2, 0.0, SplatPhase::Star),
        ];
        let mut bytes = write_splat_pack_to_bytes(&splats).unwrap();
        bytes.push(0x42);

        // Partial prefix (< splat_count) succeeds without scanning to EOF.
        let (hdr_partial, partial) = read_splat_pack_prefix(&mut Cursor::new(&bytes), 1).unwrap();
        assert_eq!(hdr_partial.splat_count, 2);
        assert_eq!(partial.len(), 1);

        // Full-length prefix (== splat_count and > splat_count) rejects trailing bytes.
        assert!(matches!(
            read_splat_pack_prefix(&mut Cursor::new(&bytes), 2),
            Err(SplatError::TrailingBytes)
        ));
        assert!(matches!(
            read_splat_pack_prefix(&mut Cursor::new(&bytes), 10),
            Err(SplatError::TrailingBytes)
        ));
    }

    #[test]
    fn test_zero_splat_pack_roundtrip() {
        let mut buf = Vec::new();
        let hdr_w = write_splat_pack(&mut buf, &[]).unwrap();
        assert_eq!(hdr_w.splat_count, 0);
        assert_eq!(hdr_w.total_weight, 0.0);
        assert_eq!(hdr_w.bounding_radius_kpc, 0.0);
        assert_eq!(buf.len(), SPLAT_PACK_HEADER_SIZE);

        let (hdr_r, loaded) = read_splat_pack(&mut Cursor::new(&buf)).unwrap();
        assert_eq!(hdr_r, hdr_w);
        assert!(loaded.is_empty());

        let (hdr_p, prefix) = read_splat_pack_prefix(&mut Cursor::new(&buf), 0).unwrap();
        assert_eq!(hdr_p, hdr_w);
        assert!(prefix.is_empty());

        let (hdr_p2, prefix2) = read_splat_pack_prefix(&mut Cursor::new(&buf), 10).unwrap();
        assert_eq!(hdr_p2, hdr_w);
        assert!(prefix2.is_empty());

        let mut with_trailing = buf.clone();
        with_trailing.push(0x00);
        assert!(matches!(
            read_splat_pack_prefix(&mut Cursor::new(&with_trailing), 0),
            Err(SplatError::TrailingBytes)
        ));
    }

    #[test]
    fn test_cgssplt1_header_and_record_rejection_variants() {
        let splats = vec![AstroGaussianSplat::isotropic(
            [1.0, -2.0, 3.0],
            0.5,
            10.0,
            1.0e4,
            0.3,
            0.05,
            SplatPhase::Gas,
        )];
        let base = write_splat_pack_to_bytes(&splats).unwrap();

        let recompute_header_crc = |buf: &mut [u8]| {
            let crc = crc32_ieee(&buf[..36]);
            buf[36..40].copy_from_slice(&crc.to_le_bytes());
        };
        let recompute_payload_and_header_crc = |buf: &mut [u8]| {
            let pcrc = crc32_ieee(&buf[SPLAT_PACK_HEADER_SIZE..]);
            buf[20..24].copy_from_slice(&pcrc.to_le_bytes());
            recompute_header_crc(buf);
        };

        // 1. UnsupportedVersion
        let mut bad_ver = base.clone();
        bad_ver[8..10].copy_from_slice(&99u16.to_le_bytes());
        recompute_header_crc(&mut bad_ver);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_ver)),
            Err(SplatError::UnsupportedVersion(99))
        ));

        // 2. UnsupportedFlags
        let mut bad_flags = base.clone();
        bad_flags[10..12].copy_from_slice(&0x0001u16.to_le_bytes());
        recompute_header_crc(&mut bad_flags);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_flags)),
            Err(SplatError::UnsupportedFlags(0x0001))
        ));

        // 3. InvalidRecordSize
        let mut bad_rec_sz = base.clone();
        bad_rec_sz[16..20].copy_from_slice(&32u32.to_le_bytes());
        recompute_header_crc(&mut bad_rec_sz);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_rec_sz)),
            Err(SplatError::InvalidRecordSize {
                expected: SPLAT_RECORD_BYTES,
                actual: 32
            })
        ));

        // 4. InvalidPhase
        let mut bad_phase = base.clone();
        bad_phase[SPLAT_PACK_HEADER_SIZE + 60] = 7;
        recompute_payload_and_header_crc(&mut bad_phase);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_phase)),
            Err(SplatError::InvalidPhase(7))
        ));

        // 5. NonZeroReserved
        let mut bad_reserved = base.clone();
        bad_reserved[SPLAT_PACK_HEADER_SIZE + 62] = 0x55;
        recompute_payload_and_header_crc(&mut bad_reserved);
        assert!(matches!(
            read_splat_pack(&mut Cursor::new(&bad_reserved)),
            Err(SplatError::NonZeroReserved)
        ));
    }

    #[test]
    fn test_splats_from_snapshot_non_finite_config_truncated_coords_and_dust() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(32, 77);
        snap.dust_msun = vec![0.0; snap.x_kpc.len()];
        for i in (0..snap.x_kpc.len()).step_by(2) {
            snap.dust_msun[i] = 1.0e4 + i as f32 * 50.0;
        }
        let expected_dust_mass: f64 = snap.dust_msun.iter().map(|&d| d as f64).sum();

        // 1. include_dust: true emits SplatPhase::Dust conserving dust mass with dust_opacity_kappa
        let dust_cfg = SnapshotSplatConfig {
            include_stars: false,
            include_dust: true,
            dust_opacity_kappa: 0.75,
            ..SnapshotSplatConfig::default()
        };
        let dust_splats = splats_from_snapshot(&snap, &dust_cfg);
        let emitted_dust: Vec<_> = dust_splats
            .iter()
            .filter(|s| s.phase == SplatPhase::Dust)
            .collect();
        assert_eq!(emitted_dust.len(), snap.x_kpc.len() / 2);
        let dust_mass_sum: f64 = emitted_dust.iter().map(|s| s.weight).sum();
        assert!((dust_mass_sum - expected_dust_mass).abs() / expected_dust_mass < 1.0e-12);
        for ds in &emitted_dust {
            assert!((ds.opacity_kappa - 0.75).abs() < 1.0e-6);
            assert!(ds.temperature_k <= 100.0);
            ds.validate().expect("dust splat must be valid");
        }

        // 2. Non-finite SnapshotSplatConfig fields must sanitize cleanly without producing Inf/NaN
        let bad_cfg = SnapshotSplatConfig {
            hsml_to_sigma: f32::INFINITY,
            min_scale_kpc: f32::NAN,
            max_anisotropy: f32::INFINITY,
            shear_v_scale_kms: f32::NAN,
            include_stars: true,
            include_dust: true,
            dust_opacity_kappa: f32::INFINITY,
        };
        let sanitized = splats_from_snapshot(&snap, &bad_cfg);
        assert!(!sanitized.is_empty());
        for s in &sanitized {
            s.validate().expect("sanitized snapshot splat must be valid");
        }

        // 3. Truncated y_kpc/z_kpc vectors must not panic
        let mut truncated_snap = GasSnapshot::generate_synthetic_cgm(8, 19);
        truncated_snap.y_kpc.truncate(3);
        truncated_snap.z_kpc.truncate(2);
        if let Some(ref mut stars) = truncated_snap.stars {
            stars.y_kpc.truncate(1);
            stars.z_kpc.clear();
        }
        let safe_splats = splats_from_snapshot(&truncated_snap, &SnapshotSplatConfig::default());
        assert_eq!(safe_splats.len(), 2);
        for s in &safe_splats {
            s.validate().expect("truncated snapshot splat must be valid");
        }
    }

    #[test]
    fn test_cross_language_rust_python_golden_tiebreaker_parity() {
        // Exact same tie-breaker splats constructed in Python
        // `scripts/tests/test_build_astro_splat_pack.py::test_rust_python_cgssplt1_byte_exact_parity`.
        let splats = vec![
            AstroGaussianSplat {
                position_kpc: [1.0, -2.0, 0.5],
                scale_kpc: [2.0, 1.0, 0.5],
                quat: [0.0, 0.0, 0.0, 1.0],
                weight: 100.0,
                temperature_k: 1.0e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.2,
                phase: SplatPhase::Dust,
            },
            AstroGaussianSplat {
                position_kpc: [1.0, -2.0, 0.5],
                scale_kpc: [2.0, 1.0, 0.5],
                quat: [0.0, 0.0, 0.0, 1.0],
                weight: 100.0,
                temperature_k: 1.0e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.1,
                phase: SplatPhase::Dust,
            },
            AstroGaussianSplat {
                position_kpc: [1.0, -2.0, 0.5],
                scale_kpc: [1.0, 2.0, 0.5],
                quat: [0.0, 0.0, 0.0, 1.0],
                weight: 100.0,
                temperature_k: 1.0e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.0,
                phase: SplatPhase::Gas,
            },
            AstroGaussianSplat {
                position_kpc: [1.0, -2.0, 0.5],
                scale_kpc: [2.0, 1.0, 0.5],
                quat: [0.0, 0.0, 0.0, 1.0],
                weight: -100.0,
                temperature_k: 1.0e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.0,
                phase: SplatPhase::Gas,
            },
        ];
        let mut reversed = splats.clone();
        reversed.reverse();

        let bytes_fwd = write_splat_pack_to_bytes(&splats).unwrap();
        let bytes_rev = write_splat_pack_to_bytes(&reversed).unwrap();
        assert_eq!(bytes_fwd, bytes_rev, "permutation invariance failed");

        let (hdr, decoded) = read_splat_pack(&mut Cursor::new(&bytes_fwd)).unwrap();
        assert_eq!(hdr.splat_count, 4);
        assert_eq!(bytes_fwd.len(), 296);
        // Exact wire CRCs pinned in Python test_rust_python_cgssplt1_byte_exact_parity
        assert_eq!(hdr.payload_crc32, 0x42A5DF8F);
        assert_eq!(hdr.header_crc32, 0xBC551498);
        // Expected total order:
        // 0: weight=+100, phase=Gas(0)
        // 1: weight=+100, phase=Dust(2), kappa=0.1
        // 2: weight=+100, phase=Dust(2), kappa=0.2
        // 3: weight=-100, phase=Gas(0)
        assert_eq!(decoded[0].phase, SplatPhase::Gas);
        assert_eq!(decoded[0].weight, 100.0);
        assert_eq!(decoded[1].phase, SplatPhase::Dust);
        assert!((decoded[1].opacity_kappa - 0.1).abs() < 1e-6);
        assert_eq!(decoded[2].phase, SplatPhase::Dust);
        assert!((decoded[2].opacity_kappa - 0.2).abs() < 1e-6);
        assert_eq!(decoded[3].weight, -100.0);
    }

    #[test]
    fn r8_splat_empty_zero_and_overflow_grid_inputs() {
        let rot = identity_rot();
        let grid = ProjectionGridSpec::centered(16, 16, 10.0);
        let empty_thin = render_optically_thin_map(&[], &rot, &grid);
        assert_eq!(empty_thin.map.len(), 256);
        assert!(empty_thin.map.iter().all(|&v| v == 0.0));
        assert_eq!(empty_thin.integrated_weight, 0.0);
        assert_eq!(empty_thin.input_total_weight, 0.0);

        let empty_bl = render_beer_lambert_map(&[], &rot, &grid);
        assert!(empty_bl.intensity.iter().all(|&v| v == 0.0));
        assert!(empty_bl.transmittance.iter().all(|&v| v == 1.0));
        assert!(empty_bl.optical_depth.iter().all(|&v| v == 0.0));

        let valid = AstroGaussianSplat::isotropic([0.0; 3], 1.0, 10.0, 1e4, 0.5, 0.2, SplatPhase::Gas);
        let zero_w = AstroGaussianSplat::isotropic([0.0; 3], 1.0, 0.0, 1e4, 0.5, 0.2, SplatPhase::Gas);

        let bad_grids = [
            ProjectionGridSpec::centered(0, 16, 10.0),
            ProjectionGridSpec::centered(16, 0, 10.0),
            ProjectionGridSpec {
                nx: usize::MAX,
                ny: 2,
                x_min_kpc: -1.0,
                x_max_kpc: 1.0,
                y_min_kpc: -1.0,
                y_max_kpc: 1.0,
                cutoff_sigma: 6.0,
            },
            ProjectionGridSpec {
                nx: 8,
                ny: 8,
                x_min_kpc: 5.0,
                x_max_kpc: -5.0,
                y_min_kpc: f64::NAN,
                y_max_kpc: f64::INFINITY,
                cutoff_sigma: f64::NAN,
            },
        ];
        for g in bad_grids {
            let t = render_optically_thin_map(&[valid, zero_w], &rot, &g);
            assert!(t.integrated_weight.is_finite());
            let b = render_beer_lambert_map(&[valid, zero_w], &rot, &g);
            assert!(b.intensity.iter().all(|v| v.is_finite()));
        }

        let nan_rot = [[f64::NAN, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let thin_nan_rot = render_optically_thin_map(&[valid], &nan_rot, &grid);
        assert!(thin_nan_rot.map.iter().all(|&v| v == 0.0));
        let bl_nan_rot = render_beer_lambert_map(&[valid], &nan_rot, &grid);
        assert!(bl_nan_rot.transmittance.iter().all(|&v| v == 1.0));

        assert!(build_hierarchical_splat_lod(&[], 10).is_empty());
        assert!(build_hierarchical_splat_lod(&[valid], 0).is_empty());
        assert!(compute_splat_moments_f64(&[]).is_err());
        assert!(GaussianMoments64::combine(&[]).is_err());
    }

    #[test]
    fn r8_splat_singular_zero_cov_and_nan_inf_guards() {
        let singular_views = [
            identity_rot(),
            [[0.0; 3]; 3],
            [[1.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 0.0]],
            [[f64::NAN, 0.0, 0.0], [0.0, f64::INFINITY, 0.0], [0.0, 0.0, 1.0]],
        ];
        let malformed_splats = [
            AstroGaussianSplat {
                position_kpc: [0.0, 0.0, 0.0],
                scale_kpc: [0.0, 0.0, 0.0],
                quat: [0.0, 0.0, 0.0, 0.0],
                weight: 10.0,
                temperature_k: 1e4,
                metallicity_zsun: 0.5,
                opacity_kappa: 0.1,
                phase: SplatPhase::Gas,
            },
            AstroGaussianSplat {
                position_kpc: [1.0, -1.0, 0.5],
                scale_kpc: [f32::NAN, f32::INFINITY, -2.0],
                quat: [f32::NAN, 0.0, f32::INFINITY, 1.0],
                weight: 5.0,
                temperature_k: 1e4,
                metallicity_zsun: 0.5,
                opacity_kappa: f32::INFINITY,
                phase: SplatPhase::Dust,
            },
        ];

        for s in &malformed_splats {
            let cov = s.covariance_3d();
            assert!(cov.iter().flatten().all(|v| v.is_finite()));
            for (i, row) in cov.iter().enumerate() {
                assert!(row[i] > 0.0);
            }
            for view in &singular_views {
                let p = s.project_orthographic(view);
                assert!(p.det.is_finite() && p.det > 0.0);
                assert!(p.inv_xx.is_finite() && p.inv_xy.is_finite() && p.inv_yy.is_finite());
                assert!(p.norm_2d.is_finite() && p.norm_2d > 0.0);
                assert!(p.sigma_major.is_finite() && p.sigma_minor.is_finite());
                assert!(p.sigma_major >= p.sigma_minor && p.sigma_minor > 0.0);
            }
        }

        // Direct ProjectedGaussian2D malformed density and bounding extents checks.
        let mut bad_proj = malformed_splats[0].project_orthographic(&identity_rot());
        bad_proj.det = 0.0;
        assert_eq!(bad_proj.evaluate_density(0.0, 0.0), 0.0);
        bad_proj.det = 1.0;
        bad_proj.inv_xx = -1.0e5;
        assert_eq!(bad_proj.evaluate_density(1.0, 0.0), 1.0 * bad_proj.norm_2d);
        bad_proj.norm_2d = f64::NAN;
        assert_eq!(bad_proj.evaluate_density(0.0, 0.0), 0.0);
        bad_proj.cxx = f64::INFINITY;
        bad_proj.cyy = f64::NAN;
        assert_eq!(bad_proj.bounding_half_extents(3.0), (0.0, 0.0));
        assert_eq!(bad_proj.bounding_half_extents(f64::INFINITY), (0.0, 0.0));
        assert_eq!(bad_proj.bounding_half_extents(f64::NAN), (0.0, 0.0));

        // Jacobi and quaternion helpers on degenerate / non-finite matrices.
        let (e_zero, r_zero) = jacobi_eigen_sym3x3(&[[0.0; 3]; 3]);
        assert_eq!(e_zero, [0.0, 0.0, 0.0]);
        assert!((det3(&r_zero) - 1.0).abs() < 1e-12);
        let (e_nan, r_nan) = jacobi_eigen_sym3x3(&[[f64::NAN; 3]; 3]);
        assert_eq!(e_nan, [0.0, 0.0, 0.0]);
        assert!((det3(&r_nan) - 1.0).abs() < 1e-12);
        assert_eq!(rotation_matrix_to_quat_f64(&[[0.0; 3]; 3]), [0.0, 0.0, 0.0, 1.0]);
        assert_eq!(rotation_matrix_to_quat_f64(&[[f64::NAN; 3]; 3]), [0.0, 0.0, 0.0, 1.0]);
        assert_eq!(
            rotation_matrix_from_euler_zyx(f64::NAN, f64::INFINITY, f64::NEG_INFINITY),
            identity_rot()
        );
        assert_eq!(quat_from_axis_angle([f64::NAN, 0.0, 0.0], 1.0), [0.0, 0.0, 0.0, 1.0]);
        let q_huge = quat_from_axis_angle([1.0e200, 0.0, 0.0], 1.0);
        assert!(q_huge.iter().all(|v| v.is_finite()));
        assert!((q_huge.iter().map(|&v| v * v).sum::<f32>() - 1.0).abs() < 1e-5);

        // Beer-Lambert with Inf/NaN/negative opacity and huge finite weight.
        let grid = ProjectionGridSpec::centered(16, 16, 10.0);
        let bl = render_beer_lambert_map(
            &[
                AstroGaussianSplat::isotropic([0.0; 3], 1.5, 10.0, 1e4, 0.5, f32::INFINITY, SplatPhase::Dust),
                AstroGaussianSplat::isotropic([0.0; 3], 1.5, 10.0, 1e4, 0.5, f32::NAN, SplatPhase::Gas),
                AstroGaussianSplat::isotropic([0.0; 3], 1.5, 10.0, 1e4, 0.5, -5.0, SplatPhase::Gas),
                AstroGaussianSplat::isotropic([0.0; 3], 1.0, 1.0e300, 1e4, 0.5, 1.0e30, SplatPhase::Dust),
            ],
            &identity_rot(),
            &grid,
        );
        assert!(bl.intensity.iter().all(|v| v.is_finite()));
        assert!(bl.transmittance.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
        assert!(bl.optical_depth.iter().all(|v| v.is_finite() && *v >= 0.0));
        // Huge finite dust core (kappa * sigma == +inf) must saturate opaque rather than skip.
        let center_idx = 7 * 16 + 7;
        assert_eq!(bl.transmittance[center_idx], 0.0);
        assert!(bl.optical_depth[center_idx] >= 1.0e300);

        // Self-absorbing emitter with overflowing kappa * sigma must hit the opaque-slab limit
        // (1 / kappa) and block background emission behind it, rather than acting optically thin.
        let fg_opaque_emitter = AstroGaussianSplat::isotropic(
            [0.0, 0.0, 0.0],
            1.0,
            1.0e300,
            1.0e4,
            0.5,
            1.0e30,
            SplatPhase::Gas,
        );
        let bg_emitter = AstroGaussianSplat::isotropic(
            [0.0, 0.0, 5.0],
            1.0,
            1.0e50,
            1.0e4,
            0.5,
            0.0,
            SplatPhase::Gas,
        );
        let bl_emitter = render_beer_lambert_map(&[fg_opaque_emitter, bg_emitter], &identity_rot(), &grid);
        assert!(bl_emitter.intensity.iter().all(|v| v.is_finite()));
        assert!(bl_emitter.transmittance.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
        assert!(bl_emitter.optical_depth.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert_eq!(bl_emitter.transmittance[center_idx], 0.0);
        assert_eq!(bl_emitter.optical_depth[center_idx], f64::MAX);
        let expected_opaque_intensity = 1.0 / (fg_opaque_emitter.opacity_kappa as f64);
        assert!((bl_emitter.intensity[center_idx] - expected_opaque_intensity).abs() < 1.0e-42);

        // Finite-plus-finite accumulation overflow guards in both Beer-Lambert and optically thin maps.
        let huge_fg = AstroGaussianSplat::isotropic([0.0, 0.0, 0.0], 1.0, f64::MAX * 0.8, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let huge_bg = AstroGaussianSplat::isotropic([0.0, 0.0, 1.0], 1.0, f64::MAX * 0.8, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bl_sum_overflow = render_beer_lambert_map(&[huge_fg, huge_bg], &identity_rot(), &grid);
        assert!(bl_sum_overflow.intensity.iter().all(|v| v.is_finite()));
        let thin_sum_overflow = render_optically_thin_map(&[huge_fg, huge_bg], &identity_rot(), &grid);
        assert!(thin_sum_overflow.input_total_weight.is_finite());
        assert!(thin_sum_overflow.integrated_weight.is_finite());
        assert!(thin_sum_overflow.map.iter().all(|v| v.is_finite()));

        // splats_from_snapshot must not emit Inf scale when hsml * hsml_to_sigma overflows f32.
        let mut snap = GasSnapshot::generate_synthetic_cgm(1, 5);
        snap.hsml_kpc = vec![f32::MAX];
        snap.mass_msun = vec![10.0];
        let snap_splats = splats_from_snapshot(
            &snap,
            &SnapshotSplatConfig {
                hsml_to_sigma: 10.0,
                include_stars: false,
                include_dust: false,
                ..Default::default()
            },
        );
        for s in &snap_splats {
            s.validate().expect("overflowing hsml splat must remain valid");
        }
    }

    #[test]
    fn r8_splat_sorting_nan_inf_safety() {
        let valid_hi = AstroGaussianSplat::isotropic([0.0; 3], 2.0, 100.0, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let valid_zero = AstroGaussianSplat::isotropic([0.0; 3], 1.0, 0.0, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_w_nan = AstroGaussianSplat::isotropic([0.0; 3], 1.0, f64::NAN, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_w_inf = AstroGaussianSplat::isotropic([0.0; 3], 1.0, f64::INFINITY, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_s_nan = AstroGaussianSplat::isotropic([0.0; 3], f32::NAN, 1e9, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_s_inf = AstroGaussianSplat::isotropic([0.0; 3], f32::INFINITY, 1e9, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_pos_nan = AstroGaussianSplat::isotropic([f32::NAN, 0.0, 0.0], 1.0, 1e9, 1e4, 0.5, 0.0, SplatPhase::Gas);
        let bad_kappa_nan = AstroGaussianSplat::isotropic([0.0; 3], 1.0, 1e9, 1e4, 0.5, f32::NAN, SplatPhase::Gas);

        assert_eq!(bad_w_nan.importance_score(), 0.0);
        assert_eq!(bad_w_inf.importance_score(), 0.0);
        assert_eq!(bad_s_nan.importance_score(), 0.0);
        assert_eq!(bad_s_inf.importance_score(), 0.0);

        let mut a = vec![bad_w_nan, bad_s_inf, valid_zero, bad_pos_nan, valid_hi, bad_w_inf, bad_s_nan, bad_kappa_nan];
        let mut b = a.clone();
        b.reverse();
        sort_splats_by_importance(&mut a);
        sort_splats_by_importance(&mut b);

        assert_eq!(a[0], valid_hi);
        assert_eq!(a[1], valid_zero);
        assert_eq!(b[0], valid_hi);
        assert_eq!(b[1], valid_zero);
        assert!(a.iter().skip(2).all(|s| !splat_is_finite(s)));

        for bad in [bad_w_nan, bad_w_inf, bad_s_nan, bad_s_inf, bad_pos_nan, bad_kappa_nan] {
            assert!(write_splat_pack_to_bytes(&[bad]).is_err());
        }

        let bad_m = GaussianMoments64 {
            weight: 1.0,
            mean_kpc: [f64::NAN, 0.0, 0.0],
            cov_kpc2: identity_rot(),
        };
        assert!(GaussianMoments64::combine(&[bad_m]).is_err());
    }
}
