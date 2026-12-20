"""PyNeb lab adapter: Te and ne from line ratios, then ionic abundances, all computed by PyNeb.

`compute` is the whole science path and imports only numpy and pyneb. The exported run.py
embeds its source verbatim, so a run outside HaloSight executes the same PyNeb calls.
"""

from __future__ import annotations

import inspect


def compute(obs_path, opt, log=print):
    """Read a PyNeb line file, correct for extinction, cross-solve Te/ne, derive X^i+/H+."""
    import numpy as np
    import pyneb as pn

    delimiter = {"whitespace": None, "comma": ",", "tab": "\t"}[opt["delimiter"]]
    fmt = opt["file_format"]

    # Labels the file declares, so a line PyNeb fails to parse is an error, not a silent drop.
    try:
        with open(obs_path, encoding="utf-8") as fh:
            raw_lines = fh.read().splitlines()
    except UnicodeDecodeError as exc:
        raise ValueError(
            "the line file must be UTF-8 text (binary or unsupported encoding detected)"
        ) from exc
    rows = [r for r in raw_lines if r.strip() and not r.lstrip().startswith("#")]
    if not rows:
        raise ValueError("the line file is empty")
    if len(rows) < 2:
        raise ValueError(
            "the line file must include a header row and at least one data row "
            "(for example: 'LINE OBJ1' followed by 'O3_5007A 424.7')"
        )
    if opt["delimiter"] == "whitespace" and "," in rows[0] and (
        len(rows[0].split(None)) < 2
        or any(tok.startswith(",") or tok.endswith(",") for tok in rows[0].split(None))
    ):
        raise ValueError(
            "could not split columns using whitespace delimiter; the file looks comma-delimited "
            "(update the Delimiter option)"
        )
    header_cols = [c.strip() for c in rows[0].split(delimiter) if c.strip()] if delimiter is None else [c.strip() for c in rows[0].split(delimiter)]
    if len(header_cols) < 2:
        raise ValueError(
            f"the header row must contain at least 2 columns separated by {opt['delimiter']} delimiter"
        )
    if fmt == "lines_in_cols":
        declared = [c.strip() for c in rows[0].split(delimiter) if c.strip()]
    else:
        declared = [r.split(delimiter)[0].strip() for r in rows[1:] if r.split(delimiter)[0].strip()]
    # As PyNeb does: a label ending in "e" is an error entry, NAME/cHbeta/E(B-V) are metadata.
    declared = [d for d in declared if d not in ("NAME", "cHbeta", "E(B-V)") and not d.endswith("e")]
    if not declared:
        raise ValueError(
            "no emission-line labels found (labels must look like O3_5007A, N2_6584A, H1r_4861A)"
        )

    def known(label):
        atom, _, wave = label.partition("_")
        return wave in pn.LINE_LABEL_LIST.get(atom, []) or label in pn.BLEND_LIST

    obs = pn.Observation()
    try:
        obs.readData(
            obs_path,
            fileFormat=fmt,
            delimiter=delimiter,
            err_default=opt["err_default"],
            corrected=opt["corrected"],
            errIsRelative=opt["err_is_relative"],
        )
    except Exception as exc:
        raise ValueError(
            f"could not parse the line file as {fmt} with {opt['delimiter']} delimiter: {exc}"
        ) from exc
    got = [str(x) for x in obs.lineLabels]
    if getattr(obs, "n_obs", 0) <= 0 or not got:
        raise ValueError("PyNeb found no valid objects or emission lines in the uploaded file")
    # PyNeb only warns on an unknown label (and may keep it), so check both ways.
    missing = [d for d in declared if d not in got or not known(d)]
    if missing:
        raise ValueError(
            "PyNeb could not read these line labels: " + ", ".join(missing)
            + " (labels must look like O3_5007A, see pyneb.LINE_LABEL_LIST)"
        )
    n_orig = obs.n_obs
    names = [str(n) for n in obs.names]
    log(f"PyNeb read {len(got)} lines for {n_orig} object(s): {', '.join(names)}")

    # Validate original Balmer fluxes before MC sampling so large uncertainties do not fail valid runs.
    if not opt["corrected"]:
        for need in ("H1r_6563A", "H1r_4861A"):
            if need not in got:
                raise ValueError(
                    f"{need} is needed for the Balmer-decrement extinction correction; "
                    "add it or mark the intensities as already corrected"
                )
            line_obj = obs.getLine(label=need)
            vals = np.atleast_1d(np.asarray(line_obj.obsIntens, dtype=float))
            if not np.all(np.isfinite(vals)) or np.any(vals <= 0.0):
                raise ValueError(
                    f"{need} must have finite positive (> 0) intensities for extinction correction"
                )

    stride = opt["mc_samples"] + 1 if opt["mc_samples"] > 0 else 1  # PyNeb: [orig, MC-1..MC-N] per object
    if opt["mc_samples"] > 0:
        obs.addMonteCarloObs(N=opt["mc_samples"], random_seed=opt["seed"])
        log(f"added {opt['mc_samples']} Monte Carlo realisations per object (seed {opt['seed']})")

    if opt["corrected"]:
        try:
            obs.correctData(normWave=4861.0)
        except Exception as exc:
            raise ValueError(f"PyNeb line normalisation failed: {exc}") from exc
        ebv = [0.0] * n_orig
    else:
        try:
            obs.extinction.law = opt["extinction_law"]
            obs.def_EBV(label1="H1r_6563A", label2="H1r_4861A", r_theo=opt["balmer_ratio"])
            obs.correctData(normWave=4861.0)
        except Exception as exc:
            raise ValueError(f"Balmer-decrement extinction correction failed: {exc}") from exc
        ebv = [float(x) for x in np.atleast_1d(obs.extinction.E_BV)[::stride]]

    diags = pn.Diagnostics()
    diags.addDiagsFromObs(obs)
    for diag in (opt["temp_diag"], opt["den_diag"]):
        if diag not in diags.diags:
            raise ValueError(f"the file lacks the lines for {diag} ({pn.diags_dict[diag][1]})")
    try:
        te, ne = diags.getCrossTemDen(opt["temp_diag"], opt["den_diag"], obs=obs)
    except Exception as exc:
        raise ValueError(
            f"diagnostic cross-solve failed for {opt['temp_diag']} vs {opt['den_diag']}: {exc}"
        ) from exc
    te = np.atleast_1d(np.asarray(te, dtype=float))
    ne = np.atleast_1d(np.asarray(ne, dtype=float))

    def stats(arr, i):
        """Value from the object itself; MC spread from its realisations (16th-84th pct)."""
        val = arr[i * stride]
        if stride == 1:
            return val, None, None
        mc = arr[i * stride + 1: (i + 1) * stride]
        mc = mc[np.isfinite(mc)]
        if mc.size == 0:
            return val, None, None
        lo, hi = np.percentile(mc, [16.0, 84.0])
        return val, float(lo), float(hi)

    def fin(x):
        return float(x) if x is not None and np.isfinite(x) else None

    objects = []
    for i, name in enumerate(names):
        t, tlo, thi = stats(te, i)
        n, nlo, nhi = stats(ne, i)
        objects.append({
            "name": name, "E_BV": ebv[i],
            "Te": fin(t), "Te_p16": tlo, "Te_p84": thi,
            "ne": fin(n), "ne_p16": nlo, "ne_p84": nhi,
        })
        if not (np.isfinite(t) and np.isfinite(n)):
            log(f"{name}: no Te/ne intersection for {opt['temp_diag']} with {opt['den_diag']}")

    abundances = []
    if opt["abundances"]:
        hb = obs.getLine(label="H1r_4861A")
        if hb is None:
            log("no H1r_4861A line: ionic abundances skipped (they are relative to H-beta)")
        else:
            atoms = pn.getAtomDict(atom_list=[a for a in obs.getUniqueAtoms() if not a.endswith("r")])
            for line in obs.getSortedLines():
                if line.atom not in atoms:
                    continue
                ab = atoms[line.atom].getIonAbundance(
                    line.corrIntens, te, ne, to_eval=line.to_eval, Hbeta=hb.corrIntens
                )
                ab = np.atleast_1d(np.asarray(ab, dtype=float))
                for i, name in enumerate(names):
                    v, lo, hi = stats(ab, i)
                    abundances.append({
                        "name": name, "ion": line.atom, "line": line.label,
                        "X_H": fin(v),
                        "log12": fin(12 + np.log10(v)) if v > 0 else None,
                        "X_H_p16": lo, "X_H_p84": hi,
                    })

    return {
        "pyneb_version": str(pn.__version__),
        "temp_diag": opt["temp_diag"],
        "den_diag": opt["den_diag"],
        "extinction_law": "No correction" if opt["corrected"] else opt["extinction_law"],
        "objects": objects,
        "abundances": abundances,
    }


def _figure(obs_path, opt, png_path):
    """Diagnostic plot drawn by PyNeb's own Diagnostics.plot (first object)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pyneb as pn

    delimiter = {"whitespace": None, "comma": ",", "tab": "\t"}[opt["delimiter"]]
    obs = pn.Observation()
    obs.readData(obs_path, fileFormat=opt["file_format"], delimiter=delimiter,
                 err_default=opt["err_default"], corrected=opt["corrected"],
                 errIsRelative=opt["err_is_relative"])
    if not opt["corrected"]:
        obs.extinction.law = opt["extinction_law"]
        obs.def_EBV(label1="H1r_6563A", label2="H1r_4861A", r_theo=opt["balmer_ratio"])
    obs.correctData(normWave=4861.0)
    diags = pn.Diagnostics()
    diags.addDiagsFromObs(obs)
    emisgrids = pn.getEmisGridDict(atomDict=diags.atomDict)
    fig, ax = plt.subplots(figsize=(6.4, 4.8), dpi=120)
    diags.plot(emisgrids, obs, i_obs=0, ax=ax)
    ax.set_title(f"{obs.names[0]}: PyNeb diagnostic diagram")
    fig.tight_layout()
    fig.savefig(png_path)
    plt.close(fig)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def diagnose(ctx, inputs, options):
    import pyneb as pn

    ctx.progress(None, "reading the line file with pyneb.Observation")
    res = compute(inputs["lines"], options, log=ctx.log)
    ctx.engine("read, extinction, Te/ne, abundances", "PyNeb", pn.__version__, module=pn.__name__)
    ctx.progress(0.7, "writing results")

    obj_cols = [
        {"id": "name", "label": "Object"},
        {"id": "E_BV", "label": "$E(B-V)$", "unit": "mag"},
        {"id": "Te", "label": "$T_e$", "unit": "K"},
        {"id": "Te_p16", "label": "$T_e$ p16", "unit": "K"},
        {"id": "Te_p84", "label": "$T_e$ p84", "unit": "K"},
        {"id": "ne", "label": "$n_e$", "unit": "cm^-3"},
        {"id": "ne_p16", "label": "$n_e$ p16", "unit": "cm^-3"},
        {"id": "ne_p84", "label": "$n_e$ p84", "unit": "cm^-3"},
    ]
    if options["mc_samples"] <= 0:
        obj_cols = [c for c in obj_cols if not c["id"].endswith(("p16", "p84"))]
    rel = ctx.write_json("te_ne.json", _table(obj_cols, [[o[c["id"]] for c in obj_cols] for o in res["objects"]]))
    ctx.artifact("table", rel, f"$T_e$ and $n_e$ ({res['temp_diag']}, {res['den_diag']})")

    if res["abundances"]:
        ab_cols = [
            {"id": "name", "label": "Object"},
            {"id": "ion", "label": "Ion"},
            {"id": "line", "label": "Line"},
            {"id": "X_H", "label": "$X^{i+}/H^{+}$"},
            {"id": "log12", "label": "$12+\\log(X^{i+}/H^{+})$"},
        ]
        rel = ctx.write_json("ionic_abundances.json",
                             _table(ab_cols, [[a[c["id"]] for c in ab_cols] for a in res["abundances"]]))
        ctx.artifact("table", rel, "Ionic abundances (one zone: the $T_e$, $n_e$ above for every ion)")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options["figure"]:
        ctx.progress(0.8, "PyNeb diagnostic plot")
        try:
            _figure(inputs["lines"], options, ctx.out_dir / "diagnostics.png")
            ctx.artifact("figure", "artifacts/diagnostics.png", "Diagnostic diagram (figure by PyNeb)")
        except ImportError as exc:
            ctx.log(f"figure skipped: {exc}")
    ctx.progress(1.0, "done")
    first = res["objects"][0] if res["objects"] else {}
    return {"objects": len(res["objects"]), "Te": first.get("Te"), "ne": first.get("ne"),
            "pyneb_version": res["pyneb_version"]}


def run_script(action, inputs, options):
    """Standalone script that repeats this run with PyNeb directly (no HaloSight import)."""
    src = inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight PyNeb lab run with PyNeb directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUT = {inputs['lines']!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUT, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    for o in res['objects']:\n"
        "        print(o['name'], 'Te =', o['Te'], 'K, ne =', o['ne'], 'cm^-3')\n"
    )
