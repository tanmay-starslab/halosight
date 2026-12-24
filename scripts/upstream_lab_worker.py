#!/usr/bin/env python3
"""Upstream values for the quantities a lab window shows.

stdin: ``{"lab": <slug>, "input": {...}}`` where ``input`` is the problem the built-in model was given,
so both engines answer the same question. stdout: ``display`` (fields of the lab's own answer, computed by
the package), ``builtin`` (answer field -> plain name of what the package does not provide) and ``conventions``
(answer field -> definition, where the package's differs from the built-in one).
"""

from __future__ import annotations

import contextlib
import importlib.metadata
import json
import math
import os
import sys
import warnings
from typing import Any, Callable

KMS_GYR_TO_KPC = 1.0227121650537077
G_KPC = 4.3009172706e-6  # kpc (km/s)^2 / Msun
MAX_STDIN = 32 * 1024 * 1024


def _version(dist: str) -> str:
    try:
        return importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError as exc:
        raise ImportError(f"{dist} is not importable") from exc


def _nfw_f(c: float) -> float:
    return math.log(1.0 + c) - c / (1.0 + c)


def _floats(a: Any) -> list[float]:
    import numpy as np

    return [float(v) for v in np.ravel(np.asarray(a, dtype=float))]


def _rows(**columns: Any) -> list[dict[str, float]]:
    cols = {k: _floats(v) for k, v in columns.items()}
    return [dict(zip(cols, vals)) for vals in zip(*cols.values())]


# --------------------------------------------------------------------------- Milky Way orbits


def _orbit_geometry(t: Any, q: Any, p: Any, energy: Any, omega_b: float) -> tuple[list[dict[str, float]], dict[str, Any]]:
    """Table and extrema of an orbit the package integrated (q, p: 3 x N, kpc and km/s)."""
    import numpy as np

    x, y, z = q
    vx, vy, vz = p
    lz = x * vy - y * vx
    jacobi = energy - omega_b * lz
    r = np.sqrt(x**2 + y**2 + z**2)
    peri, apo = float(r.min()), float(r.max())
    rows = _rows(t_gyr=t, x_kpc=x, y_kpc=y, z_kpc=z, r_cyl_kpc=np.hypot(x, y), vx_kms=vx, vy_kms=vy, vz_kms=vz,
                 energy_kms2=energy, jacobi_kms2=jacobi, lz_kpc_kms=lz)
    drift = lambda a: float(np.max(np.abs(a - a[0])) / max(abs(float(a[0])), 1.0))  # noqa: E731
    return rows, {
        "r_peri_kpc": peri, "r_apo_kpc": apo, "z_max_kpc": float(np.abs(z).max()),
        "eccentricity": (apo - peri) / max(apo + peri, 1e-9), "energy_initial_kms2": float(energy[0]),
        "jacobi_initial_kms2": float(jacobi[0]), "max_rel_energy_drift": drift(energy),
        "max_rel_jacobi_drift": drift(jacobi), "is_bound": bool(energy[0] < 0.0),
    }


def _lab_galpy(inp: dict[str, Any]) -> dict[str, Any]:
    if inp.get("engine") == "gala":
        return _lab_gala(inp)
    import astropy.units as u
    import galpy.potential as gp
    import numpy as np
    from galpy.actionAngle import actionAngleStaeckel, estimateDeltaStaeckel
    from galpy.orbit import Orbit

    c, ic, ro, vo = inp["potential"], inp["initial"], 8.0, 220.0
    phys = {"ro": ro, "vo": vo}
    msun = 1e10 * u.Msun

    def halo(qy: float) -> Any:
        if qy == 1.0 and c["halo_qz"] == 1.0:
            return gp.NFWPotential(amp=c["halo_mass_1e10"] * msun, a=c["halo_rs_kpc"] * u.kpc, **phys)
        return gp.TriaxialNFWPotential(amp=c["halo_mass_1e10"] * msun, a=c["halo_rs_kpc"] * u.kpc, b=qy, c=c["halo_qz"], **phys)

    parts: dict[str, Any] = {}
    if c["bulge_mass_1e10"] > 0:  # galpy's Hernquist amplitude is twice the mass
        parts["bulge"] = gp.HernquistPotential(amp=2 * c["bulge_mass_1e10"] * msun, a=c["bulge_a_kpc"] * u.kpc, **phys)
    if c["disk_mass_1e10"] > 0:
        parts["disk"] = gp.MiyamotoNagaiPotential(amp=c["disk_mass_1e10"] * msun, a=c["disk_a_kpc"] * u.kpc, b=c["disk_b_kpc"] * u.kpc, **phys)
    axi = dict(parts)
    if c["halo_mass_1e10"] > 0:
        parts["halo"], axi["halo"] = halo(c["halo_qy"]), halo(1.0)
    bar = c["include_bar"] and c["bar_mass_1e10"] > 0
    omega_b = c["bar_pattern_speed_kms_kpc"] if c["include_bar"] else 0.0

    def bar_at(angle: float) -> Any:
        return gp.SoftenedNeedleBarPotential(
            amp=c["bar_mass_1e10"] * msun, a=c["bar_a_kpc"] * u.kpc, b=c["bar_b_kpc"] * u.kpc, c=c["bar_c_kpc"] * u.kpc,
            pa=angle * u.rad, omegab=omega_b * u.km / u.s / u.kpc, **phys)

    if bar:
        parts["bar"] = bar_at(math.radians(c["bar_angle_deg"]))
    if not parts:
        raise ValueError("galpy needs at least one potential component with mass")
    pots, axi_pots = list(parts.values()), list(axi.values())

    x, y = ic["x_kpc"], ic["y_kpc"]
    r_cyl = max(math.hypot(x, y), 1e-6)
    v_r = (x * ic["vx_kms"] + y * ic["vy_kms"]) / r_cyl
    v_t = (x * ic["vy_kms"] - y * ic["vx_kms"]) / r_cyl
    kms = u.km / u.s

    def new_orbit() -> Any:
        return Orbit([r_cyl * u.kpc, v_r * kms, v_t * kms, ic["z_kpc"] * u.kpc, ic["vz_kms"] * kms, math.atan2(y, x) * u.rad], **phys)

    n, stride = int(inp["n_steps"]), max(int(inp["n_steps"]) // 600, 1)
    ts = np.linspace(0.0, inp["t_total_gyr"], n + 1) * u.Gyr
    o = new_orbit()
    o.integrate(ts, pots, method="rk4_c" if inp["integrator"] == "rk4" else "leapfrog_c")
    q = np.array([_floats(f(ts)) for f in (o.x, o.y, o.z)])
    p = np.array([_floats(f(ts)) for f in (o.vx, o.vy, o.vz)])
    t = ts.to_value(u.Gyr)
    rows, geom = _orbit_geometry(t, q, p, np.array(_floats(o.E(ts, pot=pots))), omega_b)
    keep = sorted({*range(0, n + 1, stride), n})
    display: dict[str, Any] = {"orbit": [rows[i] for i in keep]}

    actions: dict[str, Any] = dict(geom)
    actions["l_z_kpc_kms"] = r_cyl * v_t
    builtin: dict[str, str] = {}
    lz = abs(r_cyl * v_t) / (ro * vo)
    if lz > 0:
        actions["r_guiding_kpc"] = float(gp.rl(axi_pots, lz, use_physical=False)) * ro
    if geom["is_bound"]:
        delta = float(np.ravel(estimateDeltaStaeckel(axi_pots, q_r := np.hypot(q[0], q[1]) / ro, q[2] / ro, use_physical=False))[0]) if n > 1 else 0.45
        del q_r
        res = actionAngleStaeckel(pot=axi_pots, delta=delta, c=True).actionsFreqs(new_orbit())
        jr, _, jz, om_r, om_phi, om_z = (float(np.ravel(v)[0]) for v in res[:6])
        actions.update(j_r_kpc_kms=jr * ro * vo, j_z_kpc_kms=jz * ro * vo, staeckel_delta_kpc=delta * ro,
                       omega_r_gyr_inv=om_r * vo / ro * KMS_GYR_TO_KPC, omega_phi_gyr_inv=abs(om_phi) * vo / ro * KMS_GYR_TO_KPC,
                       omega_z_gyr_inv=om_z * vo / ro * KMS_GYR_TO_KPC)
        if not all(math.isfinite(v) for v in actions.values()):
            raise ValueError("galpy's Staeckel actions are not finite for this orbit")
    display["actions"] = actions

    r_grid = np.array(inp["r_grid_kpc"], dtype=float)

    def v2(pot: Any, name: str = "") -> Any:
        if name == "bar":  # mean of the bar's major and minor axis at t = 0, like the built-in curve
            pa = math.radians(c["bar_angle_deg"])
            f = [np.array([-r / ro * pot.Rforce(r / ro, 0.0, phi=a, t=0.0, use_physical=False) for r in r_grid]) for a in (pa, pa + math.pi / 2)]
            return np.maximum(0.5 * (f[0] + f[1]), 0.0) * vo**2
        return np.array([gp.vcirc(pot, r / ro, phi=0.0, use_physical=False) ** 2 for r in r_grid]) * vo**2

    comp = {k: v2(pot, k) for k, pot in parts.items()}
    if "halo" in comp:
        comp["halo"] = v2(axi["halo"])
    zero = np.zeros_like(r_grid)
    display["rotation_curve"] = _rows(
        r_kpc=r_grid, v_total_kms=np.sqrt(sum(comp.values())), **{f"v_{k}_kms": np.sqrt(comp.get(k, zero)) for k in ("bulge", "disk", "halo", "bar")})
    r_sun = inp["r_sun_kpc"] / ro
    display["v_circ_solar_kms"] = float(gp.vcirc(axi_pots, r_sun, use_physical=False)) * vo
    phi_sun = float(gp.evaluatePotentials(axi_pots, r_sun, 0.0, use_physical=False)) * vo**2
    display["escape_vel_solar_kms"] = math.sqrt(max(-2.0 * phi_sun, 0.0))

    st = inp["stream"]
    if st["enabled"]:
        from galpy.df import fardal15spraydf

        prog = new_orbit()
        half = max(int(st["n_particles"]) // 2, 1)
        particles: list[dict[str, Any]] = []
        # galpy's spray ends at the progenitor's present position: start it where the shown orbit ends.
        end = o(ts[-1])
        prog = Orbit([end.R(use_physical=False), end.vR(use_physical=False), end.vT(use_physical=False),
                      end.z(use_physical=False), end.vz(use_physical=False), end.phi(use_physical=False)], **phys)
        spray_pots = pots
        if bar:  # the spray's clock is zero at that end, where the bar has already turned
            turned = math.radians(c["bar_angle_deg"]) + omega_b * KMS_GYR_TO_KPC * inp["t_total_gyr"]
            spray_pots = [bar_at(turned) if k == "bar" else pot for k, pot in parts.items()]
        np.random.seed(int(st["seed"]) % 2**32)
        for arm, leading in (("leading", True), ("trailing", False)):
            df = fardal15spraydf(st["progenitor_mass_msun"] * u.Msun, progenitor=prog, pot=spray_pots, rtpot=axi_pots,
                                 tdisrupt=inp["t_total_gyr"] * u.Gyr, tail="leading" if leading else "trailing", **phys)
            orbs, dt = df.sample(n=half, return_orbit=True, returndt=True)
            sq = [np.array(_floats(f())) for f in (orbs.x, orbs.y, orbs.z)]
            sp = [np.array(_floats(f())) for f in (orbs.vx, orbs.vy, orbs.vz)]
            dt_gyr = np.array(_floats(dt.to_value(u.Gyr) if hasattr(dt, "to_value") else np.asarray(dt) * ro / vo / KMS_GYR_TO_KPC))
            e = np.array(_floats(orbs.E(pot=spray_pots)))
            table = _rows(x_kpc=sq[0], y_kpc=sq[1], z_kpc=sq[2], r_cyl_kpc=np.hypot(sq[0], sq[1]), vx_kms=sp[0], vy_kms=sp[1],
                          vz_kms=sp[2], energy_kms2=e, lz_kpc_kms=sq[0] * sp[1] - sq[1] * sp[0], release_t_gyr=inp["t_total_gyr"] - np.abs(dt_gyr))
            particles += [{**row, "arm": arm} for row in table]
        display["stream_particles"] = particles

    conventions = {}
    if "halo" in parts and (c["halo_qy"] != 1.0 or c["halo_qz"] != 1.0):
        conventions["orbit"] = "halo axis ratios of the density"
    return {"package": "galpy", "version": _version("galpy"), "display": display, "builtin": builtin, "conventions": conventions}


def _lab_gala(inp: dict[str, Any]) -> dict[str, Any]:
    import astropy.units as u
    import gala.dynamics as gd
    import gala.potential as gp
    import numpy as np
    from gala.units import galactic

    c, ic, m10 = inp["potential"], inp["initial"], 1e10 * u.Msun
    pot = gp.CCompositePotential()
    if c["bulge_mass_1e10"] > 0:
        pot["bulge"] = gp.HernquistPotential(m=c["bulge_mass_1e10"] * m10, c=c["bulge_a_kpc"] * u.kpc, units=galactic)
    if c["disk_mass_1e10"] > 0:
        pot["disk"] = gp.MiyamotoNagaiPotential(m=c["disk_mass_1e10"] * m10, a=c["disk_a_kpc"] * u.kpc, b=c["disk_b_kpc"] * u.kpc, units=galactic)
    if c["halo_mass_1e10"] > 0:
        pot["halo"] = gp.NFWPotential(m=c["halo_mass_1e10"] * m10, r_s=c["halo_rs_kpc"] * u.kpc, a=1.0, b=c["halo_qy"], c=c["halo_qz"], units=galactic)
    if c["include_bar"] and c["bar_mass_1e10"] > 0:
        raise ValueError("the rotating bar runs with galpy, not with gala")
    kms = u.km / u.s
    w0 = gd.PhaseSpacePosition(pos=[ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]] * u.kpc, vel=[ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]] * kms)
    n, stride = int(inp["n_steps"]), max(int(inp["n_steps"]) // 600, 1)
    orbit = pot.integrate_orbit(w0, dt=inp["t_total_gyr"] / n * u.Gyr, n_steps=n)
    q, p = orbit.xyz.to_value(u.kpc), orbit.v_xyz.to_value(kms)
    rows, geom = _orbit_geometry(orbit.t.to_value(u.Gyr), q, p, orbit.energy().to_value(kms**2), 0.0)
    keep = sorted({*range(0, n + 1, stride), n})
    r_grid = np.array(inp["r_grid_kpc"], dtype=float)
    on_x = lambda r: np.array([r, np.zeros_like(r), np.zeros_like(r)]) * u.kpc  # noqa: E731
    vc = {k: pot[k].circular_velocity(on_x(r_grid)).to_value(kms) for k in pot.keys()}
    zero, sun = np.zeros_like(r_grid), on_x(np.array([inp["r_sun_kpc"]]))
    display: dict[str, Any] = {
        "orbit": [rows[i] for i in keep],
        "actions": {**geom, "l_z_kpc_kms": rows[0]["lz_kpc_kms"]},
        "rotation_curve": _rows(r_kpc=r_grid, v_total_kms=pot.circular_velocity(on_x(r_grid)).to_value(kms),
                                **{f"v_{k}_kms": vc.get(k, zero) for k in ("bulge", "disk", "halo", "bar")}),
        "v_circ_solar_kms": float(pot.circular_velocity(sun).to_value(kms)[0]),
        "escape_vel_solar_kms": math.sqrt(max(-2.0 * float(pot.energy(sun).to_value(kms**2)[0]), 0.0)),
    }
    builtin = {"actions.j_r_kpc_kms": "actions and frequencies"}
    if inp["stream"]["enabled"]:
        builtin["stream_particles"] = "stream"
    return {"package": "gala", "version": _version("gala"), "display": display, "builtin": builtin, "conventions": {}}


def _galax_composite(parts: dict[str, Any]) -> Any:
    import equinox as eqx
    import galax.potential as gp
    from xmmutablemap import ImmutableMap

    try:
        return gp.CompositePotential(**parts)
    except TypeError:  # galax 0.1.0 with a newer equinox: its __init__ no longer reaches the mapping base

        class Composite(gp.AbstractCompositePotential):
            _data: dict[str, Any]
            units: Any = eqx.field(static=True)
            constants: ImmutableMap = eqx.field(default_factory=lambda: gp.default_constants)

        first = next(iter(parts.values()))
        return Composite(_data=parts, units=first.units, constants=first.constants)


def _lab_galax(inp: dict[str, Any]) -> dict[str, Any]:
    import diffrax
    import galax.coordinates as gc
    import galax.dynamics as gd
    import galax.potential as gp
    import jax
    import jax.numpy as jnp
    import numpy as np
    import unxt as ux

    jax.config.update("jax_enable_x64", True)
    c, ic = inp["potential"], inp["initial"]
    f_c = _nfw_f(c["halo_c_vir"])
    q_ = ux.Quantity

    def halo_of(mvir_1e12: Any, rs: Any) -> Any:
        base = gp.NFWPotential(m=q_(mvir_1e12 * 1e12 / f_c, "Msun"), r_s=q_(rs, "kpc"), units="galactic")
        if c["halo_qy"] == 1.0 and c["halo_qz"] == 1.0:
            return base
        return gp.TriaxialInThePotential(base, y_over_x=q_(c["halo_qy"], ""), z_over_x=q_(c["halo_qz"], ""))

    fixed: dict[str, Any] = {}
    if c["bulge_mass_1e10"] > 0:
        fixed["bulge"] = gp.HernquistPotential(m_tot=q_(c["bulge_mass_1e10"] * 1e10, "Msun"), r_s=q_(c["bulge_a_kpc"], "kpc"), units="galactic")
    if c["disk_mass_1e10"] > 0:
        fixed["disk"] = gp.MiyamotoNagaiPotential(m_tot=q_(c["disk_mass_1e10"] * 1e10, "Msun"), a=q_(c["disk_a_kpc"], "kpc"), b=q_(c["disk_b_kpc"], "kpc"), units="galactic")

    def pot_of(mvir: Any, rs: Any) -> Any:
        parts = dict(fixed)
        if c["halo_mvir_1e12"] > 0:
            parts["halo"] = halo_of(mvir, rs)
        return _galax_composite(parts)

    m0, rs0 = float(c["halo_mvir_1e12"]), float(c["halo_rs_kpc"])
    pot = pot_of(m0, rs0)
    n, stride = int(inp["n_steps"]), max(int(inp["n_steps"]) // 320, 1)
    keep = sorted({*range(0, n + 1, stride), n})
    t = np.linspace(0.0, inp["t_total_gyr"], n + 1)[keep]
    q0 = q_(jnp.array([ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]]), "kpc")
    p0 = q_(jnp.array([ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]]), "km/s")
    y_start = jnp.concatenate([q0.ustrip("kpc"), p0.ustrip("km/s")])

    def flow(pt: Any, y0: Any, t0: Any, saveat: Any) -> Any:
        """Rows (x, y, z, vx, vy, vz) of a particle moving in galax's potential from t0 to the end."""

        def rhs(_t: Any, y: Any, _a: Any) -> Any:
            acc = pt.acceleration(q_(y[:3], "kpc"), q_(0.0, "Gyr")).ustrip("km/(s Gyr)")
            return jnp.concatenate([y[3:] * KMS_GYR_TO_KPC, acc])

        return diffrax.diffeqsolve(
            diffrax.ODETerm(rhs), diffrax.Dopri8(), t0, float(t[-1]), 1e-3, y0, saveat=saveat, max_steps=2**16,
            stepsize_controller=diffrax.PIDController(rtol=1e-9, atol=1e-9), adjoint=diffrax.ForwardMode()).ys

    def track(theta: Any) -> Any:
        return flow(pot_of(theta[0], theta[1]), y_start, 0.0, diffrax.SaveAt(ts=jnp.asarray(t)))

    orbit = gd.evaluate_orbit(pot, gc.PhaseSpaceCoordinate(q=q0, p=p0, t=q_(0.0, "Gyr")), q_(jnp.asarray(t), "Gyr"))
    q = np.array([np.asarray(getattr(orbit.q, a).ustrip("kpc")) for a in "xyz"])
    p = np.array([np.asarray(getattr(orbit.p, a).ustrip("km/s")) for a in "xyz"])
    phi = np.asarray(pot.potential(q_(jnp.asarray(q.T), "kpc"), q_(0.0, "Gyr")).ustrip("km2/s2"))
    energy = phi + 0.5 * (p**2).sum(axis=0)
    rows, geom = _orbit_geometry(t, q, p, energy, 0.0)
    lz = np.array([r["lz_kpc_kms"] for r in rows])
    rel_e, rel_l = np.abs(energy - energy[0]) / max(abs(energy[0]), 1.0), np.abs(lz - lz[0]) / max(abs(lz[0]), 1.0)
    for row, de, dl in zip(rows, rel_e, rel_l):
        del row["jacobi_kms2"]
        row.update(rel_energy_drift=float(de), rel_lz_drift=float(dl))
    summary = {k: geom[k] for k in ("r_peri_kpc", "r_apo_kpc", "eccentricity", "z_max_kpc", "energy_initial_kms2", "max_rel_energy_drift", "is_bound")}
    summary.update(lz_initial_kpc_kms=float(lz[0]), max_rel_lz_drift=float(rel_l.max()))
    display: dict[str, Any] = {"orbit": rows}

    r_grid = np.array(inp["r_grid_kpc"], dtype=float)
    on_x = q_(jnp.asarray(np.column_stack([r_grid, 0 * r_grid, 0 * r_grid])), "kpc")

    def vcirc(pt: Any) -> Any:
        return np.sqrt(np.maximum(-r_grid * np.asarray(pt.acceleration(on_x, q_(0.0, "Gyr")).ustrip("km2/(s2 kpc)"))[:, 0], 0.0))

    comps = dict(fixed, **({"halo": halo_of(m0, rs0)} if m0 > 0 else {}))
    display["rotation_curve"] = _rows(r_kpc=r_grid, v_total_kms=vcirc(pot), **{f"v_{k}_kms": vcirc(comps[k]) if k in comps else 0 * r_grid for k in ("bulge", "disk", "halo")})

    if inp["compute_gradients"] and m0 > 0:
        jac = np.asarray(jax.jit(jax.jacfwd(track))(jnp.array([m0, rs0])))  # (time, 6, 2)
        norm = np.linalg.norm
        table = _rows(t_gyr=t, dr_dmvir_kpc_per_1e12=norm(jac[:, :3, 0], axis=1), dr_drs_kpc_per_kpc=norm(jac[:, :3, 1], axis=1),
                      dv_dmvir_kms_per_1e12=norm(jac[:, 3:, 0], axis=1), dv_drs_kms_per_kpc=norm(jac[:, 3:, 1], axis=1))
        display["gradients"] = [{**row, "dpos_dmvir": _floats(j[:3, 0]), "dpos_drs": _floats(j[:3, 1])} for row, j in zip(table, jac)]
        last = display["gradients"][-1]
        summary.update({f"final_{k}": last[k] for k in last if k != "t_gyr"})

    st = inp["stream"]
    if st["enabled"]:
        half = max(int(st["n_particles"]) // 2, 1)
        df = gd.ChenStreamDF() if st["method"] == "chen25" else gd.FardalStreamDF()
        # MockStreamGenerator cannot build its result with this env's xmmutablemap, so its two steps run here:
        # galax's own distribution function releases the stars, galax's potential moves them to the end.
        released = np.linspace(0.0, float(t[-1]), half, endpoint=False)
        prog = flow(pot, y_start, 0.0, diffrax.SaveAt(ts=jnp.asarray(released)))
        x_l, v_l, x_t, v_t = df._sample(
            jax.random.key(int(st["seed"]) % 2**32), pot, q_(prog[:, :3], "kpc"), q_(prog[:, 3:], "km/s"),
            q_(jnp.full(half, float(st["progenitor_mass_msun"])), "Msun"), q_(jnp.asarray(released), "Gyr"))
        move = jax.jit(jax.vmap(lambda y0, t0: flow(pot, y0, t0, diffrax.SaveAt(t1=True))[0]))
        parts_out: list[dict[str, Any]] = []
        for xs, vs, leading in ((x_l, v_l, True), (x_t, v_t, False)):
            y = np.asarray(move(jnp.concatenate([xs.ustrip("kpc"), vs.ustrip("km/s")], axis=1), jnp.asarray(released))).T
            table = _rows(x_kpc=y[0], y_kpc=y[1], z_kpc=y[2], r_cyl_kpc=np.hypot(y[0], y[1]), vx_kms=y[3], vy_kms=y[4], vz_kms=y[5], t_release_gyr=released)
            parts_out += [{**row, "leading": leading} for row in table]
        display["stream_particles"] = parts_out
        xyz = np.array([[s["x_kpc"], s["y_kpc"], s["z_kpc"]] for s in parts_out])
        summary["stream_length_kpc"] = float(np.sqrt(((xyz[:, None] - xyz[None]) ** 2).sum(-1)).max())
    display["summary"] = summary
    return {"package": "galax", "version": _version("galax"), "display": display, "builtin": {}, "conventions": {}}


# --------------------------------------------------------------------------- halo mass function


def _lab_halox(inp: dict[str, Any]) -> dict[str, Any]:
    import halox
    import halox.bias
    import halox.hmf
    import halox.lss
    import jax
    import jax.numpy as jnp
    import jax_cosmo as jc
    import numpy as np

    jax.config.update("jax_enable_x64", True)
    z, h = float(inp["redshift"]), float(inp["h"])
    mdef, wants10 = inp["mdef"], inp["hmf_model"] != "tinker08"
    lg = np.linspace(inp["log10_m_min"], inp["log10_m_max"], int(inp["n_mass_bins"]))
    # Last point: the 1e14 Msun/h values of the summary.
    masses = jnp.asarray(10.0 ** np.append(lg, 14.0))
    s8_0, om_0 = float(inp["sigma8"]), float(inp["omega_m"])

    def cosmo_of(s8: Any, om: Any) -> Any:
        return jc.Cosmology(Omega_c=om - inp["omega_b"], Omega_b=inp["omega_b"], h=h, sigma8=s8, n_s=inp["n_s"], Omega_k=0.0, w0=-1.0, wa=0.0)

    def delta_c(cosmo: Any) -> Any:
        if mdef == "200c":
            return 200.0
        if mdef == "500c":
            return 500.0
        if mdef == "200m":
            return halox.lss.overdensity_m_to_c(200.0, z, cosmo)
        x = jc.background.Omega_m_a(cosmo, 1.0 / (1.0 + z)) - 1.0
        return 18.0 * math.pi**2 + 82.0 * x - 39.0 * x**2

    def logs(theta: Any) -> Any:
        cosmo = cosmo_of(theta[0], theta[1])
        d = delta_c(cosmo)
        # shortcut: 1000 k points instead of halox's 5000, 0.1% in sigma(M); raise if the window needs more digits.
        return jnp.stack([jnp.log(halox.hmf.tinker08_mass_function(masses, z, cosmo, delta_c=d, n_k_int=1000)),
                          jnp.log(halox.bias.tinker10_bias(masses, z, cosmo, delta_c=d, n_k_int=1000))])

    theta = jnp.array([s8_0, om_0])
    val = np.asarray(jax.jit(logs)(theta))
    jac = np.asarray(jax.jit(jax.jacfwd(logs))(theta))
    cosmo = cosmo_of(s8_0, om_0)
    sigma = np.asarray(halox.lss.sigma_M(masses, z, cosmo))
    hmf, bias = np.exp(val[0]), np.exp(val[1])
    nu = 1.686470199841145 / sigma
    lnm = np.log(10.0 ** lg)
    points: dict[str, Any] = {
        "log10_mass": lg, "r_lagrangian_mpc_h": np.asarray(halox.lss.mass_to_lagrangian_radius(masses, cosmo))[:-1], "sigma_m": sigma[:-1],
        "nu": nu[:-1], "dlnsigma_inv_dlnm": np.gradient(-np.log(sigma[:-1]), lnm, edge_order=2), "dn_dlnm_tinker08": hmf[:-1], "bias_tinker10": bias[:-1],
        "dln_bias_dsigma8": jac[1, :-1, 0], "dln_bias_domega_m": jac[1, :-1, 1]}
    builtin = {**dict.fromkeys(("mass_points.c_primary", "mass_points.c_diemer19", "mass_points.c_dutton14", "summary.c_at_1e14"), "concentration"), "summary.sound_horizon_mpc_h": "sound horizon", "mass_points.dn_dlnm_tinker10": "Tinker 2010 mass function"}
    a = 1.0 / (1.0 + z)
    om_z = float(np.ravel(jc.background.Omega_m_a(cosmo, a))[0])
    at = jnp.atleast_1d(a)
    summary: dict[str, Any] = {
        "e_z": math.sqrt(float(np.ravel(jc.background.Esqr(cosmo, a))[0])), "omega_m_z": om_z, "growth_factor_d": float(np.ravel(jc.background.growth_factor(cosmo, at))[0]),
        "growth_rate_f": float(np.ravel(jc.background.growth_rate(cosmo, at))[0]), "bias_at_1e14": float(bias[-1]),
        "delta_m_effective": float(np.ravel(halox.lss.overdensity_c_to_m(delta_c(cosmo), z, cosmo))[0])}
    fine = np.linspace(14.0, 16.5, 120)
    if wants10:
        columns = ("dn_dlnm_tinker10", "dn_dlnm_primary", "log10_dn_dlnm_primary", "n_gt_m_primary", "dln_hmf_dsigma8", "dln_hmf_domega_m")
        scalars = ("n_gt_1e14_h3_mpc3", "dln_hmf_dsigma8_at_1e14", "dln_hmf_domega_m_at_1e14")
        builtin.update(dict.fromkeys((*(f"mass_points.{c}" for c in columns), *(f"summary.{c}" for c in scalars)), "Tinker 2010 mass function and its sensitivities"))
    else:
        tail_grid = np.linspace(lg[-1], max(lg[-1] + 0.5, 17.0), 120)
        fn = lambda x: np.asarray(halox.hmf.tinker08_mass_function(jnp.asarray(10.0**x), z, cosmo, delta_c=delta_c(cosmo), n_k_int=1000))  # noqa: E731
        area = lambda y, x: float(np.sum(0.5 * (y[1:] + y[:-1]) * np.diff(x)) * math.log(10.0))  # noqa: E731
        tail = area(fn(tail_grid), tail_grid)
        seg = 0.5 * (hmf[1:-1] + hmf[:-2]) * np.diff(lnm)
        points.update(dn_dlnm_primary=hmf[:-1], log10_dn_dlnm_primary=np.log10(np.maximum(hmf[:-1], 1e-30)),
                      n_gt_m_primary=np.append(np.cumsum(seg[::-1])[::-1], 0.0) + tail,
                      dln_hmf_dsigma8=jac[0, :-1, 0], dln_hmf_domega_m=jac[0, :-1, 1])
        summary.update(n_gt_1e14_h3_mpc3=area(fn(fine), fine), dln_hmf_dsigma8_at_1e14=float(jac[0, -1, 0]), dln_hmf_domega_m_at_1e14=float(jac[0, -1, 1]))
    wide = np.linspace(2.0, 16.5, 400)
    nu_wide = 1.686470199841145 / np.asarray(halox.lss.sigma_M(jnp.asarray(10.0**wide), z, cosmo))
    if nu_wide[0] < 1.0 < nu_wide[-1]:
        summary["m_star_log10"] = float(np.interp(1.0, nu_wide, wide))
    else:
        builtin["summary.m_star_log10"] = "characteristic mass"

    k = np.array(inp["k_grid_h_mpc"], dtype=float)
    pk = {t: np.ravel(np.asarray(jc.power.linear_matter_power(cosmo, jnp.asarray(k), a, transfer_fn=lambda *x, _t=t: jc.transfer.Eisenstein_Hu(*x, type=_t))))
          for t in ("eisenhu_osc", "eisenhu")}
    shown = pk["eisenhu_osc" if inp["include_bao"] else "eisenhu"]
    display = {
        "mass_points": _rows(**points), "summary": summary,
        "power_spectrum": _rows(k_h_mpc=k, log10_k=np.log10(k), pk_z=shown, log10_pk_z=np.log10(shown), pk_no_wiggle_z=pk["eisenhu"], delta2_k=k**3 * shown / (2 * math.pi**2))}
    return {"package": "halox", "version": _version("halox"), "display": display, "builtin": builtin, "conventions": {}}


# --------------------------------------------------------------------------- particles (pynbody)


def _pynbody_snap(families: dict[str, tuple[Any, Any, Any]], cosmo: dict[str, float]) -> Any:
    """SimSnap in kpc, km/s and Msun from {family: (pos, vel, mass)}."""
    import numpy as np
    import pynbody

    s = pynbody.new(**{f: len(v[2]) for f, v in families.items()})
    for f, (pos, vel, mass) in families.items():
        sub = s[getattr(pynbody.family, f)]
        sub["pos"], sub["vel"], sub["mass"] = np.asarray(pos, float), np.asarray(vel, float), np.asarray(mass, float)
    s["pos"].units, s["vel"].units, s["mass"].units = "kpc", "km s**-1", "Msol"
    s["eps"] = np.full(len(s), cosmo.get("eps", 0.05))
    s["eps"].units = "kpc"
    s.properties.update(omegaM0=cosmo["omega_m"], omegaL0=cosmo["omega_l"], h=cosmo["h"], a=1.0 / (1.0 + cosmo["z"]), z=cosmo["z"])
    return s


def _so(s: Any, overdensity: float) -> tuple[float, float]:
    """pynbody's spherical-overdensity radius (critical density) about the origin, and the mass inside it."""
    import pynbody

    r = float(pynbody.analysis.halo.virial_radius(s, cen=[0, 0, 0], overden=overdensity, rho_def="critical"))
    return r, float(s[pynbody.filt.Sphere(f"{r} kpc")]["mass"].sum())


def _lab_rockstar(inp: dict[str, Any]) -> dict[str, Any]:
    import numpy as np
    import pynbody

    p = np.array(inp["particles"], dtype=float)  # x y z vx vy vz mass of every particle the halo finder saw
    q = inp["params"]
    s = _pynbody_snap({"dm": (p[:, :3] - inp["center_kpc"], p[:, 3:6] - inp["velocity_kms"], p[:, 6])},
                      {"omega_m": q["omega_m"], "omega_l": q["omega_l"], "h": q["h0"], "z": q["redshift"]})
    r_vir, m_vir = _so(s, inp["delta_vir"])
    r200, m200 = _so(s, 200.0)
    r500, m500 = _so(s, 500.0)
    halo = s[pynbody.filt.Sphere(f"{r_vir} kpc")]
    r = np.sort(np.asarray(halo["r"]))
    # Equal-number bins: V_max of a 1000-particle halo is noise in logarithmic ones.
    prof = pynbody.analysis.profile.Profile(halo, ndim=3, type="equaln", nbins=max(len(r) // 16, 4))
    edge = np.asarray(prof["bin_edges"].in_units("kpc") if hasattr(prof["bin_edges"], "in_units") else prof["bin_edges"])[1:]
    vc = np.sqrt(G_KPC * np.asarray(prof["mass_enc"].in_units("Msol")) / edge)
    peak = int(np.argmax(vc))
    halo_out = {
        "m_vir_msun": m_vir, "log_m_vir": math.log10(m_vir), "r_vir_kpc": r_vir, "m_200c_msun": m200, "r_200c_kpc": r200, "m_500c_msun": m500,
        "r_500c_kpc": r500, "v_max_kms": float(vc[peak]), "r_max_kpc": float(edge[peak]),
        "c_vir": float(np.clip(2.1626 * r_vir / edge[peak], 2.0, 30.0)), "v_rms_kms": float(np.sqrt(np.mean(np.asarray(halo["v2"])))),
        "spin_bullock": float(pynbody.analysis.angmom.spin_parameter(halo))}
    return {"package": "pynbody", "version": _version("pynbody"), "display": {"host_halo": halo_out}, "conventions": {},
            "builtin": {
                **dict.fromkeys(("halos", "particles", "fof_3d_group_count", "total_halos_found", "subhalo_count", "subhalo_mass_fraction", "host_halo.n_particles",
                                 "host_halo.bound_fraction", "host_halo.position_kpc", "host_halo.velocity_kms"), "halo finder and subhalos"),
                **dict.fromkeys(("mah_track", "trees_summary"), "merger history"), **dict.fromkeys(("shmf", "shmf_slope_alpha"), "subhalo mass function"),
                **dict.fromkeys(("host_halo.spin_peebles", "host_halo.virial_ratio"), "Peebles spin and virial ratio")}}


def _lab_pynbody(inp: dict[str, Any]) -> dict[str, Any]:
    import numpy as np
    import pynbody

    rng = np.random.default_rng(20131)
    m200, r200, rs = 10.0 ** inp["log_m200_msun"], inp["r200_kpc"], inp["r200_kpc"] / inp["concentration"]
    mstar, bt, rd, ab = 10.0 ** inp["log_mstar_msun"], inp["bulge_fraction"], inp["disk_scale_kpc"], inp["bulge_scale_kpc"]
    mgas, rg = inp["m_gas_msun"], inp["r_gas_kpc"]
    n_dm, n_star, n_gas = 300_000, 300_000, 100_000
    f_c = _nfw_f(inp["concentration"])

    def isotropic(r: Any) -> Any:
        cos_t, ph = rng.uniform(-1, 1, len(r)), rng.uniform(0, 2 * math.pi, len(r))
        sin_t = np.sqrt(1 - cos_t**2)
        return np.column_stack([r * sin_t * np.cos(ph), r * sin_t * np.sin(ph), r * cos_t])

    def disk(n: int, scale: float) -> Any:
        r, ph = rng.gamma(2.0, scale, n), rng.uniform(0, 2 * math.pi, n)
        # The built-in disc is a thin sheet; a height of a tenth of its scale length keeps it a disc of particles.
        z = 0.1 * scale * np.arctanh(rng.uniform(-0.9999, 0.9999, n))
        return np.column_stack([r * np.cos(ph), r * np.sin(ph), z])

    x = np.geomspace(1e-5, inp["concentration"], 4000)
    r_dm = np.interp(rng.uniform(0, 1, n_dm), (np.log1p(x) - x / (1 + x)) / f_c, x) * rs
    n_b = int(round(n_star * bt))
    root = np.sqrt(rng.uniform(0, 0.99, n_b))
    pos = {"dm": isotropic(r_dm), "star": np.vstack([disk(n_star - n_b, rd), isotropic(ab * root / (1 - root))]), "gas": disk(n_gas, rg)}
    grid, vgrid = np.array(inp["r_grid_kpc"]), np.array(inp["v_circ_kms"])
    v_at = lambda xyz: np.interp(np.hypot(xyz[:, 0], xyz[:, 1]), grid, vgrid)  # noqa: E731

    def spin(xyz: Any, v: Any) -> Any:
        rc = np.maximum(np.hypot(xyz[:, 0], xyz[:, 1]), 1e-6)
        return np.column_stack([-v * xyz[:, 1] / rc, v * xyz[:, 0] / rc, np.zeros(len(rc))])

    v200 = math.sqrt(G_KPC * m200 / r200)
    rc_dm = np.hypot(pos["dm"][:, 0], pos["dm"][:, 1])
    vel = {"dm": spin(pos["dm"], np.full(n_dm, inp["spin_lambda"] * math.sqrt(2) * v200 * r200 / rc_dm.mean())) + rng.normal(0, 0.6 * v200, (n_dm, 3)),
           "gas": spin(pos["gas"], v_at(pos["gas"])) + rng.normal(0, inp["sigma_gas_kms"], (n_gas, 3))}
    vs = spin(pos["star"], v_at(pos["star"]))
    vs[n_star - n_b:] = rng.normal(0, 0.5 * vgrid.max(), (n_b, 3))
    vel["star"] = vs
    tilt = math.radians(inp["gas_star_misalignment_deg"])
    rot = np.array([[1, 0, 0], [0, math.cos(tilt), -math.sin(tilt)], [0, math.sin(tilt), math.cos(tilt)]])
    pos["gas"], vel["gas"] = pos["gas"] @ rot.T, vel["gas"] @ rot.T
    box = np.array(inp["rotation_matrix"])  # the halo's frame -> the simulation box, undone by the alignment below
    mass = {"dm": np.full(n_dm, m200 / n_dm), "star": np.full(n_star, mstar / n_star), "gas": np.full(n_gas, mgas / n_gas)}
    s = _pynbody_snap({f: (pos[f] @ box, vel[f] @ box, mass[f]) for f in ("dm", "star", "gas")},
                      {"omega_m": inp["omega_m"], "omega_l": inp["omega_l"], "h": inp["h"], "z": inp["redshift"]})

    ball = pynbody.filt.Sphere(f"{inp['align_radius_kpc']} kpc")
    j = {f: np.asarray(pynbody.analysis.angmom.ang_mom_vec(getattr(s, f)[ball]).in_units("Msol kpc km s**-1")) / float(getattr(s, f)[ball]["mass"].sum()) for f in ("star", "gas")}
    cos_j = float(np.dot(j["star"], j["gas"]) / (np.linalg.norm(j["star"]) * np.linalg.norm(j["gas"])))
    face_on = pynbody.analysis.angmom.calc_faceon_matrix(j["star"])
    s.rotate(np.asarray(face_on))
    _, axes, _, _ = pynbody.analysis.halo.shape(s.star[ball], nbins=1, rmin=0.0, rmax=inp["align_radius_kpc"], ndim=3)
    a = np.sort(np.ravel(np.asarray(axes, dtype=float)))[::-1]
    ba, ca = float(a[1] / a[0]), float(a[2] / a[0])
    r200_m, _ = _so(s, 200.0)
    halo = s.dm[pynbody.filt.Sphere(f"{r200} kpc")]

    ratio = grid[1] / grid[0]
    edges = np.append(grid / math.sqrt(ratio), grid[-1] * math.sqrt(ratio))
    prof3 = pynbody.analysis.profile.Profile(s.dm, ndim=3, bins=edges)
    prof2 = {f: pynbody.analysis.profile.Profile(getattr(s, f), ndim=2, bins=edges) for f in ("star", "gas")}
    comps = {"dm": s.dm, "disk": s.star[: n_star - n_b], "bulge": s.star[n_star - n_b:], "gas": s.gas}
    # midplane_rot_curve works with G = 1 in the snapshot's own units
    v2 = {k: G_KPC * np.maximum(np.asarray(pynbody.gravity.midplane_rot_curve(c, grid, eps=0.05), dtype=float), 0.0) ** 2 for k, c in comps.items() if len(c)}
    v2.setdefault("bulge", 0 * grid)
    vc = np.sqrt(sum(v2.values()))
    dln = np.gradient(np.log(np.maximum(vc, 1e-3)), np.log(grid))
    kappa = np.sqrt(np.clip(2 * (1 + dln), 0.5, 4.5)) * vc / grid
    peak = int(np.argmax(vc))
    half = float(np.median(np.asarray(s.star["r"])))
    display = {
        "r200_kpc": r200_m, "v200_kms": math.sqrt(G_KPC * float(s[pynbody.filt.Sphere(f"{r200_m} kpc")]["mass"].sum()) / r200_m),
        "v_max_kms": float(vc[peak]), "r_vmax_kpc": float(grid[peak]), "r_half_star_kpc": half,
        "alignment": {"j_star_kpc_kms": float(np.linalg.norm(j["star"])), "j_gas_kpc_kms": float(np.linalg.norm(j["gas"])),
                      "gas_star_misalignment_deg": math.degrees(math.acos(min(cos_j, 1.0))), "axis_ratio_ba": ba, "axis_ratio_ca": ca,
                      "triaxiality": (1 - ba**2) / max(1 - ca**2, 1e-6), "spin_lambda": float(pynbody.analysis.angmom.spin_parameter(halo))},
        "radial_profile": _rows(r_kpc=grid, rho_dm_msun_kpc3=prof3["density"].in_units("Msol kpc**-3"),
                                sigma_star_msun_kpc2=prof2["star"]["density"].in_units("Msol kpc**-2"),
                                sigma_gas_msun_kpc2=prof2["gas"]["density"].in_units("Msol kpc**-2"), v_circ_kms=vc,
                                **{f"v_{k}_kms": np.sqrt(v) for k, v in v2.items()}, kappa_inv_gyr=kappa * KMS_GYR_TO_KPC)}
    return {"package": "pynbody", "version": _version("pynbody"), "display": display, "conventions": {
                "alignment.axis_ratio_ca": f"stars within {inp['align_radius_kpc']:g} kpc, disc height {0.1 * rd:.2g} kpc"},
            "builtin": {"circularity": "circularity", "tangos_track": "merger tree", "alignment.rotation_matrix": "rotation matrix", **dict.fromkeys(
                (*(f"radial_profile.{c}" for c in ("toomre_q_eff", "toomre_q_gas", "toomre_q_star", "sigma_sfr_msun_yr_kpc2")), "min_toomre_q", "sfr_total_msun_yr",
                 "depletion_time_gyr"), "Toomre Q and star formation")}}


# --------------------------------------------------------------------------- sightline (yt, Trident, SALSA)


def _lab_trident(inp: dict[str, Any]) -> dict[str, Any]:
    import tempfile

    import numpy as np
    import trident
    import yt
    from astropy.convolution import Gaussian1DKernel, convolve

    yt.set_log_level(50)
    z, m_h = inp["redshift"], 1.6726219e-24
    ray_in, ions = inp["ray"], inp["ions"]
    dl = np.array(ray_in["dl_kpc"])
    n = len(dl)
    nh, temp = 10.0 ** np.array(ray_in["log_nh_cm3"]), 10.0 ** np.array(ray_in["log_t_k"])
    v_los = np.array(ray_in["v_los_kms"])
    length, x_mid = float(dl.sum()), np.cumsum(dl) - 0.5 * dl
    arr = yt.YTArray
    # The light ray itself, one cell per step of the window's ray panel, stored as Trident stores its own rays.
    data = {"density": arr(nh * m_h, "g/cm**3"), "temperature": arr(temp, "K"), "metallicity": arr(10.0 ** np.array(ray_in["log_z_zsun"]), "Zsun"),
            "dl": arr(dl, "kpc"), "l": arr(x_mid, "kpc"), "velocity_los": arr(v_los, "km/s"), "redshift": np.full(n, z),
            "redshift_eff": (1.0 + z) * (1.0 + v_los / 299792.458) - 1.0, **{i["field"]: arr(i["n_cm3"], "cm**-3") for i in ions},
            "x": arr(x_mid, "kpc"), "dx": arr(dl, "kpc"), **{k: arr(np.full(n, 0.5 * length), "kpc") for k in ("y", "z")},
            **{k: arr(np.full(n, length), "kpc") for k in ("dy", "dz")}}
    c_kms, vel = 299792.458, np.array(inp["velocity_kms"])
    ldb = trident.LineDatabase("lines.txt")
    for ion in ions:
        if ion["custom_line"]:
            ldb.add_line(ion["element"], ion["ion_state"], ion["rest_wave_a"], ion["gamma"], ion["f_osc"], field=ion["field"], identifier=ion["line"])
    summaries: list[dict[str, Any]] = []
    absorbers: list[dict[str, Any]] = []
    display: dict[str, Any] = {}
    builtin = {"ray_samples": "gas model along the ray and ion fractions"}
    with tempfile.TemporaryDirectory(prefix="hs-trident-") as tmp:
        path = os.path.join(tmp, "ray.h5")
        edges = {"domain_left_edge": arr(np.zeros(3), "kpc"), "domain_right_edge": arr(np.full(3, length), "kpc")}
        yt.save_as_dataset({"current_time": 0.0, "current_redshift": z, "cosmological_simulation": 0.0, "periodicity": [True] * 3, **edges}, path, data,
                           field_types=dict.fromkeys(data, "grid"), extra_attrs={"data_type": "yt_light_ray", "dimensionality": 3})
        ray = yt.load(path)
        ray.domain_left_edge, ray.domain_right_edge = ray.domain_left_edge.to("code_length"), ray.domain_right_edge.to("code_length")
        cells = ray.all_data()
        for k, ion in enumerate(ions):
            ldb.lines_subset = []  # parse_subset adds to what it found before
            rest = float(ldb.parse_subset([ion["line"]])[0].wavelength)  # Trident's: a few km/s from the built-in table's
            obs = rest * (1.0 + z)
            # Trident samples broad lines at the left edge of a bin and averages narrow ones over it: with bins of a tenth
            # of a pixel the two agree to 0.1 km/s.
            step = 0.1 * obs * (vel[1] - vel[0]) / c_kms
            sg = trident.SpectrumGenerator(lambda_min=obs * (1 + vel[0] / c_kms), lambda_max=obs * (1 + vel[-1] / c_kms), dlambda=step, line_database=ldb)
            sg.make_spectrum(ray, lines=[ion["line"]], ly_continuum=False)
            v = c_kms * ((np.asarray(sg.lambda_field, float) + 0.5 * step) / obs - 1.0)
            tau = np.interp(vel, v, np.asarray(sg.tau_field, float))
            flux = np.exp(-tau)
            col = float((cells[("grid", ion["field"])].to("cm**-3") * cells[("grid", "dl")].to("cm")).sum())
            dv, tot = vel[1] - vel[0], float(tau.sum())
            cum = np.cumsum(tau) / max(tot, 1e-300)
            summaries.append({**ion["summary"], "rest_wave_angstrom": rest, "obs_wave_angstrom": obs, "log_n_cm2": math.log10(max(col, 1e8)), "ew_rest_ma": float((1 - flux).sum() * dv / c_kms * rest * 1000),
                              "v_cen_kms": float((tau * vel).sum() / tot) if tot > 0 else 0.0, "max_tau": float(tau.max()), "saturated": bool(tau.max() > 3.0),
                              "dv90_kms": float(vel[np.searchsorted(cum, 0.95)] - vel[np.searchsorted(cum, 0.05)]) if tot > 1e-6 else 0.0})
            if k == 0:
                sigma = inp["lsf_fwhm_kms"] / 2.354820045 / dv
                conv = convolve(flux, Gaussian1DKernel(max(sigma, 0.2)), boundary="extend")
                noise = np.random.default_rng(int(inp["seed"]) % 2**32).normal(0.0, 1.0 / inp["snr"], len(vel))
                display["spectrum"] = {"rest_wave_angstrom": rest, "obs_wave_angstrom": obs, "wavelength_angstrom": _floats(obs * (1 + vel / c_kms)), "tau": _floats(tau), "flux_raw": _floats(flux), "flux_convolved": _floats(conv), "flux_noisy": _floats(np.clip(conv + noise, -0.15, 1.35))}
        display["ion_summaries"] = summaries
        try:
            import mpi4py

            # salsa imports MPI for its catalogues; starting it aborts the process inside a batch job.
            mpi4py.rc.initialize = mpi4py.rc.finalize = False
            import salsa

            done: list[str] = []
            for ion in ions:
                ext = salsa.SPICEAbsorberExtractor(ray, ion_name=ion["ion"], absorber_min=inp["min_log_n"], frac=0.8)
                ext.load_ray(ray)  # not the path: salsa would reopen it without the edges set above
                table = ext.get_current_absorbers()
                for row, (lo, hi) in zip([] if table is None else table, ext.features):
                    w = np.asarray(ion["n_cm3"][lo:hi]) * dl[lo:hi]
                    mean = lambda v, _w=w, _s=slice(lo, hi): float(np.average(np.asarray(v)[_s], weights=_w))  # noqa: E731
                    t_mean, log_n = mean(ray_in["log_t_k"]), math.log10(row["col_dens"].to_value("cm-2"))
                    absorbers.append({
                        "absorber_id": len(absorbers) + 1, "ion": ion["ion"], "log_n_cm2": log_n, "v_cen_kms": float(row["delta_v"].to_value("km/s")),
                        "b_doppler_kms": math.sqrt(2 * 1.380649e-16 * 10**t_mean / (ion["mass_amu"] * 1.66053907e-24)) / 1e5,
                        "ew_rest_ma": min(8.85e-13 * ion["f_osc"] * ion["rest_wave_a"] ** 2 * 1e-8 * 10**log_n * 1000, summaries[len(done)]["ew_rest_ma"]),
                        "l_kpc": mean(x_mid) + inp["l_start_kpc"], "log_t_k": t_mean, "log_nh_cm3": mean(ray_in["log_nh_cm3"]), "log_z_zsun": mean(ray_in["log_z_zsun"])})
                done.append(ion["ion"])
            display["salsa_absorbers"] = absorbers
        except Exception as exc:  # noqa: BLE001
            print(f"salsa: {type(exc).__name__}: {exc}", file=sys.stderr)
            builtin["salsa_absorbers"] = "absorber list"

    # The map: the smooth halo (no sightline clouds) on a cube, seen by yt.
    m = inp["map"]
    nx, half = m["nx"], 0.5 * m["width_kpc"]
    ax = (np.arange(nx) + 0.5) / nx * 2 * half - half
    r = np.sqrt(ax[:, None, None] ** 2 + ax[None, :, None] ** 2 + ax[None, None, :] ** 2)
    g = np.array(m["r_kpc"])
    smooth = {k: 10.0 ** np.interp(r, g, m[k]) for k in ("log_nh_cm3", "log_t_k", "log_z_zsun")}
    dm = yt.load_uniform_grid({"density": (smooth["log_nh_cm3"] * m_h, "g/cm**3"), "temperature": (smooth["log_t_k"], "K"), "metallicity": (smooth["log_z_zsun"], "Zsun")},
                              (nx, nx, nx), length_unit="kpc", bbox=np.array([[-half, half]] * 3))
    dm.add_field(("gas", "n_h"), function=lambda field, data: data[("gas", "density")] / dm.quan(m_h, "g"), sampling_type="cell", units="cm**-3")
    kind = m["plot_type"]
    f = m["field"].lower()
    name = ("gas", "temperature") if "temp" in f else ("gas", "metallicity") if "metal" in f else ("gas", "n_h")
    unit = {"temperature": "K", "metallicity": "Zsun", "n_h": "cm**-3"}[name[1]]
    if kind == "phase_plot":
        pr = yt.create_profile(dm.all_data(), [("gas", "n_h"), ("gas", "temperature")], [("gas", "cell_mass")], n_bins=nx, weight_field=None, fractional=True,
                               extrema={("gas", "n_h"): (10.0 ** m["x_min"], 10.0 ** m["x_max"]), ("gas", "temperature"): (10.0 ** m["y_min"], 10.0 ** m["y_max"])})
        values = np.log10(np.asarray(pr[("gas", "cell_mass")], float).T + 1e-4)
    else:
        if kind == "slice":
            src, u = dm.slice("z", 0.0), unit
        elif name[1] == "n_h":
            src, u = dm.proj(name, "z"), "cm**-2"
        else:
            src, u = dm.proj(name, "z", weight_field=("gas", "density")), unit
        values = np.log10(np.maximum(np.asarray(src.to_frb((2 * half, "kpc"), nx)[name].to(u), float), 1e-99))
    display["preview_map"] = {"values": _floats(values), "v_min": float(values.min()), "v_max": float(values.max())}
    versions = f"yt {_version('yt')}, trident {_version('trident')}"
    return {"package": "yt+trident", "version": versions, "display": display, "builtin": builtin, "conventions": {
        "ion_summaries": "thermal widths",
        "preview_map": "smooth halo", "salsa_absorbers.ew_rest_ma": "linear, at most the whole line"}}


# --------------------------------------------------------------------------- galaxy SED (bagpipes)


def _lab_bagpipes(inp: dict[str, Any]) -> dict[str, Any]:
    import tempfile

    import numpy as np

    with contextlib.redirect_stdout(sys.stderr):
        import bagpipes as pipes
        from bagpipes import utils as bu

    q, z = inp["request"], float(inp["request"]["redshift"])
    delayed = "delayed" in q["sfh_kind"]
    sfh: dict[str, Any] = {"massformed": q["log10_mass_formed"], "metallicity": q["metallicity_zsun"], "tau": q["tau_gyr"]}
    sfh.update({"age": q["age_gyr"]} if delayed else {"alpha": q["alpha"], "beta": q["beta"]})
    dust: dict[str, Any] = {"type": "Calzetti" if q["dust_law"] == "calzetti" else "Salim", "Av": q["av_mag"], "eta": q["dust_eta"]}
    if dust["type"] == "Salim":
        dust.update(delta=q["salim_delta"], B=q["salim_bump"])
    comp: dict[str, Any] = {"redshift": z, ("delayed" if delayed else "dblplaw"): sfh, "dust": dust}
    if q["velocity_dispersion_kms"] > 0:
        comp["veldisp"] = q["velocity_dispersion_kms"]
    if q["include_nebular"]:
        comp["nebular"] = {"logU": q["log_u"]}
    rest = np.array([p["lambda_rest_a"] for p in inp["spectrum"]])
    wavs = rest * (1.0 + z)
    with tempfile.TemporaryDirectory(prefix="hs-bagpipes-") as tmp:
        filters = []
        for p in inp["photometry"]:  # the built-in model's top-hat bands
            lo, hi = ((p["lambda_eff_um"] + k * 0.5 * p["bandwidth_um"]) * 1e4 for k in (-1, 1))
            filters.append(os.path.join(tmp, f"{p['band']}.txt"))
            np.savetxt(filters[-1], [[lo - 1, 0], [lo, 1], [hi, 1], [hi + 1, 0]])
        with contextlib.redirect_stdout(sys.stderr):
            hdelta = {"name": "hdelta", "type": "EW", "continuum": [[4041.6, 4079.75], [4128.5, 4161.0]], "feature": [4083.5, 4122.25]}
            make = lambda c: pipes.model_galaxy(c, filt_list=filters, spec_wavs=wavs, spec_units="mujy", phot_units="mujy")  # noqa: E731
            mod = make(comp)
            index = pipes.model_galaxy(comp, index_list=[hdelta])  # Bagpipes takes no spec_wavs with an index
            bare = make({**comp, "dust": {**dust, "Av": 0.0}})
            stars = make({k: v for k, v in comp.items() if k != "nebular"}) if q["include_nebular"] else mod
    if mod.sfh.unphysical:
        raise ValueError("bagpipes calls this star formation history unphysical (older than the universe)")
    flux, star, intr = mod.spectrum[:, 1], stars.spectrum[:, 1], bare.spectrum[:, 1]
    full_rest, full = np.asarray(mod.wavelengths, float), np.asarray(mod.spectrum_full, float)  # f_lambda

    def mean(lo: float, hi: float, y: Any = None) -> float:
        k = (full_rest >= lo) & (full_rest <= hi)
        return float(np.mean((full if y is None else y)[k]))

    nu = full * full_rest**2
    ew = {}
    for key, line in (("ew_halpha_angstrom", "H  1  6562.80A"), ("ew_oiii_5007_angstrom", "O  3  5006.84A")):  # Cloudy's names
        ew[key] = 0.0
        if q["include_nebular"]:
            lam = float(line.split()[-1][:-1])
            cont = float(np.interp(lam, full_rest, np.asarray(stars.spectrum_full, float)))
            ew[key] = float(mod.line_fluxes[line]) / cont / (1.0 + z) if cont > 0 else 0.0
    h = mod.sfh
    t_uni, m_star, m_form = float(h.age_of_universe) / 1e9, float(h.stellar_mass), float(h.formed_mass)
    t = np.array([p["cosmic_time_gyr"] for p in inp["sfh"]])
    look = np.maximum(t_uni - t * t_uni / inp["cosmic_age_gyr"], 0.0)
    sfr = np.interp(look * 1e9, h.ages, h.sfh)
    order = np.argsort(-np.asarray(h.ages))
    cum = np.cumsum((h.sfh * h.age_widths)[order]) / (h.sfh * h.age_widths).sum()
    frac = np.interp(-look * 1e9, -np.asarray(h.ages)[order], cum)
    peak = int(np.argmax(sfr))
    after = [i for i in range(peak + 1, len(sfr)) if sfr[i] <= 0.1 * sfr[peak]]
    t_q = (look[peak] - look[after[0]]) if after else look[peak]
    sfr100, nsfr, mw = float(h.sfr), 10.0 ** float(h.nsfr) if h.sfr > 0 else 0.0, float(h.mass_weighted_age)
    state = ("Post-Starburst" if mw < 1.5 and t_q < 0.6 else "Quiescent") if nsfr < 0.1 else "Green Valley" if nsfr < 0.4 else "Star-Forming"
    # The mock observation keeps the noise draws of the built-in one, about the bagpipes model.
    snr_s, snr_p = q["spec_snr"], q["phot_snr"]
    draw = lambda p, a, b, e: (p[a] - p[b]) / p[e]  # noqa: E731
    e_s, e_p = np.maximum(flux / snr_s, 1e-4), np.maximum(mod.photometry / snr_p, 1e-4)
    z_s = np.array([draw(p, "flux_obs_ujy", "flux_model_ujy", "flux_err_ujy") for p in inp["spectrum"]])
    z_p = np.array([draw(p, "flux_obs_ujy", "flux_model_ujy", "flux_err_ujy") for p in inp["photometry"]])
    ab = lambda f: 23.9 - 2.5 * np.log10(np.maximum(f, 1e-12))  # noqa: E731
    phot = np.asarray(mod.photometry, float)
    obs_p = np.maximum(phot + z_p * e_p, 1e-6)
    chi_s, chi_p = float((z_s**2).sum()), float((((obs_p - phot) / e_p) ** 2).sum())
    display = {
        "sfh": _rows(cosmic_time_gyr=t_uni - look, lookback_time_gyr=look, sfr_msun_yr=sfr, cumulative_mass_fraction=np.clip(frac, 0, 1)),
        "spectrum": _rows(lambda_obs_um=wavs * 1e-4, lambda_rest_a=rest, flux_model_ujy=flux, flux_intrinsic_ujy=intr, nebular_flux_ujy=np.maximum(flux - star, 0.0),
                          flux_err_ujy=e_s, flux_obs_ujy=np.maximum(flux + z_s * e_s, 0.0)),
        "photometry": [{**{k: p[k] for k in ("band", "filter_file", "lambda_eff_um", "bandwidth_um")}, "flux_model_ujy": float(m), "flux_err_ujy": float(e), "flux_obs_ujy": float(o),
                        "ab_mag_model": float(ab(m)), "ab_mag_obs": float(ab(o)), "residual_sigma": float((o - m) / e)} for p, m, e, o in zip(inp["photometry"], phot, e_p, obs_p)],
        "summary": {
            "cosmic_age_gyr": t_uni, "luminosity_distance_mpc": float(np.interp(z, bu.z_array, bu.ldist_at_z)), "log10_mstar_msun": m_star, "log10_mass_formed_msun": m_form,
            "return_fraction": 1.0 - 10.0 ** (m_star - m_form), "mass_weighted_age_gyr": mw, "formation_redshift": float(np.interp(float(h.tform), bu.age_at_z[::-1], bu.z_array[::-1])),
            "sfr_100myr_msun_yr": sfr100, "log10_ssfr_yr": float(h.ssfr) if h.sfr > 0 else -99.0, "normalized_sfr": nsfr, "quenching_timescale_gyr": max(float(t_q), 0.05), "quenching_state": state,
            "dn4000": mean(4000, 4100, nu) / mean(3850, 3950, nu),
            "hdelta_a_angstrom": float(index.indices[0]), **ew,
            "uv_beta_slope": math.log(np.interp(2500, full_rest, full) / np.interp(1500, full_rest, full)) / math.log(2500 / 1500),
            "chi2_spec": chi_s, "chi2_phot": chi_p, "chi2_reduced": (chi_s + chi_p) / max(len(flux) + len(phot) - 7, 1)}}
    return {"package": "bagpipes", "version": _version("bagpipes"), "display": display, "builtin": {"posterior": "posterior"}, "conventions": {}}


# --------------------------------------------------------------------------- source extraction (sep)


def _lab_sep(inp: dict[str, Any]) -> dict[str, Any]:
    import numpy as np
    import sep

    q, res = inp["request"], inp["result"]
    h, w = res["height"], res["width"]
    img = np.ascontiguousarray(np.array(res["image"], dtype=np.float64).reshape(h, w))
    size = int(np.clip(q["back_size"], 8, min(w, h)))
    filt = int(q["back_filtersize"]) | 1
    bkg = sep.Background(img, bw=size, bh=size, fw=filt, fh=filt)
    back, rms = bkg.back(), bkg.rms()
    sub = img - back
    gain = float(q["gain"])
    obj, seg = sep.extract(sub, float(q["detect_thresh"]), err=rms, minarea=int(q["min_area"]), gain=gain, segmentation_map=True,
                           deblend_nthresh=int(q["deblend_nthresh"]), deblend_cont=float(q["deblend_mincont"]))
    order = np.argsort(-obj["flux"])  # brightest first, like the built-in table
    ids = order + 1
    k = float(q["kron_k"])
    x, y, a, b, th = (obj[c][order] for c in ("x", "y", "a", "b", "theta"))
    rows: list[dict[str, Any]] = []
    if len(order):
        kron, f_kron = sep.kron_radius(sub, x, y, a, b, th, 6.0, seg_id=ids, segmap=seg)
        kron = np.maximum(np.nan_to_num(kron), float(q["kron_min_radius"]) / k)
        flux, err, f_sum = sep.sum_ellipse(sub, x, y, a, b, th, k * kron, err=rms, gain=gain, subpix=1, seg_id=ids, segmap=seg)
        half, _ = sep.flux_radius(sub, x, y, np.minimum(6.0 * a, 0.5 * min(w, h)), 0.5, normflux=flux, seg_id=ids, segmap=seg, subpix=5)
        peak = obj["peak"][order]
        cx, cy = np.clip(np.rint(x).astype(int), 0, w - 1), np.clip(np.rint(y).astype(int), 0, h - 1)
        flags = obj["flag"][order] | f_kron | f_sum
        cols = _rows(x=x, y=y, a_px=a, b_px=b, theta_deg=np.degrees(th), ellipticity=1 - b / a, kron_radius=kron, kron_a_px=k * kron * a, kron_b_px=k * kron * b,
                     flux_auto=flux, fluxerr_auto=err, mag_auto=float(q["mag_zeropoint"]) - 2.5 * np.log10(np.maximum(flux, 1e-6)), half_light_radius_px=half,
                     peak_flux=peak, peak_snr=peak / rms[cy, cx])
        rows = [{"id": i + 1, **c, "iso_area_px": int(n), "flags": int(f), "deblended": bool(f & sep.OBJ_MERGED)}
                for i, (c, n, f) in enumerate(zip(cols, obj["npix"][order], flags))]
    relabel = np.zeros(len(obj) + 1, dtype=int)
    relabel[ids] = np.arange(1, len(ids) + 1)
    ny, nx = res["mesh_ny"], res["mesh_nx"]
    at = np.ix_(np.clip(((np.arange(ny) + 0.5) * size).astype(int), 0, h - 1), np.clip(((np.arange(nx) + 0.5) * size).astype(int), 0, w - 1))
    display = {"sextractor": {
        "global_back": float(bkg.globalback), "global_rms": float(bkg.globalrms), "background_2d": _floats(back), "sub_image": _floats(sub), "mesh_back": _floats(back[at]),
        "mesh_rms": _floats(rms[at]), "segmap": [int(v) for v in relabel[seg].ravel()], "sources": rows, "n_detected": len(rows), "n_deblended": sum(r["deblended"] for r in rows)}}
    return {"package": "sep", "version": _version("sep"), "display": display, "builtin": {"eazy": "photometric redshifts"}, "conventions": {}}


LABS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "galpy-gala": _lab_galpy,
    "galax": _lab_galax,
    "halox": _lab_halox,
    "rockstar": _lab_rockstar,
    "pynbody-tangos": _lab_pynbody,
    "trident-yt": _lab_trident,
    "bagpipes": _lab_bagpipes,
    "eazy-sextractor": _lab_sep,
}


def _reject(token: str) -> Any:
    raise ValueError(f"non-finite number in the request: {token}")


def _check_finite(obj: Any, path: str = "") -> None:
    if isinstance(obj, float) and not math.isfinite(obj):
        raise ValueError(f"the package gave a value that is not finite for {path}")
    for k, v in obj.items() if isinstance(obj, dict) else enumerate(obj) if isinstance(obj, list) else ():
        _check_finite(v, f"{path}.{k}" if path else str(k))


def run(payload: dict[str, Any]) -> dict[str, Any]:
    lab = payload.get("lab")
    if lab not in LABS or not isinstance(payload.get("input"), dict):
        raise ValueError(f"unknown lab or missing input: {lab}")
    out = LABS[lab](payload["input"])
    _check_finite(out["display"])
    return {"ok": True, "engine_mode": "upstream", "upstream_version": out["version"], **out}


def main() -> int:
    real = sys.stdout
    warnings.filterwarnings("ignore")
    try:
        with contextlib.redirect_stdout(sys.stderr):
            raw = sys.stdin.read(MAX_STDIN + 1)
            if len(raw) > MAX_STDIN:
                raise ValueError("request is too large")
            result = run(json.loads(raw, parse_constant=_reject))
    except Exception as exc:  # the caller falls back to the preview and shows this reason
        msg = str(exc).replace(os.path.expanduser("~"), "~")[:300]
        result = {"ok": False, "engine_mode": "builtin_preview", "error": f"{type(exc).__name__}: {msg}"}
        print(f"upstream_lab_worker: {type(exc).__name__}", file=sys.stderr)
    real.write(json.dumps(result, allow_nan=False))
    real.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
