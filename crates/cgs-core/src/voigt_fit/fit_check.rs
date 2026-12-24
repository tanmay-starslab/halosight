//! What the total column of a Voigt fit is worth, judged from the spectra alone.
//!
//! A saturated or unresolved line has no unique column: a narrow line with a large N and a broad one
//! with a small N give the same profile. As observers do, the fit is then reported as a lower limit
//! from the apparent optical depth (Savage & Sembach 1991, ApJ 379, 245), and a weaker line of the
//! same ion decides where there is one. The true gas column is never an input here; the comparison
//! with it ([`GasComparison`]) is separate. Rules and measured rates: `docs/LINE_WIDTHS.md`.

use crate::kinematics::{AOD_CONST, C_KMS};
use crate::line_catalog::{find_line, line_catalog, LineSpec};
use crate::voigt_fit::{
    evaluate_voigt_transition_flux_with_lsf_at_z, lookup_line, TransitionSpectrumInput, MASKED_FLUX_ERR,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

/// Mean flux over one resolution element below which a line counts as saturated (tau_a = 2.3).
const SATURATED_FLUX: f64 = 0.1;
/// The same for a line with no weaker line to test it with (tau_a = 1, where unresolved structure
/// starts to matter).
const UNTESTED_FLUX: f64 = 0.37;
/// A weaker line counts as detected when its equivalent width is this many sigma.
const WEAK_DETECTED_SIGMA: f64 = 5.0;
/// Share of its thin-line equivalent width a weaker line must keep for it to fix the column.
const LINEAR_SHARE: f64 = 0.7;
/// Reduced chi^2 above which a fit does not describe the spectrum.
const POOR_CHI2: f64 = 2.0;
/// Fit and gas column further apart than this [dex] are flagged (a factor of 2).
pub const GAS_DISAGREEMENT_DEX: f64 = 0.3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColumnStatus {
    /// Nothing in the spectra speaks against the fitted column.
    Measured,
    /// Saturated, unresolved or incomplete: quote `log10_n_limit` as a lower limit.
    LowerLimit,
    /// The fitted absorption is not significant.
    NotDetected,
}

impl ColumnStatus {
    /// The name used in JSON, tables and exports.
    pub const fn id(self) -> &'static str {
        match self {
            Self::Measured => "measured",
            Self::LowerLimit => "lower_limit",
            Self::NotDetected => "not_detected",
        }
    }
}

/// Verdict on the summed column of a fit, from the spectra alone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColumnCheck {
    pub status: ColumnStatus,
    /// log10 of the summed component columns [cm^-2].
    pub log10_n_fit: f64,
    /// Lower limit [cm^-2]: the apparent column, two sigma down, of the line or of the weaker line,
    /// whichever is larger. Set with [`ColumnStatus::LowerLimit`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log10_n_limit: Option<f64>,
    /// Weaker line of the same ion the fit was tested against.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weaker_line: Option<String>,
    /// Why the column is not a measurement; empty when it is.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasons: Vec<String>,
}

/// The fit against the column the simulation gas really holds. Only synthetic spectra have one.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GasComparison {
    pub log10_n_gas: f64,
    /// `log10_n_fit - log10_n_gas` [dex].
    pub offset_dex: f64,
    /// `|offset_dex|` is above [`GAS_DISAGREEMENT_DEX`].
    pub disagrees: bool,
}

impl GasComparison {
    /// `None` without a gas column (`log10_n_gas` is 0 when no cell absorbs).
    pub fn new(log10_n_fit: f64, log10_n_gas: f64) -> Option<Self> {
        let offset_dex = log10_n_fit - log10_n_gas;
        (log10_n_gas > 0.0 && offset_dex.is_finite())
            .then_some(Self { log10_n_gas, offset_dex, disagrees: offset_dex.abs() > GAS_DISAGREEMENT_DEX })
    }
}

/// Lines of `ion` weaker than the one at `lambda_a`, weakest first: from the ground level, 0.002 to
/// 0.8 of its strength `f lambda`, and clear of the ion's other lines by 300 km/s.
pub fn weaker_lines(ion: &str, lambda_a: f64, f_osc: f64) -> Vec<&'static LineSpec> {
    let strength = |l: &LineSpec| l.f_osc * l.lambda_a / (f_osc * lambda_a);
    let same: Vec<_> = line_catalog().iter().filter(|l| l.ion() == ion && l.from_ground_level()).collect();
    let mut out: Vec<_> = same
        .iter()
        .copied()
        .filter(|l| !l.multiplet && (0.002..0.8).contains(&strength(l)))
        .filter(|l| {
            same.iter().all(|o| o.id == l.id || (o.lambda_a / l.lambda_a - 1.0).abs() * C_KMS > 300.0)
        })
        .collect();
    out.sort_by(|a, b| strength(a).total_cmp(&strength(b)));
    out
}

/// `t` with the atomic data of its `line_id` where the caller sent none. `None` for an unknown line:
/// without its strength it tests nothing.
fn with_atomic_data(mut t: TransitionSpectrumInput) -> Option<TransitionSpectrumInput> {
    let listed = t.line_id.as_deref().and_then(|id| {
        lookup_line(id)
            .map(|l| (l.lambda_rest_a, l.f_osc, l.gamma_s))
            .or_else(|| find_line(id).map(|l| (l.lambda_a, l.f_osc, l.gamma_s)))
    });
    t.lambda_rest_a = t.lambda_rest_a.or(listed.map(|l| l.0));
    t.f_osc = t.f_osc.or(listed.map(|l| l.1));
    t.gamma_s = t.gamma_s.or(listed.map(|l| l.2));
    (t.lambda_rest_a.is_some() && t.f_osc.is_some()).then_some(t)
}

fn usable(t: &TransitionSpectrumInput) -> Vec<usize> {
    (0..t.vel_kms.len().min(t.flux.len()).min(t.flux_err.len()))
        .filter(|&i| {
            let e = t.flux_err[i];
            t.vel_kms[i].is_finite() && t.flux[i].is_finite() && e > 0.0 && e < 0.5 * MASKED_FLUX_ERR
        })
        .collect()
}

fn pixel_kms(t: &TransitionSpectrumInput) -> f64 {
    let n = t.vel_kms.len();
    if n < 2 { 1.0 } else { ((t.vel_kms[n - 1] - t.vel_kms[0]) / (n - 1) as f64).abs().max(1e-3) }
}

/// FWHM of the instrument profile, at least two pixels [km/s].
fn fwhm_kms(t: &TransitionSpectrumInput) -> f64 {
    t.resolving_power.filter(|r| *r > 10.0).map_or(0.0, |r| C_KMS / r).max(2.0 * pixel_kms(t))
}

/// Equivalent width and apparent column over some of the pixels.
struct Sums {
    /// Equivalent width [km/s] and its photon-noise error.
    ew: f64,
    ew_err: f64,
    /// Apparent column, two sigma down [cm^-2]. Flux below its error counts as the error.
    n_aod: f64,
}

impl Sums {
    fn over(t: &TransitionSpectrumInput, take: impl Fn(usize) -> bool) -> Self {
        let dv = pixel_kms(t);
        let per_tau = AOD_CONST * dv / (t.f_osc.unwrap_or(f64::NAN) * t.lambda_rest_a.unwrap_or(f64::NAN));
        let (mut ew, mut var, mut tau, mut tau_var) = (0.0, 0.0, 0.0, 0.0);
        for i in usable(t).into_iter().filter(|&i| take(i)) {
            let (f, e) = (t.flux[i], t.flux_err[i]);
            ew += 1.0 - f;
            var += e * e;
            let floor = f.max(e);
            // noise raises the mean of -ln F by half its variance
            let var_tau = (e / floor).powi(2);
            tau -= floor.ln() + 0.5 * var_tau;
            tau_var += var_tau;
        }
        Self { ew: ew * dv, ew_err: var.sqrt() * dv, n_aod: (tau - 2.0 * tau_var.sqrt()) * per_tau }
    }
}

/// Lowest mean flux over one resolution element, and its error.
fn core_flux(t: &TransitionSpectrumInput) -> (f64, f64) {
    let px = usable(t);
    let k = ((fwhm_kms(t) / pixel_kms(t)).round() as usize).clamp(1, px.len().max(1));
    px.windows(k)
        .map(|w| {
            let mean = w.iter().map(|&i| t.flux[i]).sum::<f64>() / k as f64;
            (mean, w.iter().map(|&i| t.flux_err[i].powi(2)).sum::<f64>().sqrt() / k as f64)
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .unwrap_or((1.0, 0.0))
}

/// Judge the summed column of `components` (`(v [km/s], log N, b [km/s])`), fitted to `line`, from
/// that line and from `weaker`: lines of the same ion, weakest first. One that contradicts the fit
/// settles it; else the weakest detected one decides whether the column is fixed.
pub fn check_column(
    line: &TransitionSpectrumInput,
    components: &[(f64, f64, f64)],
    weaker: impl IntoIterator<Item = TransitionSpectrumInput>,
) -> ColumnCheck {
    let n_fit: f64 = components.iter().map(|c| 10f64.powf(c.1)).sum();
    let mut out = ColumnCheck {
        status: ColumnStatus::NotDetected,
        log10_n_fit: if n_fit > 0.0 { n_fit.log10() } else { 0.0 },
        log10_n_limit: None,
        weaker_line: None,
        reasons: Vec::new(),
    };
    let px = usable(line);
    let (Some(lambda), Some(f_osc)) = (line.lambda_rest_a, line.f_osc) else { return out };
    if components.is_empty() || px.len() < 5 {
        return out;
    }
    let model_on = |shape: &TransitionSpectrumInput, vel: &[f64]| {
        evaluate_voigt_transition_flux_with_lsf_at_z(
            shape.lambda_rest_a.unwrap_or(lambda),
            shape.f_osc.unwrap_or(f_osc),
            shape.gamma_s.unwrap_or(0.0),
            vel,
            components,
            shape.resolving_power,
            shape.lsf,
            shape.redshift.unwrap_or(0.0),
        )
    };
    let model = model_on(line, &line.vel_kms);
    // The model must beat "no absorption" by the BIC rule of the automatic deblender.
    let gain: f64 = px
        .iter()
        .map(|&i| {
            let e2 = line.flux_err[i].powi(2);
            ((1.0 - line.flux[i]).powi(2) - (model[i] - line.flux[i]).powi(2)) / e2
        })
        .sum();
    if gain < 3.0 * components.len() as f64 * (px.len() as f64).ln() + 6.0 {
        out.reasons.push("The fitted absorption is not significant.".into());
        return out;
    }

    let chi2: f64 = px.iter().map(|&i| ((model[i] - line.flux[i]) / line.flux_err[i]).powi(2)).sum();
    let dof = px.len().saturating_sub(3 * components.len()).max(1) as f64;
    if chi2 > POOR_CHI2 * dof {
        out.reasons.push("The fit does not describe the spectrum.".into());
    }

    let fwhm = fwhm_kms(line);
    let strength = |c: &(f64, f64, f64)| 1.4975e-15 * 10f64.powf(c.1) * f_osc * lambda;
    // Half-width where the damping wing of the whole column has tau = 1, whatever its components. The
    // wing fixes N when it stands well clear of the instrument profile, and weaker lines then add nothing:
    // their cores depend on the b of components hidden in the trough. A blend of saturated lines can look
    // like a damped trough, and then only the shape tells: chi^2 has to be within 3 sigma of the noise.
    let total = strength(&(0.0, out.log10_n_fit, 0.0));
    let wing_kms = (line.gamma_s.unwrap_or(0.0) * lambda * 1e-13 / (4.0 * PI) * total / PI.sqrt()).sqrt();
    let damped = wing_kms > 5.0 * fwhm && chi2 < dof + 3.0 * (2.0 * dof).sqrt();

    let mut reasons = std::mem::take(&mut out.reasons);
    let k = ((fwhm / pixel_kms(line)).round() as usize).clamp(1, px.len());
    let mean = |w: &[usize]| w.iter().map(|&i| line.flux[i]).sum::<f64>() / w.len() as f64;
    if mean(&px[..k]).max(mean(&px[px.len() - k..])) < 0.9 {
        reasons.push("The absorption fills the window, so no continuum is seen.".into());
    }
    let (all, fitted) = (Sums::over(line, |_| true), px.iter().map(|&i| 1.0 - model[i]).sum::<f64>() * pixel_kms(line));
    if all.ew - fitted > (3.0 * all.ew_err).max(0.25 * all.ew) {
        reasons.push("The fit leaves out part of the absorption.".into());
    }

    let own = Sums::over(line, |i| model[i] < 0.99);
    let mut limit = own.n_aod;
    let (mut tested, mut detected, mut confirmed) = (false, false, false);
    for w in weaker.into_iter().take_while(|_| !damped).filter_map(with_atomic_data) {
        // where the fitted line absorbs, on the pixels of this one
        let (span, expect) = (model_on(line, &w.vel_kms), model_on(&w, &w.vel_kms));
        if !usable(&w).iter().any(|&i| span[i] < 0.99) {
            continue; // masked or outside its window: no evidence either way
        }
        let seen = Sums::over(&w, |i| span[i] < 0.99);
        let predicted: f64 =
            usable(&w).into_iter().filter(|&i| span[i] < 0.99).map(|i| 1.0 - expect[i]).sum::<f64>() * pixel_kms(&w);
        // the prediction carries the noise of the fitted line
        let err = seen.ew_err.hypot(own.ew_err * predicted / own.ew.max(own.ew_err));
        let name = w.label.clone().or_else(|| w.line_id.clone()).unwrap_or_else(|| "A weaker line".into());
        tested = true;
        if (seen.ew - predicted).abs() > 3.0 * err {
            reasons.push(if seen.ew > predicted {
                format!("{name} is stronger than this fit predicts: hidden saturation.")
            } else {
                format!("{name} is weaker than this fit predicts: the fitted column is too high.")
            });
            out.weaker_line = Some(w.line_id.clone().unwrap_or(name));
            limit = limit.max(if seen.ew > WEAK_DETECTED_SIGMA * seen.ew_err { seen.n_aod } else { 0.0 });
            confirmed = false;
            break;
        }
        // the weakest line that is detected fixes the column if it is thin; the stronger ones must agree
        if seen.ew > WEAK_DETECTED_SIGMA * seen.ew_err {
            if !detected {
                detected = true;
                let thin = n_fit * w.f_osc.unwrap_or(f_osc) * w.lambda_rest_a.unwrap_or(lambda) / AOD_CONST;
                confirmed = predicted > LINEAR_SHARE * thin;
                out.weaker_line = Some(w.line_id.clone().unwrap_or(name));
            }
            limit = limit.max(seen.n_aod);
        }
    }
    if !confirmed && !damped {
        let (core, core_err) = core_flux(line);
        if core < SATURATED_FLUX.max(3.0 * core_err) {
            reasons.push("The line is saturated.".into());
        } else if !tested && core < UNTESTED_FLUX {
            reasons.push("No weaker line of this ion is there to test for hidden saturation.".into());
        }
        let b_lsf = fwhm / (4.0 * std::f64::consts::LN_2).sqrt();
        if components.iter().any(|c| 10f64.powf(c.1) > 0.2 * n_fit && c.2 < b_lsf && strength(c) > c.2) {
            reasons.push("The line is narrower than the instrument profile.".into());
        }
    }
    out.status = if reasons.is_empty() { ColumnStatus::Measured } else { ColumnStatus::LowerLimit };
    if out.status == ColumnStatus::LowerLimit && limit > 0.0 {
        out.log10_n_limit = Some(limit.log10());
    }
    out.reasons = reasons;
    out
}
