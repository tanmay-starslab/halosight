//! SPICE absorber extraction along a sightline.
//!
//! Implements the Simple Procedure for Iterative Cloud Extraction from SALSA
//! (Boyd et al. 2020, JOSS; salsa.readthedocs.io, "Absorber Extraction"): cut the ion
//! number density at the level that holds `frac` of the remaining column, take the
//! contiguous runs of cells above the cut, mask them and repeat on the unmasked column
//! until it falls below `log_n_min`. Absorbers below `log_n_min` are dropped. Pure
//! post-processing of [`RayCellSample`]s.
//!
//! Merging follows SALSA `_sensible_combination` (biboyd/SALSA 5fa2162,
//! `salsa/absorber_extractor.py`): after every pass, each run of touching segments
//! (the new pieces plus the earlier absorbers they touch, i.e. SALSA's interval at the
//! new cut) is walked in ray order, and two neighbouring segments are split only when
//! their own mean velocities differ by more than `velocity_res_kms`. The catalog
//! therefore does not depend on which way the ray points.
//!
//! Intentional differences from that SALSA code:
//! - the cut holds `frac` of the remaining column sum(n dl), found exactly from the
//!   density-sorted cells; `_cloud_method` uses sum(n) without dl, stepped in 0.1% of max(n);
//! - segment velocities and absorber means are weighted by ion column n dl; SALSA weights
//!   velocities by gas density times dl;
//! - an absorber is kept when log N >= `log_n_min`; SALSA requires log N > `absorber_min`;
//! - a cell whose v_los, T, n_H or Z is not finite is left out of that quantity's mean
//!   (a segment with no finite v_los never forces a split); SALSA would propagate NaN;
//! - two touching earlier absorbers stay split when a later cut encloses both. In SALSA
//!   the empty segment between them has a 0/0 (NaN) mean, which never splits, so they
//!   are re-joined whatever their velocities;
//! - cells with zero path length (dl = 0) separate nothing: segments on either side of
//!   them touch, as the gas they hold is adjacent in space. In SALSA such a cell ends an
//!   interval whenever its density is below the cut;
//! - cells with non-finite (`NaN`/`Inf`) ion density, path length, or column product are
//!   masked with zero column and counted in [`SpiceExtractReport::non_finite_cells_skipped`].
//!   By default ([`NonFiniteCellPolicy::Bridge`]) they are bridged like zero-path cells so
//!   a single corrupt cell does not spuriously split a physical cloud (velocity separation
//!   still applies, and affected absorber columns are lower bounds). Set
//!   [`NonFiniteCellPolicy::Split`] to keep the split while still reporting the skipped count.
//!   In SALSA, `NaN < cutoff` is False so a NaN cell stays inside the interval, poisons
//!   `np.sum(dl * n)` to NaN, and silently drops the entire absorber.
//!
//! Setting [`SpiceConfig::salsa_compat`] to `true` (default `false`) opts into literal
//! SALSA (`biboyd/SALSA` `5fa2162`, `salsa/absorber_extractor.py`) extraction and merging
//! semantics: the 0/0 empty-segment re-join in `_sensible_combination`, `sum(n)` cuts in
//! 0.1% steps of `max(n)`, gas-density × `dl` velocity weights during merging, strict
//! `log10(N) > log_n_min`, and no `dl = 0` bridging, for direct comparisons with legacy
//! SALSA catalogs.
//!
//! SALSA's own keyword names `velocity_res` and `absorber_min` are accepted as aliases.

use crate::ionization::IonId;
use crate::raycast::RayCellSample;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const KPC_TO_CM: f64 = 3.085677581491367e21;
/// Smallest accepted `frac`. Each pass removes at least `frac` of the remaining
/// column, so this bounds the pass count to ~ln(N_tot/N_min)/frac (about 350 at worst).
const MIN_FRAC: f64 = 0.1;

/// SPICE parameters (SALSA defaults: `frac = 0.8`, `velocity_res = 10 km/s`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
// Unknown keys are rejected so a misspelt parameter cannot silently fall back to a default.
#[serde(default, deny_unknown_fields)]
pub struct SpiceConfig {
    /// Fraction of the remaining column held by the cells above each density cut.
    pub frac: f64,
    /// Touching segments whose column-weighted v_los differ by at most this are one
    /// absorber [km/s] (SALSA `velocity_res`).
    #[serde(alias = "velocity_res")]
    pub velocity_res_kms: f64,
    /// Minimum absorber log10 N [cm^-2] (SALSA `absorber_min`): one value for every ion,
    /// or a map from ion name to value. Ions left out, or `None`, use [`default_log_n_min`].
    #[serde(alias = "absorber_min")]
    pub log_n_min: Option<LogNMin>,
    /// How to handle cells with non-finite (`NaN`/`Inf`) ion density, path length, or column
    /// product. Defaults to [`NonFiniteCellPolicy::Bridge`] (mask with zero column, bridge across
    /// the bad cell without splitting, and increment `non_finite_cells_skipped`).
    #[serde(default, skip_serializing_if = "NonFiniteCellPolicy::is_default")]
    pub non_finite_cells: NonFiniteCellPolicy,
    /// Opt-in compatibility with literal `biboyd/SALSA` (`5fa2162`) SPICE extraction:
    /// reproduces the 0/0 empty-segment re-join in `_sensible_combination`, `sum(n)` cuts
    /// stepped in 0.1% of `max(n)`, gas-density × `dl` velocity weights during merging,
    /// and strict `log10(N) > log_n_min`. Defaults to `false` (physically clean SPICE).
    pub salsa_compat: bool,
}

/// Policy for ray cells with non-finite (`NaN`/`Inf`) ion density, path length, or column product.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NonFiniteCellPolicy {
    /// Mask with zero column and bridge across the bad cell so a single corrupt cell does not
    /// spuriously split a physical cloud (velocity test still applies; affected absorber columns
    /// are lower bounds and `non_finite_cells_skipped` is incremented).
    #[default]
    Bridge,
    /// Mask with zero column and do not bridge across the bad cell (preserves the split while
    /// still reporting `non_finite_cells_skipped`).
    Split,
}

impl NonFiniteCellPolicy {
    fn is_default(&self) -> bool {
        *self == Self::Bridge
    }
}

/// Result of SPICE absorber extraction together with numerical-data provenance.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SpiceExtractReport {
    /// Extracted absorbers meeting `log_n_min`.
    pub absorbers: Vec<Absorber>,
    /// Number of cell-ion samples skipped due to non-finite (`NaN`/`Inf`) ion density,
    /// path length, or column product.
    pub non_finite_cells_skipped: usize,
}

/// `log_n_min` as sent in a request: `13.0` or `{"SiIII": 12.2, "OVI": 13.5}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum LogNMin {
    All(f64),
    PerIon(BTreeMap<String, f64>),
}

impl Default for SpiceConfig {
    fn default() -> Self {
        Self {
            frac: 0.8,
            velocity_res_kms: 10.0,
            log_n_min: None,
            non_finite_cells: NonFiniteCellPolicy::Bridge,
            salsa_compat: false,
        }
    }
}

impl SpiceConfig {
    /// Reject non-finite or out-of-range parameters (request trust boundary).
    pub fn validate(&self) -> Result<(), String> {
        if !(self.frac.is_finite() && (MIN_FRAC..=1.0).contains(&self.frac)) {
            return Err(format!(
                "spice.frac must be in [{MIN_FRAC}, 1], got {}",
                self.frac
            ));
        }
        if !(self.velocity_res_kms.is_finite() && (0.0..=1000.0).contains(&self.velocity_res_kms)) {
            return Err(format!(
                "spice.velocity_res_kms must be in [0, 1000], got {}",
                self.velocity_res_kms
            ));
        }
        let check = |v: f64| {
            if v.is_finite() && (8.0..=23.0).contains(&v) {
                Ok(())
            } else {
                Err(format!("spice.log_n_min must be in [8, 23], got {v}"))
            }
        };
        match &self.log_n_min {
            None => {}
            Some(LogNMin::All(v)) => check(*v)?,
            Some(LogNMin::PerIon(m)) => {
                let mut seen = Vec::new();
                for (name, &v) in m {
                    let ion = IonId::from_name(name)
                        .ok_or_else(|| format!("spice.log_n_min: unknown ion '{name}'"))?;
                    if seen.contains(&ion) {
                        return Err(format!("spice.log_n_min: ion '{name}' given twice"));
                    }
                    seen.push(ion);
                    check(v)?;
                }
            }
        }
        Ok(())
    }

    /// Minimum absorber log10 N for `ion`: the request's value, else [`default_log_n_min`].
    pub fn log_n_min_for(&self, ion: IonId) -> f64 {
        match &self.log_n_min {
            Some(LogNMin::All(v)) => Some(*v),
            Some(LogNMin::PerIon(m)) => m
                .iter()
                .find(|(name, _)| IonId::from_name(name) == Some(ion))
                .map(|(_, &v)| v),
            None => None,
        }
        .unwrap_or_else(|| default_log_n_min(ion))
    }
}

/// Default minimum absorber column per ion. H I, C IV and O VI follow SALSA's
/// `default_cloud_dict` (salsa/utils/defaults.py: H I 12.5, C IV 13, O VI 12.8);
/// Mg II 12 (weak Mg II systems) and 13 for the rest are this project's choice.
pub fn default_log_n_min(ion: IonId) -> f64 {
    match ion {
        IonId::HI => 12.5,
        IonId::OVI => 12.8,
        IonId::MgII => 12.0,
        _ => 13.0,
    }
}

/// One extracted absorber: a contiguous run of cells along the ray.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Absorber {
    /// Ion short name (e.g. `"OVI"`).
    pub ion: String,
    /// First sample index into the ray's cell samples, which the routes return only
    /// when the request sets `include_samples` (the UI does not).
    pub sample_start: usize,
    /// One past the last sample index.
    pub sample_end: usize,
    /// Path coordinate of the near edge of the first cell [kpc].
    pub s_start_kpc: f64,
    /// Path coordinate of the far edge of the last cell [kpc].
    pub s_end_kpc: f64,
    /// log10 column density [cm^-2].
    pub log_n: f64,
    /// Column-weighted line-of-sight velocity [km/s].
    pub v_los_kms: f64,
    /// Column-weighted spread of the bulk v_los only, no thermal part (not a b-value) [km/s].
    pub sigma_v_kms: f64,
    /// Column-weighted mean log10 T [K].
    pub log_t: f64,
    /// Column-weighted mean log10 n_H [cm^-3].
    pub log_nh: f64,
    /// Column-weighted mean log10 Z [Zsun].
    pub log_z: f64,
}

#[cfg(test)]
fn cell_columns(samples: &[RayCellSample], k: usize) -> Vec<f64> {
    cell_columns_and_densities(samples, k).0
}

fn cell_columns_and_densities(
    samples: &[RayCellSample],
    k: usize,
) -> (Vec<f64>, Vec<f64>, Vec<bool>, usize) {
    let n = samples.len();
    let mut col = Vec::with_capacity(n);
    let mut dens = Vec::with_capacity(n);
    let mut non_finite = Vec::with_capacity(n);
    let mut non_finite_count = 0usize;
    for s in samples {
        let d = s.ion_densities[k];
        let c = d * s.dl_kpc * KPC_TO_CM;
        let is_nf = !d.is_finite() || !s.dl_kpc.is_finite() || !c.is_finite();
        if is_nf {
            non_finite_count += 1;
        }
        non_finite.push(is_nf);
        // Require both factors positive so negative density * negative dl cannot yield a bogus column.
        col.push(if !is_nf && d > 0.0 && s.dl_kpc > 0.0 && c > 0.0 {
            c
        } else {
            0.0
        });
        dens.push(d);
    }
    (col, dens, non_finite, non_finite_count)
}

/// One segment along the ray: (start, end, N, sum of N v over finite-v cells, N of finite-v cells).
type Segment = (usize, usize, f64, f64, f64);

fn segment(samples: &[RayCellSample], col: &[f64], a: usize, b: usize) -> Segment {
    let (mut n, mut nv, mut nw) = (0.0_f64, 0.0_f64, 0.0_f64);
    for i in a..b {
        let c = col[i];
        n += c;
        let v = samples[i].v_los_kms;
        if v.is_finite() {
            nv += c * v;
            nw += c;
        }
    }
    (a, b, n, nv, nw)
}

/// Column-weighted mean velocity of a segment; `None` when no cell has a finite v_los
/// or when the weighted sum overflows.
fn mean_v(s: &Segment) -> Option<f64> {
    if s.4 > 0.0 && s.4.is_finite() && s.3.is_finite() {
        let v = s.3 / s.4;
        v.is_finite().then_some(v)
    } else {
        None
    }
}

/// One SALSA `_sensible_combination` step. `old` (earlier absorbers) and `new` (this
/// pass's pieces) are disjoint and sorted. Walk them in ray order and join each segment
/// to the touching one before it unless their own mean velocities differ by more than
/// `dv`. Earlier absorbers are compared as whole segments, as in SALSA. Two segments
/// touch when every cell between them is marked `bridgeable` (zero path length, or
/// non-finite under [`NonFiniteCellPolicy::Bridge`]).
fn combine(old: &[Segment], new: &[Segment], dv: f64, bridgeable: &[bool]) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::with_capacity(old.len() + new.len());
    let (mut i, mut j) = (0, 0);
    let mut prev: Option<Segment> = None;
    while i < old.len() || j < new.len() {
        let s = if j == new.len() || (i < old.len() && old[i].0 < new[j].0) {
            i += 1;
            old[i - 1]
        } else {
            j += 1;
            new[j - 1]
        };
        let join = match (out.last(), prev) {
            (Some(last), Some(p)) if bridgeable[last.1..s.0].iter().all(|&b| b) => {
                match (mean_v(&p), mean_v(&s)) {
                    (Some(va), Some(vb)) => (va - vb).abs() <= dv,
                    _ => true,
                }
            }
            _ => false,
        };
        match out.last_mut() {
            Some(last) if join => {
                last.1 = s.1;
                last.2 += s.2;
                last.3 += s.3;
                last.4 += s.4;
            }
            _ => out.push(s),
        }
        prev = Some(s);
    }
    out
}

/// Absorber summary; a non-finite input drops out of that quantity's mean.
/// Single static-dispatch pass over `a..b`, reusing precomputed `(n, nv, nw)` from `seg`.
/// Falls back to `max_c`-rescaled weights if any sum overflows `f64`.
fn summarize(samples: &[RayCellSample], col: &[f64], ion: IonId, seg: &Segment) -> Absorber {
    let &(a, b, n, _, _) = seg;
    let slice_s = &samples[a..b];
    let slice_c = &col[a..b];
    // No finite v_los at all: report 0 rather than NaN (JSON has no NaN).
    let mut v = mean_v(seg).unwrap_or(0.0);
    let mut log_n = if n > 0.0 && n.is_finite() {
        n.log10()
    } else {
        f64::NAN
    };
    let (mut sum_var, mut w_var) = (0.0_f64, 0.0_f64);
    let (mut sum_t, mut w_t) = (0.0_f64, 0.0_f64);
    let (mut sum_nh, mut w_nh) = (0.0_f64, 0.0_f64);
    let (mut sum_z, mut w_z) = (0.0_f64, 0.0_f64);
    for (s, &c) in slice_s.iter().zip(slice_c) {
        if s.v_los_kms.is_finite() {
            let dv = s.v_los_kms - v;
            sum_var += c * dv * dv;
            w_var += c;
        }
        if s.temp_k.is_finite() {
            sum_t += c * s.temp_k.max(1.0).log10();
            w_t += c;
        }
        if s.nh_cm3.is_finite() {
            sum_nh += c * s.nh_cm3.max(1e-30).log10();
            w_nh += c;
        }
        if s.z_zsun.is_finite() {
            sum_z += c * s.z_zsun.max(1e-10).log10();
            w_z += c;
        }
    }
    let needs_rescale = !log_n.is_finite()
        || !seg.3.is_finite()
        || !seg.4.is_finite()
        || !sum_var.is_finite()
        || !w_var.is_finite()
        || !sum_t.is_finite()
        || !w_t.is_finite()
        || !sum_nh.is_finite()
        || !w_nh.is_finite()
        || !sum_z.is_finite()
        || !w_z.is_finite();
    if needs_rescale {
        let max_c = slice_c.iter().copied().fold(0.0_f64, f64::max);
        if max_c > 0.0 && max_c.is_finite() {
            let mut n_scaled = 0.0_f64;
            let (mut nv, mut nw) = (0.0_f64, 0.0_f64);
            (sum_t, w_t) = (0.0, 0.0);
            (sum_nh, w_nh) = (0.0, 0.0);
            (sum_z, w_z) = (0.0, 0.0);
            for (s, &c) in slice_s.iter().zip(slice_c) {
                let cs = c / max_c;
                n_scaled += cs;
                if s.v_los_kms.is_finite() {
                    nv += cs * s.v_los_kms;
                    nw += cs;
                }
                if s.temp_k.is_finite() {
                    sum_t += cs * s.temp_k.max(1.0).log10();
                    w_t += cs;
                }
                if s.nh_cm3.is_finite() {
                    sum_nh += cs * s.nh_cm3.max(1e-30).log10();
                    w_nh += cs;
                }
                if s.z_zsun.is_finite() {
                    sum_z += cs * s.z_zsun.max(1e-10).log10();
                    w_z += cs;
                }
            }
            log_n = if n_scaled > 0.0 && n_scaled.is_finite() {
                max_c.log10() + n_scaled.log10()
            } else {
                0.0
            };
            v = if nw > 0.0 && nw.is_finite() && nv.is_finite() {
                let mv = nv / nw;
                if mv.is_finite() { mv } else { 0.0 }
            } else {
                0.0
            };
            (sum_var, w_var) = (0.0, 0.0);
            for (s, &c) in slice_s.iter().zip(slice_c) {
                if s.v_los_kms.is_finite() {
                    let cs = c / max_c;
                    let dv = s.v_los_kms - v;
                    let term = cs * dv * dv;
                    if term.is_finite() {
                        sum_var += term;
                        w_var += cs;
                    }
                }
            }
        }
    }
    let var = if w_var > 0.0 && w_var.is_finite() && sum_var.is_finite() {
        let q = sum_var / w_var;
        if q.is_finite() { q } else { 0.0 }
    } else {
        0.0
    };
    let s_start_raw = samples[a].s_kpc - 0.5 * samples[a].dl_kpc;
    let s_end_raw = samples[b - 1].s_kpc + 0.5 * samples[b - 1].dl_kpc;
    let finite_or = |num: f64, den: f64, fallback: f64| {
        if den > 0.0 && den.is_finite() && num.is_finite() {
            let q = num / den;
            if q.is_finite() { q } else { fallback }
        } else {
            fallback
        }
    };
    Absorber {
        ion: ion.spec().name.to_string(),
        sample_start: a,
        sample_end: b,
        s_start_kpc: if s_start_raw.is_finite() {
            s_start_raw
        } else {
            0.0
        },
        s_end_kpc: if s_end_raw.is_finite() {
            s_end_raw
        } else {
            0.0
        },
        log_n: if log_n.is_finite() { log_n } else { 0.0 },
        v_los_kms: if v.is_finite() { v } else { 0.0 },
        sigma_v_kms: var.max(0.0).sqrt(),
        log_t: finite_or(sum_t, w_t, 0.0),
        log_nh: finite_or(sum_nh, w_nh, -30.0),
        log_z: finite_or(sum_z, w_z, -10.0),
    }
}

/// SALSA `_cloud_method`: step `cut` from 0.999 down by 0.001 until the unmasked
/// ion number density sum above `cut * max(n)` reaches `frac` of the remaining sum.
fn salsa_cloud_method(dens: &[f64], masked: &[bool], frac: f64) -> Option<f64> {
    if !(frac > 0.0 && frac.is_finite()) {
        return None;
    }
    let eff_frac = frac.min(1.0);
    let mut total = 0.0_f64;
    let mut max_n = 0.0_f64;
    for (&d, &m) in dens.iter().zip(masked) {
        if !m && d.is_finite() && d > 0.0 {
            total += d;
            if d > max_n {
                max_n = d;
            }
        }
    }
    if total <= 0.0 || max_n <= 0.0 || !max_n.is_finite() {
        return None;
    }
    // Avoid `Inf / Inf = NaN` when huge finite densities sum past `f64::MAX`.
    let scale = if total.is_finite() { 1.0 } else { 1.0 / max_n };
    let eff_total = if total.is_finite() {
        total
    } else {
        dens.iter()
            .zip(masked)
            .filter(|&(&d, &m)| !m && d.is_finite() && d > 0.0)
            .map(|(&d, _)| d * scale)
            .sum()
    };
    if !(eff_total > 0.0 && eff_total.is_finite()) {
        return None;
    }
    let mut cut = 0.999_f64;
    let mut ratio = 0.001_f64;
    while ratio < eff_frac && cut > -0.001 {
        let level = cut * max_n;
        let part: f64 = dens
            .iter()
            .zip(masked)
            .filter(|&(&d, &m)| !m && d.is_finite() && d > level)
            .map(|(&d, _)| d * scale)
            .sum();
        ratio = part / eff_total;
        cut -= 0.001;
    }
    // Clamp strictly positive so `frac = 1.0` (where the post-loop decrement drives `cut`
    // to `-0.001`) never sweeps zero or non-finite vacuum cells into an absorber.
    let thresh = cut * max_n;
    Some(if thresh > 0.0 && thresh.is_finite() {
        thresh
    } else {
        f64::MIN_POSITIVE
    })
}

/// SALSA `_identify_intervals`: contiguous runs of cells with `dens[i] >= cutoff`.
/// Does not bridge `dl == 0` cells (matching SALSA); cleanly includes the final ray cell
/// if an absorber touches the ray boundary.
fn salsa_identify_intervals(dens: &[f64], cutoff: f64) -> Vec<(usize, usize)> {
    if !cutoff.is_finite() || cutoff <= 0.0 {
        return Vec::new();
    }
    let mut intervals = Vec::new();
    let mut in_absorber = false;
    let mut start = 0usize;
    for (i, &raw) in dens.iter().enumerate() {
        let val = if raw.is_finite() { raw } else { 0.0 };
        if in_absorber && val < cutoff {
            in_absorber = false;
            intervals.push((start, i));
        } else if !in_absorber && val >= cutoff {
            in_absorber = true;
            start = i;
        }
    }
    if in_absorber {
        intervals.push((start, dens.len()));
    }
    intervals
}

/// SALSA `_sensible_combination` (`biboyd/SALSA` 5fa2162): builds the `points` list
/// `[curr_b, b_1, e_1, ..., curr_e]` for each enclosing `curr` interval, computes
/// gas-density × `dl` weighted mean velocities for each sub-interval (producing `NaN`
/// on empty `0/0` segments between touching earlier absorbers, which never satisfies
/// `|dv| > velocity_res` and therefore re-joins them).
fn salsa_sensible_combination(
    prev: &[(usize, usize)],
    curr: &[(usize, usize)],
    samples: &[RayCellSample],
    gas_col: &[f64],
    dv: f64,
) -> Vec<(usize, usize)> {
    if prev.is_empty() {
        return curr.to_vec();
    }
    let mut new_intervals: Vec<(usize, usize)> = prev.to_vec();
    for &(curr_b, curr_e) in curr {
        let overlap: Vec<(usize, usize)> = prev
            .iter()
            .copied()
            .filter(|&(b, e)| curr_b <= b && curr_e >= b && curr_b <= e && curr_e >= e)
            .collect();
        if overlap.is_empty() {
            new_intervals.push((curr_b, curr_e));
        } else {
            let mut points = Vec::with_capacity(2 + 2 * overlap.len());
            points.push(curr_b);
            for &(b, e) in &overlap {
                if let Some(pos) = new_intervals.iter().position(|&x| x == (b, e)) {
                    new_intervals.remove(pos);
                }
                points.push(b);
                points.push(e);
            }
            points.push(curr_e);

            let mut avg_v: Vec<(f64, usize, usize)> = Vec::with_capacity(points.len() - 1);
            for w in points.windows(2) {
                let (p1, p2) = (w[0], w[1]);
                let (mut num, mut den) = (0.0_f64, 0.0_f64);
                if p1 < p2 {
                    for (s, &wt) in samples[p1..p2].iter().zip(&gas_col[p1..p2]) {
                        let v = s.v_los_kms;
                        if v.is_finite() {
                            num += wt * v;
                            den += wt;
                        }
                    }
                }
                let vel = if den > 0.0 { num / den } else { f64::NAN };
                avg_v.push((vel, p1, p2));
            }

            let mut start_b = curr_b;
            let last_pair = avg_v.len() - 2;
            for k in 0..=last_pair {
                let (va, _, end_a) = avg_v[k];
                let (vb, next_b, _) = avg_v[k + 1];
                if (va - vb).abs() > dv {
                    if start_b < end_a {
                        new_intervals.push((start_b, end_a));
                    }
                    start_b = next_b;
                }
                if k == last_pair && start_b < curr_e {
                    new_intervals.push((start_b, curr_e));
                }
            }
        }
    }
    new_intervals.sort_unstable_by_key(|&(b, _)| b);
    new_intervals
}

fn spice_extract_salsa_compat(
    samples: &[RayCellSample],
    ion: IonId,
    cfg: &SpiceConfig,
) -> SpiceExtractReport {
    let n = samples.len();
    let k = ion.index();
    let (col, dens, _non_finite, non_finite_cells_skipped) = cell_columns_and_densities(samples, k);
    let gas_col: Vec<f64> = samples
        .iter()
        .map(|s| {
            let g = s.nh_cm3 * s.dl_kpc;
            if s.nh_cm3 > 0.0 && s.dl_kpc > 0.0 && g.is_finite() && g > 0.0 {
                g
            } else {
                0.0
            }
        })
        .collect();

    let log_n_min = cfg.log_n_min_for(ion);
    let n_min = 10f64.powf(log_n_min);
    let mut masked = vec![false; n];
    let mut curr_col: f64 = col.iter().sum();
    let mut intervals: Vec<(usize, usize)> = Vec::new();

    for _ in 0..=n {
        if curr_col <= n_min {
            break;
        }
        let Some(thresh) = salsa_cloud_method(&dens, &masked, cfg.frac) else {
            break;
        };
        let curr_intervals = salsa_identify_intervals(&dens, thresh);
        intervals = salsa_sensible_combination(
            &intervals,
            &curr_intervals,
            samples,
            &gas_col,
            cfg.velocity_res_kms,
        );
        let mut newly_masked = false;
        for (&raw, m) in dens.iter().zip(masked.iter_mut()) {
            let d = if raw.is_finite() { raw } else { 0.0 };
            if d >= thresh {
                if !*m {
                    newly_masked = true;
                }
                *m = true;
            }
        }
        if !newly_masked {
            break;
        }
        curr_col = col
            .iter()
            .zip(&masked)
            .filter_map(|(&c, &m)| (!m).then_some(c))
            .sum();
    }

    let absorbers = intervals
        .into_iter()
        .filter_map(|(a, b)| {
            if a >= b {
                return None;
            }
            let seg = segment(samples, &col, a, b);
            (seg.2 > 0.0 && seg.2.log10() > log_n_min)
                .then(|| summarize(samples, &col, ion, &seg))
        })
        .collect();

    SpiceExtractReport {
        absorbers,
        non_finite_cells_skipped,
    }
}

/// Extract SPICE absorbers of one ion from ordered ray samples, returning both the
/// absorber catalog and the count of non-finite (`NaN`/`Inf`) cells skipped.
pub fn spice_extract_with_report(
    samples: &[RayCellSample],
    ion: IonId,
    cfg: &SpiceConfig,
) -> SpiceExtractReport {
    let n = samples.len();
    let log_n_min = cfg.log_n_min_for(ion);
    if n == 0
        || !(cfg.frac > 0.0 && cfg.frac.is_finite())
        || !(cfg.velocity_res_kms >= 0.0 && cfg.velocity_res_kms.is_finite())
        || !log_n_min.is_finite()
    {
        return SpiceExtractReport::default();
    }
    if cfg.salsa_compat {
        return spice_extract_salsa_compat(samples, ion, cfg);
    }
    let k = ion.index();
    let (col, dens, non_finite, non_finite_cells_skipped) = cell_columns_and_densities(samples, k);
    let n_min = 10f64.powf(log_n_min);

    let mut masked: Vec<bool> = col.iter().map(|&c| c <= 0.0).collect();
    let bridge_non_finite = cfg.non_finite_cells == NonFiniteCellPolicy::Bridge;
    let bridgeable: Vec<bool> = samples
        .iter()
        .zip(&non_finite)
        .map(|(s, &nf)| s.dl_kpc == 0.0 || (bridge_non_finite && nf))
        .collect();
    let mut absorbers: Vec<Segment> = Vec::new();
    // Sort once, densest first; `retain` keeps the order, so each pass is O(n).
    let mut free: Vec<usize> = (0..n).filter(|&i| !masked[i]).collect();
    free.sort_unstable_by(|&a, &b| dens[b].total_cmp(&dens[a]));
    let mut scan_lo = 0usize;
    let mut scan_hi = n;
    // Every pass masks at least the densest free cell, so n passes always suffice.
    for _ in 0..n {
        let mut remaining = 0.0_f64;
        free.retain(|&i| {
            if !masked[i] {
                remaining += col[i];
                true
            } else {
                false
            }
        });
        if free.is_empty() || remaining < n_min {
            break;
        }
        let target = cfg.frac * remaining;
        let mut acc = 0.0;
        let mut cutoff = dens[free[0]];
        for &i in &free {
            acc += col[i];
            cutoff = dens[i];
            if acc >= target {
                break;
            }
        }
        while scan_lo < scan_hi && masked[scan_lo] {
            scan_lo += 1;
        }
        while scan_hi > scan_lo && masked[scan_hi - 1] {
            scan_hi -= 1;
        }
        let mut new: Vec<Segment> = Vec::new();
        let mut i = scan_lo;
        while i < scan_hi {
            if masked[i] || dens[i] < cutoff {
                i += 1;
                continue;
            }
            let start = i;
            while i < scan_hi && !masked[i] && dens[i] >= cutoff {
                i += 1;
            }
            new.push(segment(samples, &col, start, i));
        }
        for &(a, b, ..) in &new {
            masked[a..b].fill(true);
        }
        absorbers = combine(&absorbers, &new, cfg.velocity_res_kms, &bridgeable);
    }

    let absorbers = absorbers
        .iter()
        .filter(|m| m.2 > 0.0 && m.2 >= n_min)
        .map(|m| summarize(samples, &col, ion, m))
        .collect();
    SpiceExtractReport {
        absorbers,
        non_finite_cells_skipped,
    }
}

/// Extract SPICE absorbers of one ion from ordered ray samples.
pub fn spice_extract(samples: &[RayCellSample], ion: IonId, cfg: &SpiceConfig) -> Vec<Absorber> {
    spice_extract_with_report(samples, ion, cfg).absorbers
}

/// Extract absorbers for several ions in parallel, in the order of `ions`, along with the
/// total number of non-finite cell-ion samples skipped.
pub fn spice_extract_ions_with_report(
    samples: &[RayCellSample],
    ions: &[IonId],
    cfg: &SpiceConfig,
) -> SpiceExtractReport {
    let reports: Vec<SpiceExtractReport> = ions
        .par_iter()
        .map(|&ion| spice_extract_with_report(samples, ion, cfg))
        .collect();
    let total_abs: usize = reports.iter().map(|r| r.absorbers.len()).sum();
    let mut absorbers = Vec::with_capacity(total_abs);
    let mut non_finite_cells_skipped = 0usize;
    for r in reports {
        non_finite_cells_skipped += r.non_finite_cells_skipped;
        absorbers.extend(r.absorbers);
    }
    SpiceExtractReport {
        absorbers,
        non_finite_cells_skipped,
    }
}

/// Extract absorbers for several ions in parallel, in the order of `ions`.
pub fn spice_extract_ions(
    samples: &[RayCellSample],
    ions: &[IonId],
    cfg: &SpiceConfig,
) -> Vec<Absorber> {
    spice_extract_ions_with_report(samples, ions, cfg).absorbers
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;

    /// 100 cells of 1 kpc; HI density `n` in the given cell ranges, zero elsewhere.
    fn ray(slabs: &[(usize, usize, f64, f64)]) -> Vec<RayCellSample> {
        (0..100)
            .map(|i| {
                let mut ion_densities = [0.0; NUM_IONS];
                let mut v = 0.0;
                for &(a, b, n, vel) in slabs {
                    if (a..b).contains(&i) {
                        ion_densities[IonId::HI.index()] = n;
                        v = vel;
                    }
                }
                RayCellSample {
                    s_kpc: i as f64 + 0.5,
                    dl_kpc: 1.0,
                    v_los_kms: v,
                    nh_cm3: 1e-3,
                    temp_k: 1e4,
                    z_zsun: 0.1,
                    cell_index: i,
                    ion_densities,
                }
            })
            .collect()
    }

    fn total_column(samples: &[RayCellSample]) -> f64 {
        cell_columns(samples, IonId::HI.index()).iter().sum()
    }

    #[test]
    fn one_slab_gives_one_absorber_with_exact_column() {
        let s = ray(&[(40, 46, 1e-8, 25.0)]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        let a = &abs[0];
        assert_eq!((a.sample_start, a.sample_end), (40, 46));
        assert!((a.s_start_kpc - 40.0).abs() < 1e-12 && (a.s_end_kpc - 46.0).abs() < 1e-12);
        // N = n dl = 1e-8 cm^-3 * 6 kpc
        let expected = (1e-8 * 6.0 * KPC_TO_CM).log10();
        assert!((a.log_n - expected).abs() < 1e-12);
        assert!((a.v_los_kms - 25.0).abs() < 1e-12 && a.sigma_v_kms < 1e-9);
        assert!((a.log_t - 4.0).abs() < 1e-12 && (a.log_nh + 3.0).abs() < 1e-12);
    }

    #[test]
    fn two_separated_slabs_give_two_absorbers() {
        let s = ray(&[(10, 15, 1e-8, -50.0), (70, 75, 3e-9, 80.0)]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 2);
        assert_eq!((abs[0].sample_start, abs[0].sample_end), (10, 15));
        assert_eq!((abs[1].sample_start, abs[1].sample_end), (70, 75));
        assert!((abs[0].v_los_kms + 50.0).abs() < 1e-9 && (abs[1].v_los_kms - 80.0).abs() < 1e-9);
        let sum: f64 = abs.iter().map(|a| 10f64.powf(a.log_n)).sum();
        assert!((sum / total_column(&s) - 1.0).abs() < 1e-12);
    }

    #[test]
    fn touching_pieces_merge_only_within_velocity_res() {
        // Dense core with a weaker wing: the wing is picked up on a later pass and
        // touches the core, so velocity alone decides whether they are one absorber.
        let close = ray(&[(40, 45, 1e-8, 0.0), (45, 50, 1e-9, 5.0)]);
        let far = ray(&[(40, 45, 1e-8, 0.0), (45, 50, 1e-9, 100.0)]);
        let cfg = SpiceConfig::default();
        let a = spice_extract(&close, IonId::HI, &cfg);
        assert_eq!(a.len(), 1);
        assert_eq!((a[0].sample_start, a[0].sample_end), (40, 50));
        let b = spice_extract(&far, IonId::HI, &cfg);
        assert_eq!(b.len(), 2);
        assert_eq!((b[1].sample_start, b[1].sample_end), (45, 50));
    }

    #[test]
    fn absorber_columns_never_exceed_total_and_weak_gas_is_dropped() {
        let mut s = ray(&[(20, 24, 1e-8, 0.0), (60, 63, 2e-9, 40.0)]);
        // Diffuse floor well below threshold in every other cell.
        for c in s.iter_mut() {
            let n = &mut c.ion_densities[IonId::HI.index()];
            if *n == 0.0 {
                *n = 1e-14;
            }
        }
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        let sum: f64 = abs.iter().map(|a| 10f64.powf(a.log_n)).sum();
        assert!(sum <= total_column(&s));
        assert!(abs.iter().all(|a| a.log_n >= 12.5));
        assert_eq!(abs.len(), 2);

        let weak = ray(&[(30, 31, 1e-12, 0.0)]);
        assert!(spice_extract(&weak, IonId::HI, &SpiceConfig::default()).is_empty());
        assert!(spice_extract(&[], IonId::HI, &SpiceConfig::default()).is_empty());
    }

    #[test]
    fn low_frac_still_extracts_down_to_log_n_min() {
        // 150 cells with HI density falling by 0.8 per cell from N ~ 1e21: each cell
        // holds 20% of what is left, so frac = 0.1 masks one cell per pass and needs
        // ~88 passes before the remainder drops below 10^12.5.
        let mut s = ray(&[]);
        s.extend(ray(&[]).into_iter().take(50).map(|mut c| {
            c.s_kpc += 100.0;
            c
        }));
        for (i, c) in s.iter_mut().enumerate() {
            c.ion_densities[IonId::HI.index()] = 0.065 * 0.8f64.powi(i as i32);
        }
        let cfg = SpiceConfig {
            frac: 0.1,
            ..Default::default()
        };
        assert!(cfg.validate().is_ok());
        let abs = spice_extract(&s, IonId::HI, &cfg);
        assert_eq!(abs.len(), 1);
        let total = total_column(&s);
        assert!(total > 1e20);
        let missed = total - 10f64.powf(abs[0].log_n);
        assert!(missed < 10f64.powf(12.5), "left {missed:e} unextracted");
    }

    #[test]
    fn extracted_pieces_below_log_n_min_are_dropped() {
        // Two separate weak slabs at 0.6 N_min each: together they pass the
        // remaining-column check, so both are extracted, then each is dropped.
        let n_cell = 0.6 * 10f64.powf(12.5) / KPC_TO_CM;
        let s = ray(&[(20, 21, n_cell, 0.0), (60, 61, n_cell, 200.0)]);
        assert!(spice_extract(&s, IonId::HI, &SpiceConfig::default()).is_empty());
        // Touching at the same velocity, they merge into one 1.2 N_min absorber.
        let t = ray(&[(20, 21, n_cell, 0.0), (21, 22, n_cell, 0.0)]);
        let abs = spice_extract(&t, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        assert!((abs[0].log_n - (1.2f64 * 10f64.powf(12.5)).log10()).abs() < 1e-12);
    }

    #[test]
    fn multi_ion_keeps_ion_order_and_config_validates() {
        let s = ray(&[(10, 15, 1e-8, 0.0)]);
        let abs = spice_extract_ions(&s, &[IonId::OVI, IonId::HI], &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        assert_eq!(abs[0].ion, "HI");
        assert!(SpiceConfig::default().validate().is_ok());
        for bad in [
            SpiceConfig {
                frac: 0.0,
                ..Default::default()
            },
            SpiceConfig {
                frac: 0.05,
                ..Default::default()
            },
            SpiceConfig {
                frac: f64::NAN,
                ..Default::default()
            },
            SpiceConfig {
                velocity_res_kms: -1.0,
                ..Default::default()
            },
            SpiceConfig {
                log_n_min: Some(LogNMin::All(f64::INFINITY)),
                ..Default::default()
            },
        ] {
            assert!(bad.validate().is_err());
        }
    }

    /// Mirror a ray: sample i takes the values of sample n-1-i, path stays increasing.
    fn reversed(s: &[RayCellSample]) -> Vec<RayCellSample> {
        let n = s.len();
        (0..n)
            .map(|i| RayCellSample {
                s_kpc: s[i].s_kpc,
                dl_kpc: s[n - 1 - i].dl_kpc,
                cell_index: i,
                ..s[n - 1 - i].clone()
            })
            .collect()
    }

    fn ranges(abs: &[Absorber]) -> Vec<(usize, usize)> {
        abs.iter().map(|a| (a.sample_start, a.sample_end)).collect()
    }

    #[test]
    fn merge_compares_neighbouring_segments_not_a_running_mean() {
        // Audit trace: A (N=1e13, v=0), B (5e13, v=9), C (1e15, v=18), one cell each.
        // C is cut in pass 1, B joins C (|9-18| <= 10), A stays apart (|0-17.6| > 10).
        let per_cell = |nn: f64| nn / KPC_TO_CM;
        let s = ray(&[
            (40, 41, per_cell(1e13), 0.0),
            (41, 42, per_cell(5e13), 9.0),
            (42, 43, per_cell(1e15), 18.0),
        ]);
        let fwd = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&fwd), vec![(40, 41), (41, 43)]);
        let rev = spice_extract(&reversed(&s), IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&rev), vec![(57, 59), (59, 60)]);
        assert!(
            (fwd[0].log_n - rev[1].log_n).abs() < 1e-12
                && (fwd[1].log_n - rev[0].log_n).abs() < 1e-12
        );
    }

    #[test]
    fn earlier_split_survives_a_later_enclosing_cut() {
        // Passes cut C (1e15, v=18), then B (1e14, v=9, joins C), then A (2e13, v=0,
        // split from BC at 17.2 km/s), then D (4e12, v=0, joins A). The pass-4 cut
        // encloses A and BC; they stay split (SALSA's 0/0 segment would re-join them).
        let per_cell = |nn: f64| nn / KPC_TO_CM;
        let s = ray(&[
            (39, 40, per_cell(4e12), 0.0),
            (40, 41, per_cell(2e13), 0.0),
            (41, 42, per_cell(1e14), 9.0),
            (42, 43, per_cell(1e15), 18.0),
        ]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&abs), vec![(39, 41), (41, 43)]);
    }

    #[test]
    fn catalog_is_ray_direction_invariant_on_a_many_tier_ray() {
        // Deterministic LCG: log-uniform densities over 4 dex, ~20% empty cells, v a random
        // walk with +-12 km/s steps. The walk makes long chains of near-velocity pieces, where
        // the old running-mean merge broke the symmetry on most seeds (uniform v rarely did).
        for seed in 0..20u64 {
            let mut state = 0x2545_f491_4f6c_dd1d_u64 ^ seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut rnd = || {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                (state >> 11) as f64 / (1u64 << 53) as f64
            };
            let mut s = ray(&[]);
            let mut v = 0.0;
            for c in s.iter_mut() {
                let empty = rnd() < 0.2;
                let dens = 10f64.powf(-12.0 + 4.0 * rnd());
                c.ion_densities[IonId::HI.index()] = if empty { 0.0 } else { dens };
                v += -12.0 + 24.0 * rnd();
                c.v_los_kms = v;
            }
            assert_direction_invariant(&s, seed);
        }
    }

    fn assert_direction_invariant(s: &[RayCellSample], seed: u64) {
        for frac in [0.8, 0.5, 0.1] {
            let cfg = SpiceConfig {
                frac,
                ..Default::default()
            };
            let fwd = spice_extract(s, IonId::HI, &cfg);
            let rev = spice_extract(&reversed(s), IonId::HI, &cfg);
            assert!(
                fwd.len() > 3,
                "seed {seed} frac {frac}: want a non-trivial catalog, got {}",
                fwd.len()
            );
            let mirrored: Vec<(usize, usize)> = rev
                .iter()
                .rev()
                .map(|a| (100 - a.sample_end, 100 - a.sample_start))
                .collect();
            assert_eq!(ranges(&fwd), mirrored, "seed {seed} frac {frac}");
            for (f, r) in fwd.iter().zip(rev.iter().rev()) {
                assert!(
                    (f.log_n - r.log_n).abs() < 1e-12 && (f.v_los_kms - r.v_los_kms).abs() < 1e-9
                );
            }
        }
    }

    #[test]
    fn velocity_difference_equal_to_resolution_merges() {
        // SALSA splits only when |dv| > velocity_res.
        let at = |v: f64| ray(&[(40, 45, 1e-8, 0.0), (45, 46, 2e-9, v)]);
        let cfg = SpiceConfig::default();
        assert_eq!(
            ranges(&spice_extract(&at(10.0), IonId::HI, &cfg)),
            vec![(40, 46)]
        );
        assert_eq!(
            ranges(&spice_extract(&at(10.001), IonId::HI, &cfg)),
            vec![(40, 45), (45, 46)]
        );
    }

    #[test]
    fn zero_path_cell_does_not_split_a_cloud() {
        // Audit trace: cell 45 of a 40..50 slab has dl = 0, so it holds no column and is
        // masked. Each half (5 and 4 cells) is below N_min, the 9 cells together are not.
        let c = 0.5e12;
        let mut s = ray(&[(40, 50, c / KPC_TO_CM, 25.0)]);
        s[45].dl_kpc = 0.0;
        let want = (9.0 * c).log10();
        assert!(5.0 * c < 10f64.powf(12.5) && want >= 12.5);
        let fwd = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&fwd), vec![(40, 50)]);
        assert!((fwd[0].log_n - want).abs() < 1e-12);
        assert!((fwd[0].v_los_kms - 25.0).abs() < 1e-12);
        let rev = spice_extract(&reversed(&s), IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&rev), vec![(50, 60)]);
        assert!((rev[0].log_n - want).abs() < 1e-12);

        // The bridged pieces still go through the velocity test.
        let mut s = ray(&[(40, 45, 1e-8, 0.0), (45, 46, 1e-9, 0.0), (46, 51, 1e-8, 200.0)]);
        s[45].dl_kpc = 0.0;
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&abs), vec![(40, 45), (46, 51)]);

        // An empty cell with real path length still separates clouds at one velocity.
        let s = ray(&[(40, 45, 1e-8, 0.0), (46, 51, 1e-8, 0.0)]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&abs), vec![(40, 45), (46, 51)]);
    }

    #[test]
    fn log_n_min_map_sets_one_ion_and_keeps_the_others() {
        // One cell each: Si III at log N 12.5 (default limit 13), O VI at 12.7 (default 12.8).
        let mut s = ray(&[]);
        s[20].ion_densities[IonId::SiIII.index()] = 10f64.powf(12.5) / KPC_TO_CM;
        s[60].ion_densities[IonId::OVI.index()] = 10f64.powf(12.7) / KPC_TO_CM;
        let ions = [IonId::SiIII, IonId::OVI];
        let run = |json: &str| {
            let cfg: SpiceConfig = serde_json::from_str(json).unwrap();
            assert!(cfg.validate().is_ok(), "{json}");
            spice_extract_ions(&s, &ions, &cfg)
                .iter()
                .map(|a| a.ion.clone())
                .collect::<Vec<_>>()
        };
        assert!(run("{}").is_empty());
        assert_eq!(run(r#"{"log_n_min": {"SiIII": 12.2}}"#), vec!["SiIII"]);
        assert_eq!(run(r#"{"absorber_min": {"Si III": 12.2}}"#), vec!["SiIII"]);
        assert_eq!(run(r#"{"log_n_min": 12.2}"#), vec!["SiIII", "OVI"]);

        let cfg: SpiceConfig = serde_json::from_str(r#"{"log_n_min": {"SiIII": 12.2}}"#).unwrap();
        assert_eq!(cfg.log_n_min_for(IonId::SiIII), 12.2);
        assert_eq!(cfg.log_n_min_for(IonId::OVI), default_log_n_min(IonId::OVI));
        // A single number still serialises as a number.
        let one = SpiceConfig {
            log_n_min: Some(LogNMin::All(13.5)),
            ..Default::default()
        };
        assert_eq!(serde_json::to_value(&one).unwrap()["log_n_min"], 13.5);

        for bad in [
            r#"{"log_n_min": {"SiIIII": 12}}"#,
            r#"{"log_n_min": {"SiIII": 30}}"#,
            r#"{"log_n_min": {"SiIII": 12, "Si III": 12.5}}"#,
        ] {
            let cfg: SpiceConfig = serde_json::from_str(bad).unwrap();
            assert!(cfg.validate().is_err(), "{bad} must be rejected");
        }
    }

    #[test]
    fn non_finite_cell_values_drop_out_of_their_means() {
        let mut s = ray(&[(40, 46, 1e-8, 25.0)]);
        s[43].v_los_kms = f64::NAN;
        s[44].temp_k = f64::NAN;
        s[42].nh_cm3 = f64::INFINITY;
        s[41].z_zsun = f64::NAN;
        let a = &spice_extract(&s, IonId::HI, &SpiceConfig::default())[0];
        assert!((a.v_los_kms - 25.0).abs() < 1e-12 && a.sigma_v_kms < 1e-9);
        assert!(
            (a.log_t - 4.0).abs() < 1e-12
                && (a.log_nh + 3.0).abs() < 1e-12
                && (a.log_z + 1.0).abs() < 1e-12
        );
        // The column itself is unaffected.
        assert!((a.log_n - (1e-8 * 6.0 * KPC_TO_CM).log10()).abs() < 1e-12);

        // No finite velocity anywhere: defined, finite output instead of NaN.
        for c in s.iter_mut() {
            c.v_los_kms = f64::NAN;
        }
        let a = &spice_extract(&s, IonId::HI, &SpiceConfig::default())[0];
        assert_eq!((a.v_los_kms, a.sigma_v_kms), (0.0, 0.0));
        assert_eq!((a.sample_start, a.sample_end), (40, 46));
    }

    #[test]
    fn config_accepts_salsa_names_and_rejects_unknown_keys() {
        let cfg: SpiceConfig =
            serde_json::from_str(r#"{"velocity_res": 20, "absorber_min": 13.5}"#).unwrap();
        assert_eq!(
            (cfg.frac, cfg.velocity_res_kms, cfg.log_n_min),
            (0.8, 20.0, Some(LogNMin::All(13.5)))
        );
        let cfg: SpiceConfig = serde_json::from_str(r#"{"velocity_res_kms": 5}"#).unwrap();
        assert_eq!(cfg.velocity_res_kms, 5.0);
        for bad in [r#"{"velocity_rez": 20}"#, r#"{"fraction": 0.5}"#] {
            assert!(
                serde_json::from_str::<SpiceConfig>(bad).is_err(),
                "{bad} must be rejected"
            );
        }
        // Serialisation keeps the canonical names.
        let v = serde_json::to_value(SpiceConfig::default()).unwrap();
        assert!(v.get("velocity_res_kms").is_some() && v.get("velocity_res").is_none());
    }

    #[test]
    fn test_wave98a_absorbers_golden_parity() {
        let mut samples = ray(&[(15, 22, 2.5e-8, -35.0), (22, 28, 4.0e-9, -31.0), (60, 68, 9.0e-9, 72.0)]);
        for (i, s) in samples.iter_mut().enumerate() {
            s.temp_k = 1.0e4 * (1.0 + 0.1 * (i as f64));
            s.nh_cm3 = 1.0e-3 * (1.0 + 0.02 * (i as f64));
            s.z_zsun = 0.1 + 0.005 * (i as f64);
            s.v_los_kms += 0.3 * ((i % 5) as f64 - 2.0);
        }
        let cfg = SpiceConfig::default();
        let abs = spice_extract(&samples, IonId::HI, &cfg);
        assert_eq!(abs.len(), 2);

        let col = cell_columns(&samples, IonId::HI.index());
        for a in &abs {
            let n: f64 = col[a.sample_start..a.sample_end].iter().sum();
            let v: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].v_los_kms)
                .sum::<f64>()
                / n;
            let var: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * (samples[i].v_los_kms - v).powi(2))
                .sum::<f64>()
                / n;
            let log_t: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].temp_k.log10())
                .sum::<f64>()
                / n;
            let log_nh: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].nh_cm3.log10())
                .sum::<f64>()
                / n;
            let log_z: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].z_zsun.log10())
                .sum::<f64>()
                / n;
            assert!((a.log_n - n.log10()).abs() <= 1e-12);
            assert!((a.v_los_kms - v).abs() <= 1e-12);
            assert!((a.sigma_v_kms - var.sqrt()).abs() <= 1e-12);
            assert!((a.log_t - log_t).abs() <= 1e-12);
            assert!((a.log_nh - log_nh).abs() <= 1e-12);
            assert!((a.log_z - log_z).abs() <= 1e-12);
        }
    }

    #[test]
    fn test_w146_684_scan_window_and_fused_summarize_nonfinite_parity() {
        // Ray with leading/trailing masked regions (exercises [scan_lo, scan_hi) narrowing)
        // plus non-finite T/nH/Z/v_los cells to verify exact fused summarize parity.
        let mut samples = ray(&[
            (20, 26, 2.0e-8, -40.0),
            (26, 30, 3.0e-9, -36.0),
            (70, 76, 1.0e-8, 85.0),
        ]);
        for (i, s) in samples.iter_mut().enumerate() {
            s.temp_k = 1.0e4 * 10f64.powf(0.02 * (i % 15) as f64);
            s.nh_cm3 = 1.0e-4 * 10f64.powf(0.08 * (i % 10) as f64);
            s.z_zsun = 0.05 + 0.03 * (i % 8) as f64;
        }
        samples[22].v_los_kms = f64::NAN;
        samples[23].temp_k = f64::INFINITY;
        samples[72].nh_cm3 = f64::NAN;
        samples[73].z_zsun = f64::NEG_INFINITY;
        samples[3].ion_densities[IonId::HI.index()] = f64::NAN;

        let got = spice_extract(&samples, IonId::HI, &SpiceConfig::default());
        assert_eq!(got.len(), 2);

        let col = cell_columns(&samples, IonId::HI.index());
        for a in &got {
            let (st, en) = (a.sample_start, a.sample_end);
            let n: f64 = col[st..en].iter().sum();
            let (nv, nw): (f64, f64) = (st..en)
                .filter(|&i| samples[i].v_los_kms.is_finite())
                .fold((0.0, 0.0), |(s, w), i| {
                    (s + col[i] * samples[i].v_los_kms, w + col[i])
                });
            let v = if nw > 0.0 { nv / nw } else { 0.0 };
            let (sv, wv): (f64, f64) = (st..en)
                .filter(|&i| samples[i].v_los_kms.is_finite())
                .fold((0.0, 0.0), |(s, w), i| {
                    let dv = samples[i].v_los_kms - v;
                    (s + col[i] * dv * dv, w + col[i])
                });
            let (st_sum, wt): (f64, f64) = (st..en)
                .filter(|&i| samples[i].temp_k.is_finite())
                .fold((0.0, 0.0), |(s, w), i| {
                    (s + col[i] * samples[i].temp_k.max(1.0).log10(), w + col[i])
                });
            let (snh, wnh): (f64, f64) = (st..en)
                .filter(|&i| samples[i].nh_cm3.is_finite())
                .fold((0.0, 0.0), |(s, w), i| {
                    (
                        s + col[i] * samples[i].nh_cm3.max(1e-30).log10(),
                        w + col[i],
                    )
                });
            let (sz, wz): (f64, f64) = (st..en)
                .filter(|&i| samples[i].z_zsun.is_finite())
                .fold((0.0, 0.0), |(s, w), i| {
                    (
                        s + col[i] * samples[i].z_zsun.max(1e-10).log10(),
                        w + col[i],
                    )
                });
            assert!((a.log_n - n.log10()).abs() <= 1e-12);
            assert!((a.v_los_kms - v).abs() <= 1e-12);
            assert!((a.sigma_v_kms - (sv / wv).max(0.0).sqrt()).abs() <= 1e-12);
            assert!((a.log_t - (st_sum / wt)).abs() <= 1e-12);
            assert!((a.log_nh - (snh / wnh)).abs() <= 1e-12);
            assert!((a.log_z - (sz / wz)).abs() <= 1e-12);
        }
    }

    #[test]
    fn nan_and_inf_ion_density_cells_bridge_without_splitting_and_report_count() {
        // Issue #1649: cell 45 of a 40..50 slab has real path length (dl = 1 kpc) and a
        // non-finite ion density. Each half (5 and 4 cells) is below N_min (10^12.5), while
        // the 9 valid cells together exceed N_min. Under the default Bridge policy, the cloud
        // is not spuriously split and non_finite_cells_skipped == 1.
        let c: f64 = 0.5e12;
        let want = (9.0 * c).log10();
        assert!(5.0 * c < 10f64.powf(12.5) && want >= 12.5);

        for bad_density in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e300] {
            let mut s = ray(&[(40, 50, c / KPC_TO_CM, 25.0)]);
            s[45].ion_densities[IonId::HI.index()] = bad_density;
            if bad_density == 1e300 {
                // Force product d * dl_kpc * KPC_TO_CM to overflow to +Inf.
                s[45].dl_kpc = 1e10;
            }
            let fwd = spice_extract_with_report(&s, IonId::HI, &SpiceConfig::default());
            assert_eq!(fwd.non_finite_cells_skipped, 1, "bad_density={bad_density}");
            assert_eq!(ranges(&fwd.absorbers), vec![(40, 50)]);
            assert!((fwd.absorbers[0].log_n - want).abs() < 1e-12);
            assert!((fwd.absorbers[0].v_los_kms - 25.0).abs() < 1e-12);

            // Ray-direction invariance under reversal.
            let rev = spice_extract_with_report(&reversed(&s), IonId::HI, &SpiceConfig::default());
            assert_eq!(rev.non_finite_cells_skipped, 1);
            assert_eq!(ranges(&rev.absorbers), vec![(50, 60)]);
            assert!((rev.absorbers[0].log_n - want).abs() < 1e-12);
        }

        // Bridged pieces still respect velocity_res_kms: distinct clouds at different
        // velocities separated by a NaN cell stay separate.
        let mut s = ray(&[(40, 45, 1e-8, 0.0), (45, 46, 1e-9, 0.0), (46, 51, 1e-8, 200.0)]);
        s[45].ion_densities[IonId::HI.index()] = f64::NAN;
        let rep = spice_extract_with_report(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.non_finite_cells_skipped, 1);
        assert_eq!(ranges(&rep.absorbers), vec![(40, 45), (46, 51)]);
    }

    #[test]
    fn non_finite_policy_split_preserves_split_and_reports_count() {
        let c = 0.5e12;
        let mut s = ray(&[(40, 50, c / KPC_TO_CM, 25.0)]);
        s[45].ion_densities[IonId::HI.index()] = f64::NAN;

        let split_cfg: SpiceConfig =
            serde_json::from_str(r#"{"non_finite_cells": "split"}"#).unwrap();
        assert_eq!(split_cfg.non_finite_cells, NonFiniteCellPolicy::Split);
        assert!(split_cfg.validate().is_ok());

        // Each half is below N_min, so splitting drops both halves while still reporting the bad cell.
        let rep = spice_extract_with_report(&s, IonId::HI, &split_cfg);
        assert_eq!(rep.non_finite_cells_skipped, 1);
        assert!(rep.absorbers.is_empty());

        // When both halves exceed N_min, Split yields two separate absorbers.
        let mut s2 = ray(&[(40, 50, 1e-8, 25.0)]);
        s2[45].ion_densities[IonId::HI.index()] = f64::INFINITY;
        let rep2 = spice_extract_with_report(&s2, IonId::HI, &split_cfg);
        assert_eq!(rep2.non_finite_cells_skipped, 1);
        assert_eq!(ranges(&rep2.absorbers), vec![(40, 45), (46, 50)]);

        // Invalid policy string is rejected by serde.
        assert!(serde_json::from_str::<SpiceConfig>(r#"{"non_finite_cells": "ignore"}"#).is_err());
        // Default config omits non_finite_cells from serialized JSON for backward compatibility.
        let v = serde_json::to_value(SpiceConfig::default()).unwrap();
        assert!(v.get("non_finite_cells").is_none());
    }

    #[test]
    fn non_finite_edge_cases_all_nan_boundaries_empty_gap_and_multi_ion() {
        // 1. All-NaN ray produces empty absorbers and counts every cell.
        let mut all_nan = ray(&[(40, 50, 1e-8, 0.0)]);
        for c in all_nan.iter_mut() {
            c.ion_densities[IonId::HI.index()] = f64::NAN;
        }
        let rep = spice_extract_with_report(&all_nan, IonId::HI, &SpiceConfig::default());
        assert!(rep.absorbers.is_empty());
        assert_eq!(rep.non_finite_cells_skipped, all_nan.len());

        // 2. NaN at cloud boundaries never expands sample_start / sample_end.
        let mut boundary = ray(&[(40, 46, 1e-8, 10.0)]);
        boundary[39].ion_densities[IonId::HI.index()] = f64::NAN;
        boundary[46].ion_densities[IonId::HI.index()] = f64::INFINITY;
        let rep = spice_extract_with_report(&boundary, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.non_finite_cells_skipped, 2);
        assert_eq!(ranges(&rep.absorbers), vec![(40, 46)]);

        // 3. Consecutive NaN cells inside a cloud bridge cleanly.
        let mut consec = ray(&[(40, 50, 1e-8, 10.0)]);
        consec[44].ion_densities[IonId::HI.index()] = f64::NAN;
        consec[45].ion_densities[IonId::HI.index()] = f64::INFINITY;
        let rep = spice_extract_with_report(&consec, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.non_finite_cells_skipped, 2);
        assert_eq!(ranges(&rep.absorbers), vec![(40, 50)]);

        // 4. NaN adjacent to a genuine finite zero-density cell still separates clouds.
        let mut with_empty = ray(&[(40, 44, 1e-8, 10.0), (46, 50, 1e-8, 10.0)]);
        with_empty[44].ion_densities[IonId::HI.index()] = f64::NAN;
        // cell 45 has finite density 0.0 and dl = 1.0 kpc -> genuine vacuum gap
        let rep = spice_extract_with_report(&with_empty, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.non_finite_cells_skipped, 1);
        assert_eq!(ranges(&rep.absorbers), vec![(40, 44), (46, 50)]);

        // 5. Negative finite dl is NOT bridged and NOT counted as non-finite (preserves #1647).
        let mut neg_dl = ray(&[(40, 50, 1e-8, 10.0)]);
        neg_dl[45].dl_kpc = -1.0;
        let rep = spice_extract_with_report(&neg_dl, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.non_finite_cells_skipped, 0);
        assert_eq!(ranges(&rep.absorbers), vec![(40, 45), (46, 50)]);

        // 6. Multi-ion report sums non_finite_cells_skipped across all requested ions.
        let mut multi = ray(&[(40, 46, 1e-8, 10.0)]);
        multi[42].ion_densities[IonId::HI.index()] = f64::NAN;
        multi[43].ion_densities[IonId::OVI.index()] = f64::INFINITY;
        multi[44].ion_densities[IonId::OVI.index()] = f64::NAN;
        let rep = spice_extract_ions_with_report(
            &multi,
            &[IonId::HI, IonId::OVI],
            &SpiceConfig::default(),
        );
        assert_eq!(rep.non_finite_cells_skipped, 3);
        assert_eq!(rep.absorbers.len(), 1);
        assert_eq!(rep.absorbers[0].ion, "HI");
    }

    #[test]
    fn salsa_compat_rejoins_touching_earlier_absorbers_via_nan_segment() {
        // Same 4-cell trace as `earlier_split_survives_a_later_enclosing_cut`:
        // Default HaloSight SPICE keeps A (39..41) and BC (41..43) split;
        // opt-in `salsa_compat: true` reproduces SALSA's 0/0 empty-segment re-join -> (39..43).
        let per_cell = |nn: f64| nn / KPC_TO_CM;
        let s = ray(&[
            (39, 40, per_cell(4e12), 0.0),
            (40, 41, per_cell(2e13), 0.0),
            (41, 42, per_cell(1e14), 9.0),
            (42, 43, per_cell(1e15), 18.0),
        ]);
        let clean = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&clean), vec![(39, 41), (41, 43)]);

        let compat_cfg = SpiceConfig {
            salsa_compat: true,
            ..Default::default()
        };
        let compat = spice_extract(&s, IonId::HI, &compat_cfg);
        assert_eq!(ranges(&compat), vec![(39, 43)]);
    }

    #[test]
    fn salsa_compat_strict_min_gas_density_weights_and_zero_dl_split() {
        // 1. Strict `log10(N) > absorber_min`: a slab right at log10(N) == 12.5 is kept
        //    by default SPICE (>=) and dropped by salsa_compat (>).
        let exact_min = ray(&[(40, 41, 10f64.powf(12.5) / KPC_TO_CM, 0.0)]);
        assert_eq!(
            ranges(&spice_extract(&exact_min, IonId::HI, &SpiceConfig::default())),
            vec![(40, 41)]
        );
        let compat_cfg = SpiceConfig {
            salsa_compat: true,
            ..Default::default()
        };
        assert!(spice_extract(&exact_min, IonId::HI, &compat_cfg).is_empty());

        // 2. Gas-density × dl velocity weights in `_sensible_combination`:
        //    Two cells in an earlier absorber [41..43] have opposite ion vs gas density weights:
        //    cell 41 has high gas density (n_H = 1e-1) at v = 0, low HI (1e-8);
        //    cell 42 has low gas density (n_H = 1e-4) at v = 30, higher HI (1e-7).
        //    Adjacent cell 40 (cut in pass 2) has v = 5.
        //    - Ion-column weighted mean of [41..43] ≈ 27.3 km/s -> |5 - 27.3| > 10 -> split.
        //    - Gas-density weighted mean of [41..43] ≈ 0.03 km/s -> |5 - 0.03| <= 10 -> merged!
        let mut s = ray(&[
            (40, 41, 2e-9, 5.0),
            (41, 42, 1e-7, 0.0),
            (42, 43, 1e-7, 35.0),
        ]);
        s[40].nh_cm3 = 1e-3;
        s[41].nh_cm3 = 1e-1;
        s[42].nh_cm3 = 1e-4;
        let clean = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(ranges(&clean), vec![(40, 41), (41, 43)]);
        let compat = spice_extract(&s, IonId::HI, &compat_cfg);
        assert_eq!(ranges(&compat), vec![(40, 43)]);

        // 3. Zero-path cell (dl = 0) with zero ion density splits an interval in salsa_compat.
        let mut z = ray(&[(40, 45, 1e-8, 0.0), (46, 51, 1e-8, 0.0)]);
        z[45].dl_kpc = 0.0;
        assert_eq!(
            ranges(&spice_extract(&z, IonId::HI, &SpiceConfig::default())),
            vec![(40, 51)]
        );
        assert_eq!(
            ranges(&spice_extract(&z, IonId::HI, &compat_cfg)),
            vec![(40, 45), (46, 51)]
        );
    }

    #[test]
    fn salsa_compat_golden_parity_against_reference_salsa_5fa2162() {
        // Golden absorber ranges generated offline from verbatim `biboyd/SALSA` (5fa2162,
        // `salsa/absorber_extractor.py`) SPICEAbsorberExtractor on deterministic rays with
        // varying dl_kpc, nh_cm3, multi-tier densities, and uniform/random-walk velocities.
        let gen_ray = |n: usize, seed: u64, walk: bool| -> Vec<RayCellSample> {
            let mut state =
                0x2545_f491_4f6c_dd1d_u64 ^ seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut rnd = || {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                (state >> 11) as f64 / (1u64 << 53) as f64
            };
            let mut v = 0.0_f64;
            let mut s_acc = 0.0_f64;
            (0..n)
                .map(|i| {
                    let empty = i == 0 || i == n - 1 || rnd() < 0.2;
                    let d = 10f64.powf(-11.0 + 3.5 * rnd());
                    let dl_kpc = 0.5 + 2.5 * rnd();
                    let nh_cm3 = 10f64.powf(-4.0 + 2.0 * rnd());
                    let v_los_kms = if walk {
                        v += -12.0 + 24.0 * rnd();
                        v
                    } else {
                        -40.0 + 80.0 * rnd()
                    };
                    let s_kpc = s_acc + 0.5 * dl_kpc;
                    s_acc += dl_kpc;
                    let mut ion_densities = [0.0; NUM_IONS];
                    ion_densities[IonId::HI.index()] = if empty { 0.0 } else { d };
                    RayCellSample {
                        s_kpc,
                        dl_kpc,
                        v_los_kms,
                        nh_cm3,
                        temp_k: 1e4,
                        z_zsun: 0.1,
                        cell_index: i,
                        ion_densities,
                    }
                })
                .collect()
        };

        struct GoldenCase {
            label: &'static str,
            n: usize,
            seed: u64,
            walk: bool,
            frac: f64,
            expected: &'static [(usize, usize)],
        }

        let cases = [
            GoldenCase {
                label: "ray1_uniform_f08",
                n: 40,
                seed: 101,
                walk: false,
                frac: 0.8,
                expected: &[
                    (1, 2),
                    (5, 6),
                    (8, 14),
                    (16, 18),
                    (21, 22),
                    (23, 24),
                    (26, 27),
                    (28, 29),
                    (31, 32),
                    (33, 35),
                ],
            },
            GoldenCase {
                label: "ray1_uniform_f05",
                n: 40,
                seed: 101,
                walk: false,
                frac: 0.5,
                expected: &[
                    (1, 2),
                    (5, 6),
                    (8, 14),
                    (16, 18),
                    (20, 22),
                    (23, 24),
                    (26, 27),
                    (28, 29),
                    (31, 32),
                    (33, 36),
                ],
            },
            GoldenCase {
                label: "ray2_walk_f08",
                n: 50,
                seed: 202,
                walk: true,
                frac: 0.8,
                expected: &[
                    (1, 2),
                    (3, 4),
                    (5, 10),
                    (11, 14),
                    (15, 18),
                    (19, 26),
                    (27, 30),
                    (31, 32),
                    (36, 41),
                    (48, 49),
                ],
            },
            GoldenCase {
                label: "ray2_walk_f05",
                n: 50,
                seed: 202,
                walk: true,
                frac: 0.5,
                expected: &[
                    (1, 2),
                    (3, 4),
                    (5, 10),
                    (11, 14),
                    (15, 18),
                    (19, 26),
                    (27, 30),
                    (31, 32),
                    (36, 41),
                    (47, 49),
                ],
            },
        ];

        for c in &cases {
            let s = gen_ray(c.n, c.seed, c.walk);
            let cfg = SpiceConfig {
                frac: c.frac,
                velocity_res_kms: 10.0,
                log_n_min: Some(LogNMin::All(12.5)),
                salsa_compat: true,
                ..Default::default()
            };
            let got = ranges(&spice_extract(&s, IonId::HI, &cfg));
            assert_eq!(got, c.expected, "golden SALSA 5fa2162 mismatch on {}", c.label);
        }
    }

    #[test]
    fn config_salsa_compat_serde_defaults_and_roundtrip() {
        let def: SpiceConfig = serde_json::from_str("{}").unwrap();
        assert!(!def.salsa_compat);
        let on: SpiceConfig = serde_json::from_str(r#"{"salsa_compat": true}"#).unwrap();
        assert!(on.salsa_compat);
        assert!(on.validate().is_ok());
        let v = serde_json::to_value(&on).unwrap();
        assert_eq!(v["salsa_compat"], true);
        let roundtrip: SpiceConfig = serde_json::from_value(v).unwrap();
        assert_eq!(roundtrip, on);
    }

    #[test]
    fn double_negative_column_invalid_config_nonfinite_s_and_overflow_stay_finite() {
        // 1. Negative density * negative dl must NOT fabricate a positive column.
        let mut neg = ray(&[(40, 46, -1e-8, 10.0)]);
        for c in &mut neg[40..46] {
            c.dl_kpc = -1.0;
            c.nh_cm3 = -1e-3;
        }
        let rep = spice_extract_with_report(&neg, IonId::HI, &SpiceConfig::default());
        assert!(rep.absorbers.is_empty());
        assert_eq!(rep.non_finite_cells_skipped, 0);
        let compat = SpiceConfig {
            salsa_compat: true,
            ..Default::default()
        };
        assert!(spice_extract_with_report(&neg, IonId::HI, &compat).absorbers.is_empty());

        // 2. Direct calls with invalid non-finite/negative config return empty without panicking.
        let valid = ray(&[(40, 46, 1e-8, 10.0)]);
        for bad_cfg in [
            SpiceConfig { frac: f64::NAN, ..Default::default() },
            SpiceConfig { frac: 0.0, ..Default::default() },
            SpiceConfig { frac: -0.5, ..Default::default() },
            SpiceConfig { frac: f64::INFINITY, ..Default::default() },
            SpiceConfig { velocity_res_kms: -1.0, ..Default::default() },
            SpiceConfig { velocity_res_kms: f64::NAN, ..Default::default() },
            SpiceConfig { log_n_min: Some(LogNMin::All(f64::NAN)), ..Default::default() },
            SpiceConfig { log_n_min: Some(LogNMin::All(f64::NEG_INFINITY)), ..Default::default() },
        ] {
            let r = spice_extract_with_report(&valid, IonId::HI, &bad_cfg);
            assert!(r.absorbers.is_empty());
        }

        // 3. Non-finite s_kpc produces finite s_start_kpc / s_end_kpc.
        let mut bad_s = ray(&[(40, 46, 1e-8, 15.0)]);
        bad_s[40].s_kpc = f64::NAN;
        bad_s[45].s_kpc = f64::INFINITY;
        let abs = spice_extract(&bad_s, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        assert_eq!(abs[0].s_start_kpc, 0.0);
        assert_eq!(abs[0].s_end_kpc, 0.0);

        // 4. Huge finite columns whose sum overflows f64::MAX still produce finite summaries.
        let big_d = 1e307 / KPC_TO_CM;
        let mut huge = ray(&[(40, 44, big_d, 25.0)]);
        huge[41].v_los_kms = 30.0;
        let rep = spice_extract_with_report(&huge, IonId::HI, &SpiceConfig::default());
        assert_eq!(rep.absorbers.len(), 1);
        let a = &rep.absorbers[0];
        let want_log_n = (1e307_f64).log10() + 4.0_f64.log10();
        assert!(a.log_n.is_finite() && (a.log_n - want_log_n).abs() < 1e-12);
        assert!(a.v_los_kms.is_finite() && (a.v_los_kms - 26.25).abs() < 1e-12);
        assert!(a.sigma_v_kms.is_finite() && a.log_t.is_finite());
        assert!(a.log_nh.is_finite() && a.log_z.is_finite());

        // 5. salsa_compat with frac = 1.0 drives `cut` down to `-0.001` on multi-tier rays,
        //    never sweeps zero/vacuum or NaN cells into the absorber, and huge finite densities
        //    in salsa_cloud_method never produce NaN.
        let compat_one = SpiceConfig {
            frac: 1.0,
            salsa_compat: true,
            ..Default::default()
        };
        let mut multi_tier = ray(&[(40, 44, 1e-8, 0.0), (44, 46, 1e-12, 0.0)]);
        multi_tier[46].ion_densities[IonId::HI.index()] = f64::NAN;
        assert_eq!(
            ranges(&spice_extract(&multi_tier, IonId::HI, &compat_one)),
            vec![(40, 46)]
        );
        assert_eq!(
            salsa_cloud_method(&[1e-8, 1e-12, 0.0, f64::NAN], &[false; 4], 1.0),
            Some(f64::MIN_POSITIVE)
        );
        let huge_dens = [1e308_f64, 1e308_f64, 0.0];
        let thresh = salsa_cloud_method(&huge_dens, &[false, false, false], 0.8);
        assert!(thresh.is_some_and(|t| t.is_finite() && t > 0.0));
        assert!(salsa_cloud_method(&huge_dens, &[false, false, false], f64::NAN).is_none());
        assert!(salsa_identify_intervals(&huge_dens, 0.0).is_empty());
        assert!(salsa_identify_intervals(&huge_dens, f64::NAN).is_empty());
    }
}
