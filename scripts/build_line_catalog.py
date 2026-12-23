#!/usr/bin/env python3
"""Build the HaloSight line list (`crates/cgs-core/data/lines_halosight_v1.tsv`).

Every wavelength, oscillator strength, damping constant and lower-level energy in the list
is copied as text from one row of a published table. Nothing is typed in by hand.

Rule, in order, for each requested line:

1. Morton (2003, ApJS 149, 205), Table 2: lines longward of the Lyman limit, H to Ga.
2. Verner, Verner & Ferland (1996, ADNDT 64, 1), Table 1: everything else they list.
3. NIST Atomic Spectra Database, saved query output: lines in neither table, and the
   lines named in `NIST_PREFERRED` (reason given there).

Requested lines are every line of Trident 1.4.2 `lines.txt` (213 lines) and of temet 0.9.3
`spectra/util.py`, plus `EXTRA_TARGETS`. A request is matched to the nearest wavelength of
the same ion within `TOL_A`; requests whose listed wavelength is wrong are redirected by
`REDIRECTS`. Trident and temet only say which lines to include: no value is taken from them
except the atomic masses (Trident `ion_balance.py`, the same values `ION_SPECS` uses).

Source files (not in the repository; pass their directory with --sources):

  morton03_table2.dat  Morton 2003 Table 2 as distributed by linetools 0.3.2
                       (linetools/data/lines/, BSD-3)
  atom1.dat            https://www.pa.uky.edu/~verner/dima/lines/atom1.dat
  ion_balance.py       trident 1.4.2 (commit 3f69ad7), trident/ion_balance.py
  util.py              temet 0.9.3 (commit d2a32d3), temet/spectra/util.py
                       (only for --extract-temet)

In the repository (crates/cgs-core/tests/data/line_catalog/): Trident's `lines.txt`
verbatim, the temet extract, and the NIST ASD query outputs (refresh with --fetch-nist).

    python3 scripts/build_line_catalog.py --sources DIR            # write the TSV
    python3 scripts/build_line_catalog.py --sources DIR --check    # fail if it would change
"""

from __future__ import annotations

import argparse
import ast
import csv
import hashlib
import re
import sys
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "crates/cgs-core/data/lines_halosight_v1.tsv"
FIX = REPO / "crates/cgs-core/tests/data/line_catalog"
TRIDENT = FIX / "trident_lines_v1.4.2.txt"
TEMET = FIX / "temet_lines_v0.9.3.tsv"

SHA256 = {
    "morton03_table2.dat": "5cac1008c2b2694a4279e31272619fe607e323a8a5e61ea4985a8a6b0d6b127c",
    "atom1.dat": "4cdf66c0aab373fc4f49d2b59deb2111752f29caa97d516fb7306d70bb6f6055",
    "ion_balance.py": "d4b8d85f1d8f759669437d13340a9a3f17be738d8f17d0dc816df3709b039c3a",
    "trident_lines_v1.4.2.txt": "c831424ec080ee280505a26e1d2a46dca60e61e28b704b0c48efafca6ae003d0",
    "util.py": "8915bd0ba4b092e8cd9b8d04db0ddceac35a1580a7d2d84e9e12b79407f5ac0e",
}

TOL_A = 0.05
ROMAN = (
    "- I II III IV V VI VII VIII IX X XI XII XIII XIV XV XVI XVII XVIII XIX XX XXI XXII XXIII "
    "XXIV XXV XXVI XXVII XXVIII XXIX XXX XXXI"
).split()
ELEMENTS = (
    "- H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn"
).split()

# Lines requested in addition to the two lists: the 16 engine lines (`ION_SPECS`), the
# two lines only the UI lists, and the unresolved O VIII Ly-alpha doublet the engine uses.
EXTRA_TARGETS = [
    ("H", 1, 1215.6701), ("O", 1, 1302.1685), ("Mg", 2, 2796.3543), ("Fe", 2, 2600.1729),
    ("Si", 2, 1260.4221), ("C", 2, 1334.5323), ("Si", 3, 1206.500), ("C", 3, 977.0201),
    ("Si", 4, 1393.7602), ("C", 4, 1548.204), ("N", 5, 1238.821), ("O", 6, 1031.9261),
    ("Ne", 8, 770.409), ("O", 7, 21.6019), ("O", 8, 18.9689), ("Fe", 17, 15.014),
    ("Mg", 10, 609.793), ("Ne", 9, 13.4471),
]  # fmt: skip

# (ion, wavelength) pairs taken from NIST ASD although Verner 1996 lists them.
# Fe XVII 15.01: Verner's theoretical f = 2.95 against NIST's evaluated 2.31 (accuracy C+);
# the engine already uses NIST (docs/VALIDATION_THOR_SALSA.md).
NIST_PREFERRED = [("Fe", 17, 15.015)]

# NIST ASD queries whose saved output is in the repository: (spectrum, low, high) in A.
NIST_QUERIES = [("H I", 912.30, 912.72), ("O I", 921.5, 922.5), ("Fe XVII", 14.9, 15.1)]
NIST_VERSION = "5.12"
NIST_URL = (
    "https://physics.nist.gov/cgi-bin/ASD/lines1.pl?spectra={spec}&output_type=0&low_w={lo}"
    "&upp_w={hi}&unit=0&submit=Retrieve+Data&de=0&plot_out=0&I_scale_type=1&format=3"
    "&line_out=1&remove_js=on&en_unit=0&output=0&bibrefs=1&page_size=15&show_obs_wl=1"
    "&show_calc_wl=1&unc_out=1&order_out=0&max_low_enrg=&show_av=3&max_upp_enrg="
    "&tsb_value=0&min_str=&A_out=0&f_out=on&intens_out=on&max_str=&allowed_out=1"
    "&forbid_out=1&min_accur=&min_intens=&conf_out=on&term_out=on&enrg_out=on&J_out=on"
    "&g_out=on"
)

# Requests whose listed wavelength is not the line's vacuum wavelength:
# (list, element, stage, listed wavelength) -> (wavelength to look up, reason).
REDIRECTS = {
    ("temet", "O", 1, 998.7734): (988.7734, "typo in temet (998 for 988)"),
    ("temet", "Al", 1, 2364.1647): (2264.1647, "typo in temet (2364 for 2264)"),
    ("temet", "Zn", 1, 2138.5735): (2139.2477, "temet lists the air wavelength"),
    ("temet", "Zn", 2, 2062.0012): (2062.6604, "temet lists the air wavelength"),
    ("temet", "Zn", 2, 2025.4845): (2026.1370, "temet lists the air wavelength"),
}


def num(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:
        return None


def nist_file(spec: str, lo: float, hi: float) -> Path:
    return FIX / f"nist_asd_{spec.replace(' ', '_')}_{lo:g}_{hi:g}.tsv"


def parse_morton(path: Path) -> list[dict]:
    """Fixed columns: the Air, Elow and Gamma fields are blank in many rows."""
    rows, ion, block = [], None, 0
    for n, line in enumerate(path.read_text().split("\n"), 1):
        head = re.match(r"^([A-Z][a-z]?) ([IVX]+)\s", line)
        if head and head.group(2) in ROMAN:
            ion = (head.group(1), ROMAN.index(head.group(2)))
            continue
        if re.match(r"^\d+[A-Z][a-z]? ?[IVX]+\s", line):
            # Single-isotope section ("24Mg I"): not the natural mixture, so skipped. Ar I is
            # the exception: Morton lists it only under 40Ar (99.60% of argon).
            ion = ("Ar", 1) if line.startswith("40Ar I ") else None
            continue
        lam, f = line[19:29].strip(), line[78:88].strip()
        if ion is None or num(lam) is None or num(f) is None or line[:7] not in ("MltMean", " " * 7):
            block += 1  # any non-data line ends a multiplet
            continue
        mean = line.startswith("MltMean")
        block += mean
        rows.append({
            "src": "Morton2003", "ref": f"morton03_table2.dat:{n}", "ion": ion, "mean": mean,
            "block": block, "lam": lam, "f": f, "A": line[58:68].strip(),
            "gamma": line[68:78].strip(), "elow": line[29:39].strip().rstrip("."),
        })  # fmt: skip
    for row in rows:  # damping constant
        if row["mean"]:
            # A multiplet row has no Gamma: use the components' value when they share one.
            parts = {r["gamma"] for r in rows if r["block"] == row["block"] and not r["mean"]}
            row["gamma"] = parts.pop() if len(parts) == 1 else ""
        if row["gamma"] and row["A"] and float(row["gamma"]) < float(row["A"]):
            row["gamma"] = ""  # 5 rows of the table give Gamma below the line's own A (Ar I 1048)
        row["gamma_kind"] = "total" if row["gamma"] else "A_ki"
        # A blend over unresolved upper levels has no A of its own: use its multiplet's.
        mean_a = next((r["A"] for r in rows if r["block"] == row["block"] and r["mean"]), "")
        row["gamma"] = row["gamma"] or row["A"] or mean_a
        if num(row["gamma"]) is None:
            raise SystemExit(f"{row['ref']}: no A or Gamma")
    return rows


def parse_verner(path: Path) -> list[dict]:
    rows, ion = [], None
    for n, line in enumerate(path.read_text().split("\n"), 1):
        if len(line) < 112:
            continue
        mean = bool(line[0:4].strip())
        if mean:
            ion = (line[0:2].strip(), int(line[2:4]))
        lam, f, a = line[47:56].strip(), line[104:112].strip(), line[95:103].strip()
        if not num(lam) or not num(f):  # 0.0 marks an unknown upper level
            continue
        single = mean and line[113:115].strip() == "1"  # a one-line "multiplet" is a line
        rows.append({
            "src": "Verner1996", "ref": f"atom1.dat:{n}", "ion": ion, "mean": mean and not single,
            "lam": lam, "f": f, "gamma": a, "gamma_kind": "A_ki",
            "elow": line[57:72].strip(),
        })  # fmt: skip
    # Verner repeats a one-line multiplet as its own single component: keep the first.
    seen, out = set(), []
    for row in rows:
        key = (row["ion"], row["lam"], row["f"], row["mean"])
        if key not in seen:
            seen.add(key)
            out.append(row)
    return out


def parse_nist() -> list[dict]:
    rows = []
    for spec, lo, hi in NIST_QUERIES:
        path = nist_file(spec, lo, hi)
        el, st = spec.split()
        for n, rec in enumerate(csv.DictReader(path.open(), delimiter="\t"), 2):
            rec = {k: (v or "").strip('="[]() ') for k, v in rec.items() if k}
            lam = rec.get("ritz_wl_vac(A)") or rec.get("obs_wl_vac(A)") or ""
            if num(lam) is None or num(rec.get("fik", "")) is None:
                continue
            rows.append({
                "src": "NIST_ASD", "ref": f"{path.name}:{n}", "ion": (el, ROMAN.index(st)),
                "mean": False, "lam": lam, "f": rec["fik"], "gamma": rec["Aki(s^-1)"],
                "gamma_kind": "A_ki", "elow": rec["Ei(cm-1)"],
            })  # fmt: skip
    return rows


def parse_trident(path: Path) -> list[tuple]:
    out = []
    for line in path.read_text(encoding="utf-8").split("\n"):
        if line.strip() and not line.startswith("#"):
            p = line.split()  # str.split() also splits on the no-break spaces of the Mg II rows
            out.append(("trident", p[0], ROMAN.index(p[1]), float(p[2])))
    return out


def parse_temet(path: Path) -> list[tuple]:
    out = []
    for rec in csv.DictReader((r for r in path.open() if not r.startswith("#")), delimiter="\t"):
        out.append(("temet", rec["element"], int(rec["stage"]), float(rec["wave0_A"])))
    return out


def extract_temet(util_py: Path) -> str:
    """The `lines` dictionary of temet's util.py as a table (no code is executed)."""
    out = [
        "# temet 0.9.3 (commit d2a32d3) temet/spectra/util.py `lines`, MIT license,",
        "# Copyright (c) 2026 Dylan Nelson. Extracted by scripts/build_line_catalog.py.",
        "# Comparison data only: no HaloSight value is taken from this file.",
        "name\telement\tstage\twave0_A\tf\tgamma\tElow",
    ]
    for node in ast.parse(util_py.read_text()).body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "lines":
            for key, value in zip(node.value.keys, node.value.values):
                seg = {k.value: ast.get_source_segment(util_py.read_text(), v) for k, v in zip(value.keys, value.values)}
                el, st = ast.literal_eval(seg["ion"]).split()
                out.append("\t".join([key.value, el, str(ROMAN.index(st)), seg["wave0"], seg["f"], seg["gamma"], seg["Elow"]]))
    return "\n".join(out) + "\n"


def masses(ion_balance_py: Path) -> dict[str, str]:
    for node in ast.walk(ast.parse(ion_balance_py.read_text())):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "atomic_mass":
            src = ion_balance_py.read_text()
            return {k.value: ast.get_source_segment(src, v) for k, v in zip(node.value.keys, node.value.values)}
    raise SystemExit("atomic_mass not found")


def nearest(rows: list[dict], ion: tuple, lam: float) -> dict | None:
    near = [r for r in rows if r["ion"] == ion and abs(float(r["lam"]) - lam) <= TOL_A]
    return min(near, key=lambda r: abs(float(r["lam"]) - lam)) if near else None


def assign_ids(rows: list[dict]) -> None:
    """`OVI_1031`: the wavelength is cut, not rounded. Lines of one ion that share the
    integer all get the fewest decimals (cut the same way) that tell them apart."""
    groups: dict[tuple, list[dict]] = {}
    for row in rows:
        groups.setdefault((row["ion"], row["lam"].split(".")[0]), []).append(row)
    for (ion, whole), members in groups.items():
        cut = lambda r, d: (r["lam"].split(".") + [""])[1].ljust(d, "0")[:d]  # noqa: E731
        digits = next(d for d in range(0, 9) if len({cut(r, d) for r in members}) == len(members))
        for row in members:
            row["id"] = f"{ion[0]}{ROMAN[ion[1]]}_{whole}" + (f".{cut(row, digits)}" if digits else "")


def build(sources: Path, verbose: bool) -> str:
    for name in ("morton03_table2.dat", "atom1.dat", "ion_balance.py", TRIDENT.name):
        got = hashlib.sha256((TRIDENT if name == TRIDENT.name else sources / name).read_bytes()).hexdigest()
        if got != SHA256[name]:
            raise SystemExit(f"{name}: sha256 {got}, expected {SHA256[name]}")
    morton = parse_morton(sources / "morton03_table2.dat")
    verner = parse_verner(sources / "atom1.dat")
    nist = parse_nist()
    mass = masses(sources / "ion_balance.py")

    targets = parse_trident(TRIDENT) + parse_temet(TEMET)
    targets += [("extra", el, st, lam) for el, st, lam in EXTRA_TARGETS]
    chosen: dict[str, dict] = {}
    for origin, el, st, lam in targets:
        want = REDIRECTS.get((origin, el, st, lam), (lam, ""))[0]
        prefer_nist = any((el, st) == (e, s) and abs(want - w) <= TOL_A for e, s, w in NIST_PREFERRED)
        tables = (nist,) if prefer_nist else (morton, verner, nist)
        row = next((r for r in (nearest(t, (el, st), want) for t in tables) if r), None)
        if row is None:
            raise SystemExit(f"no source row for {origin} {el} {ROMAN[st]} {lam}")
        chosen[row["ref"]] = row
        if verbose and row["src"] != "Morton2003" and float(row["lam"]) > 912 and any(r["ion"] == (el, st) for r in morton):
            print(f"review {origin} {el}{ROMAN[st]} {lam}: not in Morton, taken from {row['ref']}", file=sys.stderr)
        if verbose and abs(float(row["lam"]) - want) > 0.01:
            print(f"review {origin} {el}{ROMAN[st]} {lam} -> {row['lam']} ({row['ref']})", file=sys.stderr)

    rows = sorted(chosen.values(), key=lambda r: (ELEMENTS.index(r["ion"][0]), r["ion"][1], float(r["lam"])))
    assign_ids(rows)
    head = [
        "# HaloSight line list v1 (halosight-v1). Generated by scripts/build_line_catalog.py: do not edit.",
        "# Values are copied as text from the row named in source_ref. A Morton multiplet mean has no Gamma",
        "# of its own: it takes the one its components share (the rows below it).",
        "# Morton2003: Morton 2003, ApJS 149, 205, Table 2 (morton03_table2.dat, sha256 " + SHA256["morton03_table2.dat"][:16] + ").",
        "# Verner1996: Verner, Verner & Ferland 1996, ADNDT 64, 1, Table 1 (atom1.dat, sha256 " + SHA256["atom1.dat"][:16] + ").",
        f"# NIST_ASD: Kramida et al., NIST Atomic Spectra Database {NIST_VERSION}, queries saved in tests/data/line_catalog/.",
        "# lambda_vac_A is the vacuum wavelength. gamma_kind: total = damping constant of the upper level;",
        "# A_ki = transition probability of this line, or of its multiplet where the table gives the line none",
        "# (a lower limit to the damping constant).",
        "# e_lower_cm1 > 0: the line absorbs from an excited level. kind multiplet: unresolved multiplet mean.",
        "# mass_amu: trident 1.4.2 ion_balance.py atomic_mass (the values ION_SPECS uses).",
        "id\telement\tstage\tlambda_vac_A\tf\tgamma_s\tgamma_kind\te_lower_cm1\tkind\tmass_amu\tsource\tsource_ref",
    ]
    body = [
        "\t".join([
            r["id"], r["ion"][0], str(r["ion"][1]), r["lam"], r["f"], r["gamma"], r["gamma_kind"],
            r["elow"] or "0", "multiplet" if r["mean"] else "line", mass[r["ion"][0]], r["src"], r["ref"],
        ])  # fmt: skip
        for r in rows
    ]
    return "\n".join(head + body) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--sources", type=Path, required=True, help="directory holding the source tables")
    ap.add_argument("--check", action="store_true", help="exit 1 if the TSV in the repository would change")
    ap.add_argument("--extract-temet", action="store_true", help="rewrite the temet extract from util.py")
    ap.add_argument("--fetch-nist", action="store_true", help="download the NIST ASD query outputs again")
    ap.add_argument("--verbose", action="store_true", help="list matches more than 0.01 A from the request")
    args = ap.parse_args()
    if args.fetch_nist:
        for spec, lo, hi in NIST_QUERIES:
            url = NIST_URL.format(spec=spec.replace(" ", "+"), lo=lo, hi=hi)
            req = urllib.request.Request(url, headers={"User-Agent": "line-catalog-builder"})  # noqa: S310
            nist_file(spec, lo, hi).write_bytes(urllib.request.urlopen(req, timeout=60).read())  # noqa: S310
    if args.extract_temet:
        got = hashlib.sha256((args.sources / "util.py").read_bytes()).hexdigest()
        if got != SHA256["util.py"]:
            raise SystemExit(f"util.py: sha256 {got}, expected {SHA256['util.py']}")
        TEMET.write_text(extract_temet(args.sources / "util.py"))
    text = build(args.sources, args.verbose)
    if args.check:
        if OUT.read_text() != text:
            print(f"{OUT} is out of date", file=sys.stderr)
            return 1
        return 0
    OUT.write_text(text)
    print(f"{OUT}: {len(text.splitlines()) - sum(row.startswith(chr(35)) for row in text.splitlines()) - 1} lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
