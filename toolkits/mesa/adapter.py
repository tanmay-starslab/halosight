"""MESA lab adapter wrapping mesa_reader.MesaData on real MESA output files.

Note: mesa_reader reads real MESA output files (`history.data` or `profile*.data`). Running the
MESA Fortran evolutionary code itself requires an external `$MESA_DIR` installation.
`compute` imports only stdlib and mesa_reader; exported run.py embeds its source verbatim.
"""

from __future__ import annotations

import inspect


def compute(data_path, opt, log=print):
    """Parse a MESA history.data or profile*.data file with mesa_reader.MesaData."""
    import importlib.metadata as meta
    import math
    from pathlib import Path

    try:
        import mesa_reader as mr
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'mesa_reader'. Install the 'dyn' managed environment "
            "(or run: pip install mesa-reader)."
        ) from exc

    try:
        mr_version = meta.version("mesa-reader")
    except Exception:
        mr_version = str(getattr(mr, "__version__", "installed"))

    p = Path(data_path)
    if not p.is_file():
        raise ValueError(f"MESA data file not found: {p}")
    text = p.read_text(encoding="utf-8").strip()
    if not text:
        raise ValueError(f"{p.name} is empty")

    try:
        m = mr.MesaData(str(p))
    except Exception as exc:
        raise ValueError(f"mesa_reader.MesaData could not parse {p.name}: {exc}") from exc

    columns = [str(c) for c in (getattr(m, "bulk_names", []) or [])]
    avail = set(columns)
    header_names = [str(c) for c in (getattr(m, "header_names", []) or [])]

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    def col(names, n, default):
        for name in names:
            if name in avail:
                vals = []
                for v in m.data(name):
                    fv = fin(v)
                    vals.append(fv if fv is not None else default)
                return vals
        return [default] * n

    if "log_L" in avail and "log_Teff" in avail:
        log_l = [fin(v) for v in m.data("log_L")]
        n = len(log_l)
        if n == 0 or any(v is None for v in log_l):
            raise ValueError(f"{p.name} has empty or non-finite log_L rows")
        log_teff = col(["log_Teff"], n, 3.7613263)
        age = col(["star_age", "age"], n, 0.0)
        mass = col(["star_mass", "mass"], n, 1.0)
        ch1 = col(["center_h1"], n, 0.0)
        log_tc = col(["log_center_T"], n, 7.2)
        log_rhoc = col(["log_center_Rho"], n, 2.0)

        peak_idx = max(range(n), key=lambda i: log_l[i])
        tams_idx = next((i for i in range(1, n) if ch1[0] > 0.1 and ch1[i] <= 1e-3), None)
        m0 = max(mass[0], 0.1)
        if m0 < 0.65:
            remnant = "He White Dwarf"
        elif m0 < 6.5:
            remnant = "CO White Dwarf"
        elif m0 < 8.0:
            remnant = "ONe White Dwarf"
        elif m0 < 22.0:
            remnant = "Neutron Star (CCSN)"
        else:
            remnant = "Black Hole (CCSN / Direct Collapse)"

        log(f"mesa_reader {mr_version}: parsed MESA history ({n} models, {len(columns)} columns)")
        return {
            "kind": "mesa_history",
            "mesa_reader_version": mr_version,
            "n_rows": n,
            "columns": columns,
            "header_names": header_names,
            "initial_mass_msun": fin(mass[0]),
            "final_mass_msun": fin(mass[-1]),
            "zams_log_l": fin(log_l[0]),
            "zams_log_teff": fin(log_teff[0]),
            "peak_log_l": fin(log_l[peak_idx]),
            "final_log_l": fin(log_l[-1]),
            "final_log_teff": fin(log_teff[-1]),
            "ms_lifetime_myr": fin((age[tams_idx] if tams_idx is not None else age[-1]) * 1e-6),
            "total_lifetime_myr": fin(age[-1] * 1e-6),
            "max_log_tc_k": fin(max(log_tc)),
            "max_log_rhoc_cgs": fin(max(log_rhoc)),
            "remnant_type": remnant,
        }

    if "zone" in avail or "mass" in avail or ("logT" in avail and "logRho" in avail):
        first_col = columns[0]
        n = len(m.data(first_col))
        if n == 0:
            raise ValueError(f"{p.name} profile contains zero zones")
        mass = col(["mass", "q"], n, 0.0)
        log_t = col(["logT"], n, 0.0) if "logT" in avail else None
        log_rho = col(["logRho"], n, 0.0) if "logRho" in avail else None
        log(f"mesa_reader {mr_version}: parsed MESA profile ({n} zones, {len(columns)} columns)")
        return {
            "kind": "mesa_profile",
            "mesa_reader_version": mr_version,
            "n_rows": n,
            "columns": columns,
            "header_names": header_names,
            "total_mass_msun": fin(max(mass)) if mass else None,
            "max_log_t_k": fin(max(log_t)) if log_t else None,
            "max_log_rho_cgs": fin(max(log_rho)) if log_rho else None,
        }

    raise ValueError(
        f"{p.name} lacks required MESA history columns (log_L, log_Teff) or profile columns (zone/mass/logT); "
        f"found columns: {columns[:12]}"
    )


def _figure(data_path, res, png_path):
    """Plot HRD (log Teff vs log L) for history.data or T(m) for profile*.data."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import mesa_reader as mr

    m = mr.MesaData(str(data_path))
    fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=120)
    if res["kind"] == "mesa_history":
        ax.plot(m.data("log_Teff"), m.data("log_L"), color="#1f4e78", lw=1.8)
        ax.invert_xaxis()
        ax.set_xlabel(r"$\log_{10}(T_{\rm eff}/\mathrm{K})$")
        ax.set_ylabel(r"$\log_{10}(L/L_\odot)$")
        ax.set_title(f"MESA HRD ($M_0={res['initial_mass_msun']:.2f}\\,M_\\odot$, mesa_reader)")
    else:
        x = m.data("mass") if "mass" in m.bulk_names else m.data("zone")
        y = m.data("logT") if "logT" in m.bulk_names else m.data(m.bulk_names[0])
        ax.plot(x, y, color="#1f4e78", lw=1.6)
        ax.set_xlabel("mass ($M_\\odot$)" if "mass" in m.bulk_names else "zone")
        ax.set_ylabel(r"$\log_{10}(T/\mathrm{K})$" if "logT" in m.bulk_names else m.bulk_names[0])
        ax.set_title("MESA structural profile (mesa_reader)")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze_mesa(ctx, inputs, options):
    ctx.progress(None, "parsing MESA data with mesa_reader.MesaData")
    res = compute(inputs["data"], options, log=ctx.log)
    ctx.engine("parse MESA output (reader only; MESA evolution requires $MESA_DIR)",
               "mesa-reader", res["mesa_reader_version"], module="mesa_reader")
    ctx.progress(0.7, "writing results")

    if res["kind"] == "mesa_history":
        cols = [
            {"id": "initial_mass_msun", "label": "$M_{\\rm init}$", "unit": "Msun"},
            {"id": "final_mass_msun", "label": "$M_{\\rm final}$", "unit": "Msun"},
            {"id": "zams_log_l", "label": "ZAMS $\\log L$"},
            {"id": "peak_log_l", "label": "Peak $\\log L$"},
            {"id": "ms_lifetime_myr", "label": "MS age", "unit": "Myr"},
            {"id": "total_lifetime_myr", "label": "Total age", "unit": "Myr"},
            {"id": "remnant_type", "label": "Remnant"},
        ]
    else:
        cols = [
            {"id": "kind", "label": "Kind"},
            {"id": "n_rows", "label": "Zones"},
            {"id": "total_mass_msun", "label": "Mass", "unit": "Msun"},
            {"id": "max_log_t_k", "label": "Max $\\log T$"},
            {"id": "max_log_rho_cgs", "label": "Max $\\log \\rho$"},
        ]
    rel = ctx.write_json("summary.json", _table(cols, [[res[c["id"]] for c in cols]]))
    ctx.artifact("table", rel, "MESA summary (mesa_reader)")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.85, "plotting HRD / profile")
        try:
            _figure(inputs["data"], res, ctx.out_dir / "hrd.png")
            ctx.artifact("figure", "artifacts/hrd.png", "MESA diagnostic plot (mesa_reader)")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "kind": res["kind"],
        "mesa_reader_version": res["mesa_reader_version"],
        "n_rows": res["n_rows"],
        "peak_log_l": res.get("peak_log_l"),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with mesa_reader directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight MESA lab run with mesa_reader directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['data']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print(res['kind'], 'rows =', res['n_rows'])\n"
    )
