#!/usr/bin/env python3
"""How far fitted columns are from the gas, and how often the fit says so, on 28 real sightlines.

    python3 scripts/validate_fit_columns.py --server http://127.0.0.1:8811 --out benchmarks/results/fit_columns_28_rays.json

Casts the same rays through published TNG50, AGORA-AREPO, TIGRESS, SILCC and FIRE-2 gas (R = 20,000 and S/N 30 unless
told otherwise, +-600 km/s in 601 pixels), three noise seeds at b_turb = 0 and two at 5 km/s, and compares the summed column of every
fit of a line above 20 mA with the column of the gas. Two fitters: `api` is the fit a ray request returns
(`run_voigt_fit`), `app` the one the Spectra pane asks for (`/api/spectra/auto-deblend`), alone and with the ion's
weaker lines. A fit is flagged by its spectra when `column.status` is not `measured`; a server without that field
counts as flagged when it gives any warning or marks a component as saturated. `verdicts_differ` compares the two
fitters line by line, given the same weaker lines. Rules: `docs/LINE_WIDTHS.md`.
"""
import argparse
import json
import math
import urllib.request
from pathlib import Path

HF = "https://huggingface.co/datasets/tanmay-starslab/"
# name, scale, suite, bundle, impact parameters [kpc], half length [kpc]
RAYS = [
    ("tng50", "CGM", "TNG50-1", "tng50-sub488530-viz/resolve/main", [10, 25, 45, 70, 110, 160, 220], 250.0),
    ("agora", "CGM", "AGORA-AREPO", "public-sims-web-0/resolve/main/agora_arepo_mw", [8, 20, 40, 70, 120], 150.0),
    ("tigress", "ISM", "TIGRESS-R8", "ism-tigress-web-0/resolve/main/tigress_r8_4pc_s0300_pi_midplane", [0.02, 0.06, 0.1, 0.15, 0.2, 0.24], 0.25),
    ("silcc", "ISM", "SILCC", "ism-silcc-web-0/resolve/main/silcc_s10_ks_rand_s0500", [0.02, 0.06, 0.1, 0.15, 0.2, 0.24], 0.25),
    ("fire2", "ISM", "FIRE-2", "ism-fire2-web-0/resolve/main/fire2_m12i_solar_circle", [0.1, 0.5, 1.0, 2.0], 2.0),
]
RUNS = [(0.0, 1), (0.0, 2), (0.0, 3), (5.0, 1), (5.0, 2)]  # b_turb [km/s], noise seed


def post(url, body):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=900))


def catalogue():
    """Ground-level lines by ion, from the engine's own list."""
    path = Path(__file__).resolve().parents[1] / "crates/cgs-core/data/lines_halosight_v1.tsv"
    rows = [r.split("\t") for r in path.read_text().splitlines() if r and not r.startswith("#")][1:]
    lines = {}
    for c in rows:
        if float(c[7]) == 0:
            lines.setdefault(c[0].split("_")[0], []).append((c[0], float(c[3]), float(c[4]), float(c[5]), c[8]))
    return lines


def judge(components, warnings, column, gas):
    fit = math.log10(sum(10 ** c["log10_n_cm2"] for c in components))
    # before the verdict existed: any warning, or a component the deblender called saturated
    flagged = column["status"] != "measured" if column else bool(warnings) or any(c.get("is_saturated") for c in components)
    return {"offset_dex": round(fit - gas, 3), "flagged": flagged, "status": (column or {}).get("status"),
            "limit_minus_gas_dex": round(column["log10_n_limit"] - gas, 3) if column and column.get("log10_n_limit") else None,
            "weaker_line": (column or {}).get("weaker_line"), "warnings": warnings}  # fmt: skip


def summary(rows):
    """Counts of one fitter and one run. A false alarm is a flagged fit within 0.3 dex of the gas."""
    off = {t: [r for r in rows if abs(r["offset_dex"]) > t] for t in (0.3, 1)}
    near = [r for r in rows if abs(r["offset_dex"]) <= 0.3]
    limits = [r["limit_minus_gas_dex"] for r in rows if r["limit_minus_gas_dex"] is not None]
    return {"fits": len(rows), "flagged": count(rows),
            "off_0.3_dex": len(off[0.3]), "off_0.3_dex_low": sum(r["offset_dex"] < 0 for r in off[0.3]), "off_0.3_dex_flagged": count(off[0.3]),
            "off_1_dex": len(off[1]), "off_1_dex_low": sum(r["offset_dex"] < 0 for r in off[1]), "off_1_dex_flagged": count(off[1]),
            "within_0.3_dex": len(near), "false_alarms": count(near),
            "limits": len(limits), "limits_above_gas": sum(x > 0 for x in limits), "limits_above_gas_by_0.05": sum(x > 0.05 for x in limits)}  # fmt: skip


def count(rows):
    return sum(r["flagged"] for r in rows)


def weaker_lines(same_ion, own):
    """The lines the engine tests a fit with, at most the 16 the deblender takes."""

    def strength(q):
        return q[2] * q[1] / (own[2] * own[1])

    def clear(q):
        return all(o is q or abs(o[1] / q[1] - 1) * 299792.458 > 300 for o in same_ion)

    return sorted((q for q in same_ion if q[4] != "multiplet" and 0.002 <= strength(q) < 0.8 and clear(q)), key=strength)[:16]


def transition(q, z, resolving_power):
    return {"line_id": q[0], "label": q[0].replace("_", " "), "lambda_rest_a": q[1], "f_osc": q[2], "gamma_s": q[3],
            "vel_kms": z["velocity_kms"], "flux": z["flux_observed"], "flux_err": z["flux_err"], "resolving_power": resolving_power}  # fmt: skip


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--server", required=True)
    p.add_argument("--phi0", type=float, default=0.7, help="azimuth of the first ray [rad]; another value gives 28 other rays")
    p.add_argument("--resolving-power", type=float, default=20000.0)
    p.add_argument("--snr", type=float, default=30.0, help="per resolution element")
    p.add_argument("--out", required=True)
    a = p.parse_args()
    lines = catalogue()
    rows = {}
    verdicts = {}
    for name, scale, suite, path, impacts, half in RAYS:
        for i, b in enumerate(impacts):
            phi = a.phi0 + 1.3 * i
            x, y = b * math.cos(phi), b * math.sin(phi)
            for b_turb, seed in RUNS:
                body = {"object_id": "fit-" + name, "bundle_url": f"{HF}{path}/gas.cgs1", "scale": scale, "suite": suite, "p0": [x, y, -half], "p1": [x, y, half],
                        "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 601, "b_turb_kms": b_turb, "resolving_power": a.resolving_power, "snr": a.snr,
                                      "noise_seed": seed, "run_voigt_fit": True}}  # fmt: skip
                r = post(f"{a.server}/api/hosted/raycast", body)
                for s in (s for s in r["spectra"] if s["ew_angstrom"] >= 0.02):
                    lam, gas, ion = s["lambda_a"], s["log10_n_cm2"], s["name"]
                    key = f"b_turb {b_turb:g} seed {seed}"
                    at = {"ray": f"{name}/{i}", "ion": ion, "log10_n_gas": round(gas, 3)}
                    fit = s["voigt_fit"] or {}
                    if fit.get("components"):
                        rows.setdefault("api", {}).setdefault(key, []).append(at | judge(fit["components"], fit.get("warnings", []), fit.get("column"), gas))
                    if seed != 1:
                        continue
                    own = min(lines[ion], key=lambda q: abs(q[1] - lam))
                    weaker = weaker_lines(lines[ion], own)
                    base = {"line_ids": [], "transitions": [transition(own, s, a.resolving_power)], "v_window_kms": 600.0, "max_components": 6, "delta_bic_threshold": 6, "null_test": True}
                    extra = []
                    if weaker:
                        got = post(f"{a.server}/api/hosted/raycast", body | {"ions": [ion], "lines": [q[0] for q in weaker], "synthesis": body["synthesis"] | {"run_voigt_fit": False}})
                        by_id = {z["line_id"]: z for z in got["line_spectra"]}
                        extra = [transition(q, by_id[q[0]], a.resolving_power) for q in weaker]
                    for tag, more in (("app", {}), ("app with weaker lines", {"weaker_lines": extra})):
                        d = post(f"{a.server}/api/spectra/auto-deblend", base | more)
                        if tag != "app":
                            both = [(x.get("column") or {}).get("status", "not_detected") for x in (fit, d)]
                            verdicts.setdefault(key, []).append(both[0] != both[1])
                        if d["components"]:
                            rows.setdefault(tag, {}).setdefault(key, []).append(at | judge(d["components"], d.get("warnings", []), d.get("column"), gas))
            print(name, i, flush=True)
    out = {"summary": {f: {k: summary(v) for k, v in runs.items()} for f, runs in rows.items()},
           "verdicts_differ": {k: [sum(v), len(v)] for k, v in verdicts.items()}, "fits": rows}  # fmt: skip
    for f, runs in out["summary"].items():
        for k, v in runs.items():
            print(f, k, json.dumps(v))
    print("verdicts differ", out["verdicts_differ"])
    Path(a.out).write_text(json.dumps(out, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
