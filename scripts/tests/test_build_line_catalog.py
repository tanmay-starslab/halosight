"""Unit tests for scripts/build_line_catalog.py on rows copied from the two source tables."""

from __future__ import annotations

import hashlib
import importlib.util
import os
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("build_line_catalog", SCRIPTS_DIR / "build_line_catalog.py")
blc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(blc)

# Morton 2003 Table 2 rows: H I Ly-alpha and Ly-beta, an O I blend with no A of its own,
# the single-isotope Mg I sections, and Ar I (listed only as 40Ar I).
MORTON = '''\
H I    1s 2S J=1/2 GROUND             IP = 109678.7717 cm-1     Ref E77,GM65=M72

 1u    2p 2Po                        All  Ref P98,(GRC57=WSG66)
MltMean            1215.6700     0.    82259.16300   2  6  6.265E+08           4.164E-01 -0.079  2.704
                   1215.6736     0.    82258.91907   2  2  6.265E+08 6.265E+08 1.388E-01 -0.557  2.227
                   1215.6682     0.    82259.28496   2  4  6.265E+08 6.265E+08 2.776E-01 -0.256  2.528
 2u    3p 2Po                        All  Ref P98
MltMean            1025.7222     0.    97492.28344   2  6  1.673E+08           7.914E-02 -0.801  1.909
                   1025.7230     0.    97492.21117   2  2  1.673E+08 1.897E+08 2.638E-02 -1.278  1.432
                   1025.7218     0.    97492.31958   2  4  1.673E+08 1.897E+08 5.276E-02 -0.977  1.733
O I    2s22p4 3P J=2 GROUND           IP = 109837.02+-0.06 cm-1 Ref M76
14u    2s22p3(4So)6d 3Do             LS   Ref BZ91=WFD96
MltMean             937.314     77.97  106765.80     9 15  1.66E+07            3.64E-03  -1.484  0.533
                    938.6249   226.977 106765.803    1  3  9.18E+06            3.64E-03  -2.439  0.533
                    938.0200   158.265 106765.803    3  8                      3.64E-03  -1.536  0.533
                    936.6295     0.    106765.803    5 15                      3.65E-03  -1.262  0.534
26Mg I 3s2 1S J=0 GROUND                                        Ref MZ80,KM91a,K57

 1v    3s3p 3Po                      One  Ref FWB75,KSP82,GN92
        4571.0783  4572.3593     0.     21870.547    1  3  2.14E+02  2.14E+02  2.01E-06  -5.696 -2.036  0.03

24Mg I 3s2 1S J=0 GROUND                                        Ref BMPSVW90,PTW98b

 1u    3s3p 1Po                      One  Ref L64,SG66,ADJS70,SL71,LEHM73,MR73,KM78,LLMVJ80,S87,LS93
        2852.1256  2852.9636     0.     35051.271    1  3  2.73E+08  5.00E+08  1.00E+00          3.455  0.009

25Mg I 3s2 1S J=0 GROUND                                        Ref BMPSVW90,PTW98b,K57,H79

 1u    3s3p 1Po                      One  Ref L64,SG66,ADJS70,SL71,LEHM73,MR73,KM78,LLMVJ80,S87,LS93
        2852.1236  2852.9616     0.     35051.295    1  3  2.73E+08  5.00E+08  1.00E+00          3.455  0.009

26Mg I 3s2 1S J=0 GROUND                                        Ref BMPSVW90,PTW98b,K57,H79

 1u    3s3p 1Po                      One  Ref L64,SG66,ADJS70,SL71,LEHM73,MR73,KM78,LLMVJ80,S87,LS93
        2852.1217  2852.9598     0.     35051.318    1  3  2.73E+08  5.00E+08  1.00E+00          3.455  0.009
40Ar I 3s23p6 1S J=0 GROUND           IP = 127109.842+-0.004    Ref   Min73,VHU99

 1u    3p5(2Po3/2)4s 3/2[3/2]o            Ref LRLS98,(CCGBB92)
                   1066.6598     0.     93750.603    1  3  1.32E+08  1.32E+08  6.75E-02  -1.171  1.857  0.005
 2u    3p5(2Po1/2)4s 1/2[1/2]o            Ref LRLS98,(CCGBB92,FBSY92)
                   1048.2199     0.     95399.833    1  3  5.32E+08  3.18E+07  2.63E-01  -0.580  2.440  0.004

Ar II  3s23p5 2Po J=3/2 GROUND        IP = 222848.2 cm-1        Ref Min71,M70a
'''

# Verner et al. 1996 Table 1 rows: O VII 21.60 (a one-line multiplet) and the O VIII doublet.
VERNER = '''\
O  7 1s2              1s 2p            1S -1Po   21.6019        0.000000  4629226.000000  1  3 3.32E+12 6.96E-01  1
                                                 21.6019        0.000000  4629226.000000  1  3 3.32E+12 6.96E-01
O  8 () 1s            () 2p            2S -2Po   18.9689        0.000000  5271783.500000  2  6 2.57E+12 4.16E-01  2
                                                 18.9725        0.000000  5270781.800000  2  2 2.58E+12 1.39E-01
                                                 18.9671        0.000000  5272284.400000  2  4 2.57E+12 2.77E-01
'''


def _rows(parse, text, tmp_path):
    path = tmp_path / "table.dat"
    path.write_text(text)
    return {(r["ion"], r["lam"]): r for r in parse(path)}


def test_morton_fixed_columns_and_damping_rules(tmp_path):
    rows = _rows(blc.parse_morton, MORTON, tmp_path)
    lya = rows[(("H", 1), "1215.6700")]
    # A multiplet row has no Gamma column: it takes the value its components share.
    assert (lya["mean"], lya["f"], lya["gamma"], lya["gamma_kind"]) == (True, "4.164E-01", "6.265E+08", "total")
    lyb = rows[(("H", 1), "1025.7222")]
    assert (lyb["f"], lyb["gamma"], lyb["gamma_kind"]) == ("7.914E-02", "1.897E+08", "total")
    # A blend over unresolved upper levels has neither A nor Gamma: its multiplet's A is used.
    blend = rows[(("O", 1), "936.6295")]
    assert (blend["f"], blend["gamma"], blend["gamma_kind"]) == ("3.65E-03", "1.66E+07", "A_ki")
    # A blank Gamma must not be read as the next column (f).
    assert rows[(("O", 1), "938.6249")]["gamma"] == "9.18E+06"
    # Single-isotope sections are not the natural mixture.
    assert not [key for key in rows if key[0] == ("Mg", 1)]
    # Ar I exists only as 40Ar I; a Gamma below the line's own A is rejected.
    assert (rows[(("Ar", 1), "1066.6598")]["gamma"], rows[(("Ar", 1), "1066.6598")]["gamma_kind"]) == ("1.32E+08", "total")
    assert (rows[(("Ar", 1), "1048.2199")]["gamma"], rows[(("Ar", 1), "1048.2199")]["gamma_kind"]) == ("5.32E+08", "A_ki")


def test_verner_multiplets_and_single_lines(tmp_path):
    rows = _rows(blc.parse_verner, VERNER, tmp_path)
    # Verner repeats a one-line multiplet as its own component: it is one line, not a multiplet.
    assert [(r["lam"], r["mean"]) for r in blc.parse_verner(tmp_path / "table.dat")] == [
        ("21.6019", False), ("18.9689", True), ("18.9725", False), ("18.9671", False),
    ]  # fmt: skip
    o7 = rows[(("O", 7), "21.6019")]
    assert (o7["mean"], o7["f"], o7["gamma"], o7["gamma_kind"]) == (False, "6.96E-01", "3.32E+12", "A_ki")
    assert rows[(("O", 8), "18.9689")]["mean"] is True
    assert rows[(("O", 8), "18.9671")]["f"] == "2.77E-01"


def test_ids_cut_the_wavelength_and_stay_unique():
    rows = [{"ion": ion, "lam": lam} for ion, lam in [
        (("O", 6), "1031.9261"), (("H", 1), "1025.7222"), (("O", 8), "18.9671"), (("O", 8), "18.9689"),
        (("O", 8), "18.9725"), (("O", 7), "17.7680"), (("O", 7), "17.3960"), (("Si", 3), "1206.500"),
    ]]  # fmt: skip
    blc.assign_ids(rows)
    assert [r["id"] for r in rows] == [
        "OVI_1031", "HI_1025", "OVIII_18.967", "OVIII_18.968", "OVIII_18.972", "OVII_17.7", "OVII_17.3", "SiIII_1206",
    ]  # fmt: skip


def test_nearest_respects_ion_and_tolerance(tmp_path):
    rows = list(_rows(blc.parse_morton, MORTON, tmp_path).values())
    assert blc.nearest(rows, ("H", 1), 1215.6701)["lam"] == "1215.6700"
    assert blc.nearest(rows, ("H", 1), 1215.75) is None
    assert blc.nearest(rows, ("O", 1), 1215.67) is None


def test_fixtures_and_saved_nist_queries_parse():
    assert len(blc.parse_trident(blc.TRIDENT)) == 213
    assert len(blc.parse_temet(blc.TEMET)) == 174
    nist = {(r["ion"], r["lam"]): r for r in blc.parse_nist()}
    assert nist[(("Fe", 17), "15.015")]["f"] == "2.31e+00"
    assert sum(ion == ("H", 1) for ion, _ in nist) == 10


TSV_SHA256 = "7ac144727b5bcdc10e344e373877fe13df3cb7ff5c7be7d3e32b0f76301765d5"


def test_checked_in_list_is_the_generated_one():
    # The source tables are not in the repository, so the test below is skipped in CI. This pin
    # is what fails there when a value is edited by hand: regenerate the list, then update it.
    text = blc.OUT.read_text()  # universal newlines: the same hash on a CRLF checkout
    assert hashlib.sha256(text.encode()).hexdigest() == TSV_SHA256


@pytest.mark.skipif("HALOSIGHT_LINE_SOURCES" not in os.environ, reason="source tables are not in the repository")
def test_checked_in_list_matches_the_sources():
    assert blc.build(Path(os.environ["HALOSIGHT_LINE_SOURCES"]), verbose=False) == blc.OUT.read_text()
