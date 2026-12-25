//! Multi-Epoch Snapshot Time-Series, MPB Halo-Center Tracking, Bounded-RAM LRU Frame Cache,
//! Locked Global Dynamic Range & Exact Temporal Interpolation Engine (Wave 37B).
//!
//! Pure-Rust engine supporting:
//! - Ordered multi-epoch snapshot sequences from `.hdf5` cutouts, `snapdir_*` multi-file shards,
//!   `.cgs-snap`, `.npz`, or built-in deterministic 8-epoch synthetic evolving sequences
//!   (`evolving_cgm_outflow` spanning $z = 2.0 \to 0.0$ and `cluster_merger_shock` spanning
//!   $z = 1.5 \to 0.0$).
//! - Automatic chronological ordering by scale factor $a = 1 / (1 + z)$ (high-$z \to$ low-$z$)
//!   with exact Planck 2015 lookback time $t_{\rm lb}(z)$ via [`planck15_lookback_time_gyr`].
//! - Optional Main Progenitor Branch (MPB) halo-center tracking via explicit `center_kpc` or
//!   automatic densest-gas / potential-minimum re-centering per epoch.
//! - Strictly bounded-RAM LRU frame cache ([`TimeSeriesFrameCache`], default 12 frames,
//!   configurable `2..=32`) preventing unbounded memory growth while scrubbing.
//! - Locked global transfer-function dynamic range (`locked_joint_bounds`) across all epochs so
//!   brightness and colorbars never flicker during playback.
//! - Exact temporal linear interpolation (`interpolate_frames` and `interpolate_volume_cubes`)
//!   plus synchronized per-epoch astrophysical metric tracks ([`TimeSeriesMetricTrack`]).

use crate::io::multifile::{load_multifile_subvolume, FileFormat, SubvolumeFilter};
use crate::ionization::{ion_number_density, IonId};
use crate::merger_tree::{planck15_lookback_time_gyr, tng_snap_to_redshift};
use crate::projections::ProjectionCamera;
use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use crate::volume::VolumeCube;
use crate::xray::{cell_volume_kpc3, KPC_TO_CM, K_B_ERG_K, K_B_KEV_K, TSL_T_MIN_K};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// Default bounded LRU cache capacity (frames).
pub const DEFAULT_MAX_CACHED_FRAMES: usize = 12;
/// Minimum allowed LRU cache capacity.
pub const MIN_CACHED_FRAMES: usize = 2;
/// Maximum allowed LRU cache capacity.
pub const MAX_CACHED_FRAMES: usize = 32;
/// Default 2D projection grid resolution.
pub const DEFAULT_GRID_SIZE: usize = 96;

const SIGMA_T_CM2: f64 = 6.652_458_732_1e-25;
const ME_C2_ERG: f64 = 8.187_105_776_9e-7;
const KPC_TO_PC: f64 = 1000.0;
const MAX_KERNEL_RADIUS_PIX: i32 = 18;

/// Physical fields supported for multi-epoch evolution rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TimeSeriesField {
    /// Mass-weighted / projected log10(n_H / cm^-3)
    #[default]
    Nh,
    /// Mass-weighted log10(T / K)
    Temp,
    /// Mass-weighted log10(Z / Zsun)
    Z,
    /// CLOUDY O VI column / volume density log10(n_OVI / cm^-3)
    Ovi,
    /// Magnetic field magnitude log10(|B| / uG)
    Bmag,
}

impl TimeSeriesField {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '|'], "_")
            .as_str()
        {
            "nh" | "n_h" | "log_nh" | "density" => Some(Self::Nh),
            "t" | "temp" | "temperature" | "log_t" => Some(Self::Temp),
            "z" | "metallicity" | "log_z" => Some(Self::Z),
            "ovi" | "o_vi" | "o6" | "log_ovi" => Some(Self::Ovi),
            "bmag" | "b" | "bfield" | "b_mag" | "_b_" => Some(Self::Bmag),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Nh => "nh",
            Self::Temp => "temp",
            Self::Z => "z",
            Self::Ovi => "ovi",
            Self::Bmag => "bmag",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Nh => "Hydrogen Density n_H",
            Self::Temp => "Gas Temperature T",
            Self::Z => "Gas Metallicity Z",
            Self::Ovi => "O VI Ion Density",
            Self::Bmag => "Magnetic Field |B|",
        }
    }

    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Nh => "nH",
            Self::Temp => "T",
            Self::Z => "Z",
            Self::Ovi => "O VI",
            Self::Bmag => "|B|",
        }
    }

    pub const fn units(self) -> &'static str {
        match self {
            Self::Nh => "log10(cm^-3)",
            Self::Temp => "log10(K)",
            Self::Z => "log10(Zsun)",
            Self::Ovi => "log10(cm^-3)",
            Self::Bmag => "log10(uG)",
        }
    }

    /// Physical floor for log10 rendering when pixels have negligible signal.
    pub const fn floor_value(self) -> f32 {
        match self {
            Self::Nh => -6.5,
            Self::Temp => 3.5,
            Self::Z => -3.0,
            Self::Ovi => -11.5,
            Self::Bmag => -2.5,
        }
    }
}

/// Camera projection view orientation for multi-epoch movies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TimeSeriesView {
    #[default]
    Face,
    Edge,
    Xy,
}

impl TimeSeriesView {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "face" | "face_on" => Some(Self::Face),
            "edge" | "edge_on" => Some(Self::Edge),
            "xy" => Some(Self::Xy),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Face => "face",
            Self::Edge => "edge",
            Self::Xy => "xy",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Face => "Face-on",
            Self::Edge => "Edge-on",
            Self::Xy => "Box XY",
        }
    }
}

/// Built-in deterministic 8-epoch astrophysical evolution presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TimeSeriesPreset {
    /// 8-epoch Milky Way / TNG50-like evolving halo with cosmic-noon starburst,
    /// bipolar AGN/SN outflow cones, and minor satellite merger (z = 2.0 -> 0.0).
    #[default]
    EvolvingCgmOutflow,
    /// 8-epoch massive galaxy cluster major merger launching twin Mpc-scale
    /// bow shocks, ram-pressure stripped bullet core, and ICM sloshing (z = 1.5 -> 0.0).
    ClusterMergerShock,
}

impl TimeSeriesPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "evolving_cgm_outflow" | "cgm_outflow" | "cgm" | "outflow" | "demo" => {
                Some(Self::EvolvingCgmOutflow)
            }
            "cluster_merger_shock" | "cluster_merger" | "merger_shock" | "icm_merger"
            | "cluster" => Some(Self::ClusterMergerShock),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::EvolvingCgmOutflow => "evolving_cgm_outflow",
            Self::ClusterMergerShock => "cluster_merger_shock",
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::EvolvingCgmOutflow => "Demo: evolving CGM outflow (z = 2.0 -> 0.0)",
            Self::ClusterMergerShock => "Demo: cluster merger shock (z = 1.5 -> 0.0)",
        }
    }

    pub const fn default_half_extent_kpc(self) -> f64 {
        match self {
            Self::EvolvingCgmOutflow => 160.0,
            Self::ClusterMergerShock => 650.0,
        }
    }

    pub const fn scale_bar_kpc(self) -> f64 {
        match self {
            Self::EvolvingCgmOutflow => 50.0,
            Self::ClusterMergerShock => 200.0,
        }
    }
}

/// Ordered descriptor of a single snapshot epoch in a [`TimeSeriesSequence`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpochDescriptor {
    pub epoch_idx: usize,
    pub snap_num: i32,
    pub redshift: f64,
    pub scale_factor: f64,
    pub lookback_gyr: f64,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Optional explicit MPB halo center `[x, y, z]` [kpc] before re-centering.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center_kpc: Option<[f64; 3]>,
    /// Effective center subtracted during MPB re-centering `[x, y, z]` [kpc].
    pub applied_center_kpc: [f64; 3],
    pub num_cells: usize,
}

impl EpochDescriptor {
    /// Construct an epoch descriptor with exact scale factor $a = 1 / (1 + z)$ and
    /// Planck 2015 lookback time $t_{\rm lb}(z)$ in Gyr.
    pub fn new(
        epoch_idx: usize,
        snap_num: i32,
        redshift: f64,
        label: impl Into<String>,
        path: Option<String>,
        center_kpc: Option<[f64; 3]>,
        num_cells: usize,
    ) -> Self {
        let z_clean = if redshift.is_finite() {
            redshift.max(0.0)
        } else {
            0.0
        };
        let scale_factor = 1.0 / (1.0 + z_clean);
        let lookback_gyr = planck15_lookback_time_gyr(z_clean);
        Self {
            epoch_idx,
            snap_num,
            redshift: z_clean,
            scale_factor,
            lookback_gyr,
            label: label.into(),
            path,
            center_kpc,
            applied_center_kpc: center_kpc.unwrap_or([0.0, 0.0, 0.0]),
            num_cells,
        }
    }
}

/// Sort epochs chronologically by scale factor $a = 1 / (1 + z)$ (high-$z \to$ low-$z$,
/// monotonically decreasing lookback time) and re-index `epoch_idx = 0..n`.
pub fn sort_epochs_chronologically(epochs: &mut [EpochDescriptor]) {
    epochs.sort_by(|a, b| {
        a.scale_factor
            .partial_cmp(&b.scale_factor)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.snap_num.cmp(&b.snap_num))
            .then_with(|| a.label.cmp(&b.label))
    });
    for (idx, ep) in epochs.iter_mut().enumerate() {
        ep.epoch_idx = idx;
    }
}

/// Synchronized astrophysical evolution metrics at a single epoch (or interpolated cosmic time).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpochMetrics {
    pub epoch_idx: usize,
    pub snap_num: i32,
    pub redshift: f64,
    pub lookback_gyr: f64,
    pub log_mstar: f64,
    pub sfr_msun_yr: f64,
    pub central_ne_cm3: f64,
    pub t_sl_kev: f64,
    pub k0_kev_cm2: f64,
    pub log_n_ovi: f64,
    pub log_n_hi: f64,
    pub frb_dm_pc_cm3: f64,
    pub compton_y: f64,
}

/// Complete synchronized multi-epoch metric track for live sparkline readouts.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TimeSeriesMetricTrack {
    pub epochs: Vec<EpochMetrics>,
}

impl TimeSeriesMetricTrack {
    /// Smoothly interpolate all physical metrics at fractional epoch `t_float in [0, N-1]`.
    pub fn interpolate(&self, t_float: f64) -> Option<EpochMetrics> {
        let n = self.epochs.len();
        if n == 0 {
            return None;
        }
        if n == 1 {
            return Some(self.epochs[0].clone());
        }
        let max_t = (n - 1) as f64;
        let t = if t_float.is_finite() {
            t_float.clamp(0.0, max_t)
        } else {
            0.0
        };
        let lo = (t.floor() as usize).min(n - 1);
        let hi = (lo + 1).min(n - 1);
        let alpha = (t - lo as f64).clamp(0.0, 1.0);
        let a = &self.epochs[lo];
        let b = &self.epochs[hi];
        let lerp = |x: f64, y: f64| (1.0 - alpha) * x + alpha * y;
        let z_interp = lerp(a.redshift, b.redshift);
        Some(EpochMetrics {
            epoch_idx: t.round() as usize,
            snap_num: lerp(a.snap_num as f64, b.snap_num as f64).round() as i32,
            redshift: z_interp,
            lookback_gyr: lerp(a.lookback_gyr, b.lookback_gyr),
            log_mstar: lerp(a.log_mstar, b.log_mstar),
            sfr_msun_yr: lerp(a.sfr_msun_yr, b.sfr_msun_yr),
            central_ne_cm3: lerp(a.central_ne_cm3, b.central_ne_cm3),
            t_sl_kev: lerp(a.t_sl_kev, b.t_sl_kev),
            k0_kev_cm2: lerp(a.k0_kev_cm2, b.k0_kev_cm2),
            log_n_ovi: lerp(a.log_n_ovi, b.log_n_ovi),
            log_n_hi: lerp(a.log_n_hi, b.log_n_hi),
            frb_dm_pc_cm3: lerp(a.frb_dm_pc_cm3, b.frb_dm_pc_cm3),
            compton_y: lerp(a.compton_y, b.compton_y),
        })
    }
}

/// Ordered multi-epoch sequence metadata & synchronized metric track.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeSeriesSequence {
    pub sequence_id: String,
    pub title: String,
    pub source_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub demo_preset: Option<String>,
    pub grid_size: usize,
    pub half_extent_kpc: f64,
    pub scale_bar_kpc: f64,
    pub recenter_mpb: bool,
    pub epochs: Vec<EpochDescriptor>,
    pub metric_track: TimeSeriesMetricTrack,
}

/// Cache key identifying a single rendered integer epoch frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FrameCacheKey {
    pub epoch_idx: usize,
    pub field: TimeSeriesField,
    pub view: TimeSeriesView,
    pub grid_size: usize,
}

/// Cached 2D rendered projection + optional midplane slice for one epoch.
#[derive(Debug, Clone)]
pub struct CachedEpochFrame {
    pub projection: Vec<f32>,
    pub slice: Vec<f32>,
}

/// Strictly bounded-RAM LRU frame cache (`max_cached_frames` in `2..=32`, default `12`).
///
/// Guarantees `self.len() <= self.max_cached_frames()` at all times under arbitrary scrubbing.
#[derive(Debug, Clone)]
pub struct TimeSeriesFrameCache {
    max_cached_frames: usize,
    clock: u64,
    entries: HashMap<FrameCacheKey, (CachedEpochFrame, u64)>,
    hits: u64,
    misses: u64,
    evictions: u64,
}

impl TimeSeriesFrameCache {
    pub fn new(max_cached_frames: usize) -> Self {
        let cap = max_cached_frames.clamp(MIN_CACHED_FRAMES, MAX_CACHED_FRAMES);
        Self {
            max_cached_frames: cap,
            clock: 0,
            entries: HashMap::with_capacity(cap + 1),
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[inline]
    pub fn max_cached_frames(&self) -> usize {
        self.max_cached_frames
    }

    #[inline]
    pub fn hits(&self) -> u64 {
        self.hits
    }

    #[inline]
    pub fn misses(&self) -> u64 {
        self.misses
    }

    #[inline]
    pub fn evictions(&self) -> u64 {
        self.evictions
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.clock = 0;
    }

    /// Look up a cached frame and refresh its LRU recency stamp.
    pub fn get(&mut self, key: &FrameCacheKey) -> Option<&CachedEpochFrame> {
        if let Some(entry) = self.entries.get_mut(key) {
            self.clock = self.clock.wrapping_add(1);
            entry.1 = self.clock;
            self.hits += 1;
            Some(&entry.0)
        } else {
            self.misses += 1;
            None
        }
    }

    /// Insert a rendered epoch frame, strictly evicting the least-recently-used entry
    /// whenever the cache is at capacity (`len == max_cached_frames`).
    pub fn insert(&mut self, key: FrameCacheKey, frame: CachedEpochFrame) {
        if !self.entries.contains_key(&key) && self.entries.len() >= self.max_cached_frames {
            if let Some(lru_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, ts))| *ts)
                .map(|(k, _)| *k)
            {
                self.entries.remove(&lru_key);
                self.evictions += 1;
            }
        }
        self.clock = self.clock.wrapping_add(1);
        self.entries.insert(key, (frame, self.clock));
        debug_assert!(self.entries.len() <= self.max_cached_frames);
    }
}

/// Exact temporal linear interpolation between two equal-length 2D projections or 3D volumes:
/// `v[i] = (1.0 - alpha) * a[i] + alpha * b[i]` for `alpha in [0.0, 1.0]`.
///
/// Exact boundary guarantees:
/// - `alpha <= 0.0` returns an exact copy of `a`.
/// - `alpha >= 1.0` returns an exact copy of `b`.
/// - `alpha = 0.5` returns the exact midpoint `0.5 * (a[i] + b[i])`.
pub fn interpolate_frames(a: &[f32], b: &[f32], alpha: f64) -> Vec<f32> {
    let n = a.len().min(b.len());
    if n == 0 {
        return Vec::new();
    }
    let a_clamped = if alpha.is_finite() {
        alpha.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if a_clamped <= 0.0 {
        return a[..n].to_vec();
    }
    if a_clamped >= 1.0 {
        return b[..n].to_vec();
    }
    let w0 = 1.0 - a_clamped;
    let w1 = a_clamped;
    let mut out = Vec::with_capacity(n);
    for (&va, &vb) in a[..n].iter().zip(&b[..n]) {
        let val = match (va.is_finite(), vb.is_finite()) {
            (true, true) => (w0 * (va as f64) + w1 * (vb as f64)) as f32,
            (true, false) => va,
            (false, true) => vb,
            (false, false) => f32::NAN,
        };
        out.push(val);
    }
    out
}

/// Exact temporal linear interpolation between two aligned 3D [`VolumeCube`] volumes.
pub fn interpolate_volume_cubes(a: &VolumeCube, b: &VolumeCube, alpha: f64) -> VolumeCube {
    let n = a.data.len().min(b.data.len());
    let a_clamped = if alpha.is_finite() {
        alpha.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut data = Vec::with_capacity(n);
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;
    if a_clamped <= 0.0 {
        for &v in &a.data[..n] {
            if v.is_finite() {
                if v < min_val {
                    min_val = v;
                }
                if v > max_val {
                    max_val = v;
                }
            }
            data.push(v);
        }
    } else if a_clamped >= 1.0 {
        for &v in &b.data[..n] {
            if v.is_finite() {
                if v < min_val {
                    min_val = v;
                }
                if v > max_val {
                    max_val = v;
                }
            }
            data.push(v);
        }
    } else {
        let w0 = 1.0 - a_clamped;
        let w1 = a_clamped;
        for (&va, &vb) in a.data[..n].iter().zip(&b.data[..n]) {
            let val = match (va.is_finite(), vb.is_finite()) {
                (true, true) => (w0 * (va as f64) + w1 * (vb as f64)) as f32,
                (true, false) => va,
                (false, true) => vb,
                (false, false) => f32::NAN,
            };
            if val.is_finite() {
                if val < min_val {
                    min_val = val;
                }
                if val > max_val {
                    max_val = val;
                }
            }
            data.push(val);
        }
    }
    if !min_val.is_finite() || !max_val.is_finite() {
        min_val = 0.0;
        max_val = 0.0;
    }
    let lerp = |x: f64, y: f64| (1.0 - a_clamped) * x + a_clamped * y;
    VolumeCube {
        resolution: a.resolution,
        center_kpc: [
            lerp(a.center_kpc[0], b.center_kpc[0]),
            lerp(a.center_kpc[1], b.center_kpc[1]),
            lerp(a.center_kpc[2], b.center_kpc[2]),
        ],
        half_width_kpc: lerp(a.half_width_kpc, b.half_width_kpc),
        field: a.field,
        units: a.units.clone(),
        min_val,
        max_val,
        active_cells_used: a.active_cells_used.max(b.active_cells_used),
        elapsed_ms: 0.0,
        uvb_warning: a.uvb_warning.clone().or_else(|| b.uvb_warning.clone()),
        data,
    }
}

/// MPB Halo-Center Tracking: re-center a `GasSnapshot` at `[0, 0, 0]` using either an explicit
/// `center_override` or automatic densest-gas / potential-minimum core centroiding.
/// Returns the subtracted `[cx, cy, cz]` center in kpc.
pub fn recenter_snapshot(snapshot: &mut GasSnapshot, center_override: Option<[f64; 3]>) -> [f64; 3] {
    if snapshot.is_empty() {
        return [0.0, 0.0, 0.0];
    }
    let center = if let Some(c) = center_override.filter(|c| c.iter().all(|v| v.is_finite())) {
        c
    } else {
        // Locate densest-gas peak cell, then refine via density-mass weighted centroid within 25 kpc.
        let mut peak_idx = 0usize;
        let mut peak_score = -1.0f64;
        for i in 0..snapshot.len() {
            let nh = snapshot.nh_cm3[i] as f64;
            let mass = (snapshot.mass_msun[i] as f64).max(1.0);
            if nh.is_finite() && nh > 0.0 {
                let score = nh * mass.sqrt();
                if score > peak_score {
                    peak_score = score;
                    peak_idx = i;
                }
            }
        }
        let px = snapshot.x_kpc[peak_idx] as f64;
        let py = snapshot.y_kpc[peak_idx] as f64;
        let pz = snapshot.z_kpc[peak_idx] as f64;
        let refine_r2 = (snapshot.meta.rvir_kpc * 0.12).clamp(12.0, 60.0).powi(2);

        let mut wx = 0.0f64;
        let mut wy = 0.0f64;
        let mut wz = 0.0f64;
        let mut wsum = 0.0f64;
        for i in 0..snapshot.len() {
            let dx = snapshot.x_kpc[i] as f64 - px;
            let dy = snapshot.y_kpc[i] as f64 - py;
            let dz = snapshot.z_kpc[i] as f64 - pz;
            if dx * dx + dy * dy + dz * dz <= refine_r2 {
                let w = (snapshot.nh_cm3[i] as f64).max(0.0)
                    * (snapshot.mass_msun[i] as f64).max(1.0);
                if w.is_finite() && w > 0.0 {
                    wx += (snapshot.x_kpc[i] as f64) * w;
                    wy += (snapshot.y_kpc[i] as f64) * w;
                    wz += (snapshot.z_kpc[i] as f64) * w;
                    wsum += w;
                }
            }
        }
        if wsum > 0.0 {
            [wx / wsum, wy / wsum, wz / wsum]
        } else {
            [px, py, pz]
        }
    };

    let (cx, cy, cz) = (center[0] as f32, center[1] as f32, center[2] as f32);
    for i in 0..snapshot.len() {
        snapshot.x_kpc[i] -= cx;
        snapshot.y_kpc[i] -= cy;
        snapshot.z_kpc[i] -= cz;
    }
    if let Some(stars) = &mut snapshot.stars {
        for i in 0..stars.len() {
            stars.x_kpc[i] -= cx;
            stars.y_kpc[i] -= cy;
            stars.z_kpc[i] -= cz;
        }
    }
    if let Some(bhs) = &mut snapshot.black_holes {
        for i in 0..bhs.len() {
            bhs.x_kpc[i] -= cx;
            bhs.y_kpc[i] -= cy;
            bhs.z_kpc[i] -= cz;
        }
    }
    snapshot.meta.center_kpc = [0.0, 0.0, 0.0];
    center
}

/// Compute locked global dynamic range `[lo, hi]` across a slice of epoch frames using robust
/// percentiles (`p2`, `p99.5`) so brightness and colorbars never flicker across cosmic time.
pub fn compute_locked_global_bounds(frames: &[&[f32]], floor_val: f32) -> [f32; 2] {
    let mut vals: Vec<f32> = Vec::new();
    for frame in frames {
        for &v in *frame {
            if v.is_finite() && v > floor_val + 0.02 {
                vals.push(v);
            }
        }
    }
    if vals.len() < 16 {
        vals.clear();
        for frame in frames {
            for &v in *frame {
                if v.is_finite() {
                    vals.push(v);
                }
            }
        }
    }
    if vals.is_empty() {
        return [floor_val, floor_val + 1.0];
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let n = vals.len();
    let idx_lo = ((0.015 * (n - 1) as f64).round() as usize).min(n - 1);
    let idx_hi = ((0.996 * (n - 1) as f64).round() as usize).min(n - 1);
    let lo = vals[idx_lo];
    let hi = vals[idx_hi];
    if (hi - lo).abs() < 1e-4 {
        [lo - 0.5, hi + 0.5]
    } else {
        [lo, hi]
    }
}

// ================================================================================================
// Deterministic SplitMix64 RNG & Synthetic 8-Epoch Astrophysical Evolution Sequences
// ================================================================================================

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
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
    }
}

/// Canonical 8-epoch TNG SnapNums & redshifts for `evolving_cgm_outflow` ($z = 2.00 \to 0.00$).
pub const CGM_OUTFLOW_SNAPS: [(i32, f64); 8] = [
    (33, 2.0020),
    (40, 1.4955),
    (50, 0.9973),
    (59, 0.7001),
    (67, 0.5030),
    (78, 0.2977),
    (88, 0.1419),
    (99, 0.0000),
];

/// Canonical 8-epoch TNG SnapNums & redshifts for `cluster_merger_shock` ($z = 1.50 \to 0.00$).
pub const CLUSTER_MERGER_SNAPS: [(i32, f64); 8] = [
    (40, 1.4955),
    (48, 1.0745),
    (56, 0.7911),
    (65, 0.5464),
    (74, 0.3607),
    (82, 0.2260),
    (91, 0.0994),
    (99, 0.0000),
];

/// Build a single deterministic synthetic epoch `GasSnapshot` for one of the built-in 8-epoch
/// evolution presets. Includes realistic 3D gas structure, cosmic-time evolution, MPB drift
/// (corrected by `recenter_snapshot`), B-fields, `ne_cm3`, and `sfr_msun_yr`.
pub fn build_synthetic_epoch_snapshot(
    preset: TimeSeriesPreset,
    epoch_idx: usize,
) -> (GasSnapshot, EpochMetrics) {
    match preset {
        TimeSeriesPreset::EvolvingCgmOutflow => build_cgm_outflow_epoch(epoch_idx.min(7)),
        TimeSeriesPreset::ClusterMergerShock => build_cluster_merger_epoch(epoch_idx.min(7)),
    }
}

fn build_cgm_outflow_epoch(idx: usize) -> (GasSnapshot, EpochMetrics) {
    let (snap_num, redshift) = CGM_OUTFLOW_SNAPS[idx];
    let lookback_gyr = planck15_lookback_time_gyr(redshift);
    // Normalized cosmic progress u in [0, 1] from z=2.0 -> z=0.0
    let u = idx as f64 / 7.0;

    let n_disk = 2600usize;
    let n_outflow = 2000usize;
    let n_filaments = 1400usize;
    let n_halo = 2200usize;
    let n_sat = 700usize;
    let total = n_disk + n_outflow + n_filaments + n_halo + n_sat;

    let mut x_kpc = Vec::with_capacity(total);
    let mut y_kpc = Vec::with_capacity(total);
    let mut z_kpc = Vec::with_capacity(total);
    let mut vx_kms = Vec::with_capacity(total);
    let mut vy_kms = Vec::with_capacity(total);
    let mut vz_kms = Vec::with_capacity(total);
    let mut nh_cm3 = Vec::with_capacity(total);
    let mut temp_k = Vec::with_capacity(total);
    let mut metallicity_zsun = Vec::with_capacity(total);
    let mut hsml_kpc = Vec::with_capacity(total);
    let mut mass_msun = Vec::with_capacity(total);
    let mut x_hi = Vec::with_capacity(total);
    let mut bx_ug = Vec::with_capacity(total);
    let mut by_ug = Vec::with_capacity(total);
    let mut bz_ug = Vec::with_capacity(total);
    let mut ne_cm3 = Vec::with_capacity(total);
    let mut sfr_msun_yr = Vec::with_capacity(total);

    // Deterministic per-epoch RNG (shares coherent pattern phase rotated smoothly with u)
    let mut rng = SplitMix64::new(0x37B0_1000 + (idx as u64) * 7919);

    // Physical evolution curves for a Milky Way / TNG50-1 star-forming halo with cosmic-noon AGN/SN wind
    let disk_scale_kpc = 5.5 + 14.5 * u;
    let disk_thick_kpc = 3.2 - 1.5 * u;
    let spiral_phase = 1.6 * u * std::f64::consts::TAU;
    // Outflow peaks strongly around cosmic noon (u ~ 0.35 - 0.65, z ~ 1.0 - 0.5)
    let outflow_strength = (-((u - 0.48) / 0.28).powi(2)).exp();
    let outflow_reach_kpc = 32.0 + 115.0 * (u.powf(0.85));
    let halo_z_enrichment = 0.08 + 0.65 * u.powf(0.9);
    // Satellite orbits in from (110, 45, 18) kpc and merges around u ~ 0.55 - 0.72
    let sat_orbit_r = (112.0 * (1.0 - 1.25 * u).max(0.06)).max(7.0);
    let sat_angle = 0.4 + 2.8 * u;
    let sat_cx = sat_orbit_r * sat_angle.cos();
    let sat_cy = sat_orbit_r * sat_angle.sin();
    let sat_cz = 18.0 * (1.0 - u) * (sat_angle * 1.3).sin();
    let sat_compact = (1.0 - 0.55 * u).max(0.28);

    // Simulate realistic MPB halo drift across the box (re-centering locks it cleanly back to origin!)
    let mpb_drift = [14.0 * u - 5.0, -9.5 * u + 3.0, 6.2 * (u * 2.1).sin()];

    // 1. Evolving star-forming spiral disk
    for _ in 0..n_disk {
        let r_exp = -disk_scale_kpc * rng.next_f64().clamp(1e-4, 0.9999).ln();
        let r = r_exp.min(58.0);
        let arm_idx = if rng.next_f64() < 0.5 { 0.0 } else { std::f64::consts::PI };
        let arm_theta = spiral_phase + arm_idx + 2.15 * (r / disk_scale_kpc.max(1.0) + 0.35).ln();
        let theta_scatter = (0.34 - 0.14 * u) * rng.next_normal();
        let phi = arm_theta + theta_scatter;
        let z_pos = disk_thick_kpc * rng.next_normal() * (0.6 + 0.4 * (r / 30.0));
        let x = r * phi.cos() + mpb_drift[0];
        let y = r * phi.sin() + mpb_drift[1];
        let z = z_pos + mpb_drift[2];

        let arm_boost = 1.0 + (0.6 + 0.9 * u) * (2.0 * (phi - arm_theta)).cos().max(0.0);
        let nh = (2.8 * (-r / (disk_scale_kpc * 0.9)).exp() * arm_boost * (0.75 + 0.5 * rng.next_f64()))
            .clamp(1e-3, 18.0);
        let temp = (1.2e3 + 7.5e3 * (1.0 - (-r / 20.0).exp()) * (0.7 + 0.6 * rng.next_f64()))
            .clamp(800.0, 3.5e4);
        let met = ((0.55 + 1.35 * u) * (-r / 32.0).exp() * (0.8 + 0.4 * rng.next_f64()))
            .clamp(0.08, 3.2);
        let v_rot = 165.0 + 55.0 * u;
        let b_mag = (4.0 + 10.0 * (nh / 2.0).powf(0.45)) * (0.8 + 0.4 * rng.next_f64());
        let cell_sfr = if nh > 0.15 {
            (0.008 + 0.025 * outflow_strength) * (nh / 1.5).powf(1.2)
        } else {
            0.0
        };
        let xhi = (0.65 * (nh / (nh + 0.06))).clamp(0.02, 0.92);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-v_rot * phi.sin()) as f32);
        vy_kms.push((v_rot * phi.cos()) as f32);
        vz_kms.push((18.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push((2.4 + 0.14 * r) as f32);
        mass_msun.push((2.5e6 * (0.7 + 0.6 * u)) as f32);
        x_hi.push(xhi as f32);
        bx_ug.push((-b_mag * phi.sin()) as f32);
        by_ug.push((b_mag * phi.cos()) as f32);
        bz_ug.push((0.25 * b_mag * rng.next_normal()) as f32);
        ne_cm3.push((nh * (1.0 - xhi) * 1.16) as f32);
        sfr_msun_yr.push(cell_sfr as f32);
    }

    // 2. Expanding bipolar AGN / starburst outflow cones along +-z
    let cone_half_angle = 0.48 + 0.22 * u; // radians (~28 to 40 deg)
    for _ in 0..n_outflow {
        let sign_z = if rng.next_f64() < 0.5 { 1.0 } else { -1.0 };
        // Expanding shell front + filled wind interior
        let frac = if rng.next_f64() < 0.38 {
            (0.76 + 0.24 * rng.next_f64()).clamp(0.1, 1.0)
        } else {
            rng.next_f64().powf(0.65)
        };
        let dist = 6.0 + frac * outflow_reach_kpc;
        let theta = cone_half_angle * rng.next_f64().sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let r_cyl = dist * theta.sin();
        let z_loc = sign_z * dist * theta.cos();
        let x = r_cyl * phi.cos() + mpb_drift[0];
        let y = r_cyl * phi.sin() + mpb_drift[1];
        let z = z_loc + mpb_drift[2];

        let shell_boost = if frac > 0.78 { 2.4 } else { 1.0 };
        let nh = (2.8e-3 * (0.35 + 1.45 * outflow_strength) * shell_boost / (1.0 + (dist / 36.0).powi(2)))
            .clamp(3e-5, 0.35);
        // Warm-hot O VI-bearing shell interfaces (3e5 K) + hot wind core (2e6 - 8e6 K)
        let is_interface = theta > cone_half_angle * 0.72 || frac > 0.80;
        let temp = if is_interface {
            (2.8e5 * (0.65 + 0.9 * rng.next_f64())).clamp(1.2e5, 8.5e5)
        } else {
            ((1.8e6 + 6.5e6 * outflow_strength) * (0.7 + 0.6 * rng.next_f64())).clamp(4e5, 1.8e7)
        };
        let met = ((0.45 + 1.15 * outflow_strength + 0.35 * u) * (0.7 + 0.6 * rng.next_f64()))
            .clamp(0.12, 2.8);
        let v_out = 280.0 + 480.0 * outflow_strength;
        let b_mag = (0.8 + 4.2 * outflow_strength) * shell_boost / (1.0 + dist / 65.0);
        let xhi = if is_interface { 1.5e-3 } else { 1e-5 };

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((v_out * theta.sin() * phi.cos()) as f32);
        vy_kms.push((v_out * theta.sin() * phi.sin()) as f32);
        vz_kms.push((sign_z * v_out * theta.cos()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push((5.5 + 0.12 * dist) as f32);
        mass_msun.push((1.8e6 * (0.6 + 0.9 * outflow_strength)) as f32);
        x_hi.push(xhi as f32);
        bx_ug.push((b_mag * theta.sin() * phi.cos()) as f32);
        by_ug.push((b_mag * theta.sin() * phi.sin()) as f32);
        bz_ug.push((sign_z * b_mag * theta.cos()) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    // 3. High-z cold accretion filaments (strong at z=2, fading smoothly as halo virializes)
    let fil_strength = (1.0 - 0.72 * u).max(0.18);
    let fil_angles = [0.45 + 0.15 * u, 2.55 + 0.12 * u, 4.70 + 0.18 * u];
    for i in 0..n_filaments {
        let base_phi = fil_angles[i % 3];
        let s = 18.0 + 135.0 * rng.next_f64();
        let spread = (5.5 + 0.08 * s) * rng.next_normal();
        let z_loc = (10.0 * (i as f64 % 3.0 - 1.0)) + 8.0 * rng.next_normal();
        let bend = 0.25 * (s / 80.0).sin();
        let phi = base_phi + bend;
        let x = s * phi.cos() - spread * phi.sin() + mpb_drift[0];
        let y = s * phi.sin() + spread * phi.cos() + mpb_drift[1];
        let z = z_loc + mpb_drift[2];

        let nh = (2.6e-2 * fil_strength / (1.0 + (s / 48.0).powf(1.6))).clamp(8e-5, 0.25);
        let temp = (2.8e4 + 1.4e5 * u + 4.5e4 * rng.next_f64()).clamp(1.2e4, 4.5e5);
        let met = (0.04 + 0.18 * u) * (0.7 + 0.6 * rng.next_f64());
        let b_mag = (0.25 + 0.8 * fil_strength) / (1.0 + s / 70.0);
        let xhi = (0.18 * fil_strength / (1.0 + s / 55.0)).clamp(5e-4, 0.45);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-140.0 * phi.cos()) as f32);
        vy_kms.push((-140.0 * phi.sin()) as f32);
        vz_kms.push((-20.0 * z_loc.signum()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push((7.5 + 0.09 * s) as f32);
        mass_msun.push((2.2e6 * fil_strength) as f32);
        x_hi.push(xhi as f32);
        bx_ug.push((b_mag * phi.cos()) as f32);
        by_ug.push((b_mag * phi.sin()) as f32);
        bz_ug.push((0.2 * b_mag) as f32);
        ne_cm3.push((nh * (1.0 - xhi) * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    // 4. Virializing spherical CGM halo (heats and enriches from z=2 -> z=0)
    for _ in 0..n_halo {
        let r = 14.0 + 150.0 * rng.next_f64().powf(0.75);
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let x = r * sin_t * phi.cos() + mpb_drift[0];
        let y = r * sin_t * phi.sin() + mpb_drift[1];
        let z = r * cos_t + mpb_drift[2];

        let nh = (2.2e-3 * (0.75 + 0.45 * (1.0 - u)) / (1.0 + (r / 42.0).powi(2)))
            .clamp(1.2e-5, 0.04);
        let t_vir = 5.5e5 + 1.8e6 * u;
        let temp = (t_vir * (0.65 + 0.7 * rng.next_f64()) / (1.0 + r / 240.0)).clamp(1.5e5, 8e6);
        let met = (halo_z_enrichment * (0.65 + 0.7 * rng.next_f64()) / (1.0 + r / 110.0))
            .clamp(0.02, 1.4);
        let b_mag = (0.18 + 0.55 * u) / (1.0 + r / 65.0);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((65.0 * rng.next_normal()) as f32);
        vy_kms.push((65.0 * rng.next_normal()) as f32);
        vz_kms.push((65.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push((11.0 + 0.14 * r) as f32);
        mass_msun.push(3.5e6);
        x_hi.push(1.5e-5);
        bx_ug.push((b_mag * rng.next_normal()) as f32);
        by_ug.push((b_mag * rng.next_normal()) as f32);
        bz_ug.push((b_mag * rng.next_normal()) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    // 5. Infalling minor satellite galaxy + tidal stream
    for i in 0..n_sat {
        let is_tail = i >= n_sat / 2;
        let (dx, dy, dz) = if is_tail {
            let tail_s = rng.next_f64() * (28.0 + 48.0 * u);
            let trail_ang = sat_angle - 0.55 * (tail_s / 35.0);
            let rx = sat_orbit_r * trail_ang.cos() - sat_cx + 4.5 * rng.next_normal();
            let ry = sat_orbit_r * trail_ang.sin() - sat_cy + 4.5 * rng.next_normal();
            let rz = 4.0 * rng.next_normal();
            (rx, ry, rz)
        } else {
            let sr = (8.5 * sat_compact) * rng.next_f64().powf(0.6);
            let a1 = rng.next_f64() * std::f64::consts::TAU;
            let c1 = 2.0 * rng.next_f64() - 1.0;
            let s1 = (1.0 - c1 * c1).max(0.0).sqrt();
            (sr * s1 * a1.cos(), sr * s1 * a1.sin(), sr * c1)
        };
        let x = sat_cx + dx + mpb_drift[0];
        let y = sat_cy + dy + mpb_drift[1];
        let z = sat_cz + dz + mpb_drift[2];
        let nh = if is_tail {
            (0.012 * (0.4 + 0.8 * rng.next_f64())).clamp(5e-4, 0.08)
        } else {
            (0.45 * sat_compact * (0.5 + 0.9 * rng.next_f64())).clamp(5e-3, 1.8)
        };
        let temp = if is_tail { 1.8e5 } else { 8.5e3 };
        let met = 0.42 + 0.55 * u;
        let b_mag = if is_tail { 0.9 } else { 3.6 };
        let xhi = if is_tail { 0.04 } else { 0.55 };

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-190.0 * sat_angle.sin()) as f32);
        vy_kms.push((190.0 * sat_angle.cos()) as f32);
        vz_kms.push(-35.0_f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(if is_tail { 6.5 } else { 3.4 });
        mass_msun.push(1.4e6);
        x_hi.push(xhi as f32);
        bx_ug.push((b_mag * 0.7) as f32);
        by_ug.push((b_mag * 0.6) as f32);
        bz_ug.push((b_mag * 0.3) as f32);
        ne_cm3.push((nh * (1.0 - xhi) * 1.16) as f32);
        sfr_msun_yr.push(if is_tail { 0.0 } else { 0.004 });
    }

    let snap = GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: format!("Evolving CGM Outflow (Snap {snap_num}, z={redshift:.2})"),
            format: SimFormat::Synthetic,
            num_cells: total,
            redshift,
            box_size_kpc: 360.0,
            center_kpc: mpb_drift,
            rvir_kpc: 110.0 + 115.0 * u,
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
            sf_gas: Some(crate::snapshot::SfGasRecord::as_given("synthetic epochs are used as made")),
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
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr,
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    };

    // Physically calibrated synchronized evolution metrics for this epoch
    let log_mstar = 9.88 + 0.88 * u.powf(0.75);
    let sfr_msun_yr_tot = (2.6 + 29.5 * outflow_strength + 6.5 * (1.0 - u)).max(1.8);
    let central_ne_cm3 = 0.048 * (0.75 + 0.95 * outflow_strength) * (1.0 - 0.35 * u);
    let t_sl_kev = 0.18 + 0.34 * outflow_strength + 0.14 * u;
    let central_ne_cbrt = central_ne_cm3.max(1e-5).cbrt();
    let k0_kev_cm2 = t_sl_kev / (central_ne_cbrt * central_ne_cbrt);
    let log_n_ovi = 14.08 + 0.62 * outflow_strength + 0.18 * u;
    let log_n_hi = 17.85 - 1.35 * u + 0.25 * outflow_strength;
    let frb_dm_pc_cm3 = 52.0 + 48.0 * outflow_strength + 22.0 * (1.0 - u);
    let compton_y = (1.6e-7 + 6.4e-7 * outflow_strength + 2.1e-7 * u).max(1e-8);

    let metrics = EpochMetrics {
        epoch_idx: idx,
        snap_num,
        redshift,
        lookback_gyr,
        log_mstar,
        sfr_msun_yr: sfr_msun_yr_tot,
        central_ne_cm3,
        t_sl_kev,
        k0_kev_cm2,
        log_n_ovi,
        log_n_hi,
        frb_dm_pc_cm3,
        compton_y,
    };
    (snap, metrics)
}

fn build_cluster_merger_epoch(idx: usize) -> (GasSnapshot, EpochMetrics) {
    let (snap_num, redshift) = CLUSTER_MERGER_SNAPS[idx];
    let lookback_gyr = planck15_lookback_time_gyr(redshift);
    let u = idx as f64 / 7.0;

    let n_main = 3400usize;
    let n_bullet = 1800usize;
    let n_shocks = 2200usize;
    let n_slosh = 1200usize;
    let total = n_main + n_bullet + n_shocks + n_slosh;

    let mut x_kpc = Vec::with_capacity(total);
    let mut y_kpc = Vec::with_capacity(total);
    let mut z_kpc = Vec::with_capacity(total);
    let mut vx_kms = Vec::with_capacity(total);
    let mut vy_kms = Vec::with_capacity(total);
    let mut vz_kms = Vec::with_capacity(total);
    let mut nh_cm3 = Vec::with_capacity(total);
    let mut temp_k = Vec::with_capacity(total);
    let mut metallicity_zsun = Vec::with_capacity(total);
    let mut hsml_kpc = Vec::with_capacity(total);
    let mut mass_msun = Vec::with_capacity(total);
    let mut x_hi = Vec::with_capacity(total);
    let mut bx_ug = Vec::with_capacity(total);
    let mut by_ug = Vec::with_capacity(total);
    let mut bz_ug = Vec::with_capacity(total);
    let mut ne_cm3 = Vec::with_capacity(total);
    let mut sfr_msun_yr = Vec::with_capacity(total);

    let mut rng = SplitMix64::new(0x37B0_9000 + (idx as u64) * 104_729);

    // Core passage at u = 0.44 (z ~ 0.55 -> 0.36)
    let pass = u - 0.44;
    let merger_activity = (-(pass / 0.24).powi(2)).exp();
    // Subcluster approaches from +390 kpc, passes through core along -x to -310 kpc, then turns back
    let bullet_x = if u < 0.78 {
        390.0 * (0.44 - u) / 0.44
    } else {
        -300.0 + 180.0 * ((u - 0.78) / 0.22)
    };
    let bullet_y = 45.0 * (u * std::f64::consts::PI).sin();
    let main_x = -0.25 * bullet_x;
    let main_y = -0.25 * bullet_y;
    let shock_radius = if u < 0.30 {
        80.0 + 60.0 * (u / 0.30)
    } else {
        110.0 + 480.0 * ((u - 0.30) / 0.70).powf(0.85)
    };
    let mpb_drift = [25.0 * (u - 0.5), -18.0 * u, 12.0 * (u * 1.7).sin()];

    // 1. Main massive cool-core cluster ICM
    for _ in 0..n_main {
        let r = 18.0 + 560.0 * rng.next_f64().powf(0.82);
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let x = main_x + r * sin_t * phi.cos() + mpb_drift[0];
        let y = main_y + r * sin_t * phi.sin() + mpb_drift[1];
        let z = r * cos_t + mpb_drift[2];

        // Beta-model ICM profile; core slightly disrupted during passage
        let core_disrupt = 1.0 - 0.42 * merger_activity;
        let nh = (0.045 * core_disrupt / (1.0 + (r / 85.0).powi(2)).powf(0.95))
            .clamp(3e-5, 0.08);
        let t_cool_dip = 1.0 - 0.45 * core_disrupt * (-r / 70.0).exp();
        let temp = ((4.8e7 + 2.8e7 * merger_activity) * t_cool_dip * (0.85 + 0.3 * rng.next_f64()))
            .clamp(1.2e7, 1.6e8);
        let met = (0.28 + 0.52 * (-r / 120.0).exp()).clamp(0.15, 1.1);
        let b_mag = (1.2 + 5.8 * (-r / 140.0).exp()) * (1.0 + 0.6 * merger_activity);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((180.0 * rng.next_normal()) as f32);
        vy_kms.push((180.0 * rng.next_normal()) as f32);
        vz_kms.push((180.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push((18.0 + 0.12 * r) as f32);
        mass_msun.push(1.6e8);
        x_hi.push(1e-7);
        bx_ug.push((b_mag * rng.next_normal()) as f32);
        by_ug.push((b_mag * rng.next_normal()) as f32);
        bz_ug.push((b_mag * rng.next_normal()) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(if r < 25.0 { 0.015 * core_disrupt } else { 0.0 } as f32);
    }

    // 2. Infalling subcluster bullet + ram-pressure stripped tail
    for i in 0..n_bullet {
        let is_tail = i >= n_bullet / 2 && u >= 0.25;
        let (dx, dy, dz) = if is_tail {
            let tail_len = 50.0 + 260.0 * rng.next_f64() * u;
            let spread = (24.0 + 0.14 * tail_len) * rng.next_normal();
            (tail_len, spread, 28.0 * rng.next_normal())
        } else {
            let sr = 12.0 + 135.0 * rng.next_f64().powf(0.7);
            let cos_t = 2.0 * rng.next_f64() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
            let phi = rng.next_f64() * std::f64::consts::TAU;
            (sr * sin_t * phi.cos(), sr * sin_t * phi.sin(), sr * cos_t)
        };
        let x = bullet_x + dx + mpb_drift[0];
        let y = bullet_y + dy + mpb_drift[1];
        let z = dz + mpb_drift[2];
        let r_b = (dx * dx + dy * dy + dz * dz).sqrt();

        let nh = if is_tail {
            (0.008 / (1.0 + r_b / 120.0)).clamp(2e-4, 0.018)
        } else {
            (0.038 / (1.0 + (r_b / 48.0).powi(2))).clamp(5e-4, 0.055)
        };
        let temp = if is_tail {
            (3.2e7 + 2.5e7 * merger_activity) * (0.8 + 0.4 * rng.next_f64())
        } else {
            (2.4e7 + 1.5e7 * (r_b / 90.0).min(1.0)) * (0.85 + 0.3 * rng.next_f64())
        };
        let met = if is_tail { 0.48 } else { 0.72 };
        let b_mag = if is_tail { 3.5 } else { 6.2 };

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-1650.0 * (0.4 + 0.6 * merger_activity)) as f32);
        vy_kms.push((120.0 * rng.next_normal()) as f32);
        vz_kms.push((120.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(if is_tail { 22.0 } else { 15.0 });
        mass_msun.push(1.1e8);
        x_hi.push(1e-7);
        bx_ug.push((b_mag * 0.85) as f32);
        by_ug.push((b_mag * 0.35 * rng.next_normal()) as f32);
        bz_ug.push((b_mag * 0.35 * rng.next_normal()) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    // 3. Twin expanding Mpc-scale merger bow shocks (Mach ~ 2.8-4.5)
    for _ in 0..n_shocks {
        let side = if rng.next_f64() < 0.58 { -1.0 } else { 1.0 };
        let arc_ang = (rng.next_f64() - 0.5) * 1.65;
        let thick = 26.0 * rng.next_normal();
        let rad = (shock_radius + thick).max(40.0);
        let z_loc = (rad * 0.38) * rng.next_normal();
        let x = side * rad * arc_ang.cos() + mpb_drift[0];
        let y = rad * arc_ang.sin() + mpb_drift[1];
        let z = z_loc + mpb_drift[2];

        let shock_amp = 0.25 + 1.35 * merger_activity + 0.45 * (u > 0.35) as i32 as f64;
        let nh = (0.009 * shock_amp / (1.0 + rad / 260.0)).clamp(2e-4, 0.035);
        // Dramatic shock heating up to ~1.4e8 K (~12 keV) along the bow shock front!
        let temp = ((6.5e7 + 9.5e7 * merger_activity) * (0.85 + 0.35 * rng.next_f64()))
            .clamp(3.0e7, 2.2e8);
        let met = 0.32 + 0.15 * rng.next_f64();
        // Synchrotron-bright magnetic field amplification at merger shock fronts!
        let b_mag = (3.8 + 11.5 * merger_activity) / (1.0 + rad / 420.0);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((side * 1200.0 * arc_ang.cos()) as f32);
        vy_kms.push((1200.0 * arc_ang.sin()) as f32);
        vz_kms.push((160.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(24.0);
        mass_msun.push(9.5e7);
        x_hi.push(1e-8);
        // Tangential B-field compressed along shock arc
        bx_ug.push((-b_mag * arc_ang.sin()) as f32);
        by_ug.push((side * b_mag * arc_ang.cos()) as f32);
        bz_ug.push((0.25 * b_mag * rng.next_normal()) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    // 4. Post-merger core sloshing spiral cold front (develops strongly for u > 0.5)
    let slosh_amp = ((u - 0.35) / 0.65).clamp(0.1, 1.0);
    for _ in 0..n_slosh {
        let t_sp = rng.next_f64() * 2.2 * std::f64::consts::PI;
        let r_sp = 28.0 + 48.0 * t_sp * (0.65 + 0.35 * slosh_amp);
        let phase = t_sp + 1.2 * u;
        let x = main_x + r_sp * phase.cos() + 18.0 * rng.next_normal() + mpb_drift[0];
        let y = main_y + r_sp * phase.sin() + 18.0 * rng.next_normal() + mpb_drift[1];
        let z = 35.0 * rng.next_normal() + mpb_drift[2];

        let nh = (0.016 * slosh_amp / (1.0 + r_sp / 130.0)).clamp(3e-4, 0.032);
        let temp = (3.4e7 + 2.2e7 * (r_sp / 300.0)).clamp(2.2e7, 7.5e7);
        let met = 0.55 + 0.35 * (-r_sp / 180.0).exp();
        let b_mag = 2.8 + 4.8 * slosh_amp * (-r_sp / 220.0).exp();

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms.push((-420.0 * phase.sin()) as f32);
        vy_kms.push((420.0 * phase.cos()) as f32);
        vz_kms.push((90.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(temp as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(20.0);
        mass_msun.push(1.2e8);
        x_hi.push(1e-7);
        bx_ug.push((-b_mag * phase.sin()) as f32);
        by_ug.push((b_mag * phase.cos()) as f32);
        bz_ug.push((0.2 * b_mag) as f32);
        ne_cm3.push((nh * 1.16) as f32);
        sfr_msun_yr.push(0.0);
    }

    let snap = GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: format!("Cluster Merger Shock (Snap {snap_num}, z={redshift:.2})"),
            format: SimFormat::Synthetic,
            num_cells: total,
            redshift,
            box_size_kpc: 1500.0,
            center_kpc: mpb_drift,
            rvir_kpc: 950.0 + 550.0 * u,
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
            sf_gas: Some(crate::snapshot::SfGasRecord::as_given("synthetic epochs are used as made")),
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
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr,
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    };

    let log_mstar = 11.45 + 0.42 * u.powf(0.8);
    let sfr_msun_yr_tot = (14.0 * (1.0 - 0.65 * u) + 18.0 * merger_activity).max(2.2);
    let central_ne_cm3 = 0.036 * (1.0 - 0.45 * merger_activity) + 0.012 * u;
    let t_sl_kev = 4.6 + 6.8 * merger_activity + 1.4 * u;
    let central_ne_cbrt = central_ne_cm3.max(1e-5).cbrt();
    let k0_kev_cm2 = t_sl_kev / (central_ne_cbrt * central_ne_cbrt);
    let log_n_ovi = 13.45 + 0.25 * (1.0 - u) - 0.18 * merger_activity;
    let log_n_hi = 15.10 - 0.55 * u - 0.22 * merger_activity;
    let frb_dm_pc_cm3 = 420.0 + 380.0 * merger_activity + 140.0 * u;
    let compton_y = 6.5e-5 + 1.85e-4 * merger_activity + 3.2e-5 * u;

    let metrics = EpochMetrics {
        epoch_idx: idx,
        snap_num,
        redshift,
        lookback_gyr,
        log_mstar,
        sfr_msun_yr: sfr_msun_yr_tot,
        central_ne_cm3,
        t_sl_kev,
        k0_kev_cm2,
        log_n_ovi,
        log_n_hi,
        frb_dm_pc_cm3,
        compton_y,
    };
    (snap, metrics)
}

// ================================================================================================
// Fast Rayon-Parallel 2D M4 Cubic-Spline Projection & Midplane Slice Renderer
// ================================================================================================

#[inline]
fn m4_kernel_2d(q: f64) -> f64 {
    if q >= 1.0 {
        0.0
    } else if q < 0.5 {
        1.0 - 6.0 * q * q + 6.0 * q * q * q
    } else {
        let omq = 1.0 - q;
        2.0 * omq * omq * omq
    }
}

/// Render both a smooth 2D mass/emission-weighted projection (`size x size`) and a thin midplane
/// slice (`size x size`) for a single `GasSnapshot` in `rayon` parallel.
pub fn render_epoch_2d_frame(
    snapshot: &GasSnapshot,
    field: TimeSeriesField,
    view: TimeSeriesView,
    grid_size: usize,
    half_extent_kpc: f64,
) -> CachedEpochFrame {
    let n = grid_size.clamp(32, 128);
    let npix = n * n;
    let floor_val = field.floor_value();
    if snapshot.is_empty() || !half_extent_kpc.is_finite() || half_extent_kpc <= 0.0 {
        return CachedEpochFrame {
            projection: vec![floor_val; npix],
            slice: vec![floor_val; npix],
        };
    }

    let cam = ProjectionCamera::from_view_name(snapshot, view.id());
    let pix_kpc = (2.0 * half_extent_kpc) / (n as f64);
    let inv_pix = 1.0 / pix_kpc;
    let slice_half_dz = (half_extent_kpc * 0.14).max(pix_kpc * 2.5);
    let z_snap = snapshot.meta.redshift;

    // Parallel per-worker accumulation -> thread-local (proj_num, proj_den, slice_num, slice_den)
    // Uses range-based chunking with fold/reduce to avoid per-chunk Vec<usize> and per-chunk
    // full-grid Vec<f64> heap allocations.
    let n_cells = snapshot.len();
    let chunk_size = (n_cells / rayon::current_num_threads().max(1)).clamp(512, 8192);
    let n_chunks = n_cells.div_ceil(chunk_size);

    let (proj_num, proj_den, slice_num, slice_den) = (0..n_chunks)
        .into_par_iter()
        .fold(
            || {
                (
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                )
            },
            |(mut p_num, mut p_den, mut s_num, mut s_den), chunk_idx| {
                let start = chunk_idx * chunk_size;
                let end = (start + chunk_size).min(n_cells);
                for i in start..end {
                    let x = snapshot.x_kpc[i] as f64;
                    let y = snapshot.y_kpc[i] as f64;
                    let z = snapshot.z_kpc[i] as f64;
                    if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                        continue;
                    }
                    let u_kpc = x * cam.right[0] + y * cam.right[1] + z * cam.right[2];
                    let v_kpc = x * cam.up[0] + y * cam.up[1] + z * cam.up[2];
                    let d_los = x * cam.los[0] + y * cam.los[1] + z * cam.los[2];

                    let h_kpc = (snapshot.hsml_kpc[i] as f64).max(pix_kpc * 1.15);
                    if u_kpc.abs() > half_extent_kpc + h_kpc
                        || v_kpc.abs() > half_extent_kpc + h_kpc
                    {
                        continue;
                    }

                    let nh = (snapshot.nh_cm3[i] as f64).max(1e-10);
                    let temp = (snapshot.temp_k[i] as f64).max(10.0);
                    let met = (snapshot.metallicity_zsun[i] as f64).max(1e-5);
                    let mass = (snapshot.mass_msun[i] as f64).max(1.0);

                    let (val_lin, weight) = match field {
                        TimeSeriesField::Nh => (nh, mass * nh.sqrt().sqrt()),
                        TimeSeriesField::Temp => (temp, mass * nh.powf(0.45)),
                        TimeSeriesField::Z => (met, mass),
                        TimeSeriesField::Ovi => {
                            let n_ovi =
                                ion_number_density(IonId::OVI, nh, temp, met, z_snap).max(1e-14);
                            (n_ovi, mass * (n_ovi.powf(0.35).max(1e-6)))
                        }
                        TimeSeriesField::Bmag => {
                            let b = snapshot.b_mag_ug(i).max(1e-4);
                            (b, mass * nh.powf(0.3))
                        }
                    };
                    if !val_lin.is_finite() || !weight.is_finite() || weight <= 0.0 {
                        continue;
                    }

                    // Image row 0 = top (+v_kpc), col 0 = left (-u_kpc)
                    let px_f = (u_kpc + half_extent_kpc) * inv_pix - 0.5;
                    let py_f = (half_extent_kpc - v_kpc) * inv_pix - 0.5;
                    let r_pix = (h_kpc * inv_pix).clamp(1.2, MAX_KERNEL_RADIUS_PIX as f64);
                    let r_int = r_pix.ceil() as i32;
                    let cx = px_f.round() as i32;
                    let cy = py_f.round() as i32;

                    let x0 = (cx - r_int).max(0);
                    let x1 = (cx + r_int).min((n as i32) - 1);
                    let y0 = (cy - r_int).max(0);
                    let y1 = (cy + r_int).min((n as i32) - 1);
                    if x0 > x1 || y0 > y1 {
                        continue;
                    }

                    let in_slice = d_los.abs() <= slice_half_dz + 0.5 * h_kpc;
                    let slice_w = if in_slice {
                        let qz = (d_los.abs() / (slice_half_dz + 0.5 * h_kpc)).clamp(0.0, 1.0);
                        m4_kernel_2d(qz)
                    } else {
                        0.0
                    };

                    let inv_r = 1.0 / r_pix;
                    let r_pix2 = r_pix * r_pix;
                    let val_weight = val_lin * weight;
                    if slice_w > 0.0 {
                        let slice_weight = weight * slice_w;
                        let val_slice_weight = val_lin * slice_weight;
                        for py in y0..=y1 {
                            let dy = (py as f64) - py_f;
                            let dy2 = dy * dy;
                            if dy2 >= r_pix2 {
                                continue;
                            }
                            let max_dx = (r_pix2 - dy2).sqrt();
                            let rx0 = ((px_f - max_dx).ceil() as i32).max(x0);
                            let rx1 = ((px_f + max_dx).floor() as i32).min(x1);
                            if rx0 > rx1 {
                                continue;
                            }
                            let row = (py as usize) * n;
                            for px in rx0..=rx1 {
                                let dx = (px as f64) - px_f;
                                let d2 = dx * dx + dy2;
                                if d2 >= r_pix2 {
                                    continue;
                                }
                                let q = d2.sqrt() * inv_r;
                                if q >= 1.0 {
                                    continue;
                                }
                                let k = m4_kernel_2d(q);
                                let idx = row + (px as usize);
                                p_num[idx] += k * val_weight;
                                p_den[idx] += k * weight;
                                s_num[idx] += k * val_slice_weight;
                                s_den[idx] += k * slice_weight;
                            }
                        }
                    } else {
                        for py in y0..=y1 {
                            let dy = (py as f64) - py_f;
                            let dy2 = dy * dy;
                            if dy2 >= r_pix2 {
                                continue;
                            }
                            let max_dx = (r_pix2 - dy2).sqrt();
                            let rx0 = ((px_f - max_dx).ceil() as i32).max(x0);
                            let rx1 = ((px_f + max_dx).floor() as i32).min(x1);
                            if rx0 > rx1 {
                                continue;
                            }
                            let row = (py as usize) * n;
                            for px in rx0..=rx1 {
                                let dx = (px as f64) - px_f;
                                let d2 = dx * dx + dy2;
                                if d2 >= r_pix2 {
                                    continue;
                                }
                                let q = d2.sqrt() * inv_r;
                                if q >= 1.0 {
                                    continue;
                                }
                                let k = m4_kernel_2d(q);
                                let idx = row + (px as usize);
                                p_num[idx] += k * val_weight;
                                p_den[idx] += k * weight;
                            }
                        }
                    }
                }

                (p_num, p_den, s_num, s_den)
            },
        )
        .reduce(
            || {
                (
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                    vec![0.0f64; npix],
                )
            },
            |mut acc, cur| {
                for i in 0..npix {
                    acc.0[i] += cur.0[i];
                    acc.1[i] += cur.1[i];
                    acc.2[i] += cur.2[i];
                    acc.3[i] += cur.3[i];
                }
                acc
            },
        );

    let floor_lin = 10f64.powf(floor_val as f64);
    let mut projection = vec![floor_val; npix];
    let mut slice = vec![floor_val; npix];
    for i in 0..npix {
        if proj_den[i] > 0.0 {
            let avg = (proj_num[i] / proj_den[i]).max(floor_lin);
            projection[i] = (avg.log10() as f32).max(floor_val);
        }
        if slice_den[i] > 0.0 {
            let avg = (slice_num[i] / slice_den[i]).max(floor_lin);
            slice[i] = (avg.log10() as f32).max(floor_val);
        } else {
            // Smooth fallback to dimmed projection where midplane slice is sparse
            slice[i] = projection[i];
        }
    }

    CachedEpochFrame { projection, slice }
}

/// Extract physical [`EpochMetrics`] directly from a loaded local `GasSnapshot`.
pub fn compute_metrics_from_snapshot(
    snapshot: &GasSnapshot,
    epoch_idx: usize,
    snap_num: i32,
) -> EpochMetrics {
    let z = snapshot.meta.redshift.max(0.0);
    let lookback_gyr = planck15_lookback_time_gyr(z);
    let rvir = snapshot.meta.rvir_kpc.max(50.0);
    let core_r = (0.08 * rvir).clamp(8.0, 40.0);
    let core_r2 = core_r * core_r;

    let mut m_star_sum = 0.0f64;
    if let Some(stars) = &snapshot.stars {
        if !stars.mass_msun.is_empty() {
            for &m in &stars.mass_msun {
                if m.is_finite() && m > 0.0 {
                    m_star_sum += m as f64;
                }
            }
        } else {
            m_star_sum = (stars.len() as f64) * 1.5e6;
        }
    }

    #[derive(Default, Clone, Copy)]
    struct MetricsChunkAccum {
        m_gas_sum: f64,
        sfr_sum: f64,
        core_ne_num: f64,
        core_ne_den: f64,
        tsl_num: f64,
        tsl_den: f64,
        ovi_vol_int: f64,
        hi_vol_int: f64,
        ne_vol_int: f64,
        y_vol_int: f64,
    }

    let n_cells = snapshot.len();
    let has_sfr = snapshot.has_sfr();
    let y_prefactor = K_B_ERG_K * (SIGMA_T_CM2 / ME_C2_ERG) * KPC_TO_CM;
    const METRICS_CHUNK: usize = 4096;
    let n_chunks = n_cells.div_ceil(METRICS_CHUNK);

    let chunk_accums: Vec<MetricsChunkAccum> = (0..n_chunks)
        .into_par_iter()
        .map(|chunk_idx| {
            let start = chunk_idx * METRICS_CHUNK;
            let end = (start + METRICS_CHUNK).min(n_cells);
            let mut acc = MetricsChunkAccum::default();
            for i in start..end {
                let x = snapshot.x_kpc[i] as f64;
                let y = snapshot.y_kpc[i] as f64;
                let zc = snapshot.z_kpc[i] as f64;
                let r2 = x * x + y * y + zc * zc;
                let nh = (snapshot.nh_cm3[i] as f64).max(0.0);
                let temp = (snapshot.temp_k[i] as f64).max(10.0);
                let met = (snapshot.metallicity_zsun[i] as f64).max(1e-4);
                let mass = (snapshot.mass_msun[i] as f64).max(0.0);
                let xhi = snapshot.neutral_fraction(i);
                let ne = snapshot.electron_density_with_neutral_fraction(i, xhi);
                let vol_kpc3 = cell_volume_kpc3(snapshot, i);

                acc.m_gas_sum += mass;
                if has_sfr {
                    let s = snapshot.sfr_msun_yr[i] as f64;
                    if s.is_finite() && s > 0.0 {
                        acc.sfr_sum += s;
                    }
                } else if nh >= 0.13 && temp <= 2.5e4 {
                    acc.sfr_sum += mass * 1.2e-10 * (nh * (1.0 / 0.13)).sqrt();
                }

                if r2 <= core_r2 {
                    acc.core_ne_num += ne * vol_kpc3;
                    acc.core_ne_den += vol_kpc3;
                }
                if temp >= TSL_T_MIN_K && ne > 0.0 && nh > 0.0 {
                    let s_t = temp.sqrt();
                    let w_sl = ne * nh * (1.0 / (s_t * s_t.sqrt())) * vol_kpc3;
                    acc.tsl_num += temp * w_sl;
                    acc.tsl_den += w_sl;
                }

                let n_ovi = ion_number_density(IonId::OVI, nh, temp, met, z);
                acc.ovi_vol_int += n_ovi * vol_kpc3;
                acc.hi_vol_int += nh * xhi * vol_kpc3;
                let ne_vol = ne * vol_kpc3;
                acc.ne_vol_int += ne_vol;
                acc.y_vol_int += ne_vol * temp;
            }
            acc
        })
        .collect();

    let mut m_gas_sum = 0.0f64;
    let mut sfr_sum = 0.0f64;
    let mut core_ne_num = 0.0f64;
    let mut core_ne_den = 0.0f64;
    let mut tsl_num = 0.0f64;
    let mut tsl_den = 0.0f64;
    let mut ovi_vol_int = 0.0f64;
    let mut hi_vol_int = 0.0f64;
    let mut ne_vol_int = 0.0f64;
    let mut y_vol_int = 0.0f64;
    for acc in chunk_accums {
        m_gas_sum += acc.m_gas_sum;
        sfr_sum += acc.sfr_sum;
        core_ne_num += acc.core_ne_num;
        core_ne_den += acc.core_ne_den;
        tsl_num += acc.tsl_num;
        tsl_den += acc.tsl_den;
        ovi_vol_int += acc.ovi_vol_int;
        hi_vol_int += acc.hi_vol_int;
        ne_vol_int += acc.ne_vol_int;
        y_vol_int += acc.y_vol_int;
    }

    let area_kpc2 = std::f64::consts::PI * rvir * rvir;
    let log_mstar = if m_star_sum > 1e5 {
        m_star_sum.log10()
    } else {
        (m_gas_sum * 0.65).max(1e7).log10()
    };
    let central_ne_cm3 = if core_ne_den > 0.0 {
        (core_ne_num / core_ne_den).max(1e-6)
    } else {
        1e-4
    };
    let t_sl_kev = if tsl_den > 0.0 {
        (tsl_num / tsl_den) * K_B_KEV_K
    } else {
        0.2
    };
    let central_ne_cbrt = central_ne_cm3.cbrt();
    let k0_kev_cm2 = t_sl_kev / (central_ne_cbrt * central_ne_cbrt);
    let n_ovi_col = (ovi_vol_int / area_kpc2) * KPC_TO_CM;
    let n_hi_col = (hi_vol_int / area_kpc2) * KPC_TO_CM;
    let frb_dm_pc_cm3 = (ne_vol_int / area_kpc2) * KPC_TO_PC;
    let compton_y = ((y_vol_int * y_prefactor) / area_kpc2).max(1e-10);

    EpochMetrics {
        epoch_idx,
        snap_num,
        redshift: z,
        lookback_gyr,
        log_mstar,
        sfr_msun_yr: sfr_sum,
        central_ne_cm3,
        t_sl_kev,
        k0_kev_cm2,
        log_n_ovi: n_ovi_col.max(1e10).log10(),
        log_n_hi: n_hi_col.max(1e12).log10(),
        frb_dm_pc_cm3,
        compton_y,
    }
}

// ================================================================================================
// Local Path & Glob Discovery Helper
// ================================================================================================

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn infer_snap_num_from_path(path: &Path, fallback_idx: usize) -> i32 {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let mut digits = String::new();
    let mut best: Option<i32> = None;
    for ch in name.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            if let Ok(v) = digits.parse::<i32>() {
                best = Some(v);
            }
            digits.clear();
        }
    }
    if !digits.is_empty() {
        if let Ok(v) = digits.parse::<i32>() {
            best = Some(v);
        }
    }
    best.unwrap_or(fallback_idx as i32)
}

fn is_supported_epoch_path(path: &Path) -> bool {
    if path.is_dir() {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        return name.starts_with("snapdir");
    }
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("athdf"))
    {
        return true;
    }
    matches!(
        FileFormat::from_path(path),
        FileFormat::Hdf5 | FileFormat::CgsSnap | FileFormat::Npz
    )
}

/// Resolve a list of local epoch paths or a directory / glob pattern (`dir_glob`) into candidate
/// snapshot paths (`.hdf5`, `.h5`, `.athdf`, `snapdir_*`, `.cgs-snap`, `.npz`).
pub fn discover_local_epoch_paths(
    paths: Option<&[String]>,
    dir_glob: Option<&str>,
) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    if let Some(list) = paths {
        for raw in list {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = PathBuf::from(trimmed);
            if !p.exists() {
                return Err(format!("Snapshot path does not exist: {trimmed}"));
            }
            out.push(p);
        }
    }

    if let Some(raw_glob) = dir_glob.map(str::trim).filter(|s| !s.is_empty()) {
        let p = Path::new(raw_glob);
        let (dir, pattern) = if p.is_dir() {
            (p.to_path_buf(), "*".to_string())
        } else {
            let parent = p
                .parent()
                .filter(|d| !d.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."));
            let pat = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("*")
                .to_string();
            (parent.to_path_buf(), pat)
        };
        let rd = std::fs::read_dir(&dir)
            .map_err(|e| format!("Failed to read directory '{}': {e}", dir.display()))?;
        let mut matches = Vec::new();
        for entry in rd.flatten() {
            let ep = entry.path();
            let fname = entry.file_name().to_string_lossy().into_owned();
            if glob_match(&pattern, &fname) && is_supported_epoch_path(&ep) {
                matches.push(ep);
            }
        }
        matches.sort();
        out.extend(matches);
    }

    if out.is_empty() {
        return Err(
            "No supported snapshot epochs found (.hdf5, .h5, .athdf, snapdir_*, .cgs-snap, .npz)"
                .to_string(),
        );
    }
    Ok(out)
}

// ================================================================================================
// Active Session & API Request/Response Types
// ================================================================================================

/// Request payload for `POST /api/timeseries/open`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TimeSeriesOpenRequest {
    #[serde(default)]
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    pub dir_glob: Option<String>,
    #[serde(default)]
    pub demo_preset: Option<String>,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub grid_size: Option<usize>,
    #[serde(default)]
    pub max_cached_frames: Option<usize>,
    #[serde(default)]
    pub recenter_mpb: Option<bool>,
}

/// Request payload for `POST /api/timeseries/frame`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeSeriesFrameRequest {
    pub t_float: f64,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub include_slice: Option<bool>,
}

/// Response payload for `POST /api/timeseries/open` and `GET /api/timeseries/manifest`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeSeriesManifestResponse {
    pub sequence: TimeSeriesSequence,
    pub active_field: String,
    pub active_field_label: String,
    pub active_field_units: String,
    pub active_view: String,
    pub locked_joint_bounds: [f32; 2],
    pub cached_frames: usize,
    pub max_cached_frames: usize,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub cache_evictions: u64,
    pub elapsed_ms: f64,
}

/// Response payload for `POST /api/timeseries/frame`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeSeriesFrameResponse {
    pub sequence_id: String,
    pub t_float: f64,
    pub epoch_low: usize,
    pub epoch_high: usize,
    pub alpha: f64,
    pub snap_num_interp: f64,
    pub redshift: f64,
    pub lookback_gyr: f64,
    pub field: String,
    pub field_label: String,
    pub field_units: String,
    pub view: String,
    pub size: usize,
    pub half_extent_kpc: f64,
    pub scale_bar_kpc: f64,
    pub locked_joint_bounds: [f32; 2],
    pub values: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slice_values: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slice_locked_bounds: Option<[f32; 2]>,
    pub metrics: EpochMetrics,
    pub cached_frames: usize,
    pub max_cached_frames: usize,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub cache_evictions: u64,
    pub elapsed_ms: f64,
}

/// Backing source for an active [`TimeSeriesSession`].
#[derive(Debug, Clone)]
enum EpochBackend {
    Synthetic(TimeSeriesPreset),
    LocalFiles(Vec<PathBuf>),
}

/// Live server-side multi-epoch time-series session managing ordered epochs, locked global bounds,
/// and the strictly bounded-RAM LRU frame cache.
#[derive(Debug, Clone)]
pub struct TimeSeriesSession {
    pub sequence: TimeSeriesSequence,
    backend: EpochBackend,
    pub active_field: TimeSeriesField,
    pub active_view: TimeSeriesView,
    pub locked_bounds: HashMap<(TimeSeriesField, TimeSeriesView), [f32; 2]>,
    pub slice_bounds: HashMap<(TimeSeriesField, TimeSeriesView), [f32; 2]>,
    pub cache: TimeSeriesFrameCache,
}

impl TimeSeriesSession {
    /// Open a new multi-epoch time-series session from either local paths/glob or a deterministic
    /// synthetic evolution preset (`evolving_cgm_outflow` or `cluster_merger_shock`).
    pub fn open(req: &TimeSeriesOpenRequest) -> Result<(Self, f64), String> {
        let t0 = Instant::now();
        let field = req
            .field
            .as_deref()
            .and_then(TimeSeriesField::from_name)
            .unwrap_or(TimeSeriesField::Nh);
        let view = req
            .view
            .as_deref()
            .and_then(TimeSeriesView::from_name)
            .unwrap_or(TimeSeriesView::Edge);
        let grid_size = req.grid_size.unwrap_or(DEFAULT_GRID_SIZE).clamp(32, 128);
        let max_cached = req
            .max_cached_frames
            .unwrap_or(DEFAULT_MAX_CACHED_FRAMES)
            .clamp(MIN_CACHED_FRAMES, MAX_CACHED_FRAMES);
        let recenter_mpb = req.recenter_mpb.unwrap_or(true);

        let has_local = req.paths.as_ref().is_some_and(|v| !v.is_empty())
            || req
                .dir_glob
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty());

        let (mut session, initial_frames) = if has_local {
            let raw_paths =
                discover_local_epoch_paths(req.paths.as_deref(), req.dir_glob.as_deref())?;
            Self::open_local_files(
                raw_paths,
                field,
                view,
                grid_size,
                max_cached,
                recenter_mpb,
            )?
        } else {
            let preset = req
                .demo_preset
                .as_deref()
                .and_then(TimeSeriesPreset::from_name)
                .ok_or("Name the snapshot files, or choose a demo: evolving_cgm_outflow or cluster_merger_shock")?;
            Self::open_synthetic(preset, field, view, grid_size, max_cached, recenter_mpb)
        };

        // Compute locked global dynamic range across ALL epochs and seed the bounded LRU cache.
        let proj_refs: Vec<&[f32]> = initial_frames
            .iter()
            .map(|f| f.projection.as_slice())
            .collect();
        let slice_refs: Vec<&[f32]> = initial_frames.iter().map(|f| f.slice.as_slice()).collect();
        let p_bounds = compute_locked_global_bounds(&proj_refs, field.floor_value());
        let s_bounds = compute_locked_global_bounds(&slice_refs, field.floor_value());
        session.locked_bounds.insert((field, view), p_bounds);
        session.slice_bounds.insert((field, view), s_bounds);

        // Seed cache starting from epoch 0 (strictly bounded by `max_cached_frames`).
        for (idx, frame) in initial_frames.into_iter().enumerate() {
            if idx < session.cache.max_cached_frames() {
                session.cache.insert(
                    FrameCacheKey {
                        epoch_idx: idx,
                        field,
                        view,
                        grid_size,
                    },
                    frame,
                );
            }
        }

        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Ok((session, elapsed_ms))
    }

    fn open_synthetic(
        preset: TimeSeriesPreset,
        field: TimeSeriesField,
        view: TimeSeriesView,
        grid_size: usize,
        max_cached: usize,
        recenter_mpb: bool,
    ) -> (Self, Vec<CachedEpochFrame>) {
        let half_extent_kpc = preset.default_half_extent_kpc();
        let scale_bar_kpc = preset.scale_bar_kpc();
        let n_epochs = 8usize;

        let built: Vec<(EpochDescriptor, EpochMetrics, CachedEpochFrame)> = (0..n_epochs)
            .into_par_iter()
            .map(|idx| {
                let (mut snap, metrics) = build_synthetic_epoch_snapshot(preset, idx);
                let applied_center = if recenter_mpb {
                    recenter_snapshot(&mut snap, None)
                } else {
                    [0.0, 0.0, 0.0]
                };
                let frame = render_epoch_2d_frame(&snap, field, view, grid_size, half_extent_kpc);
                let mut desc = EpochDescriptor::new(
                    idx,
                    metrics.snap_num,
                    metrics.redshift,
                    format!("Snap {} (z = {:.2})", metrics.snap_num, metrics.redshift),
                    None,
                    None,
                    snap.len(),
                );
                desc.applied_center_kpc = applied_center;
                (desc, metrics, frame)
            })
            .collect();

        let mut epochs = Vec::with_capacity(n_epochs);
        let mut metrics = Vec::with_capacity(n_epochs);
        let mut frames = Vec::with_capacity(n_epochs);
        for (d, m, f) in built {
            epochs.push(d);
            metrics.push(m);
            frames.push(f);
        }
        sort_epochs_chronologically(&mut epochs);

        let sequence = TimeSeriesSequence {
            sequence_id: format!("ts-{}-g{}", preset.id(), grid_size),
            title: preset.title().to_string(),
            source_kind: "synthetic_preset".to_string(),
            demo_preset: Some(preset.id().to_string()),
            grid_size,
            half_extent_kpc,
            scale_bar_kpc,
            recenter_mpb,
            epochs,
            metric_track: TimeSeriesMetricTrack { epochs: metrics },
        };

        let session = Self {
            sequence,
            backend: EpochBackend::Synthetic(preset),
            active_field: field,
            active_view: view,
            locked_bounds: HashMap::new(),
            slice_bounds: HashMap::new(),
            cache: TimeSeriesFrameCache::new(max_cached),
        };
        (session, frames)
    }

    fn open_local_files(
        raw_paths: Vec<PathBuf>,
        field: TimeSeriesField,
        view: TimeSeriesView,
        grid_size: usize,
        max_cached: usize,
        recenter_mpb: bool,
    ) -> Result<(Self, Vec<CachedEpochFrame>), String> {
        let mut loaded_items: Vec<(PathBuf, GasSnapshot, i32, f64, [f64; 3])> =
            Vec::with_capacity(raw_paths.len());

        for (i, path) in raw_paths.iter().enumerate() {
            let mut snap = if path.is_dir() {
                let filter = SubvolumeFilter {
                    center_kpc: None,
                    radius_kpc: None,
                    max_cells: Some(120_000),
                };
                load_multifile_subvolume(path, &filter)
                    .map(|(s, _)| s)
                    .map_err(|e| format!("Failed loading '{}': {e}", path.display()))?
            } else {
                GasSnapshot::load_from_path(path)
                    .map_err(|e| format!("Failed loading '{}': {e}", path.display()))?
            };
            let snap_num = infer_snap_num_from_path(path, i);
            if snap.meta.format == SimFormat::ArepoTng
                && snap.meta.redshift <= 0.0
                && (0..99).contains(&snap_num)
            {
                snap.meta.redshift = tng_snap_to_redshift(snap_num);
            }
            let applied_center = if recenter_mpb {
                recenter_snapshot(&mut snap, None)
            } else {
                [0.0, 0.0, 0.0]
            };
            let z = snap.meta.redshift.max(0.0);
            loaded_items.push((path.clone(), snap, snap_num, z, applied_center));
        }

        // Chronological sort by scale factor a = 1 / (1 + z) (high-z -> low-z)
        loaded_items.sort_by(|a, b| {
            let sa = 1.0 / (1.0 + a.3);
            let sb = 1.0 / (1.0 + b.3);
            sa.partial_cmp(&sb)
                .unwrap_or(Ordering::Equal)
                .then_with(|| a.2.cmp(&b.2))
        });

        let half_extent_kpc = loaded_items
            .iter()
            .map(|(_, s, _, _, _)| (s.meta.rvir_kpc * 1.15).clamp(40.0, 1200.0))
            .fold(160.0f64, f64::max);
        let scale_bar_kpc = if half_extent_kpc >= 400.0 {
            200.0
        } else if half_extent_kpc >= 120.0 {
            50.0
        } else {
            20.0
        };

        let mut epochs = Vec::with_capacity(loaded_items.len());
        let mut metrics = Vec::with_capacity(loaded_items.len());
        let mut sorted_paths = Vec::with_capacity(loaded_items.len());
        let mut frames = Vec::with_capacity(loaded_items.len());

        for (idx, (path, snap, snap_num, z, applied_center)) in
            loaded_items.into_iter().enumerate()
        {
            let m = compute_metrics_from_snapshot(&snap, idx, snap_num);
            let frame = render_epoch_2d_frame(&snap, field, view, grid_size, half_extent_kpc);
            let fname = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("epoch")
                .to_string();
            let mut desc = EpochDescriptor::new(
                idx,
                snap_num,
                z,
                format!("{fname} (z = {z:.2})"),
                Some(path.display().to_string()),
                None,
                snap.len(),
            );
            desc.applied_center_kpc = applied_center;
            epochs.push(desc);
            metrics.push(m);
            sorted_paths.push(path);
            frames.push(frame);
        }

        let sequence = TimeSeriesSequence {
            sequence_id: format!("ts-local-{}-g{}", epochs.len(), grid_size),
            title: format!("Local Snapshot Sequence ({} epochs)", epochs.len()),
            source_kind: "local_files".to_string(),
            demo_preset: None,
            grid_size,
            half_extent_kpc,
            scale_bar_kpc,
            recenter_mpb,
            epochs,
            metric_track: TimeSeriesMetricTrack { epochs: metrics },
        };

        let session = Self {
            sequence,
            backend: EpochBackend::LocalFiles(sorted_paths),
            active_field: field,
            active_view: view,
            locked_bounds: HashMap::new(),
            slice_bounds: HashMap::new(),
            cache: TimeSeriesFrameCache::new(max_cached),
        };
        Ok((session, frames))
    }

    fn load_and_render_epoch(
        &self,
        epoch_idx: usize,
        field: TimeSeriesField,
        view: TimeSeriesView,
    ) -> Result<CachedEpochFrame, String> {
        let mut snap = match &self.backend {
            EpochBackend::Synthetic(preset) => build_synthetic_epoch_snapshot(*preset, epoch_idx).0,
            EpochBackend::LocalFiles(paths) => {
                let path = paths
                    .get(epoch_idx)
                    .ok_or_else(|| format!("Epoch index {epoch_idx} out of range"))?;
                if path.is_dir() {
                    let filter = SubvolumeFilter {
                        center_kpc: None,
                        radius_kpc: None,
                        max_cells: Some(120_000),
                    };
                    load_multifile_subvolume(path, &filter)
                        .map(|(s, _)| s)
                        .map_err(|e| format!("Failed loading '{}': {e}", path.display()))?
                } else {
                    GasSnapshot::load_from_path(path)
                        .map_err(|e| format!("Failed loading '{}': {e}", path.display()))?
                }
            }
        };
        if self.sequence.recenter_mpb {
            let center_hint = self
                .sequence
                .epochs
                .get(epoch_idx)
                .and_then(|e| e.center_kpc);
            let _ = recenter_snapshot(&mut snap, center_hint);
        }
        Ok(render_epoch_2d_frame(
            &snap,
            field,
            view,
            self.sequence.grid_size,
            self.sequence.half_extent_kpc,
        ))
    }

    /// Ensure locked global dynamic range is computed and cached for `(field, view)`.
    pub fn ensure_locked_bounds(
        &mut self,
        field: TimeSeriesField,
        view: TimeSeriesView,
    ) -> Result<([f32; 2], [f32; 2]), String> {
        if let (Some(&pb), Some(&sb)) = (
            self.locked_bounds.get(&(field, view)),
            self.slice_bounds.get(&(field, view)),
        ) {
            return Ok((pb, sb));
        }

        let n_epochs = self.sequence.epochs.len();
        let grid_size = self.sequence.grid_size;
        let frames: Result<Vec<CachedEpochFrame>, String> = (0..n_epochs)
            .into_par_iter()
            .map(|idx| self.load_and_render_epoch(idx, field, view))
            .collect();
        let frames = frames?;

        let proj_refs: Vec<&[f32]> = frames.iter().map(|f| f.projection.as_slice()).collect();
        let slice_refs: Vec<&[f32]> = frames.iter().map(|f| f.slice.as_slice()).collect();
        let p_bounds = compute_locked_global_bounds(&proj_refs, field.floor_value());
        let s_bounds = compute_locked_global_bounds(&slice_refs, field.floor_value());
        self.locked_bounds.insert((field, view), p_bounds);
        self.slice_bounds.insert((field, view), s_bounds);

        // Populate bounded cache with the freshly computed frames up to capacity
        for (idx, frame) in frames.into_iter().enumerate() {
            if idx < self.cache.max_cached_frames() {
                self.cache.insert(
                    FrameCacheKey {
                        epoch_idx: idx,
                        field,
                        view,
                        grid_size,
                    },
                    frame,
                );
            }
        }

        Ok((p_bounds, s_bounds))
    }

    fn get_or_render_epoch(
        &mut self,
        epoch_idx: usize,
        field: TimeSeriesField,
        view: TimeSeriesView,
    ) -> Result<CachedEpochFrame, String> {
        let key = FrameCacheKey {
            epoch_idx,
            field,
            view,
            grid_size: self.sequence.grid_size,
        };
        if let Some(hit) = self.cache.get(&key) {
            return Ok(hit.clone());
        }
        let rendered = self.load_and_render_epoch(epoch_idx, field, view)?;
        self.cache.insert(key, rendered.clone());
        Ok(rendered)
    }

    /// Build a manifest snapshot for `POST /api/timeseries/open` or `GET /api/timeseries/manifest`.
    pub fn manifest_response(&self, elapsed_ms: f64) -> TimeSeriesManifestResponse {
        let bounds = self
            .locked_bounds
            .get(&(self.active_field, self.active_view))
            .copied()
            .unwrap_or([self.active_field.floor_value(), self.active_field.floor_value() + 1.0]);
        TimeSeriesManifestResponse {
            sequence: self.sequence.clone(),
            active_field: self.active_field.id().to_string(),
            active_field_label: self.active_field.label().to_string(),
            active_field_units: self.active_field.units().to_string(),
            active_view: self.active_view.id().to_string(),
            locked_joint_bounds: bounds,
            cached_frames: self.cache.len(),
            max_cached_frames: self.cache.max_cached_frames(),
            cache_hits: self.cache.hits(),
            cache_misses: self.cache.misses(),
            cache_evictions: self.cache.evictions(),
            elapsed_ms,
        }
    }

    /// Render/interpolate a calibrated frame at arbitrary fractional epoch `t_float`.
    pub fn render_interpolated_frame(
        &mut self,
        req: &TimeSeriesFrameRequest,
    ) -> Result<TimeSeriesFrameResponse, String> {
        let t0 = Instant::now();
        let n_epochs = self.sequence.epochs.len();
        if n_epochs == 0 {
            return Err("Time-series sequence has zero epochs".to_string());
        }

        let field = req
            .field
            .as_deref()
            .and_then(TimeSeriesField::from_name)
            .unwrap_or(self.active_field);
        let view = req
            .view
            .as_deref()
            .and_then(TimeSeriesView::from_name)
            .unwrap_or(self.active_view);
        self.active_field = field;
        self.active_view = view;

        let (locked_proj_bounds, locked_slice_bounds) = self.ensure_locked_bounds(field, view)?;

        let max_t = (n_epochs - 1) as f64;
        let t_clamped = if req.t_float.is_finite() {
            req.t_float.clamp(0.0, max_t)
        } else {
            0.0
        };
        let lo = (t_clamped.floor() as usize).min(n_epochs - 1);
        let hi = (lo + 1).min(n_epochs - 1);
        let alpha = (t_clamped - lo as f64).clamp(0.0, 1.0);

        let frame_lo = self.get_or_render_epoch(lo, field, view)?;
        let (values, slice_values) = if lo == hi || alpha <= 1e-12 {
            (
                frame_lo.projection,
                if req.include_slice.unwrap_or(false) {
                    Some(frame_lo.slice)
                } else {
                    None
                },
            )
        } else if alpha >= 1.0 - 1e-12 {
            let frame_hi = self.get_or_render_epoch(hi, field, view)?;
            (
                frame_hi.projection,
                if req.include_slice.unwrap_or(false) {
                    Some(frame_hi.slice)
                } else {
                    None
                },
            )
        } else {
            let frame_hi = self.get_or_render_epoch(hi, field, view)?;
            let interp_proj = interpolate_frames(&frame_lo.projection, &frame_hi.projection, alpha);
            let interp_slice = if req.include_slice.unwrap_or(false) {
                Some(interpolate_frames(&frame_lo.slice, &frame_hi.slice, alpha))
            } else {
                None
            };
            (interp_proj, interp_slice)
        };

        let metrics = self
            .sequence
            .metric_track
            .interpolate(t_clamped)
            .ok_or_else(|| "Metric track is empty".to_string())?;
        let ep_lo = &self.sequence.epochs[lo];
        let ep_hi = &self.sequence.epochs[hi];
        let snap_num_interp = (1.0 - alpha) * (ep_lo.snap_num as f64) + alpha * (ep_hi.snap_num as f64);

        Ok(TimeSeriesFrameResponse {
            sequence_id: self.sequence.sequence_id.clone(),
            t_float: t_clamped,
            epoch_low: lo,
            epoch_high: hi,
            alpha,
            snap_num_interp,
            redshift: metrics.redshift,
            lookback_gyr: metrics.lookback_gyr,
            field: field.id().to_string(),
            field_label: field.label().to_string(),
            field_units: field.units().to_string(),
            view: view.id().to_string(),
            size: self.sequence.grid_size,
            half_extent_kpc: self.sequence.half_extent_kpc,
            scale_bar_kpc: self.sequence.scale_bar_kpc,
            locked_joint_bounds: locked_proj_bounds,
            values,
            slice_values,
            slice_locked_bounds: if req.include_slice.unwrap_or(false) {
                Some(locked_slice_bounds)
            } else {
                None
            },
            metrics,
            cached_frames: self.cache.len(),
            max_cached_frames: self.cache.max_cached_frames(),
            cache_hits: self.cache.hits(),
            cache_misses: self.cache.misses(),
            cache_evictions: self.cache.evictions(),
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chronological_sorting_by_scale_factor_orders_high_z_to_low_z() {
        let mut epochs = vec![
            EpochDescriptor::new(0, 99, 0.00, "z=0.00", None, None, 100),
            EpochDescriptor::new(1, 50, 1.00, "z=1.00", None, None, 100),
            EpochDescriptor::new(2, 33, 2.00, "z=2.00", None, None, 100),
            EpochDescriptor::new(3, 67, 0.50, "z=0.50", None, None, 100),
            EpochDescriptor::new(4, 40, 1.50, "z=1.50", None, None, 100),
        ];
        sort_epochs_chronologically(&mut epochs);

        let zs: Vec<f64> = epochs.iter().map(|e| e.redshift).collect();
        assert_eq!(zs, vec![2.00, 1.50, 1.00, 0.50, 0.00]);
        for i in 0..epochs.len() {
            assert_eq!(epochs[i].epoch_idx, i);
            if i > 0 {
                assert!(epochs[i].scale_factor > epochs[i - 1].scale_factor);
                assert!(epochs[i].lookback_gyr < epochs[i - 1].lookback_gyr);
            }
        }
        // Planck15 lookback time at z=2.0 is ~10.51 Gyr and at z=0 is exactly 0.0 Gyr
        assert!((epochs[0].lookback_gyr - 10.51).abs() < 0.08);
        assert_eq!(epochs[4].lookback_gyr, 0.0);
    }

    #[test]
    fn bounded_lru_cache_eviction_never_exceeds_capacity() {
        let mut cache = TimeSeriesFrameCache::new(4);
        assert_eq!(cache.max_cached_frames(), 4);

        let dummy = |v: f32| CachedEpochFrame {
            projection: vec![v; 16],
            slice: vec![v; 16],
        };
        let key = |idx: usize| FrameCacheKey {
            epoch_idx: idx,
            field: TimeSeriesField::Nh,
            view: TimeSeriesView::Face,
            grid_size: 4,
        };

        // Heavy random-order scrubbing across 24 distinct epochs
        let access_pattern = [
            0, 1, 2, 3, 4, 5, 2, 6, 7, 8, 9, 3, 10, 11, 12, 13, 0, 14, 15, 16, 17, 18, 19, 20, 21,
            22, 23, 5, 11, 23, 22,
        ];
        for &idx in &access_pattern {
            if cache.get(&key(idx)).is_none() {
                cache.insert(key(idx), dummy(idx as f32));
            }
            assert!(
                cache.len() <= cache.max_cached_frames(),
                "cache length {} exceeded max {}",
                cache.len(),
                cache.max_cached_frames()
            );
        }
        assert_eq!(cache.len(), 4);
        assert!(cache.evictions() > 15);
        // The 4 most recently accessed distinct keys are {5, 11, 23, 22}
        assert!(cache.get(&key(22)).is_some());
        assert!(cache.get(&key(23)).is_some());
        assert!(cache.get(&key(11)).is_some());
        assert!(cache.get(&key(5)).is_some());
    }

    #[test]
    fn exact_temporal_interpolation_boundary_and_midpoint() {
        let a = vec![1.0f32, -3.5, 4.25, 0.0, 10.0, -7.25];
        let b = vec![3.0f32, 1.5, -0.75, 8.0, 2.0, -1.25];

        let f0 = interpolate_frames(&a, &b, 0.0);
        let f1 = interpolate_frames(&a, &b, 1.0);
        let fhalf = interpolate_frames(&a, &b, 0.5);

        assert_eq!(f0, a);
        assert_eq!(f1, b);
        for i in 0..a.len() {
            let expected = 0.5 * (a[i] + b[i]);
            assert!(
                (fhalf[i] - expected).abs() < 1e-6,
                "idx {i}: got {} expected {expected}",
                fhalf[i]
            );
        }
    }

    #[test]
    fn locked_global_dynamic_range_is_invariant_across_all_epochs() {
        let req = TimeSeriesOpenRequest {
            demo_preset: Some("evolving_cgm_outflow".to_string()),
            field: Some("nh".to_string()),
            view: Some("edge".to_string()),
            grid_size: Some(64),
            max_cached_frames: Some(4),
            recenter_mpb: Some(true),
            ..Default::default()
        };
        let (mut session, _) = TimeSeriesSession::open(&req).expect("open synthetic");
        assert_eq!(session.sequence.epochs.len(), 8);
        assert_eq!(session.cache.max_cached_frames(), 4);
        assert!(session.cache.len() <= 4);

        let manifest_bounds = session.manifest_response(0.0).locked_joint_bounds;
        assert!(manifest_bounds[1] > manifest_bounds[0]);

        for step in 0..=14 {
            let t_float = (step as f64) * 0.5;
            let resp = session
                .render_interpolated_frame(&TimeSeriesFrameRequest {
                    t_float,
                    field: Some("nh".to_string()),
                    view: Some("edge".to_string()),
                    include_slice: Some(false),
                })
                .expect("frame render");
            assert_eq!(resp.locked_joint_bounds, manifest_bounds);
            assert_eq!(resp.values.len(), 64 * 64);
            assert!(resp.cached_frames <= 4);
        }

        // Verify exact fractional interpolation at t_float = 3.5 against integer frames 3 and 4
        let f3 = session
            .render_interpolated_frame(&TimeSeriesFrameRequest {
                t_float: 3.0,
                field: Some("nh".to_string()),
                view: Some("edge".to_string()),
                include_slice: Some(false),
            })
            .unwrap();
        let f4 = session
            .render_interpolated_frame(&TimeSeriesFrameRequest {
                t_float: 4.0,
                field: Some("nh".to_string()),
                view: Some("edge".to_string()),
                include_slice: Some(false),
            })
            .unwrap();
        let f35 = session
            .render_interpolated_frame(&TimeSeriesFrameRequest {
                t_float: 3.5,
                field: Some("nh".to_string()),
                view: Some("edge".to_string()),
                include_slice: Some(false),
            })
            .unwrap();
        for i in 0..f35.values.len() {
            let mid = 0.5 * (f3.values[i] + f4.values[i]);
            assert!((f35.values[i] - mid).abs() < 1e-5);
        }
    }

    #[test]
    fn mpb_recenter_locks_drifted_halo_to_origin() {
        let (mut snap, _) = build_synthetic_epoch_snapshot(TimeSeriesPreset::EvolvingCgmOutflow, 5);
        let applied = recenter_snapshot(&mut snap, None);
        // Original drift at idx=5 (u = 5/7) was ~(+5.0, -3.79, +6.19) kpc
        assert!(applied[0].abs() > 2.0);
        // After re-centering, densest cell sits near origin
        let mut peak_idx = 0usize;
        let mut peak_nh = -1.0f32;
        for (i, &nh) in snap.nh_cm3.iter().enumerate() {
            if nh > peak_nh {
                peak_nh = nh;
                peak_idx = i;
            }
        }
        let r_peak = (snap.x_kpc[peak_idx].powi(2)
            + snap.y_kpc[peak_idx].powi(2)
            + snap.z_kpc[peak_idx].powi(2))
        .sqrt();
        assert!(r_peak < 15.0, "densest core should be near origin, got {r_peak} kpc");
    }

    #[test]
    fn test_epoch_metrics_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let (mut snap, _) = build_synthetic_epoch_snapshot(TimeSeriesPreset::EvolvingCgmOutflow, 2);
        let n = snap.len();
        // Ensure some cool, dense cells exist so CLOUDY c17.03 gives substantial neutral H I
        for i in 0..n.min(64) {
            snap.nh_cm3[i] = 1.0;
            snap.temp_k[i] = 5.0e3;
            snap.metallicity_zsun[i] = 0.5;
        }
        snap.x_hi = vec![0.0; n];
        snap.ne_cm3.clear();

        let m_zero = compute_metrics_from_snapshot(&snap, 2, 50);
        // Raw x_hi = 0 would clamp log_n_hi to the 12.0 floor; CLOUDY fallback must exceed it
        assert!(
            m_zero.log_n_hi > 13.0,
            "expected CLOUDY-fallback log_n_hi > 13.0, got {}",
            m_zero.log_n_hi
        );
        assert!(m_zero.frb_dm_pc_cm3.is_finite() && m_zero.frb_dm_pc_cm3 > 0.0);

        // Also verify empty x_hi vector produces identical metrics
        snap.x_hi.clear();
        let m_empty = compute_metrics_from_snapshot(&snap, 2, 50);
        assert!(
            (m_empty.log_n_hi - m_zero.log_n_hi).abs() < 1.0e-9,
            "empty x_hi log_n_hi {} vs zeroed {}",
            m_empty.log_n_hi,
            m_zero.log_n_hi
        );
    }

    #[test]
    fn wave98d_timeseries_splat_and_metrics_golden_parity() {
        let (snap, _) = build_synthetic_epoch_snapshot(TimeSeriesPreset::EvolvingCgmOutflow, 3);
        let frame = render_epoch_2d_frame(&snap, TimeSeriesField::Temp, TimeSeriesView::Face, 32, 120.0);
        assert_eq!(frame.projection.len(), 32 * 32);
        assert_eq!(frame.slice.len(), 32 * 32);
        assert!(frame.projection.iter().all(|v| v.is_finite()));
        assert!(frame.slice.iter().all(|v| v.is_finite()));

        // Verify cbrt^2 K0 entropy parity against powf(2.0/3.0)
        let metrics = compute_metrics_from_snapshot(&snap, 3, 50);
        let ref_k0 = metrics.t_sl_kev / metrics.central_ne_cm3.powf(2.0 / 3.0);
        let rel_k0 = (metrics.k0_kev_cm2 - ref_k0).abs() / ref_k0.max(1.0e-30);
        assert!(
            rel_k0 <= 1.0e-12,
            "k0_kev_cm2 parity drift: opt={} ref={} rel={}",
            metrics.k0_kev_cm2,
            ref_k0,
            rel_k0
        );

        // Verify fused interpolate_volume_cubes matches interpolate_frames + min/max
        let cube_a = VolumeCube {
            resolution: 4,
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 100.0,
            field: crate::volume::VolumeField::NH,
            units: "log10(cm^-3)".to_string(),
            min_val: 1.0,
            max_val: 64.0,
            active_cells_used: 64,
            elapsed_ms: 0.0,
            uvb_warning: None,
            data: (1..=64).map(|i| i as f32).collect(),
        };
        let cube_b = VolumeCube {
            resolution: 4,
            center_kpc: [10.0, -5.0, 2.0],
            half_width_kpc: 120.0,
            field: crate::volume::VolumeField::NH,
            units: "log10(cm^-3)".to_string(),
            min_val: 2.0,
            max_val: 128.0,
            active_cells_used: 64,
            elapsed_ms: 0.0,
            uvb_warning: None,
            data: (1..=64).map(|i| (i * 2) as f32).collect(),
        };
        let interp = interpolate_volume_cubes(&cube_a, &cube_b, 0.35);
        let ref_data = interpolate_frames(&cube_a.data, &cube_b.data, 0.35);
        assert_eq!(interp.data, ref_data);
        let ref_min = ref_data.iter().copied().fold(f32::INFINITY, f32::min);
        let ref_max = ref_data.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        assert_eq!(interp.min_val, ref_min);
        assert_eq!(interp.max_val, ref_max);
    }

    #[test]
    fn test_discover_local_epoch_paths_includes_athdf() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-core-ts-athdf-discover-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let f0 = dir.join("disk.out1.00000.athdf");
        let f1 = dir.join("disk.out1.00001.athdf");
        let f2 = dir.join("disk.out1.00002.ATHDF");
        std::fs::write(&f0, b"stub").unwrap();
        std::fs::write(&f1, b"stub").unwrap();
        std::fs::write(&f2, b"stub").unwrap();
        std::fs::write(dir.join("athena_units.json"), b"{}").unwrap();
        std::fs::write(dir.join("athinput.disk"), b"<mesh>").unwrap();

        let found = discover_local_epoch_paths(None, Some(dir.to_str().unwrap()))
            .expect("directory discovery must include .athdf files");
        assert_eq!(found, vec![f0.clone(), f1.clone(), f2]);

        let glob_pat = format!("{}/*.athdf", dir.display());
        let glob_found = discover_local_epoch_paths(None, Some(&glob_pat))
            .expect("glob discovery must match .athdf files");
        assert_eq!(glob_found, vec![f0, f1]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_open_local_files_gates_tng_redshift_on_arepo_tng() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-core-ts-redshift-gate-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let make_cgs_snap = |path: &Path, fmt: SimFormat| {
            let mut snap = GasSnapshot::generate_synthetic_cgm(32, 7);
            snap.meta.format = fmt;
            snap.meta.redshift = 0.0;
            let file = std::fs::File::create(path).unwrap();
            snap.write_cgs1(file).unwrap();
        };

        let athena_path = dir.join("run_050.cgs-snap");
        make_cgs_snap(&athena_path, SimFormat::AthenaPP);
        let athena_req = TimeSeriesOpenRequest {
            paths: Some(vec![athena_path.to_string_lossy().into_owned()]),
            grid_size: Some(16),
            recenter_mpb: Some(false),
            ..Default::default()
        };
        let (athena_session, _) =
            TimeSeriesSession::open(&athena_req).expect("open AthenaPP local epoch");
        assert_eq!(athena_session.sequence.epochs.len(), 1);
        assert_eq!(
            athena_session.sequence.epochs[0].redshift, 0.0,
            "non-cosmological AthenaPP run must not receive a TNG redshift"
        );

        let tng_path = dir.join("snap_050.cgs-snap");
        make_cgs_snap(&tng_path, SimFormat::ArepoTng);
        let tng_req = TimeSeriesOpenRequest {
            paths: Some(vec![tng_path.to_string_lossy().into_owned()]),
            grid_size: Some(16),
            recenter_mpb: Some(false),
            ..Default::default()
        };
        let (tng_session, _) =
            TimeSeriesSession::open(&tng_req).expect("open ArepoTng local epoch");
        assert_eq!(tng_session.sequence.epochs.len(), 1);
        assert!(
            (tng_session.sequence.epochs[0].redshift - tng_snap_to_redshift(50)).abs() < 1e-6,
            "ArepoTng snapshot 50 with z=0 should map to TNG z={}",
            tng_snap_to_redshift(50)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_open_local_athdf_series_preserves_zero_redshift() {
        let python = std::env::var("CGS_PYTHON")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "python3".to_string());
        let has_yt = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy, yt"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_yt {
            return;
        }

        let dir = std::env::temp_dir().join(format!(
            "cgs-core-ts-athdf-series-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let fixture_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tests");
        for (idx, t) in [(10, 0.25_f64), (20, 0.50_f64)] {
            let p = dir.join(format!("blast.out1.{idx:05}.athdf"));
            let status = std::process::Command::new(&python)
                .args([
                    "-c",
                    "import sys; sys.path.insert(0, sys.argv[1]); from athdf_fixture import write_athdf; write_athdf(sys.argv[2], time=float(sys.argv[3]))",
                    fixture_dir.to_str().unwrap(),
                    p.to_str().unwrap(),
                    &t.to_string(),
                ])
                .status()
                .expect("write synthetic .athdf epoch");
            assert!(status.success());
        }
        std::fs::write(
            dir.join("athena_units.json"),
            r#"{"length_unit":[1.0,"kpc"],"mass_unit":[1.0e6,"Msun"],"time_unit":[1.0,"Myr"]}"#,
        )
        .unwrap();

        let req = TimeSeriesOpenRequest {
            dir_glob: Some(dir.to_string_lossy().into_owned()),
            grid_size: Some(16),
            recenter_mpb: Some(false),
            ..Default::default()
        };
        let (session, _) =
            TimeSeriesSession::open(&req).expect("open synthetic .athdf time series");
        assert_eq!(session.sequence.epochs.len(), 2);
        assert_eq!(session.sequence.epochs[0].snap_num, 10);
        assert_eq!(session.sequence.epochs[1].snap_num, 20);
        for ep in &session.sequence.epochs {
            assert_eq!(
                ep.redshift, 0.0,
                "Athena++ epoch {} must not receive a TNG redshift",
                ep.snap_num
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
