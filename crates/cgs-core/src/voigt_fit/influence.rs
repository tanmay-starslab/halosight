//! Fit-level sensitivities of the Voigt fitter ("which cells made this component, and what would
//! change it").
//!
//! 1. [`fit_sensitivity`]: analytic Jacobian `J = dM/dtheta` of the model flux with respect to
//!    `(v, log10 N, b)` of every component, the Gauss-Newton Hessian `J^T W J`, and the full
//!    Hessian `H = J^T W J - sum_i r_i d2M_i/(sigma_i dtheta dtheta)` (the second-derivative term
//!    is a central difference of the analytic `J`).
//! 2. [`fit_influence`]: implicit function theorem. At the optimum `grad chi2/2 = -J^T W r = 0`, so a
//!    change `dy` of the data moves the parameters by `dtheta = H^-1 J^T W^2 dy` (to first order).
//!    A cell edit changes the data through `dtau`, obtained by *subtracting* the cell's
//!    optical-depth profile ([`CellTauEvaluator`]) and adding the edited one, with no ray re-trace
//!    and no re-synthesis. The component count is held fixed; edits for which that is unlikely to
//!    hold are flagged.
//!
//! Model derivatives (u = (v_i - v)/(b (1 + v_i/c)), a = A/b, tau = tau0 H(a, u), tau0 ~ N/b, w = H + iL):
//! `dH/du = -2 (u H - a L)`, `dH/da = 2 (u L + a H) - 2/sqrt(pi)`,
//! `dtau/dv = -tau0 H_u / (b (1 + v_i/c))`, `dtau/dlog10N = ln10 tau`, `dtau/db = -(tau0/b)(H + a H_a + u H_u)`.
//! The flux is `LSF * exp(-tau)`, so `dM = LSF * (-exp(-tau) dtau)`.

use super::*;
use crate::ionization::IonId;
use crate::raycast::RayCellSample;
use crate::voigt::{
    convolve_lsf, faddeeva_w_parts, frequency_offset, line_in_frequency, synthesize_ion_spectrum, CellTauEvaluator, IonSpectrum,
    SynthesisConfig,
};

const LN10: f64 = std::f64::consts::LN_10;
const FRAC_2_SQRT_PI: f64 = std::f64::consts::FRAC_2_SQRT_PI;
/// Relative eigenvalue floor below which a Hessian direction is treated as unconstrained.
const EIG_REL_FLOOR: f64 = 1e-10;

fn default_true() -> bool {
    true
}

// ---------------------------------------------------------------------------------------------
// Jacobian and Hessian
// ---------------------------------------------------------------------------------------------

/// Request for [`fit_sensitivity`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtSensitivityRequest {
    /// Spectra and starting components. With `refit` the fitter runs first (auto-seeded when
    /// `initial_components` is empty) and the sensitivities are taken at its optimum.
    pub fit: VoigtLmRequest,
    /// Run the LM fitter (to a tight stationary point) before evaluating `J` and `H` (default true).
    /// When false they are evaluated at `fit.initial_components` as given.
    #[serde(default = "default_true")]
    pub refit: bool,
    /// Also compute the full Hessian including the residual-curvature term (default true).
    #[serde(default = "default_true")]
    pub full_hessian: bool,
}

/// Jacobian and Hessians of the fit at a set of components.
///
/// Parameter order is `[v_0, log10N_0, b_0, v_1, log10N_1, b_1, ...]` (all components, all three
/// parameters; ties and fixed flags are not applied). Rows are the unmasked pixels of every
/// transition in ascending velocity, in transition order.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FitSensitivity {
    /// `(v [km/s], log10 N [cm^-2], b [km/s])` per component.
    pub components: Vec<[f64; 3]>,
    pub n_data: usize,
    pub n_params: usize,
    pub row_transition: Vec<usize>,
    pub row_pixel: Vec<usize>,
    /// Model flux at the rows.
    pub model: Vec<f64>,
    /// Flux uncertainty at the rows.
    pub sigma: Vec<f64>,
    /// `y - model` at the rows.
    pub residuals: Vec<f64>,
    /// `dM_i/dtheta_p`, row-major `n_data x n_params`, not divided by sigma.
    pub jacobian: Vec<f64>,
    /// `J^T W J`, row-major `n_params x n_params`, W = diag(1/sigma^2).
    pub gauss_newton_hessian: Vec<f64>,
    /// Full Hessian of chi2/2 (Gauss-Newton minus the residual-curvature term); `None` if not requested.
    pub hessian: Option<Vec<f64>>,
    pub chi2: f64,
    /// Smallest and largest eigenvalue of the Hessian that is used for solves (full if present).
    pub hessian_min_eig: f64,
    pub hessian_max_eig: f64,
    /// All eigenvalues above `1e-10` of the largest, i.e. the optimum is a strict local minimum.
    pub hessian_positive_definite: bool,
    pub warnings: Vec<String>,
}

struct ModelEval {
    model: Vec<f64>,
    jac: Vec<f64>,
}

/// Model flux and analytic Jacobian on the unmasked rows.
fn model_and_jacobian(trs: &[ResolvedTransition], comps: &[CompState]) -> ModelEval {
    let p = 3 * comps.len();
    let n_rows: usize = trs.iter().map(|t| t.mask.iter().filter(|&&m| m).count()).sum();
    let mut model = Vec::with_capacity(n_rows);
    let mut jac = vec![0.0_f64; n_rows * p];
    let mut row0 = 0usize;
    for tr in trs {
        let n = tr.vel_kms.len();
        let n_m = tr.vel_model.len();
        let lambda_cm = tr.lambda_rest_a * 1e-8;
        let coeff_tau = SQRT_PI_E2_OVER_MEC * tr.f_osc * lambda_cm;
        let mut tau = vec![0.0_f64; n_m];
        let mut dtau = vec![0.0_f64; p * n_m];
        for (k, c) in comps.iter().enumerate() {
            let b = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
            let inv_b_cms = 1.0 / (b * 1e5);
            let n_col = 10.0_f64.powf(c.log_n.clamp(LOG_N_MIN, LOG_N_MAX));
            let a = tr.gamma_s * lambda_cm * 0.25 / PI * inv_b_cms;
            let tau0 = coeff_tau * n_col * inv_b_cms;
            let (x0, inv_b) = line_in_frequency(c.v, b);
            for i in 0..n_m {
                let u = (tr.offset_model[i] - x0) * inv_b;
                let (h, l) = faddeeva_w_parts(a, u);
                let hu = -2.0 * (u * h - a * l);
                let ha = 2.0 * (u * l + a * h) - FRAC_2_SQRT_PI;
                let t = tau0 * h;
                tau[i] += t;
                dtau[(3 * k) * n_m + i] = -tau0 * hu / (b * (1.0 + tr.vel_model[i] / C_KMS));
                dtau[(3 * k + 1) * n_m + i] = LN10 * t;
                dtau[(3 * k + 2) * n_m + i] = -(tau0 / b) * (h + a * ha + u * hu);
            }
        }
        let flux_pad: Vec<f64> = tau.iter().map(|&t| (-t.min(500.0)).exp()).collect();
        let mut m_out = vec![0.0_f64; n];
        let mut pix = vec![0.0_f64; n_m];
        tr.observe(&flux_pad, 0..n_m, 1.0, &mut pix, &mut m_out);
        let rows: Vec<usize> = (0..n).filter(|&i| tr.mask[i]).collect();
        model.extend(rows.iter().map(|&i| m_out[i]));
        let mut d_pad = vec![0.0_f64; n_m];
        let mut d_out = vec![0.0_f64; n];
        for q in 0..p {
            for i in 0..n_m {
                d_pad[i] = if tau[i] < 500.0 { -flux_pad[i] * dtau[q * n_m + i] } else { 0.0 };
            }
            tr.observe(&d_pad, 0..n_m, 0.0, &mut pix, &mut d_out);
            for (r, &i) in rows.iter().enumerate() {
                jac[(row0 + r) * p + q] = d_out[i];
            }
        }
        row0 += rows.len();
    }
    ModelEval { model, jac }
}

fn comps_from_params(base: &[CompState], theta: &[f64]) -> Vec<CompState> {
    base.iter()
        .enumerate()
        .map(|(k, _)| CompState { v: theta[3 * k], log_n: theta[3 * k + 1], b: theta[3 * k + 2] })
        .collect()
}

/// Symmetric Jacobi eigen-decomposition: returns (eigenvalues, eigenvectors as columns, row-major).
fn sym_eigen(n: usize, a_in: &[f64]) -> (Vec<f64>, Vec<f64>) {
    let mut a = a_in.to_vec();
    let mut v = vec![0.0_f64; n * n];
    for i in 0..n {
        v[i * n + i] = 1.0;
    }
    for _sweep in 0..100 {
        let mut off = 0.0;
        for i in 0..n {
            for j in (i + 1)..n {
                off += a[i * n + j] * a[i * n + j];
            }
        }
        if off < 1e-30 * (1.0 + a.iter().map(|x| x * x).sum::<f64>()) {
            break;
        }
        for p in 0..n {
            for q in (p + 1)..n {
                let apq = a[p * n + q];
                if apq.abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let akp = a[k * n + p];
                    let akq = a[k * n + q];
                    a[k * n + p] = c * akp - s * akq;
                    a[k * n + q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let apk = a[p * n + k];
                    let aqk = a[q * n + k];
                    a[p * n + k] = c * apk - s * aqk;
                    a[q * n + k] = s * apk + c * aqk;
                }
                for k in 0..n {
                    let vkp = v[k * n + p];
                    let vkq = v[k * n + q];
                    v[k * n + p] = c * vkp - s * vkq;
                    v[k * n + q] = s * vkp + c * vkq;
                }
            }
        }
    }
    ((0..n).map(|i| a[i * n + i]).collect(), v)
}

/// Pseudo-inverse solve `H x = rhs`, dropping directions with eigenvalue below `EIG_REL_FLOOR * max`.
struct HessSolver {
    n: usize,
    vals: Vec<f64>,
    vecs: Vec<f64>,
}

impl HessSolver {
    fn new(n: usize, h: &[f64]) -> Self {
        let sym: Vec<f64> =
            (0..n * n).map(|k| 0.5 * (h[k] + h[(k % n) * n + k / n])).collect();
        let (vals, vecs) = sym_eigen(n, &sym);
        Self { n, vals, vecs }
    }
    fn max_eig(&self) -> f64 {
        self.vals.iter().cloned().fold(f64::MIN, f64::max)
    }
    fn min_eig(&self) -> f64 {
        self.vals.iter().cloned().fold(f64::MAX, f64::min)
    }
    fn positive_definite(&self) -> bool {
        self.min_eig() > EIG_REL_FLOOR * self.max_eig().max(1e-300)
    }
    fn solve(&self, rhs: &[f64]) -> Vec<f64> {
        let n = self.n;
        let cut = EIG_REL_FLOOR * self.max_eig().abs().max(1e-300);
        let mut x = vec![0.0_f64; n];
        for j in 0..n {
            if self.vals[j].abs() <= cut {
                continue;
            }
            let proj: f64 = (0..n).map(|i| self.vecs[i * n + j] * rhs[i]).sum::<f64>() / self.vals[j];
            for i in 0..n {
                x[i] += self.vecs[i * n + j] * proj;
            }
        }
        x
    }
}

struct Prepared {
    trs: Vec<ResolvedTransition>,
    row_transition: Vec<usize>,
    row_pixel: Vec<usize>,
    y: Vec<f64>,
    sigma: Vec<f64>,
}

fn prepare(req: &VoigtLmRequest) -> Result<Prepared, String> {
    if req.transitions.is_empty() {
        return Err("At least one transition spectrum is required".into());
    }
    if req.transitions.len() > MAX_VOIGT_FIT_TRANSITIONS {
        return Err(format!("Too many transitions ({})", req.transitions.len()));
    }
    let mut trs = Vec::new();
    for t in &req.transitions {
        trs.push(resolve_transition(
            t,
            req.resolving_power,
            req.lsf,
            req.redshift,
            req.v_fit_min_kms,
            req.v_fit_max_kms,
        )?);
    }
    let (mut row_transition, mut row_pixel, mut y, mut sigma) = (vec![], vec![], vec![], vec![]);
    for (ti, tr) in trs.iter().enumerate() {
        for i in 0..tr.vel_kms.len() {
            if tr.mask[i] {
                row_transition.push(ti);
                row_pixel.push(i);
                y.push(tr.flux[i]);
                sigma.push(tr.flux_err[i]);
            }
        }
    }
    Ok(Prepared { trs, row_transition, row_pixel, y, sigma })
}

fn sensitivity_at(
    pr: &mut Prepared,
    comps: &[CompState],
    full_hessian: bool,
) -> (FitSensitivity, Vec<f64>) {
    let p = 3 * comps.len();
    let nd = pr.y.len();
    // The same sub-pixel grid as the fit that found `comps`.
    let b_min = comps.iter().map(|c| c.b).fold(f64::INFINITY, f64::min).max(B_KMS_MIN);
    for tr in &mut pr.trs {
        tr.resolve_b(b_min);
    }
    let me = model_and_jacobian(&pr.trs, comps);
    let resid: Vec<f64> = (0..nd).map(|i| pr.y[i] - me.model[i]).collect();
    let chi2: f64 = (0..nd).map(|i| (resid[i] / pr.sigma[i]).powi(2)).sum();
    let mut gn = vec![0.0_f64; p * p];
    for i in 0..nd {
        let w2 = 1.0 / (pr.sigma[i] * pr.sigma[i]);
        for a in 0..p {
            let ja = me.jac[i * p + a] * w2;
            for b in a..p {
                gn[a * p + b] += ja * me.jac[i * p + b];
            }
        }
    }
    for a in 0..p {
        for b in 0..a {
            gn[a * p + b] = gn[b * p + a];
        }
    }
    let theta: Vec<f64> = comps.iter().flat_map(|c| [c.v, c.log_n, c.b]).collect();
    let hess = full_hessian.then(|| {
        // S_ab = sum_i (r_i / sigma_i^2) d2M_i/(dtheta_a dtheta_b); d/dtheta_a of the analytic J.
        let mut s = vec![0.0_f64; p * p];
        for a in 0..p {
            let h = match a % 3 {
                0 => 1e-3 * comps[a / 3].b.max(1.0),
                1 => 1e-4,
                _ => 1e-4 * comps[a / 3].b.max(1.0),
            };
            let (mut tp, mut tm) = (theta.clone(), theta.clone());
            tp[a] += h;
            tm[a] -= h;
            let jp = model_and_jacobian(&pr.trs, &comps_from_params(comps, &tp)).jac;
            let jm = model_and_jacobian(&pr.trs, &comps_from_params(comps, &tm)).jac;
            for b in 0..p {
                let mut acc = 0.0;
                for i in 0..nd {
                    acc += resid[i] / (pr.sigma[i] * pr.sigma[i])
                        * (jp[i * p + b] - jm[i * p + b])
                        / (2.0 * h);
                }
                s[a * p + b] = acc;
            }
        }
        (0..p * p)
            .map(|k| gn[k] - 0.5 * (s[k] + s[(k % p) * p + k / p]))
            .collect::<Vec<f64>>()
    });
    let solver = HessSolver::new(p, hess.as_ref().unwrap_or(&gn));
    let mut warnings = Vec::new();
    if !solver.positive_definite() {
        warnings.push(
            "Hessian is not positive definite: the fit is at a saddle, a boundary or has an \
             unconstrained direction; truncated directions carry no predicted response."
                .to_string(),
        );
    }
    let sens = FitSensitivity {
        components: comps.iter().map(|c| [c.v, c.log_n, c.b]).collect(),
        n_data: nd,
        n_params: p,
        row_transition: pr.row_transition.clone(),
        row_pixel: pr.row_pixel.clone(),
        model: me.model,
        sigma: pr.sigma.clone(),
        residuals: resid,
        jacobian: me.jac,
        gauss_newton_hessian: gn,
        hessian: hess,
        chi2,
        hessian_min_eig: solver.min_eig(),
        hessian_max_eig: solver.max_eig(),
        hessian_positive_definite: solver.positive_definite(),
        warnings,
    };
    (sens, theta)
}

/// Run the LM fitter repeatedly, restarting from its own output, until no parameter moves by more
/// than `tol` (the single-call stopping rule is loose: chi2 change < 1e-7 relative).
pub fn fit_voigt_lm_converged(
    req: &VoigtLmRequest,
    max_components: Option<usize>,
    tol: f64,
    max_rounds: usize,
) -> Result<VoigtLmResult, String> {
    let mut r = req.clone();
    let mut res = fit_voigt_lm_with_max_components(&r, max_components)?;
    for _ in 0..max_rounds {
        let old = r.initial_components.clone();
        let next: Vec<VoigtComponentGuess> = res
            .components
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let g = old.get(i);
                VoigtComponentGuess {
                    v_center_kms: c.v_center_kms,
                    log10_n_cm2: c.log10_n_cm2,
                    b_kms: c.b_kms,
                    fixed: g.is_some_and(|g| g.fixed),
                    fix_v: g.is_some_and(|g| g.fix_v),
                    fix_log_n: g.is_some_and(|g| g.fix_log_n),
                    fix_b: g.is_some_and(|g| g.fix_b),
                    tie_v_to: c.tie_v_to,
                    tie_b_to: c.tie_b_to,
                }
            })
            .collect();
        r.initial_components = next;
        let res2 = fit_voigt_lm_with_max_components(&r, max_components)?;
        let moved = res
            .components
            .iter()
            .zip(res2.components.iter())
            .map(|(a, b)| {
                (a.v_center_kms - b.v_center_kms)
                    .abs()
                    .max((a.log10_n_cm2 - b.log10_n_cm2).abs())
                    .max((a.b_kms - b.b_kms).abs())
            })
            .fold(0.0_f64, f64::max);
        let improved = res2.chi2 <= res.chi2;
        if improved {
            res = res2;
        }
        if !improved || moved < tol {
            break;
        }
    }
    Ok(res)
}

fn guesses_to_states(g: &[VoigtComponentGuess]) -> Vec<CompState> {
    g.iter().map(|g| CompState { v: g.v_center_kms, log_n: g.log10_n_cm2, b: g.b_kms }).collect()
}

/// Jacobian and Hessian of the Voigt fit; see [`FitSensitivity`].
pub fn fit_sensitivity(req: &VoigtSensitivityRequest) -> Result<FitSensitivity, String> {
    let mut pr = prepare(&req.fit)?;
    let comps: Vec<CompState> = if req.refit || req.fit.initial_components.is_empty() {
        let res = fit_voigt_lm_converged(&req.fit, None, 1e-9, 8)?;
        res.components
            .iter()
            .map(|c| CompState { v: c.v_center_kms, log_n: c.log10_n_cm2, b: c.b_kms })
            .collect()
    } else {
        guesses_to_states(&req.fit.initial_components)
    };
    Ok(sensitivity_at(&mut pr, &comps, req.full_hessian).0)
}

// ---------------------------------------------------------------------------------------------
// Cell-edit influence
// ---------------------------------------------------------------------------------------------

/// An edit of one ray cell. Defaults leave the cell unchanged.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellEdit {
    /// Index into the request's `samples` (not the snapshot cell id).
    pub sample_index: usize,
    /// Remove the cell from the ray.
    #[serde(default)]
    pub remove: bool,
    /// Multiply the cell temperature. Ion densities are held fixed (the CLOUDY ionisation response
    /// to T is not differentiated), so only the Doppler width changes.
    #[serde(default = "one")]
    pub t_factor: f64,
    /// Multiply the metallicity: the ion density of metal ions scales linearly (H I is unchanged).
    #[serde(default = "one")]
    pub z_factor: f64,
    /// Multiply the hydrogen density with the ionisation fractions held fixed (all ion densities scale).
    #[serde(default = "one")]
    pub nh_factor: f64,
}

fn one() -> f64 {
    1.0
}

impl CellEdit {
    /// The edited copy of `s` for `ion`.
    pub fn apply(&self, s: &RayCellSample) -> RayCellSample {
        let mut e = s.clone();
        if self.remove {
            e.ion_densities = [0.0; crate::ionization::NUM_IONS];
            return e;
        }
        e.temp_k *= self.t_factor;
        e.nh_cm3 *= self.nh_factor;
        e.z_zsun *= self.z_factor;
        for (i, d) in e.ion_densities.iter_mut().enumerate() {
            let scales_z = crate::ionization::ALL_IONS[i].spec().scales_with_z;
            *d *= self.nh_factor * if scales_z { self.z_factor } else { 1.0 };
        }
        e
    }
}

/// Request for [`fit_influence`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InfluenceRequest {
    pub ion: IonId,
    pub samples: Vec<RayCellSample>,
    /// Synthesis settings; the spectrum that is fitted is `synthesize_ion_spectrum(ion, samples, synthesis)`.
    pub synthesis: SynthesisConfig,
    /// Fitted components to explain. Omitted: the auto-seeded LM fit of the spectrum, run to a
    /// tight stationary point.
    #[serde(default)]
    pub components: Option<Vec<VoigtComponentGuess>>,
    pub edits: Vec<CellEdit>,
    /// Greedily add components (chi2 gain > 30 each) up to this many before explaining the fit.
    /// Omitted: the auto-seeded fit as the fitter returns it.
    #[serde(default)]
    pub grow_to: Option<usize>,
    /// Also re-synthesise each edited ray and refit with the component count fixed (the brute-force
    /// answer the prediction approximates; costs one fit per edit).
    #[serde(default)]
    pub verify: bool,
}

/// Change of one component's parameters.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ComponentShift {
    pub d_v_kms: f64,
    pub d_log_n_dex: f64,
    pub d_b_kms: f64,
}

/// Predicted (and optionally refitted) response of the fit to one cell edit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditInfluence {
    pub sample_index: usize,
    pub cell_index: usize,
    /// First-order response, full Hessian (the primary prediction).
    pub predicted: Vec<ComponentShift>,
    /// Same with the exact data change `flux_true (exp(-dtau) - 1)` instead of its linearisation.
    pub predicted_secant: Vec<ComponentShift>,
    /// First-order response with the Gauss-Newton Hessian (drops the residual-curvature term).
    pub predicted_gauss_newton: Vec<ComponentShift>,
    /// Per component: `int |dtau| phi_k dv / int tau_k dv`, phi_k the component's share of the fitted tau.
    pub tau_change_fraction: Vec<f64>,
    /// True when the fixed-component-count, linear-response assumption is likely broken.
    pub unstable: bool,
    /// Why: `hessian_not_positive_definite`, `large_edit`, `parameter_excursion`, `new_component_risk`.
    pub flags: Vec<String>,
    /// Brute-force refit shifts (only with `verify`).
    pub refit: Option<Vec<ComponentShift>>,
    /// With `verify`: an extra component improves chi2 by more than 30, or a parameter is at a bound.
    pub refit_unstable: Option<bool>,
    /// With `verify`: `parameter_at_bound` or `extra_component` when `refit_unstable`.
    pub refit_unstable_reason: Option<String>,
}

/// Response of [`fit_influence`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InfluenceReport {
    pub ion: IonId,
    /// Fitted `(v, log10 N, b)` per component.
    pub components: Vec<[f64; 3]>,
    pub chi2: f64,
    pub n_data: usize,
    pub hessian_positive_definite: bool,
    pub hessian_min_eig: f64,
    pub hessian_max_eig: f64,
    pub edits: Vec<EditInfluence>,
    pub warnings: Vec<String>,
}

/// Apply the LSF exactly as `synthesize_ion_spectrum` does (tabulated COS LSF when it covers the
/// line, else Gaussian at `R`, else none).
fn apply_synthesis_lsf(
    spec: &IonSpectrum,
    cfg: &SynthesisConfig,
    x: &[f64],
) -> Vec<f64> {
    let cfg = cfg.sanitized();
    let n = x.len();
    let dv = (cfg.v_max_kms - cfg.v_min_kms) / ((n - 1) as f64);
    let lambda_obs = spec.lambda_a * (1.0 + cfg.redshift);
    let cos = cfg.lsf.filter(|l| l.table_covers(lambda_obs));
    match (cos, cfg.resolving_power_for(&spec.band)) {
        (Some(l), _) => l.convolve(x, dv, lambda_obs),
        (None, Some(r)) if r > 10.0 => convolve_lsf(x, dv, r),
        _ => x.to_vec(),
    }
}

fn fit_request_for(
    ion: IonId,
    spec: &IonSpectrum,
    cfg: &SynthesisConfig,
    y: &[f64],
    comps: Vec<VoigtComponentGuess>,
) -> VoigtLmRequest {
    let c = cfg.sanitized();
    let s = ion.spec();
    let lambda_obs = spec.lambda_a * (1.0 + c.redshift);
    VoigtLmRequest {
        transitions: vec![TransitionSpectrumInput {
            line_id: None,
            label: Some(spec.label.clone()),
            lambda_rest_a: Some(s.lambda_a),
            f_osc: Some(s.f_osc),
            gamma_s: Some(s.gamma_s),
            vel_kms: spec.velocity_kms.clone(),
            flux: y.to_vec(),
            flux_err: spec.flux_err.clone(),
            resolving_power: c.resolving_power_for(&spec.band),
            lsf: c.lsf.filter(|l| l.table_covers(lambda_obs)),
            redshift: Some(c.redshift),
        }],
        resolving_power: None,
        lsf: None,
        redshift: Some(c.redshift),
        initial_components: comps,
        max_iterations: Some(200),
        v_fit_min_kms: None,
        v_fit_max_kms: None,
        object_name: None,
    }
}

fn shifts(d: &[f64]) -> Vec<ComponentShift> {
    d.chunks(3)
        .map(|c| ComponentShift { d_v_kms: c[0], d_log_n_dex: c[1], d_b_kms: c[2] })
        .collect()
}

fn plain_guess(v: f64, n: f64, b: f64) -> VoigtLmRequestGuess {
    VoigtComponentGuess {
        v_center_kms: v,
        log10_n_cm2: n,
        b_kms: b,
        fixed: false,
        fix_v: false,
        fix_log_n: false,
        fix_b: false,
        tie_v_to: None,
        tie_b_to: None,
    }
}
type VoigtLmRequestGuess = VoigtComponentGuess;

/// Fit with one extra component seeded at the deepest 3-pixel-smoothed residual; `None` when the
/// component limit is reached or the fit fails.
fn trial_extra(req: &VoigtLmRequest, res: &VoigtLmResult) -> Option<VoigtLmResult> {
    if res.components.len() >= MAX_VOIGT_COMPONENTS {
        return None;
    }
    let tr = &res.transitions[0];
    let r = &tr.residuals_sigma;
    let n = r.len();
    let (mut jmin, mut vmin) = (0usize, f64::MAX);
    for j in 1..n.saturating_sub(1) {
        let m = (r[j - 1] + r[j] + r[j + 1]) / 3.0;
        if m < vmin {
            vmin = m;
            jmin = j;
        }
    }
    let mut trial = req.clone();
    trial.initial_components = res
        .components
        .iter()
        .map(|c| plain_guess(c.v_center_kms, c.log10_n_cm2, c.b_kms))
        .chain(std::iter::once(plain_guess(tr.vel_kms[jmin], 13.0, 15.0)))
        .collect();
    fit_voigt_lm_with_max_components(&trial, None).ok()
}

/// Brute-force: refit `y_edit` with the component count fixed, from the unedited optimum.
fn refit_fixed_k(
    ion: IonId,
    spec: &IonSpectrum,
    cfg: &SynthesisConfig,
    y_edit: &[f64],
    comps: &[VoigtComponentGuess],
) -> Result<(Vec<f64>, Option<&'static str>), String> {
    let req = fit_request_for(ion, spec, cfg, y_edit, comps.to_vec());
    let res = fit_voigt_lm_converged(&req, None, 1e-9, 8)?;
    let theta: Vec<f64> =
        res.components.iter().flat_map(|c| [c.v_center_kms, c.log10_n_cm2, c.b_kms]).collect();
    // Edit-induced boundary: a component at a bound after the refit that was not at one before.
    let at = |c: &FittedVoigtComponent| {
        c.log10_n_cm2 < LOG_N_MIN + 0.5 || c.b_kms <= B_KMS_MIN + 1e-3 || c.b_kms >= B_KMS_MAX - 1e-3
    };
    let at_bound = res.components.iter().zip(comps.iter()).any(|(c, g)| {
        at(c)
            && !(g.log10_n_cm2 < LOG_N_MIN + 0.5
                || g.b_kms <= B_KMS_MIN + 1e-3
                || g.b_kms >= B_KMS_MAX - 1e-3)
    });
    // Does one more component help (the edit made the fixed component count untenable)?
    let extra = trial_extra(&req, &res).is_some_and(|t| res.chi2 - t.chi2 > 30.0);
    Ok((theta, if at_bound { Some("parameter_at_bound") } else if extra { Some("extra_component") } else { None }))
}

/// Fitted state of one ray, reusable for many edits ([`fit_influence`] is a loop over [`InfluenceSession::predict`]).
pub struct InfluenceSession {
    ion: IonId,
    samples: Vec<RayCellSample>,
    cfg: SynthesisConfig,
    spec: IonSpectrum,
    pr: Prepared,
    sens: FitSensitivity,
    solver_full: HessSolver,
    solver_gn: HessSolver,
    guesses: Vec<VoigtComponentGuess>,
    comps: Vec<CompState>,
    theta: Vec<f64>,
    comp_tau: Vec<Vec<f64>>,
    tau_sum: Vec<f64>,
    ev: CellTauEvaluator,
    noise: Vec<f64>,
    /// Oversampling factor of the unedited ray when verification re-synthesis must reuse it.
    verify_k: Option<usize>,
}

impl InfluenceSession {
    /// Synthesise the ray's spectrum, fit it (auto-seeded unless `components` is given) to a tight
    /// stationary point and build the Jacobian and Hessians there.
    pub fn new(
        ion: IonId,
        samples: Vec<RayCellSample>,
        synthesis: &SynthesisConfig,
        components: Option<Vec<VoigtComponentGuess>>,
        grow_to: Option<usize>,
    ) -> Result<Self, String> {
        if samples.is_empty() {
            return Err("samples must not be empty".into());
        }
        let cfg = synthesis.sanitized();
        let spec = synthesize_ion_spectrum(ion, &samples, &cfg);
        let n_pix = spec.velocity_kms.len();
        let base_req =
            fit_request_for(ion, &spec, &cfg, &spec.flux_observed, components.unwrap_or_default());
        let mut pr = prepare(&base_req)?;
        let mut fitted = fit_voigt_lm_converged(&base_req, None, 1e-9, 8)?;
        // Optional greedy growth (chi2 gain > 30 per added component, as in a standard VPFIT-style
        // procedure) so the unedited fit is complete and an edit-induced new component is detectable.
        if let Some(kmax) = grow_to {
            while fitted.components.len() < kmax.min(MAX_VOIGT_COMPONENTS) {
                let mut cur = base_req.clone();
                cur.initial_components = fitted
                    .components
                    .iter()
                    .map(|c| plain_guess(c.v_center_kms, c.log10_n_cm2, c.b_kms))
                    .collect();
                match trial_extra(&cur, &fitted) {
                    Some(t) if fitted.chi2 - t.chi2 > 30.0 => {
                        let mut nxt = base_req.clone();
                        nxt.initial_components = t
                            .components
                            .iter()
                            .map(|c| plain_guess(c.v_center_kms, c.log10_n_cm2, c.b_kms))
                            .collect();
                        fitted = fit_voigt_lm_converged(&nxt, None, 1e-9, 8)?;
                    }
                    _ => break,
                }
            }
        }
        let guesses: Vec<VoigtComponentGuess> = fitted
            .components
            .iter()
            .map(|c| VoigtComponentGuess {
                v_center_kms: c.v_center_kms,
                log10_n_cm2: c.log10_n_cm2,
                b_kms: c.b_kms,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            })
            .collect();
        let comps = guesses_to_states(&guesses);
        let p = 3 * comps.len();
        let (sens, theta) = sensitivity_at(&mut pr, &comps, true);
        let solver_full = HessSolver::new(p, sens.hessian.as_deref().unwrap_or(&[]));
        let solver_gn = HessSolver::new(p, &sens.gauss_newton_hessian);
        let tr = &pr.trs[0];
        let lambda_cm = tr.lambda_rest_a * 1e-8;
        let coeff = SQRT_PI_E2_OVER_MEC * tr.f_osc * lambda_cm;
        let comp_tau: Vec<Vec<f64>> = comps
            .iter()
            .map(|c| {
                let b = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
                let inv = 1.0 / (b * 1e5);
                let a = tr.gamma_s * lambda_cm * 0.25 / PI * inv;
                let tau0 = coeff * 10.0_f64.powf(c.log_n) * inv;
                let (x0, inv_b) = line_in_frequency(c.v, b);
                tr.vel_kms.iter().map(|&v| tau0 * faddeeva_w_parts(a, (frequency_offset(v) - x0) * inv_b).0).collect()
            })
            .collect();
        let tau_sum: Vec<f64> =
            (0..n_pix).map(|i| comp_tau.iter().map(|t| t[i]).sum::<f64>()).collect();
        let ev = CellTauEvaluator::new(ion, &samples, &cfg, f64::NEG_INFINITY, f64::INFINITY);
        let noise: Vec<f64> = (0..n_pix).map(|i| spec.flux_observed[i] - spec.flux_lsf[i]).collect();
        Ok(Self {
            ion, samples, cfg, spec, pr, sens, solver_full, solver_gn, guesses, comps, theta,
            comp_tau, tau_sum, ev, noise, verify_k: None,
        })
    }

    /// Make `verify` re-synthesise edited rays with the unedited ray's fine-grid oversampling factor.
    /// A plain re-synthesis recomputes the factor from the narrowest remaining line, so removing that
    /// cell also changes the numerical discretisation of tau (a synthesis artefact, not the edit).
    pub fn set_verify_fixed_oversampling(&mut self, on: bool) {
        self.verify_k = on
            .then(|| crate::voigt::oversample_factor(self.ion, &self.samples, &self.cfg));
    }

    pub fn samples(&self) -> &[RayCellSample] {
        &self.samples
    }

    pub fn spectrum(&self) -> &IonSpectrum {
        &self.spec
    }

    pub fn components(&self) -> &[[f64; 3]] {
        &self.sens.components
    }

    pub fn sensitivity(&self) -> &FitSensitivity {
        &self.sens
    }

    /// Peak optical depth of each fitted component.
    pub fn component_tau_max(&self) -> Vec<f64> {
        self.comp_tau.iter().map(|t| t.iter().cloned().fold(0.0, f64::max)).collect()
    }

    /// Share of each cell's optical depth that falls under each fitted component,
    /// `a_ik = sum_p tau_i(p) phi_k(p) / sum_p tau_i(p)` with `phi_k` the component's fraction of the
    /// fitted tau: the optical-depth-share attribution baseline.
    pub fn tau_share(&mut self, sample_index: usize) -> Vec<f64> {
        let kc = self.comps.len();
        let mut t = vec![0.0_f64; self.ev.pix.len()];
        if !self.ev.eval_cell_into(&self.samples[sample_index], &mut t) {
            return vec![0.0; kc];
        }
        let den: f64 = t.iter().sum();
        (0..kc)
            .map(|k| {
                let num: f64 = t
                    .iter()
                    .enumerate()
                    .map(|(i, &x)| {
                        x * if self.tau_sum[i] > 1e-12 { self.comp_tau[k][i] / self.tau_sum[i] } else { 0.0 }
                    })
                    .sum();
                if den > 0.0 { num / den } else { 0.0 }
            })
            .collect()
    }

    /// Predicted (and with `verify` refitted) response to one edit.
    pub fn predict(&mut self, e: &CellEdit, verify: bool) -> Result<EditInfluence, String> {
        let p = 3 * self.comps.len();
        let kc = self.comps.len();
        let n_pix = self.spec.velocity_kms.len();
        let s = self
            .samples
            .get(e.sample_index)
            .ok_or_else(|| format!("sample_index {} out of range", e.sample_index))?
            .clone();
        let mut t_old = vec![0.0_f64; self.ev.pix.len()];
        let mut t_new = vec![0.0_f64; self.ev.pix.len()];
        if !self.ev.eval_cell_into(&s, &mut t_old) {
            t_old.fill(0.0);
        }
        let edited = e.apply(&s);
        if !self.ev.eval_cell_into(&edited, &mut t_new) {
            t_new.fill(0.0);
        }
        // tau-subtraction: the edit changes tau by (edited - original) cell profile.
        let dtau: Vec<f64> = (0..n_pix).map(|i| t_new[i] - t_old[i]).collect();
        let ft = &self.spec.flux_true;
        let d_lin: Vec<f64> = (0..n_pix).map(|i| -ft[i] * dtau[i]).collect();
        // exp(-dtau) overflows when a saturated cell is removed (dtau ~ -1e8): use the edited tau directly.
        let tau0 = &self.spec.tau;
        let d_sec: Vec<f64> = (0..n_pix)
            .map(|i| {
                if -dtau[i] > 30.0 {
                    (-(tau0[i] + dtau[i]).clamp(0.0, 500.0)).exp() - ft[i]
                } else {
                    ft[i] * ((-dtau[i]).exp() - 1.0)
                }
            })
            .collect();
        let dy_lin = apply_synthesis_lsf(&self.spec, &self.cfg, &d_lin);
        let dy_sec = apply_synthesis_lsf(&self.spec, &self.cfg, &d_sec);
        let rhs = |dy: &[f64]| -> Vec<f64> {
            let mut r = vec![0.0_f64; p];
            for (row, &i) in self.pr.row_pixel.iter().enumerate() {
                let w2 = 1.0 / (self.pr.sigma[row] * self.pr.sigma[row]);
                for q in 0..p {
                    r[q] += self.sens.jacobian[row * p + q] * w2 * dy[i];
                }
            }
            r
        };
        let th_lin = self.solver_full.solve(&rhs(&dy_lin));
        let th_sec = self.solver_full.solve(&rhs(&dy_sec));
        let th_gn = self.solver_gn.solve(&rhs(&dy_lin));

        let frac: Vec<f64> = (0..kc)
            .map(|k| {
                let (mut num, mut den) = (0.0, 0.0);
                for i in 0..n_pix {
                    let phi =
                        if self.tau_sum[i] > 1e-12 { self.comp_tau[k][i] / self.tau_sum[i] } else { 0.0 };
                    num += dtau[i].abs() * phi;
                    den += self.comp_tau[k][i];
                }
                if den > 0.0 { num / den } else { 0.0 }
            })
            .collect();
        let mut flags = Vec::new();
        if !self.solver_full.positive_definite() {
            flags.push("hessian_not_positive_definite".to_string());
        }
        if frac.iter().any(|&f| f > 0.3) {
            flags.push("large_edit".to_string());
        }
        if (0..kc).any(|k| {
            th_lin[3 * k + 1].abs() > 0.5
                || th_lin[3 * k + 2].abs() > 0.5 * self.comps[k].b
                || self.comps[k].b + th_lin[3 * k + 2] < B_KMS_MIN
                || self.comps[k].log_n + th_lin[3 * k + 1] < LOG_N_MIN
        }) {
            flags.push("parameter_excursion".to_string());
        }
        // Residual after the predicted refit: a deep unmodelled dip means a new component would be added.
        let nrow = self.pr.row_pixel.len();
        let resid_after = |r: usize| {
            let ii = self.pr.row_pixel[r];
            let pred: f64 = (0..p).map(|q| self.sens.jacobian[r * p + q] * th_lin[q]).sum();
            (self.sens.residuals[r] + dy_lin[ii] - pred) / self.pr.sigma[r]
        };
        let mut worst = f64::MAX;
        for row in 1..nrow.saturating_sub(1) {
            worst = worst.min((resid_after(row - 1) + resid_after(row) + resid_after(row + 1)) / 3.0);
        }
        if worst < -4.0 {
            flags.push("new_component_risk".to_string());
        }

        let (refit, refit_unstable) = if verify {
            let mut v = self.samples.clone();
            v[e.sample_index] = edited;
            let spec_e = match self.verify_k {
                Some(k) => crate::voigt::synthesize_ion_spectrum_with_k(self.ion, &v, &self.cfg, k),
                None => synthesize_ion_spectrum(self.ion, &v, &self.cfg),
            };
            let y_edit: Vec<f64> = (0..n_pix).map(|i| spec_e.flux_lsf[i] + self.noise[i]).collect();
            let (th, bad) = refit_fixed_k(self.ion, &self.spec, &self.cfg, &y_edit, &self.guesses)?;
            let d: Vec<f64> = (0..p).map(|q| th[q] - self.theta[q]).collect();
            (Some(shifts(&d)), Some(bad))
        } else {
            (None, None)
        };
        let (refit_unstable, refit_unstable_reason) = match refit_unstable {
            Some(r) => (Some(r.is_some()), r.map(String::from)),
            None => (None, None),
        };
        Ok(EditInfluence {
            sample_index: e.sample_index,
            cell_index: s.cell_index,
            predicted: shifts(&th_lin),
            predicted_secant: shifts(&th_sec),
            predicted_gauss_newton: shifts(&th_gn),
            tau_change_fraction: frac,
            unstable: !flags.is_empty(),
            flags,
            refit,
            refit_unstable,
            refit_unstable_reason,
        })
    }

    pub fn report(&self, edits: Vec<EditInfluence>) -> InfluenceReport {
        let mut warnings = self.sens.warnings.clone();
        if self.comps.is_empty() {
            warnings.push("The fit has no components; nothing to explain.".to_string());
        }
        InfluenceReport {
            ion: self.ion,
            components: self.sens.components.clone(),
            chi2: self.sens.chi2,
            n_data: self.sens.n_data,
            hessian_positive_definite: self.sens.hessian_positive_definite,
            hessian_min_eig: self.sens.hessian_min_eig,
            hessian_max_eig: self.sens.hessian_max_eig,
            edits,
            warnings,
        }
    }
}

/// Predict how the fitted components respond to cell edits; see the module documentation.
pub fn fit_influence(req: &InfluenceRequest) -> Result<InfluenceReport, String> {
    let mut s = InfluenceSession::new(
        req.ion,
        req.samples.clone(),
        &req.synthesis,
        req.components.clone(),
        req.grow_to,
    )?;
    let edits = req
        .edits
        .iter()
        .map(|e| s.predict(e, req.verify))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(s.report(edits))
}

/// Gate G1 numbers: tau subtraction vs re-synthesis without the cell.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TauSubtractionResidual {
    /// Max |tau_subtracted - tau_resynthesised| with the oversampling factor of the full ray.
    pub tau_abs_fixed_k: f64,
    /// Same with the factor recomputed from the reduced ray (what a plain re-synthesis does).
    pub tau_abs_free_k: f64,
    /// Peak tau of the full ray; double-precision rounding of a sum of cells is ~1e-16 times this.
    pub tau_max: f64,
    /// Max |exp(-tau_subtracted) - exp(-tau_resynthesised)| (the quantity the fit sees), fixed / free k.
    pub flux_abs_fixed_k: f64,
    pub flux_abs_free_k: f64,
}

/// Gate G1: subtracting one cell's tau profile from the ray's total equals re-synthesising the ray
/// without that cell, for the same oversampling factor (`fixed_k`) and with the factor recomputed.
pub fn tau_subtraction_residual(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
    sample_index: usize,
) -> TauSubtractionResidual {
    let cfg = cfg.sanitized();
    let full = synthesize_ion_spectrum(ion, samples, &cfg);
    let mut ev = CellTauEvaluator::new(ion, samples, &cfg, f64::NEG_INFINITY, f64::INFINITY);
    let mut t = vec![0.0_f64; ev.pix.len()];
    if !ev.eval_cell_into(&samples[sample_index], &mut t) {
        t.fill(0.0);
    }
    let mut rest = samples.to_vec();
    rest.remove(sample_index);
    let k = crate::voigt::oversample_factor(ion, samples, &cfg);
    let fixed = crate::voigt::synthesize_ion_spectrum_with_k(ion, &rest, &cfg, k);
    let free = synthesize_ion_spectrum(ion, &rest, &cfg);
    let sub: Vec<f64> = (0..full.tau.len()).map(|i| full.tau[i] - t[i]).collect();
    let dtau = |a: &IonSpectrum| (0..sub.len()).map(|i| (sub[i] - a.tau[i]).abs()).fold(0.0_f64, f64::max);
    let dflux = |a: &IonSpectrum| {
        (0..sub.len())
            .map(|i| ((-sub[i].clamp(0.0, 500.0)).exp() - (-a.tau[i].min(500.0)).exp()).abs())
            .fold(0.0_f64, f64::max)
    };
    TauSubtractionResidual {
        tau_abs_fixed_k: dtau(&fixed),
        tau_abs_free_k: dtau(&free),
        tau_max: full.tau.iter().cloned().fold(0.0, f64::max),
        flux_abs_fixed_k: dflux(&fixed),
        flux_abs_free_k: dflux(&free),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;

    fn cell(ion: IonId, s: f64, v: f64, t: f64, col_cm2: f64, dl_kpc: f64) -> RayCellSample {
        let mut d = [0.0; NUM_IONS];
        d[ion.index()] = col_cm2 / (dl_kpc * 3.085677581491367e21);
        RayCellSample {
            s_kpc: s,
            dl_kpc,
            v_los_kms: v,
            nh_cm3: 1e-4,
            temp_k: t,
            z_zsun: 0.3,
            cell_index: s as usize,
            ion_densities: d,
        }
    }

    fn ray(ion: IonId) -> Vec<RayCellSample> {
        vec![
            cell(ion, 1.0, -60.0, 2.0e5, 3.0e13, 2.0),
            cell(ion, 2.0, -45.0, 8.0e4, 2.0e14, 1.0),
            cell(ion, 3.0, -35.0, 1.5e5, 4.0e14, 3.0),
            cell(ion, 4.0, 20.0, 3.0e5, 1.0e14, 2.5),
            cell(ion, 5.0, 30.0, 1.0e5, 5.0e14, 1.5),
            cell(ion, 6.0, 120.0, 2.5e5, 2.0e13, 2.0),
        ]
    }

    fn cfg() -> SynthesisConfig {
        SynthesisConfig {
            v_min_kms: -400.0,
            v_max_kms: 400.0,
            num_pixels: 401,
            snr: Some(30.0),
            resolving_power: Some(20_000.0),
            ..Default::default()
        }
    }

    fn fit_req(ion: IonId, comps: &[(f64, f64, f64)]) -> VoigtLmRequest {
        let c = cfg();
        let spec = synthesize_ion_spectrum(ion, &ray(ion), &c);
        let mut req = fit_request_for(ion, &spec, &c, &spec.flux_observed, vec![]);
        req.initial_components = comps
            .iter()
            .map(|&(v, n, b)| VoigtComponentGuess {
                v_center_kms: v,
                log10_n_cm2: n,
                b_kms: b,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            })
            .collect();
        req
    }

    /// J agrees with a central finite difference of the model to < 1e-6 (relative to the column's
    /// largest entry), and the model agrees with the shipped `evaluate_voigt_transition_flux`.
    #[test]
    fn jacobian_matches_finite_difference() {
        let ion = IonId::OVI;
        let comps = [(-45.0, 14.4, 22.0), (25.0, 14.2, 18.0), (-10.0, 13.3, 40.0)];
        let req = fit_req(ion, &comps);
        let pr = prepare(&req).unwrap();
        let st: Vec<CompState> =
            comps.iter().map(|&(v, n, b)| CompState { v, log_n: n, b }).collect();
        let me = model_and_jacobian(&pr.trs, &st);
        let tr = &req.transitions[0];
        let ref_flux = evaluate_voigt_transition_flux_with_lsf_at_z(
            tr.lambda_rest_a.unwrap(),
            tr.f_osc.unwrap(),
            tr.gamma_s.unwrap(),
            &tr.vel_kms,
            &comps,
            tr.resolving_power,
            None,
            0.0,
        );
        for (r, &i) in pr.row_pixel.iter().enumerate() {
            assert!((me.model[r] - ref_flux[i]).abs() < 1e-8, "model pixel {i}");
        }
        let p = 3 * comps.len();
        let theta: Vec<f64> = comps.iter().flat_map(|&(v, n, b)| [v, n, b]).collect();
        let mut worst = 0.0_f64;
        for q in 0..p {
            let h = [1e-3, 1e-4, 1e-3][q % 3];
            let (mut tp, mut tm) = (theta.clone(), theta.clone());
            tp[q] += h;
            tm[q] -= h;
            let mp = model_and_jacobian(&pr.trs, &comps_from_params(&st, &tp)).model;
            let mm = model_and_jacobian(&pr.trs, &comps_from_params(&st, &tm)).model;
            let scale = (0..me.model.len()).map(|r| me.jac[r * p + q].abs()).fold(0.0, f64::max);
            assert!(scale > 1e-6, "column {q} is empty");
            for r in 0..me.model.len() {
                let fd = (mp[r] - mm[r]) / (2.0 * h);
                worst = worst.max((fd - me.jac[r * p + q]).abs() / scale);
            }
        }
        assert!(worst < 1e-6, "max relative J error {worst:e}");
    }

    /// Gauss-Newton and full Hessians are symmetric; at the optimum the full one is PD.
    #[test]
    fn hessian_is_symmetric_and_pd_at_optimum() {
        let ion = IonId::OVI;
        let req = fit_req(ion, &[(-45.0, 14.4, 22.0), (25.0, 14.2, 18.0)]);
        let s = fit_sensitivity(&VoigtSensitivityRequest { fit: req, refit: true, full_hessian: true })
            .unwrap();
        let p = s.n_params;
        let h = s.hessian.as_ref().unwrap();
        for a in 0..p {
            for b in 0..p {
                assert!((h[a * p + b] - h[b * p + a]).abs() <= 1e-6 * h[a * p + a].abs().max(1.0));
            }
        }
        assert!(s.hessian_positive_definite, "min eig {}", s.hessian_min_eig);
    }

    /// Gate G1: removing a cell by tau subtraction equals re-synthesis without it (same fine grid).
    #[test]
    fn tau_subtraction_equals_resynthesis() {
        for ion in [IonId::OVI, IonId::HI, IonId::MgII] {
            let rs = ray(ion);
            for j in 0..rs.len() {
                let g = tau_subtraction_residual(ion, &rs, &cfg(), j);
                assert!(g.flux_abs_fixed_k < 1e-9 && g.tau_abs_fixed_k < 1e-9 * g.tau_max.max(1.0), "{ion:?} cell {j}: {g:?}");
                assert!(g.flux_abs_free_k < 1e-6, "{ion:?} cell {j}: {g:?}");
            }
        }
    }

    /// The implicit-function prediction tracks a brute-force fixed-K refit for a moderate edit.
    #[test]
    fn influence_tracks_refit() {
        let ion = IonId::OVI;
        let rs = ray(ion);
        let edits = vec![
            CellEdit { sample_index: 2, remove: false, t_factor: 1.0, z_factor: 0.8, nh_factor: 1.0 },
            CellEdit { sample_index: 4, remove: false, t_factor: 1.3, z_factor: 1.0, nh_factor: 1.0 },
        ];
        let rep = fit_influence(&InfluenceRequest {
            ion,
            samples: rs,
            synthesis: cfg(),
            components: None,
            edits,
            grow_to: None,
            verify: true,
        })
        .unwrap();
        assert!(!rep.components.is_empty());
        for e in &rep.edits {
            let truth = e.refit.as_ref().unwrap();
            for (k, (pr, tr)) in e.predicted.iter().zip(truth.iter()).enumerate() {
                eprintln!(
                    "edit {} comp {k}: dlogN pred {:+.5} refit {:+.5}; db pred {:+.4} refit {:+.4}; flags {:?} unstable_refit {:?}",
                    e.sample_index, pr.d_log_n_dex, tr.d_log_n_dex, pr.d_b_kms, tr.d_b_kms, e.flags, e.refit_unstable
                );
            }
        }
        // the Z edit of the dominant cell must move logN of the component it feeds, in the right direction
        let z = &rep.edits[0];
        let (kmax, _) = z
            .predicted
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.d_log_n_dex.abs().partial_cmp(&b.1.d_log_n_dex.abs()).unwrap())
            .unwrap();
        let t = z.refit.as_ref().unwrap()[kmax].d_log_n_dex;
        let pr = z.predicted[kmax].d_log_n_dex;
        assert!(pr < 0.0 && t < 0.0, "pred {pr} refit {t}");
        assert!((pr - t).abs() < 0.3 * t.abs(), "pred {pr} refit {t}");
    }

    /// Removing a saturated cell (dtau ~ -1e7) must not overflow the secant prediction.
    #[test]
    fn secant_is_finite_for_saturated_removal() {
        let ion = IonId::HI;
        let mut rs = ray(ion);
        rs.push(cell(ion, 7.0, 0.0, 2.0e4, 3.0e19, 2.0));
        let n = rs.len() - 1;
        let rep = fit_influence(&InfluenceRequest {
            ion,
            samples: rs,
            synthesis: cfg(),
            components: None,
            edits: vec![CellEdit { sample_index: n, remove: true, t_factor: 1.0, z_factor: 1.0, nh_factor: 1.0 }],
            grow_to: None,
            verify: false,
        })
        .unwrap();
        for c in &rep.edits[0].predicted_secant {
            assert!(c.d_log_n_dex.is_finite() && c.d_b_kms.is_finite() && c.d_v_kms.is_finite());
        }
    }
}
