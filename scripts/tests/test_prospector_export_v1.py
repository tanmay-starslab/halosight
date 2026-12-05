"""Import HaloSight's exported run_prospector.py under real Prospector 1.x.

The Rust tests only see the script as text; this builds the model and observations
with prospect itself. Generate the scripts first:

    CGS_PROSPECTOR_SCRIPT_DIR=/tmp/rp cargo test -p cgs-core --lib r3_dump_scripts_for_python_check

Needs astro-prospector<2, 'dynesty<3' and astro-sedpy (python-fsps is not needed: build_sps is not
called; without SPS_HOME the model is built as a ProspectorParams). Skipped when they are missing or CGS_PROSPECTOR_SCRIPT_DIR is unset.
"""

import importlib.util
import inspect
import os
import pathlib
import re

import numpy as np
import pytest

pytest.importorskip("prospect")
pytest.importorskip("sedpy.observate")

DIR = os.environ.get("CGS_PROSPECTOR_SCRIPT_DIR")
pytestmark = pytest.mark.skipif(not DIR, reason="set CGS_PROSPECTOR_SCRIPT_DIR")


def _load(name):
    path = pathlib.Path(DIR) / f"run_prospector_{name}.py"
    spec = importlib.util.spec_from_file_location(f"run_prospector_{name}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not os.environ.get("SPS_HOME"):
        # SpecModel reads FSPS's emission-line table from $SPS_HOME at init; the
        # parameter machinery under test (priors, depends_on) lives in ProspectorParams.
        from prospect.models import ProspectorParams

        mod.SpecModel = ProspectorParams
    return mod, path.read_text()


def _common_checks(model):
    assert np.isfinite(model.prior_product(model.theta))
    model.set_parameters(model.theta)
    p = model.params
    np.testing.assert_allclose(p["dust1"], p["dust_ratio"] * p["dust2"], rtol=1e-12)
    # gas_logz is independent of logzsol, as in the native engine
    gas_logz = float(p["gas_logz"][0])
    theta = model.theta.copy()
    theta[model.theta_index["logzsol"]] = -1.234
    model.set_parameters(theta)
    assert float(model.params["gas_logz"][0]) == pytest.approx(gas_logz)


def test_continuity_script_builds_five_bin_model():
    mod, _ = _load("continuity")
    model = mod.build_model()
    assert model.params["agebins"].shape == (5, 2)
    assert len(model.params["logsfr_ratios"]) == 4
    assert "logmass" in model.free_params
    _common_checks(model)
    model.set_parameters(model.theta)
    masses = model.params["mass"]
    assert masses.shape == (5,)
    assert masses.sum() == pytest.approx(10 ** float(model.params["logmass"][0]), rel=1e-10)

    obs = mod.build_obs()
    assert len(obs["filters"]) == len(obs["maggies"]) == len(obs["phot_mask"])
    neg = obs["maggies"] < 0
    assert neg.any() and obs["phot_mask"][neg].all(), "negative fluxes stay in the fit"


def test_delayed_tau_script_frees_linear_mass():
    mod, _ = _load("delayed_tau")
    model = mod.build_model()
    assert "logmass" not in model.params
    assert "mass" in model.free_params
    _common_checks(model)


@pytest.mark.parametrize("name", ["continuity", "delayed_tau"])
def test_dynesty_kwargs_are_accepted_by_prospector_1x(name):
    from prospect.fitting import fit_model
    from prospect.fitting.nested import run_dynesty_sampler

    _, src = _load(name)
    assert "dynesty" in inspect.signature(fit_model).parameters
    accepted = inspect.signature(run_dynesty_sampler).parameters
    keys = re.findall(r'"(nested_\w+)":', src)
    assert keys and all(k in accepted for k in keys), keys


def test_continuity_uses_fast_step_basis_and_delayed_tau_csp():
    # FastStepBasis feeds agebins/mass to FSPS as a tabular SFH; CSPSpecBasis would
    # treat the 5 bin masses as independent components.
    assert "return FastStepBasis(zcontinuous=1)" in _load("continuity")[1]
    assert "return CSPSpecBasis(zcontinuous=1)" in _load("delayed_tau")[1]


@pytest.mark.parametrize("name", ["continuity", "delayed_tau"])
def test_dynesty_sampler_runs_with_exported_kwargs(name):
    """Run Prospector's own sampler wrapper on a toy 2-D Gaussian with the script's
    nested_* settings (budget shrunk). Prospector 1.4.1 crashes here on dynesty 3."""
    from dynesty.dynamicsampler import stopping_function, weight_function
    from prospect.fitting.nested import run_dynesty_sampler

    mod, src = _load(name)  # executes the script's version guards
    kw = {k: v for k, v in re.findall(r'"(nested_\w+)": ("[^"]*"|[\d.]+)', src)}
    kw = {k: (v.strip('"') if v.startswith('"') else float(v)) for k, v in kw.items()}
    kw.update(nested_nlive_init=50, nested_nlive_batch=50, nested_dlogz_init=0.5, nested_maxcall=3000)
    res = run_dynesty_sampler(
        lambda x: -0.5 * np.sum((x - 0.5) ** 2 / 0.01), lambda u: u, 2,
        verbose=False, print_progress=False,
        stop_function=stopping_function, wt_function=weight_function,
        nested_stop_kwargs={"target_n_effective": 300}, **kw,
    )
    w = np.exp(res.logwt - res.logz[-1])
    np.testing.assert_allclose(np.average(res.samples, axis=0, weights=w), 0.5, atol=0.05)
