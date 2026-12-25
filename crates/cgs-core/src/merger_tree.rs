//! SubLink / LHaloTree Merger Tree Explorer, Cosmic Assembly History & SMBH Feedback Engine.
//!
//! Pure-Rust (zero C/HDF5 compile-time dependencies) module providing:
//! - Exact Planck 2015 flat-$\Lambda$CDM ($H_0 = 67.74$, $\Omega_m = 0.3089$, $\Omega_\Lambda = 0.6911$)
//!   Gauss-Legendre lookback-time integrator $t_{\rm lb}(z)$ in Gyr and the canonical
//!   100-snapshot IllustrisTNG `SnapNum -> z` lookup table.
//! - SubLink `FirstProgenitorID` / `NextProgenitorID` / `DescendantID` DAG traversal with
//!   peak-stellar-mass merger ratio classification (Major $\mu \ge 0.25$, Minor
//!   $0.10 \le \mu < 0.25$, Mini $\mu < 0.10$) and wet/dry gas-fraction tagging.
//! - IllustrisTNG Weinberger+17 AGN Kinetic-Mode Switch detection
//!   ($\chi(M_{\rm BH}) = \min[0.002 (M_{\rm BH}/10^8 M_\odot)^2, 0.1]$) and
//!   Quenching Epoch detection ($\log_{10} \mathrm{sSFR} < -11$ sustainably to $z = 0$).
//! - Built-in deterministic realistic demo trees matched to TNG50-1 Subhalo 488530 (MW disk),
//!   TNG50-1 Subhalo 342447 (kinetic-mode quenched elliptical), and a TNG-Cluster BCG.
//! - Publication-ready CSV exporter for MPB timelines and merger catalogs.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::OnceLock;

/// Planck 2015 cosmological parameters shared across all IllustrisTNG runs.
pub const PLANCK15_H0: f64 = 67.74; // km s^-1 Mpc^-1
pub const PLANCK15_LITTLE_H: f64 = 0.6774;
pub const PLANCK15_OMEGA_M: f64 = 0.3089;
pub const PLANCK15_OMEGA_L: f64 = 0.6911;

// Physical constants (CGS)
const KM_PER_MPC: f64 = 3.085_677_581_491_367e19;
const SEC_PER_YR: f64 = 3.155_76e7;
const SEC_PER_GYR: f64 = 3.155_76e16;
const G_CGS: f64 = 6.674_30e-8;
const M_PROTON_CGS: f64 = 1.672_621_923_69e-24;
const SIGMA_T_CGS: f64 = 6.652_458_732_1e-25;
const C_CGS: f64 = 2.997_924_58e10;
const MSUN_CGS: f64 = 1.988_47e33;

/// Default radiative efficiency $\epsilon_r = 0.2$ used in the IllustrisTNG SMBH model
/// (Weinberger et al. 2017, MNRAS 465, 3291).
pub const TNG_BH_RADIATIVE_EFF: f64 = 0.2;

/// Thermal feedback coupling efficiency $\epsilon_{f,\mathrm{high}} = 0.1$ in IllustrisTNG.
pub const TNG_BH_THERM_COUPLING: f64 = 0.1;

/// Maximum kinetic feedback coupling efficiency $\epsilon_{f,\mathrm{kin}} = 0.2$ in IllustrisTNG.
pub const TNG_BH_KIN_COUPLING: f64 = 0.2;

/// Canonical 100-snapshot IllustrisTNG `SnapNum (0..=99) -> redshift z` table.
pub const TNG_SNAP_REDSHIFTS: [f64; 100] = [
    20.0465, 14.9892, 11.9802, 10.9756, 9.9966, 9.3888, 9.0023, 8.4495, 8.0122, 7.5951,
    7.2363, 7.0054, 6.4916, 6.0108, 5.8466, 5.5298, 5.2276, 4.9959, 4.6645, 4.4280,
    4.1768, 4.0079, 3.7088, 3.4909, 3.2830, 3.0081, 2.8958, 2.7331, 2.5773, 2.4442,
    2.3161, 2.2079, 2.1033, 2.0020, 1.9041, 1.8227, 1.7436, 1.6669, 1.6042, 1.5312,
    1.4955, 1.4141, 1.3576, 1.3024, 1.2485, 1.2063, 1.1546, 1.1142, 1.0745, 1.0355,
    0.9973, 0.9505, 0.9230, 0.8869, 0.8515, 0.8167, 0.7911, 0.7574, 0.7326, 0.7001,
    0.6761, 0.6446, 0.6214, 0.5985, 0.5760, 0.5464, 0.5246, 0.5030, 0.4818, 0.4609,
    0.4403, 0.4200, 0.3999, 0.3802, 0.3607, 0.3479, 0.3288, 0.3100, 0.2977, 0.2734,
    0.2613, 0.2435, 0.2260, 0.2144, 0.1973, 0.1804, 0.1693, 0.1527, 0.1419, 0.1258,
    0.1150, 0.0994, 0.0890, 0.0737, 0.0585, 0.0485, 0.0337, 0.0240, 0.0095, 0.0000,
];

/// Look up the canonical IllustrisTNG redshift for `snap_num` in `0..=99`.
#[inline]
pub fn tng_snap_to_redshift(snap_num: i32) -> f64 {
    if snap_num <= 0 {
        TNG_SNAP_REDSHIFTS[0]
    } else if snap_num >= 99 {
        TNG_SNAP_REDSHIFTS[99]
    } else {
        TNG_SNAP_REDSHIFTS[snap_num as usize]
    }
}

/// 16-point Gauss-Legendre nodes and weights on `[-1, 1]` (exact for polynomials up to degree 31).
const GL16_NODES: [f64; 16] = [
    -0.9894009349916499,
    -0.9445750230732326,
    -0.8656312023878318,
    -0.755_404_408_355_003,
    -0.6178762444026438,
    -0.4580167776572274,
    -0.2816035507792589,
    -0.0950125098376374,
    0.0950125098376374,
    0.2816035507792589,
    0.4580167776572274,
    0.6178762444026438,
    0.755_404_408_355_003,
    0.8656312023878318,
    0.9445750230732326,
    0.9894009349916499,
];

const GL16_WEIGHTS: [f64; 16] = [
    0.0271524594117541,
    0.0622535239386479,
    0.0951585116824928,
    0.1246289712555339,
    0.1495959888165767,
    0.1691565193950025,
    0.1826034150449236,
    0.1894506104550685,
    0.1894506104550685,
    0.1826034150449236,
    0.1691565193950025,
    0.1495959888165767,
    0.1246289712555339,
    0.0951585116824928,
    0.0622535239386479,
    0.0271524594117541,
];

const PLANCK15_T_H_GYR: f64 = KM_PER_MPC / (PLANCK15_H0 * SEC_PER_GYR);
const EDDINGTON_PREFACTOR: f64 =
    (4.0 * std::f64::consts::PI * G_CGS * M_PROTON_CGS * SEC_PER_YR) / (SIGMA_T_CGS * C_CGS);

/// Precomputed $3 \cdot \frac{x_k + 1}{2}$ factors for the 16-point Gauss-Legendre lookback integral.
const GL16_THREE_HALF_XP1: [f64; 16] = [
    1.5 * (GL16_NODES[0] + 1.0),
    1.5 * (GL16_NODES[1] + 1.0),
    1.5 * (GL16_NODES[2] + 1.0),
    1.5 * (GL16_NODES[3] + 1.0),
    1.5 * (GL16_NODES[4] + 1.0),
    1.5 * (GL16_NODES[5] + 1.0),
    1.5 * (GL16_NODES[6] + 1.0),
    1.5 * (GL16_NODES[7] + 1.0),
    1.5 * (GL16_NODES[8] + 1.0),
    1.5 * (GL16_NODES[9] + 1.0),
    1.5 * (GL16_NODES[10] + 1.0),
    1.5 * (GL16_NODES[11] + 1.0),
    1.5 * (GL16_NODES[12] + 1.0),
    1.5 * (GL16_NODES[13] + 1.0),
    1.5 * (GL16_NODES[14] + 1.0),
    1.5 * (GL16_NODES[15] + 1.0),
];

/// Cached exact Planck 2015 lookback times (Gyr) for the 100 canonical IllustrisTNG snapshots.
fn tng_snap_lookback_table() -> &'static [f64; 100] {
    static TABLE: OnceLock<[f64; 100]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut out = [0.0_f64; 100];
        for (i, &z) in TNG_SNAP_REDSHIFTS.iter().enumerate() {
            out[i] = planck15_lookback_time_gyr(z);
        }
        out
    })
}

/// Fast O(1) lookback-time lookup when `(snap_num, z)` matches the canonical TNG snapshot table,
/// falling back to the exact 16-point Gauss-Legendre quadrature for custom redshifts.
#[inline]
fn cached_lookback_time_gyr(snap_num: i32, z: f64) -> f64 {
    if (0..100).contains(&snap_num) {
        let idx = snap_num as usize;
        if z.to_bits() == TNG_SNAP_REDSHIFTS[idx].to_bits() {
            return tng_snap_lookback_table()[idx];
        }
    }
    planck15_lookback_time_gyr(z)
}

/// Compute exact flat-$\Lambda$CDM lookback time $t_{\rm lb}(z)$ in Gyr using the Planck 2015
/// parameters ($H_0 = 67.74$, $\Omega_m = 0.3089$, $\Omega_\Lambda = 0.6911$) via 16-point
/// Gauss-Legendre quadrature over $u = \ln(1 + z')$.
pub fn planck15_lookback_time_gyr(z: f64) -> f64 {
    if !z.is_finite() || z <= 0.0 {
        return 0.0;
    }
    let u_max = z.ln_1p();
    let mut sum = 0.0;
    for k in 0..16 {
        let e_z = (PLANCK15_OMEGA_M * (GL16_THREE_HALF_XP1[k] * u_max).exp() + PLANCK15_OMEGA_L)
            .sqrt();
        sum += GL16_WEIGHTS[k] / e_z;
    }
    (0.5 * PLANCK15_T_H_GYR) * u_max * sum
}

/// Eddington accretion rate $\dot{M}_{\rm Edd}$ in $M_\odot\,\mathrm{yr}^{-1}$ for a black hole of
/// mass `mbh_msun` and radiative efficiency `eps_r` (defaults to TNG's $\epsilon_r = 0.2$).
#[inline]
pub fn eddington_mdot_msun_yr(mbh_msun: f64, eps_r: f64) -> f64 {
    if !mbh_msun.is_finite() || mbh_msun <= 0.0 || !eps_r.is_finite() || eps_r <= 0.0 {
        return 0.0;
    }
    EDDINGTON_PREFACTOR * mbh_msun / eps_r
}

/// Weinberger et al. (2017, MNRAS 465, 3291) IllustrisTNG AGN kinetic-mode Eddington threshold:
/// $\chi(M_{\rm BH}) = \min[0.002 \cdot (M_{\rm BH}/10^8\,M_\odot)^2,\; 0.1]$.
#[inline]
pub fn weinberger17_chi_threshold(mbh_msun: f64) -> f64 {
    if !mbh_msun.is_finite() || mbh_msun <= 0.0 {
        return 0.0;
    }
    let x = mbh_msun / 1.0e8;
    (0.002 * x * x).min(0.1)
}

/// Merger mass-ratio classification following Rodriguez-Gomez et al. (2015).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergerClass {
    Major,
    Minor,
    Mini,
}

impl MergerClass {
    #[inline]
    pub fn from_ratio(mu: f64) -> Self {
        if mu >= 0.25 {
            Self::Major
        } else if mu >= 0.10 {
            Self::Minor
        } else {
            Self::Mini
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Major => "Major",
            Self::Minor => "Minor",
            Self::Mini => "Mini",
        }
    }
}

/// Summary metadata & derived cosmic milestones for an [`AssemblyHistory`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssemblyMeta {
    pub source_kind: String,
    pub sim_name: String,
    pub subhalo_id: i64,
    pub root_snap: i32,
    pub n_snaps: usize,
    pub n_mergers_total: usize,
    pub n_major_mergers: usize,
    pub n_minor_mergers: usize,
    pub last_major_merger_t_lb_gyr: Option<f64>,
    pub last_major_merger_z: Option<f64>,
    pub kinetic_switch_t_lb_gyr: Option<f64>,
    pub kinetic_switch_z: Option<f64>,
    pub quenching_t_lb_gyr: Option<f64>,
    pub quenching_z: Option<f64>,
    pub final_ex_situ_frac: f64,
}

/// Single Main Progenitor Branch (MPB) snapshot point, ordered chronologically by `snap_num`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MpbPoint {
    pub snap_num: i32,
    pub redshift: f64,
    pub lookback_gyr: f64,
    pub subfind_id: i64,
    pub subhalo_id: i64,
    pub m200c_msun: f64,
    pub mstar_msun: f64,
    pub mstar_insitu_msun: f64,
    pub mstar_exsitu_msun: f64,
    pub mgas_msun: f64,
    pub sfr_msun_yr: f64,
    pub ssfr_yr_inv: f64,
    pub z_gas_zsun: f64,
    pub rhalf_star_kpc: f64,
    pub mbh_msun: f64,
    pub mdot_bh_msun_yr: f64,
    pub eddington_ratio: f64,
    pub cum_egy_therm_erg: f64,
    pub cum_egy_kin_erg: f64,
    pub chi_kin_threshold: f64,
}

/// Node in the SubLink / LHaloTree directed acyclic merger tree graph.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNode {
    pub node_id: i64,
    pub snap_num: i32,
    pub redshift: f64,
    pub lookback_gyr: f64,
    pub subfind_id: i64,
    pub mstar_msun: f64,
    pub mgas_msun: f64,
    pub gas_frac: f64,
    pub is_mpb: bool,
    pub branch_depth: u32,
    pub parent_node_id: Option<i64>,
}

/// Directed edge from a higher-$z$ progenitor (`from_node_id`) to its lower-$z$ descendant (`to_node_id`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeEdge {
    pub from_node_id: i64,
    pub to_node_id: i64,
    pub is_mpb: bool,
    pub is_merger: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mass_ratio: Option<f64>,
}

/// Detected galaxy merger along the Main Progenitor Branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergerEvent {
    pub merger_id: usize,
    pub snap_num: i32,
    pub redshift: f64,
    pub t_lb_gyr: f64,
    pub mass_ratio: f64,
    pub classification: MergerClass,
    pub m1_msun: f64,
    pub m2_msun: f64,
    pub progenitor_node_id: i64,
    pub progenitor_subfind_id: i64,
    pub descendant_node_id: i64,
    pub gas_frac_progenitor: f64,
    pub is_wet: bool,
}

/// Complete cosmic assembly history, SMBH energetics timeline, and SubLink merger DAG.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssemblyHistory {
    pub meta: AssemblyMeta,
    pub mpb: Vec<MpbPoint>,
    pub dag_nodes: Vec<TreeNode>,
    pub dag_edges: Vec<TreeEdge>,
    pub mergers: Vec<MergerEvent>,
}

/// Raw merger-tree node payload emitted by `scripts/tng_catalog_bridge.py --extract-tree`.
#[derive(Debug, Clone, Deserialize)]
pub struct RawSublinkNode {
    pub subhalo_id: i64,
    #[serde(default)]
    pub subfind_id: i64,
    pub snap_num: i32,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default = "neg_one")]
    pub first_progenitor_id: i64,
    #[serde(default = "neg_one")]
    pub next_progenitor_id: i64,
    #[serde(default = "neg_one")]
    pub descendant_id: i64,
    #[serde(default)]
    pub m200c_msun: f64,
    #[serde(default)]
    pub mstar_msun: f64,
    #[serde(default)]
    pub mstar_insitu_msun: Option<f64>,
    #[serde(default)]
    pub mstar_exsitu_msun: Option<f64>,
    #[serde(default)]
    pub mgas_msun: f64,
    #[serde(default)]
    pub sfr_msun_yr: f64,
    #[serde(default)]
    pub z_gas_zsun: f64,
    #[serde(default)]
    pub rhalf_star_kpc: f64,
    #[serde(default)]
    pub mbh_msun: f64,
    #[serde(default)]
    pub mdot_bh_msun_yr: f64,
    #[serde(default)]
    pub cum_egy_therm_erg: Option<f64>,
    #[serde(default)]
    pub cum_egy_kin_erg: Option<f64>,
}

fn neg_one() -> i64 {
    -1
}

/// Raw JSON payload emitted by `scripts/tng_catalog_bridge.py --extract-tree`.
#[derive(Debug, Clone, Deserialize)]
pub struct RawSublinkPayload {
    #[serde(default = "default_source_kind")]
    pub source_kind: String,
    #[serde(default = "default_sim_name")]
    pub sim_name: String,
    #[serde(default)]
    pub root_subhalo_id: Option<i64>,
    #[serde(default)]
    pub root_subfind_id: Option<i64>,
    #[serde(default)]
    pub root_snap: Option<i32>,
    pub nodes: Vec<RawSublinkNode>,
}

fn default_source_kind() -> String {
    "sublink".to_string()
}

fn default_sim_name() -> String {
    "TNG50-1".to_string()
}

impl AssemblyHistory {
    /// Export the Main Progenitor Branch timeline and detected mergers as a clean CSV document.
    pub fn to_csv(&self) -> String {
        let mut out = String::with_capacity(self.mpb.len() * 180 + self.mergers.len() * 120 + 512);
        let _ = writeln!(
            out,
            "# HaloSight Assembly History Export | sim={} | subhalo_id={} | source={} | root_snap={}",
            self.meta.sim_name, self.meta.subhalo_id, self.meta.source_kind, self.meta.root_snap
        );
        out.push_str(
            "snap_num,redshift,lookback_gyr,subfind_id,subhalo_id,m200c_msun,mstar_msun,mstar_insitu_msun,mstar_exsitu_msun,mgas_msun,sfr_msun_yr,ssfr_yr_inv,z_gas_zsun,rhalf_star_kpc,mbh_msun,mdot_bh_msun_yr,eddington_ratio,chi_kin_threshold,cum_egy_therm_erg,cum_egy_kin_erg\n",
        );
        for p in &self.mpb {
            let _ = writeln!(
                out,
                "{},{:.5},{:.5},{},{},{:.4e},{:.4e},{:.4e},{:.4e},{:.4e},{:.5e},{:.5e},{:.4},{:.4},{:.4e},{:.5e},{:.5e},{:.5e},{:.4e},{:.4e}",
                p.snap_num,
                p.redshift,
                p.lookback_gyr,
                p.subfind_id,
                p.subhalo_id,
                p.m200c_msun,
                p.mstar_msun,
                p.mstar_insitu_msun,
                p.mstar_exsitu_msun,
                p.mgas_msun,
                p.sfr_msun_yr,
                p.ssfr_yr_inv,
                p.z_gas_zsun,
                p.rhalf_star_kpc,
                p.mbh_msun,
                p.mdot_bh_msun_yr,
                p.eddington_ratio,
                p.chi_kin_threshold,
                p.cum_egy_therm_erg,
                p.cum_egy_kin_erg,
            );
        }

        if !self.mergers.is_empty() {
            out.push_str("\n# Detected Mergers Along Main Progenitor Branch\n");
            out.push_str(
                "merger_id,snap_num,redshift,t_lb_gyr,classification,mass_ratio,m1_msun,m2_msun,progenitor_node_id,progenitor_subfind_id,gas_frac_progenitor,is_wet\n",
            );
            for m in &self.mergers {
                let _ = writeln!(
                    out,
                    "{},{},{:.5},{:.5},{},{:.4},{:.4e},{:.4e},{},{},{:.4},{}",
                    m.merger_id,
                    m.snap_num,
                    m.redshift,
                    m.t_lb_gyr,
                    m.classification.label(),
                    m.mass_ratio,
                    m.m1_msun,
                    m.m2_msun,
                    m.progenitor_node_id,
                    m.progenitor_subfind_id,
                    m.gas_frac_progenitor,
                    m.is_wet,
                );
            }
        }
        out
    }
}

#[inline]
fn clean_nonneg(v: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

#[inline]
fn node_redshift(node: &RawSublinkNode) -> f64 {
    node.redshift
        .filter(|z| z.is_finite() && *z >= 0.0)
        .unwrap_or_else(|| tng_snap_to_redshift(node.snap_num))
}

#[inline]
fn gas_fraction(mgas: f64, mstar: f64) -> f64 {
    let g = clean_nonneg(mgas);
    let s = clean_nonneg(mstar);
    let denom = g + s;
    if denom > 0.0 {
        (g / denom).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Trace a progenitor branch backward along `first_progenitor_id` (up to `max_steps`) to find
/// `max(M_star)` (mitigating tidal stripping right before coalescence, per Rodriguez-Gomez+15).
fn peak_branch_stellar_mass(
    start_id: i64,
    id_to_idx: &HashMap<i64, usize>,
    nodes: &[RawSublinkNode],
    max_steps: usize,
) -> (f64, f64) {
    let mut cur = start_id;
    let mut best_mstar = 0.0_f64;
    let mut best_f_gas = 0.0_f64;
    // Stack-allocated cycle guard for the common small max_steps (typically 8), avoiding HashSet allocation.
    let mut visited_stack = [0i64; 16];
    let mut visited_len = 0usize;
    let mut visited_overflow: Option<HashSet<i64>> = None;
    for _ in 0..max_steps {
        if cur < 0 {
            break;
        }
        let is_new = if visited_len < visited_stack.len() && visited_overflow.is_none() {
            if visited_stack[..visited_len].contains(&cur) {
                false
            } else {
                visited_stack[visited_len] = cur;
                visited_len += 1;
                true
            }
        } else {
            let set = visited_overflow.get_or_insert_with(|| {
                let mut s = HashSet::with_capacity(max_steps);
                for &v in &visited_stack[..visited_len] {
                    s.insert(v);
                }
                s
            });
            set.insert(cur)
        };
        if !is_new {
            break;
        }
        let Some(&idx) = id_to_idx.get(&cur) else {
            break;
        };
        let n = &nodes[idx];
        let ms = clean_nonneg(n.mstar_msun);
        if ms >= best_mstar {
            best_mstar = ms;
            best_f_gas = gas_fraction(n.mgas_msun, ms);
        }
        cur = n.first_progenitor_id;
    }
    (best_mstar, best_f_gas)
}

/// Detect the earliest snapshot where the SMBH enters the IllustrisTNG Weinberger+17 kinetic mode
/// ($M_{\rm BH} > 10^7 M_\odot$ and $\lambda_{\rm Edd} < \chi(M_{\rm BH})$) sustainably to $z=0$.
pub fn detect_kinetic_switch_epoch(mpb: &[MpbPoint]) -> Option<(f64, f64)> {
    let n = mpb.len();
    if n == 0 {
        return None;
    }
    #[inline]
    fn is_kin(q: &MpbPoint) -> bool {
        q.mbh_msun > 1.0e7 && q.eddington_ratio < q.chi_kin_threshold
    }
    let mut kin_rem = mpb.iter().filter(|q| is_kin(q)).count();
    for i in 0..n {
        let p = &mpb[i];
        let p_is_kin = is_kin(p);
        if p_is_kin && p.chi_kin_threshold > 0.0 {
            let rem_len = n - i;
            let consecutive_start = mpb[i..n.min(i + 3)].iter().all(is_kin);
            if consecutive_start && (kin_rem as f64 / rem_len as f64) >= 0.7 {
                return Some((p.lookback_gyr, p.redshift));
            }
        }
        if p_is_kin {
            kin_rem -= 1;
        }
    }
    None
}

/// Detect the earliest snapshot after $z < 4$ where $\mathrm{sSFR} < 10^{-11}\,\mathrm{yr}^{-1}$
/// and remains quenched to $z = 0$.
pub fn detect_quenching_epoch(mpb: &[MpbPoint]) -> Option<(f64, f64)> {
    const QUENCH_SSFR_THRESHOLD: f64 = 1.0e-11;
    let n = mpb.len();
    if n == 0 {
        return None;
    }
    // Must still be quenched at the final snapshot
    if mpb[n - 1].ssfr_yr_inv >= QUENCH_SSFR_THRESHOLD {
        return None;
    }
    let mut quenched_rem = mpb
        .iter()
        .filter(|q| q.ssfr_yr_inv < QUENCH_SSFR_THRESHOLD)
        .count();
    for (i, p) in mpb.iter().enumerate() {
        let p_quenched = p.ssfr_yr_inv < QUENCH_SSFR_THRESHOLD;
        if p_quenched && p.redshift < 4.0 && p.mstar_msun > 0.0 {
            let rem_len = n - i;
            if (quenched_rem as f64 / rem_len as f64) >= 0.85 {
                return Some((p.lookback_gyr, p.redshift));
            }
        }
        if p_quenched {
            quenched_rem -= 1;
        }
    }
    None
}

/// Parse a JSON string emitted by `scripts/tng_catalog_bridge.py --extract-tree` into a full
/// [`AssemblyHistory`] with exact SubLink DAG traversal, merger classification, and SMBH energetics.
pub fn parse_sublink_json(raw_json: &str) -> Result<AssemblyHistory, String> {
    let payload: RawSublinkPayload = serde_json::from_str(raw_json)
        .map_err(|e| format!("Failed to parse SubLink/LHaloTree JSON payload: {e}"))?;
    build_assembly_history_from_raw(payload)
}

/// Core pure-Rust SubLink / LHaloTree analyzer operating on [`RawSublinkPayload`].
pub fn build_assembly_history_from_raw(
    payload: RawSublinkPayload,
) -> Result<AssemblyHistory, String> {
    if payload.nodes.is_empty() {
        return Err("Merger tree contains zero nodes".to_string());
    }

    let nodes = payload.nodes;
    let mut id_to_idx: HashMap<i64, usize> = HashMap::with_capacity(nodes.len());
    for (idx, n) in nodes.iter().enumerate() {
        id_to_idx.entry(n.subhalo_id).or_insert(idx);
    }

    // Choose root node (explicit root_subhalo_id, else highest snap_num with descendant_id < 0 or highest snap_num)
    let root_idx = if let Some(rid) = payload.root_subhalo_id {
        id_to_idx
            .get(&rid)
            .copied()
            .ok_or_else(|| format!("Root subhalo_id {rid} not found in merger tree"))?
    } else {
        nodes
            .iter()
            .enumerate()
            .max_by_key(|(_, n)| {
                let is_root = if n.descendant_id < 0 { 1i32 } else { 0i32 };
                (is_root, n.snap_num, (clean_nonneg(n.mstar_msun) * 1e-6) as i64)
            })
            .map(|(i, _)| i)
            .unwrap_or(0)
    };

    let root_node = &nodes[root_idx];
    let root_subhalo_id = root_node.subhalo_id;
    let root_subfind_id = payload.root_subfind_id.unwrap_or(root_node.subfind_id);
    let root_snap = payload.root_snap.unwrap_or(root_node.snap_num);

    // 1. Walk Main Progenitor Branch (MPB) via FirstProgenitorID (single hash lookup per step)
    let init_mpb_cap = nodes.len().min(100);
    let mut mpb_indices: Vec<usize> = Vec::with_capacity(init_mpb_cap);
    let mut mpb_id_set: HashSet<i64> = HashSet::with_capacity(init_mpb_cap);
    let mut cur_id = root_subhalo_id;
    let mut cur_idx = root_idx;
    loop {
        if !mpb_id_set.insert(cur_id) {
            break;
        }
        mpb_indices.push(cur_idx);
        let next_fp = nodes[cur_idx].first_progenitor_id;
        if next_fp >= 0 {
            if let Some(&next_idx) = id_to_idx.get(&next_fp) {
                cur_id = next_fp;
                cur_idx = next_idx;
                continue;
            }
        }
        break;
    }

    // Fallback for MPB-only HDF5 files that omit FirstProgenitorID links: treat all rows ordered by snap_num desc as MPB
    if mpb_indices.len() == 1 && nodes.len() > 1 {
        let has_any_fp = nodes.iter().any(|n| n.first_progenitor_id >= 0);
        if !has_any_fp {
            let mut ordered: Vec<usize> = (0..nodes.len()).collect();
            ordered.sort_by(|&a, &b| nodes[b].snap_num.cmp(&nodes[a].snap_num));
            mpb_indices = ordered;
        }
    }

    // Also index children by descendant_id as a fallback if NextProgenitorID is missing
    let mut children_by_desc: HashMap<i64, Vec<i64>> = HashMap::with_capacity(nodes.len());
    for n in &nodes {
        if n.descendant_id >= 0 {
            children_by_desc
                .entry(n.descendant_id)
                .or_default()
                .push(n.subhalo_id);
        }
    }

    // 2. Detect all mergers along the MPB using SubLink FirstProgenitorID / NextProgenitorID
    let mut mergers: Vec<MergerEvent> = Vec::new();
    let mut exsitu_added_by_snap: HashMap<i32, f64> = HashMap::new();
    let mut merger_ratio_by_prog: HashMap<i64, f64> = HashMap::new();
    let mut secondary_ids: Vec<i64> = Vec::new();
    let mut seen_sec: HashSet<i64> = HashSet::new();

    for &desc_idx in &mpb_indices {
        let desc = &nodes[desc_idx];
        let fp_id = desc.first_progenitor_id;
        let Some(&fp_idx) = id_to_idx.get(&fp_id) else {
            continue;
        };

        let mut next_p = nodes[fp_idx].next_progenitor_id;
        let desc_children = children_by_desc.get(&desc.subhalo_id);
        let has_extra_child = desc_children.is_some_and(|c| c.len() > 1 || (c.len() == 1 && c[0] != fp_id));
        if next_p < 0 && !has_extra_child {
            continue;
        }

        // Gather secondary progenitors via NextProgenitorID chain starting from FirstProgenitor
        secondary_ids.clear();
        seen_sec.clear();
        seen_sec.insert(fp_id);

        while next_p >= 0 {
            if !seen_sec.insert(next_p) {
                break;
            }
            if let Some(&np_idx) = id_to_idx.get(&next_p) {
                secondary_ids.push(next_p);
                next_p = nodes[np_idx].next_progenitor_id;
            } else {
                break;
            }
        }

        // Also catch any secondary progenitors linked only via descendant_id (e.g., CAESAR / simplified trees)
        if let Some(desc_children) = desc_children {
            for &cid in desc_children {
                if cid != fp_id && seen_sec.insert(cid) && id_to_idx.contains_key(&cid) {
                    secondary_ids.push(cid);
                }
            }
        }

        if secondary_ids.is_empty() {
            continue;
        }

        let (m1_peak, _) = peak_branch_stellar_mass(fp_id, &id_to_idx, &nodes, 8);
        let m1_base = m1_peak.max(clean_nonneg(nodes[fp_idx].mstar_msun));
        let z = node_redshift(desc);
        let t_lb = cached_lookback_time_gyr(desc.snap_num, z);

        for &prog_id in &secondary_ids {
            let prog_idx = id_to_idx[&prog_id];
            let prog = &nodes[prog_idx];
            let (m2_peak, fgas_peak) = peak_branch_stellar_mass(prog_id, &id_to_idx, &nodes, 8);
            let m2_base = m2_peak.max(clean_nonneg(prog.mstar_msun));
            if m1_base <= 0.0 || m2_base <= 0.0 {
                continue;
            }
            let (m1, m2) = if m2_base > m1_base {
                (m2_base, m1_base)
            } else {
                (m1_base, m2_base)
            };
            let mu = (m2 / m1).clamp(0.0, 1.0);
            let classification = MergerClass::from_ratio(mu);
            let prog_fgas = fgas_peak.max(gas_fraction(prog.mgas_msun, prog.mstar_msun));

            *exsitu_added_by_snap.entry(desc.snap_num).or_insert(0.0) += m2_base;
            merger_ratio_by_prog.insert(prog_id, mu);

            mergers.push(MergerEvent {
                merger_id: 0, // assigned after chronological sorting
                snap_num: desc.snap_num,
                redshift: z,
                t_lb_gyr: t_lb,
                mass_ratio: mu,
                classification,
                m1_msun: m1,
                m2_msun: m2,
                progenitor_node_id: prog_id,
                progenitor_subfind_id: prog.subfind_id,
                descendant_node_id: desc.subhalo_id,
                gas_frac_progenitor: prog_fgas,
                is_wet: prog_fgas > 0.2,
            });
        }
    }

    // Sort mergers chronologically (snap_num ascending, then mass_ratio descending)
    mergers.sort_by(|a, b| {
        a.snap_num
            .cmp(&b.snap_num)
            .then_with(|| b.mass_ratio.total_cmp(&a.mass_ratio))
    });
    for (i, m) in mergers.iter_mut().enumerate() {
        m.merger_id = i + 1;
    }

    // 3. Build chronological MPB timeline (high-z -> z=0) + cumulative SMBH feedback energies.
    // Fast-path O(N) reverse when `mpb_indices` is already descending in `snap_num` (standard SubLink order).
    let mut mpb_chrono_indices = mpb_indices.clone();
    let is_strictly_desc = mpb_chrono_indices
        .windows(2)
        .all(|w| nodes[w[0]].snap_num > nodes[w[1]].snap_num);
    if is_strictly_desc {
        mpb_chrono_indices.reverse();
    } else {
        mpb_chrono_indices.sort_by_key(|&idx| nodes[idx].snap_num);
    }

    const MSUN_C2_ERG: f64 = MSUN_CGS * C_CGS * C_CGS;
    const KIN_ENERGY_COEFF: f64 = TNG_BH_KIN_COUPLING * MSUN_C2_ERG;
    const THERM_ENERGY_COEFF: f64 = TNG_BH_THERM_COUPLING * TNG_BH_RADIATIVE_EFF * MSUN_C2_ERG;
    const EDDINGTON_OVER_EPS_R: f64 = EDDINGTON_PREFACTOR / TNG_BH_RADIATIVE_EFF;

    let mut mpb: Vec<MpbPoint> = Vec::with_capacity(mpb_chrono_indices.len());
    let mut running_exsitu = 0.0_f64;
    let mut running_egy_therm = 0.0_f64;
    let mut running_egy_kin = 0.0_f64;
    let mut prev_t_lb: Option<f64> = None;

    for &idx in &mpb_chrono_indices {
        let n = &nodes[idx];
        let z = node_redshift(n);
        let t_lb = cached_lookback_time_gyr(n.snap_num, z);
        let mstar = clean_nonneg(n.mstar_msun);
        let mgas = clean_nonneg(n.mgas_msun);
        let m200c = clean_nonneg(n.m200c_msun);
        let sfr = clean_nonneg(n.sfr_msun_yr);
        let ssfr = if mstar > 0.0 { sfr / mstar } else { 0.0 };

        running_exsitu += exsitu_added_by_snap.get(&n.snap_num).copied().unwrap_or(0.0);
        let (mstar_insitu, mstar_exsitu) = match (n.mstar_insitu_msun, n.mstar_exsitu_msun) {
            (Some(ins), Some(exs)) if ins.is_finite() && exs.is_finite() => {
                (clean_nonneg(ins), clean_nonneg(exs))
            }
            _ => {
                let exs = running_exsitu.min(mstar * 0.92);
                ((mstar - exs).max(0.0), exs)
            }
        };

        let mbh = clean_nonneg(n.mbh_msun);
        let mdot_bh = clean_nonneg(n.mdot_bh_msun_yr);
        let mdot_edd = mbh * EDDINGTON_OVER_EPS_R;
        let lambda_edd = if mdot_edd > 0.0 {
            mdot_bh / mdot_edd
        } else {
            0.0
        };
        let chi = weinberger17_chi_threshold(mbh);

        let dt_yr = prev_t_lb
            .map(|pt| (pt - t_lb).max(0.02) * 1.0e9)
            .unwrap_or(1.5e8);
        prev_t_lb = Some(t_lb);

        let is_kinetic = mbh > 1.0e7 && chi > 0.0 && lambda_edd < chi;
        let dm_msun = mdot_bh * dt_yr;
        if is_kinetic {
            running_egy_kin += KIN_ENERGY_COEFF * dm_msun;
        } else {
            running_egy_therm += THERM_ENERGY_COEFF * dm_msun;
        }

        let cum_therm = n
            .cum_egy_therm_erg
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(running_egy_therm);
        let cum_kin = n
            .cum_egy_kin_erg
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(running_egy_kin);

        mpb.push(MpbPoint {
            snap_num: n.snap_num,
            redshift: z,
            lookback_gyr: t_lb,
            subfind_id: n.subfind_id,
            subhalo_id: n.subhalo_id,
            m200c_msun: m200c,
            mstar_msun: mstar,
            mstar_insitu_msun: mstar_insitu,
            mstar_exsitu_msun: mstar_exsitu,
            mgas_msun: mgas,
            sfr_msun_yr: sfr,
            ssfr_yr_inv: ssfr,
            z_gas_zsun: clean_nonneg(n.z_gas_zsun),
            rhalf_star_kpc: clean_nonneg(n.rhalf_star_kpc),
            mbh_msun: mbh,
            mdot_bh_msun_yr: mdot_bh,
            eddington_ratio: lambda_edd,
            cum_egy_therm_erg: cum_therm,
            cum_egy_kin_erg: cum_kin,
            chi_kin_threshold: chi,
        });
    }

    // 4. Construct DAG nodes & edges (MPB spine depth 0 + incoming merger branches up to depth 2)
    const MAX_DAG_NODES: usize = 260;
    const MAX_BRANCH_DEPTH: u32 = 2;
    let init_dag_cap = mpb_indices.len().min(MAX_DAG_NODES);
    let mut dag_nodes: Vec<TreeNode> = Vec::with_capacity(init_dag_cap);
    let mut dag_edges: Vec<TreeEdge> = Vec::with_capacity(init_dag_cap);
    let mut included_ids: HashSet<i64> = HashSet::with_capacity(init_dag_cap);

    // Add MPB nodes & spine edges
    for (pos, &idx) in mpb_indices.iter().enumerate() {
        let n = &nodes[idx];
        let z = node_redshift(n);
        let parent_id = if pos == 0 {
            None
        } else {
            Some(nodes[mpb_indices[pos - 1]].subhalo_id)
        };
        if included_ids.insert(n.subhalo_id) {
            dag_nodes.push(TreeNode {
                node_id: n.subhalo_id,
                snap_num: n.snap_num,
                redshift: z,
                lookback_gyr: cached_lookback_time_gyr(n.snap_num, z),
                subfind_id: n.subfind_id,
                mstar_msun: clean_nonneg(n.mstar_msun),
                mgas_msun: clean_nonneg(n.mgas_msun),
                gas_frac: gas_fraction(n.mgas_msun, n.mstar_msun),
                is_mpb: true,
                branch_depth: 0,
                parent_node_id: parent_id,
            });
        }
        if let Some(pid) = parent_id {
            dag_edges.push(TreeEdge {
                from_node_id: n.subhalo_id,
                to_node_id: pid,
                is_mpb: true,
                is_merger: false,
                mass_ratio: None,
            });
        }
    }

    // BFS/DFS to include secondary progenitor branches (cap total DAG nodes at 260 for responsive rendering)
    // Prioritize higher mass-ratio mergers via index permutation (avoiding cloning MergerEvent structs)
    let mut prioritized_indices: Vec<usize> = (0..mergers.len()).collect();
    prioritized_indices.sort_by(|&a, &b| mergers[b].mass_ratio.total_cmp(&mergers[a].mass_ratio));

    for &m_idx in &prioritized_indices {
        let m = &mergers[m_idx];
        if dag_nodes.len() >= MAX_DAG_NODES {
            break;
        }
        let mut cur_id = m.progenitor_node_id;
        let mut parent_id = m.descendant_node_id;
        let mut is_first_step = true;
        let mut steps = 0usize;

        while cur_id >= 0 && steps < 18 && dag_nodes.len() < MAX_DAG_NODES {
            let Some(&idx) = id_to_idx.get(&cur_id) else {
                break;
            };
            let n = &nodes[idx];
            if !included_ids.insert(cur_id) {
                break;
            }
            let z = node_redshift(n);
            dag_nodes.push(TreeNode {
                node_id: cur_id,
                snap_num: n.snap_num,
                redshift: z,
                lookback_gyr: cached_lookback_time_gyr(n.snap_num, z),
                subfind_id: n.subfind_id,
                mstar_msun: clean_nonneg(n.mstar_msun),
                mgas_msun: clean_nonneg(n.mgas_msun),
                gas_frac: gas_fraction(n.mgas_msun, n.mstar_msun),
                is_mpb: false,
                branch_depth: 1,
                parent_node_id: Some(parent_id),
            });
            dag_edges.push(TreeEdge {
                from_node_id: cur_id,
                to_node_id: parent_id,
                is_mpb: false,
                is_merger: is_first_step,
                mass_ratio: if is_first_step {
                    merger_ratio_by_prog.get(&cur_id).copied()
                } else {
                    None
                },
            });

            // Also include depth-2 sub-mergers on major incoming branches if room permits
            if MAX_BRANCH_DEPTH >= 2 && n.first_progenitor_id >= 0 && dag_nodes.len() + 4 < MAX_DAG_NODES {
                if let Some(&sub_fp_idx) = id_to_idx.get(&n.first_progenitor_id) {
                    let mut sub_np = nodes[sub_fp_idx].next_progenitor_id;
                    let mut sub_guard = 0usize;
                    while sub_np >= 0 && sub_guard < 3 && dag_nodes.len() < MAX_DAG_NODES {
                        sub_guard += 1;
                        if let Some(&sub_idx) = id_to_idx.get(&sub_np) {
                            let sn = &nodes[sub_idx];
                            if included_ids.insert(sub_np) {
                                let sz = node_redshift(sn);
                                dag_nodes.push(TreeNode {
                                    node_id: sub_np,
                                    snap_num: sn.snap_num,
                                    redshift: sz,
                                    lookback_gyr: cached_lookback_time_gyr(sn.snap_num, sz),
                                    subfind_id: sn.subfind_id,
                                    mstar_msun: clean_nonneg(sn.mstar_msun),
                                    mgas_msun: clean_nonneg(sn.mgas_msun),
                                    gas_frac: gas_fraction(sn.mgas_msun, sn.mstar_msun),
                                    is_mpb: false,
                                    branch_depth: 2,
                                    parent_node_id: Some(cur_id),
                                });
                                dag_edges.push(TreeEdge {
                                    from_node_id: sub_np,
                                    to_node_id: cur_id,
                                    is_mpb: false,
                                    is_merger: true,
                                    mass_ratio: None,
                                });
                            }
                            sub_np = sn.next_progenitor_id;
                        } else {
                            break;
                        }
                    }
                }
            }

            parent_id = cur_id;
            cur_id = n.first_progenitor_id;
            is_first_step = false;
            steps += 1;
        }
    }

    // 5. Compute cosmic milestones & summary metadata (single pass over mergers)
    let mut n_major_mergers = 0usize;
    let mut n_minor_mergers = 0usize;
    let mut last_major: Option<&MergerEvent> = None;
    for m in &mergers {
        match m.classification {
            MergerClass::Major => {
                n_major_mergers += 1;
                if last_major.is_none_or(|prev| m.t_lb_gyr.total_cmp(&prev.t_lb_gyr).is_lt()) {
                    last_major = Some(m);
                }
            }
            MergerClass::Minor => {
                n_minor_mergers += 1;
            }
            MergerClass::Mini => {}
        }
    }

    let kinetic_switch = detect_kinetic_switch_epoch(&mpb);
    let quenching = detect_quenching_epoch(&mpb);

    let final_ex_situ_frac = mpb
        .last()
        .map(|p| {
            let denom = p.mstar_insitu_msun + p.mstar_exsitu_msun;
            if denom > 0.0 {
                (p.mstar_exsitu_msun / denom).clamp(0.0, 1.0)
            } else {
                0.0
            }
        })
        .unwrap_or(0.0);

    let meta = AssemblyMeta {
        source_kind: payload.source_kind,
        sim_name: payload.sim_name,
        subhalo_id: root_subfind_id,
        root_snap,
        n_snaps: mpb.len(),
        n_mergers_total: mergers.len(),
        n_major_mergers,
        n_minor_mergers,
        last_major_merger_t_lb_gyr: last_major.map(|m| m.t_lb_gyr),
        last_major_merger_z: last_major.map(|m| m.redshift),
        kinetic_switch_t_lb_gyr: kinetic_switch.map(|(t, _)| t),
        kinetic_switch_z: kinetic_switch.map(|(_, z)| z),
        quenching_t_lb_gyr: quenching.map(|(t, _)| t),
        quenching_z: quenching.map(|(_, z)| z),
        final_ex_situ_frac,
    };

    Ok(AssemblyHistory {
        meta,
        mpb,
        dag_nodes,
        dag_edges,
        mergers,
    })
}

/// Specification for a secondary merger branch injected into a deterministic demo SubLink tree.
struct DemoMergerSpec {
    merge_snap_idx: usize, // index into demo snaps array where coalescence occurs
    mass_ratio: f64,
    gas_frac: f64,
    branch_len: usize,
    subfind_seed: i64,
    with_sub_branch: bool,
}

/// Build a realistic, deterministic offline demo [`AssemblyHistory`] for one of three canonical
/// astrophysical presets:
/// - `"mw_starforming"` — TNG50-1 Subhalo 488530 (Milky Way-like star-forming disk)
/// - `"quenched_elliptical"` — TNG50-1 Subhalo 342447 (SMBH kinetic-mode quenched elliptical)
/// - `"cluster_bcg"` — TNG-Cluster BCG (rich hierarchical multi-merger DAG, $f_{\rm ex\text{-}situ} > 0.65$)
pub fn build_demo_assembly_history(preset: &str) -> Result<AssemblyHistory, String> {
    let key = preset.trim().to_ascii_lowercase();
    let mut history = match key.as_str() {
        "mw_starforming" | "mw" | "488530" => build_demo_mw_starforming(),
        "quenched_elliptical" | "elliptical" | "quenched" | "342447" => build_demo_quenched_elliptical(),
        "cluster_bcg" | "bcg" | "cluster" => build_demo_cluster_bcg(),
        other => {
            return Err(format!(
                "Unknown demo preset '{other}'. Supported presets: 'mw_starforming', 'quenched_elliptical', 'cluster_bcg'"
            ))
        }
    };
    // the made-up trees carry real subhalo ids: say so wherever the name goes
    history.meta.sim_name = format!("Demo {}", history.meta.sim_name);
    Ok(history)
}

/// Snapshot sampling grid spanning $z \approx 6.0$ (snap 13) to $z = 0.0$ (snap 99).
const DEMO_SNAPS: [i32; 44] = [
    13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 43, 45, 47, 49, 50, 52, 54, 56, 58,
    60, 62, 64, 66, 67, 69, 71, 73, 75, 77, 79, 81, 83, 85, 87, 89, 91, 93, 96, 99,
];

fn assemble_demo_tree(
    sim_name: &str,
    root_subfind_id: i64,
    mpb_raw: Vec<RawSublinkNode>,
    merger_specs: &[DemoMergerSpec],
) -> AssemblyHistory {
    let mut nodes: Vec<RawSublinkNode> = mpb_raw;
    let n_mpb = nodes.len();
    let extra_nodes: usize = merger_specs
        .iter()
        .filter(|s| s.merge_snap_idx > 0 && s.merge_snap_idx < n_mpb)
        .map(|s| s.branch_len.min(s.merge_snap_idx) + usize::from(s.with_sub_branch))
        .sum();
    nodes.reserve(extra_nodes);

    // Link MPB FirstProgenitorID / DescendantID (nodes are chronological: index 0 = earliest snap, n_mpb-1 = root)
    for i in 0..n_mpb {
        if i > 0 {
            nodes[i].first_progenitor_id = nodes[i - 1].subhalo_id;
        }
        if i + 1 < n_mpb {
            nodes[i].descendant_id = nodes[i + 1].subhalo_id;
        }
    }

    let mut next_node_id: i64 = 10_000_000;
    // Map from fp_index -> tail of NextProgenitorID linked list
    let mut sibling_tail_idx: HashMap<usize, usize> = HashMap::with_capacity(merger_specs.len());

    for spec in merger_specs {
        if spec.merge_snap_idx == 0 || spec.merge_snap_idx >= n_mpb {
            continue;
        }
        let desc_id = nodes[spec.merge_snap_idx].subhalo_id;
        let fp_idx = spec.merge_snap_idx - 1;
        let m1_star = nodes[fp_idx].mstar_msun;
        let peak_m2_star = m1_star * spec.mass_ratio;

        // Create progenitor chain going backward from merge_snap_idx - 1
        let max_len = spec.branch_len.min(spec.merge_snap_idx);
        let mut branch_indices: Vec<usize> = Vec::with_capacity(max_len);

        for step in 0..max_len {
            let snap_i = spec.merge_snap_idx - 1 - step;
            let snap_num = DEMO_SNAPS[snap_i];
            let z = tng_snap_to_redshift(snap_num);
            // Slight tidal stripping at coalescence (step == 0), peak at step == 1..2, smooth decline earlier
            let growth = if step == 0 {
                0.88
            } else if step == 1 {
                1.0
            } else {
                let frac = (step - 1) as f64 / (max_len.max(2) - 1) as f64;
                (1.0 - 0.72 * frac).max(0.18)
            };
            let ms = peak_m2_star * growth;
            let fgas = (spec.gas_frac * (1.0 + 0.12 * step as f64)).clamp(0.03, 0.85);
            let mgas = ms * fgas / (1.0 - fgas).max(0.05);
            let nid = next_node_id;
            next_node_id += 1;

            let idx = nodes.len();
            nodes.push(RawSublinkNode {
                subhalo_id: nid,
                subfind_id: spec.subfind_seed + step as i64 * 17,
                snap_num,
                redshift: Some(z),
                first_progenitor_id: -1,
                next_progenitor_id: -1,
                descendant_id: if step == 0 {
                    desc_id
                } else {
                    nodes[branch_indices[step - 1]].subhalo_id
                },
                m200c_msun: ms * 18.0,
                mstar_msun: ms,
                mstar_insitu_msun: None,
                mstar_exsitu_msun: None,
                mgas_msun: mgas,
                sfr_msun_yr: if fgas > 0.2 { ms * 1.2e-10 } else { ms * 4e-12 },
                z_gas_zsun: 0.45,
                rhalf_star_kpc: 2.0 * (ms * 1.0e-10).sqrt().sqrt(),
                mbh_msun: ms * 1.5e-3,
                mdot_bh_msun_yr: 1e-4,
                cum_egy_therm_erg: None,
                cum_egy_kin_erg: None,
            });
            if step > 0 {
                let prev_idx = branch_indices[step - 1];
                nodes[prev_idx].first_progenitor_id = nid;
            }
            branch_indices.push(idx);
        }

        // Attach head of this secondary branch to fp's NextProgenitorID chain
        if let Some(&head_idx) = branch_indices.first() {
            let head_id = nodes[head_idx].subhalo_id;
            let tail = sibling_tail_idx.get(&fp_idx).copied().unwrap_or(fp_idx);
            nodes[tail].next_progenitor_id = head_id;
            sibling_tail_idx.insert(fp_idx, head_idx);
        }

        // Optional depth-2 sub-merger into this incoming branch
        if spec.with_sub_branch && branch_indices.len() >= 4 {
            let sub_desc_idx = branch_indices[2];
            let sub_fp_idx = branch_indices[3];
            let sub_desc_id = nodes[sub_desc_idx].subhalo_id;
            let sub_snap = nodes[sub_fp_idx].snap_num;
            let sub_z = tng_snap_to_redshift(sub_snap);
            let sub_ms = nodes[sub_fp_idx].mstar_msun * 0.35;
            let sub_fgas = (spec.gas_frac + 0.15).clamp(0.1, 0.85);
            let sub_mgas = sub_ms * sub_fgas / (1.0 - sub_fgas).max(0.1);
            let sub_nid = next_node_id;
            next_node_id += 1;
            nodes.push(RawSublinkNode {
                subhalo_id: sub_nid,
                subfind_id: spec.subfind_seed + 901,
                snap_num: sub_snap,
                redshift: Some(sub_z),
                first_progenitor_id: -1,
                next_progenitor_id: -1,
                descendant_id: sub_desc_id,
                m200c_msun: sub_ms * 22.0,
                mstar_msun: sub_ms,
                mstar_insitu_msun: None,
                mstar_exsitu_msun: None,
                mgas_msun: sub_mgas,
                sfr_msun_yr: sub_ms * 2e-10,
                z_gas_zsun: 0.3,
                rhalf_star_kpc: 1.4,
                mbh_msun: sub_ms * 1e-3,
                mdot_bh_msun_yr: 1e-5,
                cum_egy_therm_erg: None,
                cum_egy_kin_erg: None,
            });
            nodes[sub_fp_idx].next_progenitor_id = sub_nid;
        }
    }

    let root_id = nodes[n_mpb - 1].subhalo_id;
    let payload = RawSublinkPayload {
        source_kind: "demo_sublink".to_string(),
        sim_name: sim_name.to_string(),
        root_subhalo_id: Some(root_id),
        root_subfind_id: Some(root_subfind_id),
        root_snap: Some(99),
        nodes,
    };

    build_assembly_history_from_raw(payload).expect("built-in demo tree must be valid")
}

fn build_demo_mw_starforming() -> AssemblyHistory {
    // TNG50-1 Subhalo 488530: Milky Way-like star-forming spiral
    // 1 early wet major merger at z ~ 2.0 (snap 33), 2 minor mergers (z ~ 1.15, z ~ 0.48), 2 mini mergers
    // Stays on SFMS to z=0; SMBH stays in thermal feedback mode (M_BH ~ 4.8e7 Msun)
    let mut mpb_raw = Vec::with_capacity(DEMO_SNAPS.len());
    let n = DEMO_SNAPS.len();
    let inv_n_m1 = 1.0 / (n - 1) as f64;
    for (i, &snap) in DEMO_SNAPS.iter().enumerate() {
        let z = tng_snap_to_redshift(snap);
        let t_lb = cached_lookback_time_gyr(snap, z);
        let t_age = (13.80 - t_lb).max(0.8);
        let f = i as f64 * inv_n_m1;

        // Smooth halo & stellar assembly with burst around z~2 major merger (i=10)
        let log_m200 = 10.15 + 1.98 * (1.0 - (-t_age / 3.4).exp()) + 0.04 * (i as f64 * 0.4).sin();
        let log_mstar = 8.15 + 2.52 * (1.0 - (-t_age / 4.2).exp());
        let m200 = (log_m200 * std::f64::consts::LN_10).exp();
        let mstar = (log_mstar * std::f64::consts::LN_10).exp();
        let exsitu_frac = (0.03 + 0.16 * (1.0 / (1.0 + (-(t_age - 3.6) / 1.4).exp()))).clamp(0.02, 0.21);
        let mstar_exs = mstar * exsitu_frac;
        let mstar_ins = (mstar - mstar_exs).max(0.0);

        let mgas = m200 * (0.115 * (1.0 + 0.22 * (-t_age / 5.0).exp()));
        // Peak SFR ~ 14 Msun/yr at cosmic noon z~1.8, declining gently to ~2.4 Msun/yr at z=0
        let merger_boost = 1.0 + 0.55 * (-((t_lb - 10.5) / 0.55).powi(2)).exp();
        let sfr = (2.3 + 10.8 * (t_age / 3.2) * (1.0 - t_age / 3.2).exp()) * merger_boost;
        let f_sqrt = f.sqrt();
        let z_gas = (0.18 + 1.12 * (f_sqrt * f_sqrt.sqrt())).clamp(0.15, 1.45);
        let rhalf = 1.1 + 5.1 * f.powf(0.85);

        // SMBH grows smoothly to ~4.8e7 Msun, staying above Weinberger+17 chi threshold (thermal mode)
        let log_mbh = 5.95 + 1.73 * (1.0 - (-t_age / 4.8).exp());
        let mbh = (log_mbh * std::f64::consts::LN_10).exp();
        let mdot_edd = eddington_mdot_msun_yr(mbh, TNG_BH_RADIATIVE_EFF);
        let lambda = (0.14 * (-t_age / 5.5).exp() + 0.008 * (1.0 + 0.25 * (i as f64 * 0.7).sin()))
            .clamp(0.004, 0.35);
        let mdot_bh = mdot_edd * lambda;

        mpb_raw.push(RawSublinkNode {
            subhalo_id: 100_000 + i as i64,
            subfind_id: if i == n - 1 { 488530 } else { 488530 - (n - 1 - i) as i64 * 311 },
            snap_num: snap,
            redshift: Some(z),
            first_progenitor_id: -1,
            next_progenitor_id: -1,
            descendant_id: -1,
            m200c_msun: m200,
            mstar_msun: mstar,
            mstar_insitu_msun: Some(mstar_ins),
            mstar_exsitu_msun: Some(mstar_exs),
            mgas_msun: mgas,
            sfr_msun_yr: sfr.max(0.1),
            z_gas_zsun: z_gas,
            rhalf_star_kpc: rhalf,
            mbh_msun: mbh,
            mdot_bh_msun_yr: mdot_bh,
            cum_egy_therm_erg: None,
            cum_egy_kin_erg: None,
        });
    }

    let merger_specs = [
        DemoMergerSpec {
            merge_snap_idx: 10, // snap 33, z = 2.00 (Major wet merger)
            mass_ratio: 0.42,
            gas_frac: 0.62,
            branch_len: 9,
            subfind_seed: 21040,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 17, // snap 47, z = 1.11 (Minor wet merger)
            mass_ratio: 0.17,
            gas_frac: 0.46,
            branch_len: 8,
            subfind_seed: 44120,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 29, // snap 69, z = 0.46 (Minor merger)
            mass_ratio: 0.12,
            gas_frac: 0.31,
            branch_len: 7,
            subfind_seed: 61880,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 22, // snap 56, z = 0.79 (Mini merger)
            mass_ratio: 0.055,
            gas_frac: 0.48,
            branch_len: 5,
            subfind_seed: 51300,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 36, // snap 83, z = 0.21 (Mini merger)
            mass_ratio: 0.04,
            gas_frac: 0.28,
            branch_len: 5,
            subfind_seed: 78200,
            with_sub_branch: false,
        },
    ];

    assemble_demo_tree("TNG50-1", 488530, mpb_raw, &merger_specs)
}

fn build_demo_quenched_elliptical() -> AssemblyHistory {
    // TNG50-1 Subhalo 342447: Massive quenched elliptical galaxy
    // Clear Weinberger+17 AGN Kinetic-Mode switch at z ~ 0.82 (snap 55/56, M_BH > 2e8 Msun)
    // followed by rapid CGM gas heating/expulsion & Quenching Epoch at z ~ 0.58 (snap 64)
    let mut mpb_raw = Vec::with_capacity(DEMO_SNAPS.len());
    let n = DEMO_SNAPS.len();
    let inv_n_m1 = 1.0 / (n - 1) as f64;
    for (i, &snap) in DEMO_SNAPS.iter().enumerate() {
        let z = tng_snap_to_redshift(snap);
        let t_lb = cached_lookback_time_gyr(snap, z);
        let t_age = (13.80 - t_lb).max(0.8);
        let f = i as f64 * inv_n_m1;

        let log_m200 = 10.65 + 2.22 * (1.0 - (-t_age / 3.0).exp());
        let log_mstar = 8.70 + 2.56 * (1.0 - (-t_age / 2.7).exp());
        let m200 = (log_m200 * std::f64::consts::LN_10).exp();
        let mstar = (log_mstar * std::f64::consts::LN_10).exp();

        // Significant ex-situ accretion (~44% at z=0) from major mergers at z~1.8 and z~1.1
        let exsitu_frac = (0.06 + 0.39 * (1.0 / (1.0 + (-(t_age - 5.2) / 1.5).exp()))).clamp(0.05, 0.46);
        let mstar_exs = mstar * exsitu_frac;
        let mstar_ins = (mstar - mstar_exs).max(0.0);

        // Gas reservoir peaks at cosmic noon, then depleted/ejected after AGN kinetic switch at z ~ 0.82
        let kin_depletion = 1.0 / (1.0 + ((z - 0.72) / 0.16).exp()); // 0 at high-z, -> 1 at low-z
        let mgas = m200 * (0.11 * (1.0 - 0.62 * kin_depletion));

        // High starburst SFR ~ 45 Msun/yr around z ~ 1.4, plunges below log sSFR = -11 around z ~ 0.58
        let sfr_high = 44.0 * (-((z - 1.45) / 1.15).powi(2)).exp().max(0.08);
        let quench_gate = 1.0 / (1.0 + ((0.64 - z) / 0.08).exp()); // drops sharply for z < 0.64
        let sfr = (sfr_high * quench_gate + 0.09 * (1.0 - quench_gate)).max(0.05);

        let z_gas = (0.28 + 1.35 * f.powf(0.6) - 0.22 * kin_depletion).clamp(0.2, 1.65);
        let rhalf = 1.3 + 7.2 * f.powf(1.1);

        // SMBH grows rapidly during major mergers past 10^8.3 Msun around z ~ 0.85 -> triggers Weinberger+17 kinetic mode!
        let log_mbh = 6.25 + 2.38 * (1.0 / (1.0 + (-(t_age - 5.1) / 1.4).exp()));
        let mbh = (log_mbh * std::f64::consts::LN_10).exp();
        let mdot_edd = eddington_mdot_msun_yr(mbh, TNG_BH_RADIATIVE_EFF);

        // Eddington ratio high (~0.2-0.4) in thermal quasar phase at z > 0.85, drops below chi(M_BH) for z <= 0.82
        let lambda = if z > 0.84 {
            (0.26 * (-((z - 1.5) / 1.6).powi(2)).exp() + 0.035).clamp(0.025, 0.45)
        } else {
            // Kinetic mode: Eddington ratio ~ 1e-4 to 3e-3, well below chi ~ 0.015..0.10
            (0.0025 * (z / 0.84).powf(1.3) + 1.6e-4 * (1.0 + 0.3 * (i as f64).sin()))
                .clamp(8e-5, 0.004)
        };
        let mdot_bh = mdot_edd * lambda;

        mpb_raw.push(RawSublinkNode {
            subhalo_id: 200_000 + i as i64,
            subfind_id: if i == n - 1 { 342447 } else { 342447 - (n - 1 - i) as i64 * 257 },
            snap_num: snap,
            redshift: Some(z),
            first_progenitor_id: -1,
            next_progenitor_id: -1,
            descendant_id: -1,
            m200c_msun: m200,
            mstar_msun: mstar,
            mstar_insitu_msun: Some(mstar_ins),
            mstar_exsitu_msun: Some(mstar_exs),
            mgas_msun: mgas,
            sfr_msun_yr: sfr,
            z_gas_zsun: z_gas,
            rhalf_star_kpc: rhalf,
            mbh_msun: mbh,
            mdot_bh_msun_yr: mdot_bh,
            cum_egy_therm_erg: None,
            cum_egy_kin_erg: None,
        });
    }

    let merger_specs = [
        DemoMergerSpec {
            merge_snap_idx: 11, // snap 35, z = 1.82 (Early wet Major merger)
            mass_ratio: 0.48,
            gas_frac: 0.56,
            branch_len: 10,
            subfind_seed: 18400,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 18, // snap 49, z = 1.04 (Major merger driving BH growth -> kinetic switch)
            mass_ratio: 0.34,
            gas_frac: 0.35,
            branch_len: 11,
            subfind_seed: 33900,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 27, // snap 66, z = 0.52 (Dry minor merger)
            mass_ratio: 0.16,
            gas_frac: 0.11,
            branch_len: 9,
            subfind_seed: 55100,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 35, // snap 81, z = 0.24 (Dry minor merger)
            mass_ratio: 0.12,
            gas_frac: 0.08,
            branch_len: 8,
            subfind_seed: 71400,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 39, // snap 89, z = 0.13 (Dry mini merger)
            mass_ratio: 0.06,
            gas_frac: 0.06,
            branch_len: 6,
            subfind_seed: 82900,
            with_sub_branch: false,
        },
    ];

    assemble_demo_tree("TNG50-1", 342447, mpb_raw, &merger_specs)
}

fn build_demo_cluster_bcg() -> AssemblyHistory {
    // TNG-Cluster BCG (Halo 0): Massive 7e14 Msun galaxy cluster central
    // Rich hierarchical multi-merger DAG (4 major + 5 minor mergers), f_ex-situ > 0.70,
    // early kinetic AGN switch at z ~ 1.5, early quenching at z ~ 1.2, M_BH ~ 5.5e9 Msun
    let mut mpb_raw = Vec::with_capacity(DEMO_SNAPS.len());
    let n = DEMO_SNAPS.len();
    let inv_n_m1 = 1.0 / (n - 1) as f64;
    for (i, &snap) in DEMO_SNAPS.iter().enumerate() {
        let z = tng_snap_to_redshift(snap);
        let t_lb = cached_lookback_time_gyr(snap, z);
        let t_age = (13.80 - t_lb).max(0.8);
        let f = i as f64 * inv_n_m1;

        let log_m200 = 11.75 + 3.12 * (1.0 - (-t_age / 3.8).exp());
        let log_mstar = 9.55 + 2.62 * (1.0 - (-t_age / 2.8).exp());
        let m200 = (log_m200 * std::f64::consts::LN_10).exp();
        let mstar = (log_mstar * std::f64::consts::LN_10).exp();

        // Ex-situ dominated BCG: ~73% ex-situ stellar mass at z=0
        let exsitu_frac = (0.14 + 0.60 * (1.0 / (1.0 + (-(t_age - 4.2) / 1.7).exp()))).clamp(0.12, 0.76);
        let mstar_exs = mstar * exsitu_frac;
        let mstar_ins = (mstar - mstar_exs).max(0.0);

        // Massive hot ICM gas halo (~13% baryon fraction)
        let mgas = m200 * (0.132 * (0.85 + 0.15 * f));

        // Intense proto-cluster starburst (> 250 Msun/yr) at z > 2, quenched by z ~ 1.2
        let sfr_high = 260.0 * (-((z - 2.6) / 1.4).powi(2)).exp().max(0.05);
        let quench_gate = 1.0 / (1.0 + ((1.28 - z) / 0.14).exp());
        let sfr = (sfr_high * quench_gate + 1.8 * (1.0 - quench_gate)).max(0.4);

        let z_gas = (0.35 + 0.85 * f.powf(0.55)).clamp(0.3, 1.25);
        let rhalf = 2.4 + 28.0 * f.powf(1.35);

        // Ultramassive SMBH reaches ~5.5e9 Msun; switches into kinetic mode early at z ~ 1.55
        let log_mbh = 7.05 + 2.70 * (1.0 / (1.0 + (-(t_age - 3.6) / 1.4).exp()));
        let mbh = (log_mbh * std::f64::consts::LN_10).exp();
        let mdot_edd = eddington_mdot_msun_yr(mbh, TNG_BH_RADIATIVE_EFF);

        let lambda = if z > 1.58 {
            (0.38 * (-((z - 2.5) / 1.8).powi(2)).exp() + 0.08).clamp(0.08, 0.55)
        } else {
            (0.004 * (z / 1.58).powf(1.2) + 2.2e-4 * (1.0 + 0.25 * (i as f64 * 0.8).cos()))
                .clamp(1.2e-4, 0.006)
        };
        let mdot_bh = mdot_edd * lambda;

        mpb_raw.push(RawSublinkNode {
            subhalo_id: 300_000 + i as i64,
            subfind_id: if i == n - 1 { 0 } else { (n - 1 - i) as i64 * 12 },
            snap_num: snap,
            redshift: Some(z),
            first_progenitor_id: -1,
            next_progenitor_id: -1,
            descendant_id: -1,
            m200c_msun: m200,
            mstar_msun: mstar,
            mstar_insitu_msun: Some(mstar_ins),
            mstar_exsitu_msun: Some(mstar_exs),
            mgas_msun: mgas,
            sfr_msun_yr: sfr,
            z_gas_zsun: z_gas,
            rhalf_star_kpc: rhalf,
            mbh_msun: mbh,
            mdot_bh_msun_yr: mdot_bh,
            cum_egy_therm_erg: None,
            cum_egy_kin_erg: None,
        });
    }

    let merger_specs = [
        DemoMergerSpec {
            merge_snap_idx: 8, // z ~ 2.44 (Wet major proto-cluster merger)
            mass_ratio: 0.68,
            gas_frac: 0.58,
            branch_len: 8,
            subfind_seed: 11200,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 14, // z ~ 1.41 (Major merger)
            mass_ratio: 0.44,
            gas_frac: 0.34,
            branch_len: 10,
            subfind_seed: 22400,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 22, // z ~ 0.79 (Dry major merger)
            mass_ratio: 0.36,
            gas_frac: 0.14,
            branch_len: 11,
            subfind_seed: 35600,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 32, // z ~ 0.36 (Late dry major BCG merger)
            mass_ratio: 0.29,
            gas_frac: 0.09,
            branch_len: 12,
            subfind_seed: 48800,
            with_sub_branch: true,
        },
        DemoMergerSpec {
            merge_snap_idx: 11, // Minor
            mass_ratio: 0.19,
            gas_frac: 0.45,
            branch_len: 7,
            subfind_seed: 15900,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 18, // Minor
            mass_ratio: 0.16,
            gas_frac: 0.24,
            branch_len: 8,
            subfind_seed: 29100,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 26, // Minor dry
            mass_ratio: 0.15,
            gas_frac: 0.12,
            branch_len: 8,
            subfind_seed: 41200,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 36, // Minor dry
            mass_ratio: 0.13,
            gas_frac: 0.07,
            branch_len: 7,
            subfind_seed: 60300,
            with_sub_branch: false,
        },
        DemoMergerSpec {
            merge_snap_idx: 40, // Minor dry
            mass_ratio: 0.11,
            gas_frac: 0.06,
            branch_len: 6,
            subfind_seed: 71500,
            with_sub_branch: false,
        },
    ];

    assemble_demo_tree("TNG-Cluster", 0, mpb_raw, &merger_specs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planck15_lookback_time_matches_exact_cosmology() {
        let t0 = planck15_lookback_time_gyr(0.0);
        let t1 = planck15_lookback_time_gyr(1.0);
        let t2 = planck15_lookback_time_gyr(2.0);
        let t3 = planck15_lookback_time_gyr(3.0);

        assert!((t0 - 0.0).abs() < 1e-12, "t_lb(0) should be 0, got {t0}");
        assert!(
            (t1 - 7.934).abs() < 0.02,
            "Planck15 t_lb(1) should be ~7.934 Gyr, got {t1:.4}"
        );
        assert!(
            (t2 - 10.514).abs() < 0.02,
            "Planck15 t_lb(2) should be ~10.514 Gyr, got {t2:.4}"
        );
        assert!(
            (t3 - 11.656).abs() < 0.03,
            "Planck15 t_lb(3) should be ~11.656 Gyr, got {t3:.4}"
        );
        assert!(t1 < t2 && t2 < t3);

        // Verify canonical TNG snapshot redshifts
        assert!((tng_snap_to_redshift(99) - 0.0).abs() < 1e-6);
        assert!((tng_snap_to_redshift(50) - 0.9973).abs() < 1e-3);
        assert!((tng_snap_to_redshift(33) - 2.0020).abs() < 1e-3);
    }

    #[test]
    fn sublink_dag_traversal_classifies_major_minor_mini_mergers_and_t_lmm() {
        // Synthetic 3-snap multi-branch SubLink tree:
        // Root node 100 (snap 99, z=0) <- FP 90 (snap 78, z~0.30) + NP 91 (minor, mu=0.18, dry)
        // Node 90 (snap 78) <- FP 80 (snap 50, z~1.00) + NP 81 (major, mu=0.40, wet) + NP 82 (mini, mu=0.05)
        let payload = RawSublinkPayload {
            source_kind: "sublink_test".to_string(),
            sim_name: "TNG50-1".to_string(),
            root_subhalo_id: Some(100),
            root_subfind_id: Some(42),
            root_snap: Some(99),
            nodes: vec![
                RawSublinkNode {
                    subhalo_id: 100,
                    subfind_id: 42,
                    snap_num: 99,
                    redshift: Some(0.0),
                    first_progenitor_id: 90,
                    next_progenitor_id: -1,
                    descendant_id: -1,
                    m200c_msun: 2e12,
                    mstar_msun: 8e10,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 1e11,
                    sfr_msun_yr: 2.0,
                    z_gas_zsun: 1.0,
                    rhalf_star_kpc: 5.0,
                    mbh_msun: 5e7,
                    mdot_bh_msun_yr: 1e-3,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
                RawSublinkNode {
                    subhalo_id: 90,
                    subfind_id: 41,
                    snap_num: 78,
                    redshift: Some(0.2977),
                    first_progenitor_id: 80,
                    next_progenitor_id: 91,
                    descendant_id: 100,
                    m200c_msun: 1.5e12,
                    mstar_msun: 5e10,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 8e10,
                    sfr_msun_yr: 4.0,
                    z_gas_zsun: 0.8,
                    rhalf_star_kpc: 4.0,
                    mbh_msun: 3e7,
                    mdot_bh_msun_yr: 2e-3,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
                RawSublinkNode {
                    subhalo_id: 91, // Minor dry merger into 100: 9e9 / 5e10 = 0.18
                    subfind_id: 901,
                    snap_num: 78,
                    redshift: Some(0.2977),
                    first_progenitor_id: -1,
                    next_progenitor_id: -1,
                    descendant_id: 100,
                    m200c_msun: 2e11,
                    mstar_msun: 9e9,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 1e9, // f_gas = 0.10 -> dry
                    sfr_msun_yr: 0.1,
                    z_gas_zsun: 0.6,
                    rhalf_star_kpc: 2.0,
                    mbh_msun: 1e7,
                    mdot_bh_msun_yr: 1e-5,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
                RawSublinkNode {
                    subhalo_id: 80,
                    subfind_id: 40,
                    snap_num: 50,
                    redshift: Some(1.0),
                    first_progenitor_id: -1,
                    next_progenitor_id: 81,
                    descendant_id: 90,
                    m200c_msun: 8e11,
                    mstar_msun: 2.5e10,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 5e10,
                    sfr_msun_yr: 12.0,
                    z_gas_zsun: 0.5,
                    rhalf_star_kpc: 3.0,
                    mbh_msun: 1e7,
                    mdot_bh_msun_yr: 5e-3,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
                RawSublinkNode {
                    subhalo_id: 81, // Major wet merger into 90: 1.0e10 / 2.5e10 = 0.40
                    subfind_id: 801,
                    snap_num: 50,
                    redshift: Some(1.0),
                    first_progenitor_id: -1,
                    next_progenitor_id: 82,
                    descendant_id: 90,
                    m200c_msun: 3e11,
                    mstar_msun: 1.0e10,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 1.5e10, // f_gas = 0.60 -> wet
                    sfr_msun_yr: 6.0,
                    z_gas_zsun: 0.4,
                    rhalf_star_kpc: 2.0,
                    mbh_msun: 5e6,
                    mdot_bh_msun_yr: 1e-3,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
                RawSublinkNode {
                    subhalo_id: 82, // Mini merger into 90: 1.25e9 / 2.5e10 = 0.05
                    subfind_id: 802,
                    snap_num: 50,
                    redshift: Some(1.0),
                    first_progenitor_id: -1,
                    next_progenitor_id: -1,
                    descendant_id: 90,
                    m200c_msun: 5e10,
                    mstar_msun: 1.25e9,
                    mstar_insitu_msun: None,
                    mstar_exsitu_msun: None,
                    mgas_msun: 1.0e9,
                    sfr_msun_yr: 0.5,
                    z_gas_zsun: 0.3,
                    rhalf_star_kpc: 1.0,
                    mbh_msun: 1e6,
                    mdot_bh_msun_yr: 1e-5,
                    cum_egy_therm_erg: None,
                    cum_egy_kin_erg: None,
                },
            ],
        };

        let hist = build_assembly_history_from_raw(payload).unwrap();
        assert_eq!(hist.mpb.len(), 3);
        assert_eq!(hist.mpb[0].snap_num, 50);
        assert_eq!(hist.mpb[2].snap_num, 99);
        assert_eq!(hist.meta.n_mergers_total, 3);
        assert_eq!(hist.meta.n_major_mergers, 1);
        assert_eq!(hist.meta.n_minor_mergers, 1);

        // Verify exact ratios and wet/dry tagging
        let major = hist
            .mergers
            .iter()
            .find(|m| m.classification == MergerClass::Major)
            .unwrap();
        assert!((major.mass_ratio - 0.40).abs() < 1e-6);
        assert!(major.is_wet);
        assert_eq!(major.snap_num, 78);
        assert!(
            (hist.meta.last_major_merger_t_lb_gyr.unwrap() - planck15_lookback_time_gyr(0.2977))
                .abs()
                < 1e-4
        );

        let minor = hist
            .mergers
            .iter()
            .find(|m| m.classification == MergerClass::Minor)
            .unwrap();
        assert!((minor.mass_ratio - 0.18).abs() < 1e-6);
        assert!(!minor.is_wet);

        assert_eq!(hist.dag_nodes.len(), 6);
        assert_eq!(hist.dag_edges.len(), 5);
    }

    #[test]
    fn weinberger17_chi_and_demo_presets_milestones_and_csv() {
        // Exact Weinberger+17 threshold checks
        assert!((weinberger17_chi_threshold(1.0e8) - 0.002).abs() < 1e-12);
        assert!((weinberger17_chi_threshold(5.0e8) - 0.05).abs() < 1e-12);
        assert!((weinberger17_chi_threshold(1.0e9) - 0.10).abs() < 1e-12); // capped at 0.1

        // 1. MW-like star-forming disk
        let mw = build_demo_assembly_history("mw_starforming").unwrap();
        assert_eq!(mw.meta.subhalo_id, 488530);
        assert_eq!(mw.meta.n_major_mergers, 1);
        assert!(mw.meta.n_minor_mergers >= 2);
        assert!(mw.meta.quenching_z.is_none(), "MW disk should stay star-forming");
        assert!(mw.meta.kinetic_switch_z.is_none(), "MW disk stays thermal-mode");
        assert!(mw.meta.final_ex_situ_frac < 0.25);

        // 2. Quenched elliptical (Subhalo 342447)
        let ell = build_demo_assembly_history("quenched_elliptical").unwrap();
        assert_eq!(ell.meta.subhalo_id, 342447);
        assert!(ell.meta.kinetic_switch_z.is_some(), "342447 must show kinetic switch");
        let kz = ell.meta.kinetic_switch_z.unwrap();
        assert!(kz > 0.5 && kz < 1.2, "Kinetic switch z={kz} expected around z~0.8");
        assert!(ell.meta.quenching_z.is_some(), "342447 must quench");
        let qz = ell.meta.quenching_z.unwrap();
        assert!(qz < kz, "Quenching (z={qz}) should follow AGN kinetic switch (z={kz})");

        // 3. TNG-Cluster BCG
        let bcg = build_demo_assembly_history("cluster_bcg").unwrap();
        assert!(bcg.meta.n_major_mergers >= 4);
        assert!(bcg.meta.final_ex_situ_frac > 0.65);
        assert!(bcg.meta.kinetic_switch_z.is_some());
        assert!(bcg.meta.quenching_z.is_some());
        assert!(bcg.dag_nodes.len() > 80);

        // 4. CSV Export
        let csv = ell.to_csv();
        assert!(csv.contains("snap_num,redshift,lookback_gyr"));
        assert!(csv.contains("chi_kin_threshold,cum_egy_therm_erg,cum_egy_kin_erg"));
        assert!(csv.contains("# Detected Mergers Along Main Progenitor Branch"));
    }

    #[test]
    fn wave94f_merger_tree_golden_parity() {
        // Verify Planck15 lookback time & TNG snapshot cache parity against naive 16-pt GL quadrature
        let t_h_gyr = KM_PER_MPC / (PLANCK15_H0 * SEC_PER_GYR);
        for &snap in &[13, 33, 50, 67, 85, 99] {
            let z = tng_snap_to_redshift(snap);
            let fast = cached_lookback_time_gyr(snap, z);
            let u_max = (1.0 + z).ln();
            let half = 0.5 * u_max;
            let mut sum = 0.0;
            for (&x, &w) in GL16_NODES.iter().zip(GL16_WEIGHTS.iter()) {
                let u = half * (x + 1.0);
                let e_z = (PLANCK15_OMEGA_M * (3.0 * u).exp() + PLANCK15_OMEGA_L).sqrt();
                sum += w / e_z;
            }
            let naive = if z <= 0.0 { 0.0 } else { t_h_gyr * half * sum };
            let rel = if naive > 0.0 {
                (fast - naive).abs() / naive
            } else {
                (fast - naive).abs()
            };
            assert!(rel <= 1e-12, "lookback parity mismatch at snap={snap}: rel={rel:.3e}");
        }

        // Verify Eddington accretion rate parity against un-canceled CGS formula
        for &mbh in &[1.0e6, 4.8e7, 5.5e9] {
            let fast = eddington_mdot_msun_yr(mbh, TNG_BH_RADIATIVE_EFF);
            let m_cgs = mbh * MSUN_CGS;
            let naive = ((4.0 * std::f64::consts::PI * G_CGS * m_cgs * M_PROTON_CGS)
                / (TNG_BH_RADIATIVE_EFF * SIGMA_T_CGS * C_CGS))
                * (SEC_PER_YR / MSUN_CGS);
            let rel = (fast - naive).abs() / naive;
            assert!(rel <= 1e-12, "Eddington parity mismatch for mbh={mbh:.2e}: rel={rel:.3e}");
        }

        // Verify O(N) kinetic switch & quenching epoch detectors match O(N^2) reference scans
        for preset in ["mw_starforming", "quenched_elliptical", "cluster_bcg"] {
            let hist = build_demo_assembly_history(preset).unwrap();
            let naive_kin = (0..hist.mpb.len()).find_map(|i| {
                let p = &hist.mpb[i];
                if p.mbh_msun <= 1.0e7
                    || p.chi_kin_threshold <= 0.0
                    || p.eddington_ratio >= p.chi_kin_threshold
                {
                    return None;
                }
                let rem = &hist.mpb[i..];
                let kin_count = rem
                    .iter()
                    .filter(|q| q.mbh_msun > 1.0e7 && q.eddington_ratio < q.chi_kin_threshold)
                    .count();
                let consec = rem
                    .iter()
                    .take(3)
                    .all(|q| q.mbh_msun > 1.0e7 && q.eddington_ratio < q.chi_kin_threshold);
                (consec && (kin_count as f64 / rem.len() as f64) >= 0.7)
                    .then_some((p.lookback_gyr, p.redshift))
            });
            assert_eq!(detect_kinetic_switch_epoch(&hist.mpb), naive_kin);

            let naive_q = if hist.mpb.last().map(|p| p.ssfr_yr_inv).unwrap_or(1.0) >= 1.0e-11 {
                None
            } else {
                (0..hist.mpb.len()).find_map(|i| {
                    let p = &hist.mpb[i];
                    if p.redshift >= 4.0 || p.mstar_msun <= 0.0 || p.ssfr_yr_inv >= 1.0e-11 {
                        return None;
                    }
                    let rem = &hist.mpb[i..];
                    let qc = rem.iter().filter(|q| q.ssfr_yr_inv < 1.0e-11).count();
                    ((qc as f64 / rem.len() as f64) >= 0.85)
                        .then_some((p.lookback_gyr, p.redshift))
                })
            };
            assert_eq!(detect_quenching_epoch(&hist.mpb), naive_q);

            // Verify rhalf sqrt().sqrt() parity
            for p in &hist.mpb {
                let ms = p.mstar_msun.max(1.0);
                let fast_r = 2.0 * (ms * 1.0e-10).sqrt().sqrt();
                let naive_r = 2.0 * (ms / 1e10).powf(0.25);
                assert!((fast_r - naive_r).abs() / naive_r <= 1e-12);
            }
        }
    }

    #[test]
    fn test_merger_tree_batch66_golden_parity() {
        for preset in ["mw_starforming", "quenched_elliptical", "cluster_bcg"] {
            let hist = build_demo_assembly_history(preset).unwrap();
            // Verify chronological MPB ordering and exact cumulative SMBH energy parity vs direct formula
            assert!(hist.mpb.windows(2).all(|w| w[0].snap_num <= w[1].snap_num));
            let mut ref_therm = 0.0_f64;
            let mut ref_kin = 0.0_f64;
            let mut prev_t_lb: Option<f64> = None;
            for p in &hist.mpb {
                let mdot_edd_ref = eddington_mdot_msun_yr(p.mbh_msun, TNG_BH_RADIATIVE_EFF);
                let lam_ref = if mdot_edd_ref > 0.0 {
                    p.mdot_bh_msun_yr / mdot_edd_ref
                } else {
                    0.0
                };
                assert!((p.eddington_ratio - lam_ref).abs() / lam_ref.max(1e-30) <= 1.0e-12);
                let dt_yr = prev_t_lb
                    .map(|pt| (pt - p.lookback_gyr).max(0.02) * 1.0e9)
                    .unwrap_or(1.5e8);
                prev_t_lb = Some(p.lookback_gyr);
                let dm_cgs = p.mdot_bh_msun_yr * dt_yr * MSUN_CGS;
                let e_base = dm_cgs * C_CGS * C_CGS;
                if p.mbh_msun > 1.0e7 && p.chi_kin_threshold > 0.0 && lam_ref < p.chi_kin_threshold {
                    ref_kin += TNG_BH_KIN_COUPLING * e_base;
                } else {
                    ref_therm += TNG_BH_THERM_COUPLING * TNG_BH_RADIATIVE_EFF * e_base;
                }
                assert!(
                    (p.cum_egy_therm_erg - ref_therm).abs() / ref_therm.max(1.0) <= 1.0e-12,
                    "thermal energy parity mismatch for {preset}"
                );
                assert!(
                    (p.cum_egy_kin_erg - ref_kin).abs() / ref_kin.max(1.0) <= 1.0e-12,
                    "kinetic energy parity mismatch for {preset}"
                );
            }

            // Verify fused single-pass merger counts & last_major match independent filters
            let ref_major = hist
                .mergers
                .iter()
                .filter(|m| m.classification == MergerClass::Major)
                .count();
            let ref_minor = hist
                .mergers
                .iter()
                .filter(|m| m.classification == MergerClass::Minor)
                .count();
            let ref_last_major = hist
                .mergers
                .iter()
                .filter(|m| m.classification == MergerClass::Major)
                .min_by(|a, b| a.t_lb_gyr.total_cmp(&b.t_lb_gyr));
            assert_eq!(hist.meta.n_major_mergers, ref_major);
            assert_eq!(hist.meta.n_minor_mergers, ref_minor);
            assert_eq!(
                hist.meta.last_major_merger_t_lb_gyr,
                ref_last_major.map(|m| m.t_lb_gyr)
            );
            assert_eq!(
                hist.meta.last_major_merger_z,
                ref_last_major.map(|m| m.redshift)
            );
        }
    }
}
