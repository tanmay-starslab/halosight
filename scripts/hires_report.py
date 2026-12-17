#!/usr/bin/env python3
"""Merge the per-bundle result jsons of validate_hires_maps.py into markdown tables (stdlib + numpy)."""

import glob
import json
import os
import sys
import collections
import numpy as np

V = "/scratch/tsingh65/cgm_work/hires_validation"
TAG = sys.argv[1] if len(sys.argv) > 1 else "B"
O = f"{V}/out/{TAG}"
sample = {r["oid"]: r for r in json.load(open(f"{V}/sample40.json"))}
runs = {os.path.basename(f).split(".")[0]: json.load(open(f)) for f in glob.glob(O + "/*.run.json")}
failed = [o for o, r in runs.items() if "bundle" not in r]
runs = {o: r for o, r in runs.items() if "bundle" in r}
extras = {os.path.basename(f).split(".")[0]: json.load(open(f)) for f in glob.glob(O + "/*.extra.json")}


def suite(oid):
    return sample[oid]["suite"] if oid in sample else "?"


def pct(a, p):
    return float(np.percentile(a, p)) if len(a) else float("nan")


out = []
w = out.append


def table(h, rows):
    w("| " + " | ".join(h) + " |")
    w("|" + "---|" * len(h))
    for r in rows:
        w("| " + " | ".join(str(x) for x in r) + " |")
    w("")


# --- verdict per invariant, per suite
allchecks = []
for oid, r in runs.items():
    for c in r.get("checks", []):
        allchecks.append((oid, "run", c))
for oid, r in extras.items():
    for c in r.get("checks", []):
        if c["name"] == "zoom_cross_res" and c["key"][1] != "nH":
            c = dict(c, name="zoom_cross_res_TZ_informational")  # unweighted block mean of T and Z: not a verdict
        allchecks.append((oid, "extra", c))
names = sorted({c["name"] for _, _, c in allchecks})
suites = sorted({suite(o) for o, _, _ in allchecks})
w(f"## Pass counts per invariant and suite (server {TAG})\n")
rows = []
for n in names:
    cells = []
    for s in suites:
        cs = [c for o, _, c in allchecks if c["name"] == n and suite(o) == s]
        cells.append(f"{sum(c['ok'] for c in cs)}/{len(cs)}" if cs else "-")
    tot = [c for _, _, c in allchecks if c["name"] == n]
    rows.append(
        [n] + cells + [f"{sum(c['ok'] for c in tot)}/{len(tot)}", "PASS" if all(c["ok"] for c in tot) else "FAIL"]
    )
table(["invariant"] + suites + ["all", "verdict"], rows)

# --- worst cases
w("## Worst cases\n")


def worst(name, key, fmt, n=5, reverse=True, flt=lambda c: True):
    cs = [(o, c) for o, _, c in allchecks if c["name"] == name and flt(c) and c.get(key) is not None]
    cs.sort(key=lambda x: abs(x[1][key]), reverse=reverse)
    w(f"**{name}** by {key}")
    table(["object", "suite", "case", key], [[o, suite(o), c.get("key"), fmt(c[key])] for o, c in cs[:n]])


worst("mass", "rel_hi", lambda v: f"{v:+.2e}", flt=lambda c: c["rel_hi"] < 0 and c.get("tight"))
worst("mass", "rel_lo", lambda v: f"{v:+.2e}", flt=lambda c: not c["ok"])
worst("convergence", "p50", lambda v: f"{v:.3f} dex")
worst("zoom_cross_res", "p50", lambda v: f"{v:.3f} dex")
worst("pixel_bruteforce", "p99", lambda v: f"{v:.2e} dex")
worst("kernel_truncation", "capped_mass_frac", lambda v: f"{v:.3f}")
worst("orientation", "spread", lambda v: f"{v:.2e}")

# --- performance
w("## Performance\n")
cold = [(o, r["cold"], r["bundle"]["bytes"]) for o, r in runs.items() if r.get("cold", {}).get("status") == 200]
rows = []
for o, c, b in sorted(cold, key=lambda x: x[2]):
    em = c["prov"]["elapsed_ms"]
    dl = em["download"]
    rows.append(
        [
            o,
            suite(o),
            f"{b / 2**20:.1f}",
            f"{dl / 1000:.1f}",
            f"{b / 2**20 / (dl / 1000):.1f}" if dl > 200 else "-",
            f"{em['parse'] / 1000:.2f}",
            f"{c['wall_s']:.1f}",
            c["path"],
        ]
    )
w("Cold first request (512 px, 400 kpc): download and parse by bundle size\n")
table(["object", "suite", "MiB", "download s", "MiB/s", "parse s", "wall s", "path"], rows)
w("Warm map time (server wall, seconds), median and worst over all maps of the matrix\n")
rows = []
for n in sorted({m["n"] for r in runs.values() for m in r["maps"]}):
    for fov in (400.0, 100.0, 20.0):
        ws = [
            m["wall_s"]
            for r in runs.values()
            for m in r["maps"]
            if m["n"] == n and m["fov"] == fov and m["status"] == 200
        ]
        rm = [
            m["prov"]["elapsed_ms"]["render"] / 1000
            for r in runs.values()
            for m in r["maps"]
            if m["n"] == n and m["fov"] == fov and m["status"] == 200
        ]
        if ws:
            rows.append(
                [
                    n,
                    int(fov),
                    len(ws),
                    f"{pct(ws, 50):.2f}",
                    f"{pct(ws, 90):.2f}",
                    f"{max(ws):.2f}",
                    f"{pct(rm, 50):.2f}",
                    f"{max(rm):.2f}",
                ]
            )
table(["px", "fov kpc", "maps", "wall p50", "wall p90", "wall max", "render p50", "render max"], rows)
w("Peak server RSS (VmHWM) vs bundle size\n")
rows = [
    [
        o,
        suite(o),
        f"{r['bundle']['bytes'] / 2**20:.0f}",
        f"{r['bundle']['n'] / 1e6:.2f}",
        f"{r['timings'].get('VmHWM', 0) / 2**30:.2f}",
    ]
    for o, r in sorted(runs.items(), key=lambda x: x[1]["bundle"]["bytes"])
]
table(["object", "suite", "MiB", "Mcells", "peak RSS GiB"], rows)
w("HTTP status codes of the matrix maps (anything but 200 is a refusal)\n")
cnt = collections.Counter()
for o, r in runs.items():
    for m in r["maps"]:
        if m["status"] != 200:
            cnt[(m["status"], m.get("code"), m["n"], suite(o))] += 1
table(["status", "code", "px", "suite", "count"], [[*k, v] for k, v in sorted(cnt.items(), key=str)])

# --- convergence and zoom split by whether the 24-pixel support cap bites
w("## Convergence and zoom, split by the 24-pixel kernel cap\n")
w(
    "A map is cap-free when under 1 percent of the gas mass sits in cells whose kernel support exceeds 24 pixels at the finer of the two resolutions. Pass = median |delta| of the block-averaged fine map against the coarse map at most 0.02 dex and total mass within 0.2 percent.\n"
)
rows = []
for name in ("convergence",):
    for bucket, f in (
        ("cap-free", lambda c: max(c["capped_mass_frac_fine"], c["capped_mass_frac_coarse"]) < 0.01),
        (
            "cap bites (1 to 50 percent)",
            lambda c: 0.01 <= max(c["capped_mass_frac_fine"], c["capped_mass_frac_coarse"]) < 0.5,
        ),
        (
            "cap dominates (over 50 percent)",
            lambda c: max(c["capped_mass_frac_fine"], c["capped_mass_frac_coarse"]) >= 0.5,
        ),
    ):
        cs = [
            c
            for _, _, c in allchecks
            if c["name"] in ("convergence", "convergence_floor") and "capped_mass_frac_fine" in c and f(c)
        ]
        p50 = [c["p50"] for c in cs if "p50" in c]
        rows.append(
            [
                name,
                bucket,
                len(cs),
                f"{sum(c['ok'] for c in cs)}/{len(cs)}",
                f"{pct(p50, 50):.4f}",
                f"{pct(p50, 90):.3f}",
                f"{max(p50):.3f}" if p50 else "-",
            ]
        )
zs = [c for _, _, c in allchecks if c["name"] == "zoom_cross_res"]
for bucket, f in (
    ("cap-free", lambda c: c["capped_mass_frac_fine"] < 0.01),
    ("cap bites (1 to 50 percent)", lambda c: 0.01 <= c["capped_mass_frac_fine"] < 0.5),
    ("cap dominates (over 50 percent)", lambda c: c["capped_mass_frac_fine"] >= 0.5),
):
    cs = [c for c in zs if f(c)]
    p50 = [c["p50"] for c in cs if "p50" in c]
    rows.append(
        [
            "zoom 20 kpc at 4000 px vs 100 kpc at 2500 px",
            bucket,
            len(cs),
            f"{sum(c['ok'] for c in cs)}/{len(cs)}",
            f"{pct(p50, 50):.4f}" if p50 else "-",
            f"{pct(p50, 90):.3f}" if p50 else "-",
            f"{max(p50):.3f}" if p50 else "-",
        ]
    )
table(["check", "bucket", "n", "pass", "median of p50 dex", "p90 of p50 dex", "worst p50 dex"], rows)
w("Truncation prevalence: share of (bundle, view, fov, px) maps with over 1 percent of the mass in capped cells\n")
rows = []
for n in sorted({c["key"][3] for _, _, c in allchecks if c["name"] == "kernel_truncation"}):
    for fov in (400.0, 100.0, 20.0):
        cs = [
            c for _, _, c in allchecks if c["name"] == "kernel_truncation" and c["key"][3] == n and c["key"][2] == fov
        ]
        mf = [c["capped_mass_frac"] for c in cs]
        rows.append(
            [
                n,
                int(fov),
                len(cs),
                f"{sum(1 for m in mf if m >= 0.01)}/{len(cs)}",
                f"{pct(mf, 50):.3f}",
                f"{pct(mf, 90):.3f}",
            ]
        )
table(["px", "fov kpc", "maps", "capped over 1 percent", "median capped mass fraction", "p90"], rows)
w("## Mass conservation, tight cases\n")
ts = [c for _, _, c in allchecks if c["name"] == "mass" and c.get("tight")]
ex = [abs(c["exact_rel"]) for c in ts]
w(
    f"{len(ts)} of {len([1 for _, _, c in allchecks if c['name'] == 'mass'])} maps have every reaching cell wholly inside the view, so the sum is exactly predicted. Relative error against the brute-force cell sum: median {pct(ex, 50):.2e}, p99 {pct(ex, 99):.2e}, max {max(ex) if ex else float('nan'):.2e}.\n"
)
w("## Exact deposition on real bundles (100 kpc view)\n")
rows = []
for o, r in sorted(extras.items(), key=lambda x: sample[x[0]]["bytes"] if x[0] in sample else 0):
    e = r.get("exact", {})
    if e:
        rows.append(
            [o, suite(o)]
            + [
                f"{e[k]['status']} {e[k].get('code') or ''} {e[k]['wall_s']}s mass {e[k].get('mass_rel', float('nan')):+.1e}"
                if k in e
                else "-"
                for k in ("512", "2048")
            ]
        )
table(["object", "suite", "512 px exact", "2048 px exact"], rows[:12] + rows[-12:])
w("## Hosted cell map vs the 256 cube preview (488530, 100 kpc half width, voxel 0.78 kpc)\n")
rows = [
    [c["key"], f"{c['rms_dex']:.4f}", f"{c['bias_dex']:+.4f}", f"{c['p99']:.4f}", str(c["best_orientation"][0]), c["n"]]
    for _, _, c in allchecks
    if c["name"] == "cube_vs_cells"
]
table(["plane", "rms dex", "bias dex", "p99 dex", "best flip/transpose (0,0,0 = same frame)", "pixels"], rows)
w("## Determinism\n")
for d in sorted(glob.glob(f"{O}/threads_*")):
    fs = [json.load(open(f)) for f in glob.glob(d + "/*.json")]
    n = sum(len(f["checks"]) for f in fs)
    ok = sum(c["ok"] for f in fs for c in f["checks"])
    w(
        f"- {os.path.basename(d)}: {len(fs)} bundles, {ok}/{n} requests bit-identical (max abs difference {max([c.get('max_abs_diff') or 0 for f in fs for c in f['checks']]):.1e})"
    )
w("")
tm = [json.load(open(f)) for f in glob.glob(f"{O}/*.temet.json")]
if tm:
    w("## temet sphMap on the real cells (40 kpc view, 512 px)\n")
    rows = []
    for t in sorted(tm, key=lambda t: t["object_id"]):
        for r_ in t["rows"]:
            if "p50" in r_:
                rows.append(
                    [
                        t["object_id"],
                        suite(t["object_id"]),
                        r_["view"],
                        r_["field"],
                        f"{r_['cell_pix_med']:.1f}",
                        f"{r_['p50']:.4f}",
                        f"{r_['p99']:.3f}",
                        f"{r_.get('total_rel', float('nan')):+.1e}" if "total_rel" in r_ else "-",
                    ]
                )
    table(
        [
            "object",
            "suite",
            "view",
            "field",
            "median cell support (px)",
            "median abs dex",
            "p99 dex",
            "total mass diff",
        ],
        rows,
    )
cp = [json.load(open(f)) for f in glob.glob(f"{O}/*.cap.json")]
if cp:
    w("## Fast vs Exact vs temet where pixels are much finer than the cells\n")
    rows = []
    for t in sorted(cp, key=lambda t: t["object_id"]):
        for r_ in t["rows"]:
            fe, ft, et = r_.get("fast_vs_exact", {}), r_.get("fast_vs_temet", {}), r_.get("exact_vs_temet", {})
            rows.append(
                [
                    t["object_id"],
                    int(r_["fov"]),
                    r_["n"],
                    f"{r_['capped_mass_frac']:.2f}",
                    f"{fe.get('p50', float('nan')):.3f}",
                    f"{fe.get('p99', float('nan')):.2f}",
                    f"{r_.get('peak_dex_fast_minus_exact', float('nan')):+.2f}",
                    f"{ft.get('p50', float('nan')):.3f}",
                    f"{et.get('p50', float('nan')):.3f}",
                    f"{r_.get('fast_wall_s', 0):.1f}",
                    f"{r_.get('exact_wall_s', 0):.1f}",
                ]
            )
    table(
        [
            "object",
            "fov",
            "px",
            "capped mass",
            "fast-exact p50 dex",
            "p99",
            "peak fast-exact dex",
            "fast-temet p50",
            "exact-temet p50",
            "fast s",
            "exact s",
        ],
        rows,
    )
cj = f"{O}/concurrency.json"
if os.path.exists(cj):
    c = json.load(open(cj))
    w("## Concurrency (8 clients, 2048 px, default memory budget)\n")
    w(
        f"- peak server RSS {c.get('VmHWM', 0) / 2**30:.2f} GiB; first-try statuses with no retry: {c['parallel_first_try_status']}"
    )
    w(
        f"- sync clients that retry on 503: all {len(c['parallel'])} finished in {c['parallel_wall_s']:.1f} s, latencies {sorted(round(p['wall_s'], 1) for p in c['parallel'])}, retries {sorted(p['retries'] for p in c['parallel'])}"
    )
    w(
        f"- job clients (server queues): {sum(p['status'] == 200 for p in c['parallel_jobs'])}/{len(c['parallel_jobs'])} ok in {c['parallel_jobs_wall_s']:.1f} s, latencies {sorted(round(p['wall_s'], 1) for p in c['parallel_jobs'])}"
    )
    w(
        f"- cold stampede, 8 clients one 315 MiB bundle: {sum(p['status'] == 200 for p in c['stampede'])}/8 ok in {c['stampede_wall_s']:.1f} s, one download each? download_ms {sorted(set(p.get('dl') for p in c['stampede']))}"
    )
    w("")

cx = [json.load(open(f)) for f in glob.glob(f"{O}/*.convx.json")]
if cx:
    w(
        "## Convergence, Fast vs Exact (2048 px block-averaged by 4 against the 512 px map, same deposition, face on, nH column)\n"
    )
    rows = []
    for t in sorted(cx, key=lambda t: t["object_id"]):
        for r_ in t["rows"]:
            rows.append(
                [
                    t["object_id"],
                    int(r_["fov"]),
                    r_["deposition"],
                    f"{r_['capped_mass_frac_2048']:.2f}",
                    f"{r_.get('p50', float('nan')):.4f}",
                    f"{r_.get('p99', float('nan')):.3f}",
                    f"{r_.get('mass_rel', float('nan')):+.1e}",
                    f"{r_.get('nan_frac_2048', float('nan')):.3f}" if "nan_frac_2048" in r_ else "-",
                ]
            )
    table(
        [
            "object",
            "fov kpc",
            "deposition",
            "capped mass at 2048",
            "median abs dex",
            "p99 dex",
            "mass change",
            "empty pixel fraction at 2048",
        ],
        rows,
    )
w("## Bundle integrity\n")
n_ok = sum(
    1
    for r in runs.values()
    if r["bundle"]["sha256"] == r["bundle"]["expected_sha"] == r["cold"]["prov"]["bundle_sha256"]
)
w(
    f"{n_ok} of {len(runs)} bundles: sha256 of the cached file equals the upload manifest and the sha256 in the provenance block; star blocks present in {sum(r['bundle']['nstar'] > 0 for r in runs.values())}; invalid-cell counts (nH or mass not positive): {sum(r['bundle']['n_invalid_cells'] for r in runs.values())} cells in {sum(r['bundle']['n_invalid_cells'] > 0 for r in runs.values())} bundles.\n"
)
slow = [
    (o, c["prov"]["bundle_bytes"] / 2**20 / (c["prov"]["elapsed_ms"]["download"] / 1000))
    for o, c, b in cold
    if c["prov"]["elapsed_ms"]["download"] > 20000
    or (
        b > 30e6
        and c["prov"]["elapsed_ms"]["download"] > 0
        and c["prov"]["bundle_bytes"] / 2**20 / (c["prov"]["elapsed_ms"]["download"] / 1000) < 10
    )
]
big = [
    c["prov"]["bundle_bytes"] / 2**20 / (c["prov"]["elapsed_ms"]["download"] / 1000)
    for o, c, b in cold
    if b > 30e6 and c["prov"]["elapsed_ms"]["download"] > 0
]
w(
    f"Download throughput for bundles over 30 MiB: median {pct(big, 50):.1f} MiB/s, slowest {min(big):.1f} MiB/s, fastest {max(big):.1f} MiB/s; {len(slow)} of {len(big)} ran at under 10 MiB/s: {[(o, round(v, 1)) for o, v in slow]}\n"
)
if os.path.isdir(f"{O}/failed_cold_504"):
    ff = [json.load(open(f)) for f in glob.glob(f"{O}/failed_cold_504/*.run.json")]
    w(
        "First attempts that ended in 504 bundle_download_timeout at 120 s (re-run later, passed): "
        + ", ".join(
            f"{r['object_id']} at {r['cold']['stages'][0].get('bytes_done', 0) / 2**20:.0f} of {r['cold']['stages'][0].get('bytes_total', 0) / 2**20:.0f} MiB"
            for r in ff
        )
        + "\n"
    )
w("Slowest warm maps\n")
ms = sorted(
    (
        (m["wall_s"], o, m["view"], m["field"], m["fov"], m["n"], r["bundle"]["n"] / 1e6)
        for o, r in runs.items()
        for m in r["maps"]
        if m["status"] == 200
    ),
    reverse=True,
)[:6]
table(
    ["wall s", "object", "view", "field", "fov", "px", "Mcells"],
    [[f"{a:.1f}", b, c, d, int(e), f, f"{g:.2f}"] for a, b, c, d, e, f, g in ms],
)

cu = [json.load(open(f)) for f in glob.glob(f"{O}/*.cubes.json")]
if cu:
    w(
        "## Hosted cell map vs the hosted 256 cube of the same object (batch-built packs, nH column, depth equal to the cube box)\n"
    )
    rows = []
    for t in sorted(cu, key=lambda t: t["object_id"]):
        for c in t["checks"]:
            rows.append(
                [
                    t["object_id"],
                    suite(t["object_id"]),
                    c["key"][0],
                    c["key"][1],
                    f"{c.get('voxel_kpc', 0):.3f}",
                    f"{c.get('rms_dex', float('nan')):.3f}",
                    f"{c.get('bias_dex', float('nan')):+.3f}",
                    f"{c.get('p99', float('nan')):.3f}",
                    str(c.get("best_orientation")),
                    f"{c.get('identity_rms', float('nan')):.3f} vs {c.get('second_best_rms', float('nan')):.3f}",
                    "PASS" if c["ok"] else "FAIL",
                ]
            )
    table(
        [
            "object",
            "suite",
            "level",
            "plane",
            "voxel kpc",
            "rms dex",
            "bias dex",
            "p99 dex",
            "best orientation (0,0,0 = same frame)",
            "identity rms vs next best",
            "verdict",
        ],
        rows,
    )
hl = [json.load(open(f)) for f in glob.glob(f"{O}/*.holes.json")]
if hl:
    w(
        "## Empty pixels, Fast vs Exact (nH column, face on; Exact has no support cap so its empty pixels are real voids)\n"
    )
    rows = []
    for fov, n in ((400.0, 512), (100.0, 512), (20.0, 512), (100.0, 2048), (20.0, 2048)):
        rs = [(t["object_id"], r_) for t in hl for r_ in t["rows"] if r_["fov"] == fov and r_["n"] == n]
        fa = [r_["fast_nan"] for _, r_ in rs if "fast_nan" in r_]
        ex = [(o, r_["exact_nan"]) for o, r_ in rs if "exact_nan" in r_]
        both = [(o, r_["fast_nan"] - r_["exact_nan"]) for o, r_ in rs if "fast_nan" in r_ and "exact_nan" in r_]
        refused = sum(1 for _, r_ in rs if r_["exact_status"] != 200)
        rows.append(
            [
                int(fov),
                n,
                len(rs),
                f"{sum(1 for x in fa if x > 0.01)}/{len(fa)}",
                f"{sum(1 for _, x in ex if x > 0.01)}/{len(ex)}",
                f"{sum(1 for _, d in both if d > 0.01)}/{len(both)}",
                f"{max(both, key=lambda x: x[1])[1]:.3f} ({max(both, key=lambda x: x[1])[0]})" if both else "-",
                refused,
            ]
        )
    table(
        [
            "fov kpc",
            "px",
            "bundles",
            "Fast with over 1 percent empty",
            "Exact with over 1 percent empty",
            "Fast empty beyond Exact by over 1 percent",
            "worst excess (bundle)",
            "Exact refused",
        ],
        rows,
    )
open(f"{V}/out/{TAG}/report_tables.md", "w").write("\n".join(out))
print("\n".join(out))
