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
    resolve_transition, with_scratch, CompState, ResolvedTransition, TauState, evaluate_voigt_transition_flux_with_lsf_at_z, lookup_line, TransitionSpectrumInput, B_KMS_MAX, B_KMS_MIN, LOG_N_MAX, MASKED_FLUX_ERR,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

/// Mean flux over one resolution element below which a line counts as saturated (tau_a = 2.3).
const SATURATED_FLUX: f64 = 0.1;
/// The same for a line with no weaker line to test it with (tau_a = 1, where unresolved structure
/// starts to matter).
const UNTESTED_FLUX: f64 = 0.37;
/// A weaker line counts as detected when its equivalent width is this many sigma.
pub(crate) const WEAK_DETECTED_SIGMA: f64 = 5.0;
/// Share of its thin-line equivalent width a weaker line must keep for it to fix the column.
const LINEAR_SHARE: f64 = 0.7;
/// Reduced chi^2 above which a fit does not describe the spectrum.
const POOR_CHI2: f64 = 2.0;
/// Damping wings settle the column when tau = 1 lies this many instrument FWHM from the line centre.
const DAMPED_FWHM: f64 = 2.5;
/// Fit and gas column further apart than this [dex] are flagged (a factor of 2). A measured column is one
/// the spectra fix to this.
pub const GAS_DISAGREEMENT_DEX: f64 = 0.3;
/// A solution is ruled out when its chi^2 is this much above that of the fit (2 sigma for one parameter).
const RULED_OUT_CHI2: f64 = 4.0;
/// The same for a damped line in the fitted line alone (4 sigma): it is not the best fit there, only a possible one.
const DAMPED_LINE_CHI2: f64 = 16.0;
/// Narrowest line the alternatives may use: the thermal width of gas at this temperature [K].
const NARROWEST_TEMP_K: f64 = 1e4;
/// Instrument profiles wider than this [km/s] (R below 7,500) can hide a comb of separate narrow lines.
const COMB_FWHM_KMS: f64 = 40.0;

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

pub(crate) fn usable(t: &TransitionSpectrumInput) -> Vec<usize> {
    (0..t.vel_kms.len().min(t.flux.len()).min(t.flux_err.len()))
        .filter(|&i| {
            let e = t.flux_err[i];
            t.vel_kms[i].is_finite() && t.flux[i].is_finite() && e > 0.0 && e < 0.5 * MASKED_FLUX_ERR
        })
        .collect()
}

pub(super) fn pixel_kms(t: &TransitionSpectrumInput) -> f64 {
    let n = t.vel_kms.len();
    if n < 2 { 1.0 } else { ((t.vel_kms[n - 1] - t.vel_kms[0]) / (n - 1) as f64).abs().max(1e-3) }
}

/// FWHM of the instrument profile, at least two pixels [km/s].
pub(super) fn fwhm_kms(t: &TransitionSpectrumInput) -> f64 {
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

/// The line of the list at `lambda_a`.
pub(super) fn listed_line(lambda_a: f64) -> Option<&'static LineSpec> {
    line_catalog().iter().find(|l| (l.lambda_a / lambda_a - 1.0).abs() < 1e-5)
}

/// Thermal Doppler parameter [km/s] of the element of a line at [`NARROWEST_TEMP_K`]. A line that is not in the
/// list gets the mass of iron, the narrowest.
fn narrowest_b(lambda_a: f64) -> f64 {
    0.12895 * (NARROWEST_TEMP_K / listed_line(lambda_a).map_or(55.845, |l| l.mass_amu)).sqrt()
}

/// Flux of `components` in the transition of `t` on the velocities `vel`.
fn model_of(t: &TransitionSpectrumInput, vel: &[f64], components: &[(f64, f64, f64)]) -> Vec<f64> {
    evaluate_voigt_transition_flux_with_lsf_at_z(
        t.lambda_rest_a.unwrap_or(f64::NAN),
        t.f_osc.unwrap_or(f64::NAN),
        t.gamma_s.unwrap_or(0.0),
        vel,
        components,
        t.resolving_power,
        t.lsf,
        t.redshift.unwrap_or(0.0),
    )
}

fn chi2_of(t: &TransitionSpectrumInput, model: &[f64]) -> f64 {
    usable(t).into_iter().map(|i| ((model[i] - t.flux[i]) / t.flux_err[i]).powi(2)).sum()
}

/// A line of the ion with every component but one frozen, so that a trial evaluates a single profile.
struct Trial {
    line: ResolvedTransition,
    /// Transmission of the frozen components.
    frozen: Vec<f64>,
    state: TauState,
    model: Vec<f64>,
}

impl Trial {
    /// `None` for a spectrum the fitter would not take either.
    fn new(t: &TransitionSpectrumInput, frozen: &[CompState], narrowest: f64) -> Option<Self> {
        let mut line = resolve_transition(t, None, None, None, None, None).ok()?;
        line.resolve_b(frozen.iter().map(|c| c.b).fold(narrowest, f64::min));
        let n = line.vel_model.len();
        let mut rest = TauState::new(frozen.len(), n);
        rest.evaluate(&line, frozen);
        Some(Self { frozen: rest.flux, state: TauState::new(1, n), model: vec![0.0; line.vel_kms.len()], line })
    }

    fn chi2(&mut self, c: CompState) -> f64 {
        let Self { line, frozen, state, model } = self;
        state.evaluate(line, &[c]);
        state.flux.iter_mut().zip(frozen.iter()).for_each(|(f, rest)| *f *= rest);
        let n = state.flux.len();
        with_scratch(n, |s| line.observe(&state.flux, 0..n, 1.0, &mut s.pix, model));
        (0..model.len())
            .filter(|&i| line.mask[i])
            .map(|i| ((model[i] - line.flux[i]) / line.flux_err[i]).powi(2))
            .sum()
    }
}

/// chi^2 of the spectra `lines` for a trial `(log N, b)` of component `j`, with the others as they are; b no less than `narrowest`.
fn chi2_with(lines: &[TransitionSpectrumInput], components: &[(f64, f64, f64)], j: usize, narrowest: f64) -> impl FnMut(f64, f64) -> f64 {
    let others = components.iter().enumerate().filter(|(i, _)| *i != j);
    let frozen: Vec<_> = others.map(|(_, &(v, log_n, b))| CompState { v, log_n, b }).collect();
    let mut trials: Vec<_> = lines.iter().filter_map(|t| Trial::new(t, &frozen, narrowest)).collect();
    let v = components[j].0;
    move |log_n, b| trials.iter_mut().map(|t| t.chi2(CompState { v, log_n, b })).sum()
}

/// The components that can carry another column: those with a fifth of `total`, and the largest whatever its share.
fn carriers(components: &[(f64, f64, f64)], total: f64) -> impl Iterator<Item = usize> + '_ {
    let least = components.iter().map(|c| 10f64.powf(c.1)).fold(0.0, f64::max).min(0.2 * total);
    (0..components.len()).filter(move |&j| 10f64.powf(components[j].1) >= least)
}

/// Whether the spectra `lines` also allow a summed column `dex` away from the fitted one. One component carries the
/// change, with b free from `b_floor` up.
fn allows_column(lines: &[TransitionSpectrumInput], components: &[(f64, f64, f64)], dex: f64, b_floor: f64) -> bool {
    let total: f64 = components.iter().map(|c| 10f64.powf(c.1)).sum();
    carriers(components, total).any(|j| {
        let (_, log_n, b) = components[j];
        let to = 10f64.powf(log_n) + (10f64.powf(dex) - 1.0) * total;
        if to <= 0.0 {
            return false;
        }
        // more column needs a narrower line, less a broader one
        let (lo, hi) = if dex > 0.0 { (b_floor.min(b), 1.5 * b) } else { (0.7 * b, 5.0 * b) };
        let (lo, hi) = (lo.clamp(B_KMS_MIN, B_KMS_MAX), hi.clamp(B_KMS_MIN, B_KMS_MAX));
        let mut chi2 = chi2_with(lines, components, j, lo.min(b));
        let allowed = chi2(log_n, b) + RULED_OUT_CHI2;
        least_below(lo.ln(), hi.ln(), 6, 4, allowed, |ln_b| chi2(to.log10(), ln_b.exp()))
    })
}

/// Distance from the centre of a line [km/s] at which the damping wings of `strength` = 1.4975e-15 N f lambda have tau = 1.
fn wing_kms(t: &TransitionSpectrumInput, strength: f64) -> f64 {
    (t.gamma_s.unwrap_or(0.0) * t.lambda_rest_a.unwrap_or(0.0) * 1e-13 / (4.0 * PI) * strength / PI.sqrt()).sqrt()
}

/// Whether the spectra also allow one damped line in place of a component, or, at its velocity, of them all. The
/// equivalent width of a narrow line hardly grows with N until damping wings make it, so a broad thin line and a narrow
/// one with 1000 times the column can look the same while every column between them is ruled out. The equivalent width
/// gives the column of the damped line, 2 sqrt(pi) times the distance at which its wings have tau = 1. Columns near it are
/// tried where that distance is over 3 `b_floor` and the column 10 times the fitted one. Such wings do not depend on b,
/// so here b may be that of colder gas.
fn allows_damped(lines: &[TransitionSpectrumInput], components: &[(f64, f64, f64)], b_floor: f64) -> bool {
    let line = &lines[0];
    let per_n = 1.4975e-15 * line.f_osc.unwrap_or(f64::NAN) * line.lambda_rest_a.unwrap_or(f64::NAN);
    let total: f64 = components.iter().map(|c| 10f64.powf(c.1)).sum();
    let chi2 = |lines: &[TransitionSpectrumInput]| chi2_with(lines, components, 0, components[0].2)(components[0].1, components[0].2);
    let (allowed, allowed_line) = (chi2(lines) + RULED_OUT_CHI2, chi2(&lines[..1]) + DAMPED_LINE_CHI2);
    // `of` with component `j` damped, where `alike` is what that component stands for in the fit
    let fits = |of: &[(f64, f64, f64)], j: usize, alike: &[(f64, f64, f64)]| {
        let ew = model_of(line, &line.vel_kms, alike).iter().map(|f| 1.0 - f).sum::<f64>() * pixel_kms(line);
        let log_n = |wing: f64| total.log10() + 2.0 * (wing / wing_kms(line, per_n * total)).log10();
        let from_ew = log_n(ew / (2.0 * PI.sqrt()));
        // the core adds to the equivalent width, and the fit misses part of the wings
        let lo = (from_ew - 0.2).max(log_n(3.0 * b_floor)).max(total.log10() + 1.0);
        let hi = (from_ew + 0.4).min(LOG_N_MAX);
        if lo.is_nan() || lo >= hi {
            return false;
        }
        [(B_KMS_MIN * b_floor).sqrt(), B_KMS_MIN].into_iter().any(|b| {
            let mut one = chi2_with(&lines[..1], of, j, b);
            least_below(lo, hi, 4, 2, allowed_line, |to| one(to, b))
                && {
                    let mut all = chi2_with(lines, of, j, b);
                    least_below(lo, hi, 4, 3, allowed, |to| all(to, b))
                }
        })
    };
    carriers(components, total).any(|j| {
        let own = components[j];
        fits(&[own], 0, components) || (components.len() > 1 && fits(components, j, &[own]))
    })
}

/// Whether `f` falls to `allowed` between `lo` and `hi`: on `steps` equal steps, then around the least of them, halving
/// the step `halvings` times.
fn least_below(lo: f64, hi: f64, steps: usize, halvings: usize, allowed: f64, mut f: impl FnMut(f64) -> f64) -> bool {
    let mut step = (hi - lo) / steps as f64;
    let (mut at, mut least) = (lo, f64::INFINITY);
    let mut try_at = |x: f64, at: &mut f64| {
        let y = f(x);
        if y < least {
            (*at, least) = (x, y);
        }
        y <= allowed
    };
    if (0..=steps).any(|i| try_at(lo + i as f64 * step, &mut at)) {
        return true;
    }
    (0..halvings).any(|_| {
        step *= 0.5;
        let near = [(at - step).max(lo), (at + step).min(hi)];
        near.into_iter().any(|x| try_at(x, &mut at))
    })
}

/// Whether the spectra also allow a comb: narrow lines too close to be told apart, which together absorb what the fit
/// does in `lines[0]` and hold `dex` more column. That line cannot tell them from the fit; the weaker ones, `lines[1..]`,
/// would be deeper than the fit predicts. The depth of the comb is free by 30%, as the noise of `lines[0]` allows.
fn allows_comb(lines: &[TransitionSpectrumInput], components: &[(f64, f64, f64)], dex: f64) -> bool {
    let chi2: f64 = lines.iter().map(|t| chi2_of(t, &model_of(t, &t.vel_kms, components))).sum();
    let line = &lines[0];
    let strength = |t: &TransitionSpectrumInput| t.f_osc.unwrap_or(f64::NAN) * t.lambda_rest_a.unwrap_or(f64::NAN);
    let n_fit: f64 = components.iter().map(|c| 10f64.powf(c.1)).sum();
    let ew = model_of(line, &line.vel_kms, components).iter().map(|f| 1.0 - f).sum::<f64>() * pixel_kms(line);
    // the comb's column over the column of a thin line with this equivalent width
    let excess = 10f64.powf(dex) * n_fit * strength(line) / (AOD_CONST * ew);
    // chi^2 of a line as a quadratic in the scale k of the fitted depth of `line`: a0 - 2 k a1 + k^2 a2
    let sums: Vec<_> = lines
        .iter()
        .map(|t| {
            let fitted = model_of(line, &t.vel_kms, components);
            let (mut a0, mut a1, mut a2) = (0.0, 0.0, 0.0);
            for i in usable(t) {
                let (w, seen, deep) = (t.flux_err[i].powi(-2), 1.0 - t.flux[i], 1.0 - fitted[i]);
                a0 += w * seen * seen;
                a1 += w * seen * deep;
                a2 += w * deep * deep;
            }
            (a0, a1, a2, strength(t) / strength(line))
        })
        .collect();
    (0..41).map(|i| 0.7 + 0.015 * i as f64).filter(|scale| excess > *scale).any(|scale| {
        // optical depth of the narrow lines: tau / (1 - e^-tau) = excess / scale
        let x = excess / scale;
        let mut tau = if x > 1.5 { x } else { 2.0 * (x - 1.0) };
        for _ in 0..40 {
            tau = x * (1.0 - (-tau).exp());
        }
        let comb: f64 = sums
            .iter()
            .map(|&(a0, a1, a2, ratio)| {
                let k = scale * (1.0 - (-ratio * tau).exp()) / (1.0 - (-tau).exp());
                a0 - 2.0 * k * a1 + k * k * a2
            })
            .sum();
        comb - chi2 <= RULED_OUT_CHI2
    })
}

/// What `model`, a fit of `n_comp` components, leaves unexplained in `line`.
fn unexplained(line: &TransitionSpectrumInput, model: &[f64], n_comp: usize) -> Vec<String> {
    let px = usable(line);
    let mut out = Vec::new();
    if chi2_of(line, model) > POOR_CHI2 * px.len().saturating_sub(3 * n_comp).max(1) as f64 {
        out.push("The fit does not describe the spectrum.".into());
    }
    let (all, fitted) = (Sums::over(line, |_| true), px.iter().map(|&i| 1.0 - model[i]).sum::<f64>() * pixel_kms(line));
    if all.ew - fitted > (3.0 * all.ew_err).max(0.25 * all.ew) {
        out.push("The fit leaves out part of the absorption.".into());
    }
    out
}

/// Black over a resolution element, or as good as black for its noise.
fn is_saturated(line: &TransitionSpectrumInput) -> bool {
    let (core, core_err) = core_flux(line);
    core < SATURATED_FLUX.max(3.0 * core_err)
}

/// Whether another fit of `line` may do better: this one misses absorption, and the line is not saturated, where no
/// fit would settle the column.
pub(crate) fn fit_in_doubt(line: &TransitionSpectrumInput, components: &[(f64, f64, f64)]) -> bool {
    let model = model_of(line, &line.vel_kms, components);
    !unexplained(line, &model, components.len()).is_empty() && !is_saturated(line)
}

/// Judge the summed column of `components` (`(v [km/s], log N, b [km/s])`), fitted to `line`, from
/// that line and from `weaker`: lines of the same ion, weakest first. One that contradicts the fit
/// settles it; else the weakest detected one decides whether the column is fixed. What passes is a measurement only
/// if the spectra rule out a column [`GAS_DISAGREEMENT_DEX`] higher or lower.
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
    let model = model_of(line, &line.vel_kms, components);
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

    out.reasons = unexplained(line, &model, components.len());
    let chi2 = chi2_of(line, &model);
    let dof = px.len().saturating_sub(3 * components.len()).max(1) as f64;

    let fwhm = fwhm_kms(line);
    let strength = |c: &(f64, f64, f64)| 1.4975e-15 * 10f64.powf(c.1) * f_osc * lambda;
    // Half-width where the damping wing of the whole column has tau = 1, whatever its components. The
    // wing fixes N when it stands well clear of the instrument profile, and weaker lines then add nothing:
    // their cores depend on the b of components hidden in the trough. A blend of saturated lines can look
    // like a damped trough, and then only the shape tells: chi^2 has to be within 3 sigma of the noise.
    let wing_kms = wing_kms(line, strength(&(0.0, out.log10_n_fit, 0.0)));
    // The trough must also be no wider than its wing makes it, or narrow lines are filling it.
    let deepest = components.iter().max_by(|a, b| a.1.total_cmp(&b.1)).map_or(0.0, |c| c.0);
    let edge = |side: f64| {
        let away = px.iter().map(|&i| (side * (line.vel_kms[i] - deepest), model[i]));
        away.filter(|&(d, f)| d >= 0.0 && f > UNTESTED_FLUX).map(|p| p.0).fold(f64::INFINITY, f64::min)
    };
    let trough = 0.5 * (edge(1.0) + edge(-1.0));
    let damped = wing_kms > DAMPED_FWHM * fwhm && trough < 1.5 * wing_kms && chi2 < dof + 3.0 * (2.0 * dof).sqrt();

    let mut reasons = std::mem::take(&mut out.reasons);
    let k = ((fwhm / pixel_kms(line)).round() as usize).clamp(1, px.len());
    let mean = |w: &[usize]| w.iter().map(|&i| line.flux[i]).sum::<f64>() / w.len() as f64;
    if mean(&px[..k]).max(mean(&px[px.len() - k..])) < 0.9 {
        reasons.push("The absorption fills the window, so no continuum is seen.".into());
    }
    let own = Sums::over(line, |i| model[i] < 0.99);
    let mut limit = own.n_aod;
    let (mut tested, mut detected, mut confirmed) = (false, false, false);
    let mut lines = vec![line.clone()];
    for w in weaker.into_iter().take_while(|_| !damped).filter_map(with_atomic_data) {
        // where the fitted line absorbs, on the pixels of this one
        let (span, expect) = (model_of(line, &w.vel_kms, components), model_of(&w, &w.vel_kms, components));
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
        lines.push(w);
    }
    if !confirmed && !damped {
        if is_saturated(line) {
            reasons.push("The line is saturated.".into());
        } else if !tested && core_flux(line).0 < UNTESTED_FLUX {
            reasons.push("No weaker line of this ion is there to test for hidden saturation.".into());
        }
        let b_lsf = fwhm / (4.0 * std::f64::consts::LN_2).sqrt();
        if carriers(components, n_fit).map(|j| &components[j]).any(|c| c.2 < b_lsf && strength(c) > c.2) {
            reasons.push("The line is narrower than the instrument profile.".into());
        }
    }
    if reasons.is_empty() {
        let fitted = px.iter().map(|&i| 1.0 - model[i]).sum::<f64>() * pixel_kms(line);
        let b_floor = narrowest_b(lambda);
        if allows_column(&lines, components, GAS_DISAGREEMENT_DEX, b_floor) {
            reasons.push("A narrower line with twice the column fits as well.".into());
        } else if allows_column(&lines, components, -GAS_DISAGREEMENT_DEX, b_floor) {
            reasons.push("A broader line with half the column fits as well.".into());
        } else if !damped && allows_damped(&lines, components, b_floor) {
            reasons.push("A damped line with a much larger column fits as well.".into());
        } else if !damped
            && fwhm > COMB_FWHM_KMS
            && fitted > 2.0 * b_floor // the least a line that narrow absorbs when it hides half its column
            && allows_comb(&lines, components, GAS_DISAGREEMENT_DEX)
        {
            reasons.push(if tested {
                "Unresolved: the weaker lines do not rule out narrow saturated lines.".into()
            } else {
                "Unresolved, and no weaker line of this ion is there to test for hidden saturation.".into()
            });
        }
    }
    out.status = if reasons.is_empty() { ColumnStatus::Measured } else { ColumnStatus::LowerLimit };
    if out.status == ColumnStatus::LowerLimit && limit > 0.0 {
        out.log10_n_limit = Some(limit.log10());
    }
    out.reasons = reasons;
    out
}
