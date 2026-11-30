//! Provenance Capsules & Sub-0.1 ms Automated Sightline Anomaly Flags.
//!
//! Surfaces silent physical approximations (`gas-proxy` starlight, Springel & Hernquist eEOS
//! $10^3\,\mathrm{K}$ cold-phase reconstruction, clamped CLOUDY c17.03 LUT boundaries) and
//! observational anomalies (hidden saturation, multiphase kinematic offsets, high-velocity clouds,
//! poor multi-component Voigt fits) with explicit `Option<f64>` fields and human-readable reasons.

use crate::ionization::{
    IonId, CLOUDY_ION_PROVENANCE, NH_MAX, NH_MIN, REDSHIFT_GRID, T_MAX, T_MIN, Z_MAX, Z_MIN,
};
use crate::kinematics::SpectrumKinematics;
use crate::raycast::RayCellSample;
use crate::snapshot::{GasSnapshot, EEOS_NH_THRESHOLD_CM3, EEOS_TCOLD_K};
use crate::voigt::IonSpectrum;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;

/// Typed scientific provenance capsule attached to `/api/ray/cast` and `/api/spectrum` responses.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvenanceCapsule {
    pub cloudy_table: String,
    /// `"parttype4"` when true stellar particles are present; `"gas-proxy"` otherwise.
    pub stars_source: String,
    /// True if Springel & Hernquist (2003) eEOS cold-phase reconstruction was applied to the snapshot.
    pub eeos_applied: bool,
    /// Fraction of intersected sightline cells subject to eEOS cold-phase reconstruction (`0.0..=1.0`).
    pub eeos_sightline_fraction: f32,
    /// Fraction of intersected sightline cells whose `(z, nH, Z, T)` fell outside CLOUDY c17.03 LUT bounds.
    pub lut_clamped_fraction: f32,
    /// Median `log10(n_H / cm^-3)` along the sightline (`None` if no valid gas cells intersected).
    pub median_log_nh: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_log_nh_reason: Option<String>,
    /// Median `log10(T / K)` along the sightline (`None` if no valid gas cells intersected).
    pub median_log_t: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_log_t_reason: Option<String>,
    /// Integrated hydrogen column density `log10(N_H / cm^-2)` (`None` if zero or empty).
    pub log10_total_nh_cm2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log10_total_nh_reason: Option<String>,
    /// Redshift used for CLOUDY PIE UV background evaluation.
    pub redshift: Option<f64>,
    pub num_cells_intersected: usize,
    pub snapshot_format: String,
}

/// Automated physical & observational sightline anomaly taxonomy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AnomalyKind {
    HiddenSaturation,
    EeosDominated,
    MultiphaseKinematicOffset,
    HighVelocityCloud,
    VoigtPoorFit,
    LutBoundaryClamped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnomalySeverity {
    Info,
    Warning,
    Critical,
}

/// Single automated diagnostic flag produced by [`flag_sightline_anomalies`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnomalyFlag {
    pub kind: AnomalyKind,
    pub severity: AnomalySeverity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metric_value: Option<f64>,
    pub summary: String,
}

/// Combined provenance + anomaly diagnostics payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SightlineDiagnostics {
    pub provenance: ProvenanceCapsule,
    pub anomalies: Vec<AnomalyFlag>,
    /// Sub-millisecond wall-clock diagnostic evaluation time in microseconds.
    pub elapsed_us: f64,
}

fn median_f64(vals: &mut [f64]) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    let mid = vals.len() / 2;
    let cmp = |a: &f64, b: &f64| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, cmp);
    if vals.len() % 2 == 1 {
        Some(hi)
    } else {
        let (_, &mut lo, _) = vals[..mid].select_nth_unstable_by(mid - 1, cmp);
        Some(0.5 * (lo + hi))
    }
}

#[inline]
fn is_low_ion(ion: IonId) -> bool {
    matches!(
        ion,
        IonId::HI | IonId::OI | IonId::MgII | IonId::FeII | IonId::SiII | IonId::CII
    )
}

#[inline]
fn is_high_ion(ion: IonId) -> bool {
    matches!(
        ion,
        IonId::CIV | IonId::NV | IonId::OVI | IonId::NeVIII | IonId::OVII | IonId::OVIII
    )
}

/// Evaluate provenance capsule and all 6 automated sightline anomaly detectors in `< 0.1 ms`.
pub fn flag_sightline_anomalies(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    spectra: &[IonSpectrum],
    kinematics: Option<&[SpectrumKinematics]>,
    redshift_override: Option<f64>,
) -> SightlineDiagnostics {
    let t0 = Instant::now();
    let z_eval = redshift_override.unwrap_or(snapshot.meta.redshift);
    let z_min = REDSHIFT_GRID[0];
    let z_max = REDSHIFT_GRID[REDSHIFT_GRID.len() - 1];
    let z_clamped = z_eval < z_min - 1e-6 || z_eval > z_max + 1e-6;

    let stars_source = if snapshot.stars.as_ref().is_some_and(|s| !s.is_empty()) {
        "parttype4".to_string()
    } else {
        "gas-proxy".to_string()
    };
    let eeos_applied = snapshot.meta.eeos_reconstructed_cells > 0;

    let mut log_nh_vals = Vec::with_capacity(samples.len());
    let mut log_t_vals = Vec::with_capacity(samples.len());
    let mut total_nh_cm2 = 0.0_f64;
    let mut eeos_nh_cm2 = 0.0_f64;
    let mut eeos_cells = 0usize;
    let mut lut_clamped_cells = 0usize;
    let mut max_hvc_cell_v = 0.0_f64;

    for cell in samples {
        let dl_cm = cell.dl_kpc.max(0.0) * KPC_TO_CM;
        let nh = cell.nh_cm3;
        let temp = cell.temp_k;
        let z_met = cell.z_zsun;

        if nh.is_finite() && nh > 0.0 {
            let lnh = nh.log10();
            log_nh_vals.push(lnh);
            let cell_col = nh * dl_cm;
            total_nh_cm2 += cell_col;

            let is_eeos_cell = nh >= (EEOS_NH_THRESHOLD_CM3 as f64)
                || (eeos_applied
                    && temp.is_finite()
                    && temp <= (EEOS_TCOLD_K as f64) + 5.0
                    && nh >= 0.05);
            if is_eeos_cell {
                eeos_cells += 1;
                eeos_nh_cm2 += cell_col;
            }

            if cell_col >= 1e18 && cell.v_los_kms.is_finite() {
                max_hvc_cell_v = max_hvc_cell_v.max(cell.v_los_kms.abs());
            }
        }

        if temp.is_finite() && temp > 0.0 {
            log_t_vals.push(temp.log10());
        }

        let nh_clamped = !nh.is_finite() || nh <= 0.0 || {
            let lnh = nh.log10();
            !(NH_MIN..=NH_MAX).contains(&lnh)
        };
        let t_clamped = !temp.is_finite() || temp <= 0.0 || {
            let lt = temp.log10();
            !(T_MIN..=T_MAX).contains(&lt)
        };
        let zmet_clamped = !z_met.is_finite() || z_met <= 0.0 || {
            let lz = z_met.log10();
            !(Z_MIN..=Z_MAX).contains(&lz)
        };
        if z_clamped || nh_clamped || t_clamped || zmet_clamped {
            lut_clamped_cells += 1;
        }
    }

    let n_cells = samples.len();
    let eeos_sightline_fraction = if n_cells > 0 {
        (eeos_cells as f32) / (n_cells as f32)
    } else {
        snapshot.meta.eeos_cold_fraction as f32
    };
    let lut_clamped_fraction = if n_cells > 0 {
        (lut_clamped_cells as f32) / (n_cells as f32)
    } else if z_clamped {
        1.0
    } else {
        0.0
    };

    let median_log_nh = median_f64(&mut log_nh_vals);
    let median_log_nh_reason = if median_log_nh.is_none() {
        Some("no finite positive n_H cells intersected".to_string())
    } else {
        None
    };

    let median_log_t = median_f64(&mut log_t_vals);
    let median_log_t_reason = if median_log_t.is_none() {
        Some("no finite positive T cells intersected".to_string())
    } else {
        None
    };

    let (log10_total_nh_cm2, log10_total_nh_reason) = if total_nh_cm2 > 0.0 {
        (Some(total_nh_cm2.log10()), None)
    } else {
        (
            None,
            Some("zero integrated hydrogen column along sightline".to_string()),
        )
    };

    let provenance = ProvenanceCapsule {
        cloudy_table: CLOUDY_ION_PROVENANCE.to_string(),
        stars_source,
        eeos_applied,
        eeos_sightline_fraction,
        lut_clamped_fraction,
        median_log_nh,
        median_log_nh_reason,
        median_log_t,
        median_log_t_reason,
        log10_total_nh_cm2,
        log10_total_nh_reason,
        redshift: if z_eval.is_finite() {
            Some(z_eval)
        } else {
            None
        },
        num_cells_intersected: n_cells,
        snapshot_format: format!("{:?}", snapshot.meta.format),
    };

    let mut anomalies: Vec<AnomalyFlag> = Vec::with_capacity(6);

    // 1. EeosDominated: >= 25% of sightline N_H or >= 20% of intersected cells on eEOS cold floor
    let eeos_col_frac = if total_nh_cm2 > 0.0 {
        eeos_nh_cm2 / total_nh_cm2
    } else {
        0.0
    };
    if eeos_col_frac >= 0.25 || eeos_sightline_fraction >= 0.20 {
        let pct = (eeos_col_frac.max(eeos_sightline_fraction as f64) * 100.0).min(100.0);
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::EeosDominated,
            severity: AnomalySeverity::Warning,
            ion: None,
            metric_value: Some(pct),
            summary: format!(
                "eEOS cold-phase override contributes {pct:.0}% of sightline column (T clamped to 10^3 K)"
            ),
        });
    }

    // 2. LutBoundaryClamped: > 5% of sightline cells outside CLOUDY c17.03 LUT grid
    if lut_clamped_fraction > 0.05 {
        let pct = (lut_clamped_fraction as f64) * 100.0;
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::LutBoundaryClamped,
            severity: if lut_clamped_fraction > 0.25 {
                AnomalySeverity::Warning
            } else {
                AnomalySeverity::Info
            },
            ion: None,
            metric_value: Some(pct),
            summary: format!(
                "{pct:.0}% of sightline cells clamped at CLOUDY c17.03 LUT boundary"
            ),
        });
    }

    // 3-6. Per-spectrum anomaly checks
    let mut worst_sat: Option<(String, f64)> = None;
    let mut worst_fit: Option<(String, f64)> = None;
    let mut strongest_hvc: Option<(String, f64)> = None;
    let mut low_v_weighted = 0.0_f64;
    let mut low_w_sum = 0.0_f64;
    let mut high_v_weighted = 0.0_f64;
    let mut high_w_sum = 0.0_f64;

    for (idx, sp) in spectra.iter().enumerate() {
        let kin = kinematics.and_then(|ks| ks.get(idx));

        // 3. HiddenSaturation: deep optical depth (tau_max >= 3) or AOD underestimation >= 0.20 dex
        let tau_max = sp
            .tau
            .iter()
            .copied()
            .filter(|v| v.is_finite())
            .fold(0.0_f64, f64::max);
        let aod_deficit = kin
            .filter(|k| k.log_n_aod.is_finite() && sp.log10_n_cm2.is_finite() && sp.log10_n_cm2 > 0.0)
            .map(|k| sp.log10_n_cm2 - k.log_n_aod)
            .unwrap_or(0.0);
        let kin_sat = kin.is_some_and(|k| k.saturated);
        if tau_max >= 3.0 || (kin_sat && aod_deficit >= 0.20) {
            let score = aod_deficit.max(tau_max * 0.1);
            if worst_sat.as_ref().is_none_or(|(_, s)| score > *s) {
                worst_sat = Some((sp.name.clone(), if aod_deficit >= 0.20 { aod_deficit } else { tau_max }));
            }
        }

        // 4. VoigtPoorFit: reduced chi^2 > 2.5
        if let Some(fit) = &sp.voigt_fit {
            if fit.reduced_chi2.is_finite() && fit.reduced_chi2 > 2.5
                && worst_fit.as_ref().is_none_or(|(_, c)| fit.reduced_chi2 > *c)
            {
                worst_fit = Some((sp.name.clone(), fit.reduced_chi2));
            }
        }

        // 5. HighVelocityCloud & 6. MultiphaseKinematicOffset tracking
        let ew_ma = sp.ew_angstrom * 1000.0;
        let detected = ew_ma >= 10.0 || sp.log10_n_cm2 >= 12.5;
        if detected && sp.v_centroid_kms.is_finite() {
            let abs_v = sp.v_centroid_kms.abs();
            if abs_v >= 100.0
                && strongest_hvc.as_ref().is_none_or(|(_, v)| abs_v > v.abs())
            {
                strongest_hvc = Some((sp.name.clone(), sp.v_centroid_kms));
            }
            let weight = ew_ma.max(1.0);
            if is_low_ion(sp.ion) {
                low_v_weighted += sp.v_centroid_kms * weight;
                low_w_sum += weight;
            } else if is_high_ion(sp.ion) {
                high_v_weighted += sp.v_centroid_kms * weight;
                high_w_sum += weight;
            }
        }
    }

    if let Some((ion_name, metric)) = worst_sat {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HiddenSaturation,
            severity: AnomalySeverity::Warning,
            ion: Some(ion_name.clone()),
            metric_value: Some(metric),
            summary: format!(
                "Hidden line saturation in {ion_name} (AOD column density is a lower limit)"
            ),
        });
    }

    if low_w_sum > 0.0 && high_w_sum > 0.0 {
        let v_low = low_v_weighted / low_w_sum;
        let v_high = high_v_weighted / high_w_sum;
        let offset = (v_high - v_low).abs();
        if offset >= 40.0 {
            anomalies.push(AnomalyFlag {
                kind: AnomalyKind::MultiphaseKinematicOffset,
                severity: AnomalySeverity::Info,
                ion: Some("Low/High".to_string()),
                metric_value: Some(offset),
                summary: format!(
                    "Multiphase velocity offset of {offset:.0} km/s between low and high ions"
                ),
            });
        }
    }

    if let Some((ion_name, v_cen)) = strongest_hvc {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HighVelocityCloud,
            severity: AnomalySeverity::Info,
            ion: Some(ion_name.clone()),
            metric_value: Some(v_cen),
            summary: format!(
                "High-velocity cloud component in {ion_name} at v = {v_cen:+.0} km/s"
            ),
        });
    } else if max_hvc_cell_v >= 150.0 {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HighVelocityCloud,
            severity: AnomalySeverity::Info,
            ion: None,
            metric_value: Some(max_hvc_cell_v),
            summary: format!(
                "High-velocity gas parcel detected along sightline (|v_los| = {max_hvc_cell_v:.0} km/s)"
            ),
        });
    }

    if let Some((ion_name, rchi2)) = worst_fit {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::VoigtPoorFit,
            severity: AnomalySeverity::Warning,
            ion: Some(ion_name.clone()),
            metric_value: Some(rchi2),
            summary: format!(
                "Voigt fit poor in {ion_name} (reduced chi2 = {rchi2:.2})"
            ),
        });
    }

    let elapsed_us = t0.elapsed().as_secs_f64() * 1e6;
    SightlineDiagnostics {
        provenance,
        anomalies,
        elapsed_us,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;
    use crate::voigt::{VoigtComponent, VoigtFitResult};

    fn make_dummy_spectrum(ion: IonId, log_n: f64, ew_a: f64, v_cen: f64, tau_peak: f64, rchi2: Option<f64>) -> IonSpectrum {
        let spec = ion.spec();
        IonSpectrum {
            ion,
            name: spec.name.to_string(),
            label: spec.label.to_string(),
            band: spec.band().to_string(),
            lambda_a: spec.lambda_a,
            velocity_kms: vec![-100.0, 0.0, 100.0],
            tau: vec![0.0, tau_peak, 0.0],
            flux_true: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_lsf: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_observed: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_err: vec![0.03, 0.03, 0.03],
            log10_n_cm2: log_n,
            ew_angstrom: ew_a,
            v_centroid_kms: v_cen,
            dv90_kms: 45.0,
            voigt_fit: rchi2.map(|c| VoigtFitResult {
                components: vec![VoigtComponent {
                    log10_n_cm2: log_n,
                    b_kms: 18.0,
                    v_center_kms: v_cen,
                }],
                model_flux: vec![1.0, (-tau_peak).exp(), 1.0],
                reduced_chi2: c,
            }),
        }
    }

    #[test]
    fn test_all_six_anomaly_flags_and_provenance() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(200, 7);
        snap.apply_eeos_cold_phase();
        snap.stars = None; // verify gas-proxy provenance

        // Craft sightline samples that trigger EeosDominated + LutBoundaryClamped
        let samples = vec![
            RayCellSample {
                s_kpc: 10.0,
                dl_kpc: 2.0,
                v_los_kms: 20.0,
                nh_cm3: 0.25, // >= EEOS threshold
                temp_k: 1000.0,
                z_zsun: 0.5,
                cell_index: 0,
                ion_densities: [0.0; NUM_IONS],
            },
            RayCellSample {
                s_kpc: 20.0,
                dl_kpc: 2.0,
                v_los_kms: -15.0,
                nh_cm3: 1e-9, // below NH_MIN (-7) -> LUT clamped
                temp_k: 1e6,
                z_zsun: 0.2,
                cell_index: 1,
                ion_densities: [0.0; NUM_IONS],
            },
        ];

        // Craft spectra that trigger HiddenSaturation, MultiphaseKinematicOffset, HighVelocityCloud, VoigtPoorFit
        let spectra = vec![
            make_dummy_spectrum(IonId::HI, 16.5, 0.45, -15.0, 12.0, Some(1.1)),
            make_dummy_spectrum(IonId::OVI, 14.4, 0.22, 135.0, 0.8, Some(4.2)),
        ];

        let diag = flag_sightline_anomalies(&snap, &samples, &spectra, None, Some(0.0));
        assert_eq!(diag.provenance.stars_source, "gas-proxy");
        assert!(diag.provenance.median_log_nh.is_some());
        assert!(diag.provenance.median_log_t.is_some());
        assert!(diag.provenance.log10_total_nh_cm2.is_some());
        assert!((diag.provenance.lut_clamped_fraction - 0.5).abs() < 1e-6);

        let kinds: Vec<AnomalyKind> = diag.anomalies.iter().map(|a| a.kind).collect();
        for expected in [
            AnomalyKind::HiddenSaturation,
            AnomalyKind::EeosDominated,
            AnomalyKind::MultiphaseKinematicOffset,
            AnomalyKind::HighVelocityCloud,
            AnomalyKind::VoigtPoorFit,
            AnomalyKind::LutBoundaryClamped,
        ] {
            assert!(
                kinds.contains(&expected),
                "missing expected anomaly {expected:?}; got {kinds:?}"
            );
        }
        // Verify zero middle dots in anomaly summaries
        for a in &diag.anomalies {
            assert!(!a.summary.contains('·') && !a.summary.contains('•'));
        }
    }

    #[test]
    fn test_provenance_explicit_none_reasons_on_empty_ray() {
        let snap = GasSnapshot::generate_synthetic_cgm(100, 11);
        let diag = flag_sightline_anomalies(&snap, &[], &[], None, Some(0.0));
        assert!(diag.provenance.median_log_nh.is_none());
        assert!(diag.provenance.median_log_nh_reason.is_some());
        assert!(diag.provenance.median_log_t.is_none());
        assert!(diag.provenance.median_log_t_reason.is_some());
        assert!(diag.provenance.log10_total_nh_cm2.is_none());
        assert!(diag.provenance.log10_total_nh_reason.is_some());
    }

    #[test]
    fn test_provenance_labels_enzo_distinct_from_athenapp() {
        let mut enzo = GasSnapshot::generate_synthetic_cgm(32, 13);
        enzo.meta.format = crate::snapshot::SimFormat::Enzo;
        let enzo_diag = flag_sightline_anomalies(&enzo, &[], &[], None, Some(0.0));
        assert_eq!(enzo_diag.provenance.snapshot_format, "Enzo");
        assert_ne!(enzo_diag.provenance.snapshot_format, "AthenaPP");
        assert_ne!(enzo_diag.provenance.snapshot_format, "Athena++");

        let mut athena = GasSnapshot::generate_synthetic_cgm(32, 14);
        athena.meta.format = crate::snapshot::SimFormat::AthenaPP;
        let athena_diag = flag_sightline_anomalies(&athena, &[], &[], None, Some(0.0));
        assert_eq!(athena_diag.provenance.snapshot_format, "AthenaPP");
    }
}
