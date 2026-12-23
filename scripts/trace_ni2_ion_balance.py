#!/usr/bin/env python3
"""Why the shipped Ni II fraction is 2 dex above Trident's in warm dense gas, and what it does to columns.

1. At log nH = 1, log T = 4.5, z = 0, solar (the node where the two tables differ most plainly):
   the grid's own CLOUDY c23.01 deck, the same deck without charge exchange, and the same gas as a
   slab 1, 10 and 100 pc deep. Beside them: CHIANTI and Mazzotta et al. (1998) collisional
   equilibrium (neither has charge exchange) and Trident's table. Li et al. (2021, arXiv
   2010.13606) describe Trident's shielded tables as the far side of a slab one Jeans length deep,
   at most 100 pc, so in dense gas they are not the local balance of a thin cell. The total Ni II
   ionization rate in the last zone (`save ionization rates`) shows what the depth changes.
2. For every ion of the ten solar-scaled elements in the line list (and Fe II as the control), the
   cells that carry the top 99% of its column on the validation rays, run directly: as the grid,
   without charge exchange, and with the elements' charge-exchange fits (Kingdon & Ferland 1996,
   ApJS 106, 205: CLOUDY's ctrecombdata.dat and ctiondata.dat, both directions) times 3 and
   divided by 3. Landau-Zener rates are good to about a factor of 3 when large (Sterling & Stancil
   2011, arXiv 1108.3838). Rule, set before the numbers were seen: an ion whose column moves by
   more than MAX_SHIFT_DEX on any ray under that factor is refused.
3. The same node and cells with the reverse of every fit CLOUDY stores without one, from detailed
   balance between ground terms (the stored Cr, Mn and Fe pairs obey the same relation). For Ni III + H
   an upper limit: CLOUDY lists 3.00 eV, not 4.57 eV, so capture may go to an excited Ni II term.

Needs CLOUDY c23.01, Trident's table, and the text files --chianti (chianti.ioneq) and --mazzotta
(VizieR J/A+AS/133/403/table2 as TSV: El, logT, LogX1 to LogX4). --cells is a JSON object, impact
parameter to rows of [nH, T, Z, dl in kpc]. Writes benchmarks/results/ni2_ion_balance.json.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

import cloudy_c23_fg20_grid as grid
import validate_ions_lines as vil

OUT = vil.OUT / "ni2_ion_balance.json"
NIST = vil.OUT / "nist_asd_ionization_energies.tsv"  # NIST ASD ionization energies form, 2026-12-23
NODE = (0.0, 1.0, 0.0, 4.5)  # z, log nH, [Z], log T
IONS = [("H", 1), ("Mg", 2), ("Al", 2), ("Ca", 2), ("Ti", 2), ("Cr", 2), ("Mn", 2), ("Fe", 2),
        ("Ni", 1), ("Ni", 2), ("Ni", 3), ("Ni", 4), ("Zn", 2)]
NAMES = {sym: name for name, sym in grid.SYMBOLS.items()}
ORDER = list(grid.ELEMENTS_30)
SCALE, MAX_SHIFT_DEX = 3.0, 0.3
TEN = [el for el in vil.LOG_ABUND_NO_ENGINE_ION if el != "S"]


def deck(point, charge_exchange=True, slab_pc=None) -> str:
    text = grid.make_deck(*point)
    if not charge_exchange:
        text = "no charge transfer\n" + text
    if slab_pc is not None:
        text, n = re.subn(r"^(stop zone 1|set dr 0)\n", "", text, flags=re.M)
        if n != 2:
            raise SystemExit("the deck no longer has its single-zone lines")
        text += f"stop thickness {slab_pc:g} linear parsec\n"
    return text


def reverse_rates() -> str:
    """ctiondata.dat with X+i + H+ -> X+i+1 + H for each endothermic row it lacks (i <= 2, all CLOUDY reads):
    the recombination fit times g(X+i+1) g(H) / g(X+i), exp(-(I - 13.598 eV) / kT); NIST ASD terms and I."""
    rec, ion = ((grid.CLOUDY_ROOT / "data" / f).read_text().split("\n") for f in ("ctrecombdata.dat", "ctiondata.dat"))
    levels = {}
    for r in (line.replace('"', "").split("\t") for line in NIST.read_text().splitlines()[1:]):
        spin, orbital = re.match(r"(\d)([A-Z])", r[3]).groups()
        levels[r[1].split()[0], int(r[2])] = int(spin) * (2 * "SPDFGHIK".index(orbital) + 1), float(r[6])
    for el in [*TEN, "Fe"]:
        for i in range(3):
            k = 1 + 4 * ORDER.index(NAMES[el]) + i
            fit, (g, ip), upper = [float(x) for x in rec[k].split()], levels[el, i], levels[el, i + 1][0]
            de, ratio = ip - 13.598434, 2 * upper / g
            stored = float(ion[k].split()[0])
            if stored > 0.0 and fit[0] > 0.0 and not math.isclose(stored / fit[0], ratio, rel_tol=0.01):
                raise SystemExit(f"{el} +{i}: the stored pair is not in detailed balance")
            if stored == 0.0 and fit[0] > 0.0 and de > 0.0:
                ion[k] = " ".join(f"{x:.5e}" for x in [fit[0] * ratio, *fit[1:6], de / 0.861733, -de])
    return "\n".join(ion)


def scaled_rates(name: str, factor: float) -> str:
    """CLOUDY's charge-exchange fit file with the rows of the ten elements and Fe times `factor`."""
    rows = (grid.CLOUDY_ROOT / "data" / name).read_text().split("\n")
    for el in [*TEN, "Fe"]:
        for i in range(4):  # one magic-number line, then four stages per element
            k = 1 + 4 * ORDER.index(NAMES[el]) + i
            first, rest = rows[k].split(None, 1)
            rows[k] = f"  {float(first) * factor:.5e}  {rest}"
    return "\n".join(rows)


def run(job: tuple[str, dict[str, str]]) -> np.ndarray:
    """log10 stage fractions [element, stage] of one CLOUDY run (mean over depth); `job` is the deck and
    the data files to replace. CLOUDY prefers a data file in its working directory."""
    text, data = job
    with tempfile.TemporaryDirectory(prefix="ni2_") as d:
        for name, body in data.items():
            Path(d, name).write_text(body)
        Path(d, "m.in").write_text(text)
        subprocess.run([str(grid.CLOUDY_EXE), "-r", "m"], cwd=d, capture_output=True, timeout=3000)
        if "Cloudy exited OK" not in Path(d, "m.out").read_text(errors="replace"):
            raise SystemExit(f"CLOUDY failed:\n{text[:300]}")
        return grid.parse_ion_means(Path(d, "ion.txt").read_text(), grid.ELEMENTS_30, strict=True)


def ni2_ionization_rate(text: str) -> float:
    """Total Ni II ionization rate [s^-1] in the last zone of one CLOUDY run."""
    with tempfile.TemporaryDirectory(prefix="ni2_") as d:
        Path(d, "m.in").write_text(text + 'save ionization rates nickel last "ni.txt"\n')
        subprocess.run([str(grid.CLOUDY_EXE), "-r", "m"], cwd=d, capture_output=True, timeout=3000)
        row = [x for x in Path(d, "ni.txt").read_text().splitlines() if not x.startswith("#")][-1].split()
        return float(row[3 + 4 + 1])  # depth, n_e, advection rate; then density, ionization, ... per stage


def pick(fractions: np.ndarray) -> dict[str, float]:
    return {f"{el} {vil.ROMAN[st - 1]}": round(float(fractions[ORDER.index(NAMES[el]), st - 1]), 3)
            for el, st in IONS}


def chianti(path: Path, log_t: float) -> dict[str, float]:
    lines = path.read_text().splitlines()
    n = int(lines[0].split()[0])
    temps = [float(lines[1][6 + 6 * i - 6:6 + 6 * i]) for i in range(n)]
    k, out = int(np.argmin(np.abs(np.array(temps) - log_t))), {}
    for line in lines[2:]:
        if line.strip() == "-1":
            break
        z, st = int(line[:3]), int(line[3:6])
        out[z, st] = float(line[6 + 10 * k:16 + 10 * k])
    z_of = {sym: z for z, sym in enumerate(grid.SYMBOLS.values(), start=1)}
    return {f"{el} {vil.ROMAN[st - 1]}": round(math.log10(out[z_of[el], st]), 3) for el, st in IONS}


def mazzotta(path: Path, log_t: float) -> dict[str, float]:
    out = {}
    for line in path.read_text().splitlines():
        c = [x.strip() for x in line.split("\t")]
        if len(c) >= 6 and c[0] == "Ni" and float(c[1]) == log_t:
            out = {f"Ni {vil.ROMAN[i]}": float(c[2 + i]) for i in range(4) if c[2 + i]}
    return out


def trident_node(path: Path) -> dict[str, float]:
    import h5py

    out = {}
    with h5py.File(path, "r") as f:
        for el, st in IONS:
            a = f[el].attrs
            i = [int(np.argmin(np.abs(a[k][:] - v))) for k, v in (("Parameter1", NODE[1]), ("Temperature", NODE[3]))]
            out[f"{el} {vil.ROMAN[st - 1]}"] = round(float(f[el][st - 1, i[0], 0, i[1]]), 3)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    for name in ("chianti", "mazzotta", "cells"):
        ap.add_argument(f"--{name}", type=Path, required=True)
    ap.add_argument("--trident-table", type=Path, default=Path.home() / ".trident/hm2012_ss_hr.h5")
    ap.add_argument("--jobs", type=int, default=8)
    a = ap.parse_args()
    table = vil.StageTable()
    ground = {(r[1], int(r[2])) for r in (line.split("\t") for line in
              (vil.DATA / "lines_halosight_v1.tsv").read_text().splitlines() if line[0] not in "#i")
              if r[1] in TEN and float(r[7]) == 0.0}
    ions = [("Fe", 2), *sorted(ground, key=lambda x: (TEN.index(x[0]), x[1]))]
    solar = {**{el: 10.0**v for el, v in vil.LOG_ABUND_NO_ENGINE_ION.items()}, "Fe": 3.16e-5}
    cells = {b: np.array(rows) for b, rows in json.loads(a.cells.read_text()).items()}
    picked = {}
    for b, c in cells.items():
        keep = set()
        for el, st in ions:
            col = c[:, 0] * c[:, 2] * c[:, 3] * table.fraction(el, st, c[:, 0], c[:, 1], c[:, 2], 0.0)
            order = np.argsort(-col)
            keep |= set(order[:int(np.searchsorted(np.cumsum(col[order]), 0.99 * col.sum())) + 1].tolist())
        picked[b] = c[sorted(keep)]
    points = [(0.0, math.log10(r[0]), math.log10(r[2]), math.log10(r[1])) for c in picked.values() for r in c]
    node_decks = {"c23.01": deck(NODE), "c23.01, no charge exchange": deck(NODE, False),
                  **{f"c23.01, {pc} pc slab": deck(NODE, slab_pc=pc) for pc in (1, 10, 100)}}
    scaled = [{n: scaled_rates(n, f) for n in ("ctrecombdata.dat", "ctiondata.dat")} for f in (SCALE, 1.0 / SCALE)]
    reverse = {"ctiondata.dat": reverse_rates()}
    variants = {"direct": (True, {}), "no_charge_exchange": (False, {}), "rates_times_3": (True, scaled[0]),
                "rates_over_3": (True, scaled[1]), "with_reverse_rates": (True, reverse)}
    jobs = [*((d, {}) for d in node_decks.values()), (deck(NODE), reverse),
            *((deck(p, ce), data) for ce, data in variants.values() for p in points)]
    with ThreadPoolExecutor(a.jobs) as pool:
        res = list(pool.map(run, jobs))
        rates = dict(zip(node_decks, pool.map(ni2_ionization_rate, node_decks.values())))
    node = {k: pick(r) for k, r in zip([*node_decks, "c23.01, with reverse rates"], res)}
    node |= {"CHIANTI ioneq, collisional": chianti(a.chianti, NODE[3]),
             "Mazzotta et al. 1998, collisional": mazzotta(a.mazzotta, NODE[3]),
             "Trident hm2012_ss_hr": trident_node(a.trident_table),
             "shipped table": {f"{el} {vil.ROMAN[s - 1]}": round(math.log10(table.fraction(
                 el, s, [10.0**NODE[1]], [10.0**NODE[3]], [1.0], 0.0)[0]), 3) for el, s in IONS}}
    by = dict(zip(variants, np.split(np.array(res[len(node_decks) + 1:]), len(variants))))
    rays, at, worst, back = {}, 0, {}, {}
    for b, c in picked.items():
        part, ray = slice(at, at + len(c)), {}
        at += len(c)
        weight = c[:, 0] * c[:, 2] * c[:, 3] * vil.KPC_CM
        for el, st in ions:
            name, k = f"{el} {vil.ROMAN[st - 1]}", ORDER.index(NAMES[el])
            n = {v: math.log10(float(np.sum(weight * solar[el] * 10.0 ** x[part, k, st - 1])))
                 for v, x in by.items()}
            tab = float(np.sum(weight * solar[el] * table.fraction(el, st, c[:, 0], c[:, 1], c[:, 2], 0.0)))
            shift = max(abs(n[v] - n["direct"]) for v in ("rates_times_3", "rates_over_3"))
            worst[name] = max(worst.get(name, 0.0), shift)
            back[name] = max(back.get(name, 0.0), abs(n["with_reverse_rates"] - n["direct"]))
            ray[name] = {"table": round(vil.log10(tab), 3), **{v: round(x, 3) for v, x in n.items()}}
        rays[b] = {"cells": len(c), "cells_total": len(cells[b]), "logN": ray}
    OUT.write_text(json.dumps({
        "node": {"redshift": NODE[0], "log_nh": NODE[1], "log_z": NODE[2], "log_t": NODE[3]},
        "log_fractions": node, "ni2_ionization_rate_s": rates, "rate_factor": SCALE, "max_shift_dex": MAX_SHIFT_DEX,
        "largest_shift_dex": {k: round(v, 3) for k, v in worst.items()},
        "largest_shift_reverse_dex": {k: round(v, 3) for k, v in back.items()}, "rays": rays,
        "sha256": {p.name: vil.sha256(p) for p in (a.chianti, a.mazzotta, a.trident_table, NIST)}}, indent=1) + "\n")
    print(json.dumps({"factor 3": worst, "reverse": back}, indent=1))


if __name__ == "__main__":
    main()
