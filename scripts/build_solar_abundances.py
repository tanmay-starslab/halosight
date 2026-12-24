#!/usr/bin/env python3
"""Build `crates/cgs-core/data/solar_abundances_gass10.tsv`, the solar ratios lines are scaled with.

The numbers are copied from CLOUDY c23.01's own `data/abundances/solar_GASS10.abn` (Grevesse,
Asplund, Sauval & Scott 2010, Ap&SS 328, 179), the file the grid deck's `abundances GASS10` reads,
and checked element by element against the photospheric column of Table 1 of Asplund, Grevesse,
Sauval & Scott (2009, ARA&A 47, 481) in the paper's arXiv source (0909.0948, `sun.tex`). The
script fails if one differs by more than the rounding of the two files. Nothing is typed in.

    python3 scripts/build_solar_abundances.py --cloudy C23/data/abundances/solar_GASS10.abn \
        --asplund sun.tex [--check]
"""

from __future__ import annotations

import argparse
import hashlib
import math
import re
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "crates/cgs-core/data/solar_abundances_gass10.tsv"
# Metals the line list and the engine scale with Z, by CLOUDY name.
ELEMENTS = {
    "CARBON": "C", "NITROGEN": "N", "OXYGEN": "O", "NEON": "Ne", "SODIUM": "Na", "MAGNESIUM": "Mg",
    "ALUMINIUM": "Al", "SILICON": "Si", "PHOSPHORUS": "P", "SULPHUR": "S", "ARGON": "Ar",
    "CALCIUM": "Ca", "TITANIUM": "Ti", "CHROMIUM": "Cr", "MANGANESE": "Mn", "IRON": "Fe",
    "NICKEL": "Ni", "ZINC": "Zn",
}
HEADER = "element\tlog_abundance\tcloudy_n_x_n_h\tphotosphere_dex\tphotosphere_err\tkind\tmeteorites_dex\tmeteorites_err\tcitation"
CITATION = "Grevesse et al. 2010, Ap&SS 328, 179"


def cloudy_abundances(text: str) -> dict[str, str]:
    """CLOUDY element name -> number ratio to hydrogen, as text; the list ends at a row of stars."""
    rows = [line.split() for line in text.split("\n***", 1)[0].splitlines() if not line.startswith("#")]
    return {r[0]: r[1] for r in rows if len(r) == 2}


def asplund_table(tex: str) -> dict[str, tuple[str, str, bool, str, str]]:
    """Symbol -> (photosphere, error, indirect, meteorites, error); brackets mark indirect values."""
    cell = r"\$(\[?)(-?\d+\.\d+)(?: *\\pm *(\d+\.\d+))?\]?\$"
    table = tex.split(r"\label{t:sun}", 1)[1].split(r"\end{tabular}", 1)[0]
    out = {}
    for m in re.finditer(rf"\d+ *& *([A-Z][a-z]?) *& *{cell} *& *{cell}", table):
        el, indirect, phot, err, _, met, met_err = m.groups()
        out[el] = (phot, err or "", bool(indirect), met, met_err or "")
    return out


def build(abn: Path, tex: Path) -> str:
    cloudy, asplund = cloudy_abundances(abn.read_text()), asplund_table(tex.read_text(errors="replace"))
    rows = []
    for name, el in ELEMENTS.items():
        phot, err, indirect, met, met_err = asplund[el]
        log_a = float(phot) - 12.0
        if abs(math.log10(float(cloudy[name])) - log_a) > 0.003:
            raise SystemExit(f"{el}: CLOUDY {cloudy[name]} is not 10^({phot} - 12)")
        rows.append("\t".join([el, f"{log_a:.2f}", cloudy[name], phot, err,
                               "indirect" if indirect else "photosphere", met, met_err, CITATION]))
    sha = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (abn, tex)}
    return "\n".join([
        "# Solar number ratios log10(n_X / n_H): the present-day photosphere, not meteorites and not protosolar.",
        "# Written by scripts/build_solar_abundances.py; do not edit by hand.",
        f"# cloudy_n_x_n_h: CLOUDY c23.01 data/abundances/{abn.name} (sha256 {sha[abn.name]})",
        "# photosphere, meteorites: Asplund et al. 2009, ARA&A 47, 481, Table 1, 12 + log10(n_X / n_H), arXiv 0909.0948",
        f"#   {tex.name} (sha256 {sha[tex.name]}); indirect: no photospheric line, from other evidence.",
        HEADER, *rows]) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--cloudy", type=Path, required=True)
    ap.add_argument("--asplund", type=Path, required=True)
    ap.add_argument("--check", action="store_true", help="fail if the file in the repository would change")
    args = ap.parse_args()
    text = build(args.cloudy, args.asplund)
    if not args.check:
        OUT.write_text(text)
    elif OUT.read_text() != text:
        raise SystemExit(f"{OUT} is not what the sources give")


if __name__ == "__main__":
    main()
