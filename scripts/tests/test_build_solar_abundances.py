"""The solar table: parsing of both sources, and the checked-in values against its own columns."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("bsa", ROOT / "scripts" / "build_solar_abundances.py")
bsa = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bsa)


def test_both_sources_parse_and_the_photosphere_is_taken_not_the_meteorites():
    assert bsa.cloudy_abundances("#c\nCALCIUM\t2.19E-06\nZINC  3.63E-08\n*****\nCALCIUM 9\n") == {
        "CALCIUM": "2.19E-06", "ZINC": "3.63E-08"}
    tex = (r"\label{t:sun}} 18 & Ar & $[6.40 \pm 0.13]$ & $-0.50$ & 62 & Sm & $0.96 \pm 0.04$ & $0.94 \pm 0.02$ \\"
           r" 25 & Mn & $5.43 \pm 0.05$ & $5.48 \pm 0.01$ \\ \end{tabular}")
    got = bsa.asplund_table(tex)
    assert got["Ar"] == ("6.40", "0.13", True, "-0.50", "")
    assert got["Mn"] == ("5.43", "0.05", False, "5.48", "0.01") and "Sm" in got


def test_the_checked_in_table_is_photospheric_gass10():
    rows = [r.split("\t") for r in bsa.OUT.read_text().splitlines() if not r.startswith("#")]
    assert rows[0] == bsa.HEADER.split("\t") and [r[0] for r in rows[1:]] == list(bsa.ELEMENTS.values())
    for r in rows[1:]:
        assert float(r[1]) == pytest.approx(float(r[3]) - 12.0, abs=1e-9), r[0]
        assert 10.0 ** float(r[1]) == pytest.approx(float(r[2]), rel=0.006), r[0]
        assert r[8] == bsa.CITATION
    kind = {r[0]: r[5] for r in rows[1:]}
    assert {el for el, k in kind.items() if k == "indirect"} == {"Ne", "Ar"}
