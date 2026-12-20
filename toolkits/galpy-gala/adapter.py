"""galpy / gala lab adapter: 3D orbit integration, Staeckel action-angles, and tidal streams.

`compute` is the whole science path and imports only stdlib, numpy, astropy, and galpy / gala.
The exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(ic_path, opt, log=print, _plot_data=None):
    """Integrate 3D Galactic orbits, compute rotation curve, actions, or tidal stream via galpy/gala."""
    import csv
    import importlib.metadata as meta
    import math
    from pathlib import Path
    import numpy as np

    engine = str(opt["engine"]).strip().lower()
    if engine not in ("galpy", "gala"):
        raise ValueError(f"Unsupported dynamics engine {engine!r}; expected 'galpy' or 'gala'")

    workflow = str(opt["workflow"]).strip().lower()
    if workflow not in ("actions", "orbit", "stream"):
        raise ValueError(f"Unsupported workflow {workflow!r}; expected 'actions', 'orbit', or 'stream'")

    t_total_gyr = float(opt["t_total_gyr"])
    n_steps = int(opt["n_steps"])
    if not math.isfinite(t_total_gyr) or t_total_gyr <= 0.0 or t_total_gyr > 25.0:
        raise ValueError(f"t_total_gyr ({t_total_gyr}) must be finite and within (0, 25] Gyr")
    if n_steps < 10 or n_steps > 20000:
        raise ValueError(f"n_steps ({n_steps}) must be within [10, 20000]")

    bulge_mass = float(opt["bulge_mass_1e10"]) * 1.0e10
    bulge_a = float(opt["bulge_a_kpc"])
    disk_mass = float(opt["disk_mass_1e10"]) * 1.0e10
    disk_a = float(opt["disk_a_kpc"])
    disk_b = float(opt["disk_b_kpc"])
    halo_mass = float(opt["halo_mass_1e10"]) * 1.0e10
    halo_rs = float(opt["halo_rs_kpc"])
    halo_c = float(opt["halo_c"])
    prog_mass = float(opt["progenitor_mass_msun"])
    n_stream = int(opt["n_stream_particles"])
    seed = int(opt["seed"])

    for pname, val in (
        ("bulge_mass_1e10", bulge_mass),
        ("bulge_a_kpc", bulge_a),
        ("disk_mass_1e10", disk_mass),
        ("disk_a_kpc", disk_a),
        ("disk_b_kpc", disk_b),
        ("halo_mass_1e10", halo_mass),
        ("halo_rs_kpc", halo_rs),
        ("halo_c", halo_c),
        ("progenitor_mass_msun", prog_mass),
    ):
        if not math.isfinite(val):
            raise ValueError(f"Parameter {pname!r} must be finite")

    if bulge_mass < 0.0 or disk_mass < 0.0 or halo_mass < 0.0:
        raise ValueError("Potential component masses must be non-negative")
    if bulge_mass + disk_mass + halo_mass <= 0.0:
        raise ValueError("At least one Galactic potential component must have positive mass")
    if bulge_a <= 0.0 or disk_a <= 0.0 or disk_b <= 0.0 or halo_rs <= 0.0:
        raise ValueError("Potential scale radii must be strictly positive (> 0)")
    if halo_c <= 1.0:
        raise ValueError(f"halo_c ({halo_c}) must be > 1.0")
    if workflow == "stream":
        if prog_mass <= 0.0:
            raise ValueError("progenitor_mass_msun must be > 0 for tidal stream generation")
        if n_stream < 4:
            raise ValueError("n_stream_particles must be >= 4")

    if engine == "galpy":
        try:
            import astropy.units as u
            import galpy
            import galpy.df as galpy_df
            from galpy.actionAngle import actionAngleStaeckel, estimateDeltaStaeckel
            from galpy.orbit import Orbit
            from galpy.potential import (
                HernquistPotential,
                MiyamotoNagaiPotential,
                NFWPotential,
                evaluatePotentials,
                vcirc,
            )
            from galpy.util.conversion import get_physical
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'galpy' (or 'astropy'). Install the 'dyn' managed "
                "environment (or run: pip install galpy astropy)."
            ) from exc
        try:
            pkg_version = meta.version("galpy")
        except Exception:
            pkg_version = str(getattr(galpy, "__version__", "installed"))
    else:
        try:
            import astropy.units as u
            import gala
            import gala.dynamics as gd
            import gala.dynamics.actionangle as gaa
            import gala.dynamics.mockstream as ms
            import gala.potential as gp
            from gala.units import galactic
        except ImportError as exc:
            raise ImportError(
                "Missing upstream package 'gala' (or 'astropy'). Install the 'dyn' managed "
                "environment (or run: pip install gala astropy)."
            ) from exc
        try:
            pkg_version = meta.version("gala")
        except Exception:
            pkg_version = str(getattr(gala, "__version__", "installed"))

    # Parse initial conditions from uploaded table (Cartesian or ICRS) or from form options
    def _find_col(col_map, aliases):
        for a in aliases:
            if a in col_map:
                return col_map[a]
        return None

    def _parse_ic_file(path_str):
        p = Path(path_str)
        if not p.is_file():
            raise ValueError(f"Initial condition file not found: {p}")
        max_ic_rows = 64
        ext = p.suffix.lower().lstrip(".")
        if ext in ("fits", "fit"):
            from astropy.io import fits

            with fits.open(str(p), memmap=False) as hdul:
                thdu = next(
                    (h for h in hdul if getattr(h, "data", None) is not None and getattr(h, "columns", None) is not None),
                    None,
                )
                if thdu is None:
                    raise ValueError("FITS file contains no binary/ASCII table HDU")
                cols = [c.name for c in thdu.columns]
                n_total_rows = len(thdu.data)
                rows = [{c: row[c] for c in cols} for row in thdu.data[:max_ic_rows]]
        else:
            lines = [ln for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("#")]
            if len(lines) < 2:
                raise ValueError("Initial condition table must have a header row and at least one data row")
            if ext == "tsv" or ("\t" in lines[0] and "," not in lines[0]):
                reader = csv.DictReader(lines, delimiter="\t")
                cols = [c.strip() for c in (reader.fieldnames or []) if c]
                all_rows = [{(k or "").strip(): (v.strip() if isinstance(v, str) else v) for k, v in r.items()} for r in reader]
                n_total_rows = len(all_rows)
                rows = all_rows[:max_ic_rows]
            elif "," in lines[0]:
                reader = csv.DictReader(lines, delimiter=",")
                cols = [c.strip() for c in (reader.fieldnames or []) if c]
                all_rows = [{(k or "").strip(): (v.strip() if isinstance(v, str) else v) for k, v in r.items()} for r in reader]
                n_total_rows = len(all_rows)
                rows = all_rows[:max_ic_rows]
            else:
                cols = lines[0].split()
                data_lines = lines[1:]
                n_total_rows = len(data_lines)
                rows = []
                for ln in data_lines[:max_ic_rows]:
                    parts = ln.split()
                    if len(parts) < len(cols):
                        raise ValueError(f"Row has fewer columns than header: {ln!r}")
                    rows.append(dict(zip(cols, parts)))

        n_truncated = max(0, n_total_rows - max_ic_rows)
        if n_truncated > 0:
            log(f"Warning: truncated initial_conditions table from {n_total_rows} to {max_ic_rows} rows")

        if not rows:
            raise ValueError("Initial condition table contains no data rows")
        cmap = {c.lower().strip(): c for c in cols}
        cart = (
            _find_col(cmap, ("x", "x_kpc", "gx")),
            _find_col(cmap, ("y", "y_kpc", "gy")),
            _find_col(cmap, ("z", "z_kpc", "gz")),
            _find_col(cmap, ("vx", "vx_kms", "v_x", "u")),
            _find_col(cmap, ("vy", "vy_kms", "v_y", "v")),
            _find_col(cmap, ("vz", "vz_kms", "v_z", "w")),
        )
        icrs = (
            _find_col(cmap, ("ra", "ra_deg")),
            _find_col(cmap, ("dec", "dec_deg")),
            _find_col(cmap, ("dist", "dist_kpc", "distance", "d_kpc")),
            _find_col(cmap, ("pmra", "pm_ra_cosdec", "pmra_masyr")),
            _find_col(cmap, ("pmdec", "pm_dec", "pmdec_masyr")),
            _find_col(cmap, ("rv", "radial_velocity", "vlos", "rv_kms")),
        )
        plx_col = _find_col(cmap, ("parallax", "plx", "parallax_mas"))
        lbl_col = _find_col(cmap, ("label", "name", "id", "source_id", "star_id"))

        out_ics = []
        if all(c is not None for c in cart):
            coord_frame = "cartesian_input"
            for idx, r in enumerate(rows):
                vals = [float(r[c]) for c in cart]
                if not all(math.isfinite(v) for v in vals):
                    raise ValueError(f"Non-finite phase-space value in row {idx + 1}")
                lbl = str(r[lbl_col]).strip() if lbl_col and r.get(lbl_col) not in (None, "") else f"star_{idx + 1}"
                out_ics.append({
                    "label": lbl[:40],
                    "x_kpc": vals[0], "y_kpc": vals[1], "z_kpc": vals[2],
                    "vx_kms": vals[3], "vy_kms": vals[4], "vz_kms": vals[5],
                })
        elif (
            icrs[0] is not None and icrs[1] is not None
            and (icrs[2] is not None or plx_col is not None)
            and icrs[3] is not None and icrs[4] is not None and icrs[5] is not None
        ):
            coord_frame = "icrs_to_astropy_galactocentric_right_handed"
            from astropy.coordinates import Galactocentric, SkyCoord

            ras, decs, dists, pmras, pmdecs, rvs, lbls = [], [], [], [], [], [], []
            for idx, r in enumerate(rows):
                ra = float(r[icrs[0]])
                dec = float(r[icrs[1]])
                if icrs[2] is not None:
                    dist = float(r[icrs[2]])
                else:
                    plx = float(r[plx_col])
                    if not math.isfinite(plx) or plx <= 0.0:
                        raise ValueError(f"Parallax must be positive in row {idx + 1}")
                    dist = 1.0 / plx
                pmra = float(r[icrs[3]])
                pmdec = float(r[icrs[4]])
                rv = float(r[icrs[5]])
                if not all(math.isfinite(v) for v in (ra, dec, dist, pmra, pmdec, rv)) or dist <= 0.0:
                    raise ValueError(f"Invalid ICRS phase-space values in row {idx + 1}")
                ras.append(ra)
                decs.append(dec)
                dists.append(dist)
                pmras.append(pmra)
                pmdecs.append(pmdec)
                rvs.append(rv)
                lbl = str(r[lbl_col]).strip() if lbl_col and r.get(lbl_col) not in (None, "") else f"star_{idx + 1}"
                lbls.append(lbl[:40])
            sc = SkyCoord(
                ra=np.asarray(ras) * u.deg,
                dec=np.asarray(decs) * u.deg,
                distance=np.asarray(dists) * u.kpc,
                pm_ra_cosdec=np.asarray(pmras) * u.mas / u.yr,
                pm_dec=np.asarray(pmdecs) * u.mas / u.yr,
                radial_velocity=np.asarray(rvs) * u.km / u.s,
                frame="icrs",
            )
            gc = sc.transform_to(Galactocentric())
            xs = gc.x.to_value(u.kpc)
            ys = gc.y.to_value(u.kpc)
            zs = gc.z.to_value(u.kpc)
            vxs = gc.v_x.to_value(u.km / u.s)
            vys = gc.v_y.to_value(u.km / u.s)
            vzs = gc.v_z.to_value(u.km / u.s)
            for idx in range(len(lbls)):
                out_ics.append({
                    "label": lbls[idx],
                    "x_kpc": float(xs[idx]), "y_kpc": float(ys[idx]), "z_kpc": float(zs[idx]),
                    "vx_kms": float(vxs[idx]), "vy_kms": float(vys[idx]), "vz_kms": float(vzs[idx]),
                })
        else:
            raise ValueError(
                "Initial condition table must have Cartesian (x,y,z,vx,vy,vz) or "
                "ICRS (ra,dec,dist/parallax,pmra,pmdec,rv) columns"
            )
        return out_ics, {
            "coord_frame": coord_frame,
            "n_input_rows": n_total_rows,
            "n_truncated_rows": n_truncated,
        }

    if ic_path:
        ics, ic_meta = _parse_ic_file(ic_path)
    else:
        ic_vals = [
            float(opt["x_kpc"]), float(opt["y_kpc"]), float(opt["z_kpc"]),
            float(opt["vx_kms"]), float(opt["vy_kms"]), float(opt["vz_kms"]),
        ]
        if not all(math.isfinite(v) for v in ic_vals):
            raise ValueError("Initial phase-space coordinates must be finite")
        ics = [{
            "label": "orbit_1",
            "x_kpc": ic_vals[0], "y_kpc": ic_vals[1], "z_kpc": ic_vals[2],
            "vx_kms": ic_vals[3], "vy_kms": ic_vals[4], "vz_kms": ic_vals[5],
        }]
        ic_meta = {
            "coord_frame": "default_left_handed_galactocentric",
            "n_input_rows": 1,
            "n_truncated_rows": 0,
        }

    for ic in ics:
        r0 = math.sqrt(ic["x_kpc"] ** 2 + ic["y_kpc"] ** 2 + ic["z_kpc"] ** 2)
        if r0 <= 1e-4:
            raise ValueError(f"Initial Galactocentric radius for {ic['label']!r} must be > 0")

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    def _summarize_orbit(label, t_arr, x_arr, y_arr, z_arr, vx_arr, vy_arr, vz_arr, phi_arr, actions_kw=None):
        r_cyl = np.hypot(x_arr, y_arr)
        r_sph = np.sqrt(x_arr ** 2 + y_arr ** 2 + z_arr ** 2)
        v2 = vx_arr ** 2 + vy_arr ** 2 + vz_arr ** 2
        energy = 0.5 * v2 + phi_arr
        e0 = float(energy[0])
        de_rel = float(np.max(np.abs(energy - e0)) / max(abs(e0), 1.0))
        lz_arr = x_arr * vy_arr - y_arr * vx_arr
        r_peri = float(np.min(r_sph))
        r_apo = float(np.max(r_sph))
        ecc = (r_apo - r_peri) / max(r_apo + r_peri, 1e-9)
        z_max = float(np.max(np.abs(z_arr)))
        akw = actions_kw or {}
        row = {
            "label": label,
            "r_init_kpc": round(float(r_sph[0]), 4),
            "r_peri_kpc": round(r_peri, 4),
            "r_apo_kpc": round(r_apo, 4),
            "eccentricity": round(ecc, 4),
            "z_max_kpc": round(z_max, 4),
            "l_z_kpc_kms": round(float(np.mean(lz_arr)), 2),
            "j_r_kpc_kms": round(akw["j_r"], 3) if akw.get("j_r") is not None else None,
            "j_z_kpc_kms": round(akw["j_z"], 3) if akw.get("j_z") is not None else None,
            "omega_r_gyr_inv": round(akw["omega_r"], 3) if akw.get("omega_r") is not None else None,
            "omega_phi_gyr_inv": round(akw["omega_phi"], 3) if akw.get("omega_phi") is not None else None,
            "omega_z_gyr_inv": round(akw["omega_z"], 3) if akw.get("omega_z") is not None else None,
            "energy_kms2": round(e0, 2),
            "max_rel_energy_drift": float(f"{de_rel:.3e}"),
            "is_bound": bool(e0 < 0.0),
        }
        if akw.get("warning"):
            row["actions_warning"] = akw["warning"]
        traj = {
            "label": label,
            "t_gyr": t_arr,
            "x_kpc": x_arr,
            "y_kpc": y_arr,
            "z_kpc": z_arr,
            "r_cyl_kpc": r_cyl,
        }
        return row, traj

    f_c = math.log(1.0 + halo_c) - halo_c / (1.0 + halo_c)
    r_grid = np.geomspace(0.5, 50.0, 32)
    kms_gyr_to_kpc = 1.022712165045695
    log(f"{engine} {pkg_version}: integrating {len(ics)} orbit(s) for {t_total_gyr:.2f} Gyr ({n_steps} steps)")

    orbits_out = []
    trajectories = []
    stream_particles = []
    rot_curve = []

    if engine == "galpy":
        pots = []
        bulge_pot = HernquistPotential(amp=2.0 * bulge_mass * u.Msun, a=bulge_a * u.kpc, ro=8.0, vo=220.0) if bulge_mass > 0 else None
        disk_pot = MiyamotoNagaiPotential(amp=disk_mass * u.Msun, a=disk_a * u.kpc, b=disk_b * u.kpc, ro=8.0, vo=220.0) if disk_mass > 0 else None
        halo_pot = NFWPotential(amp=(halo_mass / f_c) * u.Msun, a=halo_rs * u.kpc, ro=8.0, vo=220.0) if halo_mass > 0 else None
        for p_comp in (bulge_pot, disk_pot, halo_pot):
            if p_comp is not None:
                pots.append(p_comp)
        phys_ref = get_physical(pots[0])

        for r_val in r_grid:
            rq = float(r_val) * u.kpc
            vc_tot = float(vcirc(pots, rq, quantity=True, **phys_ref).to_value(u.km / u.s))
            vc_b = float(vcirc(bulge_pot, rq, quantity=True, **phys_ref).to_value(u.km / u.s)) if bulge_pot is not None else 0.0
            vc_d = float(vcirc(disk_pot, rq, quantity=True, **phys_ref).to_value(u.km / u.s)) if disk_pot is not None else 0.0
            vc_h = float(vcirc(halo_pot, rq, quantity=True, **phys_ref).to_value(u.km / u.s)) if halo_pot is not None else 0.0
            rot_curve.append({
                "r_kpc": round(float(r_val), 3),
                "v_total_kms": round(vc_tot, 2),
                "v_bulge_kms": round(vc_b, 2),
                "v_disk_kms": round(vc_d, 2),
                "v_halo_kms": round(vc_h, 2),
            })

        v_circ_solar = float(vcirc(pots, 8.122 * u.kpc, quantity=True, **phys_ref).to_value(u.km / u.s))
        phi_solar = float(evaluatePotentials(pots, 8.122 * u.kpc, 0.0 * u.kpc, quantity=True, **phys_ref).to_value((u.km / u.s) ** 2))
        v_esc_solar = math.sqrt(max(0.0, -2.0 * phi_solar))

        ts_gyr = np.linspace(0.0, t_total_gyr, n_steps + 1)
        ts = ts_gyr * u.Gyr
        prog_orb = None
        for idx, ic in enumerate(ics):
            r_cyl0 = math.hypot(ic["x_kpc"], ic["y_kpc"])
            if r_cyl0 > 1e-6:
                phi0 = math.atan2(ic["y_kpc"], ic["x_kpc"])
                vr0 = (ic["x_kpc"] * ic["vx_kms"] + ic["y_kpc"] * ic["vy_kms"]) / r_cyl0
                vt0 = (ic["x_kpc"] * ic["vy_kms"] - ic["y_kpc"] * ic["vx_kms"]) / r_cyl0
            else:
                r_cyl0 = 1e-4
                phi0 = math.atan2(ic["vy_kms"], ic["vx_kms"]) if math.hypot(ic["vx_kms"], ic["vy_kms"]) > 0 else 0.0
                vr0 = math.hypot(ic["vx_kms"], ic["vy_kms"])
                vt0 = 0.0
            o = Orbit([
                r_cyl0 * u.kpc, vr0 * u.km / u.s, vt0 * u.km / u.s,
                ic["z_kpc"] * u.kpc, ic["vz_kms"] * u.km / u.s, phi0 * u.rad,
            ])
            if idx == 0:
                prog_orb = o
            o.integrate(ts, pots)
            x = np.asarray(o.x(ts, quantity=True).to_value(u.kpc), dtype=float)
            y = np.asarray(o.y(ts, quantity=True).to_value(u.kpc), dtype=float)
            z = np.asarray(o.z(ts, quantity=True).to_value(u.kpc), dtype=float)
            vx = np.asarray(o.vx(ts, quantity=True).to_value(u.km / u.s), dtype=float)
            vy = np.asarray(o.vy(ts, quantity=True).to_value(u.km / u.s), dtype=float)
            vz = np.asarray(o.vz(ts, quantity=True).to_value(u.km / u.s), dtype=float)
            r_arr = np.hypot(x, y) * u.kpc
            phi_arr = np.asarray(
                evaluatePotentials(pots, r_arr, z * u.kpc, quantity=True, **get_physical(o)).to_value((u.km / u.s) ** 2),
                dtype=float,
            )

            actions_kw = {}
            if workflow == "actions":
                try:
                    phys = get_physical(o)
                    j_unit = phys["ro"] * phys["vo"]
                    om_unit_gyr = (phys["vo"] / phys["ro"]) * kms_gyr_to_kpc
                    r_arr_int = np.hypot(x, y) / phys["ro"]
                    z_arr_int = z / phys["ro"]
                    delta_est = fin(estimateDeltaStaeckel(pots, r_arr_int, z_arr_int))
                    delta_use = delta_est if (delta_est is not None and delta_est > 0.0) else 0.45
                    aas = actionAngleStaeckel(pot=pots, delta=delta_use)
                    jr_s, _lz_s, jz_s, omr_s, omp_s, omz_s = aas.actionsFreqs(o, use_physical=False)
                    jr_v = fin(float(np.asarray(jr_s).flat[0]) * j_unit)
                    jz_v = fin(float(np.asarray(jz_s).flat[0]) * j_unit)
                    omr_v = fin(abs(float(np.asarray(omr_s).flat[0]) * om_unit_gyr))
                    omp_v = fin(abs(float(np.asarray(omp_s).flat[0]) * om_unit_gyr))
                    omz_v = fin(abs(float(np.asarray(omz_s).flat[0]) * om_unit_gyr))
                    actions_kw = {
                        "j_r": max(0.0, jr_v) if jr_v is not None else None,
                        "j_z": max(0.0, jz_v) if jz_v is not None else None,
                        "omega_r": omr_v,
                        "omega_phi": omp_v,
                        "omega_z": omz_v,
                    }
                    if jr_v is None or jz_v is None:
                        msg = f"galpy action-angle calculation returned non-finite actions for {ic['label']!r}"
                        log(f"Warning: {msg}")
                        actions_kw["warning"] = msg
                except Exception as exc:
                    msg = f"galpy action-angle calculation failed for {ic['label']!r}: {exc}"
                    log(f"Warning: {msg}")
                    actions_kw = {"warning": msg}

            row, traj = _summarize_orbit(ic["label"], ts_gyr, x, y, z, vx, vy, vz, phi_arr, actions_kw)
            orbits_out.append(row)
            trajectories.append(traj)

        if workflow == "stream" and prog_orb is not None:
            spray_cls = getattr(galpy_df, "fardal15spraydf", None) or galpy_df.streamspraydf
            n_half = max(n_stream // 2, 2)
            prev_rng_state = np.random.get_state()
            try:
                np.random.seed(seed)
                for arm_name in ("leading", "trailing"):
                    spdf = spray_cls(
                        prog_mass * u.Msun,
                        progenitor=prog_orb,
                        pot=pots,
                        rtpot=pots,
                        tdisrupt=t_total_gyr * u.Gyr,
                        tail=arm_name,
                    )
                    sampled = spdf.sample(n=n_half, return_orbit=True, returndt=True)
                    orbs = sampled[0] if isinstance(sampled, tuple) else sampled
                    sx = np.asarray(orbs.x(quantity=True).to_value(u.kpc), dtype=float)
                    sy = np.asarray(orbs.y(quantity=True).to_value(u.kpc), dtype=float)
                    sz = np.asarray(orbs.z(quantity=True).to_value(u.kpc), dtype=float)
                    for j in range(len(sx)):
                        stream_particles.append({
                            "x_kpc": round(float(sx[j]), 4),
                            "y_kpc": round(float(sy[j]), 4),
                            "z_kpc": round(float(sz[j]), 4),
                            "arm": arm_name,
                        })
            finally:
                np.random.set_state(prev_rng_state)
    else:
        pot = gp.CCompositePotential()
        if bulge_mass > 0:
            pot["bulge"] = gp.HernquistPotential(m=bulge_mass * u.Msun, c=bulge_a * u.kpc, units=galactic)
        if disk_mass > 0:
            pot["disk"] = gp.MiyamotoNagaiPotential(m=disk_mass * u.Msun, a=disk_a * u.kpc, b=disk_b * u.kpc, units=galactic)
        if halo_mass > 0:
            pot["halo"] = gp.NFWPotential(m=(halo_mass / f_c) * u.Msun, r_s=halo_rs * u.kpc, units=galactic)

        xyz_rc = np.zeros((3, len(r_grid)), dtype=float)
        xyz_rc[0] = r_grid
        vc_tot_arr = np.asarray(pot.circular_velocity(xyz_rc * u.kpc).to_value(u.km / u.s), dtype=float)
        vc_b_arr = (
            np.asarray(pot["bulge"].circular_velocity(xyz_rc * u.kpc).to_value(u.km / u.s), dtype=float)
            if "bulge" in pot else np.zeros_like(r_grid)
        )
        vc_d_arr = (
            np.asarray(pot["disk"].circular_velocity(xyz_rc * u.kpc).to_value(u.km / u.s), dtype=float)
            if "disk" in pot else np.zeros_like(r_grid)
        )
        vc_h_arr = (
            np.asarray(pot["halo"].circular_velocity(xyz_rc * u.kpc).to_value(u.km / u.s), dtype=float)
            if "halo" in pot else np.zeros_like(r_grid)
        )
        for i, r_val in enumerate(r_grid):
            rot_curve.append({
                "r_kpc": round(float(r_val), 3),
                "v_total_kms": round(float(vc_tot_arr[i]), 2),
                "v_bulge_kms": round(float(vc_b_arr[i]), 2),
                "v_disk_kms": round(float(vc_d_arr[i]), 2),
                "v_halo_kms": round(float(vc_h_arr[i]), 2),
            })

        v_circ_solar = float(pot.circular_velocity([8.122, 0.0, 0.0] * u.kpc).to_value(u.km / u.s)[0])
        phi_solar = float(pot.energy([8.122, 0.0, 0.0] * u.kpc).to_value((u.km / u.s) ** 2)[0])
        v_esc_solar = math.sqrt(max(0.0, -2.0 * phi_solar))

        dt = (t_total_gyr / n_steps) * u.Gyr
        prog_w0 = None
        for idx, ic in enumerate(ics):
            w0 = gd.PhaseSpacePosition(
                pos=[ic["x_kpc"], ic["y_kpc"], ic["z_kpc"]] * u.kpc,
                vel=[ic["vx_kms"], ic["vy_kms"], ic["vz_kms"]] * u.km / u.s,
            )
            if idx == 0:
                prog_w0 = w0
            orb = pot.integrate_orbit(w0, dt=dt, n_steps=n_steps)
            t_gyr = np.asarray(orb.t.to_value(u.Gyr), dtype=float)
            xyz = np.asarray(orb.xyz.to_value(u.kpc), dtype=float)
            vxyz = np.asarray(orb.v_xyz.to_value(u.km / u.s), dtype=float)
            phi_arr = np.asarray(pot.energy(orb.xyz).to_value((u.km / u.s) ** 2), dtype=float)

            actions_kw = {}
            if workflow == "actions":
                try:
                    aa = gaa.find_actions_staeckel_fudge(pot, orb)
                    acts = np.asarray(aa["actions"].to_value(u.kpc * u.km / u.s), dtype=float).reshape(-1)
                    freqs = np.asarray(aa["freqs"].to_value(u.rad / u.Gyr), dtype=float).reshape(-1)
                    jr_v = fin(acts[0]) if acts.size >= 3 else None
                    jz_v = fin(acts[2]) if acts.size >= 3 else None
                    omr_v = fin(freqs[0]) if freqs.size >= 3 else None
                    omp_v = fin(freqs[1]) if freqs.size >= 3 else None
                    omz_v = fin(freqs[2]) if freqs.size >= 3 else None
                    actions_kw = {
                        "j_r": max(0.0, jr_v) if jr_v is not None else None,
                        "j_z": max(0.0, jz_v) if jz_v is not None else None,
                        "omega_r": abs(omr_v) if omr_v is not None else None,
                        "omega_phi": abs(omp_v) if omp_v is not None else None,
                        "omega_z": abs(omz_v) if omz_v is not None else None,
                    }
                    if jr_v is None or jz_v is None:
                        msg = f"gala action-angle calculation returned non-finite actions for {ic['label']!r}"
                        log(f"Warning: {msg}")
                        actions_kw["warning"] = msg
                except Exception as exc:
                    msg = f"gala action-angle calculation failed for {ic['label']!r}: {exc}"
                    log(f"Warning: {msg}")
                    actions_kw = {"warning": msg}

            row, traj = _summarize_orbit(
                ic["label"], t_gyr, xyz[0], xyz[1], xyz[2], vxyz[0], vxyz[1], vxyz[2], phi_arr, actions_kw
            )
            orbits_out.append(row)
            trajectories.append(traj)

        if workflow == "stream" and prog_w0 is not None:
            n_rel = max((n_stream // 2) - 1, 1)
            df = ms.FardalStreamDF(random_state=np.random.default_rng(seed), gala_modified=False)
            gen = ms.MockStreamGenerator(df, pot)
            stream_obj, _ = gen.run(prog_w0, prog_mass * u.Msun, dt=-(t_total_gyr / n_rel) * u.Gyr, n_steps=n_rel)
            sx = np.asarray(stream_obj.x.to_value(u.kpc), dtype=float)
            sy = np.asarray(stream_obj.y.to_value(u.kpc), dtype=float)
            sz = np.asarray(stream_obj.z.to_value(u.kpc), dtype=float)
            lt_arr = np.asarray(stream_obj.lead_trail)
            for j in range(len(sx)):
                lt_raw = lt_arr[j]
                lt_str = lt_raw.decode("utf-8", errors="replace") if isinstance(lt_raw, (bytes, bytearray)) else str(lt_raw)
                lt_low = lt_str.strip().lower()
                if lt_low.startswith("l"):
                    arm_name = "leading"
                elif lt_low.startswith("t"):
                    arm_name = "trailing"
                else:
                    raise ValueError(f"Unexpected gala lead_trail label {lt_str!r} at particle {j}")
                stream_particles.append({
                    "x_kpc": round(float(sx[j]), 4),
                    "y_kpc": round(float(sy[j]), 4),
                    "z_kpc": round(float(sz[j]), 4),
                    "arm": arm_name,
                })

    if _plot_data is not None:
        _plot_data["trajectories"] = trajectories
        _plot_data["rot_curve"] = rot_curve
        _plot_data["stream"] = stream_particles
        _plot_data["engine"] = engine

    return {
        "engine": engine,
        "package": engine,
        "package_version": pkg_version,
        "workflow": workflow,
        "t_total_gyr": t_total_gyr,
        "n_steps": n_steps,
        "n_orbits": len(orbits_out),
        "ic_metadata": ic_meta,
        "coordinate_frame_note": (
            "Default/demo Cartesian ICs use left-handed Galactocentric coordinates (Sun at x=+8.122 kpc, "
            "v_y=+232.24 km/s, prograde L_z > 0); ICRS uploads convert via astropy.coordinates.Galactocentric() "
            "right-handed coordinates (Sun at x=-8.122 kpc, prograde L_z < 0)."
        ),
        "v_circ_solar_kms": round(v_circ_solar, 2),
        "escape_vel_solar_kms": round(v_esc_solar, 2),
        "orbits": orbits_out,
        "rotation_curve": rot_curve,
        "n_stream_particles": len(stream_particles),
        "stream_particles": stream_particles,
    }


def _figure(ic_path, opt, png_path, plot_data=None):
    """Plot Galactic x-y orbit (and stream), R-z meridional plane, and circular velocity curve."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    if plot_data is None:
        plot_data = {}
        compute(ic_path, opt, log=lambda _: None, _plot_data=plot_data)

    trajectories = plot_data.get("trajectories", [])
    rot_curve = plot_data.get("rot_curve", [])
    stream = plot_data.get("stream", [])
    engine = plot_data.get("engine", opt["engine"])

    fig, axes = plt.subplots(1, 3, figsize=(12.0, 3.8), dpi=120)
    colors = ["#1f4e78", "#d95f02", "#1b9e77", "#7570b3", "#e7298a", "#66a61e"]

    ax_xy, ax_rz, ax_vc = axes
    for idx, tr in enumerate(trajectories[:6]):
        c = colors[idx % len(colors)]
        ax_xy.plot(tr["x_kpc"], tr["y_kpc"], color=c, lw=1.2, label=tr["label"])
        ax_rz.plot(tr["r_cyl_kpc"], tr["z_kpc"], color=c, lw=1.2, label=tr["label"])

    if stream:
        lead = [p for p in stream if p["arm"] == "leading"]
        trail = [p for p in stream if p["arm"] == "trailing"]
        if lead:
            ax_xy.scatter([p["x_kpc"] for p in lead], [p["y_kpc"] for p in lead], s=8, alpha=0.65, color="#0284c7", label="Leading")
            ax_rz.scatter([(p["x_kpc"] ** 2 + p["y_kpc"] ** 2) ** 0.5 for p in lead], [p["z_kpc"] for p in lead], s=8, alpha=0.65, color="#0284c7")
        if trail:
            ax_xy.scatter([p["x_kpc"] for p in trail], [p["y_kpc"] for p in trail], s=8, alpha=0.65, color="#ea580c", label="Trailing")
            ax_rz.scatter([(p["x_kpc"] ** 2 + p["y_kpc"] ** 2) ** 0.5 for p in trail], [p["z_kpc"] for p in trail], s=8, alpha=0.65, color="#ea580c")

    ax_xy.scatter([0.0], [0.0], marker="+", s=60, color="#111827")
    ax_xy.set_xlabel("x (kpc)")
    ax_xy.set_ylabel("y (kpc)")
    ax_xy.set_title(f"Galactic Plane ({engine})")
    ax_xy.set_aspect("equal", adjustable="datalim")
    ax_xy.legend(frameon=False, fontsize=7)

    ax_rz.set_xlabel("R (kpc)")
    ax_rz.set_ylabel("z (kpc)")
    ax_rz.set_title("Meridional Plane")

    if rot_curve:
        rs = [p["r_kpc"] for p in rot_curve]
        ax_vc.plot(rs, [p["v_total_kms"] for p in rot_curve], color="#111827", lw=1.8, label="Total")
        ax_vc.plot(rs, [p["v_bulge_kms"] for p in rot_curve], color="#d95f02", lw=1.1, ls="--", label="Bulge")
        ax_vc.plot(rs, [p["v_disk_kms"] for p in rot_curve], color="#1f4e78", lw=1.1, ls="-.", label="Disk")
        ax_vc.plot(rs, [p["v_halo_kms"] for p in rot_curve], color="#1b9e77", lw=1.1, ls=":", label="Halo")
        ax_vc.legend(frameon=False, fontsize=7)
    ax_vc.set_xlabel("R (kpc)")
    ax_vc.set_ylabel(r"$v_{\rm circ}$ (km/s)")
    ax_vc.set_title("Rotation Curve")

    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def integrate(ctx, inputs, options):
    ic_path = inputs.get("initial_conditions")
    ctx.progress(None, f"running {options['engine']} galactic dynamics ({options['workflow']})")
    plot_data = {} if options["figure"] else None
    res = compute(ic_path, options, log=ctx.log, _plot_data=plot_data)
    ctx.engine(f"{res['workflow']} integration", res["package"], res["package_version"], module=res["package"])
    ctx.progress(0.7, "writing results")

    orb_cols = [
        {"id": "label", "label": "Orbit"},
        {"id": "r_peri_kpc", "label": "$r_{\\rm peri}$", "unit": "kpc"},
        {"id": "r_apo_kpc", "label": "$r_{\\rm apo}$", "unit": "kpc"},
        {"id": "eccentricity", "label": "$e$"},
        {"id": "z_max_kpc", "label": "$z_{\\max}$", "unit": "kpc"},
        {"id": "l_z_kpc_kms", "label": "$L_z$", "unit": "kpc km/s"},
        {"id": "j_r_kpc_kms", "label": "$J_R$", "unit": "kpc km/s"},
        {"id": "j_z_kpc_kms", "label": "$J_z$", "unit": "kpc km/s"},
        {"id": "max_rel_energy_drift", "label": "$|\\Delta E/E_0|_{\\max}$"},
    ]
    rel = ctx.write_json(
        "orbits.json",
        _table(orb_cols, [[row[c["id"]] for c in orb_cols] for row in res["orbits"]]),
    )
    ctx.artifact("table", rel, f"{res['package']} orbital diagnostics & actions")

    rc_cols = [
        {"id": "r_kpc", "label": "$R$", "unit": "kpc"},
        {"id": "v_total_kms", "label": "$v_{\\rm circ}$", "unit": "km/s"},
        {"id": "v_bulge_kms", "label": "$v_{\\rm bulge}$", "unit": "km/s"},
        {"id": "v_disk_kms", "label": "$v_{\\rm disk}$", "unit": "km/s"},
        {"id": "v_halo_kms", "label": "$v_{\\rm halo}$", "unit": "km/s"},
    ]
    rel = ctx.write_json(
        "rotation_curve.json",
        _table(rc_cols, [[row[c["id"]] for c in rc_cols] for row in res["rotation_curve"]]),
    )
    ctx.artifact("table", rel, "Composite Milky Way rotation curve")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting orbits and rotation curve")
        try:
            _figure(ic_path, options, ctx.out_dir / "orbit.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/orbit.png", f"{res['package']} orbits & rotation curve")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    first = res["orbits"][0] if res["orbits"] else {}
    return {
        "engine": res["engine"],
        "package_version": res["package_version"],
        "n_orbits": res["n_orbits"],
        "v_circ_solar_kms": res["v_circ_solar_kms"],
        "eccentricity": first.get("eccentricity"),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with galpy/gala directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    ic_ref = inputs.get("initial_conditions")
    return (
        '"""Repeat a HaloSight galpy / gala lab run directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {ic_ref!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('engine =', res['engine'], 'v_circ_solar_kms =', res['v_circ_solar_kms'])\n"
    )
