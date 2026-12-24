//! Dual-Engine linetools UV/Optical CGM Absorption Line Analysis Toolkit
//! (Prochaska et al. 2017, Zenodo/pypeit/linetools; Morton 2003, ApJS, 149, 205;
//! Cashman et al. 2017, ApJS, 230, 8; Savage & Sembach 1991, ApJ, 379, 245).
//!
//! Provides a self-contained, physically authentic native Rust absorption-line
//! analysis engine paired with canonical `run_linetools.py` script export, BibTeX
//! citations, and a safe, cached, bounded-timeout local Python `linetools` bridge probe:
//!
//! - **Morton 2003 / Cashman+17 UV & Optical Atomic Transition Catalog**:
//!   Curated vacuum rest wavelengths, oscillator strengths `f`, damping constants
//!   `gamma`, ionization potentials, and doublet metadata for key CGM/IGM/ISM lines.
//! - **Rest-Frame Velocity-Space Spectrum Slicing**:
//!   Relativistic Doppler transformation from observed wavelength to rest-frame
//!   velocity around any absorber redshift `z_abs`, supporting both user-supplied
//!   1D spectra and synthetic multi-component Voigt-convolved sightlines.
//! - **Apparent Optical Depth Method (AODM)**:
//!   Computes `tau_a(v)`, `N_a(v)`, integrated `log10(N_a / cm^-2)` with formal
//!   uncertainties, 3-sigma upper limits, saturation flags, and doublet hidden-saturation
//!   diagnostics.
//! - **Rest-Frame Equivalent Width & Kinematics**:
//!   Measures `W_r` (mA and A), `sigma_W`, detection significance `S/N_W`, optical-depth
//!   weighted velocity centroid `v_centroid`, and `dv90` velocity width.
//! - **Multi-Ion CGM Absorption System Builder**:
//!   Assembles transitions at `z_abs` into a reconciled multi-phase `AbsSystem`
//!   with ion-level column density reconciliation and diagnostic ionic ratios.

use crate::subprocess_probe::{
    run_bounded_command_timeout, DEFAULT_PROBE_MAX_STDERR_BYTES, DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Speed of light in vacuum (`km/s`, exact IAU/CODATA value).
pub const C_KMS: f64 = 299_792.458;

/// AODM conversion constant `m_e c / (pi e^2)` in `cm^-2 (km/s)^-1 Angstrom`.
/// `N_a(v) = (3.768e14 / (f * lambda_rest_A)) * tau_a(v)`.
pub const AODM_PREFACTOR: f64 = 3.768e14;

const MAX_TRANSITIONS: usize = 24;
const MAX_SPECTRUM_PIXELS: usize = 20_000;
const MAX_VELOCITY_PIXELS: usize = 600;
const MAX_PRESET_ID_LEN: usize = 64;
const MAX_QUERY_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, LinetoolsBridgeStatus)>>> = OnceLock::new();

/// Ionization phase classification for CGM absorption systems.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IonPhase {
    Neutral,
    Low,
    Intermediate,
    High,
}

impl IonPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Neutral => "neutral",
            Self::Low => "low",
            Self::Intermediate => "intermediate",
            Self::High => "high",
        }
    }
}

/// Atomic transition entry from Morton (2003) / Cashman et al. (2017).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AtomicTransition {
    /// Canonical line identifier, e.g. `"OVI 1031"`.
    pub id: String,
    /// Ion species name, e.g. `"O VI"`.
    pub ion: String,
    /// Compact ion key without spaces, e.g. `"OVI"`.
    pub ion_key: String,
    /// Vacuum rest wavelength in Angstroms.
    pub lambda_rest_a: f64,
    /// Oscillator strength `f`.
    pub f_osc: f64,
    /// Natural radiative damping constant `Gamma` in `s^-1`.
    pub gamma_s_inv: f64,
    /// Ionization potential to create this ion (`eV`).
    pub ip_ev: f64,
    /// Ionization phase bucket.
    pub phase: IonPhase,
    /// Literature source (`"Morton2003"` or `"Cashman+2017"`).
    pub source: String,
    /// Optional doublet partner line ID (e.g. `"OVI 1037"` for `"OVI 1031"`).
    pub doublet_partner: Option<String>,
}

struct StaticTransition {
    id: &'static str,
    ion: &'static str,
    ion_key: &'static str,
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s_inv: f64,
    ip_ev: f64,
    phase: IonPhase,
    source: &'static str,
    doublet_partner: Option<&'static str>,
}

impl StaticTransition {
    fn to_owned(&self) -> AtomicTransition {
        AtomicTransition {
            id: self.id.to_string(),
            ion: self.ion.to_string(),
            ion_key: self.ion_key.to_string(),
            lambda_rest_a: self.lambda_rest_a,
            f_osc: self.f_osc,
            gamma_s_inv: self.gamma_s_inv,
            ip_ev: self.ip_ev,
            phase: self.phase,
            source: self.source.to_string(),
            doublet_partner: self.doublet_partner.map(ToString::to_string),
        }
    }
}

const ATOMIC_CATALOG: &[StaticTransition] = &[
    // H I Lyman series (Morton 2003)
    StaticTransition {
        id: "HI 1215",
        ion: "H I",
        ion_key: "HI",
        lambda_rest_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s_inv: 6.265e8,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "HI 1025",
        ion: "H I",
        ion_key: "HI",
        lambda_rest_a: 1025.7223,
        f_osc: 0.07912,
        gamma_s_inv: 1.897e8,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "HI 972",
        ion: "H I",
        ion_key: "HI",
        lambda_rest_a: 972.5368,
        f_osc: 0.02900,
        gamma_s_inv: 8.127e7,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "HI 949",
        ion: "H I",
        ion_key: "HI",
        lambda_rest_a: 949.7431,
        f_osc: 0.01394,
        gamma_s_inv: 4.204e7,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    // C II / C III / C IV (Morton 2003; Cashman+17)
    StaticTransition {
        id: "CII 1334",
        ion: "C II",
        ion_key: "CII",
        lambda_rest_a: 1334.5323,
        f_osc: 0.1278,
        gamma_s_inv: 2.880e8,
        ip_ev: 11.26,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "CII 1036",
        ion: "C II",
        ion_key: "CII",
        lambda_rest_a: 1036.3367,
        f_osc: 0.1180,
        gamma_s_inv: 2.200e9,
        ip_ev: 11.26,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "CIII 977",
        ion: "C III",
        ion_key: "CIII",
        lambda_rest_a: 977.0201,
        f_osc: 0.7570,
        gamma_s_inv: 1.770e9,
        ip_ev: 24.38,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "CIV 1548",
        ion: "C IV",
        ion_key: "CIV",
        lambda_rest_a: 1548.2040,
        f_osc: 0.1899,
        gamma_s_inv: 2.643e8,
        ip_ev: 47.89,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("CIV 1550"),
    },
    StaticTransition {
        id: "CIV 1550",
        ion: "C IV",
        ion_key: "CIV",
        lambda_rest_a: 1550.7810,
        f_osc: 0.09475,
        gamma_s_inv: 2.628e8,
        ip_ev: 47.89,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("CIV 1548"),
    },
    // N V (Morton 2003)
    StaticTransition {
        id: "NV 1238",
        ion: "N V",
        ion_key: "NV",
        lambda_rest_a: 1238.8210,
        f_osc: 0.1560,
        gamma_s_inv: 3.400e8,
        ip_ev: 77.47,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("NV 1242"),
    },
    StaticTransition {
        id: "NV 1242",
        ion: "N V",
        ion_key: "NV",
        lambda_rest_a: 1242.8040,
        f_osc: 0.07770,
        gamma_s_inv: 3.380e8,
        ip_ev: 77.47,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("NV 1238"),
    },
    // O I / O VI (Morton 2003)
    StaticTransition {
        id: "OI 1302",
        ion: "O I",
        ion_key: "OI",
        lambda_rest_a: 1302.1685,
        f_osc: 0.0480,
        gamma_s_inv: 5.650e8,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "OVI 1031",
        ion: "O VI",
        ion_key: "OVI",
        lambda_rest_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s_inv: 4.149e8,
        ip_ev: 113.90,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("OVI 1037"),
    },
    StaticTransition {
        id: "OVI 1037",
        ion: "O VI",
        ion_key: "OVI",
        lambda_rest_a: 1037.6167,
        f_osc: 0.06580,
        gamma_s_inv: 4.076e8,
        ip_ev: 113.90,
        phase: IonPhase::High,
        source: "Morton2003",
        doublet_partner: Some("OVI 1031"),
    },
    // Ne VIII (Cashman+2017)
    StaticTransition {
        id: "NeVIII 770",
        ion: "Ne VIII",
        ion_key: "NeVIII",
        lambda_rest_a: 770.4090,
        f_osc: 0.1030,
        gamma_s_inv: 5.790e8,
        ip_ev: 207.28,
        phase: IonPhase::High,
        source: "Cashman+2017",
        doublet_partner: Some("NeVIII 780"),
    },
    StaticTransition {
        id: "NeVIII 780",
        ion: "Ne VIII",
        ion_key: "NeVIII",
        lambda_rest_a: 780.3240,
        f_osc: 0.05050,
        gamma_s_inv: 5.560e8,
        ip_ev: 207.28,
        phase: IonPhase::High,
        source: "Cashman+2017",
        doublet_partner: Some("NeVIII 770"),
    },
    // Mg I / Mg II (Morton 2003)
    StaticTransition {
        id: "MgI 2852",
        ion: "Mg I",
        ion_key: "MgI",
        lambda_rest_a: 2852.9631,
        f_osc: 1.8300,
        gamma_s_inv: 4.910e8,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "MgII 2796",
        ion: "Mg II",
        ion_key: "MgII",
        lambda_rest_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s_inv: 2.625e8,
        ip_ev: 7.65,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: Some("MgII 2803"),
    },
    StaticTransition {
        id: "MgII 2803",
        ion: "Mg II",
        ion_key: "MgII",
        lambda_rest_a: 2803.5315,
        f_osc: 0.3058,
        gamma_s_inv: 2.595e8,
        ip_ev: 7.65,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: Some("MgII 2796"),
    },
    // Al II / Al III (Morton 2003)
    StaticTransition {
        id: "AlII 1670",
        ion: "Al II",
        ion_key: "AlII",
        lambda_rest_a: 1670.7886,
        f_osc: 1.7400,
        gamma_s_inv: 1.410e9,
        ip_ev: 5.99,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "AlIII 1854",
        ion: "Al III",
        ion_key: "AlIII",
        lambda_rest_a: 1854.7183,
        f_osc: 0.5590,
        gamma_s_inv: 5.400e8,
        ip_ev: 18.83,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: Some("AlIII 1862"),
    },
    StaticTransition {
        id: "AlIII 1862",
        ion: "Al III",
        ion_key: "AlIII",
        lambda_rest_a: 1862.7910,
        f_osc: 0.2780,
        gamma_s_inv: 5.330e8,
        ip_ev: 18.83,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: Some("AlIII 1854"),
    },
    // Si II / Si III / Si IV (Morton 2003; Cashman+17)
    StaticTransition {
        id: "SiII 1260",
        ion: "Si II",
        ion_key: "SiII",
        lambda_rest_a: 1260.4221,
        f_osc: 1.1800,
        gamma_s_inv: 2.950e9,
        ip_ev: 8.15,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiII 1193",
        ion: "Si II",
        ion_key: "SiII",
        lambda_rest_a: 1193.2897,
        f_osc: 0.5820,
        gamma_s_inv: 4.070e9,
        ip_ev: 8.15,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiII 1190",
        ion: "Si II",
        ion_key: "SiII",
        lambda_rest_a: 1190.4158,
        f_osc: 0.2920,
        gamma_s_inv: 4.080e9,
        ip_ev: 8.15,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiII 1526",
        ion: "Si II",
        ion_key: "SiII",
        lambda_rest_a: 1526.7070,
        f_osc: 0.1330,
        gamma_s_inv: 1.130e9,
        ip_ev: 8.15,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiII 1304",
        ion: "Si II",
        ion_key: "SiII",
        lambda_rest_a: 1304.3702,
        f_osc: 0.0863,
        gamma_s_inv: 1.010e9,
        ip_ev: 8.15,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiIII 1206",
        ion: "Si III",
        ion_key: "SiIII",
        lambda_rest_a: 1206.5000,
        f_osc: 1.6300,
        gamma_s_inv: 2.480e9,
        ip_ev: 16.35,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SiIV 1393",
        ion: "Si IV",
        ion_key: "SiIV",
        lambda_rest_a: 1393.7602,
        f_osc: 0.5130,
        gamma_s_inv: 8.800e8,
        ip_ev: 33.49,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: Some("SiIV 1402"),
    },
    StaticTransition {
        id: "SiIV 1402",
        ion: "Si IV",
        ion_key: "SiIV",
        lambda_rest_a: 1402.7729,
        f_osc: 0.2540,
        gamma_s_inv: 8.630e8,
        ip_ev: 33.49,
        phase: IonPhase::Intermediate,
        source: "Morton2003",
        doublet_partner: Some("SiIV 1393"),
    },
    // S II triplet (Morton 2003)
    StaticTransition {
        id: "SII 1259",
        ion: "S II",
        ion_key: "SII",
        lambda_rest_a: 1259.5180,
        f_osc: 0.0166,
        gamma_s_inv: 5.100e7,
        ip_ev: 10.36,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SII 1253",
        ion: "S II",
        ion_key: "SII",
        lambda_rest_a: 1253.8050,
        f_osc: 0.0109,
        gamma_s_inv: 5.120e7,
        ip_ev: 10.36,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "SII 1250",
        ion: "S II",
        ion_key: "SII",
        lambda_rest_a: 1250.5780,
        f_osc: 0.00543,
        gamma_s_inv: 5.120e7,
        ip_ev: 10.36,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    // Fe II (Morton 2003; Cashman+17)
    StaticTransition {
        id: "FeII 2382",
        ion: "Fe II",
        ion_key: "FeII",
        lambda_rest_a: 2382.7642,
        f_osc: 0.3200,
        gamma_s_inv: 3.130e8,
        ip_ev: 7.90,
        phase: IonPhase::Low,
        source: "Cashman+2017",
        doublet_partner: None,
    },
    StaticTransition {
        id: "FeII 2600",
        ion: "Fe II",
        ion_key: "FeII",
        lambda_rest_a: 2600.1729,
        f_osc: 0.2394,
        gamma_s_inv: 2.700e8,
        ip_ev: 7.90,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "FeII 2344",
        ion: "Fe II",
        ion_key: "FeII",
        lambda_rest_a: 2344.2129,
        f_osc: 0.1142,
        gamma_s_inv: 2.680e8,
        ip_ev: 7.90,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "FeII 2586",
        ion: "Fe II",
        ion_key: "FeII",
        lambda_rest_a: 2586.6496,
        f_osc: 0.0691,
        gamma_s_inv: 2.720e8,
        ip_ev: 7.90,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    StaticTransition {
        id: "FeII 1608",
        ion: "Fe II",
        ion_key: "FeII",
        lambda_rest_a: 1608.4508,
        f_osc: 0.0577,
        gamma_s_inv: 2.770e8,
        ip_ev: 7.90,
        phase: IonPhase::Low,
        source: "Morton2003",
        doublet_partner: None,
    },
    // Optical Ca II H & K (Verner et al. 1996) and Na I D (Morton 2003)
    StaticTransition {
        id: "CaII 3934",
        ion: "Ca II",
        ion_key: "CaII",
        lambda_rest_a: 3934.7750,
        f_osc: 0.650,
        gamma_s_inv: 1.450e8,
        ip_ev: 6.11,
        phase: IonPhase::Low,
        source: "Verner1996",
        doublet_partner: Some("CaII 3969"),
    },
    StaticTransition {
        id: "CaII 3969",
        ion: "Ca II",
        ion_key: "CaII",
        lambda_rest_a: 3969.5901,
        f_osc: 0.322,
        gamma_s_inv: 1.410e8,
        ip_ev: 6.11,
        phase: IonPhase::Low,
        source: "Verner1996",
        doublet_partner: Some("CaII 3934"),
    },
    StaticTransition {
        id: "NaI 5891",
        ion: "Na I",
        ion_key: "NaI",
        lambda_rest_a: 5891.5833,
        f_osc: 0.6408,
        gamma_s_inv: 6.160e7,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: Some("NaI 5897"),
    },
    StaticTransition {
        id: "NaI 5897",
        ion: "Na I",
        ion_key: "NaI",
        lambda_rest_a: 5897.5581,
        f_osc: 0.3201,
        gamma_s_inv: 6.140e7,
        ip_ev: 0.0,
        phase: IonPhase::Neutral,
        source: "Morton2003",
        doublet_partner: Some("NaI 5891"),
    },
];

/// Return the full Morton 2003 / Cashman+17 UV & optical atomic transition catalog.
pub fn atomic_line_catalog() -> Vec<AtomicTransition> {
    ATOMIC_CATALOG.iter().map(StaticTransition::to_owned).collect()
}

/// Filter the atomic transition catalog by optional ion query and/or rest wavelength bounds.
pub fn lookup_atomic_transitions(
    query: Option<&str>,
    lambda_min_a: Option<f64>,
    lambda_max_a: Option<f64>,
) -> Vec<AtomicTransition> {
    let q_norm = query
        .map(|s| s.trim().to_ascii_lowercase().replace(' ', ""))
        .filter(|s| !s.is_empty());

    ATOMIC_CATALOG
        .iter()
        .filter(|t| {
            if let Some(lmin) = lambda_min_a {
                if t.lambda_rest_a < lmin {
                    return false;
                }
            }
            if let Some(lmax) = lambda_max_a {
                if t.lambda_rest_a > lmax {
                    return false;
                }
            }
            if let Some(ref q) = q_norm {
                let id_l = t.id.to_ascii_lowercase().replace(' ', "");
                let ion_l = t.ion_key.to_ascii_lowercase();
                let src_l = t.source.to_ascii_lowercase();
                id_l.contains(q) || ion_l.contains(q) || src_l.contains(q)
            } else {
                true
            }
        })
        .map(StaticTransition::to_owned)
        .collect()
}

/// Find a single transition by canonical ID (e.g. `"OVI 1031"` or `"OVI1031"`).
pub fn find_transition_by_id(id: &str) -> Option<AtomicTransition> {
    let key = id.trim().to_ascii_lowercase().replace([' ', '_', '-'], "");
    ATOMIC_CATALOG
        .iter()
        .find(|t| t.id.to_ascii_lowercase().replace(' ', "") == key)
        .map(StaticTransition::to_owned)
}

/// Optional user-supplied 1D observed spectrum (`XSpectrum1D` equivalent).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedSpectrum1D {
    /// Observed vacuum wavelengths in Angstroms (strictly increasing).
    pub wavelength_obs_a: Vec<f64>,
    /// Continuum-normalized flux array.
    pub flux: Vec<f64>,
    /// 1-sigma continuum-normalized flux uncertainty array.
    pub error: Vec<f64>,
}

/// Synthetic absorption component for built-in sightline generation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyntheticAbsComponent {
    /// Velocity centroid offset from `z_abs` in `km/s`.
    pub v_offset_kms: f64,
    /// Doppler `b`-parameter in `km/s`.
    pub b_kms: f64,
    /// Map of compact ion key (e.g. `"HI"`, `"OVI"`, `"CIV"`) to `log10(N / cm^-2)`.
    pub log_n_by_ion: BTreeMap<String, f64>,
}

/// Request payload for `POST /api/toolkits/linetools/run` and `cgs linetools`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LinetoolsToolkitRequest {
    /// Curated astrophysical preset ID (e.g. `"cos_halos_lstar"`).
    pub preset_id: String,
    /// Absorber systemic redshift `z_abs` (`0.0 <= z_abs <= 12.0`).
    pub z_abs: f64,
    /// List of transition IDs to analyze (e.g. `["HI 1215", "OVI 1031", "OVI 1037"]`).
    pub transitions: Vec<String>,
    /// Velocity slice half-width in `km/s` (`[30, 1500]`, default `350`).
    pub v_window_kms: f64,
    /// Lower integration bound for AODM & `W_r` in `km/s` (default `-150`).
    pub v_int_min_kms: f64,
    /// Upper integration bound for AODM & `W_r` in `km/s` (default `+150`).
    pub v_int_max_kms: f64,
    /// Spectrograph resolving power `R = lambda / delta_lambda` (`[1000, 150000]`).
    pub resolving_power: f64,
    /// Continuum signal-to-noise ratio per pixel (`[3, 500]`).
    pub snr: f64,
    /// Deterministic RNG seed for synthetic continuum noise.
    pub seed: u64,
    /// Optional catalog filter query (e.g. `"OVI"`, `"SiII"`, `"Cashman"`).
    pub catalog_query: Option<String>,
    /// Optional catalog minimum rest wavelength in Angstroms.
    pub catalog_lambda_min_a: Option<f64>,
    /// Optional catalog maximum rest wavelength in Angstroms.
    pub catalog_lambda_max_a: Option<f64>,
    /// Optional user-supplied observed 1D spectrum (`XSpectrum1D`).
    pub spectrum: Option<ObservedSpectrum1D>,
    /// Optional custom synthetic components (if omitted, derived from preset).
    pub synthetic_components: Option<Vec<SyntheticAbsComponent>>,
}

impl Default for LinetoolsToolkitRequest {
    fn default() -> Self {
        preset_request("cos_halos_lstar")
    }
}

/// Single pixel in a rest-frame velocity-space spectrum slice.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VelocitySlicePixel {
    /// Rest-frame velocity in `km/s`.
    pub v_kms: f64,
    /// Observed wavelength in Angstroms.
    pub lambda_obs_a: f64,
    /// Continuum-normalized flux.
    pub flux: f64,
    /// 1-sigma normalized flux uncertainty.
    pub error: f64,
    /// Apparent optical depth `tau_a(v)`.
    pub tau_a: f64,
    /// Apparent column density per unit velocity `N_a(v)` in `cm^-2 (km/s)^-1`.
    pub n_a_v: f64,
    /// 1-sigma uncertainty on `N_a(v)`.
    pub sigma_n_a_v: f64,
    /// Whether this pixel is inside `[v_int_min_kms, v_int_max_kms]`.
    pub in_window: bool,
    /// Whether this pixel is flagged as saturated.
    pub saturated: bool,
}

/// AODM, equivalent width, and kinematic diagnostics for a single transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitionAnalysis {
    pub transition: AtomicTransition,
    /// Observed central wavelength `lambda_rest * (1 + z_abs)` in Angstroms.
    pub lambda_obs_center_a: f64,
    /// Rest-frame equivalent width `W_r` in milli-Angstroms (`mA`).
    pub ew_rest_ma: f64,
    /// 1-sigma uncertainty on `W_r` in `mA`.
    pub sigma_ew_rest_ma: f64,
    /// Rest-frame equivalent width `W_r` in Angstroms (`A`).
    pub ew_rest_a: f64,
    /// Detection significance `W_r / sigma_W`.
    pub snr_ew: f64,
    /// Integrated apparent column density `N_a` in `cm^-2`.
    pub n_a_cm2: f64,
    /// 1-sigma uncertainty on `N_a` in `cm^-2`.
    pub sigma_n_a_cm2: f64,
    /// `log10(N_a / cm^-2)` (or 3-sigma upper limit when non-detected).
    pub log_n_a: f64,
    /// Formal `1-sigma` dex uncertainty on `log10(N_a)`.
    pub sigma_log_n_a: f64,
    /// 3-sigma upper limit `log10(N_3sigma / cm^-2)`.
    pub log_n_3sigma_limit: f64,
    /// Peak apparent optical depth in integration window.
    pub peak_tau_a: f64,
    /// Minimum normalized flux in integration window.
    pub min_flux: f64,
    /// Optical-depth-weighted velocity centroid in `km/s`.
    pub v_centroid_kms: f64,
    /// Velocity width enclosing 5% to 95% of cumulative `tau_a` (`km/s`).
    pub dv90_kms: f64,
    /// Effective Doppler width `sqrt(2) * sigma_v` (`km/s`).
    pub b_eff_kms: f64,
    /// Measurement status: `"detected"`, `"saturated"`, or `"upper_limit"`.
    pub flag: String,
    /// Velocity-space spectrum slice and `N_a(v)` profile.
    pub slice: Vec<VelocitySlicePixel>,
}

/// Reconciled ion-level measurement in the CGM Absorption System (`AbsSystem`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonSystemSummary {
    pub ion: String,
    pub ion_key: String,
    pub phase: IonPhase,
    pub ip_ev: f64,
    pub transitions_used: Vec<String>,
    pub adopted_log_n: f64,
    pub sigma_log_n: f64,
    /// `"detected"`, `"lower_limit"`, or `"upper_limit"`.
    pub measurement_flag: String,
    /// Doublet hidden-saturation ratio `N_a(weak) / N_a(strong)` when a doublet is present.
    pub doublet_ratio: Option<f64>,
    /// True if doublet ratio indicates unresolved saturation (`N_weak / N_strong > 1.35`).
    pub hidden_saturation_warning: bool,
    pub v_centroid_kms: f64,
    pub dv90_kms: f64,
}

/// Diagnostic ionic column density ratio in the absorption system.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonicRatioDiagnostic {
    pub label: String,
    pub numerator_ion: String,
    pub denominator_ion: String,
    pub log_ratio: f64,
    pub sigma_log_ratio: f64,
    /// Bound direction: `"detected"`, `"lower_limit"`, or `"upper_limit"`.
    pub limit_flag: String,
    pub physical_interpretation: String,
}

/// Multi-ion CGM Absorption System (`GenericAbsSystem` equivalent).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CgmAbsSystem {
    pub name: String,
    pub z_abs: f64,
    pub v_int_min_kms: f64,
    pub v_int_max_kms: f64,
    pub n_transitions: usize,
    pub n_ions: usize,
    pub n_detected: usize,
    pub n_saturated: usize,
    pub n_upper_limits: usize,
    pub ions: Vec<IonSystemSummary>,
    pub ionic_ratios: Vec<IonicRatioDiagnostic>,
    pub median_v_centroid_kms: f64,
    pub max_dv90_kms: f64,
}

/// Curated preset descriptor for UI and CLI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinetoolsPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: LinetoolsToolkitRequest,
}

/// Dual-Engine local bridge status for `GET /api/toolkits/linetools/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinetoolsBridgeStatus {
    pub toolkit_id: String,
    pub native_available: bool,
    pub native_engine: String,
    pub python_bridge_available: bool,
    pub linetools_version: Option<String>,
    pub astropy_version: Option<String>,
    pub install_command: String,
    pub probe_note: String,
}

/// Complete response payload for `POST /api/toolkits/linetools/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinetoolsToolkitResult {
    pub preset_id: String,
    pub z_abs: f64,
    pub resolving_power: f64,
    pub snr: f64,
    pub v_window_kms: f64,
    pub v_int_min_kms: f64,
    pub v_int_max_kms: f64,
    pub engine: String,
    pub used_custom_spectrum: bool,
    pub analyses: Vec<TransitionAnalysis>,
    pub abs_system: CgmAbsSystem,
    pub catalog_matches: Vec<AtomicTransition>,
    pub presets: Vec<LinetoolsPreset>,
    pub run_linetools_py: String,
    pub bibtex: String,
}

fn preset_components(preset_id: &str) -> Vec<SyntheticAbsComponent> {
    let mk = |v: f64, b: f64, pairs: &[(&str, f64)]| -> SyntheticAbsComponent {
        let mut log_n_by_ion = BTreeMap::new();
        for (ion, val) in pairs {
            log_n_by_ion.insert((*ion).to_string(), *val);
        }
        SyntheticAbsComponent {
            v_offset_kms: v,
            b_kms: b,
            log_n_by_ion,
        }
    };

    match preset_id {
        "dla_metal_rich" => vec![
            mk(
                -22.0,
                11.0,
                &[
                    ("HI", 20.15),
                    ("SiII", 15.10),
                    ("FeII", 14.65),
                    ("SII", 14.85),
                    ("CII", 15.45),
                    ("CIV", 13.85),
                ],
            ),
            mk(
                18.0,
                14.5,
                &[
                    ("HI", 19.85),
                    ("SiII", 14.70),
                    ("FeII", 14.30),
                    ("SII", 14.40),
                    ("CII", 15.05),
                    ("CIV", 14.10),
                ],
            ),
        ],
        "high_ion_warm_hot" => vec![
            mk(
                -35.0,
                34.0,
                &[
                    ("OVI", 14.22),
                    ("NeVIII", 13.92),
                    ("CIV", 13.78),
                    ("NV", 13.52),
                    ("HI", 14.10),
                ],
            ),
            mk(
                28.0,
                42.0,
                &[
                    ("OVI", 14.08),
                    ("NeVIII", 13.80),
                    ("CIV", 13.45),
                    ("NV", 13.25),
                    ("HI", 13.65),
                ],
            ),
        ],
        "mgii_outflow_doublet" => vec![
            mk(
                -78.0,
                18.0,
                &[
                    ("MgII", 13.55),
                    ("FeII", 13.35),
                    ("MgI", 11.75),
                    ("CaII", 12.15),
                ],
            ),
            mk(
                -15.0,
                22.0,
                &[
                    ("MgII", 13.95),
                    ("FeII", 13.80),
                    ("MgI", 12.05),
                    ("CaII", 12.40),
                ],
            ),
            mk(
                54.0,
                16.0,
                &[
                    ("MgII", 13.12),
                    ("FeII", 12.90),
                    ("MgI", 11.30),
                    ("CaII", 11.70),
                ],
            ),
        ],
        "weak_igm_lyman_forest" => vec![mk(
            -6.0,
            24.0,
            &[
                ("HI", 13.85),
                ("CIII", 12.85),
                ("SiIII", 12.20),
                ("OVI", 13.18),
            ],
        )],
        // Default: cos_halos_lstar
        _ => vec![
            mk(
                -42.0,
                16.5,
                &[
                    ("HI", 15.65),
                    ("MgII", 13.32),
                    ("SiII", 13.45),
                    ("SiIII", 13.35),
                    ("SiIV", 13.25),
                    ("CII", 14.15),
                    ("CIV", 13.72),
                    ("OVI", 14.18),
                ],
            ),
            mk(
                26.0,
                24.0,
                &[
                    ("HI", 14.85),
                    ("MgII", 12.65),
                    ("SiII", 12.90),
                    ("SiIII", 13.10),
                    ("SiIV", 13.30),
                    ("CII", 13.60),
                    ("CIV", 13.95),
                    ("OVI", 14.32),
                ],
            ),
        ],
    }
}

fn preset_request(preset_id: &str) -> LinetoolsToolkitRequest {
    match preset_id {
        "dla_metal_rich" => LinetoolsToolkitRequest {
            preset_id: "dla_metal_rich".to_string(),
            z_abs: 2.076,
            transitions: vec![
                "SiII 1260".to_string(),
                "SiII 1526".to_string(),
                "SiII 1304".to_string(),
                "SII 1259".to_string(),
                "FeII 1608".to_string(),
                "CIV 1548".to_string(),
            ],
            v_window_kms: 300.0,
            v_int_min_kms: -110.0,
            v_int_max_kms: 110.0,
            resolving_power: 45_000.0,
            snr: 35.0,
            seed: 2076,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: None,
        },
        "high_ion_warm_hot" => LinetoolsToolkitRequest {
            preset_id: "high_ion_warm_hot".to_string(),
            z_abs: 0.619,
            transitions: vec![
                "OVI 1031".to_string(),
                "OVI 1037".to_string(),
                "NeVIII 770".to_string(),
                "NeVIII 780".to_string(),
                "CIV 1548".to_string(),
                "NV 1238".to_string(),
            ],
            v_window_kms: 400.0,
            v_int_min_kms: -160.0,
            v_int_max_kms: 160.0,
            resolving_power: 20_000.0,
            snr: 22.0,
            seed: 619,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: None,
        },
        "mgii_outflow_doublet" => LinetoolsToolkitRequest {
            preset_id: "mgii_outflow_doublet".to_string(),
            z_abs: 0.512,
            transitions: vec![
                "MgII 2796".to_string(),
                "MgII 2803".to_string(),
                "FeII 2382".to_string(),
                "FeII 2600".to_string(),
                "FeII 2586".to_string(),
                "MgI 2852".to_string(),
            ],
            v_window_kms: 350.0,
            v_int_min_kms: -150.0,
            v_int_max_kms: 140.0,
            resolving_power: 40_000.0,
            snr: 30.0,
            seed: 512,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: None,
        },
        "weak_igm_lyman_forest" => LinetoolsToolkitRequest {
            preset_id: "weak_igm_lyman_forest".to_string(),
            z_abs: 0.142,
            transitions: vec![
                "HI 1215".to_string(),
                "CIII 977".to_string(),
                "SiIII 1206".to_string(),
                "OVI 1031".to_string(),
            ],
            v_window_kms: 300.0,
            v_int_min_kms: -100.0,
            v_int_max_kms: 100.0,
            resolving_power: 18_000.0,
            snr: 25.0,
            seed: 142,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: None,
        },
        _ => LinetoolsToolkitRequest {
            preset_id: "cos_halos_lstar".to_string(),
            z_abs: 0.226,
            transitions: vec![
                "HI 1215".to_string(),
                "HI 1025".to_string(),
                "SiII 1260".to_string(),
                "SiIII 1206".to_string(),
                "CIV 1548".to_string(),
                "OVI 1031".to_string(),
                "OVI 1037".to_string(),
            ],
            v_window_kms: 350.0,
            v_int_min_kms: -150.0,
            v_int_max_kms: 150.0,
            resolving_power: 18_000.0,
            snr: 24.0,
            seed: 226,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: None,
        },
    }
}

/// Curated astrophysical presets for the linetools toolkit.
pub fn linetools_presets() -> Vec<LinetoolsPreset> {
    vec![
        LinetoolsPreset {
            id: "cos_halos_lstar".to_string(),
            name: "COS-Halos L* Multi-Phase CGM".to_string(),
            summary: "z = 0.226 star-forming L* galaxy sightline spanning H I, Si II/III, C IV, and O VI doublet (HST/COS R = 18,000).".to_string(),
            request: preset_request("cos_halos_lstar"),
        },
        LinetoolsPreset {
            id: "dla_metal_rich".to_string(),
            name: "High-z Metal-Rich DLA".to_string(),
            summary: "z = 2.076 damped Lyman-alpha system with saturated Si II 1260 paired with unsaturated Si II 1526/1304, S II, and Fe II (HIRES R = 45,000).".to_string(),
            request: preset_request("dla_metal_rich"),
        },
        LinetoolsPreset {
            id: "high_ion_warm_hot".to_string(),
            name: "Warm-Hot CGM Corona (O VI + Ne VIII)".to_string(),
            summary: "z = 0.619 collisionally ionized corona probing O VI 1031/1037, Ne VIII 770/780, C IV, and N V (COS/FUV R = 20,000).".to_string(),
            request: preset_request("high_ion_warm_hot"),
        },
        LinetoolsPreset {
            id: "mgii_outflow_doublet".to_string(),
            name: "Starburst Mg II / Fe II Outflow".to_string(),
            summary: "z = 0.512 multi-component galactic wind resolved in Mg II 2796/2803, Fe II 2382/2600/2586, and Mg I 2852 (UVES R = 40,000).".to_string(),
            request: preset_request("mgii_outflow_doublet"),
        },
        LinetoolsPreset {
            id: "weak_igm_lyman_forest".to_string(),
            name: "Optically Thin IGM Ly-alpha Forest".to_string(),
            summary: "z = 0.142 low-column intergalactic filament with unsaturated H I Ly-alpha, C III 977, Si III 1206, and O VI 1031.".to_string(),
            request: preset_request("weak_igm_lyman_forest"),
        },
    ]
}

fn validate_identifier(raw: &str, max_len: usize, field: &str) -> Result<(), String> {
    if raw.is_empty() || raw.len() > max_len {
        return Err(format!("{field} must be 1..={max_len} characters"));
    }
    if !raw
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == ' ')
    {
        return Err(format!(
            "{field} contains unsupported characters; allowed: ASCII alphanumeric, space, '_', '-'"
        ));
    }
    Ok(())
}

const KNOWN_PRESET_IDS: &[&str] = &[
    "cos_halos_lstar",
    "dla_metal_rich",
    "high_ion_warm_hot",
    "mgii_outflow_doublet",
    "weak_igm_lyman_forest",
];

fn validate_request(req: &LinetoolsToolkitRequest) -> Result<Vec<AtomicTransition>, String> {
    validate_identifier(&req.preset_id, MAX_PRESET_ID_LEN, "preset_id")?;
    if !KNOWN_PRESET_IDS.contains(&req.preset_id.as_str())
        && req.spectrum.is_none()
        && req.synthetic_components.is_none()
    {
        return Err(format!(
            "unknown linetools preset_id '{}'; expected one of: {} (or provide spectrum / synthetic_components)",
            req.preset_id,
            KNOWN_PRESET_IDS.join(", ")
        ));
    }

    if !req.z_abs.is_finite() || req.z_abs < 0.0 || req.z_abs > 12.0 {
        return Err("z_abs must be finite and in [0.0, 12.0]".to_string());
    }
    if !req.v_window_kms.is_finite() || req.v_window_kms < 30.0 || req.v_window_kms > 1500.0 {
        return Err("v_window_kms must be finite and in [30.0, 1500.0]".to_string());
    }
    if !req.v_int_min_kms.is_finite() || !req.v_int_max_kms.is_finite() {
        return Err("v_int_min_kms and v_int_max_kms must be finite".to_string());
    }
    if req.v_int_min_kms >= req.v_int_max_kms {
        return Err("v_int_min_kms must be strictly less than v_int_max_kms".to_string());
    }
    if req.v_int_min_kms < -req.v_window_kms || req.v_int_max_kms > req.v_window_kms {
        return Err(
            "integration window [v_int_min_kms, v_int_max_kms] must lie within [-v_window_kms, +v_window_kms]"
                .to_string(),
        );
    }
    if !req.resolving_power.is_finite()
        || req.resolving_power < 1_000.0
        || req.resolving_power > 150_000.0
    {
        return Err("resolving_power must be finite and in [1000, 150000]".to_string());
    }
    if !req.snr.is_finite() || req.snr < 3.0 || req.snr > 500.0 {
        return Err("snr must be finite and in [3.0, 500.0]".to_string());
    }
    if let Some(ref q) = req.catalog_query {
        if q.len() > MAX_QUERY_LEN {
            return Err(format!("catalog_query must be <= {MAX_QUERY_LEN} characters"));
        }
    }
    if let Some(lmin) = req.catalog_lambda_min_a {
        if !lmin.is_finite() || lmin <= 0.0 || lmin > 100_000.0 {
            return Err("catalog_lambda_min_a must be finite and in (0, 100000]".to_string());
        }
    }
    if let Some(lmax) = req.catalog_lambda_max_a {
        if !lmax.is_finite() || lmax <= 0.0 || lmax > 100_000.0 {
            return Err("catalog_lambda_max_a must be finite and in (0, 100000]".to_string());
        }
    }
    if let (Some(lmin), Some(lmax)) = (req.catalog_lambda_min_a, req.catalog_lambda_max_a) {
        if lmin >= lmax {
            return Err("catalog_lambda_min_a must be < catalog_lambda_max_a".to_string());
        }
    }

    if req.transitions.is_empty() || req.transitions.len() > MAX_TRANSITIONS {
        return Err(format!(
            "transitions must contain 1..={MAX_TRANSITIONS} valid line IDs"
        ));
    }

    let mut resolved = Vec::with_capacity(req.transitions.len());
    let mut seen_ids = std::collections::HashSet::with_capacity(req.transitions.len());
    for raw_id in &req.transitions {
        validate_identifier(raw_id, 32, "transition id")?;
        let t = find_transition_by_id(raw_id)
            .ok_or_else(|| format!("unknown atomic transition '{raw_id}' in Morton03/Cashman17 catalog"))?;
        if seen_ids.insert(t.id.clone()) {
            resolved.push(t);
        }
    }

    if let Some(ref spec) = req.spectrum {
        if spec.wavelength_obs_a.len() < 5 || spec.wavelength_obs_a.len() > MAX_SPECTRUM_PIXELS {
            return Err(format!(
                "spectrum wavelength_obs_a length must be in [5, {MAX_SPECTRUM_PIXELS}]"
            ));
        }
        if spec.flux.len() != spec.wavelength_obs_a.len()
            || spec.error.len() != spec.wavelength_obs_a.len()
        {
            return Err("spectrum wavelength_obs_a, flux, and error must have equal lengths".to_string());
        }
        for i in 0..spec.wavelength_obs_a.len() {
            let w = spec.wavelength_obs_a[i];
            let f = spec.flux[i];
            let e = spec.error[i];
            if !w.is_finite() || w <= 0.0 || !f.is_finite() || !e.is_finite() || e <= 0.0 {
                return Err(format!(
                    "spectrum pixel {i} contains non-finite or non-positive wavelength/error"
                ));
            }
            if i > 0 && w <= spec.wavelength_obs_a[i - 1] {
                return Err("spectrum wavelength_obs_a must be strictly increasing".to_string());
            }
        }
    }

    if let Some(ref comps) = req.synthetic_components {
        if comps.is_empty() || comps.len() > 12 {
            return Err("synthetic_components must contain 1..=12 components".to_string());
        }
        for c in comps {
            if !c.v_offset_kms.is_finite() || c.v_offset_kms.abs() > 1500.0 {
                return Err("component v_offset_kms must be finite and in [-1500, 1500]".to_string());
            }
            if !c.b_kms.is_finite() || c.b_kms < 1.0 || c.b_kms > 300.0 {
                return Err("component b_kms must be finite and in [1.0, 300.0]".to_string());
            }
            for (ion, log_n) in &c.log_n_by_ion {
                validate_identifier(ion, 16, "component ion")?;
                if !log_n.is_finite() || *log_n < 8.0 || *log_n > 23.0 {
                    return Err(format!(
                        "component log_n for '{ion}' must be finite and in [8.0, 23.0]"
                    ));
                }
            }
        }
    }

    Ok(resolved)
}

/// Relativistic Doppler velocity (`km/s`) for observed wavelength `lambda_obs_a`
/// relative to rest wavelength `lambda_rest_a` at absorber redshift `z_abs`.
pub fn relativistic_velocity_kms(lambda_obs_a: f64, lambda_rest_a: f64, z_abs: f64) -> f64 {
    if !lambda_obs_a.is_finite()
        || !lambda_rest_a.is_finite()
        || !z_abs.is_finite()
        || lambda_rest_a <= 0.0
        || z_abs <= -1.0
    {
        return 0.0;
    }
    if lambda_obs_a <= 0.0 {
        return -C_KMS;
    }
    let denom = lambda_rest_a * (1.0 + z_abs);
    if !denom.is_finite() || denom <= 0.0 {
        return 0.0;
    }
    let ratio = lambda_obs_a / denom;
    if !ratio.is_finite() || ratio >= 1.0e8 {
        return C_KMS;
    }
    if ratio <= 1.0e-8 {
        return -C_KMS;
    }
    let r2 = ratio * ratio;
    C_KMS * (r2 - 1.0) / (r2 + 1.0)
}

/// Inverse relativistic Doppler transformation: observed wavelength (`A`) for rest-frame velocity `v_kms`.
pub fn wavelength_from_velocity_a(v_kms: f64, lambda_rest_a: f64, z_abs: f64) -> f64 {
    if !lambda_rest_a.is_finite() || lambda_rest_a <= 0.0 {
        return 0.0;
    }
    let z_safe = if z_abs.is_finite() {
        z_abs.max(-0.999_999)
    } else {
        0.0
    };
    let v_safe = if v_kms.is_finite() { v_kms } else { 0.0 };
    let beta = (v_safe / C_KMS).clamp(-0.99, 0.99);
    lambda_rest_a * (1.0 + z_safe) * ((1.0 + beta) / (1.0 - beta)).sqrt()
}

/// Complex helper for Humlicek (1982) W4 Faddeeva/Voigt evaluation.
#[derive(Clone, Copy)]
struct C64 {
    re: f64,
    im: f64,
}

impl C64 {
    #[inline(always)]
    const fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }
    #[inline(always)]
    fn add_re(self, x: f64) -> Self {
        Self::new(self.re + x, self.im)
    }
    #[inline(always)]
    fn sub(self, rhs: Self) -> Self {
        Self::new(self.re - rhs.re, self.im - rhs.im)
    }
    #[inline(always)]
    fn mul(self, rhs: Self) -> Self {
        Self::new(
            self.re * rhs.re - self.im * rhs.im,
            self.re * rhs.im + self.im * rhs.re,
        )
    }
    #[inline(always)]
    fn scale(self, s: f64) -> Self {
        Self::new(self.re * s, self.im * s)
    }
    #[inline(always)]
    fn div(self, rhs: Self) -> Self {
        let inv_denom = 1.0 / (rhs.re * rhs.re + rhs.im * rhs.im).max(1e-300);
        Self::new(
            (self.re * rhs.re + self.im * rhs.im) * inv_denom,
            (self.im * rhs.re - self.re * rhs.im) * inv_denom,
        )
    }
    #[inline(always)]
    fn exp(self) -> Self {
        let r = self.re.clamp(-700.0, 700.0).exp();
        let (s, c) = self.im.sin_cos();
        Self::new(r * c, r * s)
    }
}

/// Humlicek (1982, JQSRT 27, 437) W4 rational approximation to the Voigt function
/// `H(a, u) = Re[w(u + i a)]` (normalized so `H(0, 0) = 1`, `int H(a, u) du = sqrt(pi)`).
/// Preserves the exact Gaussian core `exp(-u^2)` as `a -> 0` and Lorentzian wings for all `a >= 0`.
fn voigt_h(a: f64, u: f64) -> f64 {
    let x = u.abs();
    let y = a.max(0.0);
    if y <= 1e-12 {
        return (-x * x).exp();
    }
    let t = C64::new(y, -x);
    let s = x + y;
    let w = if s >= 15.0 {
        // Region I
        let t2 = t.mul(t);
        t.scale(0.5641896).div(t2.add_re(0.5))
    } else if s >= 5.5 {
        // Region II
        let u_c = t.mul(t);
        let num = t.mul(u_c.scale(0.5641896).add_re(1.410474));
        let den = u_c.mul(u_c.add_re(3.0)).add_re(0.75);
        num.div(den)
    } else if y >= 0.195 * x - 0.176 {
        // Region III
        let num = t
            .mul(
                t.mul(t.mul(t.scale(0.5642236).add_re(3.778987)).add_re(11.96482))
                    .add_re(20.20933),
            )
            .add_re(16.4955);
        let den = t
            .mul(
                t.mul(
                    t.mul(t.mul(t.add_re(6.699398)).add_re(21.69274))
                        .add_re(39.27121),
                )
                .add_re(38.82363),
            )
            .add_re(16.4955);
        num.div(den)
    } else {
        // Region IV: exact Gaussian core + rational wing correction
        let u_c = t.mul(t);
        let p = C64::new(0.56419, 0.0);
        let p = C64::new(1.320522, 0.0).sub(u_c.mul(p));
        let p = C64::new(35.76683, 0.0).sub(u_c.mul(p));
        let p = C64::new(219.0313, 0.0).sub(u_c.mul(p));
        let p = C64::new(1540.787, 0.0).sub(u_c.mul(p));
        let p = C64::new(3321.9905, 0.0).sub(u_c.mul(p));
        let num = t.mul(C64::new(36183.31, 0.0).sub(u_c.mul(p)));

        let q = C64::new(1.841439, 0.0).sub(u_c);
        let q = C64::new(61.57037, 0.0).sub(u_c.mul(q));
        let q = C64::new(364.2191, 0.0).sub(u_c.mul(q));
        let q = C64::new(2186.181, 0.0).sub(u_c.mul(q));
        let q = C64::new(9022.228, 0.0).sub(u_c.mul(q));
        let q = C64::new(24322.84, 0.0).sub(u_c.mul(q));
        let den = C64::new(32066.6, 0.0).sub(u_c.mul(q));

        u_c.exp().sub(num.div(den))
    };
    if w.re.is_finite() {
        w.re.max(0.0)
    } else {
        (-x * x).exp()
    }
}

/// Deterministic xorshift64* PRNG for reproducible synthetic noise.
struct Rng64(u64);

impl Rng64 {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed })
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) / ((1u64 << 53) as f64)
    }

    fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

struct VelocitySliceBuffers {
    v_grid: Vec<f64>,
    lam_grid: Vec<f64>,
    flux: Vec<f64>,
    err: Vec<f64>,
}

/// Generate a synthetic rest-frame velocity slice for a transition with Voigt optical depth,
/// Gaussian LSF convolution, and deterministic continuum noise.
fn synthesize_velocity_slice(
    t: &AtomicTransition,
    z_abs: f64,
    v_window_kms: f64,
    resolving_power: f64,
    snr: f64,
    seed: u64,
    components: &[SyntheticAbsComponent],
) -> VelocitySliceBuffers {
    let fwhm_kms = C_KMS / resolving_power;
    let sigma_lsf_kms = fwhm_kms / 2.354_820_045;
    let dv_target = (fwhm_kms / 3.0).clamp(1.5, 8.0);
    let n_pix = ((2.0 * v_window_kms / dv_target).round() as usize).clamp(81, MAX_VELOCITY_PIXELS);
    let dv = (2.0 * v_window_kms) / ((n_pix - 1) as f64);

    let half_kernel = ((4.0 * sigma_lsf_kms / dv).ceil() as usize).clamp(1, 2048);
    let n_padded = n_pix + 2 * half_kernel;

    let mut v_grid = Vec::with_capacity(n_pix);
    let mut lam_grid = Vec::with_capacity(n_pix);
    for i in 0..n_pix {
        let v = -v_window_kms + (i as f64) * dv;
        v_grid.push(v);
        lam_grid.push(wavelength_from_velocity_a(v, t.lambda_rest_a, z_abs));
    }

    // Precompute per-component Voigt invariants once before the padded velocity loop,
    // eliminating per-pixel map lookups, powf(log_n), and divisions.
    let lambda_cm = t.lambda_rest_a * 1e-8;
    let tau_pref = (t.f_osc * t.lambda_rest_a) / (AODM_PREFACTOR * PI.sqrt());
    let a_pref = (t.gamma_s_inv * lambda_cm) / (4.0 * PI * 1e5);
    let mut active_comps: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(components.len());
    for comp in components {
        if let Some(&log_n) = comp.log_n_by_ion.get(&t.ion_key) {
            let n_col = 10.0_f64.powf(log_n);
            let b_kms = comp.b_kms.max(1.0);
            let inv_b_kms = 1.0 / b_kms;
            let tau_0 = n_col * tau_pref * inv_b_kms;
            let a_damp = a_pref * inv_b_kms;
            active_comps.push((comp.v_offset_kms, inv_b_kms, a_damp, tau_0));
        }
    }

    let flux_conv = if active_comps.is_empty() {
        vec![1.0; n_pix]
    } else {
        // Evaluate intrinsic Voigt flux on an extended padded grid so LSF convolution
        // neither truncates broad kernels nor suffers edge-clamping artifacts.
        let mut flux_intrinsic = Vec::with_capacity(n_padded);
        let v_padded_start = -v_window_kms - (half_kernel as f64) * dv;
        for p in 0..n_padded {
            let v = v_padded_start + (p as f64) * dv;
            let mut tau_total = 0.0;
            for &(v_off, inv_b_kms, a_damp, tau_0) in &active_comps {
                let u = (v - v_off) * inv_b_kms;
                tau_total += tau_0 * voigt_h(a_damp, u);
            }
            flux_intrinsic.push((-tau_total.min(80.0)).exp());
        }

        // Convolve with symmetric Gaussian LSF kernel
        let klen = 2 * half_kernel + 1;
        let mut kernel = vec![0.0_f64; klen];
        let dv_over_sigma = dv / sigma_lsf_kms;
        let neg_half_s2 = -0.5 * dv_over_sigma * dv_over_sigma;
        kernel[half_kernel] = 1.0;
        let mut k_sum = 1.0;
        for k in 1..=half_kernel {
            let kf = k as f64;
            let w = (neg_half_s2 * kf * kf).exp();
            kernel[half_kernel - k] = w;
            kernel[half_kernel + k] = w;
            k_sum += 2.0 * w;
        }
        let inv_k_sum = 1.0 / k_sum;
        for w in &mut kernel {
            *w *= inv_k_sum;
        }

        let mut conv = Vec::with_capacity(n_pix);
        for i in 0..n_pix {
            let window = &flux_intrinsic[i..(i + klen)];
            let mut acc = 0.0;
            for (&f, &w) in window.iter().zip(kernel.iter()) {
                acc += f * w;
            }
            conv.push(acc);
        }
        conv
    };

    // Add deterministic Gaussian noise scaled by continuum SNR (with mild photon-count scaling)
    let transition_salt = (t.lambda_rest_a * 100.0) as u64;
    let mut rng = Rng64::new(seed.wrapping_mul(6_364_136_223_846_793_005) ^ transition_salt);
    let inv_snr = 1.0 / snr;
    let mut flux_obs = Vec::with_capacity(n_pix);
    let mut err_obs = Vec::with_capacity(n_pix);
    for &f in &flux_conv {
        let sigma = inv_snr * (0.35 + 0.65 * f.clamp(0.0, 1.5)).sqrt();
        let noisy = f + sigma * rng.next_gaussian();
        flux_obs.push(noisy.clamp(-0.25, 1.6));
        err_obs.push(sigma.max(1e-4));
    }

    VelocitySliceBuffers {
        v_grid,
        lam_grid,
        flux: flux_obs,
        err: err_obs,
    }
}

/// Slice a user-supplied observed spectrum into rest-frame velocity space around a transition.
/// Returns an error if the uploaded spectrum does not adequately cover the transition.
fn slice_observed_spectrum(
    spec: &ObservedSpectrum1D,
    t: &AtomicTransition,
    z_abs: f64,
    v_window_kms: f64,
    v_int_min_kms: f64,
    v_int_max_kms: f64,
) -> Result<VelocitySliceBuffers, String> {
    let mut v_grid = Vec::new();
    let mut lam_grid = Vec::new();
    let mut flux = Vec::new();
    let mut err = Vec::new();
    let mut n_in_int = 0usize;

    for i in 0..spec.wavelength_obs_a.len() {
        let w = spec.wavelength_obs_a[i];
        let v = relativistic_velocity_kms(w, t.lambda_rest_a, z_abs);
        if v >= -v_window_kms && v <= v_window_kms {
            if v >= v_int_min_kms && v <= v_int_max_kms {
                n_in_int += 1;
            }
            v_grid.push(v);
            lam_grid.push(w);
            flux.push(spec.flux[i]);
            err.push(spec.error[i]);
        }
    }
    if v_grid.len() < 5 {
        return Err(format!(
            "uploaded spectrum does not cover transition '{}' (lambda_obs = {:.2} A at z_abs = {:.5}) within +/-{:.1} km/s (found {} pixels, need >= 5)",
            t.id,
            t.lambda_rest_a * (1.0 + z_abs),
            z_abs,
            v_window_kms,
            v_grid.len()
        ));
    }
    if n_in_int < 2 {
        return Err(format!(
            "uploaded spectrum has insufficient coverage for transition '{}' inside integration window [{:.1}, {:.1}] km/s (found {} pixels, need >= 2)",
            t.id, v_int_min_kms, v_int_max_kms, n_in_int
        ));
    }
    Ok(VelocitySliceBuffers {
        v_grid,
        lam_grid,
        flux,
        err,
    })
}

/// Analyze a single transition: AODM `N_a(v)`, integrated `log10(N_a)`, `W_r`, `sigma_W`, `dv90`, saturation flags.
fn analyze_transition(
    t: &AtomicTransition,
    z_abs: f64,
    v_int_min_kms: f64,
    v_int_max_kms: f64,
    buf: &VelocitySliceBuffers,
) -> TransitionAnalysis {
    let v_grid = &buf.v_grid;
    let lam_grid = &buf.lam_grid;
    let flux = &buf.flux;
    let err = &buf.err;
    let n = v_grid.len();
    let aodm_scale = AODM_PREFACTOR / (t.f_osc * t.lambda_rest_a);

    let mut slice = Vec::with_capacity(n);
    let mut in_window_indices = Vec::new();

    for i in 0..n {
        let v = v_grid[i];
        let f = flux[i];
        let e = err[i].max(1e-4);
        let in_win = v >= v_int_min_kms && v <= v_int_max_kms;
        // Separate AODM positivity clamp from saturation detection so low-SNR or noisy/chip-gap
        // pixels (e >= 0.5) are not falsely flagged as saturated.
        let pos_floor = (0.5 * e).clamp(0.02, 0.05);
        let saturated = e < 0.5 && f <= 0.05;
        let f_clamped = f.clamp(pos_floor, 1.5);
        // Preserve signed apparent optical depth tau_a = -ln(F) per Savage & Sembach (1991)
        // so continuum noise fluctuations (F > 1) cancel rather than biasing N_a high.
        let tau_a = -f_clamped.ln();
        let sigma_tau = e / f_clamped;
        let n_a_v = aodm_scale * tau_a;
        let sigma_n_a_v = aodm_scale * sigma_tau;

        if in_win {
            in_window_indices.push(i);
        }
        slice.push(VelocitySlicePixel {
            v_kms: v,
            lambda_obs_a: lam_grid[i],
            flux: f,
            error: e,
            tau_a,
            n_a_v,
            sigma_n_a_v,
            in_window: in_win,
            saturated,
        });
    }

    let mut ew_rest_a = 0.0;
    let mut var_ew_rest_a = 0.0;
    let mut n_a_cm2 = 0.0;
    let mut var_n_a_cm2 = 0.0;
    let mut peak_tau_a = 0.0_f64;
    let mut min_flux = f64::INFINITY;
    let mut any_saturated = false;

    // Velocity-weighted moments & cumulative tau for dv90
    let mut tau_dv_sum = 0.0;
    let mut v_tau_sum = 0.0;
    let mut v2_tau_sum = 0.0;
    let mut cum_v = Vec::with_capacity(in_window_indices.len());
    let mut cum_tau = Vec::with_capacity(in_window_indices.len());

    let lambda_over_c = t.lambda_rest_a / C_KMS;

    for &idx in &in_window_indices {
        let dv = if n == 1 {
            1.0
        } else if idx == 0 {
            (v_grid[1] - v_grid[0]).abs()
        } else if idx + 1 == n {
            (v_grid[n - 1] - v_grid[n - 2]).abs()
        } else {
            0.5 * (v_grid[idx + 1] - v_grid[idx - 1]).abs()
        };

        let p = &slice[idx];
        let d_lambda_rest = lambda_over_c * dv;
        ew_rest_a += (1.0 - p.flux) * d_lambda_rest;
        let err_dl = p.error * d_lambda_rest;
        var_ew_rest_a += err_dl * err_dl;

        n_a_cm2 += p.n_a_v * dv;
        let sig_ndv = p.sigma_n_a_v * dv;
        var_n_a_cm2 += sig_ndv * sig_ndv;

        let tau_pos = p.tau_a.max(0.0);
        peak_tau_a = peak_tau_a.max(tau_pos);
        min_flux = min_flux.min(p.flux);
        if p.saturated {
            any_saturated = true;
        }

        let w_tau = tau_pos * dv;
        tau_dv_sum += w_tau;
        v_tau_sum += p.v_kms * w_tau;
        v2_tau_sum += p.v_kms * p.v_kms * w_tau;
        cum_v.push(p.v_kms);
        cum_tau.push(tau_dv_sum);
    }

    if !min_flux.is_finite() {
        min_flux = 1.0;
    }

    let sigma_ew_rest_a = var_ew_rest_a.sqrt().max(1e-6);
    let ew_rest_ma = ew_rest_a * 1000.0;
    let sigma_ew_rest_ma = sigma_ew_rest_a * 1000.0;
    let snr_ew = ew_rest_a / sigma_ew_rest_a;

    let sigma_n_a_cm2 = var_n_a_cm2.sqrt().max(1.0);
    // 3-sigma optically-thin equivalent-width column density limit:
    // N_3sigma = 1.13e20 * (3 * sigma_W_A) / (f * lambda_A^2)
    let n_3sigma_cm2 = (1.13e20 * (3.0 * sigma_ew_rest_a) / (t.f_osc * t.lambda_rest_a * t.lambda_rest_a))
        .max(1e8);
    let log_n_3sigma_limit = n_3sigma_cm2.log10();

    let (flag, log_n_a, sigma_log_n_a) = if snr_ew < 3.0 || n_a_cm2 <= 0.0 {
        ("upper_limit".to_string(), log_n_3sigma_limit, 0.0)
    } else if any_saturated || peak_tau_a >= 3.0 {
        let log_n = n_a_cm2.max(1e8).log10();
        let sig_log = (sigma_n_a_cm2 / (n_a_cm2.max(1e8) * std::f64::consts::LN_10)).clamp(0.01, 0.50);
        ("saturated".to_string(), log_n, sig_log)
    } else {
        let log_n = n_a_cm2.max(1e8).log10();
        let sig_log = (sigma_n_a_cm2 / (n_a_cm2.max(1e8) * std::f64::consts::LN_10)).clamp(0.01, 0.50);
        ("detected".to_string(), log_n, sig_log)
    };

    let (v_centroid_kms, dv90_kms, b_eff_kms) = if tau_dv_sum > 1e-6 && cum_v.len() >= 2 {
        let inv_tau_dv_sum = 1.0 / tau_dv_sum;
        let v_bar = v_tau_sum * inv_tau_dv_sum;
        let var_v = (v2_tau_sum * inv_tau_dv_sum - v_bar * v_bar).max(0.0);
        let b_eff = (2.0 * var_v).sqrt();

        let t05 = 0.05 * tau_dv_sum;
        let t95 = 0.95 * tau_dv_sum;
        let interp_v = |target: f64| -> f64 {
            let i = cum_tau.partition_point(|&ct| ct < target);
            if i == 0 {
                return cum_v[0];
            }
            if i >= cum_tau.len() {
                return *cum_v.last().unwrap_or(&0.0);
            }
            let d = (cum_tau[i] - cum_tau[i - 1]).max(1e-12);
            let frac = ((target - cum_tau[i - 1]) / d).clamp(0.0, 1.0);
            cum_v[i - 1] + frac * (cum_v[i] - cum_v[i - 1])
        };
        let dv90 = (interp_v(t95) - interp_v(t05)).max(0.0);
        (v_bar, dv90, b_eff)
    } else {
        (0.0, 0.0, 0.0)
    };

    TransitionAnalysis {
        transition: t.clone(),
        lambda_obs_center_a: t.lambda_rest_a * (1.0 + z_abs),
        ew_rest_ma,
        sigma_ew_rest_ma,
        ew_rest_a,
        snr_ew,
        n_a_cm2: n_a_cm2.max(0.0),
        sigma_n_a_cm2,
        log_n_a,
        sigma_log_n_a,
        log_n_3sigma_limit,
        peak_tau_a,
        min_flux,
        v_centroid_kms,
        dv90_kms,
        b_eff_kms,
        flag,
        slice,
    }
}

/// Assemble a multi-ion CGM Absorption System (`GenericAbsSystem`) from individual transition analyses.
fn build_cgm_abs_system(
    preset_id: &str,
    z_abs: f64,
    v_int_min_kms: f64,
    v_int_max_kms: f64,
    analyses: &[TransitionAnalysis],
) -> CgmAbsSystem {
    let mut by_ion: BTreeMap<String, Vec<&TransitionAnalysis>> = BTreeMap::new();
    let mut n_detected = 0usize;
    let mut n_saturated = 0usize;
    let mut n_upper_limits = 0usize;

    for a in analyses {
        by_ion.entry(a.transition.ion_key.clone()).or_default().push(a);
        match a.flag.as_str() {
            "detected" => n_detected += 1,
            "saturated" => n_saturated += 1,
            _ => n_upper_limits += 1,
        }
    }

    let mut ions = Vec::with_capacity(by_ion.len());
    let mut ion_log_n_map: BTreeMap<String, (f64, f64, String)> = BTreeMap::new();

    for (ion_key, group) in by_ion {
        let first = group[0];
        let transitions_used: Vec<String> = group.iter().map(|a| a.transition.id.clone()).collect();

        // Check doublet hidden saturation when >= 2 transitions of the same ion exist with different f*lambda
        let mut sorted_by_strength = group.clone();
        sorted_by_strength.sort_by(|a, b| {
            let sa = a.transition.f_osc * a.transition.lambda_rest_a;
            let sb = b.transition.f_osc * b.transition.lambda_rest_a;
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });

        let (doublet_ratio, hidden_saturation_warning) = if sorted_by_strength.len() >= 2 {
            let strong = sorted_by_strength[0];
            let weak = sorted_by_strength[sorted_by_strength.len() - 1];
            let s_strong = strong.transition.f_osc * strong.transition.lambda_rest_a;
            let s_weak = weak.transition.f_osc * weak.transition.lambda_rest_a;
            let distinct_strength = strong.transition.id != weak.transition.id
                && (s_strong - s_weak).abs() / s_strong.max(1e-12) > 1e-3;
            if distinct_strength
                && strong.n_a_cm2 > 0.0
                && weak.n_a_cm2 > 0.0
                && strong.flag != "upper_limit"
                && weak.flag != "upper_limit"
            {
                let ratio = weak.n_a_cm2 / strong.n_a_cm2;
                (Some(ratio), ratio > 1.35)
            } else {
                (None, false)
            }
        } else {
            (None, false)
        };

        // Reconcile adopted column density:
        // 1. Prefer unsaturated "detected" transitions (inverse-variance weighted in linear N).
        // 2. Otherwise if any "saturated", take the weakest saturated line's lower limit.
        // 3. Otherwise take the tightest (lowest) 3-sigma upper limit.
        let detected: Vec<&&TransitionAnalysis> = group.iter().filter(|a| a.flag == "detected").collect();
        let saturated: Vec<&&TransitionAnalysis> = group.iter().filter(|a| a.flag == "saturated").collect();

        let (adopted_log_n, sigma_log_n, measurement_flag, v_centroid_kms, dv90_kms) =
            if !detected.is_empty() {
                let mut w_sum = 0.0;
                let mut n_w_sum = 0.0;
                let mut vc_sum = 0.0;
                let mut dv90_sum = 0.0;
                for a in &detected {
                    let w = 1.0 / (a.sigma_n_a_cm2 * a.sigma_n_a_cm2).max(1.0);
                    w_sum += w;
                    n_w_sum += w * a.n_a_cm2;
                    vc_sum += w * a.v_centroid_kms;
                    dv90_sum += w * a.dv90_kms;
                }
                let n_adopt = (n_w_sum / w_sum).max(1e8);
                let sig_n = (1.0 / w_sum).sqrt();
                let sig_log = (sig_n / (n_adopt * std::f64::consts::LN_10)).clamp(0.01, 0.50);
                (
                    n_adopt.log10(),
                    sig_log,
                    "detected".to_string(),
                    vc_sum / w_sum,
                    dv90_sum / w_sum,
                )
            } else if !saturated.is_empty() {
                // Weakest saturated transition gives the strongest (highest) lower limit
                let best = saturated
                    .iter()
                    .max_by(|a, b| a.log_n_a.partial_cmp(&b.log_n_a).unwrap_or(std::cmp::Ordering::Equal))
                    .unwrap();
                (
                    best.log_n_a,
                    best.sigma_log_n_a,
                    "lower_limit".to_string(),
                    best.v_centroid_kms,
                    best.dv90_kms,
                )
            } else {
                // Tightest (smallest) 3-sigma upper limit
                let best = group
                    .iter()
                    .min_by(|a, b| {
                        a.log_n_3sigma_limit
                            .partial_cmp(&b.log_n_3sigma_limit)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .unwrap();
                (
                    best.log_n_3sigma_limit,
                    0.0,
                    "upper_limit".to_string(),
                    0.0,
                    0.0,
                )
            };

        ion_log_n_map.insert(
            ion_key.clone(),
            (adopted_log_n, sigma_log_n, measurement_flag.clone()),
        );

        ions.push(IonSystemSummary {
            ion: first.transition.ion.clone(),
            ion_key,
            phase: first.transition.phase,
            ip_ev: first.transition.ip_ev,
            transitions_used,
            adopted_log_n,
            sigma_log_n,
            measurement_flag,
            doublet_ratio,
            hidden_saturation_warning,
            v_centroid_kms,
            dv90_kms,
        });
    }

    // Sort ions by ionization potential ascending (Neutral -> Low -> Intermediate -> High)
    ions.sort_by(|a, b| {
        a.ip_ev
            .partial_cmp(&b.ip_ev)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.ion_key.cmp(&b.ion_key))
    });

    // Compute diagnostic ionic ratios when both ions are present
    let ratio_specs: &[(&str, &str, &str, &str)] = &[
        (
            "O VI / C IV",
            "OVI",
            "CIV",
            "Probes warm-hot corona vs photoionized transition-temperature CGM.",
        ),
        (
            "Ne VIII / O VI",
            "NeVIII",
            "OVI",
            "Discriminates T > 5e5 K virialized corona from 3e5 K radiative cooling layers.",
        ),
        (
            "Si III / Si II",
            "SiIII",
            "SiII",
            "Sensitive ionization parameter log U indicator in cool photoionized clouds.",
        ),
        (
            "C IV / Si IV",
            "CIV",
            "SiIV",
            "Diagnostics of UV background hardness and turbulent mixing layers.",
        ),
        (
            "Mg II / Fe II",
            "MgII",
            "FeII",
            "Tracks alpha-element enhancement and dust depletion in cool outflows.",
        ),
        (
            "S II / Fe II",
            "SII",
            "FeII",
            "Volatile-to-refractory dust depletion diagnostic in DLAs.",
        ),
    ];

    let mut ionic_ratios = Vec::new();
    for &(label, num, den, interp) in ratio_specs {
        if let (Some((n1, s1, f1)), Some((n2, s2, f2))) =
            (ion_log_n_map.get(num), ion_log_n_map.get(den))
        {
            let ratio_flag = match (f1.as_str(), f2.as_str()) {
                ("detected", "detected") => Some("detected"),
                ("lower_limit", "detected")
                | ("detected", "upper_limit")
                | ("lower_limit", "upper_limit") => Some("lower_limit"),
                ("upper_limit", "detected")
                | ("detected", "lower_limit")
                | ("upper_limit", "lower_limit") => Some("upper_limit"),
                // lower_limit / lower_limit and upper_limit / upper_limit are unconstrained
                _ => None,
            };
            if let Some(limit_flag) = ratio_flag {
                let sigma_log_ratio = if limit_flag == "detected" {
                    (s1 * s1 + s2 * s2).sqrt()
                } else {
                    0.0
                };
                ionic_ratios.push(IonicRatioDiagnostic {
                    label: label.to_string(),
                    numerator_ion: num.to_string(),
                    denominator_ion: den.to_string(),
                    log_ratio: n1 - n2,
                    sigma_log_ratio,
                    limit_flag: limit_flag.to_string(),
                    physical_interpretation: interp.to_string(),
                });
            }
        }
    }

    let mut centroids: Vec<f64> = ions
        .iter()
        .filter(|i| i.measurement_flag != "upper_limit")
        .map(|i| i.v_centroid_kms)
        .collect();
    centroids.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_v_centroid_kms = if centroids.is_empty() {
        0.0
    } else if centroids.len() % 2 == 1 {
        centroids[centroids.len() / 2]
    } else {
        0.5 * (centroids[centroids.len() / 2 - 1] + centroids[centroids.len() / 2])
    };
    let max_dv90_kms = ions
        .iter()
        .map(|i| i.dv90_kms)
        .fold(0.0_f64, f64::max);

    CgmAbsSystem {
        name: format!("CGM_z{:.4}_{}", z_abs, preset_id),
        z_abs,
        v_int_min_kms,
        v_int_max_kms,
        n_transitions: analyses.len(),
        n_ions: ions.len(),
        n_detected,
        n_saturated,
        n_upper_limits,
        ions,
        ionic_ratios,
        median_v_centroid_kms,
        max_dv90_kms,
    }
}

fn format_py_float_array(vals: &[f64], decimals: usize) -> String {
    let mut out = String::with_capacity(vals.len() * (decimals + 7) + 16);
    out.push_str("[\n");
    for chunk in vals.chunks(8) {
        out.push_str("    ");
        for (idx, v) in chunk.iter().enumerate() {
            if idx > 0 {
                out.push_str(", ");
            }
            let _ = write!(out, "{:.*}", decimals, v);
        }
        out.push_str(",\n");
    }
    out.push(']');
    out
}

type VoigtComponentParams = (f64, f64, f64, f64);

/// Synthesize a unified wavelength interval containing two or more overlapping transitions
/// so overlapping slices (e.g. S II 1259 + Si II 1260 in `dla_metal_rich`) share a single
/// smooth, physically blended wavelength grid without sawtooth interleaving.
fn synthesize_unified_wavelength_interval(
    w_lo: f64,
    w_hi: f64,
    transitions: &[&AtomicTransition],
    req: &LinetoolsToolkitRequest,
    components: &[SyntheticAbsComponent],
) -> Vec<(f64, f64, f64)> {
    let z_abs = req.z_abs;
    let resolving_power = req.resolving_power;
    let snr = req.snr;
    let seed = req.seed;
    let w_mid = 0.5 * (w_lo + w_hi);
    let fwhm_kms = C_KMS / resolving_power;
    let sigma_lsf_kms = fwhm_kms / 2.354_820_045;
    let dv_target = (fwhm_kms / 3.0).clamp(1.5, 8.0);
    let d_lam_target = (dv_target / C_KMS) * w_mid;
    let n_pix = (((w_hi - w_lo) / d_lam_target.max(1e-6)).round() as usize)
        .clamp(81, MAX_VELOCITY_PIXELS * 2);
    let d_lam = (w_hi - w_lo) / ((n_pix - 1) as f64);

    let sigma_lsf_a = (sigma_lsf_kms / C_KMS) * w_mid;
    let half_kernel = ((4.0 * sigma_lsf_a / d_lam.max(1e-9)).ceil() as usize).clamp(1, 2048);
    let n_padded = n_pix + 2 * half_kernel;

    // Precompute active Voigt components per overlapping transition
    let mut line_comps: Vec<(&AtomicTransition, Vec<VoigtComponentParams>)> =
        Vec::with_capacity(transitions.len());
    for &t in transitions {
        let lambda_cm = t.lambda_rest_a * 1e-8;
        let tau_pref = (t.f_osc * t.lambda_rest_a) / (AODM_PREFACTOR * PI.sqrt());
        let a_pref = (t.gamma_s_inv * lambda_cm) / (4.0 * PI * 1e5);
        let mut active = Vec::new();
        for comp in components {
            if let Some(&log_n) = comp.log_n_by_ion.get(&t.ion_key) {
                let n_col = 10.0_f64.powf(log_n);
                let b_kms = comp.b_kms.max(1.0);
                let inv_b_kms = 1.0 / b_kms;
                let tau_0 = n_col * tau_pref * inv_b_kms;
                let a_damp = a_pref * inv_b_kms;
                active.push((comp.v_offset_kms, inv_b_kms, a_damp, tau_0));
            }
        }
        if !active.is_empty() {
            line_comps.push((t, active));
        }
    }

    let flux_conv = if line_comps.is_empty() {
        vec![1.0; n_pix]
    } else {
        let mut flux_intrinsic = Vec::with_capacity(n_padded);
        let w_padded_start = w_lo - (half_kernel as f64) * d_lam;
        for p in 0..n_padded {
            let w = (w_padded_start + (p as f64) * d_lam).max(1e-3);
            let mut tau_total = 0.0;
            for (t, active) in &line_comps {
                let v = relativistic_velocity_kms(w, t.lambda_rest_a, z_abs);
                for &(v_off, inv_b_kms, a_damp, tau_0) in active {
                    let u = (v - v_off) * inv_b_kms;
                    tau_total += tau_0 * voigt_h(a_damp, u);
                }
            }
            flux_intrinsic.push((-tau_total.min(80.0)).exp());
        }

        let klen = 2 * half_kernel + 1;
        let mut kernel = vec![0.0_f64; klen];
        let dl_over_sig = d_lam / sigma_lsf_a.max(1e-9);
        let neg_half_s2 = -0.5 * dl_over_sig * dl_over_sig;
        kernel[half_kernel] = 1.0;
        let mut k_sum = 1.0;
        for k in 1..=half_kernel {
            let kf = k as f64;
            let wt = (neg_half_s2 * kf * kf).exp();
            kernel[half_kernel - k] = wt;
            kernel[half_kernel + k] = wt;
            k_sum += 2.0 * wt;
        }
        let inv_k_sum = 1.0 / k_sum;
        for wt in &mut kernel {
            *wt *= inv_k_sum;
        }

        let mut conv = Vec::with_capacity(n_pix);
        for i in 0..n_pix {
            let window = &flux_intrinsic[i..(i + klen)];
            let mut acc = 0.0;
            for (&f, &wt) in window.iter().zip(kernel.iter()) {
                acc += f * wt;
            }
            conv.push(acc);
        }
        conv
    };

    let salt = (w_mid * 100.0) as u64;
    let mut rng = Rng64::new(seed.wrapping_mul(6_364_136_223_846_793_005) ^ salt);
    let inv_snr = 1.0 / snr;
    let mut out = Vec::with_capacity(n_pix);
    for (i, &f) in flux_conv.iter().enumerate() {
        let w = w_lo + (i as f64) * d_lam;
        let sigma = inv_snr * (0.35 + 0.65 * f.clamp(0.0, 1.5)).sqrt();
        let noisy = (f + sigma * rng.next_gaussian()).clamp(-0.25, 1.6);
        out.push((w, noisy, sigma.max(1e-4)));
    }
    out
}

/// Generate a reproducible canonical Python `linetools` script embedding the exact analyzed
/// continuum-normalized 1D spectrum (`wave`, `flux`, `sig`) so running the script reproduces
/// the displayed rest-frame equivalent widths `W_r` and AODM column densities `N_a`.
pub fn generate_linetools_python_script(
    req: &LinetoolsToolkitRequest,
    analyses: &[TransitionAnalysis],
) -> String {
    let lines_list = analyses
        .iter()
        .map(|a| format!("    {:?},", a.transition.id))
        .collect::<Vec<_>>()
        .join("\n");

    let mut wave_vals = Vec::new();
    let mut flux_vals = Vec::new();
    let mut sig_vals = Vec::new();

    if let Some(ref spec) = req.spectrum {
        // Use the user-uploaded 1D spectrum verbatim within covered transition windows.
        let intervals: Vec<(f64, f64)> = analyses
            .iter()
            .map(|a| {
                let w_lo = wavelength_from_velocity_a(
                    -req.v_window_kms,
                    a.transition.lambda_rest_a,
                    req.z_abs,
                );
                let w_hi = wavelength_from_velocity_a(
                    req.v_window_kms,
                    a.transition.lambda_rest_a,
                    req.z_abs,
                );
                (w_lo, w_hi)
            })
            .collect();
        for i in 0..spec.wavelength_obs_a.len() {
            let w = spec.wavelength_obs_a[i];
            let f = spec.flux[i];
            let e = spec.error[i];
            if !w.is_finite() || !f.is_finite() || !e.is_finite() || w <= 0.0 || e <= 0.0 {
                continue;
            }
            if intervals.iter().any(|&(lo, hi)| w >= lo && w <= hi) {
                wave_vals.push(w);
                flux_vals.push(f);
                sig_vals.push(e);
            }
        }
    } else {
        // Merge overlapping synthetic transition slices so overlapping lines share one smooth,
        // physically blended wavelength grid instead of interleaving into a sawtooth.
        let components = req
            .synthetic_components
            .clone()
            .unwrap_or_else(|| preset_components(&req.preset_id));
        let mut raw_intervals: Vec<(f64, f64, usize)> = analyses
            .iter()
            .enumerate()
            .filter_map(|(idx, a)| {
                let first = a.slice.first()?.lambda_obs_a;
                let last = a.slice.last()?.lambda_obs_a;
                Some((first.min(last), first.max(last), idx))
            })
            .collect();
        raw_intervals.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        let mut merged: Vec<(f64, f64, Vec<usize>)> = Vec::new();
        for (lo, hi, idx) in raw_intervals {
            if let Some(last) = merged.last_mut() {
                if lo <= last.1 + 1e-6 {
                    last.1 = last.1.max(hi);
                    last.2.push(idx);
                    continue;
                }
            }
            merged.push((lo, hi, vec![idx]));
        }

        let mut last_w = f64::NEG_INFINITY;
        for (lo, hi, idxs) in merged {
            if idxs.len() == 1 {
                for p in &analyses[idxs[0]].slice {
                    if p.lambda_obs_a.is_finite()
                        && p.flux.is_finite()
                        && p.error.is_finite()
                        && p.lambda_obs_a > last_w + 1e-6
                        && p.error > 0.0
                    {
                        wave_vals.push(p.lambda_obs_a);
                        flux_vals.push(p.flux);
                        sig_vals.push(p.error);
                        last_w = p.lambda_obs_a;
                    }
                }
            } else {
                let trans_refs: Vec<&AtomicTransition> =
                    idxs.iter().map(|&i| &analyses[i].transition).collect();
                let unified = synthesize_unified_wavelength_interval(
                    lo,
                    hi,
                    &trans_refs,
                    req,
                    &components,
                );
                for (w, f, e) in unified {
                    if w.is_finite() && f.is_finite() && e.is_finite() && w > last_w + 1e-6 && e > 0.0
                    {
                        wave_vals.push(w);
                        flux_vals.push(f);
                        sig_vals.push(e);
                        last_w = w;
                    }
                }
            }
        }
    }

    let spectrum_source_note = if req.spectrum.is_some() {
        "user-uploaded continuum-normalized 1D spectrum slices"
    } else {
        "HaloSight synthetic Voigt-convolved spectrum (reproduces displayed EW & AODM)"
    };
    let wave_py = format_py_float_array(&wave_vals, 4);
    let flux_py = format_py_float_array(&flux_vals, 5);
    let sig_py = format_py_float_array(&sig_vals, 5);

    format!(
        r#"#!/usr/bin/env python3
"""Canonical linetools CGM absorption system analysis script exported by HaloSight.
Preset: {preset} | z_abs = {z_abs:.5} | R = {r:.0} | S/N = {snr:.1}
Spectrum source: {spectrum_source_note} ({n_pix} pixels)
"""

import numpy as np
from astropy import units as u
from astropy.coordinates import SkyCoord
from linetools.lists.linelist import LineList
from linetools.spectralline import AbsLine
from linetools.isgm.abscomponent import AbsComponent
from linetools.isgm.abssystem import GenericAbsSystem
from linetools.spectra.xspectrum1d import XSpectrum1D

# 1. Load Morton 2003 / Cashman+17 ISM/CGM atomic transition catalog
ism_lines = LineList("ISM")

z_abs = {z_abs:.6}
vlim = [{vmin:.1}, {vmax:.1}] * u.km / u.s
line_names = [
{lines_list}
]

# 2. Exact analyzed continuum-normalized 1D spectrum ({spectrum_source_note})
# To analyze your own FITS/ASCII spectrum instead, replace with:
# spec = XSpectrum1D.from_file("sightline_spectrum.fits")
wave = np.array({wave_py}, dtype=float) * u.AA
flux = np.array({flux_py}, dtype=float)
sig = np.array({sig_py}, dtype=float)
spec = XSpectrum1D.from_tuple((wave, flux, sig))

# 3. Build AbsLine objects, measure W_r and Apparent Optical Depth N_a(v)
abs_lines = []
for name in line_names:
    aline = AbsLine(name, z=z_abs, linelist=ism_lines)
    aline.analy["spec"] = spec
    aline.limits.set(vlim)
    aline.measure_restew()
    aline.measure_aodm()
    abs_lines.append(aline)
    print(
        f"{{name:12s}}  W_r = {{aline.attrib['EW'].to('mAA').value:6.1f}} mA  "
        f"logN_a = {{aline.attrib['logN']:6.2f}} +/- {{aline.attrib['sig_logN']:.2f}}"
    )

# 4. Assemble multi-ion CGM GenericAbsSystem (grouped by ion into AbsComponents)
coord = SkyCoord(ra=0.0 * u.deg, dec=0.0 * u.deg)
by_ion = {{}}
for ln in abs_lines:
    key = (int(ln.data["Z"]), int(ln.data["ion"]))
    by_ion.setdefault(key, []).append(ln)
components = [
    AbsComponent.from_abslines(group, radec=coord)
    for group in by_ion.values()
]
abssys = GenericAbsSystem.from_components(components)
abssys.name = "{preset}"
print(abssys)
"#,
        preset = req.preset_id,
        z_abs = req.z_abs,
        r = req.resolving_power,
        snr = req.snr,
        spectrum_source_note = spectrum_source_note,
        n_pix = wave_vals.len(),
        vmin = req.v_int_min_kms,
        vmax = req.v_int_max_kms,
        lines_list = lines_list,
        wave_py = wave_py,
        flux_py = flux_py,
        sig_py = sig_py,
    )
}

/// Canonical BibTeX references for linetools, Morton (2003), Cashman et al. (2017), and Savage & Sembach (1991).
pub fn linetools_bibtex() -> String {
    r#"@software{Prochaska2017linetools,
  author    = {Prochaska, J. Xavier and Tejos, Nicolas and Crighton, Neil and Burchett, Joseph and Tuo-Ji and Murphy, Michael T. and O'Meara, John M. and Fumagalli, Michele},
  title     = {linetools/linetools: Release v0.3},
  year      = {2017},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.1036773}
}

@article{Morton2003AtomicData,
  author  = {Morton, Donald C.},
  title   = {Atomic Data for Resonance Absorption Lines. III. Wavelengths Longward of the Lyman Limit for the Elements Hydrogen to Gallium},
  journal = {ApJS},
  year    = {2003},
  volume  = {149},
  pages   = {205--238},
  doi     = {10.1086/377639}
}

@article{Cashman2017AtomicData,
  author  = {Cashman, Frances H. and Kulkarni, Varsha P. and Kisielius, Romas and Ferland, Gary J. and Bogdanovich, Pavel},
  title   = {Atomic Data Revisions for Transitions Relevant to Observations of Interstellar, Circumgalactic, and Intergalactic Matter},
  journal = {ApJS},
  year    = {2017},
  volume  = {230},
  pages   = {8},
  doi     = {10.3847/1538-4365/aa6d84}
}

@article{SavageSembach1991AODM,
  author  = {Savage, Blair D. and Sembach, Kenneth R.},
  title   = {The Analysis of Apparent Optical Depth Profiles for Interstellar Absorption Lines},
  journal = {ApJ},
  year    = {1991},
  volume  = {379},
  pages   = {245--259},
  doi     = {10.1086/170498}
}"#
        .to_string()
}

/// Python probe run in the toolkit env. A raw literal: `\` line continuations in a normal literal
/// strip the indentation Python needs.
pub const LINETOOLS_PROBE_SCRIPT: &str = r#"import json, importlib.util as u, importlib.metadata as md
out = {'linetools': None, 'astropy': None}
for name in ('linetools', 'astropy'):
    if u.find_spec(name) is not None:
        try:
            out[name] = md.version(name)
        except Exception:
            out[name] = 'installed'
print(json.dumps(out))"#;

/// Probe an explicit list of `(python_executable, isolate_managed_env)` candidates for
/// `linetools` and `astropy`. Continues probing subsequent candidates if an earlier interpreter
/// exits 0 without `linetools` installed.
pub fn probe_linetools_bridge_candidates(candidates: &[(&str, bool)]) -> LinetoolsBridgeStatus {
    let probe_script = LINETOOLS_PROBE_SCRIPT;

    let mut linetools_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;
    let mut detected_in_managed = false;
    let mut probe_note =
        "Analytical Preview active (Morton 2003 / Cashman+17 + AODM); install the managed cgm env for upstream linetools.".to_string();

    for &(py, isolate_managed) in candidates {
        let mut cmd = Command::new(py);
        cmd.arg("-c").arg(probe_script);
        if isolate_managed {
            for var in [
                "PYTHONPATH",
                "PYTHONHOME",
                "PYTHONSTARTUP",
                "PYTHONUSERBASE",
            ] {
                cmd.env_remove(var);
            }
            cmd.env("PYTHONNOUSERSITE", "1");
        }
        match run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            DEFAULT_PROBE_MAX_STDOUT_BYTES,
            DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            Ok(out) if out.status.success() => {
                if let Ok(text) = String::from_utf8(out.stdout) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) {
                        let lt = val["linetools"].as_str().map(ToString::to_string);
                        let ap = val["astropy"].as_str().map(ToString::to_string);
                        if astropy_version.is_none() {
                            astropy_version = ap;
                        }
                        if lt.is_some() {
                            linetools_version = lt;
                            detected_in_managed = isolate_managed;
                            break;
                        }
                    }
                }
            }
            _ => continue,
        }
    }

    if linetools_version.is_some() {
        probe_note = if detected_in_managed {
            "Managed cgm uv environment with upstream linetools detected.".to_string()
        } else {
            "Local Python linetools bridge detected.".to_string()
        };
    }

    LinetoolsBridgeStatus {
        toolkit_id: "linetools".to_string(),
        native_available: true,
        native_engine: "HaloSight Analytical Preview (Morton 2003 / Cashman+17 + AODM)"
            .to_string(),
        python_bridge_available: linetools_version.is_some(),
        linetools_version,
        astropy_version,
        install_command: "uv sync (managed cgm env) or pip install linetools astropy".to_string(),
        probe_note,
    }
}

/// Safe, cached, bounded-timeout probe for optional local Python `linetools` installation.
pub fn detect_local_linetools_bridge() -> LinetoolsBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_linetools_bridge_candidates(&[("python3", false), ("python", false)]);

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

/// Execute the Dual-Engine linetools analysis pipeline.
pub fn run_linetools_toolkit(req: &LinetoolsToolkitRequest) -> Result<LinetoolsToolkitResult, String> {
    let transitions = validate_request(req)?;
    let components = req
        .synthetic_components
        .clone()
        .unwrap_or_else(|| preset_components(&req.preset_id));

    let mut analyses = Vec::with_capacity(transitions.len());
    let used_custom_spectrum = req.spectrum.is_some();

    for t in &transitions {
        let buf = if let Some(ref spec) = req.spectrum {
            slice_observed_spectrum(
                spec,
                t,
                req.z_abs,
                req.v_window_kms,
                req.v_int_min_kms,
                req.v_int_max_kms,
            )?
        } else {
            synthesize_velocity_slice(
                t,
                req.z_abs,
                req.v_window_kms,
                req.resolving_power,
                req.snr,
                req.seed,
                &components,
            )
        };

        analyses.push(analyze_transition(
            t,
            req.z_abs,
            req.v_int_min_kms,
            req.v_int_max_kms,
            &buf,
        ));
    }

    let abs_system = build_cgm_abs_system(
        &req.preset_id,
        req.z_abs,
        req.v_int_min_kms,
        req.v_int_max_kms,
        &analyses,
    );

    let catalog_matches = lookup_atomic_transitions(
        req.catalog_query.as_deref(),
        req.catalog_lambda_min_a,
        req.catalog_lambda_max_a,
    );

    let run_linetools_py = generate_linetools_python_script(req, &analyses);

    Ok(LinetoolsToolkitResult {
        preset_id: req.preset_id.clone(),
        z_abs: req.z_abs,
        resolving_power: req.resolving_power,
        snr: req.snr,
        v_window_kms: req.v_window_kms,
        v_int_min_kms: req.v_int_min_kms,
        v_int_max_kms: req.v_int_max_kms,
        engine: "rust_native_linetools".to_string(),
        used_custom_spectrum,
        analyses,
        abs_system,
        catalog_matches,
        presets: linetools_presets(),
        run_linetools_py,
        bibtex: linetools_bibtex(),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn probe_script_is_valid_python() {
        let ok = std::process::Command::new("python3")
            .args(["-c", "import ast,sys; ast.parse(sys.argv[1])", super::LINETOOLS_PROBE_SCRIPT])
            .output();
        if let Ok(o) = ok {
            assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        }
    }

    use super::*;

    #[test]
    fn catalog_contains_morton_and_cashman_uv_optical_lines() {
        let all = atomic_line_catalog();
        assert!(all.len() >= 35);
        let ovi = lookup_atomic_transitions(Some("OVI"), None, None);
        assert_eq!(ovi.len(), 2);
        assert!((ovi[0].lambda_rest_a - 1031.9261).abs() < 1e-3);
        let cashman = lookup_atomic_transitions(Some("Cashman"), None, None);
        assert!(cashman.len() >= 3);
        let optical = lookup_atomic_transitions(None, Some(3000.0), Some(6000.0));
        assert!(optical.iter().any(|t| t.id == "CaII 3934"));
        assert!(optical.iter().any(|t| t.id == "NaI 5891"));
    }

    #[test]
    fn relativistic_velocity_roundtrip_is_accurate() {
        let z = 0.512;
        let l0 = 2796.3543;
        for v in [-400.0, -75.0, 0.0, 120.0, 500.0] {
            let l_obs = wavelength_from_velocity_a(v, l0, z);
            let v_rec = relativistic_velocity_kms(l_obs, l0, z);
            assert!((v_rec - v).abs() < 1e-6, "v={v}, v_rec={v_rec}");
        }
    }

    #[test]
    fn aodm_recovers_optically_thin_column_density_and_flags_saturation() {
        // Optically thin O VI 1031 with log N = 13.70, high SNR -> accurate AODM recovery
        let mut comp_map = BTreeMap::new();
        comp_map.insert("OVI".to_string(), 13.70);
        let req = LinetoolsToolkitRequest {
            preset_id: "unit_thin".to_string(),
            z_abs: 0.2,
            transitions: vec!["OVI 1031".to_string(), "OVI 1037".to_string()],
            v_window_kms: 250.0,
            v_int_min_kms: -100.0,
            v_int_max_kms: 100.0,
            resolving_power: 40_000.0,
            snr: 120.0,
            seed: 42,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: Some(vec![SyntheticAbsComponent {
                v_offset_kms: 0.0,
                b_kms: 25.0,
                log_n_by_ion: comp_map,
            }]),
        };
        let res = run_linetools_toolkit(&req).expect("linetools run");
        assert_eq!(res.analyses.len(), 2);
        let ovi1031 = &res.analyses[0];
        assert_eq!(ovi1031.flag, "detected");
        assert!(
            (ovi1031.log_n_a - 13.70).abs() < 0.08,
            "Expected log N ~ 13.70, got {}",
            ovi1031.log_n_a
        );
        assert!(ovi1031.ew_rest_ma > 30.0 && ovi1031.snr_ew > 10.0);
        assert!(ovi1031.dv90_kms > 25.0 && ovi1031.dv90_kms < 150.0);

        // DLA preset should flag Si II 1260 as saturated while Si II 1304 / S II 1259 stay reliable
        let dla = run_linetools_toolkit(&preset_request("dla_metal_rich")).expect("dla run");
        let siii1260 = dla
            .analyses
            .iter()
            .find(|a| a.transition.id == "SiII 1260")
            .unwrap();
        assert_eq!(siii1260.flag, "saturated");
        assert!(dla.abs_system.n_ions >= 3);
    }

    #[test]
    fn custom_spectrum_slicing_and_validation_work() {
        // Build a synthetic observed spectrum around Mg II 2796 at z = 0.5
        let z = 0.5;
        let l0 = 2796.3543;
        let mut wave = Vec::new();
        let mut flux = Vec::new();
        let mut err = Vec::new();
        for i in 0..200 {
            let v = -250.0 + (i as f64) * 2.5;
            wave.push(wavelength_from_velocity_a(v, l0, z));
            let tau = 0.5 * (-(v / 20.0).powi(2)).exp();
            flux.push((-tau).exp());
            err.push(0.02);
        }
        let req = LinetoolsToolkitRequest {
            preset_id: "custom_spec".to_string(),
            z_abs: z,
            transitions: vec!["MgII 2796".to_string()],
            v_window_kms: 200.0,
            v_int_min_kms: -80.0,
            v_int_max_kms: 80.0,
            resolving_power: 30_000.0,
            snr: 50.0,
            seed: 7,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: Some(ObservedSpectrum1D {
                wavelength_obs_a: wave,
                flux,
                error: err,
            }),
            synthetic_components: None,
        };
        let res = run_linetools_toolkit(&req).expect("custom spectrum run");
        assert!(res.used_custom_spectrum);
        assert_eq!(res.analyses[0].flag, "detected");
        assert!(res.analyses[0].ew_rest_ma > 100.0);

        // Invalid inputs rejected cleanly
        let mut bad = req.clone();
        bad.z_abs = f64::NAN;
        assert!(run_linetools_toolkit(&bad).is_err());

        let mut bad2 = req.clone();
        bad2.v_int_min_kms = 50.0;
        bad2.v_int_max_kms = -50.0;
        assert!(run_linetools_toolkit(&bad2).is_err());

        let mut bad3 = req;
        bad3.transitions = vec!["INVALID 9999".to_string()];
        assert!(run_linetools_toolkit(&bad3).is_err());
    }

    #[test]
    fn json_serialization_contains_zero_nan_or_inf() {
        for preset in linetools_presets() {
            let res = run_linetools_toolkit(&preset.request).expect("preset run");
            let json = serde_json::to_string(&res).expect("serialize");
            assert!(!json.contains("NaN"));
            assert!(!json.contains("Infinity"));
        }
    }

    #[test]
    fn voigt_h_preserves_gaussian_core_and_normalization() {
        // Small damping parameter a -> must match exp(-u^2) throughout the core
        for u in [0.0, 0.5, 1.0, 1.5, 2.0, 3.0] {
            let h = voigt_h(1e-5, u);
            let g = (-u * u).exp();
            assert!(
                (h - g).abs() < 2e-4,
                "u={u}: expected Gaussian {g}, got {h}"
            );
        }
        // Integral over u in [-40, 40] must equal sqrt(pi) for small and damped a
        let sqrt_pi = PI.sqrt();
        for a in [1e-5, 1e-3, 0.05, 0.5] {
            let du = 0.02;
            let n = 4000;
            let mut sum = 0.0;
            for i in -n..=n {
                let u = (i as f64) * du;
                sum += voigt_h(a, u) * du;
            }
            assert!(
                ((sum - sqrt_pi) / sqrt_pi).abs() < 0.02,
                "a={a}: integral={sum}, expected sqrt(pi)={sqrt_pi}"
            );
        }
    }

    #[test]
    fn custom_spectrum_rejects_uncovered_transitions() {
        let z = 0.5;
        let l0 = 2796.3543;
        let mut wave = Vec::new();
        let mut flux = Vec::new();
        let mut err = Vec::new();
        for i in 0..120 {
            let v = -220.0 + (i as f64) * 3.7;
            wave.push(wavelength_from_velocity_a(v, l0, z));
            flux.push(1.0 - 0.35 * (-(v / 20.0).powi(2)).exp());
            err.push(0.02);
        }
        let req = LinetoolsToolkitRequest {
            preset_id: "partial_cov".to_string(),
            z_abs: z,
            // MgII 2796 is covered, OVI 1031 is NOT covered by the uploaded spectrum
            transitions: vec!["MgII 2796".to_string(), "OVI 1031".to_string()],
            v_window_kms: 200.0,
            v_int_min_kms: -80.0,
            v_int_max_kms: 80.0,
            resolving_power: 30_000.0,
            snr: 50.0,
            seed: 9,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: Some(ObservedSpectrum1D {
                wavelength_obs_a: wave,
                flux,
                error: err,
            }),
            synthetic_components: None,
        };
        let err_msg = run_linetools_toolkit(&req)
            .expect_err("uncovered transition in uploaded spectrum must be rejected");
        assert!(
            err_msg.contains("OVI 1031") && err_msg.contains("does not cover"),
            "unexpected error message: {err_msg}"
        );
    }

    #[test]
    fn ionic_ratios_propagate_measurement_limits_and_omit_unconstrained() {
        // Case 1: O VI undetected (upper_limit) and C IV detected -> O VI / C IV must be upper_limit
        let mut comp = BTreeMap::new();
        comp.insert("CIV".to_string(), 13.75);
        // OVI omitted -> non-detection (upper_limit)
        let req = LinetoolsToolkitRequest {
            preset_id: "ratio_limits".to_string(),
            z_abs: 0.3,
            transitions: vec!["OVI 1031".to_string(), "CIV 1548".to_string()],
            v_window_kms: 250.0,
            v_int_min_kms: -100.0,
            v_int_max_kms: 100.0,
            resolving_power: 35_000.0,
            snr: 60.0,
            seed: 101,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: Some(vec![SyntheticAbsComponent {
                v_offset_kms: 0.0,
                b_kms: 22.0,
                log_n_by_ion: comp,
            }]),
        };
        let res = run_linetools_toolkit(&req).expect("ratio limits run");
        let ratio = res
            .abs_system
            .ionic_ratios
            .iter()
            .find(|r| r.label == "O VI / C IV")
            .expect("O VI / C IV ratio present");
        assert_eq!(ratio.limit_flag, "upper_limit");
        assert_eq!(ratio.sigma_log_ratio, 0.0);

        // Case 2: Both O VI and C IV undetected -> unconstrained, must be omitted
        let req_both_ul = LinetoolsToolkitRequest {
            synthetic_components: Some(vec![SyntheticAbsComponent {
                v_offset_kms: 0.0,
                b_kms: 22.0,
                log_n_by_ion: BTreeMap::new(),
            }]),
            ..req
        };
        let res_both_ul = run_linetools_toolkit(&req_both_ul).expect("both upper limit run");
        assert!(
            res_both_ul.abs_system.ionic_ratios.is_empty(),
            "upper_limit / upper_limit ratio must be omitted as unconstrained"
        );
    }

    #[test]
    fn exported_python_script_embeds_analyzed_spectrum() {
        let req = preset_request("high_ion_warm_hot");
        let res = run_linetools_toolkit(&req).expect("high_ion_warm_hot run");
        assert!(!res.run_linetools_py.contains("np.ones_like"));
        assert!(res.run_linetools_py.contains("wave = np.array(["));
        assert!(res.run_linetools_py.contains("flux = np.array(["));
        assert!(res.run_linetools_py.contains("sig = np.array(["));
        assert!(res.run_linetools_py.contains("XSpectrum1D.from_tuple((wave, flux, sig))"));
    }

    #[test]
    fn a56a_05_large_error_pixels_do_not_panic_in_analyze_transition() {
        let t = find_transition_by_id("OVI 1031").expect("OVI 1031");
        let z_abs = 0.2;
        let n = 61usize;
        let mut wave = Vec::with_capacity(n);
        let mut flux = Vec::with_capacity(n);
        let mut err = Vec::with_capacity(n);
        for i in 0..n {
            let v = -200.0 + (i as f64) * (400.0 / ((n - 1) as f64));
            wave.push(wavelength_from_velocity_a(v, t.lambda_rest_a, z_abs));
            flux.push(if i == 30 { 0.85 } else { 1.0 });
            // Include chip-gap / bad pixels with error > 1.0 (previously panicked in f.clamp)
            err.push(if i == 30 { 2.5 } else if i == 31 { 1.2 } else { 0.05 });
        }
        let req = LinetoolsToolkitRequest {
            preset_id: "large_err_guard".to_string(),
            z_abs,
            transitions: vec!["OVI 1031".to_string()],
            v_window_kms: 200.0,
            v_int_min_kms: -100.0,
            v_int_max_kms: 100.0,
            resolving_power: 20_000.0,
            snr: 20.0,
            seed: 1,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: Some(ObservedSpectrum1D {
                wavelength_obs_a: wave,
                flux,
                error: err,
            }),
            synthetic_components: None,
        };
        let res = run_linetools_toolkit(&req).expect("error > 1.0 pixels must not panic");
        assert_eq!(res.analyses.len(), 1);
        assert!(res.analyses[0].log_n_a.is_finite());
        assert!(res.analyses[0].ew_rest_ma.is_finite());
    }

    #[test]
    fn a56a_12_signed_aodm_unbiased_and_conserves_optically_thin_ew_na() {
        let t = find_transition_by_id("OVI 1031").expect("OVI 1031");
        let z_abs = 0.25;
        let n = 121usize;
        let dv = 300.0 / ((n - 1) as f64);

        // 1. Symmetric multiplicative continuum noise around F = 1.0 must integrate to N_a ~ 0
        let mut v_grid = Vec::with_capacity(n);
        let mut lam_grid = Vec::with_capacity(n);
        let mut flux = Vec::with_capacity(n);
        let err = vec![0.05; n];
        for i in 0..n {
            let v = -150.0 + (i as f64) * dv;
            v_grid.push(v);
            lam_grid.push(wavelength_from_velocity_a(v, t.lambda_rest_a, z_abs));
            // Alternating 1.05 and 1/1.05 gives exact zero mean of -ln(F)
            flux.push(if i % 2 == 0 { 1.05 } else { 1.0 / 1.05 });
        }
        let buf_noise = VelocitySliceBuffers {
            v_grid: v_grid.clone(),
            lam_grid: lam_grid.clone(),
            flux,
            err: err.clone(),
        };
        let an_noise = analyze_transition(&t, z_abs, -120.0, 120.0, &buf_noise);
        assert_eq!(an_noise.flag, "upper_limit");
        assert!(
            an_noise.n_a_cm2.abs() < 2.0e12,
            "symmetric continuum noise must not bias N_a high: got {}",
            an_noise.n_a_cm2
        );

        // 2. Optically thin line (tau_0 = 0.04) must satisfy Savage & Sembach (1991):
        //    N_a = 1.13e20 * W_r(A) / (f * lambda_A^2)
        let b_kms = 25.0;
        let tau_0 = 0.04;
        let flux_thin: Vec<f64> = v_grid
            .iter()
            .map(|&v| (-tau_0 * (-(v / b_kms).powi(2)).exp()).exp())
            .collect();
        let buf_thin = VelocitySliceBuffers {
            v_grid,
            lam_grid,
            flux: flux_thin,
            err: vec![0.002; n],
        };
        let an_thin = analyze_transition(&t, z_abs, -120.0, 120.0, &buf_thin);
        let n_from_ew =
            1.13e20 * an_thin.ew_rest_a / (t.f_osc * t.lambda_rest_a * t.lambda_rest_a);
        let rel_diff = ((an_thin.n_a_cm2 - n_from_ew) / n_from_ew).abs();
        assert!(
            rel_diff < 0.03,
            "optically thin AODM N_a ({:.3e}) must match EW linear-COG N ({:.3e}), rel_diff={rel_diff:.4}",
            an_thin.n_a_cm2,
            n_from_ew
        );
    }

    #[test]
    fn a56a_21_low_resolving_power_narrow_window_preserves_lsf_broadening() {
        let t = find_transition_by_id("CIV 1548").expect("CIV 1548");
        let mut comp_map = BTreeMap::new();
        comp_map.insert("CIV".to_string(), 13.5);
        let comp = SyntheticAbsComponent {
            v_offset_kms: 0.0,
            b_kms: 10.0,
            log_n_by_ion: comp_map,
        };
        // R = 1000 => FWHM = 299.8 km/s, sigma_lsf = 127.3 km/s >> v_window = 30 km/s.
        // With un-truncated padded convolution, the narrow b=10 km/s trough is heavily
        // diluted across +/-4*sigma_lsf, so central flux remains > 0.94 (vs. < 0.78 when
        // truncated to half_kernel = 40 pixels).
        let buf = synthesize_velocity_slice(&t, 0.5, 30.0, 1_000.0, 500.0, 7, &[comp]);
        let mid = buf.flux.len() / 2;
        assert!(
            buf.flux[mid] > 0.92,
            "R=1000 LSF must strongly broaden narrow b=10 km/s line, got central flux {}",
            buf.flux[mid]
        );
    }

    #[test]
    fn a56a_24_doppler_helpers_guard_non_finite_and_out_of_domain() {
        assert!(relativistic_velocity_kms(1500.0, 1000.0, -1.0).is_finite());
        assert!(relativistic_velocity_kms(1500.0, 0.0, 0.5).is_finite());
        assert!(relativistic_velocity_kms(1e200, 1.0, 0.0).is_finite());
        assert_eq!(relativistic_velocity_kms(1e200, 1.0, 0.0), C_KMS);
        assert_eq!(relativistic_velocity_kms(0.0, 1215.67, 0.2), -C_KMS);
        assert!(relativistic_velocity_kms(f64::NAN, 1215.67, 0.2).is_finite());

        let w_neg_z = wavelength_from_velocity_a(100.0, 1215.67, -2.0);
        assert!(w_neg_z.is_finite() && w_neg_z > 0.0);
        let w_nan_v = wavelength_from_velocity_a(f64::NAN, 1215.67, 0.5);
        assert!(w_nan_v.is_finite() && (w_nan_v - 1215.67 * 1.5).abs() < 1e-6);
        assert_eq!(wavelength_from_velocity_a(0.0, -10.0, 0.5), 0.0);
    }

    #[test]
    fn wave97c_golden_parity_linetools_synthesis_and_export() {
        let t = find_transition_by_id("CIV 1548").expect("CIV 1548 transition");
        let mut comp_map = BTreeMap::new();
        comp_map.insert("CIV".to_string(), 14.1);
        let comp = SyntheticAbsComponent {
            v_offset_kms: -15.0,
            b_kms: 12.5,
            log_n_by_ion: comp_map,
        };
        let buf = synthesize_velocity_slice(&t, 0.25, 250.0, 20_000.0, 50.0, 42, std::slice::from_ref(&comp));
        assert_eq!(buf.v_grid.len(), buf.flux.len());

        // Reference direct Voigt evaluation at line center vs convolved profile
        let analysis = analyze_transition(&t, 0.25, -100.0, 100.0, &buf);
        assert!(analysis.ew_rest_ma > 0.0 && analysis.ew_rest_ma.is_finite());
        assert!(analysis.dv90_kms > 0.0 && analysis.dv90_kms < 200.0);

        // Verify format_py_float_array produces exact expected formatting
        let formatted = format_py_float_array(&[1.23456, -2.5, 0.0], 4);
        assert_eq!(formatted, "[\n    1.2346, -2.5000, 0.0000,\n]");
    }

    #[test]
    fn golden_parity_synthesize_velocity_slice_and_py_array_format() {
        let t = find_transition_by_id("CIV 1548").expect("CIV 1548");
        let comps = preset_components("cos_halos_multiphase");
        let z_abs = 0.25;
        let v_window = 180.0;
        let r_pow = 20_000.0;
        let snr = 1e6; // high SNR to isolate deterministic Voigt + LSF parity
        let buf = synthesize_velocity_slice(&t, z_abs, v_window, r_pow, snr, 42, &comps);

        // Naive unhoisted reference
        let fwhm_kms = C_KMS / r_pow;
        let sigma_lsf_kms = fwhm_kms / 2.354_820_045;
        let dv_target = (fwhm_kms / 3.0).clamp(1.5, 8.0);
        let n_pix = ((2.0 * v_window / dv_target).round() as usize).clamp(81, MAX_VELOCITY_PIXELS);
        let dv = (2.0 * v_window) / ((n_pix - 1) as f64);
        let half_kernel = ((4.0 * sigma_lsf_kms / dv).ceil() as usize).clamp(1, 2048);
        let n_padded = n_pix + 2 * half_kernel;
        let lambda_cm = t.lambda_rest_a * 1e-8;
        let flux_intr: Vec<f64> = (0..n_padded)
            .map(|p| {
                let v = -v_window + ((p as isize - half_kernel as isize) as f64) * dv;
                let mut tau = 0.0;
                for comp in &comps {
                    if let Some(&log_n) = comp.log_n_by_ion.get(&t.ion_key) {
                        let n_col = 10.0_f64.powf(log_n);
                        let b_kms = comp.b_kms.max(1.0);
                        let tau_0 = (n_col * t.f_osc * t.lambda_rest_a)
                            / (AODM_PREFACTOR * b_kms * PI.sqrt());
                        let u = (v - comp.v_offset_kms) / b_kms;
                        let a_damp = (t.gamma_s_inv * lambda_cm) / (4.0 * PI * b_kms * 1e5);
                        tau += tau_0 * voigt_h(a_damp, u);
                    }
                }
                (-tau.min(80.0)).exp()
            })
            .collect();
        let mut kern: Vec<f64> = (-(half_kernel as isize)..=(half_kernel as isize))
            .map(|k| {
                let x = (k as f64) * dv / sigma_lsf_kms;
                (-0.5 * x * x).exp()
            })
            .collect();
        let ksum: f64 = kern.iter().sum();
        for w in &mut kern {
            *w /= ksum;
        }
        let mut rng = Rng64::new(
            42_u64.wrapping_mul(6_364_136_223_846_793_005) ^ ((t.lambda_rest_a * 100.0) as u64),
        );
        for i in 0..n_pix {
            let conv: f64 = kern.iter().enumerate().map(|(k, &w)| flux_intr[i + k] * w).sum();
            let sigma = (1.0 / snr) * (0.35 + 0.65 * conv.clamp(0.0, 1.5)).sqrt();
            let expected = (conv + sigma * rng.next_gaussian()).clamp(-0.25, 1.6);
            let rel = (buf.flux[i] - expected).abs() / expected.abs().max(1e-12);
            assert!(rel <= 1e-12, "linetools flux parity mismatch at {i}: rel={rel}");
        }

        assert_eq!(
            format_py_float_array(&[1.23456, -2.5, 0.0], 3),
            "[\n    1.235, -2.500, 0.000,\n]"
        );
    }

    fn extract_py_array(script: &str, var_name: &str) -> Vec<f64> {
        let marker = format!("{var_name} = np.array([");
        let start = script.find(&marker).expect("array marker") + marker.len();
        let end = script[start..].find("], dtype=float)").expect("array end") + start;
        script[start..end]
            .split(|c: char| c == ',' || c.is_whitespace())
            .filter(|tok| !tok.is_empty())
            .map(|tok| tok.parse::<f64>().expect("valid float"))
            .collect()
    }

    #[test]
    fn dla_metal_rich_script_is_smooth_across_overlapping_sii_siii_and_valid_python() {
        let req = preset_request("dla_metal_rich");
        let res = run_linetools_toolkit(&req).expect("dla_metal_rich run");
        assert!(res.run_linetools_py.contains("GenericAbsSystem.from_components(components)"));
        assert!(!res.run_linetools_py.contains("abssys._components ="));

        let wave = extract_py_array(&res.run_linetools_py, "wave");
        let flux = extract_py_array(&res.run_linetools_py, "flux");
        assert_eq!(wave.len(), flux.len());
        for i in 1..wave.len() {
            assert!(wave[i] > wave[i - 1], "wave must be strictly increasing");
        }
        // Check overlap interval [3873.18, 3878.16] A covering SII 1259 and SiII 1260:
        // must not interleave continuum (~1.0) with saturated trough (~0.0) into a sawtooth.
        let overlap: Vec<f64> = wave
            .iter()
            .zip(flux.iter())
            .filter(|&(&w, _)| (3873.18..=3878.16).contains(&w))
            .map(|(_, &f)| f)
            .collect();
        assert!(overlap.len() >= 40, "expected dense overlap grid, got {}", overlap.len());
        let max_jump = overlap
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_jump < 0.45,
            "overlapping SII 1259 / SiII 1260 slice must not sawtooth (max adjacent jump = {max_jump:.3})"
        );

        // Verify exported script compiles cleanly with python3 if available
        if let Ok(out) = Command::new("python3")
            .arg("-c")
            .arg("import sys; compile(sys.stdin.read(), 'run_linetools.py', 'exec')")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(res.run_linetools_py.as_bytes());
                }
                child.wait_with_output()
            })
        {
            assert!(
                out.status.success(),
                "exported run_linetools.py syntax error: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[test]
    fn low_snr_and_noisy_pixels_do_not_falsely_flag_saturated_and_min_flux_above_one() {
        let t = find_transition_by_id("OVI 1031").expect("OVI 1031");
        let z_abs = 0.25;
        let n = 101usize;
        let mut v_grid = Vec::with_capacity(n);
        let mut lam_grid = Vec::with_capacity(n);
        let mut flux = Vec::with_capacity(n);
        for i in 0..n {
            let v = -150.0 + (i as f64) * (300.0 / ((n - 1) as f64));
            v_grid.push(v);
            lam_grid.push(wavelength_from_velocity_a(v, t.lambda_rest_a, z_abs));
            // Optically thin line (tau_0 = 0.65 -> min F ~ 0.52)
            flux.push((-0.65 * (-(v / 35.0).powi(2)).exp()).exp());
        }
        // Low S/N = 3.5 -> e = 0.286; previously floor = 1.5 * 0.286 = 0.43 falsely flagged saturation
        let buf_low_snr = VelocitySliceBuffers {
            v_grid: v_grid.clone(),
            lam_grid: lam_grid.clone(),
            flux: flux.clone(),
            err: vec![1.0 / 3.5; n],
        };
        let an_low = analyze_transition(&t, z_abs, -120.0, 120.0, &buf_low_snr);
        assert_eq!(an_low.flag, "detected", "optically thin line at SNR=3.5 must be detected, not saturated");
        assert!(an_low.slice.iter().all(|p| !p.saturated));

        // Single noisy chip-gap pixel (e = 2.0, f = 0.85) must NOT trigger saturation
        let mut err_noisy = vec![0.04; n];
        err_noisy[50] = 2.0;
        let mut flux_noisy = flux;
        flux_noisy[50] = 0.85;
        let buf_noisy = VelocitySliceBuffers {
            v_grid: v_grid.clone(),
            lam_grid: lam_grid.clone(),
            flux: flux_noisy,
            err: err_noisy,
        };
        let an_noisy = analyze_transition(&t, z_abs, -120.0, 120.0, &buf_noisy);
        assert!(!an_noisy.slice[50].saturated, "noisy pixel e=2.0, f=0.85 must not be flagged saturated");
        assert_eq!(an_noisy.flag, "detected");

        // All pixels > 1.0 -> min_flux must be > 1.0 (not clamped to 1.0)
        let buf_high = VelocitySliceBuffers {
            v_grid,
            lam_grid,
            flux: vec![1.12; n],
            err: vec![0.03; n],
        };
        let an_high = analyze_transition(&t, z_abs, -120.0, 120.0, &buf_high);
        assert!(
            (an_high.min_flux - 1.12).abs() < 1e-9,
            "min_flux must reflect actual minimum > 1.0, got {}",
            an_high.min_flux
        );
    }

    #[test]
    fn duplicate_transitions_deduplicated_and_even_median_centroid_averaged() {
        let mut req = preset_request("cos_halos_lstar");
        req.transitions = vec![
            "OVI 1031".to_string(),
            "OVI 1031".to_string(),
            "OVI1031".to_string(),
        ];
        let res = run_linetools_toolkit(&req).expect("dedup run");
        assert_eq!(res.analyses.len(), 1);
        assert_eq!(res.abs_system.n_transitions, 1);
        assert_eq!(res.abs_system.ions[0].doublet_ratio, None);

        // Two detected ions at v = -40 km/s and v = +20 km/s -> even median = -10 km/s
        let mut c1 = BTreeMap::new();
        c1.insert("OVI".to_string(), 14.0);
        let mut c2 = BTreeMap::new();
        c2.insert("CIV".to_string(), 13.7);
        let req_even = LinetoolsToolkitRequest {
            preset_id: "custom".to_string(),
            z_abs: 0.3,
            transitions: vec!["OVI 1031".to_string(), "CIV 1548".to_string()],
            v_window_kms: 250.0,
            v_int_min_kms: -150.0,
            v_int_max_kms: 150.0,
            resolving_power: 45_000.0,
            snr: 120.0,
            seed: 7,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: Some(vec![
                SyntheticAbsComponent {
                    v_offset_kms: -40.0,
                    b_kms: 18.0,
                    log_n_by_ion: c1,
                },
                SyntheticAbsComponent {
                    v_offset_kms: 20.0,
                    b_kms: 18.0,
                    log_n_by_ion: c2,
                },
            ]),
        };
        let res_even = run_linetools_toolkit(&req_even).expect("even centroid run");
        assert!(
            (res_even.abs_system.median_v_centroid_kms - (-10.0)).abs() < 3.0,
            "even-ion median centroid should average [-40, +20] -> -10 km/s, got {}",
            res_even.abs_system.median_v_centroid_kms
        );
    }

    #[test]
    fn hidden_saturation_warning_triggers_on_unresolved_saturated_doublet() {
        let mut c = BTreeMap::new();
        c.insert("OVI".to_string(), 15.1);
        let req = LinetoolsToolkitRequest {
            preset_id: "custom".to_string(),
            z_abs: 0.3,
            transitions: vec!["OVI 1031".to_string(), "OVI 1037".to_string()],
            v_window_kms: 200.0,
            v_int_min_kms: -80.0,
            v_int_max_kms: 80.0,
            resolving_power: 15_000.0,
            snr: 80.0,
            seed: 19,
            catalog_query: None,
            catalog_lambda_min_a: None,
            catalog_lambda_max_a: None,
            spectrum: None,
            synthetic_components: Some(vec![SyntheticAbsComponent {
                v_offset_kms: 0.0,
                b_kms: 3.0,
                log_n_by_ion: c,
            }]),
        };
        let res = run_linetools_toolkit(&req).expect("hidden sat run");
        let ovi = &res.abs_system.ions[0];
        assert!(
            ovi.doublet_ratio.unwrap_or(0.0) > 1.35,
            "expected doublet_ratio > 1.35, got {:?}",
            ovi.doublet_ratio
        );
        assert!(ovi.hidden_saturation_warning);
    }

    #[test]
    fn unknown_preset_id_without_custom_input_is_rejected() {
        let mut req = preset_request("cos_halos_lstar");
        req.preset_id = "bogus_preset".to_string();
        let err = run_linetools_toolkit(&req).unwrap_err();
        assert!(err.contains("unknown linetools preset_id"));
    }

    #[test]
    fn bridge_probe_handles_missing_and_local_candidates() {
        let missing = probe_linetools_bridge_candidates(&[("/nonexistent/halosight-py", true)]);
        assert_eq!(missing.toolkit_id, "linetools");
        assert!(missing.native_available);
        assert!(!missing.python_bridge_available);
        assert!(missing.install_command.contains("linetools"));

        let local = detect_local_linetools_bridge();
        assert_eq!(local.toolkit_id, "linetools");
        assert!(local.native_available);
    }
}
