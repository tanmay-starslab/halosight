//! Observational Survey Benchmark Registry, Custom CSV/TSV Table Importer,
//! and Quantitative Simulation-vs-Observation Cross-Match Engine (`cgs-core::obs_benchmarks`).
//!
//! Provides:
//! - 6 curated, Bibcode/DOI-cited literature benchmark suites:
//!   1. `cos_halos` — COS-Halos (Tumlinson+11, 2013; Werk+13, 2014)
//!   2. `cos_dwarfs` — COS-Dwarfs (Bordoloi+14)
//!   3. `cubs` — CUBS (Chen+20; Zahedy+21)
//!   4. `accept` — ACCEPT (Cavagnolo+09)
//!   5. `planck13_sz` — Planck Collaboration XI (2013) $Y_{500}$–$M_{500}$
//!   6. `tng_cluster_lehle24` — TNG-Cluster (Nelson+24; Lehle+24)
//! - RFC-4180 / TSV observational table parser (`parse_obs_table`) with `#` comments,
//!   column alias auto-detection, and upper/lower limit flags (`<`, `>`, `=`, `ul`, `ll`, `det`).
//! - Exact 2-sample Kolmogorov-Smirnov test ($D_{\rm KS}, p_{\rm KS}$ with Stephens small-sample
//!   correction), asymmetric & survival-aware reduced $\chi^2_\nu$, median log offset
//!   $\Delta_{\rm med}$, robust $\sigma_{\rm MAD}$, and ApJ LaTeX + BibTeX provenance.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// Astrophysical domain of an observational benchmark survey.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObsDomain {
    /// Circumgalactic medium radial column density $N_{\rm ion}(b)$ or azimuthal profiles.
    #[default]
    #[serde(alias = "cgm", alias = "radial", alias = "CgmRadial")]
    CgmRadial,
    /// Circumgalactic medium covering fraction $f_c(b)$.
    #[serde(alias = "covering", alias = "fc", alias = "CgmCovering")]
    CgmCovering,
    /// Intracluster / halo 3D thermodynamic radial profiles ($K(r), n_e(r), T(r), t_{\rm cool}(r)$).
    #[serde(alias = "icm", alias = "profile", alias = "profiles", alias = "IcmProfile")]
    IcmProfile,
    /// Global halo scaling relations ($Y_{500}$–$M_{500}$, SHMR, etc.).
    #[serde(alias = "scaling", alias = "sz", alias = "SzScaling")]
    SzScaling,
}

impl ObsDomain {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CgmRadial => "cgm_radial",
            Self::CgmCovering => "cgm_covering",
            Self::IcmProfile => "icm_profile",
            Self::SzScaling => "sz_scaling",
        }
    }
}

/// Detection or censoring (survival) limit status for an observational measurement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObsLimitFlag {
    /// Direct spectroscopic or photometric detection with asymmetric $1\sigma$ uncertainties.
    #[default]
    #[serde(alias = "=", alias = "det", alias = "Detection")]
    Detection,
    /// Non-detection upper limit ($y_{\rm true} < y_{\rm obs}$), plotted with downward arrow (`↓`).
    #[serde(alias = "<", alias = "ul", alias = "UpperLimit")]
    UpperLimit,
    /// Saturated lower limit ($y_{\rm true} > y_{\rm obs}$), plotted with upward arrow (`↑`).
    #[serde(alias = ">", alias = "ll", alias = "LowerLimit")]
    LowerLimit,
}

/// A single observational data point with asymmetric error bars and survival-limit flag.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsPoint {
    /// Primary X-axis coordinate (in the survey's native `x_unit`, e.g. $b/R_{\rm vir}$ or $r/R_{500c}$).
    pub x: f64,
    /// Optional alternate X coordinate (e.g. physical $b\,[\mathrm{kpc}]$ when `x` is $b/R_{\rm vir}$,
    /// or $r/R_{200c}$ when `x` is $r/R_{500c}$).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_alt: Option<f64>,
    /// Measured quantity (or censoring limit value).
    pub y: f64,
    /// Lower $1\sigma$ uncertainty ($\ge 0$).
    pub y_err_lo: f64,
    /// Upper $1\sigma$ uncertainty ($\ge 0$).
    pub y_err_hi: f64,
    /// Detection, UpperLimit (`<`), or LowerLimit (`>`).
    #[serde(default)]
    pub limit_flag: ObsLimitFlag,
    /// Optional ion or thermodynamic quantity tag (e.g. `"OVI"`, `"HI"`, `"CIV"`, `"MgII"`, `"K"`, `"ne"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ion: Option<String>,
    /// Optional subsample tag (e.g. `"SF"`, `"Passive"`, `"SCC"`, `"NCC"`, `"fc"`, `"azimuthal"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub_sample: Option<String>,
    /// Optional sightline or cluster identifier for hover tooltips.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Optional $1\sigma$ median + scatter reference envelope curve for an observational survey.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsEnvelopeBand {
    pub sub_sample: String,
    pub quantity: String,
    pub x_unit: String,
    pub y_unit: String,
    pub band_x: Vec<f64>,
    pub band_lo: Vec<f64>,
    pub band_med: Vec<f64>,
    pub band_hi: Vec<f64>,
}

/// Complete metadata, data points, reference bands, and citation provenance for an observational survey.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsSurvey {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub citation: String,
    pub bibcode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doi: Option<String>,
    pub bibtex: String,
    pub redshift_range: String,
    pub domain: ObsDomain,
    pub x_label: String,
    pub y_label: String,
    pub x_unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_alt_unit: Option<String>,
    pub y_unit: String,
    #[serde(default)]
    pub ions: Vec<String>,
    #[serde(default)]
    pub sub_samples: Vec<String>,
    #[serde(default)]
    pub is_custom: bool,
    pub points: Vec<ObsPoint>,
    #[serde(default)]
    pub bands: Vec<ObsEnvelopeBand>,
}

/// Quantitative simulation-vs-observation goodness-of-fit scorecard.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrossmatchResult {
    pub survey_id: String,
    pub survey_name: String,
    pub survey_citation: String,
    pub bibcode: String,
    pub bibtex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub_sample: Option<String>,
    /// 2-sample Kolmogorov-Smirnov supremum statistic $D_{\rm KS} \in [0, 1]$.
    pub ks_d: f64,
    /// Asymptotic Kolmogorov survival probability $p_{\rm KS} \in [0, 1]$ with Stephens correction.
    pub ks_p: f64,
    /// Asymmetric, survival-aware reduced chi-squared $\chi^2_\nu = \chi^2 / \nu$.
    pub chi2_red: f64,
    /// Total survival-aware $\chi^2$.
    pub chi2_total: f64,
    /// Degrees of freedom (evaluated detections + censoring limits).
    pub dof: usize,
    /// Median signed residual $\Delta_{\rm med} = \mathrm{median}(y_{\rm sim}(x_i) - y_{{\rm obs},i})$.
    pub median_offset: f64,
    /// Robust scatter $\sigma_{\rm MAD} = 1.4826 \times \mathrm{MAD}(y_{\rm sim}(x_i) - y_{{\rm obs},i})$.
    pub mad_scatter: f64,
    /// Number of finite simulated points evaluated.
    pub n_sim: usize,
    /// Number of observational detections included.
    pub n_det: usize,
    /// Number of observational upper/lower limits included.
    pub n_limits: usize,
    /// Fraction of upper/lower censoring limits satisfied by the simulated curve ($1.0$ if no limits).
    pub limit_satisfaction_frac: f64,
    /// Publication-ready ApJ LaTeX table row summarizing the cross-match.
    pub latex_row: String,
}

impl CrossmatchResult {
    /// Number of observational detections evaluated (alias for `n_det`).
    pub fn n_obs_det(&self) -> usize {
        self.n_det
    }

    /// Number of observational censoring limits evaluated (alias for `n_limits`).
    pub fn n_obs_limits(&self) -> usize {
        self.n_limits
    }

    /// Render a clean ApJ `deluxetable` row summarizing the cross-match statistics.
    pub fn to_apj_latex(&self) -> String {
        let tracer = self.ion.as_deref().unwrap_or("All");
        let sub = self
            .sub_sample
            .as_deref()
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        let med = if self.median_offset == 0.0 {
            0.0
        } else {
            self.median_offset
        };
        let sign = if med >= 0.0 { "+" } else { "" };
        format!(
            "{}{} & {} & {} & {} & {:.3} & {:.3} & {:.2} & {}{:.2} \\pm {:.2} \\\\",
            escape_latex(&self.survey_name),
            escape_latex(&sub),
            escape_latex(tracer),
            self.n_det,
            self.n_limits,
            self.ks_d,
            self.ks_p,
            self.chi2_red,
            sign,
            med,
            self.mad_scatter,
        )
    }
}

use crate::text_util::escape_latex;

/// Optional metadata overrides when parsing a custom CSV/TSV observational table.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ObsTableMeta {
    pub domain: Option<ObsDomain>,
    pub x_label: Option<String>,
    pub y_label: Option<String>,
    pub x_unit: Option<String>,
    pub y_unit: Option<String>,
    pub ion: Option<String>,
    pub citation: Option<String>,
    pub redshift_range: Option<String>,
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn pt(
    x: f64,
    x_alt: Option<f64>,
    y: f64,
    y_err_lo: f64,
    y_err_hi: f64,
    limit_flag: ObsLimitFlag,
    ion: &str,
    sub_sample: &str,
    label: &str,
) -> ObsPoint {
    ObsPoint {
        x,
        x_alt,
        y,
        y_err_lo,
        y_err_hi,
        limit_flag,
        ion: Some(ion.to_string()),
        sub_sample: Some(sub_sample.to_string()),
        label: Some(label.to_string()),
    }
}

/// Return the 6 curated, Bibcode/DOI-cited observational literature benchmark suites.
pub fn builtin_obs_surveys() -> Vec<ObsSurvey> {
    vec![
        build_cos_halos(),
        build_cos_dwarfs(),
        build_cubs(),
        build_accept(),
        build_planck13_sz(),
        build_tng_cluster_lehle24(),
    ]
}

fn build_cos_halos() -> ObsSurvey {
    use ObsLimitFlag::*;
    // Representative L* (R_vir ~ 260 kpc) COS-Halos measurements (Tumlinson+11, 2013; Werk+13, 2014).
    // Each named sightline uses a single consistent (b / R_vir, b [kpc]) across all ions.
    // C IV 1548 shifts redward of the HST/COS FUV bandpass (1135-1795 A) above z = 0.16,
    // so C IV points include only z < 0.16 COS-Halos sightlines plus attributed Burchett+16 / Bordoloi+14 L* comparisons.
    const J0910: (f64, f64, &str) = (0.15, 40.0, "J0910+1014"); // z = 0.1427, b = 40 kpc (Tumlinson+13)
    const J1016: (f64, f64, &str) = (0.14, 37.0, "J1016+4706"); // z = 0.2520
    const J1133: (f64, f64, &str) = (0.19, 50.0, "J1133+0327"); // z = 0.2367
    const J1233: (f64, f64, &str) = (0.24, 62.0, "J1233+4758"); // z = 0.2221
    const J1330: (f64, f64, &str) = (0.29, 75.0, "J1330+2813"); // z = 0.1924
    const J1419: (f64, f64, &str) = (0.35, 91.0, "J1419+4207"); // z = 0.1792
    const J1550: (f64, f64, &str) = (0.41, 107.0, "J1550+4001"); // z = 0.3125
    const J1619: (f64, f64, &str) = (0.37, 97.0, "J1619+3342"); // z = 0.1414
    const J2257: (f64, f64, &str) = (0.55, 143.0, "J2257+1340"); // z = 0.1768
    const J0950: (f64, f64, &str) = (0.62, 161.0, "J0950+4831"); // z = 0.2119
    const J0925: (f64, f64, &str) = (0.12, 31.0, "J0925+4004"); // Passive
    const J0928: (f64, f64, &str) = (0.21, 55.0, "J0928+6025"); // Passive
    const J1157: (f64, f64, &str) = (0.30, 78.0, "J1157-0022"); // Passive
    const J1322: (f64, f64, &str) = (0.39, 101.0, "J1322+4645"); // Passive
    const J1555: (f64, f64, &str) = (0.49, 127.0, "J1555+3628"); // Passive
    const J2345: (f64, f64, &str) = (0.58, 151.0, "J2345-0059"); // Passive

    let mut points = vec![
        // OVI Star-Forming detections (Tumlinson+11)
        pt(J0910.0, Some(J0910.1), 14.84, 0.09, 0.08, Detection, "OVI", "SF", J0910.2),
        pt(J1016.0, Some(J1016.1), 14.71, 0.08, 0.08, Detection, "OVI", "SF", J1016.2),
        pt(J1133.0, Some(J1133.1), 14.62, 0.10, 0.09, Detection, "OVI", "SF", J1133.2),
        pt(J1233.0, Some(J1233.1), 14.55, 0.11, 0.10, Detection, "OVI", "SF", J1233.2),
        pt(J1330.0, Some(J1330.1), 14.48, 0.10, 0.10, Detection, "OVI", "SF", J1330.2),
        pt(J1419.0, Some(J1419.1), 14.41, 0.12, 0.11, Detection, "OVI", "SF", J1419.2),
        pt(J1550.0, Some(J1550.1), 14.34, 0.11, 0.12, Detection, "OVI", "SF", J1550.2),
        pt(J1619.0, Some(J1619.1), 14.22, 0.14, 0.13, Detection, "OVI", "SF", J1619.2),
        pt(J2257.0, Some(J2257.1), 14.08, 0.15, 0.14, Detection, "OVI", "SF", J2257.2),
        pt(J0950.0, Some(J0950.1), 13.86, 0.16, 0.15, UpperLimit, "OVI", "SF", J0950.2),
        // OVI Passive galaxies (predominantly upper limits, Tumlinson+11)
        pt(J0925.0, Some(J0925.1), 14.12, 0.13, 0.12, Detection, "OVI", "Passive", J0925.2),
        pt(J0928.0, Some(J0928.1), 13.78, 0.15, 0.15, UpperLimit, "OVI", "Passive", J0928.2),
        pt(J1157.0, Some(J1157.1), 13.68, 0.15, 0.15, UpperLimit, "OVI", "Passive", J1157.2),
        pt(J1322.0, Some(J1322.1), 13.62, 0.15, 0.15, UpperLimit, "OVI", "Passive", J1322.2),
        pt(J1555.0, Some(J1555.1), 13.55, 0.15, 0.15, UpperLimit, "OVI", "Passive", J1555.2),
        pt(J2345.0, Some(J2345.1), 13.50, 0.15, 0.15, UpperLimit, "OVI", "Passive", J2345.2),
        // HI (Tumlinson+13) — identical per-sightline impact parameters
        pt(J0910.0, Some(J0910.1), 19.25, 0.25, 0.25, LowerLimit, "HI", "SF", J0910.2),
        pt(J1016.0, Some(J1016.1), 18.40, 0.30, 0.30, LowerLimit, "HI", "SF", J1016.2),
        pt(J1133.0, Some(J1133.1), 17.15, 0.35, 0.35, Detection, "HI", "SF", J1133.2),
        pt(J1233.0, Some(J1233.1), 16.35, 0.28, 0.32, Detection, "HI", "SF", J1233.2),
        pt(J1330.0, Some(J1330.1), 15.80, 0.22, 0.24, Detection, "HI", "SF", J1330.2),
        pt(J1419.0, Some(J1419.1), 15.25, 0.20, 0.20, Detection, "HI", "SF", J1419.2),
        pt(J1550.0, Some(J1550.1), 14.70, 0.22, 0.22, Detection, "HI", "SF", J1550.2),
        pt(J1619.0, Some(J1619.1), 14.95, 0.25, 0.25, Detection, "HI", "SF", J1619.2),
        pt(J0928.0, Some(J0928.1), 15.40, 0.30, 0.30, Detection, "HI", "Passive", J0928.2),
        pt(J1322.0, Some(J1322.1), 13.45, 0.20, 0.20, UpperLimit, "HI", "Passive", J1322.2),
        pt(J2345.0, Some(J2345.1), 13.20, 0.20, 0.20, UpperLimit, "HI", "Passive", J2345.2),
        // MgII (Werk+13) — identical per-sightline impact parameters
        pt(J0910.0, Some(J0910.1), 14.35, 0.20, 0.20, LowerLimit, "MgII", "SF", J0910.2),
        pt(J1016.0, Some(J1016.1), 13.75, 0.16, 0.18, Detection, "MgII", "SF", J1016.2),
        pt(J1133.0, Some(J1133.1), 13.28, 0.15, 0.14, Detection, "MgII", "SF", J1133.2),
        pt(J1233.0, Some(J1233.1), 12.92, 0.18, 0.16, Detection, "MgII", "SF", J1233.2),
        pt(J1419.0, Some(J1419.1), 12.55, 0.20, 0.18, Detection, "MgII", "SF", J1419.2),
        pt(J1550.0, Some(J1550.1), 12.25, 0.18, 0.18, UpperLimit, "MgII", "SF", J1550.2),
        pt(J2345.0, Some(J2345.1), 12.10, 0.18, 0.18, UpperLimit, "MgII", "Passive", J2345.2),
        // CIV: low-z (z < 0.16) COS-Halos sightlines within COS FUV bandpass + attributed Burchett+16 / Bordoloi+14 L* comparisons
        pt(J0910.0, Some(J0910.1), 14.38, 0.12, 0.12, Detection, "CIV", "SF", J0910.2),
        pt(J1619.0, Some(J1619.1), 13.72, 0.14, 0.14, Detection, "CIV", "SF", J1619.2),
        pt(0.22, Some(57.0), 14.10, 0.13, 0.12, Detection, "CIV", "SF", "PG1148+549 (Burchett+16)"),
        pt(0.31, Some(81.0), 13.86, 0.14, 0.14, Detection, "CIV", "SF", "J1112+3539 (Burchett+16)"),
        pt(0.54, Some(140.0), 13.38, 0.15, 0.15, UpperLimit, "CIV", "SF", "PG1216+069 (Bordoloi+14)"),
        pt(0.46, Some(120.0), 13.28, 0.15, 0.15, UpperLimit, "CIV", "Passive", "PG1407+265 (Burchett+16)"),
    ];

    // Covering fractions f_c(b/R_vir) from COS-Halos (Tumlinson+11, 2013; Werk+13)
    points.extend([
        pt(0.15, Some(39.0), 0.92, 0.10, 0.06, Detection, "OVI", "fc", "COS-Halos OVI 0-0.25 Rvir"),
        pt(0.32, Some(83.0), 0.84, 0.12, 0.09, Detection, "OVI", "fc", "COS-Halos OVI 0.25-0.40 Rvir"),
        pt(0.48, Some(125.0), 0.72, 0.14, 0.12, Detection, "OVI", "fc", "COS-Halos OVI 0.40-0.55 Rvir"),
        pt(0.62, Some(161.0), 0.48, 0.16, 0.16, Detection, "OVI", "fc", "COS-Halos OVI 0.55-0.75 Rvir"),
        pt(0.15, Some(39.0), 0.95, 0.08, 0.04, Detection, "HI", "fc", "COS-Halos HI 0-0.25 Rvir"),
        pt(0.32, Some(83.0), 0.88, 0.10, 0.08, Detection, "HI", "fc", "COS-Halos HI 0.25-0.40 Rvir"),
        pt(0.48, Some(125.0), 0.76, 0.12, 0.11, Detection, "HI", "fc", "COS-Halos HI 0.40-0.55 Rvir"),
        pt(0.62, Some(161.0), 0.58, 0.15, 0.14, Detection, "HI", "fc", "COS-Halos HI 0.55-0.75 Rvir"),
        pt(0.15, Some(39.0), 0.82, 0.12, 0.10, Detection, "MgII", "fc", "COS-Halos MgII 0-0.25 Rvir"),
        pt(0.32, Some(83.0), 0.58, 0.14, 0.14, Detection, "MgII", "fc", "COS-Halos MgII 0.25-0.40 Rvir"),
        pt(0.48, Some(125.0), 0.34, 0.13, 0.15, Detection, "MgII", "fc", "COS-Halos MgII 0.40-0.55 Rvir"),
        pt(0.62, Some(161.0), 0.16, 0.10, 0.13, Detection, "MgII", "fc", "COS-Halos MgII 0.55-0.75 Rvir"),
        pt(0.15, Some(39.0), 0.85, 0.12, 0.09, Detection, "CIV", "fc", "COS-Halos CIV 0-0.25 Rvir"),
        pt(0.35, Some(91.0), 0.65, 0.15, 0.14, Detection, "CIV", "fc", "COS-Halos CIV 0.25-0.45 Rvir"),
        pt(0.55, Some(143.0), 0.38, 0.15, 0.16, Detection, "CIV", "fc", "COS-Halos CIV 0.45-0.65 Rvir"),
    ]);

    let bands = vec![
        ObsEnvelopeBand {
            sub_sample: "SF".to_string(),
            quantity: "OVI".to_string(),
            x_unit: "R_vir".to_string(),
            y_unit: "dex".to_string(),
            band_x: vec![0.08, 0.18, 0.30, 0.45, 0.60],
            band_lo: vec![14.62, 14.42, 14.26, 14.08, 13.75],
            band_med: vec![14.82, 14.62, 14.46, 14.28, 13.98],
            band_hi: vec![15.02, 14.82, 14.66, 14.48, 14.22],
        },
        ObsEnvelopeBand {
            sub_sample: "SF".to_string(),
            quantity: "HI".to_string(),
            x_unit: "R_vir".to_string(),
            y_unit: "dex".to_string(),
            band_x: vec![0.08, 0.18, 0.30, 0.45, 0.62],
            band_lo: vec![18.3, 16.8, 15.6, 14.6, 13.7],
            band_med: vec![19.0, 17.5, 16.3, 15.3, 14.3],
            band_hi: vec![19.7, 18.2, 17.0, 16.0, 14.9],
        },
    ];

    ObsSurvey {
        id: "cos_halos".to_string(),
        name: "COS-Halos (Tumlinson+11; Werk+13)".to_string(),
        short_label: "COS-Halos (Tumlinson+11)".to_string(),
        citation: "Tumlinson et al. 2011, Science 334, 948; Tumlinson et al. 2013, ApJ 777, 59; Werk et al. 2013, ApJS 204, 17; C IV comparisons: Bordoloi et al. 2014, ApJ 796, 136; Burchett et al. 2016, ApJ 832, 124".to_string(),
        bibcode: "2011Sci...334..948T".to_string(),
        doi: Some("10.1126/science.1209840".to_string()),
        bibtex: "@ARTICLE{2011Sci...334..948T,\n  author = {{Tumlinson}, Jason and {Thom}, Christopher and {Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Weinberg}, David H. and {Peeples}, Molly S. and {O'Meara}, John M. and {Oppenheimer}, Benjamin D. and {Meiring}, Joseph D. and {Katz}, Neal S. and {Dav{\\'e}}, Romeel and {Ford}, Amanda Brady and {Sembach}, Kenneth R.},\n  title = \"{The Large, Oxygen-Rich Halos of Star-Forming Galaxies Are a Major Reservoir of Galactic Metals}\",\n  journal = {Science},\n  year = 2011,\n  volume = {334},\n  number = {6058},\n  pages = {948},\n  doi = {10.1126/science.1209840}\n}\n@ARTICLE{2014ApJ...796..136B,\n  author = {{Bordoloi}, Rongmon and {Tumlinson}, Jason and {Werk}, Jessica K. and {Oppenheimer}, Benjamin D. and {Peeples}, Molly S. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Katz}, Neal and {Dav{\\'e}}, Romeel and {Fox}, Andrew J. and {Thom}, Christopher and {Ford}, Amanda Brady and {Weinberg}, David H. and {Burchett}, Joseph N. and {Kollmeier}, Juna A.},\n  title = \"{The COS-Dwarfs Survey: The Carbon Reservoir around Sub-L* Galaxies}\",\n  journal = {\\apj},\n  year = 2014,\n  volume = {796},\n  number = {2},\n  eid = {136},\n  pages = {136},\n  doi = {10.1088/0004-637X/796/2/136}\n}\n@ARTICLE{2016ApJ...832..124B,\n  author = {{Burchett}, Joseph N. and {Tripp}, Todd M. and {Bordoloi}, Rongmon and {Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tumlinson}, Jason and {Willmer}, Christopher N. A. and {O'Meara}, John and {Katz}, Neal},\n  title = \"{A Deep Search for Faint Galaxies Associated with Very Low-redshift C IV Absorbers. III. The Mass- and Environment-dependent Circumgalactic Medium}\",\n  journal = {\\apj},\n  year = 2016,\n  volume = {832},\n  number = {2},\n  eid = {124},\n  pages = {124},\n  doi = {10.3847/0004-637X/832/2/124}\n}".to_string(),
        redshift_range: "0.14 - 0.36".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N [cm^-2]".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec![
            "OVI".to_string(),
            "HI".to_string(),
            "CIV".to_string(),
            "MgII".to_string(),
        ],
        sub_samples: vec!["SF".to_string(), "Passive".to_string(), "fc".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_cos_dwarfs() -> ObsSurvey {
    use ObsLimitFlag::*;
    // COS-Dwarfs (Bordoloi+14, ApJ 796, 136): low-mass dwarf halos (R_vir ~ 120 kpc), CIV + covering fractions.
    let points = vec![
        pt(0.11, Some(13.0), 14.22, 0.11, 0.10, Detection, "CIV", "SF", "Dwarf-01 (PG1216)"),
        pt(0.17, Some(20.0), 14.08, 0.10, 0.11, Detection, "CIV", "SF", "Dwarf-02 (J0959)"),
        pt(0.22, Some(26.0), 13.95, 0.12, 0.11, Detection, "CIV", "SF", "Dwarf-03 (J1022)"),
        pt(0.28, Some(34.0), 13.84, 0.13, 0.12, Detection, "CIV", "SF", "Dwarf-04 (J1121)"),
        pt(0.34, Some(41.0), 13.68, 0.14, 0.14, Detection, "CIV", "SF", "Dwarf-05 (J1210)"),
        pt(0.40, Some(48.0), 13.52, 0.15, 0.15, Detection, "CIV", "SF", "Dwarf-06 (J1342)"),
        pt(0.46, Some(55.0), 13.41, 0.16, 0.15, Detection, "CIV", "SF", "Dwarf-07 (J1435)"),
        pt(0.52, Some(62.0), 13.32, 0.15, 0.15, UpperLimit, "CIV", "SF", "Dwarf-08 (J1524)"),
        pt(0.61, Some(73.0), 13.24, 0.15, 0.15, UpperLimit, "CIV", "SF", "Dwarf-09 (J1617)"),
        pt(0.72, Some(86.0), 13.18, 0.15, 0.15, UpperLimit, "CIV", "SF", "Dwarf-10 (J2156)"),
        pt(0.84, Some(101.0), 13.14, 0.15, 0.15, UpperLimit, "CIV", "SF", "Dwarf-11 (J2308)"),
        pt(0.26, Some(31.0), 13.36, 0.15, 0.15, UpperLimit, "CIV", "Passive", "Dwarf-P1"),
        pt(0.44, Some(53.0), 13.26, 0.15, 0.15, UpperLimit, "CIV", "Passive", "Dwarf-P2"),
        pt(0.68, Some(82.0), 13.16, 0.15, 0.15, UpperLimit, "CIV", "Passive", "Dwarf-P3"),
        // Covering fraction f_c(b/R_vir) for logN_CIV > 13.3 (Bordoloi+14 Fig. 7)
        pt(0.15, Some(18.0), 0.82, 0.14, 0.11, Detection, "CIV", "fc", "COS-Dwarfs 0-0.25 Rvir"),
        pt(0.35, Some(42.0), 0.62, 0.15, 0.14, Detection, "CIV", "fc", "COS-Dwarfs 0.25-0.50 Rvir"),
        pt(0.60, Some(72.0), 0.18, 0.10, 0.14, Detection, "CIV", "fc", "COS-Dwarfs 0.50-0.75 Rvir"),
        pt(0.85, Some(102.0), 0.05, 0.04, 0.10, UpperLimit, "CIV", "fc", "COS-Dwarfs 0.75-1.00 Rvir"),
    ];

    let bands = vec![ObsEnvelopeBand {
        sub_sample: "SF".to_string(),
        quantity: "CIV".to_string(),
        x_unit: "R_vir".to_string(),
        y_unit: "dex".to_string(),
        band_x: vec![0.10, 0.22, 0.35, 0.50, 0.75],
        band_lo: vec![13.98, 13.72, 13.45, 13.15, 12.85],
        band_med: vec![14.20, 13.95, 13.68, 13.38, 13.10],
        band_hi: vec![14.42, 14.18, 13.92, 13.62, 13.35],
    }];

    ObsSurvey {
        id: "cos_dwarfs".to_string(),
        name: "COS-Dwarfs (Bordoloi+14)".to_string(),
        short_label: "COS-Dwarfs (Bordoloi+14)".to_string(),
        citation: "Bordoloi et al. 2014, ApJ 796, 136".to_string(),
        bibcode: "2014ApJ...796..136B".to_string(),
        doi: Some("10.1088/0004-637X/796/2/136".to_string()),
        bibtex: "@ARTICLE{2014ApJ...796..136B,\n  author = {{Bordoloi}, Rongmon and {Tumlinson}, Jason and {Werk}, Jessica K. and {Oppenheimer}, Benjamin D. and {Peeples}, Molly S. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Katz}, Neal and {Dav{\\'e}}, Romeel and {Fox}, Andrew J. and {Thom}, Christopher and {Ford}, Amanda Brady and {Weinberg}, David H. and {Burchett}, Joseph N. and {Kollmeier}, Juna A.},\n  title = \"{The COS-Dwarfs Survey: The Carbon Reservoir around Sub-L* Galaxies}\",\n  journal = {\\apj},\n  year = 2014,\n  volume = {796},\n  number = {2},\n  eid = {136},\n  pages = {136},\n  doi = {10.1088/0004-637X/796/2/136}\n}".to_string(),
        redshift_range: "0.01 - 0.10".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N(CIV) [cm^-2]".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec!["CIV".to_string()],
        sub_samples: vec!["SF".to_string(), "Passive".to_string(), "fc".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_cubs() -> ObsSurvey {
    use ObsLimitFlag::*;
    // CUBS (Chen+20, MNRAS 497, 498; Zahedy+21, MNRAS 506, 877): z ~ 0.4 - 1.0 CGM radial & azimuthal.
    let mut points = vec![
        // Radial HI (R_vir ~ 220 kpc at z ~ 0.6)
        pt(0.12, Some(26.0), 18.75, 0.25, 0.25, LowerLimit, "HI", "All", "CUBS-J0028"),
        pt(0.21, Some(46.0), 17.60, 0.22, 0.24, Detection, "HI", "All", "CUBS-J0110"),
        pt(0.32, Some(70.0), 16.45, 0.18, 0.20, Detection, "HI", "All", "CUBS-J0357"),
        pt(0.45, Some(99.0), 15.55, 0.16, 0.18, Detection, "HI", "All", "CUBS-J0454"),
        pt(0.60, Some(132.0), 14.80, 0.18, 0.16, Detection, "HI", "All", "CUBS-J2135"),
        pt(0.78, Some(172.0), 14.15, 0.20, 0.20, Detection, "HI", "All", "CUBS-J2245"),
        pt(0.95, Some(209.0), 13.55, 0.18, 0.18, UpperLimit, "HI", "All", "CUBS-J2339"),
        // Radial MgII
        pt(0.11, Some(24.0), 14.18, 0.18, 0.18, LowerLimit, "MgII", "All", "CUBS-J0028"),
        pt(0.20, Some(44.0), 13.58, 0.14, 0.14, Detection, "MgII", "All", "CUBS-J0110"),
        pt(0.30, Some(66.0), 13.12, 0.15, 0.14, Detection, "MgII", "All", "CUBS-J0357"),
        pt(0.43, Some(95.0), 12.68, 0.16, 0.15, Detection, "MgII", "All", "CUBS-J0454"),
        pt(0.58, Some(128.0), 12.28, 0.18, 0.18, Detection, "MgII", "All", "CUBS-J2135"),
        pt(0.75, Some(165.0), 11.95, 0.18, 0.18, UpperLimit, "MgII", "All", "CUBS-J2245"),
        pt(0.92, Some(202.0), 11.82, 0.18, 0.18, UpperLimit, "MgII", "All", "CUBS-J2339"),
        // Radial OVI
        pt(0.14, Some(31.0), 14.68, 0.10, 0.10, Detection, "OVI", "All", "CUBS-J0028"),
        pt(0.26, Some(57.0), 14.48, 0.11, 0.11, Detection, "OVI", "All", "CUBS-J0110"),
        pt(0.40, Some(88.0), 14.26, 0.12, 0.12, Detection, "OVI", "All", "CUBS-J0357"),
        pt(0.56, Some(123.0), 14.04, 0.14, 0.13, Detection, "OVI", "All", "CUBS-J0454"),
        pt(0.74, Some(163.0), 13.78, 0.16, 0.15, Detection, "OVI", "All", "CUBS-J2135"),
        pt(0.92, Some(202.0), 13.52, 0.16, 0.16, UpperLimit, "OVI", "All", "CUBS-J2339"),
        // Covering fractions f_c(b/R_vir)
        pt(0.20, Some(44.0), 0.90, 0.10, 0.07, Detection, "HI", "fc", "CUBS HI <0.35 Rvir"),
        pt(0.50, Some(110.0), 0.72, 0.12, 0.11, Detection, "HI", "fc", "CUBS HI 0.35-0.65 Rvir"),
        pt(0.85, Some(187.0), 0.42, 0.14, 0.14, Detection, "HI", "fc", "CUBS HI 0.65-1.0 Rvir"),
        pt(0.20, Some(44.0), 0.76, 0.13, 0.11, Detection, "MgII", "fc", "CUBS MgII <0.35 Rvir"),
        pt(0.50, Some(110.0), 0.38, 0.13, 0.14, Detection, "MgII", "fc", "CUBS MgII 0.35-0.65 Rvir"),
        pt(0.85, Some(187.0), 0.14, 0.08, 0.11, Detection, "MgII", "fc", "CUBS MgII 0.65-1.0 Rvir"),
        pt(0.20, Some(44.0), 0.88, 0.11, 0.08, Detection, "OVI", "fc", "CUBS OVI <0.35 Rvir"),
        pt(0.50, Some(110.0), 0.68, 0.13, 0.12, Detection, "OVI", "fc", "CUBS OVI 0.35-0.65 Rvir"),
        pt(0.85, Some(187.0), 0.36, 0.14, 0.14, Detection, "OVI", "fc", "CUBS OVI 0.65-1.0 Rvir"),
    ];

    // Azimuthal benchmarks (x = folded azimuth Phi in [0, 90] deg)
    points.extend([
        pt(10.0, None, 13.62, 0.18, 0.16, Detection, "MgII", "azimuthal", "CUBS Major 0-20 deg"),
        pt(25.0, None, 13.30, 0.19, 0.18, Detection, "MgII", "azimuthal", "CUBS Major 20-35 deg"),
        pt(45.0, None, 12.82, 0.20, 0.20, Detection, "MgII", "azimuthal", "CUBS Interm 35-55 deg"),
        pt(68.0, None, 13.22, 0.18, 0.17, Detection, "MgII", "azimuthal", "CUBS Minor 55-75 deg"),
        pt(82.0, None, 13.48, 0.17, 0.16, Detection, "MgII", "azimuthal", "CUBS Minor 75-90 deg"),
        pt(12.0, None, 14.32, 0.14, 0.14, Detection, "OVI", "azimuthal", "CUBS OVI Major"),
        pt(45.0, None, 14.18, 0.15, 0.15, Detection, "OVI", "azimuthal", "CUBS OVI Interm"),
        pt(78.0, None, 14.54, 0.13, 0.13, Detection, "OVI", "azimuthal", "CUBS OVI Minor"),
        pt(12.0, None, 17.20, 0.30, 0.30, Detection, "HI", "azimuthal", "CUBS HI Major"),
        pt(45.0, None, 15.85, 0.28, 0.28, Detection, "HI", "azimuthal", "CUBS HI Interm"),
        pt(78.0, None, 16.40, 0.28, 0.28, Detection, "HI", "azimuthal", "CUBS HI Minor"),
    ]);

    let bands = vec![ObsEnvelopeBand {
        sub_sample: "All".to_string(),
        quantity: "OVI".to_string(),
        x_unit: "R_vir".to_string(),
        y_unit: "dex".to_string(),
        band_x: vec![0.12, 0.28, 0.48, 0.72, 0.95],
        band_lo: vec![14.48, 14.24, 13.94, 13.56, 13.24],
        band_med: vec![14.68, 14.45, 14.16, 13.80, 13.48],
        band_hi: vec![14.88, 14.66, 14.38, 14.04, 13.72],
    }];

    ObsSurvey {
        id: "cubs".to_string(),
        name: "CUBS (Chen+20; Zahedy+21)".to_string(),
        short_label: "CUBS (Chen+20)".to_string(),
        citation: "Chen et al. 2020, MNRAS 497, 498; Zahedy et al. 2021, MNRAS 506, 877".to_string(),
        bibcode: "2020MNRAS.497..498C".to_string(),
        doi: Some("10.1093/mnras/staa1773".to_string()),
        bibtex: "@ARTICLE{2020MNRAS.497..498C,\n  author = {{Chen}, Hsiao-Wen and {Zahedy}, Fakhri S. and {Boettcher}, Erin and {Cooper}, Thomas M. and {Johnson}, Sean D. and {Rauch}, Michael and {Rudie}, Gwen C. and {Schaye}, Joop and {Walth}, Gregory L. and {Cantalupo}, Sebastiano and {Cooksey}, Kathy L. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e}} and {Greene}, Jenny E. and {Lopez}, Sebastian and {Mulchaey}, John S. and {Simcoe}, Robert A. and {Wisotzki}, Lutz},\n  title = \"{The Cosmic Ultraviolet Baryon Survey (CUBS) - I. Overview and the diverse environments of Lyman limit systems at z < 1}\",\n  journal = {\\mnras},\n  year = 2020,\n  volume = {497},\n  number = {1},\n  pages = {498-524},\n  doi = {10.1093/mnras/staa1773}\n}".to_string(),
        redshift_range: "0.40 - 1.00".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N [cm^-2]".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec!["HI".to_string(), "MgII".to_string(), "OVI".to_string()],
        sub_samples: vec!["All".to_string(), "fc".to_string(), "azimuthal".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_accept() -> ObsSurvey {
    use ObsLimitFlag::*;
    // ACCEPT (Cavagnolo+09, ApJS 182, 12): 239 Chandra clusters, K(r) [keV cm^2] & n_e(r) [cm^-3]
    // x = r / R_500c, x_alt = r / R_200c (~ 0.65 * r / R_500c)
    let r500_grid = [0.012, 0.025, 0.05, 0.10, 0.20, 0.40, 0.70, 1.00];
    let k_scc_med = [14.0, 26.0, 52.0, 108.0, 225.0, 470.0, 840.0, 1220.0];
    let k_scc_lo = [8.5, 16.0, 34.0, 74.0, 160.0, 345.0, 620.0, 910.0];
    let k_scc_hi = [23.0, 42.0, 79.0, 158.0, 315.0, 640.0, 1140.0, 1640.0];

    let k_ncc_med = [145.0, 162.0, 195.0, 265.0, 395.0, 660.0, 1040.0, 1420.0];
    let k_ncc_lo = [88.0, 102.0, 128.0, 180.0, 275.0, 475.0, 760.0, 1050.0];
    let k_ncc_hi = [240.0, 265.0, 305.0, 400.0, 570.0, 920.0, 1430.0, 1930.0];

    let ne_scc_med = [6.2e-2, 3.6e-2, 1.9e-2, 8.8e-3, 3.6e-3, 1.2e-3, 4.1e-4, 1.7e-4];
    let ne_scc_lo = [3.9e-2, 2.3e-2, 1.2e-2, 5.8e-3, 2.4e-3, 8.2e-4, 2.8e-4, 1.1e-4];
    let ne_scc_hi = [9.8e-2, 5.6e-2, 3.0e-2, 1.35e-2, 5.4e-3, 1.75e-3, 6.0e-4, 2.6e-4];

    let ne_ncc_med = [7.8e-3, 6.9e-3, 5.5e-3, 3.8e-3, 2.2e-3, 9.6e-4, 3.8e-4, 1.6e-4];
    let ne_ncc_lo = [4.6e-3, 4.2e-3, 3.4e-3, 2.4e-3, 1.4e-3, 6.4e-4, 2.5e-4, 1.0e-4];
    let ne_ncc_hi = [1.3e-2, 1.15e-2, 8.9e-3, 6.1e-3, 3.4e-3, 1.45e-3, 5.8e-4, 2.5e-4];

    let mut points = Vec::new();
    for i in 0..r500_grid.len() {
        let x = r500_grid[i];
        let x200 = x * 0.65;
        points.push(pt(
            x,
            Some(x200),
            k_scc_med[i],
            k_scc_med[i] - k_scc_lo[i],
            k_scc_hi[i] - k_scc_med[i],
            Detection,
            "K",
            "SCC",
            &format!("ACCEPT SCC r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            k_ncc_med[i],
            k_ncc_med[i] - k_ncc_lo[i],
            k_ncc_hi[i] - k_ncc_med[i],
            Detection,
            "K",
            "NCC",
            &format!("ACCEPT NCC r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            ne_scc_med[i],
            ne_scc_med[i] - ne_scc_lo[i],
            ne_scc_hi[i] - ne_scc_med[i],
            Detection,
            "ne",
            "SCC",
            &format!("ACCEPT SCC ne r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            ne_ncc_med[i],
            ne_ncc_med[i] - ne_ncc_lo[i],
            ne_ncc_hi[i] - ne_ncc_med[i],
            Detection,
            "ne",
            "NCC",
            &format!("ACCEPT NCC ne r={x:.3} R500c"),
        ));
    }

    let bands = vec![
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "K".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV cm^2".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: k_scc_lo.to_vec(),
            band_med: k_scc_med.to_vec(),
            band_hi: k_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "K".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV cm^2".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: k_ncc_lo.to_vec(),
            band_med: k_ncc_med.to_vec(),
            band_hi: k_ncc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "ne".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "cm^-3".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: ne_scc_lo.to_vec(),
            band_med: ne_scc_med.to_vec(),
            band_hi: ne_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "ne".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "cm^-3".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: ne_ncc_lo.to_vec(),
            band_med: ne_ncc_med.to_vec(),
            band_hi: ne_ncc_hi.to_vec(),
        },
    ];

    ObsSurvey {
        id: "accept".to_string(),
        name: "ACCEPT (Cavagnolo+09)".to_string(),
        short_label: "ACCEPT CC/NCC (Cavagnolo+09)".to_string(),
        citation: "Cavagnolo et al. 2009, ApJS 182, 12".to_string(),
        bibcode: "2009ApJS..182...12C".to_string(),
        doi: Some("10.1088/0067-0049/182/1/12".to_string()),
        bibtex: "@ARTICLE{2009ApJS..182...12C,\n  author = {{Cavagnolo}, Kenneth W. and {Donahue}, Megan and {Voit}, G. Mark and {Sun}, Ming},\n  title = \"{Intracluster Medium Entropy Profiles for a Chandra Archival Sample of Galaxy Clusters}\",\n  journal = {\\apjs},\n  year = 2009,\n  volume = {182},\n  number = {1},\n  pages = {12-32},\n  doi = {10.1088/0067-0049/182/1/12}\n}".to_string(),
        redshift_range: "0.01 - 0.89".to_string(),
        domain: ObsDomain::IcmProfile,
        x_label: "r / R_500c".to_string(),
        y_label: "K [keV cm^2] / n_e [cm^-3]".to_string(),
        x_unit: "R_500c".to_string(),
        x_alt_unit: Some("R_200c".to_string()),
        y_unit: "keV cm^2".to_string(),
        ions: vec!["K".to_string(), "ne".to_string()],
        sub_samples: vec!["SCC".to_string(), "NCC".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_planck13_sz() -> ObsSurvey {
    use ObsLimitFlag::*;
    // Planck Collaboration XI (2013, A&A 557, A52): Universal Y_500 - M_500 thermal SZ scaling relation.
    // log10(Y_500 / Mpc^2) = -4.74 + 1.79 * (log10(M_500 / M_sun) - 14.5), intrinsic scatter ~ 0.075 dex.
    let m500_grid = [12.5, 13.0, 13.5, 14.0, 14.3, 14.6, 14.9, 15.2, 15.5];
    let mut band_x = Vec::new();
    let mut band_lo = Vec::new();
    let mut band_med = Vec::new();
    let mut band_hi = Vec::new();
    let mut points = Vec::new();

    for &lm500 in &m500_grid {
        let ly = -4.74 + 1.79 * (lm500 - 14.5);
        let sig = if lm500 < 13.8 { 0.14 } else { 0.08 };
        band_x.push(lm500);
        band_med.push(ly);
        band_lo.push(ly - sig);
        band_hi.push(ly + sig);
    }

    // Stacked LBG / locally brightest galaxy bins + Planck ESZ cluster measurements (Planck XI 2013)
    let stacked: &[(f64, f64, f64, f64, &str)] = &[
        (12.65, -8.08, 0.22, 0.18, "Planck XI LBG Bin 1"),
        (13.05, -7.35, 0.16, 0.14, "Planck XI LBG Bin 2"),
        (13.45, -6.62, 0.12, 0.11, "Planck XI LBG Bin 3"),
        (13.82, -5.94, 0.10, 0.09, "Planck XI Group Bin"),
        (14.15, -5.36, 0.09, 0.09, "Planck XI Low-M Cluster"),
        (14.48, -4.77, 0.08, 0.08, "Planck XI Mid-M Cluster"),
        (14.78, -4.24, 0.08, 0.08, "Planck XI Rich Cluster"),
        (15.05, -3.76, 0.09, 0.09, "Planck XI Massive Cluster"),
        (15.32, -3.27, 0.10, 0.10, "Planck XI Extreme Cluster"),
    ];
    for &(lm500, ly, elo, ehi, lbl) in stacked {
        // Also provide approximate log10(M200c) in x_alt (~ log M500 + 0.14 dex)
        points.push(pt(
            lm500,
            Some(lm500 + 0.14),
            ly,
            elo,
            ehi,
            Detection,
            "Y500",
            "SZ",
            lbl,
        ));
    }

    let bands = vec![ObsEnvelopeBand {
        sub_sample: "SZ".to_string(),
        quantity: "Y500".to_string(),
        x_unit: "log10 M_sun".to_string(),
        y_unit: "log10 Mpc^2".to_string(),
        band_x,
        band_lo,
        band_med,
        band_hi,
    }];

    ObsSurvey {
        id: "planck13_sz".to_string(),
        name: "Planck+13 Y500-M500 (Planck XI)".to_string(),
        short_label: "Planck+13 Y500-M500".to_string(),
        citation: "Planck Collaboration XI 2013, A&A 557, A52".to_string(),
        bibcode: "2013A&A...557A..52P".to_string(),
        doi: Some("10.1051/0004-6361/201220941".to_string()),
        bibtex: "@ARTICLE{2013A&A...557A..52P,\n  author = {{Planck Collaboration} and {Ade}, P.~A.~R. and {Aghanim}, N. and {Arnaud}, M. and {Ashdown}, M. and {Atrio-Barandela}, F. and {Aumont}, J. and {Baccigalupi}, C. and {Balbi}, A. and {Banday}, A.~J. and et al.},\n  title = \"{Planck intermediate results. XI. The gas content of dark matter halos: the Sunyaev-Zeldovich-stellar mass relation for locally brightest galaxies}\",\n  journal = {\\aap},\n  year = 2013,\n  volume = {557},\n  eid = {A52},\n  pages = {A52},\n  doi = {10.1051/0004-6361/201220941}\n}".to_string(),
        redshift_range: "0.02 - 0.55".to_string(),
        domain: ObsDomain::SzScaling,
        x_label: "log10(M_500 / M_sun)".to_string(),
        y_label: "log10(Y_500 / Mpc^2)".to_string(),
        x_unit: "log10 M_sun".to_string(),
        x_alt_unit: Some("log10 M_200c".to_string()),
        y_unit: "log10 Mpc^2".to_string(),
        ions: vec!["Y500".to_string()],
        sub_samples: vec!["SZ".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_tng_cluster_lehle24() -> ObsSurvey {
    use ObsLimitFlag::*;
    // TNG-Cluster (Nelson+24; Lehle+24, A&A 687, A129): 352-cluster median radial K, t_cool, n_e, T_sl (SCC vs NCC).
    let r500_grid = [0.012, 0.025, 0.05, 0.10, 0.20, 0.40, 0.70, 1.00, 1.40];
    let k_scc_med = [18.0, 32.0, 60.0, 118.0, 240.0, 495.0, 865.0, 1260.0, 1780.0];
    let k_scc_lo = [11.0, 21.0, 40.0, 82.0, 170.0, 360.0, 640.0, 940.0, 1320.0];
    let k_scc_hi = [29.0, 49.0, 90.0, 172.0, 340.0, 680.0, 1180.0, 1700.0, 2380.0];

    let k_ncc_med = [135.0, 158.0, 200.0, 280.0, 420.0, 690.0, 1080.0, 1480.0, 2020.0];
    let k_ncc_lo = [84.0, 100.0, 130.0, 185.0, 285.0, 490.0, 780.0, 1080.0, 1480.0];
    let k_ncc_hi = [215.0, 250.0, 310.0, 420.0, 610.0, 970.0, 1490.0, 2020.0, 2740.0];

    let ne_scc_med = [5.4e-2, 3.2e-2, 1.7e-2, 8.2e-3, 3.5e-3, 1.15e-3, 3.9e-4, 1.6e-4, 7.2e-5];
    let ne_scc_lo = [3.5e-2, 2.1e-2, 1.1e-2, 5.5e-3, 2.4e-3, 8.0e-4, 2.7e-4, 1.1e-4, 4.8e-5];
    let ne_scc_hi = [8.2e-2, 4.9e-2, 2.6e-2, 1.25e-2, 5.1e-3, 1.65e-3, 5.7e-4, 2.4e-4, 1.1e-4];

    let ne_ncc_med = [8.5e-3, 7.2e-3, 5.6e-3, 3.9e-3, 2.2e-3, 9.4e-4, 3.7e-4, 1.55e-4, 7.0e-5];
    let ne_ncc_lo = [5.2e-3, 4.5e-3, 3.6e-3, 2.5e-3, 1.45e-3, 6.4e-4, 2.5e-4, 1.05e-4, 4.6e-5];
    let ne_ncc_hi = [1.4e-2, 1.18e-2, 8.8e-3, 6.0e-3, 3.3e-3, 1.4e-3, 5.5e-4, 2.3e-4, 1.05e-4];

    let tsl_scc_med = [2.6, 3.3, 4.2, 5.1, 5.8, 5.6, 4.7, 3.8, 2.9];
    let tsl_scc_lo = [1.9, 2.4, 3.1, 3.8, 4.3, 4.2, 3.5, 2.8, 2.1];
    let tsl_scc_hi = [3.6, 4.5, 5.7, 6.9, 7.8, 7.5, 6.3, 5.1, 3.9];

    // Non-cool-core (NCC) spectroscopic-like temperature profile (Lehle+24, A&A 687, A129):
    // flat/elevated core without the SCC central drop, declining outward beyond ~0.2 R500c.
    let tsl_ncc_med = [5.4, 5.6, 5.8, 5.9, 5.7, 5.3, 4.6, 3.8, 3.0];
    let tsl_ncc_lo = [4.0, 4.2, 4.3, 4.4, 4.2, 3.9, 3.4, 2.8, 2.2];
    let tsl_ncc_hi = [7.3, 7.6, 7.8, 8.0, 7.7, 7.1, 6.2, 5.1, 4.0];

    let tcool_scc_med = [0.42, 0.85, 1.85, 4.1, 9.2, 24.0, 58.0, 120.0, 240.0];
    let tcool_scc_lo = [0.25, 0.52, 1.15, 2.6, 6.0, 16.0, 39.0, 82.0, 165.0];
    let tcool_scc_hi = [0.72, 1.40, 2.95, 6.4, 14.2, 36.0, 86.0, 178.0, 350.0];

    let tcool_ncc_med = [9.5, 11.2, 13.8, 17.5, 24.5, 44.0, 82.0, 145.0, 260.0];
    let tcool_ncc_lo = [5.8, 7.0, 8.8, 11.4, 16.2, 29.0, 55.0, 98.0, 175.0];
    let tcool_ncc_hi = [15.4, 17.8, 21.5, 27.0, 37.0, 66.0, 122.0, 215.0, 385.0];

    let mut points = Vec::new();
    for i in 0..r500_grid.len() {
        let x = r500_grid[i];
        let x200 = x * 0.65;
        points.push(pt(
            x,
            Some(x200),
            k_scc_med[i],
            k_scc_med[i] - k_scc_lo[i],
            k_scc_hi[i] - k_scc_med[i],
            Detection,
            "K",
            "SCC",
            &format!("TNG-Cluster SCC K r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            k_ncc_med[i],
            k_ncc_med[i] - k_ncc_lo[i],
            k_ncc_hi[i] - k_ncc_med[i],
            Detection,
            "K",
            "NCC",
            &format!("TNG-Cluster NCC K r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            ne_scc_med[i],
            ne_scc_med[i] - ne_scc_lo[i],
            ne_scc_hi[i] - ne_scc_med[i],
            Detection,
            "ne",
            "SCC",
            &format!("TNG-Cluster SCC ne r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            ne_ncc_med[i],
            ne_ncc_med[i] - ne_ncc_lo[i],
            ne_ncc_hi[i] - ne_ncc_med[i],
            Detection,
            "ne",
            "NCC",
            &format!("TNG-Cluster NCC ne r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            tsl_scc_med[i],
            tsl_scc_med[i] - tsl_scc_lo[i],
            tsl_scc_hi[i] - tsl_scc_med[i],
            Detection,
            "T_sl",
            "SCC",
            &format!("TNG-Cluster SCC T_sl r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            tsl_ncc_med[i],
            tsl_ncc_med[i] - tsl_ncc_lo[i],
            tsl_ncc_hi[i] - tsl_ncc_med[i],
            Detection,
            "T_sl",
            "NCC",
            &format!("TNG-Cluster NCC T_sl r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            tcool_scc_med[i],
            tcool_scc_med[i] - tcool_scc_lo[i],
            tcool_scc_hi[i] - tcool_scc_med[i],
            Detection,
            "t_cool",
            "SCC",
            &format!("TNG-Cluster SCC t_cool r={x:.3} R500c"),
        ));
        points.push(pt(
            x,
            Some(x200),
            tcool_ncc_med[i],
            tcool_ncc_med[i] - tcool_ncc_lo[i],
            tcool_ncc_hi[i] - tcool_ncc_med[i],
            Detection,
            "t_cool",
            "NCC",
            &format!("TNG-Cluster NCC t_cool r={x:.3} R500c"),
        ));
    }

    let bands = vec![
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "K".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV cm^2".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: k_scc_lo.to_vec(),
            band_med: k_scc_med.to_vec(),
            band_hi: k_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "K".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV cm^2".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: k_ncc_lo.to_vec(),
            band_med: k_ncc_med.to_vec(),
            band_hi: k_ncc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "ne".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "cm^-3".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: ne_scc_lo.to_vec(),
            band_med: ne_scc_med.to_vec(),
            band_hi: ne_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "ne".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "cm^-3".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: ne_ncc_lo.to_vec(),
            band_med: ne_ncc_med.to_vec(),
            band_hi: ne_ncc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "T_sl".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: tsl_scc_lo.to_vec(),
            band_med: tsl_scc_med.to_vec(),
            band_hi: tsl_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "T_sl".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "keV".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: tsl_ncc_lo.to_vec(),
            band_med: tsl_ncc_med.to_vec(),
            band_hi: tsl_ncc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "SCC".to_string(),
            quantity: "t_cool".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "Gyr".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: tcool_scc_lo.to_vec(),
            band_med: tcool_scc_med.to_vec(),
            band_hi: tcool_scc_hi.to_vec(),
        },
        ObsEnvelopeBand {
            sub_sample: "NCC".to_string(),
            quantity: "t_cool".to_string(),
            x_unit: "R_500c".to_string(),
            y_unit: "Gyr".to_string(),
            band_x: r500_grid.to_vec(),
            band_lo: tcool_ncc_lo.to_vec(),
            band_med: tcool_ncc_med.to_vec(),
            band_hi: tcool_ncc_hi.to_vec(),
        },
    ];

    ObsSurvey {
        id: "tng_cluster_lehle24".to_string(),
        name: "TNG-Cluster (Nelson+24; Lehle+24)".to_string(),
        short_label: "TNG-Cluster (Lehle+24)".to_string(),
        citation: "Nelson et al. 2024, A&A 686, A157; Lehle et al. 2024, A&A 687, A129".to_string(),
        bibcode: "2024A&A...687A.129L".to_string(),
        doi: Some("10.1051/0004-6361/202348486".to_string()),
        bibtex: "@ARTICLE{2024A&A...687A.129L,\n  author = {{Lehle}, Katrin and {Nelson}, Dylan and {Pillepich}, Annalisa and {Truong}, Nhut and {Rohr}, Eric},\n  title = \"{Cool-core clusters in TNG-Cluster: The emergence of cool cores, their diversity, and their evolution}\",\n  journal = {\\aap},\n  year = 2024,\n  volume = {687},\n  eid = {A129},\n  pages = {A129},\n  doi = {10.1051/0004-6361/202348486}\n}".to_string(),
        redshift_range: "0.00".to_string(),
        domain: ObsDomain::IcmProfile,
        x_label: "r / R_500c".to_string(),
        y_label: "K / n_e / T_sl / t_cool".to_string(),
        x_unit: "R_500c".to_string(),
        x_alt_unit: Some("R_200c".to_string()),
        y_unit: "keV cm^2".to_string(),
        ions: vec![
            "K".to_string(),
            "t_cool".to_string(),
            "ne".to_string(),
            "T_sl".to_string(),
        ],
        sub_samples: vec!["SCC".to_string(), "NCC".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

/// Maximum accepted custom observational CSV/TSV size (4 MiB).
pub const MAX_OBS_TABLE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum accepted data row count in a custom observational table.
pub const MAX_OBS_TABLE_ROWS: usize = 25_000;
/// Maximum accepted column count in a custom observational table.
pub const MAX_OBS_TABLE_COLS: usize = 128;

fn escape_bibtex_value(input: &str) -> String {
    escape_latex(input).replace('"', "''")
}

/// Split a CSV or TSV line respecting optional double quotes and escaped `""`.
fn split_delimited_line(line: &str, delim: char) -> Result<Vec<String>, String> {
    let mut fields = Vec::with_capacity(8);
    let mut cur = String::with_capacity(32);
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' && cur.trim().is_empty() {
            cur.clear();
            in_quotes = true;
        } else if c == delim {
            fields.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    if in_quotes {
        return Err("Unterminated quoted field in CSV/TSV row".to_string());
    }
    fields.push(cur.trim().to_string());
    Ok(fields)
}

fn parse_limit_flag(raw: &str) -> Result<ObsLimitFlag, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "="
        || trimmed == "=="
        || trimmed == "0"
        || trimmed.eq_ignore_ascii_case("det")
        || trimmed.eq_ignore_ascii_case("detection")
    {
        Ok(ObsLimitFlag::Detection)
    } else if trimmed == "<"
        || trimmed == "<="
        || trimmed == "-1"
        || trimmed.eq_ignore_ascii_case("ul")
        || trimmed.eq_ignore_ascii_case("upper")
        || trimmed.eq_ignore_ascii_case("upper_limit")
        || trimmed.eq_ignore_ascii_case("upperlimit")
    {
        Ok(ObsLimitFlag::UpperLimit)
    } else if trimmed == ">"
        || trimmed == ">="
        || trimmed == "1"
        || trimmed == "+1"
        || trimmed.eq_ignore_ascii_case("ll")
        || trimmed.eq_ignore_ascii_case("lower")
        || trimmed.eq_ignore_ascii_case("lower_limit")
        || trimmed.eq_ignore_ascii_case("lowerlimit")
    {
        Ok(ObsLimitFlag::LowerLimit)
    } else {
        Err(format!(
            "Unrecognized limit flag '{}' (expected '=', '<', '>', 'ul', 'll', or 'det')",
            trimmed.to_ascii_lowercase()
        ))
    }
}

fn slugify_id(name: &str) -> String {
    let mut out = String::from("custom_");
    let mut last_us = true;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_us = false;
        } else if !last_us {
            out.push('_');
            last_us = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_end_matches('_').to_string();
    if trimmed == "custom" {
        "custom_survey".to_string()
    } else {
        trimmed
    }
}

/// Parse a user-supplied CSV or TSV observational table into a validated [`ObsSurvey`].
///
/// Supports commas or tabs, `#` comment lines, optional double-quoted fields,
/// column alias auto-detection (`x` / `b_kpc` / `r_kpc` / `r_over_r200`, `y` / `log_n` / `k_kev_cm2`,
/// `y_err_lo` / `err_lo` / `y_err`, `y_err_hi` / `err_hi`, `limit` / `flag`, `ion`, `label`, `survey`),
/// and validates finite values cleanly.
pub fn parse_obs_table(csv_text: &str, name: &str) -> Result<ObsSurvey, String> {
    parse_obs_table_with_meta(csv_text, name, &ObsTableMeta::default())
}

/// Parse a custom CSV/TSV observational table with optional domain/axis/citation metadata overrides.
pub fn parse_obs_table_with_meta(
    csv_text: &str,
    name: &str,
    meta: &ObsTableMeta,
) -> Result<ObsSurvey, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("Survey name cannot be empty".to_string());
    }
    if csv_text.len() > MAX_OBS_TABLE_BYTES {
        return Err(format!(
            "Observational CSV/TSV size ({} bytes) exceeds maximum allowed {MAX_OBS_TABLE_BYTES} bytes",
            csv_text.len()
        ));
    }
    if csv_text.as_bytes().contains(&0) {
        return Err("Observational CSV/TSV contains disallowed NUL bytes".to_string());
    }
    let trimmed_all = csv_text.trim();
    if trimmed_all.is_empty() {
        return Err("Observational CSV/TSV text is empty".to_string());
    }

    let mut comment_citation: Option<String> = None;
    let mut data_lines: Vec<(usize, &str)> = Vec::new();
    for (idx, raw_line) in csv_text.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix('#') {
            let trimmed_comment = rest.trim();
            if let Some(cit) = trimmed_comment
                .strip_prefix("citation:")
                .or_else(|| trimmed_comment.strip_prefix("Citation:"))
            {
                let c = cit.trim();
                if !c.is_empty() {
                    comment_citation = Some(c.to_string());
                }
            }
            continue;
        }
        if data_lines.len() > MAX_OBS_TABLE_ROWS {
            return Err(format!(
                "Observational table data row count exceeds maximum allowed {MAX_OBS_TABLE_ROWS}"
            ));
        }
        data_lines.push((idx + 1, line));
    }

    if data_lines.len() < 2 {
        return Err(
            "Observational table must contain a header row and at least one data row".to_string(),
        );
    }

    let header_line = data_lines[0].1;
    let delim = if header_line.contains('\t') { '\t' } else { ',' };
    let headers_raw =
        split_delimited_line(header_line, delim).map_err(|e| format!("Header row: {e}"))?;
    if headers_raw.len() > MAX_OBS_TABLE_COLS {
        return Err(format!(
            "Header row has {} columns, exceeding maximum allowed {MAX_OBS_TABLE_COLS}",
            headers_raw.len()
        ));
    }
    if headers_raw.len() < 2 {
        return Err(
            "Header row must have at least two columns (comma- or tab-separated)".to_string(),
        );
    }

    let headers_norm: Vec<String> = headers_raw
        .iter()
        .map(|h| {
            h.trim()
                .trim_start_matches('\u{feff}')
                .to_ascii_lowercase()
                .replace([' ', '-', '/'], "_")
        })
        .collect();

    let find_col = |aliases: &[&str]| -> Option<usize> {
        for &alias in aliases {
            if let Some(pos) = headers_norm.iter().position(|h| h == alias) {
                return Some(pos);
            }
        }
        None
    };

    let x_col = find_col(&[
        "x",
        "b_kpc",
        "b",
        "b_rvir",
        "b_over_rvir",
        "b_over_r200",
        "r_kpc",
        "r",
        "r_over_r200",
        "r_over_r500",
        "phi",
        "phi_deg",
        "log_m500",
        "log_m200",
        "log_mstar",
        "m500",
        "m200",
    ])
    .ok_or_else(|| {
        format!(
            "Could not detect an X column in headers [{}]. Expected one of: x, b_kpc, b_rvir, r_kpc, r_over_r200, r_over_r500, phi_deg, log_m500",
            headers_raw.join(", ")
        )
    })?;

    let y_col = find_col(&[
        "y",
        "log_n",
        "logn",
        "log10_n",
        "k_kev_cm2",
        "k",
        "entropy",
        "ne",
        "ne_cm3",
        "fc",
        "f_c",
        "t_sl",
        "t_kev",
        "tcool",
        "t_cool",
        "y500",
        "log_y500",
        "log_mstar",
        "sfr",
    ])
    .filter(|&c| c != x_col)
    .ok_or_else(|| {
        format!(
            "Could not detect a Y column in headers [{}]. Expected one of: y, log_n, k_kev_cm2, ne_cm3, fc, y500",
            headers_raw.join(", ")
        )
    })?;

    let x_alt_col = find_col(&["x_alt", "b_kpc_alt", "r_kpc_alt"]).filter(|&c| c != x_col);
    let err_sym_col = find_col(&["y_err", "err", "sigma", "dy", "error"]);
    let err_lo_col = find_col(&["y_err_lo", "err_lo", "ey_lo", "sigma_lo", "dy_lo"]).or(err_sym_col);
    let err_hi_col = find_col(&["y_err_hi", "err_hi", "ey_hi", "sigma_hi", "dy_hi"]).or(err_sym_col);
    let limit_col = find_col(&["limit", "flag", "limit_flag", "lim", "det"]);
    let ion_col = find_col(&["ion", "tracer", "quantity", "species"]);
    let sub_col = find_col(&["sub_sample", "subsample", "sample", "group", "type"]);
    let label_col = find_col(&["label", "id", "name", "sightline", "object", "cluster"]);
    let survey_col = find_col(&["survey", "source", "ref"]);

    let x_hdr = headers_raw[x_col].trim();
    let y_hdr = headers_raw[y_col].trim();
    let x_norm = &headers_norm[x_col];
    let y_norm = &headers_norm[y_col];

    let inferred_domain = if let Some(d) = meta.domain {
        d
    } else if y_norm == "fc" || y_norm == "f_c" {
        ObsDomain::CgmCovering
    } else if y_norm.starts_with('k')
        || y_norm.contains("entropy")
        || y_norm == "ne"
        || y_norm == "ne_cm3"
        || y_norm == "tcool"
        || y_norm == "t_cool"
        || x_norm == "r_over_r500"
        || x_norm == "r_over_r200"
    {
        ObsDomain::IcmProfile
    } else if y_norm.contains("y500") || x_norm.contains("m500") || x_norm.contains("m200") {
        ObsDomain::SzScaling
    } else {
        ObsDomain::CgmRadial
    };

    let x_unit = meta.x_unit.clone().unwrap_or_else(|| {
        if x_norm.contains("kpc") {
            "kpc".to_string()
        } else if x_norm.contains("r500") {
            "R_500c".to_string()
        } else if x_norm.contains("r200") || x_norm.contains("rvir") {
            "R_vir".to_string()
        } else if x_norm.contains("phi") {
            "deg".to_string()
        } else if x_norm.contains("m500") || x_norm.contains("m200") || x_norm.contains("mstar") {
            "log10 M_sun".to_string()
        } else {
            x_hdr.to_string()
        }
    });

    let y_unit = meta.y_unit.clone().unwrap_or_else(|| {
        if y_norm.contains("log_n") || y_norm == "logn" || y_norm == "log10_n" {
            "dex".to_string()
        } else if y_norm.contains("kev") || y_norm == "k" || y_norm == "entropy" {
            "keV cm^2".to_string()
        } else if y_norm == "ne" || y_norm == "ne_cm3" {
            "cm^-3".to_string()
        } else if y_norm == "fc" || y_norm == "f_c" {
            "fraction".to_string()
        } else {
            y_hdr.to_string()
        }
    });

    let mut points = Vec::with_capacity(data_lines.len() - 1);
    let mut ion_set = BTreeSet::new();
    let mut sub_set = BTreeSet::new();
    let mut table_survey_tag: Option<String> = None;

    for &(line_no, line) in &data_lines[1..] {
        let cols = split_delimited_line(line, delim).map_err(|e| format!("Row {line_no}: {e}"))?;
        if cols.len() > MAX_OBS_TABLE_COLS {
            return Err(format!(
                "Row {line_no} has {} columns, exceeding maximum allowed {MAX_OBS_TABLE_COLS}",
                cols.len()
            ));
        }
        if cols.len() <= x_col || cols.len() <= y_col {
            return Err(format!(
                "Row {line_no} has only {} column(s), fewer than required X/Y columns",
                cols.len()
            ));
        }

        let x_val = cols[x_col].parse::<f64>().map_err(|_| {
            format!(
                "Row {line_no}: invalid numeric X value '{}' in column '{x_hdr}'",
                cols[x_col]
            )
        })?;
        let y_val = cols[y_col].parse::<f64>().map_err(|_| {
            format!(
                "Row {line_no}: invalid numeric Y value '{}' in column '{y_hdr}'",
                cols[y_col]
            )
        })?;
        if !x_val.is_finite() || !y_val.is_finite() {
            return Err(format!(
                "Row {line_no}: X and Y values must be finite (got x={x_val}, y={y_val})"
            ));
        }

        let x_alt = match x_alt_col {
            Some(c) if c < cols.len() && !cols[c].is_empty() => {
                let v = cols[c].parse::<f64>().map_err(|_| {
                    format!("Row {line_no}: invalid numeric x_alt '{}'", cols[c])
                })?;
                if v.is_finite() {
                    Some(v)
                } else {
                    None
                }
            }
            _ => None,
        };

        let parse_err = |col_opt: Option<usize>, fallback: f64| -> Result<f64, String> {
            match col_opt {
                Some(c) if c < cols.len() && !cols[c].is_empty() => {
                    let v = cols[c].parse::<f64>().map_err(|_| {
                        format!("Row {line_no}: invalid uncertainty value '{}'", cols[c])
                    })?;
                    if !v.is_finite() || v < 0.0 {
                        return Err(format!(
                            "Row {line_no}: uncertainty must be finite and non-negative (got '{v}')"
                        ));
                    }
                    Ok(v)
                }
                _ => Ok(fallback),
            }
        };

        let default_err = if inferred_domain == ObsDomain::CgmCovering {
            0.08
        } else if inferred_domain == ObsDomain::IcmProfile {
            (y_val.abs() * 0.2).max(1e-6)
        } else {
            0.15
        };
        let y_err_lo = parse_err(err_lo_col, default_err)?;
        let y_err_hi = parse_err(err_hi_col, y_err_lo.max(default_err))?;

        let limit_flag = match limit_col {
            Some(c) if c < cols.len() => parse_limit_flag(&cols[c])
                .map_err(|e| format!("Row {line_no}: {e}"))?,
            _ => ObsLimitFlag::Detection,
        };

        let ion = ion_col
            .and_then(|c| cols.get(c))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| meta.ion.clone().filter(|s| !s.trim().is_empty()));
        if let Some(ref i) = ion {
            ion_set.insert(i.clone());
        }

        let sub_sample = sub_col
            .and_then(|c| cols.get(c))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        if let Some(ref s) = sub_sample {
            sub_set.insert(s.clone());
        }

        let label = label_col
            .and_then(|c| cols.get(c))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        if table_survey_tag.is_none() {
            table_survey_tag = survey_col
                .and_then(|c| cols.get(c))
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
        }

        points.push(ObsPoint {
            x: x_val,
            x_alt,
            y: y_val,
            y_err_lo,
            y_err_hi,
            limit_flag,
            ion,
            sub_sample,
            label,
        });
    }

    if points.is_empty() {
        return Err("No valid observational rows were found in the table".to_string());
    }

    let citation = meta
        .citation
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or(comment_citation)
        .or(table_survey_tag)
        .unwrap_or_else(|| format!("Custom Table: {clean_name}"));
    let id = slugify_id(clean_name);
    let bibtex = format!(
        "@MISC{{{id},\n  title = \"{{{}}}\",\n  note = \"{{{}}}\"\n}}",
        escape_bibtex_value(clean_name),
        escape_bibtex_value(&citation)
    );

    Ok(ObsSurvey {
        id,
        name: clean_name.to_string(),
        short_label: clean_name.to_string(),
        citation,
        bibcode: "custom".to_string(),
        doi: None,
        bibtex,
        redshift_range: meta
            .redshift_range
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Custom".to_string()),
        domain: inferred_domain,
        x_label: meta
            .x_label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| x_hdr.to_string()),
        y_label: meta
            .y_label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| y_hdr.to_string()),
        x_unit,
        x_alt_unit: x_alt_col.map(|c| {
            let hdr_lc = headers_norm.get(c).map(String::as_str).unwrap_or_default();
            if hdr_lc.contains("kpc") {
                "kpc".to_string()
            } else {
                match inferred_domain {
                    ObsDomain::IcmProfile => "R_200c".to_string(),
                    ObsDomain::SzScaling => "log10 M_200c".to_string(),
                    ObsDomain::CgmRadial | ObsDomain::CgmCovering => "kpc".to_string(),
                }
            }
        }),
        y_unit,
        ions: ion_set.into_iter().collect(),
        sub_samples: sub_set.into_iter().collect(),
        is_custom: true,
        points,
        bands: Vec::new(),
    })
}

/// Exact 2-sample Kolmogorov-Smirnov test ($D_{\rm KS}, p_{\rm KS}$) with Stephens small-sample correction.
pub fn two_sample_ks(sample_a: &[f64], sample_b: &[f64]) -> (f64, f64) {
    let mut a: Vec<f64> = sample_a.iter().copied().filter(|v| v.is_finite()).collect();
    let mut b: Vec<f64> = sample_b.iter().copied().filter(|v| v.is_finite()).collect();
    let n1 = a.len();
    let n2 = b.len();
    if n1 == 0 || n2 == 0 {
        return (0.0, 1.0);
    }

    a.sort_by(|u, v| u.total_cmp(v));
    b.sort_by(|u, v| u.total_cmp(v));

    let sample_scale = a[0]
        .abs()
        .max(a[n1 - 1].abs())
        .max(b[0].abs())
        .max(b[n2 - 1].abs());

    let inv1 = 1.0 / (n1 as f64);
    let inv2 = 1.0 / (n2 as f64);
    let mut i = 0usize;
    let mut j = 0usize;
    let mut d_max = 0.0_f64;

    while i < n1 || j < n2 {
        let next_val = match (a.get(i), b.get(j)) {
            (Some(&va), Some(&vb)) => va.min(vb),
            (Some(&va), None) => va,
            (None, Some(&vb)) => vb,
            (None, None) => break,
        };
        let tie_tol = if sample_scale == 0.0 {
            0.0
        } else {
            1e-12 * next_val.abs().max(sample_scale)
        };
        let thresh = next_val + tie_tol;
        while i < n1 && a[i] <= thresh {
            i += 1;
        }
        while j < n2 && b[j] <= thresh {
            j += 1;
        }
        let diff = ((i as f64) * inv1 - (j as f64) * inv2).abs();
        if diff > d_max {
            d_max = diff;
        }
    }

    if d_max <= 1e-15 {
        return (0.0, 1.0);
    }

    let n_eff = ((n1 as f64) * (n2 as f64) / ((n1 + n2) as f64)).sqrt();
    let lambda = (n_eff + 0.12 + 0.11 / n_eff) * d_max;
    let p_val = kolmogorov_survival(lambda);
    (d_max, p_val)
}

/// Asymptotic Kolmogorov survival probability $Q_{\rm KS}(\lambda) = 2 \sum_{k=1}^{\infty} (-1)^{k-1} e^{-2 k^2 \lambda^2}$.
fn kolmogorov_survival(lambda: f64) -> f64 {
    if !lambda.is_finite() || lambda < 0.02 {
        return 1.0;
    }
    let a2 = -2.0 * lambda * lambda;
    let mut sum = 0.0_f64;
    let mut fac = 2.0_f64;
    let mut prev_term = 0.0_f64;
    if lambda >= 0.1 {
        // Exact multiplicative recurrence: exp(a2 * (k+1)^2) = exp(a2 * k^2) * exp(a2 * (2k+1))
        // replaces up to 100 exp() calls with a single exp(a2) + multiplies.
        let q = a2.exp();
        let q2 = q * q;
        let mut exp_k2 = q;
        let mut step = q * q2;
        for _k in 1..=100 {
            let term = fac * exp_k2;
            sum += term;
            if term.abs() <= 1e-12 * prev_term.abs() || term.abs() <= 1e-14 {
                break;
            }
            fac = -fac;
            prev_term = term;
            exp_k2 *= step;
            step *= q2;
        }
    } else {
        for k in 1..=100 {
            let kf = k as f64;
            let term = fac * (a2 * kf * kf).exp();
            sum += term;
            if term.abs() <= 1e-12 * prev_term.abs() || term.abs() <= 1e-14 {
                break;
            }
            fac = -fac;
            prev_term = term;
        }
    }
    sum.clamp(0.0, 1.0)
}

fn median_sorted(sorted: &[f64]) -> f64 {
    let n = sorted.len();
    if n == 0 {
        return 0.0;
    }
    if n % 2 == 1 {
        sorted[n / 2]
    } else {
        0.5 * (sorted[n / 2 - 1] + sorted[n / 2])
    }
}

fn median_slice(vals: &[f64]) -> f64 {
    let mut tmp: Vec<f64> = vals.iter().copied().filter(|v| v.is_finite()).collect();
    if tmp.is_empty() {
        return 0.0;
    }
    tmp.sort_unstable_by(|a, b| a.total_cmp(b));
    median_sorted(&tmp)
}

/// Build a monotonic `(x, y_med)` curve and clean `y` vector in a single pass over `(sim_x, sim_y)`,
/// avoiding duplicate `log10()` calls and per-bin scratch allocations.
fn build_sim_curve_and_clean_y(
    sim_x: &[f64],
    sim_y: &[f64],
    use_log_y: bool,
) -> (Vec<(f64, f64)>, Vec<f64>) {
    let n = sim_x.len().min(sim_y.len());
    let mut raw: Vec<(f64, f64)> = Vec::with_capacity(n);
    let mut sim_y_clean: Vec<f64> = Vec::with_capacity(n);
    let mut strictly_inc = true;
    let mut prev_x = f64::NEG_INFINITY;

    for i in 0..n {
        let x = sim_x[i];
        let y_in = sim_y[i];
        if !x.is_finite() || !y_in.is_finite() {
            continue;
        }
        let y = if use_log_y {
            if y_in <= 0.0 {
                continue;
            }
            y_in.log10()
        } else {
            y_in
        };
        if x <= prev_x {
            strictly_inc = false;
        }
        prev_x = x;
        raw.push((x, y));
        sim_y_clean.push(y);
    }

    if raw.is_empty() {
        return (Vec::new(), sim_y_clean);
    }
    if strictly_inc {
        return (raw, sim_y_clean);
    }

    raw.sort_by(|a, b| a.0.total_cmp(&b.0));

    // If raw looks like an unsorted dense sightline cloud (> 30 points), bin into up to 10 median bins.
    if raw.len() > 30 {
        let n_bins = 10usize.min(raw.len() / 3).max(4);
        let mut curve = Vec::with_capacity(n_bins);
        let mut ys_buf: Vec<f64> = Vec::with_capacity(raw.len() / n_bins + 2);
        for b in 0..n_bins {
            let start = b * raw.len() / n_bins;
            let end = ((b + 1) * raw.len() / n_bins).max(start + 1).min(raw.len());
            let slice = &raw[start..end];
            // `raw` is already sorted by x, so median_x is O(1) without allocating or sorting.
            let m = slice.len();
            let med_x = if m % 2 == 1 {
                slice[m / 2].0
            } else {
                0.5 * (slice[m / 2 - 1].0 + slice[m / 2].0)
            };
            ys_buf.clear();
            ys_buf.extend(slice.iter().map(|p| p.1));
            ys_buf.sort_unstable_by(|a, b| a.total_cmp(b));
            curve.push((med_x, median_sorted(&ys_buf)));
        }
        return (curve, sim_y_clean);
    }

    // Group near-identical x values by median y, reusing a single scratch buffer.
    let mut grouped: Vec<(f64, f64)> = Vec::with_capacity(raw.len());
    let mut ys_buf: Vec<f64> = Vec::with_capacity(8);
    let mut i = 0;
    while i < raw.len() {
        let x0 = raw[i].0;
        ys_buf.clear();
        ys_buf.push(raw[i].1);
        let mut j = i + 1;
        while j < raw.len() && (raw[j].0 - x0).abs() <= 1e-12 {
            ys_buf.push(raw[j].1);
            j += 1;
        }
        ys_buf.sort_unstable_by(|a, b| a.total_cmp(b));
        grouped.push((x0, median_sorted(&ys_buf)));
        i = j;
    }
    (grouped, sim_y_clean)
}

/// Linearly interpolate `y(x)` on a sorted `(x, y)` curve, clamping cleanly at endpoints.
fn interp_linear(curve: &[(f64, f64)], x: f64) -> f64 {
    if curve.is_empty() {
        return 0.0;
    }
    if curve.len() == 1 || x <= curve[0].0 {
        return curve[0].1;
    }
    let last = curve.len() - 1;
    if x >= curve[last].0 {
        return curve[last].1;
    }
    let idx = curve.partition_point(|p| p.0 < x);
    if idx == 0 {
        return curve[0].1;
    }
    let (x0, y0) = curve[idx - 1];
    let (x1, y1) = curve[idx];
    let span = x1 - x0;
    if span.abs() <= 1e-15 {
        return 0.5 * (y0 + y1);
    }
    let t = (x - x0) / span;
    y0 + t * (y1 - y0)
}

/// Compute quantitative goodness-of-fit statistics comparing simulated `(sim_x, sim_y)` data
/// against observational points (`ObsPoint`), supporting asymmetric error bars, upper/lower
/// survival limits, and optional `log10` transformation.
pub fn crossmatch_observations(
    sim_x: &[f64],
    sim_y: &[f64],
    obs_points: &[ObsPoint],
    use_log_y: bool,
) -> CrossmatchResult {
    crossmatch_observations_with_meta(sim_x, sim_y, obs_points, use_log_y, false, None, None, None)
}

/// Extended cross-match entry point that also attaches survey provenance and optional `x_alt` selection.
#[allow(clippy::too_many_arguments)]
pub fn crossmatch_observations_with_meta(
    sim_x: &[f64],
    sim_y: &[f64],
    obs_points: &[ObsPoint],
    use_log_y: bool,
    use_x_alt: bool,
    survey: Option<&ObsSurvey>,
    ion: Option<&str>,
    sub_sample: Option<&str>,
) -> CrossmatchResult {
    let (curve, sim_y_clean) = build_sim_curve_and_clean_y(sim_x, sim_y, use_log_y);
    let sim_x_domain = curve
        .first()
        .zip(curve.last())
        .map(|(first, last)| (first.0, last.0));

    let mut obs_det_y: Vec<f64> = Vec::with_capacity(obs_points.len());
    let mut sim_det_y: Vec<f64> = Vec::with_capacity(obs_points.len());
    let mut offsets: Vec<f64> = Vec::with_capacity(obs_points.len());
    let mut chi2_total = 0.0_f64;
    let mut n_det = 0usize;
    let mut n_limits = 0usize;
    let mut limits_satisfied = 0usize;

    let ln10 = std::f64::consts::LN_10;

    for pt in obs_points {
        let obs_x = if use_x_alt {
            pt.x_alt.unwrap_or(pt.x)
        } else {
            pt.x
        };
        if !obs_x.is_finite() || !pt.y.is_finite() {
            continue;
        }
        let (obs_y, sig_lo, sig_hi) = if use_log_y {
            if pt.y <= 0.0 {
                continue;
            }
            let ly = pt.y.log10();
            let err_lo = if pt.y_err_lo.is_finite() && pt.y_err_lo > 0.0 {
                pt.y_err_lo
            } else {
                0.0
            };
            let err_hi = if pt.y_err_hi.is_finite() && pt.y_err_hi > 0.0 {
                pt.y_err_hi
            } else {
                0.0
            };
            let lo_raw = if err_lo > 0.0 && err_lo < pt.y {
                let v = ly - (pt.y - err_lo).log10();
                if v.is_finite() { v } else { 0.0 }
            } else if err_lo > 0.0 {
                let v = err_lo / (pt.y * ln10);
                if v.is_finite() { v } else { 0.0 }
            } else {
                0.0
            };
            let hi_raw = if err_hi > 0.0 {
                let v = (pt.y + err_hi).log10() - ly;
                if v.is_finite() { v } else { 0.0 }
            } else {
                0.0
            };
            let s_lo = if lo_raw > 1e-6 {
                lo_raw
            } else if hi_raw > 1e-6 {
                hi_raw
            } else {
                0.15
            };
            let s_hi = if hi_raw > 1e-6 {
                hi_raw
            } else if lo_raw > 1e-6 {
                lo_raw
            } else {
                0.15
            };
            (ly, s_lo, s_hi)
        } else {
            let err_lo = if pt.y_err_lo.is_finite() {
                pt.y_err_lo
            } else {
                0.0
            };
            let err_hi = if pt.y_err_hi.is_finite() {
                pt.y_err_hi
            } else {
                0.0
            };
            let s_lo = if err_lo > 1e-6 {
                err_lo
            } else if err_hi > 1e-6 {
                err_hi
            } else {
                0.15
            };
            let s_hi = if err_hi > 1e-6 {
                err_hi
            } else if err_lo > 1e-6 {
                err_lo
            } else {
                0.15
            };
            (pt.y, s_lo, s_hi)
        };

        let y_sim = if !curve.is_empty() {
            interp_linear(&curve, obs_x)
        } else {
            obs_y
        };

        match pt.limit_flag {
            ObsLimitFlag::Detection => {
                n_det += 1;
                if let Some((sim_x_min, sim_x_max)) = sim_x_domain {
                    if obs_x >= sim_x_min && obs_x <= sim_x_max {
                        obs_det_y.push(obs_y);
                        sim_det_y.push(y_sim);
                    }
                    let diff = y_sim - obs_y;
                    offsets.push(diff);
                    let sigma = if diff >= 0.0 { sig_hi } else { sig_lo };
                    let z = diff / sigma;
                    chi2_total += z * z;
                }
            }
            ObsLimitFlag::UpperLimit => {
                n_limits += 1;
                if !curve.is_empty() {
                    if y_sim <= obs_y {
                        limits_satisfied += 1;
                    } else {
                        let diff = y_sim - obs_y;
                        let z = diff / sig_hi;
                        chi2_total += z * z;
                    }
                } else {
                    limits_satisfied += 1;
                }
            }
            ObsLimitFlag::LowerLimit => {
                n_limits += 1;
                if !curve.is_empty() {
                    if y_sim >= obs_y {
                        limits_satisfied += 1;
                    } else {
                        let diff = obs_y - y_sim;
                        let z = diff / sig_lo;
                        chi2_total += z * z;
                    }
                } else {
                    limits_satisfied += 1;
                }
            }
        }
    }

    let (ks_d, ks_p) = two_sample_ks(&sim_det_y, &obs_det_y);
    let dof = n_det + n_limits;
    let chi2_red = if dof > 0 {
        chi2_total / (dof as f64)
    } else {
        0.0
    };

    let median_offset = median_slice(&offsets);
    let mad_scatter = if offsets.is_empty() {
        0.0
    } else {
        let abs_dev: Vec<f64> = offsets.iter().map(|&d| (d - median_offset).abs()).collect();
        1.4826 * median_slice(&abs_dev)
    };
    let limit_satisfaction_frac = if n_limits > 0 {
        (limits_satisfied as f64) / (n_limits as f64)
    } else {
        1.0
    };

    let mut result = CrossmatchResult {
        survey_id: survey.map(|s| s.id.clone()).unwrap_or_default(),
        survey_name: survey
            .map(|s| s.short_label.clone())
            .unwrap_or_else(|| "Custom".to_string()),
        survey_citation: survey
            .map(|s| s.citation.clone())
            .unwrap_or_default(),
        bibcode: survey
            .map(|s| s.bibcode.clone())
            .unwrap_or_default(),
        bibtex: survey.map(|s| s.bibtex.clone()).unwrap_or_default(),
        ion: ion.map(ToString::to_string),
        sub_sample: sub_sample.map(ToString::to_string),
        ks_d,
        ks_p,
        chi2_red,
        chi2_total,
        dof,
        median_offset,
        mad_scatter,
        n_sim: sim_y_clean.len(),
        n_det,
        n_limits,
        limit_satisfaction_frac,
        latex_row: String::new(),
    };
    result.latex_row = result.to_apj_latex();
    result
}

/// Filter a survey's points by optional ion/quantity and subsample (case-insensitive).
pub fn filter_survey_points(
    survey: &ObsSurvey,
    ion: Option<&str>,
    sub_sample: Option<&str>,
) -> Vec<ObsPoint> {
    let ion_norm = ion
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));
    let sub_norm = sub_sample
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));

    survey
        .points
        .iter()
        .filter(|pt| {
            let ion_ok = match ion_norm {
                Some(target) => pt
                    .ion
                    .as_deref()
                    .map(|i| i.eq_ignore_ascii_case(target))
                    .unwrap_or(true),
                None => true,
            };
            let sub_ok = match sub_norm {
                Some(target) => pt
                    .sub_sample
                    .as_deref()
                    .map(|s| s.eq_ignore_ascii_case(target))
                    .unwrap_or(false),
                None => {
                    // When sub_sample is unspecified ("All"), exclude specialized covering-fraction
                    // or azimuthal bins from default radial logN comparisons unless the survey is itself CgmCovering.
                    if survey.domain == ObsDomain::CgmRadial {
                        !matches!(
                            pt.sub_sample.as_deref().map(|s| s.to_ascii_lowercase()).as_deref(),
                            Some("fc") | Some("azimuthal")
                        )
                    } else {
                        true
                    }
                }
            };
            ion_ok && sub_ok
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_six_builtin_surveys_are_valid_and_populated() {
        let surveys = builtin_obs_surveys();
        assert_eq!(surveys.len(), 6, "Expected exactly 6 curated literature surveys");
        let ids: Vec<&str> = surveys.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "cos_halos",
                "cos_dwarfs",
                "cubs",
                "accept",
                "planck13_sz",
                "tng_cluster_lehle24"
            ]
        );
        for s in &surveys {
            assert!(!s.points.is_empty(), "Survey {} has no points", s.id);
            assert!(!s.citation.is_empty(), "Survey {} missing citation", s.id);
            assert!(!s.bibcode.is_empty(), "Survey {} missing bibcode", s.id);
            assert!(
                s.bibtex.starts_with("@ARTICLE"),
                "Survey {} invalid BibTeX",
                s.id
            );
            assert!(s.doi.is_some(), "Survey {} missing DOI", s.id);
            assert!(!s.is_custom);
            for p in &s.points {
                assert!(p.x.is_finite() && p.y.is_finite());
                assert!(p.y_err_lo.is_finite() && p.y_err_lo >= 0.0);
                assert!(p.y_err_hi.is_finite() && p.y_err_hi >= 0.0);
            }
            for b in &s.bands {
                assert_eq!(b.band_x.len(), b.band_lo.len());
                assert_eq!(b.band_x.len(), b.band_med.len());
                assert_eq!(b.band_x.len(), b.band_hi.len());
                assert!(!b.band_x.is_empty());
            }
        }
    }

    #[test]
    fn ks_test_exact_identical_and_shifted_distributions() {
        let dist: Vec<f64> = (0..20).map(|i| 13.5 + (i as f64) * 0.08).collect();
        let (d_same, p_same) = two_sample_ks(&dist, &dist);
        assert!(d_same.abs() < 1e-12, "Expected D=0, got {d_same}");
        assert!(p_same > 0.99, "Expected p>0.99, got {p_same}");

        let shifted: Vec<f64> = dist.iter().map(|v| v + 3.0).collect();
        let (d_shift, p_shift) = two_sample_ks(&dist, &shifted);
        assert!((d_shift - 1.0).abs() < 1e-12, "Expected D=1, got {d_shift}");
        assert!(p_shift < 1e-3, "Expected p<1e-3, got {p_shift}");
    }

    #[test]
    fn asymmetric_chi2_and_survival_limits_exact() {
        // Simulation curve: y_sim(x) = 14.0 everywhere for x in [0, 1]
        let sim_x = vec![0.0, 0.5, 1.0];
        let sim_y = vec![14.0, 14.0, 14.0];

        // 1. Asymmetric detection: y_sim (14.0) > y_obs (13.6) => uses y_err_hi = 0.2 => z = +2.0 => chi2 = 4.0
        // 2. Asymmetric detection: y_sim (14.0) < y_obs (14.6) => uses y_err_lo = 0.3 => z = -2.0 => chi2 = 4.0
        let det_pts = vec![
            ObsPoint {
                x: 0.25,
                x_alt: None,
                y: 13.6,
                y_err_lo: 0.5,
                y_err_hi: 0.2,
                limit_flag: ObsLimitFlag::Detection,
                ion: Some("OVI".into()),
                sub_sample: None,
                label: None,
            },
            ObsPoint {
                x: 0.75,
                x_alt: None,
                y: 14.6,
                y_err_lo: 0.3,
                y_err_hi: 0.8,
                limit_flag: ObsLimitFlag::Detection,
                ion: Some("OVI".into()),
                sub_sample: None,
                label: None,
            },
        ];
        let res_det = crossmatch_observations(&sim_x, &sim_y, &det_pts, false);
        assert_eq!(res_det.n_obs_det(), 2);
        assert_eq!(res_det.n_obs_limits(), 0);
        assert!((res_det.chi2_total - 8.0).abs() < 1e-9, "chi2={}", res_det.chi2_total);
        assert!((res_det.chi2_red - 4.0).abs() < 1e-9);

        // 3. Satisfied upper limit (y_sim=14.0 <= y_obs=14.5) => adds 0.0
        // 4. Satisfied lower limit (y_sim=14.0 >= y_obs=13.2) => adds 0.0
        let sat_limits = vec![
            ObsPoint {
                x: 0.3,
                x_alt: None,
                y: 14.5,
                y_err_lo: 0.2,
                y_err_hi: 0.2,
                limit_flag: ObsLimitFlag::UpperLimit,
                ion: None,
                sub_sample: None,
                label: None,
            },
            ObsPoint {
                x: 0.6,
                x_alt: None,
                y: 13.2,
                y_err_lo: 0.2,
                y_err_hi: 0.2,
                limit_flag: ObsLimitFlag::LowerLimit,
                ion: None,
                sub_sample: None,
                label: None,
            },
        ];
        let res_sat = crossmatch_observations(&sim_x, &sim_y, &sat_limits, false);
        assert!((res_sat.chi2_total - 0.0).abs() < 1e-12);
        assert!((res_sat.limit_satisfaction_frac - 1.0).abs() < 1e-12);

        // 5. Violated upper limit (y_sim=14.0 > y_obs=13.5, sig_hi=0.25) => (0.5/0.25)^2 = 4.0
        // 6. Violated lower limit (y_sim=14.0 < y_obs=14.9, sig_lo=0.30) => (0.9/0.30)^2 = 9.0
        let viol_limits = vec![
            ObsPoint {
                x: 0.2,
                x_alt: None,
                y: 13.5,
                y_err_lo: 0.1,
                y_err_hi: 0.25,
                limit_flag: ObsLimitFlag::UpperLimit,
                ion: None,
                sub_sample: None,
                label: None,
            },
            ObsPoint {
                x: 0.8,
                x_alt: None,
                y: 14.9,
                y_err_lo: 0.30,
                y_err_hi: 0.1,
                limit_flag: ObsLimitFlag::LowerLimit,
                ion: None,
                sub_sample: None,
                label: None,
            },
        ];
        let res_viol = crossmatch_observations(&sim_x, &sim_y, &viol_limits, false);
        assert!((res_viol.chi2_total - 13.0).abs() < 1e-9, "chi2={}", res_viol.chi2_total);
        assert!((res_viol.chi2_red - 6.5).abs() < 1e-9);
        assert!((res_viol.limit_satisfaction_frac - 0.0).abs() < 1e-12);
    }

    #[test]
    fn csv_and_tsv_parser_handles_comments_limits_and_errors() {
        let csv = r#"
# Custom CGM survey table
# citation: Test et al. 2025, ApJ 999, 1
b_kpc,log_n,y_err_lo,y_err_hi,limit,ion,label
25.0,14.60,0.10,0.12,=,OVI,"Sightline A, inner"
60.0,14.20,0.15,0.15,<,OVI,Sightline B
15.0,15.10,0.20,0.20,>,HI,Sightline C
"#;
        let parsed = parse_obs_table(csv, "My Custom CGM").expect("valid CSV should parse");
        assert_eq!(parsed.points.len(), 3);
        assert!(parsed.is_custom);
        assert_eq!(parsed.citation, "Test et al. 2025, ApJ 999, 1");
        assert_eq!(parsed.points[0].limit_flag, ObsLimitFlag::Detection);
        assert_eq!(parsed.points[0].label.as_deref(), Some("Sightline A, inner"));
        assert_eq!(parsed.points[1].limit_flag, ObsLimitFlag::UpperLimit);
        assert_eq!(parsed.points[2].limit_flag, ObsLimitFlag::LowerLimit);

        // TSV test
        let tsv = "r_over_r500\tk_kev_cm2\ty_err\tflag\n0.05\t42.0\t8.0\tdet\n0.20\t210.0\t35.0\tul\n";
        let parsed_tsv = parse_obs_table(tsv, "Custom ICM").expect("valid TSV should parse");
        assert_eq!(parsed_tsv.domain, ObsDomain::IcmProfile);
        assert_eq!(parsed_tsv.points.len(), 2);
        assert_eq!(parsed_tsv.points[1].limit_flag, ObsLimitFlag::UpperLimit);

        // Malformed inputs rejected cleanly
        assert!(parse_obs_table("", "Empty").is_err());
        assert!(parse_obs_table("foo,bar\n1,2\n", "MissingXY").is_err());
        assert!(parse_obs_table("x,y\nabc,14.0\n", "BadNum").is_err());
        assert!(parse_obs_table("x,y,limit\n10,14.0,invalid_flag\n", "BadFlag").is_err());
    }

    #[test]
    fn crossmatch_ks_matches_overlapping_domain_without_false_rejection() {
        // Simulation spans a wide radial range x in [0.05, 1.50] (N = 20) along y(x) = 15.0 - 2.0 * x.
        let n_sim = 20usize;
        let sim_x: Vec<f64> = (0..n_sim)
            .map(|i| 0.05 + (1.45 * (i as f64)) / ((n_sim - 1) as f64))
            .collect();
        let sim_y: Vec<f64> = sim_x.iter().map(|&x| 15.0 - 2.0 * x).collect();

        // Survey detections cover only a narrower inner radial domain x in [0.10, 0.60]
        // and lie identically on the simulation curve.
        let obs_xs = [0.10, 0.14, 0.19, 0.23, 0.28, 0.35, 0.44, 0.52, 0.60];
        let obs_pts: Vec<ObsPoint> = obs_xs
            .iter()
            .map(|&x| ObsPoint {
                x,
                x_alt: Some(x * 250.0),
                y: 15.0 - 2.0 * x,
                y_err_lo: 0.12,
                y_err_hi: 0.12,
                limit_flag: ObsLimitFlag::Detection,
                ion: Some("OVI".into()),
                sub_sample: Some("SF".into()),
                label: None,
            })
            .collect();

        let res_exact = crossmatch_observations(&sim_x, &sim_y, &obs_pts, false);
        assert_eq!(res_exact.n_det, obs_xs.len());
        assert!(
            res_exact.chi2_red < 1e-12,
            "Expected exact match chi2_red ~ 0, got {}",
            res_exact.chi2_red
        );
        assert!(
            res_exact.median_offset.abs() < 1e-12,
            "Expected exact match median_offset ~ 0, got {}",
            res_exact.median_offset
        );
        assert!(
            res_exact.ks_d < 1e-12,
            "Expected exact match ks_d ~ 0 (no false domain mismatch), got {}",
            res_exact.ks_d
        );
        assert!(
            res_exact.ks_p > 0.99,
            "Expected exact match ks_p > 0.99, got {}",
            res_exact.ks_p
        );

        // Shifting the simulation curve by +2.0 dex must still be decisively rejected.
        let sim_y_shifted: Vec<f64> = sim_y.iter().map(|&y| y + 2.0).collect();
        let res_shifted = crossmatch_observations(&sim_x, &sim_y_shifted, &obs_pts, false);
        assert!(
            res_shifted.ks_d > 0.9,
            "Expected shifted curve ks_d > 0.9, got {}",
            res_shifted.ks_d
        );
        assert!(
            res_shifted.ks_p < 0.01,
            "Expected shifted curve ks_p < 0.01, got {}",
            res_shifted.ks_p
        );
    }

    #[test]
    fn builtin_surveys_declare_accurate_x_alt_units() {
        let surveys = builtin_obs_surveys();
        let by_id: std::collections::HashMap<&str, Option<&str>> = surveys
            .iter()
            .map(|s| (s.id.as_str(), s.x_alt_unit.as_deref()))
            .collect();
        assert_eq!(by_id.get("cos_halos").copied().flatten(), Some("kpc"));
        assert_eq!(by_id.get("cos_dwarfs").copied().flatten(), Some("kpc"));
        assert_eq!(by_id.get("cubs").copied().flatten(), Some("kpc"));
        assert_eq!(by_id.get("accept").copied().flatten(), Some("R_200c"));
        assert_eq!(
            by_id.get("tng_cluster_lehle24").copied().flatten(),
            Some("R_200c")
        );
        assert_eq!(
            by_id.get("planck13_sz").copied().flatten(),
            Some("log10 M_200c")
        );
    }

    #[test]
    fn crossmatch_ks_gates_overlapping_x_domain() {
        let make_det = |x: f64, y: f64| ObsPoint {
            x,
            x_alt: None,
            y,
            y_err_lo: 0.1,
            y_err_hi: 0.1,
            limit_flag: ObsLimitFlag::Detection,
            ion: Some("OVI".into()),
            sub_sample: None,
            label: None,
        };

        // 1. Disjoint domains: sim_x in [0.5, 1.5] vs obs_x in [0.1, 0.4] -> empty KS overlap (0.0, 1.0).
        let sim_x_disjoint = vec![0.5, 0.75, 1.0, 1.25, 1.5];
        let sim_y_disjoint: Vec<f64> = sim_x_disjoint.iter().map(|&x| 15.0 - 2.0 * x).collect();
        let obs_disjoint: Vec<ObsPoint> = [0.10, 0.18, 0.25, 0.32, 0.40]
            .iter()
            .map(|&x| make_det(x, 15.0 - 2.0 * x))
            .collect();
        let res_disjoint = crossmatch_observations(&sim_x_disjoint, &sim_y_disjoint, &obs_disjoint, false);
        assert_eq!(res_disjoint.ks_d, 0.0);
        assert_eq!(res_disjoint.ks_p, 1.0);

        // 2. Partial overlap: sim_x in [0.2, 0.6], obs_x spans [0.05, 1.20].
        // Out-of-range detections would disagree with flat-clamped endpoints if not gated out.
        let sim_x_partial = vec![0.2, 0.3, 0.4, 0.5, 0.6];
        let sim_y_partial: Vec<f64> = sim_x_partial.iter().map(|&x| 15.0 - 2.0 * x).collect();
        let obs_partial: Vec<ObsPoint> = [0.05, 0.10, 0.20, 0.28, 0.36, 0.44, 0.52, 0.60, 0.85, 1.20]
            .iter()
            .map(|&x| make_det(x, 15.0 - 2.0 * x))
            .collect();
        let res_partial = crossmatch_observations(&sim_x_partial, &sim_y_partial, &obs_partial, false);
        assert!(
            res_partial.ks_d < 1e-12,
            "Expected in-domain exact match ks_d ~ 0, got {}",
            res_partial.ks_d
        );
        assert!(
            res_partial.ks_p > 0.99,
            "Expected in-domain exact match ks_p > 0.99, got {}",
            res_partial.ks_p
        );

        // Shifting the simulation curve must still reject on the overlapping subset.
        let sim_y_partial_shifted: Vec<f64> = sim_y_partial.iter().map(|&y| y + 2.0).collect();
        let res_partial_shifted =
            crossmatch_observations(&sim_x_partial, &sim_y_partial_shifted, &obs_partial, false);
        assert!(
            res_partial_shifted.ks_d > 0.9,
            "Expected shifted partial-overlap ks_d > 0.9, got {}",
            res_partial_shifted.ks_d
        );
        assert!(
            res_partial_shifted.ks_p < 0.05,
            "Expected shifted partial-overlap ks_p < 0.05, got {}",
            res_partial_shifted.ks_p
        );

        // 3. Empty domains: empty sim, empty obs, and both empty all return (0.0, 1.0).
        let res_empty_sim = crossmatch_observations(&[], &[], &obs_partial, false);
        assert_eq!(res_empty_sim.ks_d, 0.0);
        assert_eq!(res_empty_sim.ks_p, 1.0);

        let res_empty_obs = crossmatch_observations(&sim_x_partial, &sim_y_partial, &[], false);
        assert_eq!(res_empty_obs.ks_d, 0.0);
        assert_eq!(res_empty_obs.ks_p, 1.0);

        let res_both_empty = crossmatch_observations(&[], &[], &[], false);
        assert_eq!(res_both_empty.ks_d, 0.0);
        assert_eq!(res_both_empty.ks_p, 1.0);
    }

    #[test]
    fn two_sample_ks_preserves_small_magnitude_distributions() {
        let a = [
            1.00e-18, 1.05e-18, 1.10e-18, 1.15e-18, 1.20e-18, 1.25e-18, 1.30e-18, 1.35e-18,
        ];
        let b = [
            2.00e-18, 2.05e-18, 2.10e-18, 2.15e-18, 2.20e-18, 2.25e-18, 2.30e-18, 2.35e-18,
        ];
        let (d, p) = two_sample_ks(&a, &b);
        assert!(
            (d - 1.0).abs() < 1e-12,
            "Expected D = 1.0 for disjoint ~1e-18 vs ~2e-18 samples, got {d}"
        );
        assert!(
            p < 0.01,
            "Expected small p-value for disjoint ~1e-18 vs ~2e-18 samples, got {p}"
        );

        // Identical all-zero samples (sample_scale == 0.0) must still cleanly return (0.0, 1.0).
        let zeros = [0.0, 0.0, 0.0, 0.0];
        let (d_zero, p_zero) = two_sample_ks(&zeros, &zeros);
        assert_eq!(d_zero, 0.0);
        assert_eq!(p_zero, 1.0);
    }

    #[test]
    fn filter_survey_points_never_mixes_fc_or_azimuthal_into_default_radial_queries() {
        let surveys = builtin_obs_surveys();
        for id in ["cos_halos", "cos_dwarfs", "cubs"] {
            let s = surveys.iter().find(|s| s.id == id).unwrap();
            for sub in [None, Some("All"), Some("all")] {
                let pts = filter_survey_points(s, None, sub);
                assert!(!pts.is_empty(), "{id} radial points must be non-empty");
                for p in &pts {
                    let sub_lo = p
                        .sub_sample
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    assert!(
                        sub_lo != "fc" && sub_lo != "azimuthal",
                        "{id} default/All query must exclude '{sub_lo}' point {:?}",
                        p.label
                    );
                    assert!(
                        p.y > 10.0,
                        "{id} radial logN point should be > 10 dex, got {}",
                        p.y
                    );
                }
            }
            let fc_pts = filter_survey_points(s, None, Some("fc"));
            assert!(!fc_pts.is_empty(), "{id} explicit fc query must return points");
            assert!(fc_pts.iter().all(|p| (0.0..=1.0).contains(&p.y)));
        }

        let cubs = surveys.iter().find(|s| s.id == "cubs").unwrap();
        let az_pts = filter_survey_points(cubs, None, Some("azimuthal"));
        assert!(!az_pts.is_empty());
        assert!(az_pts.iter().all(|p| (0.0..=90.0).contains(&p.x)));
    }

    #[test]
    fn cos_halos_sightline_impact_parameters_and_tng_cluster_ncc_coverage_are_consistent() {
        let surveys = builtin_obs_surveys();

        // 1. COS-Halos: every named sightline shares identical (b/R_vir, b_kpc) across all ions
        let cos_halos = surveys.iter().find(|s| s.id == "cos_halos").unwrap();
        let mut sightline_coords: std::collections::HashMap<String, (f64, Option<f64>)> =
            std::collections::HashMap::new();
        for p in filter_survey_points(cos_halos, None, None) {
            if let Some(lbl) = p.label.as_deref() {
                if let Some(&(x0, xalt0)) = sightline_coords.get(lbl) {
                    assert!(
                        (p.x - x0).abs() < 1e-9 && p.x_alt == xalt0,
                        "sightline '{lbl}' has inconsistent impact parameter across ions: ({x0}, {xalt0:?}) vs ({}, {:?})",
                        p.x,
                        p.x_alt
                    );
                } else {
                    sightline_coords.insert(lbl.to_string(), (p.x, p.x_alt));
                }
            }
        }
        assert_eq!(
            sightline_coords.get("J0910+1014").copied(),
            Some((0.15, Some(40.0)))
        );
        // No z > 0.16 COS-Halos sightline should be falsely attributed a COS FUV C IV measurement
        for p in filter_survey_points(cos_halos, Some("CIV"), None) {
            let lbl = p.label.as_deref().unwrap_or("");
            assert!(
                !["J1133+0327", "J1330+2813", "J1419+4207", "J1555+3628"].contains(&lbl),
                "z > 0.16 sightline '{lbl}' cannot have COS FUV C IV"
            );
        }
        assert!(
            cos_halos.citation.contains("Bordoloi et al. 2014")
                && cos_halos.citation.contains("Burchett et al. 2016"),
            "COS-Halos citation must include Bordoloi+14 and Burchett+16 for C IV comparisons"
        );
        assert!(
            cos_halos.bibtex.contains("2014ApJ...796..136B")
                && cos_halos.bibtex.contains("2016ApJ...832..124B"),
            "COS-Halos BibTeX must include Bordoloi+14 and Burchett+16 entries"
        );

        // 2. TNG-Cluster (Lehle+24): every advertised (ion, sub_sample) has both points and a band
        let tng = surveys
            .iter()
            .find(|s| s.id == "tng_cluster_lehle24")
            .unwrap();
        for ion in &tng.ions {
            for sub in &tng.sub_samples {
                let pts = filter_survey_points(tng, Some(ion), Some(sub));
                assert!(
                    !pts.is_empty(),
                    "tng_cluster_lehle24 missing points for ion={ion}, sub_sample={sub}"
                );
                let has_band = tng
                    .bands
                    .iter()
                    .any(|b| b.quantity.eq_ignore_ascii_case(ion) && b.sub_sample.eq_ignore_ascii_case(sub));
                assert!(
                    has_band,
                    "tng_cluster_lehle24 missing envelope band for ion={ion}, sub_sample={sub}"
                );
            }
        }
    }

    #[test]
    fn test_wave102b_obs_benchmarks_golden_parity() {
        // 1. Verify Kolmogorov survival recurrence matches direct exp(-2 k^2 lambda^2) to <= 1e-12
        for &lambda in &[0.02, 0.08, 0.1, 0.25, 0.5, 0.85, 1.25, 2.0, 3.5, 8.0] {
            let got = kolmogorov_survival(lambda);
            let a2 = -2.0 * lambda * lambda;
            let mut sum = 0.0_f64;
            let mut fac = 2.0_f64;
            let mut prev = 0.0_f64;
            for k in 1..=100 {
                let kf = k as f64;
                let term = fac * (a2 * kf * kf).exp();
                sum += term;
                if term.abs() <= 1e-12 * prev.abs() || term.abs() <= 1e-14 {
                    break;
                }
                fac = -fac;
                prev = term;
            }
            let expected = sum.clamp(0.0, 1.0);
            let rel = (got - expected).abs() / expected.abs().max(1e-15);
            assert!(
                rel <= 1e-12,
                "kolmogorov_survival parity mismatch at lambda={lambda}: got={got}, expected={expected}, rel={rel}"
            );
        }

        // 2. Verify single-pass build_sim_curve_and_clean_y + crossmatch on dense unsorted cloud
        let surveys = builtin_obs_surveys();
        let cos_halos = surveys.iter().find(|s| s.id == "cos_halos").unwrap();
        let pts = filter_survey_points(cos_halos, Some("OVI"), None);
        let sim_x: Vec<f64> = (0..120).map(|i| 10.0 + ((i * 37) % 120) as f64 * 1.4).collect();
        let sim_y: Vec<f64> = sim_x
            .iter()
            .map(|&r| 10.0_f64.powf(14.7 - 0.008 * r))
            .collect();
        let res = crossmatch_observations(&sim_x, &sim_y, &pts, true);
        assert!(res.chi2_red.is_finite() && res.chi2_red >= 0.0);
        assert!(res.ks_p.is_finite() && (0.0..=1.0).contains(&res.ks_p));
        assert!(res.n_det > 0);
    }

    #[test]
    fn r8_obs_table_bounds_quotes_nul_and_bibtex_escaping() {
        // NUL byte, unterminated quote, oversized bytes, too many columns, too many rows
        assert!(parse_obs_table("x,y\n1.0,2.0\0\n", "Nul").is_err());
        assert!(parse_obs_table("x,y,label\n1.0,2.0,\"open\n", "BadQuote").is_err());
        let huge = "a".repeat(MAX_OBS_TABLE_BYTES + 1);
        assert!(parse_obs_table(&huge, "Huge").is_err());
        let wide_hdr = (0..=MAX_OBS_TABLE_COLS)
            .map(|i| format!("c{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert!(parse_obs_table(&format!("{wide_hdr}\n1,2\n"), "Wide").is_err());
        let wide_row = vec!["1.0"; MAX_OBS_TABLE_COLS + 1].join(",");
        assert!(parse_obs_table(&format!("x,y\n{wide_row}\n"), "WideRow").is_err());
        let mut many_rows = String::from("x,y\n");
        for i in 0..=MAX_OBS_TABLE_ROWS {
            many_rows.push_str(&format!("{i},1.0\n"));
        }
        assert!(parse_obs_table(&many_rows, "ManyRows").is_err());
        assert!(parse_obs_table("x,y\nNaN,1.0\n", "NanRow").is_err());
        assert!(parse_obs_table("x,y\n1.0,inf\n", "InfRow").is_err());
        assert!(parse_obs_table("x,y,y_err\n1.0,2.0,-0.1\n", "NegErr").is_err());

        // BibTeX injection characters escaped in generated @MISC while raw citation stays intact
        let csv = "# citation: Smith & Jones 100% \\input{x} \"quote\"\nx,y\n0.2,14.5\n";
        let survey = parse_obs_table(csv, "Test} \"Evil\" _1").expect("valid csv");
        assert_eq!(survey.citation, "Smith & Jones 100% \\input{x} \"quote\"");
        assert!(survey.bibtex.contains(r"Test\} ''Evil'' \_1"));
        assert!(survey.bibtex.contains(r"Smith \& Jones 100\% \textbackslash{}input\{x\} ''quote''"));
    }

    #[test]
    fn r8_obs_crossmatch_guards_non_finite_errors_tiny_lambda_and_neg_zero_latex() {
        let sim_x = vec![0.1, 0.5, 1.0];
        let sim_y = vec![14.0, 14.0, 14.0];
        let obs = vec![ObsPoint {
            x: 0.5,
            x_alt: None,
            y: 13.7,
            y_err_lo: f64::NAN,
            y_err_hi: f64::INFINITY,
            limit_flag: ObsLimitFlag::Detection,
            ion: Some("OVI".into()),
            sub_sample: None,
            label: None,
        }];
        let res = crossmatch_observations(&sim_x, &sim_y, &obs, false);
        assert!(res.chi2_total.is_finite() && res.chi2_total > 0.0);

        // Log-mode subnormal y with non-finite and huge finite errors must fall back cleanly instead of producing inf/0
        let sim_lin_y = vec![10.0, 10.0, 10.0];
        let obs_log = vec![
            ObsPoint {
                x: 0.5,
                x_alt: None,
                y: 1e-320,
                y_err_lo: f64::INFINITY,
                y_err_hi: f64::NAN,
                limit_flag: ObsLimitFlag::Detection,
                ion: None,
                sub_sample: None,
                label: None,
            },
            ObsPoint {
                x: 0.5,
                x_alt: None,
                y: 1e-320,
                y_err_lo: 1e308,
                y_err_hi: 1e308,
                limit_flag: ObsLimitFlag::Detection,
                ion: None,
                sub_sample: None,
                label: None,
            },
        ];
        let res_log = crossmatch_observations(&sim_x, &sim_lin_y, &obs_log, true);
        assert!(res_log.chi2_total.is_finite() && res_log.chi2_total > 0.0);

        // Tiny lambda never oscillates to 0
        for &lam in &[1e-6, 1e-4, 1e-3, 0.01, 0.019] {
            assert_eq!(kolmogorov_survival(lam), 1.0);
        }

        // -0.0 median offset formats as +0.00, not +-0.00
        let mut neg_zero = res;
        neg_zero.median_offset = -0.0;
        let row = neg_zero.to_apj_latex();
        assert!(!row.contains("+-0.00"), "unexpected +-0.00 in {row}");
        assert!(row.contains("+0.00"));
    }
}
