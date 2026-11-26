//! Native Simulation Snapshot Loader & Springel & Hernquist (2003) eEOS Cold-Phase Reconstruction.
//!
//! Supported formats:
//! - `.cgs-snap` / `.bin`: Zero-dependency pure-Rust `CGS1` binary format (SoA `f32`).
//! - `.npz`: Zero-dependency pure-Rust NumPy archive reader (Gadget/AREPO/GIZMO/custom exports).
//! - `.hdf5` / `.h5`: Automatic zero-copy `scripts/hdf5_mmap_bridge.py` streaming bridge
//!   (supporting Gadget-4, AREPO, IllustrisTNG, TNG-Cluster, GIZMO-MFM, FIRE-2, SIMBA, EAGLE,
//!   Athena++, and RAMSES without requiring compile-time `libhdf5-dev`).
//! - Built-in high-resolution synthetic benchmark snapshots (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).

use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;

pub const CGS1_MAGIC: &[u8; 4] = b"CGS1";
pub const EEOS_NH_THRESHOLD_CM3: f32 = 0.10;
pub const EEOS_XHI_THRESHOLD: f32 = 1.0e-2;
pub const EEOS_TCOLD_K: f32 = 1.0e3;

#[derive(Debug, Error)]
pub enum SnapshotError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ZIP/NPZ error: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("Invalid binary format: {0}")]
    InvalidFormat(String),
    #[error("HDF5 bridge failed: {0}")]
    Hdf5Bridge(String),
    #[error("Unsupported snapshot extension: {0}")]
    UnsupportedExtension(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SimFormat {
    ArepoTng,
    Gadget4,
    GizmoFire,
    Simba,
    Eagle,
    AthenaPP,
    Ramses,
    CgsBinary,
    NumpyNpz,
    Synthetic,
}

impl SimFormat {
    fn from_code_id(id: u32) -> Self {
        match id {
            0 => Self::ArepoTng,
            1 => Self::Gadget4,
            2 => Self::GizmoFire,
            3 => Self::Simba,
            4 => Self::Eagle,
            5 => Self::AthenaPP,
            6 => Self::Ramses,
            7 => Self::CgsBinary,
            8 => Self::NumpyNpz,
            _ => Self::Synthetic,
        }
    }

    fn to_code_id(self) -> u32 {
        match self {
            Self::ArepoTng => 0,
            Self::Gadget4 => 1,
            Self::GizmoFire => 2,
            Self::Simba => 3,
            Self::Eagle => 4,
            Self::AthenaPP => 5,
            Self::Ramses => 6,
            Self::CgsBinary => 7,
            Self::NumpyNpz => 8,
            Self::Synthetic => 9,
        }
    }
}

fn default_xhat() -> [f64; 3] {
    [1.0, 0.0, 0.0]
}

fn default_yhat() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}

fn default_lhat() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotMeta {
    pub name: String,
    pub format: SimFormat,
    pub num_cells: usize,
    pub redshift: f64,
    pub box_size_kpc: f64,
    pub center_kpc: [f64; 3],
    pub rvir_kpc: f64,
    pub eeos_reconstructed_cells: usize,
    pub eeos_cold_fraction: f64,
    #[serde(default = "default_xhat")]
    pub xhat: [f64; 3],
    #[serde(default = "default_yhat")]
    pub yhat: [f64; 3],
    #[serde(default = "default_lhat")]
    pub lhat: [f64; 3],
}

/// Optional SoA `PartType4` stellar particle container with exact AB band luminosities [`L_AB0`].
#[derive(Debug, Clone)]
pub struct StarParticles {
    pub x_kpc: Vec<f32>,
    pub y_kpc: Vec<f32>,
    pub z_kpc: Vec<f32>,
    pub hsml_kpc: Vec<f32>,
    pub lum_g: Vec<f32>,
    pub lum_r: Vec<f32>,
    pub lum_i: Vec<f32>,
}

impl StarParticles {
    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }
}

/// Structure-of-Arrays (SoA) gas cell container optimized for cache locality and rayon parallelism.
#[derive(Debug, Clone)]
pub struct GasSnapshot {
    pub meta: SnapshotMeta,
    pub x_kpc: Vec<f32>,
    pub y_kpc: Vec<f32>,
    pub z_kpc: Vec<f32>,
    pub vx_kms: Vec<f32>,
    pub vy_kms: Vec<f32>,
    pub vz_kms: Vec<f32>,
    pub nh_cm3: Vec<f32>,
    pub temp_k: Vec<f32>,
    pub metallicity_zsun: Vec<f32>,
    pub hsml_kpc: Vec<f32>,
    pub mass_msun: Vec<f32>,
    pub x_hi: Vec<f32>,
    /// Optional real `PartType4` star particles loaded from HDF5 / CGS1 v2.
    pub stars: Option<StarParticles>,
}

impl GasSnapshot {
    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }

    /// Apply Springel & Hernquist (2003) effective equation of state (eEOS) cold-phase reconstruction:
    /// any dense/star-forming or neutral-rich gas cell with `n_H >= 0.10 cm^-3` or `x_HI >= 1e-2`
    /// is assigned cold-phase temperature `T_cold = 10^3 K`.
    pub fn apply_eeos_cold_phase(&mut self) -> usize {
        let mut count = 0usize;
        for i in 0..self.len() {
            if self.nh_cm3[i] >= EEOS_NH_THRESHOLD_CM3 || self.x_hi[i] >= EEOS_XHI_THRESHOLD {
                if self.temp_k[i] > EEOS_TCOLD_K {
                    self.temp_k[i] = EEOS_TCOLD_K;
                }
                count += 1;
            }
        }
        self.meta.eeos_reconstructed_cells = count;
        self.meta.eeos_cold_fraction = if self.is_empty() {
            0.0
        } else {
            count as f64 / self.len() as f64
        };
        count
    }

    /// Load a snapshot from disk by inspecting its extension (`.cgs-snap`, `.bin`, `.npz`, `.hdf5`, `.h5`).
    /// Automatically applies Springel & Hernquist (2003) eEOS cold-phase reconstruction.
    pub fn load_from_path(path: impl AsRef<Path>) -> Result<Self, SnapshotError> {
        let path = path.as_ref();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut snap = match ext.as_str() {
            "cgs-snap" | "bin" => Self::load_cgs1_file(path)?,
            "npz" => Self::load_npz_file(path)?,
            "hdf5" | "h5" => Self::load_hdf5_via_bridge(path, None)?,
            other => return Err(SnapshotError::UnsupportedExtension(other.to_string())),
        };
        snap.apply_eeos_cold_phase();
        Ok(snap)
    }

    /// Load a built-in instant benchmark preset by name (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).
    pub fn load_preset(preset: &str, num_cells: Option<usize>) -> Option<Self> {
        let n = num_cells.unwrap_or(100_000);
        let mut snap = match preset.to_ascii_lowercase().as_str() {
            "demo-cgm" | "cgm" => Self::generate_synthetic_cgm(n, 42),
            "demo-icm" | "icm" => Self::generate_synthetic_icm(n, 137),
            "demo-ism" | "ism" => Self::generate_synthetic_ism(n, 2026),
            "demo-igm" | "igm" => Self::generate_synthetic_igm(n, 31415),
            _ => return None,
        };
        snap.apply_eeos_cold_phase();
        Some(snap)
    }

    /// Deterministic FNV-1a 64-bit seed from `(object_id, scale, suite)`.
    pub fn hash_object_seed(object_id: &str, scale: &str, suite: &str) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for part in [object_id, ":", scale, ":", suite] {
            for &b in part.as_bytes() {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x0000_0100_0000_01b3);
            }
        }
        h
    }

    /// Generate a distinct, deterministic, physically scaled 3D gas snapshot for any catalog object
    /// (supporting all 901 objects across ISM, CGM, ICM, and IGM scales).
    pub fn generate_for_object(
        object_id: &str,
        scale: Option<&str>,
        suite: Option<&str>,
        box_size_kpc: Option<f64>,
        num_cells: usize,
    ) -> Self {
        let inferred_scale = scale
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let lower = object_id.to_ascii_lowercase();
                if lower.starts_with("ism") {
                    "ISM".to_string()
                } else if lower.starts_with("icm") || lower.contains("cluster") {
                    "ICM".to_string()
                } else if lower.starts_with("igm") || lower.contains("web") {
                    "IGM".to_string()
                } else {
                    "CGM".to_string()
                }
            });
        let suite_str = suite.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Atlas");
        let seed = Self::hash_object_seed(object_id, &inferred_scale, suite_str);

        let mut snap = match inferred_scale.as_str() {
            "ISM" => Self::generate_synthetic_ism(num_cells, seed),
            "ICM" => Self::generate_synthetic_icm(num_cells, seed),
            "IGM" => Self::generate_synthetic_igm(num_cells, seed),
            _ => Self::generate_synthetic_cgm(num_cells, seed),
        };

        // Deterministic object-specific physical modulations & 3D orientation
        let mut rng = SplitMix64::new(seed ^ 0xA5A5_5A5A_F00D_CAFE);
        let inc = rng.next_f64() * std::f64::consts::PI; // inclination [0, pi]
        let pa = rng.next_f64() * std::f64::consts::TAU; // position angle [0, 2pi]
        let (ci, si) = (inc.cos() as f32, inc.sin() as f32);
        let (cp, sp) = (pa.cos() as f32, pa.sin() as f32);

        let nh_scale = (0.55 + 1.30 * rng.next_f64()) as f32;
        let temp_scale = (0.70 + 0.75 * rng.next_f64()) as f32;
        let z_scale = (0.45 + 1.55 * rng.next_f64()) as f32;
        let vel_scale = (0.75 + 0.60 * rng.next_f64()) as f32;

        let spatial_scale = match box_size_kpc {
            Some(b) if b.is_finite() && b > 0.0 && snap.meta.box_size_kpc > 0.0 => {
                b / snap.meta.box_size_kpc
            }
            _ => 1.0,
        };
        let s_f32 = spatial_scale as f32;

        for i in 0..snap.len() {
            // Rotate position (Rx(inc) then Rz(pa)) and apply physical box scaling
            let x0 = snap.x_kpc[i];
            let y0 = snap.y_kpc[i];
            let z0 = snap.z_kpc[i];
            let y1 = y0 * ci - z0 * si;
            let z1 = y0 * si + z0 * ci;
            snap.x_kpc[i] = (x0 * cp - y1 * sp) * s_f32;
            snap.y_kpc[i] = (x0 * sp + y1 * cp) * s_f32;
            snap.z_kpc[i] = z1 * s_f32;

            // Co-rotate velocity vector and modulate kinematics
            let vx0 = snap.vx_kms[i];
            let vy0 = snap.vy_kms[i];
            let vz0 = snap.vz_kms[i];
            let vy1 = vy0 * ci - vz0 * si;
            let vz1 = vy0 * si + vz0 * ci;
            snap.vx_kms[i] = (vx0 * cp - vy1 * sp) * vel_scale;
            snap.vy_kms[i] = (vx0 * sp + vy1 * cp) * vel_scale;
            snap.vz_kms[i] = vz1 * vel_scale;

            snap.nh_cm3[i] = (snap.nh_cm3[i] * nh_scale).max(1e-10);
            snap.temp_k[i] = (snap.temp_k[i] * temp_scale).clamp(50.0, 1e9);
            snap.metallicity_zsun[i] = (snap.metallicity_zsun[i] * z_scale).clamp(1e-4, 10.0);
            snap.hsml_kpc[i] = (snap.hsml_kpc[i] * s_f32).max(1e-5);
        }

        if let Some(b) = box_size_kpc.filter(|b| b.is_finite() && *b > 0.0) {
            snap.meta.box_size_kpc = b;
            snap.meta.rvir_kpc *= spatial_scale;
        }
        // Record the exact rotated disk frame basis (xhat, yhat, lhat) = R * I_3
        let (ci64, si64) = (inc.cos(), inc.sin());
        let (cp64, sp64) = (pa.cos(), pa.sin());
        snap.meta.xhat = [cp64, sp64, 0.0];
        snap.meta.yhat = [-ci64 * sp64, ci64 * cp64, si64];
        snap.meta.lhat = [si64 * sp64, -si64 * cp64, ci64];
        snap.meta.name = format!("{object_id} ({inferred_scale} / {suite_str})");
        snap.apply_eeos_cold_phase();
        snap
    }

    /// Write snapshot in compact pure-Rust `CGS1` v2 binary format (includes disk frame + optional stars).
    pub fn write_cgs1<W: Write>(&self, mut w: W) -> Result<(), SnapshotError> {
        w.write_all(CGS1_MAGIC)?;
        w.write_u32::<LittleEndian>(2)?;
        w.write_u64::<LittleEndian>(self.len() as u64)?;
        w.write_f64::<LittleEndian>(self.meta.redshift)?;
        w.write_f64::<LittleEndian>(self.meta.box_size_kpc)?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[0])?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[1])?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[2])?;
        w.write_f64::<LittleEndian>(self.meta.rvir_kpc)?;
        w.write_u32::<LittleEndian>(self.meta.format.to_code_id())?;

        for arr in [
            &self.x_kpc,
            &self.y_kpc,
            &self.z_kpc,
            &self.vx_kms,
            &self.vy_kms,
            &self.vz_kms,
            &self.nh_cm3,
            &self.temp_k,
            &self.metallicity_zsun,
            &self.hsml_kpc,
            &self.mass_msun,
            &self.x_hi,
        ] {
            for &val in arr {
                w.write_f32::<LittleEndian>(val)?;
            }
        }

        // CGS1 v2 trailer: disk frame + optional PartType4 star particles
        for v in self.meta.xhat.iter().chain(&self.meta.yhat).chain(&self.meta.lhat) {
            w.write_f64::<LittleEndian>(*v)?;
        }
        if let Some(stars) = &self.stars {
            w.write_u64::<LittleEndian>(stars.len() as u64)?;
            for arr in [
                &stars.x_kpc,
                &stars.y_kpc,
                &stars.z_kpc,
                &stars.hsml_kpc,
                &stars.lum_g,
                &stars.lum_r,
                &stars.lum_i,
            ] {
                for &val in arr {
                    w.write_f32::<LittleEndian>(val)?;
                }
            }
        } else {
            w.write_u64::<LittleEndian>(0)?;
        }
        Ok(())
    }

    /// Read snapshot from a `CGS1` v1 or v2 binary stream.
    pub fn read_cgs1<R: Read>(mut r: R, name: String) -> Result<Self, SnapshotError> {
        let mut magic = [0u8; 4];
        r.read_exact(&mut magic)?;
        if &magic != CGS1_MAGIC {
            return Err(SnapshotError::InvalidFormat(format!(
                "expected magic CGS1, got {:?}",
                magic
            )));
        }
        let version = r.read_u32::<LittleEndian>()?;
        if version != 1 && version != 2 {
            return Err(SnapshotError::InvalidFormat(format!(
                "unsupported CGS1 version {version}"
            )));
        }
        let num_cells = r.read_u64::<LittleEndian>()? as usize;
        let redshift = r.read_f64::<LittleEndian>()?;
        let box_size_kpc = r.read_f64::<LittleEndian>()?;
        let cx = r.read_f64::<LittleEndian>()?;
        let cy = r.read_f64::<LittleEndian>()?;
        let cz = r.read_f64::<LittleEndian>()?;
        let rvir_kpc = r.read_f64::<LittleEndian>()?;
        let code_id = r.read_u32::<LittleEndian>()?;

        let read_vec = |reader: &mut R, n: usize| -> Result<Vec<f32>, SnapshotError> {
            let mut raw = vec![0u8; n * 4];
            reader.read_exact(&mut raw)?;
            let mut out = Vec::with_capacity(n);
            for chunk in raw.as_chunks::<4>().0 {
                out.push(f32::from_le_bytes(*chunk));
            }
            Ok(out)
        };

        let x_kpc = read_vec(&mut r, num_cells)?;
        let y_kpc = read_vec(&mut r, num_cells)?;
        let z_kpc = read_vec(&mut r, num_cells)?;
        let vx_kms = read_vec(&mut r, num_cells)?;
        let vy_kms = read_vec(&mut r, num_cells)?;
        let vz_kms = read_vec(&mut r, num_cells)?;
        let nh_cm3 = read_vec(&mut r, num_cells)?;
        let temp_k = read_vec(&mut r, num_cells)?;
        let metallicity_zsun = read_vec(&mut r, num_cells)?;
        let hsml_kpc = read_vec(&mut r, num_cells)?;
        let mass_msun = read_vec(&mut r, num_cells)?;
        let x_hi = read_vec(&mut r, num_cells)?;

        let (xhat, yhat, lhat, stars) = if version == 2 {
            let xh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            let yh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            let lh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            let num_stars = r.read_u64::<LittleEndian>()? as usize;
            let stars_opt = if num_stars > 0 {
                let sx = read_vec(&mut r, num_stars)?;
                let sy = read_vec(&mut r, num_stars)?;
                let sz = read_vec(&mut r, num_stars)?;
                let sh = read_vec(&mut r, num_stars)?;
                let slg = read_vec(&mut r, num_stars)?;
                let slr = read_vec(&mut r, num_stars)?;
                let sli = read_vec(&mut r, num_stars)?;
                Some(StarParticles {
                    x_kpc: sx,
                    y_kpc: sy,
                    z_kpc: sz,
                    hsml_kpc: sh,
                    lum_g: slg,
                    lum_r: slr,
                    lum_i: sli,
                })
            } else {
                None
            };
            (xh, yh, lh, stars_opt)
        } else {
            (default_xhat(), default_yhat(), default_lhat(), None)
        };

        Ok(Self {
            meta: SnapshotMeta {
                name,
                format: SimFormat::from_code_id(code_id),
                num_cells,
                redshift,
                box_size_kpc,
                center_kpc: [cx, cy, cz],
                rvir_kpc,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat,
                yhat,
                lhat,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars,
        })
    }

    pub fn load_cgs1_file(path: &Path) -> Result<Self, SnapshotError> {
        let file = File::open(path)?;
        let reader = BufReader::new(file);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("snapshot.cgs-snap")
            .to_string();
        Self::read_cgs1(reader, name)
    }

    /// Pure-Rust `.npz` reader supporting standard astrophysical array names.
    pub fn load_npz_file(path: &Path) -> Result<Self, SnapshotError> {
        let file = File::open(path)?;
        let mut archive = zip::ZipArchive::new(file)?;

        let mut read_npy = |names: &[&str]| -> Option<Vec<f32>> {
            for &candidate in names {
                let key = if candidate.ends_with(".npy") {
                    candidate.to_string()
                } else {
                    format!("{candidate}.npy")
                };
                if let Ok(mut entry) = archive.by_name(&key) {
                    let mut buf = Vec::new();
                    if entry.read_to_end(&mut buf).is_ok() {
                        if let Ok(vals) = parse_npy_f32(&buf) {
                            return Some(vals);
                        }
                    }
                }
            }
            None
        };

        let (x_kpc, y_kpc, z_kpc) = if let (Some(x), Some(y), Some(z)) = (
            read_npy(&["x_kpc", "x"]),
            read_npy(&["y_kpc", "y"]),
            read_npy(&["z_kpc", "z"]),
        ) {
            (x, y, z)
        } else if let Some(coords) = read_npy(&["Coordinates", "pos", "positions"]) {
            if coords.len() % 3 != 0 {
                return Err(SnapshotError::InvalidFormat(
                    "Coordinates array length not divisible by 3".into(),
                ));
            }
            let n = coords.len() / 3;
            let mut x = Vec::with_capacity(n);
            let mut y = Vec::with_capacity(n);
            let mut z = Vec::with_capacity(n);
            for chunk in coords.as_chunks::<3>().0 {
                x.push(chunk[0]);
                y.push(chunk[1]);
                z.push(chunk[2]);
            }
            (x, y, z)
        } else {
            return Err(SnapshotError::InvalidFormat(
                "NPZ missing Coordinates or (x_kpc, y_kpc, z_kpc)".into(),
            ));
        };

        let n = x_kpc.len();
        let (vx_kms, vy_kms, vz_kms) = if let (Some(vx), Some(vy), Some(vz)) = (
            read_npy(&["vx_kms", "vx"]),
            read_npy(&["vy_kms", "vy"]),
            read_npy(&["vz_kms", "vz"]),
        ) {
            (vx, vy, vz)
        } else if let Some(vels) = read_npy(&["Velocities", "vel", "velocities"]) {
            if vels.len() == n * 3 {
                let mut vx = Vec::with_capacity(n);
                let mut vy = Vec::with_capacity(n);
                let mut vz = Vec::with_capacity(n);
                for chunk in vels.as_chunks::<3>().0 {
                    vx.push(chunk[0]);
                    vy.push(chunk[1]);
                    vz.push(chunk[2]);
                }
                (vx, vy, vz)
            } else {
                (vec![0.0; n], vec![0.0; n], vec![0.0; n])
            }
        } else {
            (vec![0.0; n], vec![0.0; n], vec![0.0; n])
        };

        let nh_cm3 = read_npy(&["nh_cm3", "nH", "Density", "nh"]).unwrap_or_else(|| vec![1e-4; n]);
        let temp_k = read_npy(&["temp_k", "Temperature", "T"]).unwrap_or_else(|| vec![1e5; n]);
        let metallicity_zsun = read_npy(&["metallicity_zsun", "Z", "Metallicity", "Z_Zsun"])
            .unwrap_or_else(|| vec![0.3; n]);
        let hsml_kpc = read_npy(&["hsml_kpc", "SmoothingLength", "hsml", "cell_radius_kpc"])
            .unwrap_or_else(|| vec![2.0; n]);
        let mass_msun =
            read_npy(&["mass_msun", "Masses", "mass"]).unwrap_or_else(|| vec![1e5; n]);
        let x_hi = read_npy(&["x_hi", "NeutralHydrogenAbundance", "xHI"])
            .unwrap_or_else(|| vec![0.0; n]);

        let max_r = x_kpc
            .iter()
            .zip(y_kpc.iter())
            .zip(z_kpc.iter())
            .map(|((&x, &y), &z)| (x * x + y * y + z * z).sqrt() as f64)
            .fold(1.0_f64, f64::max);

        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("snapshot.npz")
            .to_string();

        Ok(Self {
            meta: SnapshotMeta {
                name,
                format: SimFormat::NumpyNpz,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: max_r * 2.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: max_r * 0.85,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars: None,
        })
    }

    /// Stream an HDF5 simulation snapshot into Rust via `scripts/hdf5_mmap_bridge.py`.
    pub fn load_hdf5_via_bridge(
        path: &Path,
        max_cells: Option<usize>,
    ) -> Result<Self, SnapshotError> {
        let filter = crate::io::SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells,
        };
        let (snap, _stats) = crate::io::load_hdf5_subvolume(path, &filter)?;
        Ok(snap)
    }

    /// Out-of-core bounded-chunk HDF5 subvolume loader (single-file or multi-file `snapdir_*`).
    pub fn load_hdf5_subvolume(
        path: &Path,
        filter: &crate::io::SubvolumeFilter,
    ) -> Result<(Self, crate::io::StreamingLoadStats), SnapshotError> {
        crate::io::load_hdf5_subvolume(path, filter)
    }

    /// Out-of-core bounded-chunk multi-file/single-file subvolume loader (HDF5, `.cgs-snap`, `.npz`).
    pub fn load_multifile_subvolume(
        path: &Path,
        filter: &crate::io::SubvolumeFilter,
    ) -> Result<(Self, crate::io::StreamingLoadStats), SnapshotError> {
        crate::io::load_multifile_subvolume(path, filter)
    }

    /// Apply a spherical spatial crop and/or `max_cells` budget to this snapshot in bounded chunks.
    pub fn filter_subvolume(
        &self,
        filter: &crate::io::SubvolumeFilter,
    ) -> (Self, crate::io::StreamingLoadStats) {
        crate::io::filter_snapshot_subvolume(self, filter)
    }

    /// Generate a realistic multiphase Milky Way / TNG50-like CGM halo (`R_vir = 220 kpc`).
    /// Includes: hot virial halo, dense rotating ISM disk (triggers eEOS), cool filamentary clouds,
    /// and a biconical starburst outflow.
    pub fn generate_synthetic_cgm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let rvir = 220.0_f64;

        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);

        for i in 0..num_cells {
            let u_phase = rng.next_f64();
            let (x, y, z, vx, vy, vz, nh, t, z_met, hsml, xhi) = if u_phase < 0.14 {
                // Dense rotating ISM disk (triggers Springel & Hernquist eEOS reconstruction)
                let r_cyl = 12.0 * (-rng.next_f64().max(1e-6).ln()).min(3.0);
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let z_h = (rng.next_f64() - 0.5) * 1.4;
                let x = r_cyl * phi.cos();
                let y = r_cyl * phi.sin();
                let v_rot = 210.0 * (r_cyl / (r_cyl + 2.5));
                let vx = -v_rot * phi.sin() + rng.next_gaussian() * 12.0;
                let vy = v_rot * phi.cos() + rng.next_gaussian() * 12.0;
                let vz = rng.next_gaussian() * 10.0;
                let nh = (0.8 * (-r_cyl / 6.0).exp()).max(0.11);
                // Intentionally set effective eEOS temperature > 1e4 K so apply_eeos_cold_phase() reconstructs it
                let t = 1.5e4 * (nh / 0.1).powf(0.4);
                let z_met = 1.2 * (-r_cyl / 18.0).exp().max(0.2);
                (x, y, z_h, vx, vy, vz, nh, t, z_met, 0.35, 0.65)
            } else if u_phase < 0.38 {
                // Cool multiphase CGM clouds & accreting filaments (T ~ 10^4 - 3e4 K)
                let r = 15.0 + rng.next_f64().powf(0.8) * (rvir - 15.0);
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).sqrt();
                let phi = rng.next_f64() * std::f64::consts::TAU;
                // Modulate into 3 coherent filamentary streams
                let fil_phi = (phi * 1.5).sin().abs() * 0.4;
                let x = r * sin_t * (phi + fil_phi).cos();
                let y = r * sin_t * (phi + fil_phi).sin();
                let z = r * cos_t;
                let v_infall = -65.0 * (r / rvir).sqrt();
                let vx = v_infall * (x / r) + rng.next_gaussian() * 45.0;
                let vy = v_infall * (y / r) + rng.next_gaussian() * 45.0;
                let vz = v_infall * (z / r) + rng.next_gaussian() * 45.0;
                let nh = (3.0e-3 * (r / 40.0).powf(-1.6)).clamp(1e-5, 0.08);
                let t = 1.2e4 * 10.0_f64.powf(rng.next_gaussian() * 0.22);
                let z_met = (0.45 * (r / 50.0).powf(-0.4)).clamp(0.05, 1.5);
                let hsml = (1.2 + 0.025 * r).min(8.0);
                let xhi = if nh > 0.02 { 0.08 } else { 5e-4 };
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, xhi)
            } else if u_phase < 0.52 {
                // Biconical warm-hot outflow (T ~ 3e5 - 1e6 K, strong OVI / NeVIII)
                let r = 8.0 + rng.next_f64() * 140.0;
                let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
                let theta = rng.next_f64() * 0.55; // ~31 deg half-opening angle
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let x = r * theta.sin() * phi.cos();
                let y = r * theta.sin() * phi.sin();
                let z = sign * r * theta.cos();
                let v_out = 260.0 + rng.next_gaussian() * 55.0;
                let vx = v_out * (x / r);
                let vy = v_out * (y / r);
                let vz = v_out * (z / r);
                let nh = (1.5e-3 * (r / 25.0).powf(-1.8)).clamp(5e-6, 0.05);
                let t = 3.5e5 * 10.0_f64.powf(rng.next_gaussian() * 0.25);
                let z_met = (1.1 * (r / 30.0).powf(-0.3)).clamp(0.2, 2.5);
                let hsml = (1.5 + 0.03 * r).min(10.0);
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, 1e-6)
            } else {
                // Volume-filling hot virial halo (T ~ 1.5e6 - 3e6 K, OVII / OVIII)
                let r = 10.0 + rng.next_f64().powf(0.55) * (rvir * 1.15 - 10.0);
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).sqrt();
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let x = r * sin_t * phi.cos();
                let y = r * sin_t * phi.sin();
                let z = r * cos_t;
                let vx = rng.next_gaussian() * 95.0;
                let vy = rng.next_gaussian() * 95.0;
                let vz = rng.next_gaussian() * 95.0;
                let nh = (8.0e-4 * (1.0 + (r / 35.0).powi(2)).powf(-0.9)).clamp(2e-6, 0.02);
                let t = 1.8e6 * (1.0 + r / 200.0).powf(-0.25) * 10.0_f64.powf(rng.next_gaussian() * 0.15);
                let z_met = (0.30 * (1.0 + r / 100.0).powf(-0.5)).clamp(0.04, 1.0);
                let hsml = (2.5 + 0.045 * r).min(16.0);
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, 1e-7)
            };

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t.clamp(100.0, 1e9) as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(hsml as f32);
            mass_msun.push(8.5e4);
            x_hi.push(xhi as f32);
        }

        Self {
            meta: SnapshotMeta {
                name: "demo-cgm (TNG50-like Milky Way Halo)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: rvir * 2.5,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: rvir,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars: None,
        }
    }

    /// Generate a TNG-Cluster-like cool-core galaxy cluster (`R_200 = 1500 kpc`).
    pub fn generate_synthetic_icm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let r200 = 1500.0_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);

        for _ in 0..num_cells {
            let r = 8.0 + rng.next_f64().powf(0.65) * (r200 * 1.1 - 8.0);
            let cos_t = 2.0 * rng.next_f64() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).sqrt();
            let phi = rng.next_f64() * std::f64::consts::TAU;
            let x = r * sin_t * phi.cos();
            let y = r * sin_t * phi.sin();
            let z = r * cos_t;

            // Beta-model + cool-core cusp
            let nh = 0.04 * (1.0 + (r / 45.0).powi(2)).powf(-1.05) + 1.5e-4 * (1.0 + (r / 350.0).powi(2)).powf(-0.9);
            let t_core = 1.5e7 + 6.5e7 * (r / (r + 120.0));
            let t = t_core * (1.0 + r / 1800.0).powf(-0.3) * 10.0_f64.powf(rng.next_gaussian() * 0.08);
            let z_met = (0.8 * (1.0 + (r / 200.0).powi(2)).powf(-0.35)).max(0.2);
            let hsml = (6.0 + 0.03 * r).min(60.0);

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * 320.0) as f32);
            vy_kms.push((rng.next_gaussian() * 320.0) as f32);
            vz_kms.push((rng.next_gaussian() * 320.0) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(hsml as f32);
            mass_msun.push(1.1e7);
            x_hi.push(1e-8);
        }

        Self {
            meta: SnapshotMeta {
                name: "demo-icm (TNG-Cluster Cool-Core Halo)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: r200 * 2.4,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: r200,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars: None,
        }
    }

    /// Generate a multiphase turbulent ISM slab (`1 kpc` box).
    pub fn generate_synthetic_ism(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let half = 0.5_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);

        for _ in 0..num_cells {
            let x = (rng.next_f64() * 2.0 - 1.0) * half;
            let y = (rng.next_f64() * 2.0 - 1.0) * half;
            let z = (rng.next_f64() * 2.0 - 1.0) * half;
            let p = rng.next_f64();
            let (nh, t, xhi, sigma_v) = if p < 0.35 {
                // CNM / molecular clouds
                (30.0 * 10.0_f64.powf(rng.next_gaussian() * 0.5), 120.0, 0.95, 6.0)
            } else if p < 0.75 {
                // WNM
                (0.4 * 10.0_f64.powf(rng.next_gaussian() * 0.3), 8000.0, 0.35, 11.0)
            } else {
                // Supernova-heated HIM
                (3e-3 * 10.0_f64.powf(rng.next_gaussian() * 0.3), 1.5e6, 1e-6, 60.0)
            };

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * sigma_v) as f32);
            vy_kms.push((rng.next_gaussian() * sigma_v) as f32);
            vz_kms.push((rng.next_gaussian() * sigma_v) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(1.0);
            hsml_kpc.push(0.015);
            mass_msun.push(50.0);
            x_hi.push(xhi as f32);
        }

        Self {
            meta: SnapshotMeta {
                name: "demo-ism (1 kpc Multiphase Turbulent ISM)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: 1.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 0.5,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars: None,
        }
    }

    /// Generate a cosmic-web IGM box (`25,000 kpc = 25 Mpc`).
    pub fn generate_synthetic_igm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let half = 12_500.0_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);

        for _ in 0..num_cells {
            let x = (rng.next_f64() * 2.0 - 1.0) * half;
            let y = (rng.next_f64() * 2.0 - 1.0) * half;
            let z = (rng.next_f64() * 2.0 - 1.0) * half;
            // Periodic cosmic web density modulation
            let web = ((x / 3500.0).sin() * (y / 3500.0).cos() + (z / 4000.0).sin()).abs();
            let overdensity = 0.2 + 25.0 * web.powi(3);
            let nh = 2.0e-7 * overdensity;
            let t = if overdensity > 8.0 {
                3.5e5 * (overdensity / 10.0).powf(0.6) // WHIM
            } else {
                1.2e4 * overdensity.powf(0.55) // Diffuse Ly-alpha forest
            };
            let z_met = (0.01 * overdensity.powf(0.4)).min(0.3);

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * 140.0) as f32);
            vy_kms.push((rng.next_gaussian() * 140.0) as f32);
            vz_kms.push((rng.next_gaussian() * 140.0) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(350.0);
            mass_msun.push(5e7);
            x_hi.push(1e-5);
        }

        Self {
            meta: SnapshotMeta {
                name: "demo-igm (25 Mpc Cosmic Web WHIM & Lya Forest)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.2,
                box_size_kpc: 25_000.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 12_500.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            stars: None,
        }
    }
}

pub(crate) fn resolve_python_executable() -> String {
    std::env::var("CGS_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "python3".to_string())
}

pub(crate) fn find_hdf5_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_HDF5_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return Some(p);
        }
    }
    let candidates = [
        PathBuf::from("scripts/hdf5_mmap_bridge.py"),
        PathBuf::from("../scripts/hdf5_mmap_bridge.py"),
        PathBuf::from("../../scripts/hdf5_mmap_bridge.py"),
    ];
    candidates.into_iter().find(|c| c.exists())
}

/// Minimal pure-Rust `.npy` v1/v2 parser for `<f4`, `<f8`, `<i4`, `<i8` arrays.
fn parse_npy_f32(bytes: &[u8]) -> Result<Vec<f32>, SnapshotError> {
    if bytes.len() < 10 || &bytes[0..6] != b"\x93NUMPY" {
        return Err(SnapshotError::InvalidFormat("Invalid NPY magic".into()));
    }
    let major = bytes[6];
    let (header_len, data_offset) = if major == 1 {
        let len = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        (len, 10 + len)
    } else if major == 2 || major == 3 {
        if bytes.len() < 12 {
            return Err(SnapshotError::InvalidFormat("Truncated NPY v2 header".into()));
        }
        let len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
        (len, 12 + len)
    } else {
        return Err(SnapshotError::InvalidFormat(format!(
            "Unsupported NPY version {major}"
        )));
    };

    if bytes.len() < data_offset {
        return Err(SnapshotError::InvalidFormat("Truncated NPY payload".into()));
    }
    let header_str = std::str::from_utf8(&bytes[data_offset - header_len..data_offset])
        .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
    let payload = &bytes[data_offset..];

    if header_str.contains("'<f4'") || header_str.contains("\"<f4\"") || header_str.contains("'f4'")
    {
        let mut out = Vec::with_capacity(payload.len() / 4);
        for c in payload.as_chunks::<4>().0 {
            out.push(f32::from_le_bytes(*c));
        }
        Ok(out)
    } else if header_str.contains("'<f8'")
        || header_str.contains("\"<f8\"")
        || header_str.contains("'f8'")
    {
        let mut out = Vec::with_capacity(payload.len() / 8);
        for c in payload.as_chunks::<8>().0 {
            let v = f64::from_le_bytes(*c);
            out.push(v as f32);
        }
        Ok(out)
    } else if header_str.contains("'<i4'") || header_str.contains("\"<i4\"") {
        let mut out = Vec::with_capacity(payload.len() / 4);
        for c in payload.as_chunks::<4>().0 {
            out.push(i32::from_le_bytes(*c) as f32);
        }
        Ok(out)
    } else {
        Err(SnapshotError::InvalidFormat(format!(
            "Unsupported NPY dtype in header: {header_str}"
        )))
    }
}

/// Deterministic fast SplitMix64 PRNG.
pub(crate) struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    pub fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        let mut z = self.state;
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    pub fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    pub fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_f64().max(1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn test_eeos_cold_phase_reconstruction() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(2_000, 42);
        let reconstructed = snap.apply_eeos_cold_phase();
        assert!(reconstructed > 100, "Expected ISM disk cells to trigger eEOS");
        for i in 0..snap.len() {
            if snap.nh_cm3[i] >= EEOS_NH_THRESHOLD_CM3 || snap.x_hi[i] >= EEOS_XHI_THRESHOLD {
                assert!(
                    snap.temp_k[i] <= EEOS_TCOLD_K + 1e-3,
                    "eEOS cell {i} should have T <= 1000 K, got {}",
                    snap.temp_k[i]
                );
            }
        }
    }

    #[test]
    fn test_cgs1_binary_roundtrip() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(512, 7);
        snap.apply_eeos_cold_phase();
        let mut buf = Vec::new();
        snap.write_cgs1(&mut buf).unwrap();
        let mut decoded = GasSnapshot::read_cgs1(Cursor::new(buf), "roundtrip".into()).unwrap();
        decoded.apply_eeos_cold_phase();
        assert_eq!(decoded.len(), snap.len());
        assert!((decoded.nh_cm3[17] - snap.nh_cm3[17]).abs() < 1e-7);
        assert!((decoded.temp_k[17] - snap.temp_k[17]).abs() < 1e-4);
    }
}
