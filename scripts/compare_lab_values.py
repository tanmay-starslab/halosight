#!/usr/bin/env python3
"""Compare what a lab window shows after Run with a direct call of the package.

Run with the lab's managed env: ``python compare_lab_values.py LAB``. stdin:
``{"answer": <POST /api/toolkits/LAB/run>, "preview": <the same with prefer_upstream false>}``. stdout:
``{"rows": [[quantity, shown, direct, tolerance]], "unlabelled": [field]}``. ``unlabelled`` lists numbers that
equal the built-in preview's and are not named in ``builtin_quantities``: built-in values posing as the package's.

It shares no code with the ``upstream_*_worker.py`` scripts, so a wrong input there shows up here.
``crates/cgs-server/tests/labs_show_package_values.rs`` runs it for every lab whose Run uses its package.
"""

from __future__ import annotations

import contextlib
import json
import math
import re
import sys
import types
import warnings
from typing import Any, Callable, Iterator

import numpy as np

Row = tuple[str, float, float, float]
G = 4.3009172706e-6  # kpc (km/s)^2 / Msun


def _col(rows: list[dict[str, Any]], key: str) -> Any:
    return np.array([r[key] for r in rows], dtype=float)


# --------------------------------------------------------------------------- labs of `show_package_values`


def galpy_gala(a: dict[str, Any]) -> Iterator[Row]:
    import astropy.units as u
    from galpy import potential as gp
    from galpy.actionAngle import actionAngleStaeckel
    from galpy.orbit import Orbit

    o0, act = a["orbit"][0], a["actions"]
    # The default Milky Way of the window (Hernquist bulge, Miyamoto-Nagai disc, NFW halo)
    m = 1e10 * u.Msun
    pot = [gp.HernquistPotential(2 * 0.5 * m, a=0.6 * u.kpc, ro=8, vo=220), gp.MiyamotoNagaiPotential(6.8 * m, a=3 * u.kpc, b=0.28 * u.kpc, ro=8, vo=220),
           gp.NFWPotential(44.14 * m, a=16 * u.kpc, ro=8, vo=220)]
    axi, t_end = list(pot), a["orbit"][-1]["t_gyr"]
    bar = lambda t: gp.SoftenedNeedleBarPotential(m, a=3.5 * u.kpc, b=1 * u.kpc, c=0.4 * u.kpc, omegab=40 * u.km / u.s / u.kpc, pa=25 * u.deg + (40 * u.km / u.s / u.kpc * t * u.Gyr).to_value("") * u.rad, ro=8, vo=220)  # noqa: E731
    mid = a["rotation_curve"][30]
    if mid["v_bar_kms"] > 0:
        pot.append(bar(0.0))
    r = math.hypot(o0["x_kpc"], o0["y_kpc"])
    vr, vt = ((o0["x_kpc"] * o0["vx_kms"] + o0["y_kpc"] * o0["vy_kms"]) / r, (o0["x_kpc"] * o0["vy_kms"] - o0["y_kpc"] * o0["vx_kms"]) / r)
    orb = Orbit([r / 8, vr / 220, vt / 220, o0["z_kpc"] / 8, o0["vz_kms"] / 220, math.atan2(o0["y_kpc"], o0["x_kpc"])], ro=8, vo=220)
    jr, _, jz = (float(np.ravel(v)[0]) * 8 * 220 for v in actionAngleStaeckel(pot=axi, delta=0.45, c=False)(orb.R(use_physical=False), orb.vR(use_physical=False), orb.vT(use_physical=False), orb.z(use_physical=False), orb.vz(use_physical=False)))
    yield "radial action", act["j_r_kpc_kms"], jr, 0.02
    yield "vertical action", act["j_z_kpc_kms"], jz, 0.03
    yield "energy", act["energy_initial_kms2"], float(orb.E(pot=pot)), 1e-6
    ts = np.linspace(0, a["t_total_gyr"], 4001) * u.Gyr
    orb.integrate(ts, pot, method="dop853_c")
    yield "pericentre", act["r_peri_kpc"], float(orb.rperi()), 2e-3
    yield "apocentre", act["r_apo_kpc"], float(orb.rap()), 2e-3
    yield "final x", a["orbit"][-1]["x_kpc"], float(orb.x(ts[-1])), 0.02
    yield "v_c", math.sqrt(mid["v_total_kms"] ** 2 - mid["v_bar_kms"] ** 2), float(gp.vcirc(axi, mid["r_kpc"] / 8, use_physical=False)) * 220, 1e-6
    yield "v_esc(8 kpc)", a["escape_vel_solar_kms"], math.sqrt(-2 * float(gp.evaluatePotentials(axi, 1.0, 0.0, use_physical=False))) * 220, 1e-6
    if a["stream_particles"]:
        # Every star, followed back, was released near the orbit on screen.
        away = []
        for s in sorted(a["stream_particles"], key=lambda s: s["release_t_gyr"])[:10]:
            r, ago = math.hypot(s["x_kpc"], s["y_kpc"]), t_end - s["release_t_gyr"]
            back = Orbit([r / 8, (s["x_kpc"] * s["vx_kms"] + s["y_kpc"] * s["vy_kms"]) / r / 220, (s["x_kpc"] * s["vy_kms"] - s["y_kpc"] * s["vx_kms"]) / r / 220,
                          s["z_kpc"] / 8, s["vz_kms"] / 220, math.atan2(s["y_kpc"], s["x_kpc"])], ro=8, vo=220)
            back.integrate(np.linspace(0, -ago, 2001) * u.Gyr, [*axi, bar(t_end)] if mid["v_bar_kms"] > 0 else pot, method="dop853_c")
            near = min(a["orbit"], key=lambda o, t=s["release_t_gyr"]: abs(o["t_gyr"] - t))
            away.append(math.dist([float(f(-ago * u.Gyr)) for f in (back.x, back.y, back.z)], [near[c] for c in ("x_kpc", "y_kpc", "z_kpc")]))
        yield "1 + distance of stream stars from the orbit at release", 1 + float(np.median(away)), 1.0, 0.5


def galax(a: dict[str, Any]) -> Iterator[Row]:
    import galax.potential as gp
    import jax
    import unxt as ux

    jax.config.update("jax_enable_x64", True)
    p, i = a["potential"], a["initial"]
    f = math.log(1 + p["halo_c_vir"]) - p["halo_c_vir"] / (1 + p["halo_c_vir"])
    q = ux.Quantity
    parts = [gp.HernquistPotential(m_tot=q(p["bulge_mass_1e10"] * 1e10, "Msun"), r_s=q(p["bulge_a_kpc"], "kpc"), units="galactic"),
             gp.MiyamotoNagaiPotential(m_tot=q(p["disk_mass_1e10"] * 1e10, "Msun"), a=q(p["disk_a_kpc"], "kpc"), b=q(p["disk_b_kpc"], "kpc"), units="galactic"),
             gp.NFWPotential(m=q(p["halo_mvir_1e12"] * 1e12 / f, "Msun"), r_s=q(p["halo_rs_kpc"], "kpc"), units="galactic")]
    t0 = q(0.0, "Gyr")
    phi = lambda x: sum(float(c.potential(q(np.array(x, float), "kpc"), t0).ustrip("km2/s2")) for c in parts)  # noqa: E731
    ke = 0.5 * (i["vx_kms"] ** 2 + i["vy_kms"] ** 2 + i["vz_kms"] ** 2)
    yield "energy at start", a["summary"]["energy_initial_kms2"], phi([i["x_kpc"], i["y_kpc"], i["z_kpc"]]) + ke, 1e-6
    e = a["orbit"][-1]
    yield "energy at end", e["energy_kms2"], phi([e["x_kpc"], e["y_kpc"], e["z_kpc"]]) + 0.5 * (e["vx_kms"] ** 2 + e["vy_kms"] ** 2 + e["vz_kms"] ** 2), 1e-6
    c = a["rotation_curve"][40]
    acc = sum(float(k.acceleration(q(np.array([c["r_kpc"], 0.0, 0.0]), "kpc"), t0).ustrip("km2/(s2 kpc)")[0]) for k in parts)
    yield "v_c", c["v_total_kms"], math.sqrt(-c["r_kpc"] * acc), 1e-6


def halox(a: dict[str, Any]) -> Iterator[Row]:
    import halox.bias
    import halox.hmf
    import halox.lss
    import jax
    import jax_cosmo as jc

    jax.config.update("jax_enable_x64", True)
    r = a["request"]
    z = r["redshift"]
    make = lambda s8: jc.Cosmology(Omega_c=r["omega_m"] - r["omega_b"], Omega_b=r["omega_b"], h=r["h"], sigma8=s8, n_s=r["n_s"], Omega_k=0.0, w0=-1.0, wa=0.0)  # noqa: E731
    cosmo = make(r["sigma8"])
    delta = {"200c": 200.0, "500c": 500.0}.get(r["mdef"]) or halox.lss.overdensity_m_to_c(200.0, z, cosmo)
    p = a["mass_points"][len(a["mass_points"]) // 2]
    m = np.array([10 ** p["log10_mass"]])
    hmf = lambda c: float(np.ravel(halox.hmf.tinker08_mass_function(m, z, c, delta_c=delta))[0])  # noqa: E731
    yield "dn/dlnM Tinker08", p["dn_dlnm_tinker08"], hmf(cosmo), 3e-3
    yield "bias", p["bias_tinker10"], float(np.ravel(halox.bias.tinker10_bias(m, z, cosmo, delta_c=delta))[0]), 3e-3
    yield "sigma(M)", p["sigma_m"], float(np.ravel(halox.lss.sigma_M(m, z, cosmo))[0]), 1e-3
    s = a["summary"]
    yield "growth factor", s["growth_factor_d"], float(np.ravel(jc.background.growth_factor(cosmo, np.array([1 / (1 + z)])))[0]), 1e-6
    yield "Delta_m", s["delta_m_effective"], float(np.ravel(halox.lss.overdensity_c_to_m(delta, z, cosmo))[0]), 1e-6
    if r["hmf_model"] == "tinker08":
        d = 1e-3
        yield "dln n/dsigma8", p["dln_hmf_dsigma8"], (math.log(hmf(make(r["sigma8"] + d))) - math.log(hmf(make(r["sigma8"] - d)))) / (2 * d), 0.01
    k = a["power_spectrum"][30]
    yield "P(k)", k["pk_z"], float(np.ravel(jc.power.linear_matter_power(cosmo, np.array([k["k_h_mpc"]]), 1 / (1 + z)))[0]), 1e-3


def rockstar(a: dict[str, Any]) -> Iterator[Row]:
    import pynbody

    # The window's particle table holds every particle's distance to the host; one mass per particle.
    h, p = a["host_halo"], a["particles"]
    r = _col(p, "r_kpc")
    m = h["m_vir_msun"] / np.count_nonzero(r < h["r_vir_kpc"])
    s = pynbody.new(dm=len(r))
    s["pos"] = np.column_stack([r, 0 * r, 0 * r])
    s["mass"] = np.full(len(r), m)
    s["pos"].units, s["mass"].units = "kpc", "Msol"
    q = a["params"]
    s.properties.update(omegaM0=q["omega_m"], omegaL0=q["omega_l"], h=q["h0"], a=1 / (1 + q["redshift"]), z=q["redshift"])
    for name, delta in (("vir", a["delta_vir"]), ("200c", 200.0), ("500c", 500.0)):
        yield f"R_{name}", h[f"r_{name}_kpc"], float(pynbody.analysis.halo.virial_radius(s, cen=[0, 0, 0], overden=delta, rho_def="critical")), 0.01
    for name, delta in (("vir", a["delta_vir"]), ("200c", 200.0), ("500c", 500.0)):
        mass = h["m_vir_msun"] if name == "vir" else h[f"m_{name}_msun"]
        yield f"R_{name} from its mass", h[f"r_{name}_kpc"], (3 * mass / (4 * math.pi * delta * a["rho_crit_msun_kpc3"])) ** (1 / 3), 0.02
    yield "V_max", h["v_max_kms"], math.sqrt(G * m * np.count_nonzero(r <= h["r_max_kpc"]) / h["r_max_kpc"]), 0.02


def pynbody_tangos(a: dict[str, Any]) -> Iterator[Row]:
    import pynbody

    # The default galaxy of the window drawn again with other random numbers: disc of scale length 3.4 kpc, bulge B/T = 0.22
    rng = np.random.default_rng(7)
    n, rd, ab, bt = 200_000, 3.4, 0.9, 0.22
    k = int(n * bt)
    rad, ph = rng.gamma(2.0, rd, n - k), rng.uniform(0, 2 * math.pi, n - k)
    u = np.sqrt(rng.uniform(0, 0.99, k))
    v = rng.normal(size=(k, 3))
    pos = np.vstack([np.column_stack([rad * np.cos(ph), rad * np.sin(ph), 0.1 * rd * np.arctanh(rng.uniform(-0.9999, 0.9999, n - k))]),
                     (ab * u / (1 - u))[:, None] * v / np.linalg.norm(v, axis=1)[:, None]])
    s = pynbody.new(star=n)
    s["pos"], s["mass"] = pos, np.full(n, 10**10.74 / n)
    s["pos"].units, s["mass"].units = "kpc", "Msol"
    ball = s.star[pynbody.filt.Sphere("10 kpc")]
    ax = np.sort(np.ravel(np.asarray(pynbody.analysis.halo.shape(ball, nbins=1, rmin=0.0, rmax=10.0, ndim=3)[1], float)))[::-1]
    yield "c/a of the stars", a["alignment"]["axis_ratio_ca"], ax[2] / ax[0], 0.03
    yield "b/a of the stars", a["alignment"]["axis_ratio_ba"], ax[1] / ax[0], 0.02
    yield "half-mass radius", a["r_half_star_kpc"], float(np.median(np.asarray(s["r"]))), 0.02
    p = a["radial_profile"][25]
    prof = pynbody.analysis.profile.Profile(s, ndim=2, bins=p["r_kpc"] * np.array([0.94, 1.06, 1.2]))
    yield "stellar surface density", p["sigma_star_msun_kpc2"], float(prof["density"].in_units("Msol kpc**-2")[0]), 0.05


def trident_yt(a: dict[str, Any]) -> Iterator[Row]:
    import trident
    from scipy.special import wofz

    r, s, c = a["ray_samples"], a["spectrum"], 299792.458
    n = 10 ** _col(r, "log_n_primary_ion_cm3") * _col(r, "dl_kpc") * 3.0856775814913673e21
    yield "log N", a["ion_summaries"][0]["log_n_cm2"], math.log10(float(n.sum())), 1e-4
    if s["primary_ion"] != "H I":
        return
    line = trident.LineDatabase("lines.txt").parse_subset(["H I 1216"])[0]  # Trident's own atomic data
    lam0, vel = float(line.wavelength), np.array(s["velocity_kms"])
    tau = np.zeros(len(vel))
    for ni, vi, ti in zip(n, _col(r, "v_los_kms"), 10 ** _col(r, "log_t_k")):
        b = math.sqrt(2 * 1.380649e-16 * ti / 1.67353e-24) / 1e5
        damping = (1 + a["redshift"]) * float(line.gamma) * lam0 * 1e-13 / (4 * math.pi * b)  # Trident takes it at the observed wavelength
        tau += 1.4974e-15 * ni * float(line.f_value) * lam0 / b * wofz((vel - vi) / b + 1j * damping).real
    ew = float((1 - np.exp(-tau)).sum() * (vel[1] - vel[0]) / c * lam0 * 1000)
    yield "H I equivalent width", a["ion_summaries"][0]["ew_rest_ma"], ew, 0.01
    # Near zero, so 100 km/s is added: the tolerance is 0.3 km/s, a pixel is 2.5.
    yield "H I velocity centre + 100", a["ion_summaries"][0]["v_cen_kms"] + 100, float((tau * vel).sum() / tau.sum()) + 100, 3e-3


def voigtfit(a: dict[str, Any]) -> Iterator[Row]:
    from VoigtFit.funcs.voigt import Voigt

    for line in a["lines"]:
        if line["used_cos_lsf"]:
            continue
        v = np.array(line["vel_kms"])
        fine = np.linspace(v[0] - 60, v[-1] + 60, 4 * len(v))
        lam = line["lambda_rest_a"] * (1 + a["z_sys"]) * (1 + fine / 299792.458)
        tau = sum(Voigt(lam, line["lambda_rest_a"], line["f_osc"], 10 ** i["log_n"], i["b_total_kms"] * 1e5, line["gamma_s"], z=c["z_comp"])
                  for c in a["components"] for i in c["ions"] if i["ion"] == line["ion"])
        sigma = 299792.458 / a["resolving_power"] / 2.35482
        x = np.arange(-5 * sigma, 5 * sigma, fine[1] - fine[0])
        k = np.exp(-0.5 * (x / sigma) ** 2)
        model = np.interp(v, fine, np.convolve(np.exp(-tau), k / k.sum(), "same"))
        yield f"model EW {line['line_tag']}", line["ew_rest_ma"], float((1 - model).clip(0).sum() * (v[1] - v[0]) / 299792.458 * line["lambda_rest_a"] * 1000), 0.01
    chi2 = sum(float((((np.array(x["obs_flux"]) - np.array(x["model_flux"])) / np.array(x["err_flux"])) ** 2).sum()) for x in a["lines"])
    yield "chi2 of the shown curves", a["summary"]["chi2"], chi2, 0.02


def bagpipes(a: dict[str, Any]) -> Iterator[Row]:
    with contextlib.redirect_stdout(sys.stderr):
        import bagpipes as pipes

        q = a["request"]
        sfh = {"massformed": q["log10_mass_formed"], "metallicity": q["metallicity_zsun"], "tau": q["tau_gyr"]}
        sfh.update({"age": q["age_gyr"]} if "delayed" in q["sfh_kind"] else {"alpha": q["alpha"], "beta": q["beta"]})
        dust = {"type": "Calzetti", "Av": q["av_mag"], "eta": q["dust_eta"]} if q["dust_law"] == "calzetti" else {
            "type": "Salim", "Av": q["av_mag"], "eta": q["dust_eta"], "delta": q["salim_delta"], "B": q["salim_bump"]}
        comp = {"redshift": q["redshift"], ("delayed" if "delayed" in q["sfh_kind"] else "dblplaw"): sfh, "dust": dust, "veldisp": q["velocity_dispersion_kms"]}
        if q["include_nebular"]:
            comp["nebular"] = {"logU": q["log_u"]}
        m = pipes.model_galaxy(comp, spec_wavs=np.arange(5000.0, 60000.0, 20.0))
        index = pipes.model_galaxy(comp, index_list=[
            {"name": "hd", "type": "EW", "continuum": [[4041.6, 4079.75], [4128.5, 4161.0]], "feature": [4083.5, 4122.25]}])
    lam = m.spectrum[:, 0]
    ujy = m.spectrum[:, 1] * lam**2 / 2.99792458e18 * 1e29
    for band in ("J", "Ks", "F356W"):
        p = next(p for p in a["photometry"] if p["band"] == band)
        k = np.abs(lam - p["lambda_eff_um"] * 1e4) < 0.5 * p["bandwidth_um"] * 1e4
        # photon-weighted top hat, in f_nu
        flux = float((ujy[k] / lam[k]).sum() / (1 / lam[k]).sum())
        yield f"{band} (AB mag)", p["ab_mag_model"], 23.9 - 2.5 * math.log10(flux), 0.002
    yield "log M*", a["summary"]["log10_mstar_msun"], float(m.sfh.stellar_mass), 1e-4
    yield "H-delta index", a["summary"]["hdelta_a_angstrom"], float(index.indices[0]), 1e-3
    yield "mass-weighted age", a["summary"]["mass_weighted_age_gyr"], float(m.sfh.mass_weighted_age), 1e-3


def eazy_sextractor(a: dict[str, Any]) -> Iterator[Row]:
    import sep

    x = a["sextractor"]
    img = np.array(x["image"], float).reshape(x["height"], x["width"]).copy(order="C")
    b = sep.Background(img, bw=24, bh=24, fw=3, fh=3)  # the window's default settings
    obj = sep.extract(img - b.back(), 2.5, err=b.rms(), minarea=5, gain=4.0)
    yield "background", x["global_back"], b.globalback, 1e-3
    yield "background rms", x["global_rms"], b.globalrms, 1e-3
    yield "sources in the table", len(x["sources"]), len(obj), 0.0
    near = [s for s in x["sources"] if not s["deblended"]][0]
    j = int(np.argmin(np.hypot(obj["x"] - near["x"], obj["y"] - near["y"])))
    yield "brightest source x", near["x"], float(obj["x"][j]), 0.01
    yield "brightest source y", near["y"], float(obj["y"][j]), 0.01


# --------------------------------------------------------------------------- the other labs


def colossus(a: dict[str, Any]) -> Iterator[Row]:
    from colossus.cosmology import cosmology
    from colossus.halo import concentration, mass_defs
    from colossus.lss import mass_function, peaks

    c = cosmology.setCosmology("shown", {"flat": True, "H0": 100 * a["h"], "Om0": a["omega_m"], "Ob0": a["omega_b"], "sigma8": a["sigma8"], "ns": a["n_s"]})
    m, z = 10 ** a["log10_halo_mass"], a["redshift"]
    c200m = concentration.concentration(m, "200m", z, model="diemer19")
    _, r2, c2 = mass_defs.changeMassDefinition(m, c200m, z, "200m", "200c")
    yield "c200c", a["target_c200c"], float(c2), 1e-3
    yield "R200c", a["target_r200c_kpc_h"], float(r2), 1e-3
    yield "peak height", a["target_nu"], float(peaks.peakHeight(m, z)), 1e-3
    yield "sigma(M)", a["target_sigma_m"], float(c.sigma(peaks.lagrangianR(m), z)), 1e-3
    h = a["hmf_curve"][len(a["hmf_curve"]) // 2] if "hmf_curve" in a else None
    if h:
        yield "dn/dlnM", h["dn_dlnm_tinker08"], float(mass_function.massFunction(10 ** h["log10_mass"], z, mdef="200m", model="tinker08", q_out="dndlnM")), 1e-3


def camb_class(a: dict[str, Any]) -> Iterator[Row]:
    import camb

    d, p = a["derived"], a["params"]
    get = lambda *k: next(p[x] for x in k if x in p)  # noqa: E731
    r = camb.get_results(camb.set_params(H0=get("h0", "H0"), ombh2=get("omega_b_h2", "ombh2"), omch2=get("omega_c_h2", "omch2"), mnu=get("sum_mnu_ev", "mnu"), tau=get("tau_reio", "tau"),
                                         As=d["a_s"], ns=get("n_s", "ns"), lmax=2500, WantTransfer=True,
                                         halofit_version="mead2020" if p.get("nonlinear_model") == "hmcode2020" else "takahashi"))
    t = r.get_cmb_power_spectra(CMB_unit="muK")["total"][:, 0]
    peak = 100 + int(np.argmax(t[100:400]))
    yield "first peak ell", d["ell_peak1"], peak, 0.01
    yield "first peak height", d["d_tt_peak1_uk2"], float(t[peak]), 2e-3
    yield "sigma8", d["sigma_8_z0"], float(r.get_sigma8_0()), 1e-3
    yield "drag scale", d["r_d_mpc"], float(r.get_derived_params()["rdrag"]), 1e-3
    k = min(a["matter_pk"], key=lambda q: abs(q["k_h_mpc"] - 1.0))  # strongly non-linear: the two curves must differ
    pk = {nl: float(r.get_matter_power_interpolator(nonlinear=nl).P(0.0, k["k_h_mpc"])) for nl in (False, True)}
    if p.get("redshift_pk", 0.0) == 0.0:
        yield "linear P(k = 1)", k["p_lin_mpc3_h3"], pk[False], 0.01
        yield "non-linear P(k = 1)", k["p_nl_mpc3_h3"], pk[True], 0.02


def halotools(a: dict[str, Any]) -> Iterator[Row]:
    import astropy.units as u
    from astropy.cosmology import FlatLambdaCDM
    from halomod import TracerHaloModel

    r, s = a["request"], a["summary"]
    cosmo = FlatLambdaCDM(H0=100 * r["h"], Om0=r["omega_m"], Ob0=r["omega_b"], Tcmb0=2.7255, Neff=3.046, m_nu=[0, 0, 0.06] * u.eV)
    m = TracerHaloModel(z=r.get("redshift", 0.1), sigma_8=r["sigma_8"], n=r["n_s"], hmf_model="Tinker10" if r["halo_model"] == "tinker10" else "SMT", bias_model="Tinker10", hod_model="Zheng05",
                        hm_logk_min=-3, hm_logk_max=1.5, cosmo_model=cosmo,
                        hod_params={"M_min": r["log_m_min"], "sig_logm": r["sigma_log_m"], "M_0": r["log_m0"], "M_1": r["log_m1"], "alpha": r["alpha"], "central": True})
    yield "galaxy density", s["n_gal_h3_mpc3"], float(m.mean_tracer_den), 1e-2
    yield "bias", s["b_gal"], float(m.bias_effective_tracer), 5e-3
    p = a["power_spectrum"][0]
    yield "P_gg at the first k", p["p_gg"], float(np.exp(np.interp(math.log(p["k_h_mpc"]), np.log(m.k_hm), np.log(m.power_auto_tracer)))), 2e-2


def emcee_dynesty(a: dict[str, Any]) -> Iterator[Row]:
    import emcee

    d, ps = a["data"], a["parameters"]
    x, y, e = _col(d, "x"), _col(d, "y_obs"), _col(d, "y_err")
    lp = lambda t: -np.inf if t[1] <= 0.2 or t[0] < 0 else -0.5 * float((((y - t[0] * np.sin(2 * math.pi * x / t[1] + t[2])) / e) ** 2).sum())  # noqa: E731
    c, w = np.array([p["mcmc_median"] for p in ps]), np.array([p["mcmc_err_plus"] for p in ps])
    s = emcee.EnsembleSampler(32, len(c), lp)
    s.run_mcmc(c + 0.1 * w * np.random.default_rng(1).standard_normal((32, len(c))), 6000)
    flat = s.get_chain(discard=1000, flat=True)
    for j, p in enumerate(ps):
        lo, mid, hi = np.percentile(flat[:, j], [16, 50, 84])
        # in units of the posterior width, about 1 so the tolerance is a fraction of sigma
        yield f"{p['name']} median (sigma)", 1 + (p["mcmc_median"] - mid) / (0.5 * (hi - lo)), 1.0, 0.25
        yield f"{p['name']} width", p["mcmc_err_plus"] + p["mcmc_err_minus"], hi - lo, 0.15


def pyigm(a: dict[str, Any]) -> Iterator[Row]:
    if "imp" not in sys.modules:  # pyigm imports a module Python 3.12 dropped
        import importlib.util as iu

        m = types.ModuleType("imp")
        m.find_module = lambda n, p=None: (None, list(iu.find_spec(n).submodule_search_locations)[0], None)  # type: ignore[attr-defined]
        m.load_source = lambda *x, **k: None  # type: ignore[attr-defined]
        sys.modules["imp"] = m
    from pyigm.fN.fnmodel import FNModel

    s, f = a["summary"], FNModel.default_model()
    lx = float(np.ravel(f.calculate_lox(s["redshift"], 17.2, 20.3))[0])
    yield "l(X) of LLS", s["l_x_lls"], lx, 1e-3
    yield "l(z) of LLS", s["l_z_lls"], lx * s["dx_dz"], 1e-3
    yield "log f at 17.2", s["log_f_nx_at_lls"], float(np.ravel(f.evaluate(np.array([17.2]), s["redshift"]))[0]), 1e-3


def pyneb(a: dict[str, Any]) -> Iterator[Row]:
    import pyneb as pn

    r = {c["id"]: c["observed_ratio"] for c in a["curves"]}
    s2 = next(v for k, v in r.items() if "s2" in k)
    t, n = pn.Diagnostics().getCrossTemDen("[OIII] 4363/5007", "[SII] 6731/6716", r["o3_4363_5007"], 1 / s2)
    yield "Te", a["te_primary_k"], float(t), 2e-3
    yield "ne", a["ne_primary_cm3"], float(n), 0.02


def rbcodes(a: dict[str, Any]) -> Iterator[Row]:
    with contextlib.redirect_stdout(sys.stderr):
        from rbcodes.GUIs.rb_spec import rb_spec

        s = rb_spec.from_data(np.array(a["wavelength_obs_a"]), np.array(a["raw_flux"]), np.array(a["raw_error"]))
        s.shift_spec(a["z_abs"])
        s.slice_spec(a["rest_wavelength_a"], -600, 600, use_vel=True)
        s.fit_continuum(mask=[-150.0, 150.0], Legendre=a["continuum"]["poly_order"], use_weights=True)
        s.compute_EW(a["rest_wavelength_a"], vmin=-150.0, vmax=150.0, SNR=True)
    yield "rest EW", a["measurements"]["ew_rest_a"], float(s.W), 5e-3
    yield "log N", a["measurements"]["log_n_aodm"], float(s.logN), 1e-3


def linetools(a: dict[str, Any]) -> Iterator[Row]:
    import astropy.units as u
    from linetools.spectra.xspectrum1d import XSpectrum1D
    from linetools.spectralline import AbsLine

    for x in a["analyses"][:2]:
        q = x["slice"]
        line = AbsLine(x["transition"]["lambda_rest_a"] * u.AA, z=a["z_abs"], closest=True)
        line.analy["spec"] = XSpectrum1D.from_tuple((_col(q, "lambda_obs_a") * u.AA, _col(q, "flux"), _col(q, "error"), np.ones(len(q))))
        line.limits.set([a["v_int_min_kms"], a["v_int_max_kms"]] * u.km / u.s)
        line.measure_restew()
        line.measure_aodm()
        yield f"EW {x['transition']['id']}", x["ew_rest_ma"], line.attrib["EW"].to_value(u.mAA), 1e-3
        yield f"log N {x['transition']['id']}", x["log_n_a"], float(line.attrib["logN"]), 1e-3


def galfit(a: dict[str, Any]) -> Iterator[Row]:
    import statmorph
    from photutils.segmentation import detect_sources

    up = a["upstream_result"]  # the window merges this block into its metrics
    im = np.array(a["data_image"], float).reshape(a["height"], a["width"])
    im = im - a["fitted_model"]["sky_level"]
    seg = detect_sources(im, 1.5 * im.std(), 5).data
    seg = (seg == seg[a["height"] // 2, a["width"] // 2]).astype(int)
    m = statmorph.source_morphology(im, seg, gain=100.0)[0]
    yield "Gini", up["gini"], float(m.gini), 0.02
    yield "concentration", up["concentration"], float(m.concentration), 0.03


def phoebe(a: dict[str, Any]) -> Iterator[Row]:
    import phoebe as ph

    c, d = a["config"], a["derived"]
    b = ph.default_binary()
    for k, v in {"period@binary": c["period_days"], "q@binary": c["mass_ratio_q"], "sma@binary": d["semi_major_axis_rsun"], "incl@binary": c["inclination_deg"], "vgamma@system": c["gamma_kms"],
                 "teff@primary": c["teff1_k"], "teff@secondary": c["teff2_k"], "requiv@primary": c["r1_rsun"], "requiv@secondary": c["r2_rsun"]}.items():
        b.set_value(k, value=v)
    rows = [r for r in a["rv_curve"] if abs(abs(r["phase"]) - 0.25) < 0.02][:3]
    b.add_dataset("rv", compute_times=[r["phase"] * c["period_days"] for r in rows], dataset="rv01")
    b.set_value_all("ld_mode_bol", "manual")
    b.set_value_all("ld_mode@rv01", "manual")
    b.set_value_all("atm", "blackbody")
    b.run_compute(irrad_method="none")
    for n, comp in ((1, "primary"), (2, "secondary")):
        yield f"RV of the {comp}", rows[0][f"rv{n}_kms"], float(b.get_value(f"rvs@{comp}@model")[0]), 0.01


def ppxf(a: dict[str, Any]) -> Iterator[Row]:
    # The mock spectrum was made with known kinematics; pPXF has to find them.
    t, s, g = a["truth"], a["stellar"], a["gas"]
    yield "stellar velocity (sigma)", 1 + (s["v_kms"] - t["v_kms"]) / max(s["v_err_kms"], 5.0), 1.0, 4.0
    yield "stellar dispersion", s["sigma_kms"], t["sigma_kms"], 0.25
    yield "gas dispersion", g["sigma_kms"], t["gas_sigma_kms"], 0.35
    line = next(x for x in a["emission_lines"] if round(x["rest_wavelength_a"]) == 6563)
    amp = t["gas_amplitudes"][3]
    yield "H-alpha amplitude", line["amplitude"], amp, 0.15
    yield "H-alpha flux", line["integrated_flux"], amp * math.sqrt(2 * math.pi) * 6562.8 * t["gas_sigma_kms"] / 299792.458, 0.15


def radex(a: dict[str, Any]) -> Iterator[Row]:
    from pythonradex import helpers

    t = a["transitions"][0]
    nu = t[next(k for k in t if k.startswith("freq"))] * 1e9
    k = 1.380649e-23
    # Rayleigh-Jeans temperature of (B(Tex) - B(Tbg)) (1 - exp(-tau))
    bright = (helpers.B_nu(nu=nu, T=t["t_ex_k"]) - helpers.B_nu(nu=nu, T=2.7255)) * (1 - math.exp(-t["tau"]))
    yield "T_R of the first line", t["t_r_k"], float(bright) * 299792458.0**2 / (2 * k * nu**2), 0.01


def lenstronomy(a: dict[str, Any]) -> Iterator[Row]:
    from astropy.cosmology import FlatLambdaCDM
    from lenstronomy.Cosmo.lens_cosmo import LensCosmo

    c = a["cosmology"]
    lens = LensCosmo(z_lens=c["z_lens"], z_source=c["z_source"], cosmo=FlatLambdaCDM(H0=c["h0_kms_mpc"], Om0=c["omega_m"]))
    yield "time-delay distance", c["d_dt_mpc"], float(lens.ddt), 1e-3
    yield "critical density", c["sigma_crit_msun_kpc2"], float(lens.sigma_crit) / 1e6, 1e-3
    yield "velocity dispersion", c["sigma_v_kms"], float(lens.sis_theta_E2sigma_v(c["r_einstein_kpc"] / (c["d_l_mpc"] * 1e3) * 206264.806)), 1e-2


def rebound(a: dict[str, Any]) -> Iterator[Row]:
    import rebound as rb

    # The same planets from the first point of their element series; phases move the energy by 1e-5 only.
    sim = rb.Simulation()
    for b in a["bodies"]:
        sim.add(m=b["mass"], **({"a": b["a_series"][0], "e": b["e_series"][0]} if b["a_series"] else {}))
    sim.move_to_com()
    yield "total energy", a["diagnostics"]["energy_initial"], sim.energy(), 1e-3


LABS: dict[str, Callable[[dict[str, Any]], Iterator[Row]]] = {
    f.__name__.replace("_", "-"): f
    for f in (galpy_gala, galax, halox, rockstar, pynbody_tangos, trident_yt, voigtfit, bagpipes, eazy_sextractor, colossus, camb_class, halotools,
              emcee_dynesty, pyigm, pyneb, rbcodes, linetools, galfit, phoebe, ppxf, radex, lenstronomy, rebound)
}

# --------------------------------------------------------------------------- built-in values posing as the package's

# Inputs echoed in the answer, timings, axes, and conserved quantities both engines take from the same input.
ECHO = re.compile(
    r"^(request|params|potential|initial|sim_meta|instrument_spec|presets|engine_provenance|run_|bibtex|clamped|n_steps|t_total_gyr|redshift|z_sys|resolving_power|halo_id)"
    r"|(_ms|_grid|\.align_radius_kpc|\.l_z_kpc_kms|\.lz_initial_kpc_kms|\.lambda_rest_a|\.lambda_eff_um|\.lambda_obs_um|\.bandwidth_um|\.log10_k|\.k_h_mpc|\.log10_mass|\.log10_mass_formed_msun)$"
    r"|^(impact_param_kpc|b_over_r200|ray_length_\w+|delta_vir|rho_crit_msun_kpc3|total_particles|supported_lines|upstream_\w+)"
    r"|^spectrum\.(velocity_kms|wavelength_angstrom|lsf_fwhm_kms|obs_wave_angstrom|rest_wave_angstrom|snr)|^ion_summaries\.(rest|obs)_wave|^preview_map\.(nx|ny|[xy]_m)"
    r"|^sextractor\.(image|width|height|mesh_n|n_detected|n_deblended|sources\.(id|flags|iso_area_px))|^summary\.(e_z|omega_m_z|s8_parameter|growth_factor_d|delta_m_effective|rho_m0_h2_msun_mpc3|delta_v90_kms|n_free_params)|^lines\.(vel_kms|obs_flux|err_flux|f_osc|gamma_s)"
    r"|^components\.(index|log_t_k|log_t_err_k)|^components\.ions\.|^(orbit|gradients)\.t_gyr|\.r_kpc$"
)


def _leaves(v: Any, path: str = "") -> Iterator[tuple[str, Any]]:
    if isinstance(v, dict):
        for k, x in v.items():
            yield from _leaves(x, f"{path}.{k}" if path else k)
    elif isinstance(v, list) and v and isinstance(v[0], dict):
        for k in v[0]:
            yield from _leaves([x.get(k) for x in v], f"{path}.{k}")
    elif isinstance(v, (int, float)) and not isinstance(v, bool) or isinstance(v, list) and v and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v):
        yield path, v


def unlabelled(answer: dict[str, Any], preview: dict[str, Any]) -> list[str]:
    listed = answer.get("builtin_quantities")
    if not isinstance(listed, dict):
        return []  # labs with a fixed note instead of a list
    old = dict(_leaves(preview))
    hidden = lambda f: ECHO.search(f) or any(f == b or f.startswith(b + ".") for b in listed)  # noqa: E731
    return [f for f, v in _leaves(answer) if f in old and old[f] == v and np.any(v) and not hidden(f)]


def main() -> int:
    real = sys.stdout
    warnings.filterwarnings("ignore")
    data = json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        rows = [[n, float(s), float(d), t] for n, s, d, t in LABS[sys.argv[1]](data["answer"])]
    json.dump({"rows": rows, "unlabelled": unlabelled(data["answer"], data["preview"])}, real)
    return 0


if __name__ == "__main__":
    sys.exit(main())
