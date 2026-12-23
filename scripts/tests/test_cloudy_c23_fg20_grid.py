#!/usr/bin/env python3
"""Unit tests for scripts/cloudy_c23_fg20_grid.py (CLOUDY c23.01 / FG20 table generator)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import cloudy_c23_fg20_grid as g  # noqa: E402

# Lines copied verbatim from a CLOUDY c23.01 'save last ionization means' file (z=3, log nH=-6,
# [Z]=-3, log T=7), including run-together columns and the wrapped Iron continuation line.
ION_MEANS = """#Mean ionization distribution

 Hydrogen   -9.275  0.000-30.000 (H2)                 Log10 Mean Ionisation (over radius)
 Helium    -13.024 -6.046 -0.000
 Oxygen    -30.000-30.000-19.803-15.015-10.751 -7.037 -4.083 -2.060 -0.004
 Iron      -30.000-30.000-30.000-30.000-30.000-30.000-30.000-22.185-19.278-16.798-14.458-12.283-10.057 -8.079 -6.251 -4.678 -3.304
            -2.588 -2.035 -1.609 -1.280 -1.103 -0.893 -0.751 -0.398 -0.940 -1.954

               1      2      3      4      5      6      7      8      9     10     11     12     13     14     15     16     17
"""


def test_grid_matches_embedded_lut_axes():
    assert g.N_MODELS == 5 * 56 * 6 * 61 == 102_480
    assert (g.DENS[0], g.DENS[-1], g.DENS.size) == (-7.0, 4.0, 56)
    assert (g.METALS[0], g.METALS[-1], g.METALS.size) == (-3.0, 1.0, 6)
    assert (g.TEMPS[0], g.TEMPS[-1], g.TEMPS.size) == (3.0, 9.0, 61)
    assert [x[0] for x in g.IONS_16] == [
        "HI", "OI", "MgII", "FeII", "SiII", "CII", "SiIII", "CIII",
        "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII", "OVIII", "FeXVII",
    ]


def test_model_params_is_a_bijection_onto_the_grid():
    seen = {g.model_params(m) for m in range(g.N_MODELS)}
    assert len(seen) == g.N_MODELS
    assert g.model_params(0) == (0.0, -7.0, -3.0, 3.0)
    assert g.model_params(g.N_MODELS - 1) == (3.0, 4.0, 1.0, 9.0)
    assert g.model_params(1) == (0.0, -7.0, -3.0, 3.1)  # temperature varies fastest


def test_parse_ion_means_handles_run_together_and_wrapped_columns():
    ions = g.parse_ion_means(ION_MEANS)
    names = list(g.ELEMENTS)
    h, o, fe = names.index("Hydrogen"), names.index("Oxygen"), names.index("Iron")
    assert ions[h, 0] == np.float32(-9.275)
    assert ions[h, 2] == np.float32(-30.0)
    np.testing.assert_allclose(ions[o, :9], [-30.0, -30.0, -19.803, -15.015, -10.751, -7.037, -4.083, -2.060, -0.004])
    assert ions[fe, 16] == np.float32(-3.304)  # Fe XVII
    assert ions[fe, 26] == np.float32(-1.954)  # last stage, on the wrapped line
    assert ions[names.index("Carbon")].max() == -30.0  # absent rows stay at the floor


def test_hi_cross_section_matches_verner_1996_threshold():
    # Verner et al. (1996): sigma_HI(13.6 eV) = 6.30e-18 cm^2; zero below threshold.
    sigma = g.hi_cross_section(np.array([13.0, 13.6, 27.2]))
    assert sigma[0] == 0.0
    assert abs(sigma[1] / 6.30e-18 - 1.0) < 0.01
    assert sigma[2] < sigma[1] / 5.0


def test_rahmati13_attenuation_limits():
    atten = g.rahmati13_atten(np.array([-8.0, 2.0]), 4.0, 0.0)
    assert abs(atten[0] - 1.0) < 1e-3  # optically thin
    assert atten[1] < 1e-3  # self-shielded


def _fake_fg20(monkeypatch):
    # Synthetic FG20 table (3 frequencies, 2 redshifts) so the deck test needs no /data file.
    freq = np.array([0.1, 1.0, 10.0])
    jnu = np.array([[1e-21, 2e-21], [5e-22, 6e-22], [0.0, 1e-24]])
    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0, 1.0]), freq, jnu))


def test_make_deck_disables_trimming_and_is_parseable(monkeypatch):
    _fake_fg20(monkeypatch)
    deck = g.make_deck(0.0, -3.0, 0.2, 4.0)
    lines = deck.splitlines()
    assert g.TRIM == "set trim -20" and lines.count(g.TRIM) == 1
    assert lines.index(g.TRIM) < lines.index("hden -3.0 log")
    # numpy >= 2 reprs ("np.float64(0.1)") make CLOUDY abort; every number must be a bare float.
    assert "np." not in deck and "float64" not in deck
    sed = [ln for ln in lines if ln.startswith(("interpolate", "continue"))]
    energies = [float(ln.split("(")[1].split(",")[0]) for ln in sed]
    assert len(energies) == 3 + 4
    assert all(b > a for a, b in zip(energies, energies[1:])), energies
    assert lines[-1] == "end of lines"


def test_pack_rejects_missing_models_and_records_trim(tmp_path):
    import json

    import h5py

    h5 = tmp_path / "grid.hdf5"
    with h5py.File(h5, "w") as f:
        for el, nst in g.ELEMENTS.items():
            f.create_dataset(el, data=np.full((nst, 1, 1, 1, 2), -3.0, dtype=np.float32))
    g.cmd_pack(type("A", (), {"h5": str(h5), "dest": str(tmp_path)})())
    meta = json.loads((tmp_path / "cloudy_ions_c23_fg20_meta.json").read_text())
    assert meta["provenance"]["cloudy_trim"] == g.TRIM_DEFAULT_NOTE  # HDF5 predates the trim line
    # Extra stages: Oxygen stage 2 (O III) packed from its own row, -3 dex -> q = round(255 * 9 / 12).
    extra = np.frombuffer((tmp_path / "cloudy_ions_extra_c23_fg20.bin").read_bytes(), np.uint8)
    assert extra.size == 5 * 2 and (extra[:8] == 191).all()
    # NE row: n_e/n_H ~ 1e-3 (H II) plus a little He/metals, normalized by 1.5: q ~ 190, not the 191 of 1e-3.
    assert (extra[8:] > 180).all() and (extra[8:] < 191).all()

    with h5py.File(h5, "a") as f:
        f.attrs["cloudy_trim"] = g.TRIM
        f["Oxygen"][5, 0, 0, 0, 1] = np.nan
    try:
        g.cmd_pack(type("A", (), {"h5": str(h5), "dest": str(tmp_path)})())
    except SystemExit as exc:
        assert "missing" in str(exc)
    else:
        raise AssertionError("pack accepted a NaN model")


def test_shipped_lut_matches_meta_and_generator():
    import hashlib
    import json

    data = ROOT / "crates" / "cgs-core" / "data"
    meta = json.loads((data / "cloudy_ions_c23_fg20_meta.json").read_text())
    raw = (data / "cloudy_ions_16_c23_fg20.bin").read_bytes()
    assert hashlib.sha256(raw).hexdigest() == meta["raw_sha256"]
    assert len(raw) == int(np.prod(meta["shape"]))
    assert meta["shape"] == [16, g.REDSHIFTS.size, g.DENS.size, g.METALS.size, g.TEMPS.size]
    assert meta["redshifts"] == g.REDSHIFTS.tolist()
    assert (meta["nH_min"], meta["nH_max"], meta["T_min"], meta["T_max"]) == (-7.0, 4.0, 3.0, 9.0)
    assert meta["ions"] == [x[0] for x in g.IONS_16]
    assert meta["provenance"]["uvb_sha256"] == g.FG20_SHA256
    assert meta["provenance"]["cloudy_trim"] == g.TRIM  # rebuilt with 'set trim -20' (#1540)
    extra = (data / meta["extra"]["file"]).read_bytes()
    assert hashlib.sha256(extra).hexdigest() == meta["extra"]["raw_sha256"]
    assert meta["extra"]["shape"] == [len(g.IONS_EXTRA) + 1] + meta["shape"][1:]
    assert len(extra) == int(np.prod(meta["extra"]["shape"]))
    assert meta["extra"]["ions"] == [x[0] for x in g.IONS_EXTRA] + ["NE"] == ["OII", "OIII", "NII", "HII", "NE"]


def test_gather_and_resume_reject_shards_run_without_trim(tmp_path, monkeypatch):
    import argparse

    import pytest
    old = tmp_path / "shard_0000.npz"
    np.savez_compressed(  # a shard from the old deck: no 'trim' key
        old, ids=np.array([0]), ions=np.zeros((1, len(g.ELEMENTS), g.MAX_STAGES), np.float32),
        em=np.zeros((1, len(g.EMISSION_LABELS))), cpu=np.zeros(1, np.float32),
    )
    with pytest.raises(SystemExit, match="without"):
        g.cmd_gather(argparse.Namespace(out=str(tmp_path), h5=str(tmp_path / "x.h5"), allow_missing=True))

    calls = []
    fake = (np.zeros((len(g.ELEMENTS), g.MAX_STAGES)), np.zeros(len(g.EMISSION_LABELS)), 1.0)
    monkeypatch.setattr(g, "run_model", lambda mid, wd: calls.append(mid) or fake)
    g.cmd_run(argparse.Namespace(out=str(tmp_path), shard=0, nshards=1, ids=[0]))
    assert calls == [0]  # the untagged model was re-run, not reused
    assert str(np.load(old)["trim"]) == g.TRIM
    g.cmd_run(argparse.Namespace(out=str(tmp_path), shard=0, nshards=1, ids=[0]))
    assert calls == [0]  # a tagged shard resumes


def test_fg20_photoion_params_and_shielding_modes(monkeypatch):
    import pytest

    # Synthetic power-law SED J_nu = 1e-21 * (nu/nu_HI)^(-1) over 1..10 Ryd (dense grid for trapz).
    freq = np.geomspace(0.5, 10.0, 2000)
    jnu_col = np.where(freq >= 1.0, freq ** (-1.0), 1.0)
    monkeypatch.setitem(g._FG20_CACHE, "tab", (np.array([0.0]), freq, jnu_col[:, None]))

    gamma, sigma_bar = g.fg20_photoion_params(0.0)
    # Analytical photon flux for J_nu = 1e-21 * f^-1 on [1, 10] Ryd:
    # int_1^10 (4*pi*1e-21 / h) * f^-1 d(ln f) = (4*pi*1e-21 / h) * (1 - 1/10)
    expected_flux = (4.0 * np.pi * 1e-21 / g.H_PLANCK_ERG_S) * 0.9
    assert abs((gamma / sigma_bar) / expected_flux - 1.0) < 1e-3
    sig_lo = g.hi_cross_section(np.array([13.6 * 10.0]))[0]
    sig_hi = g.hi_cross_section(np.array([13.6]))[0]
    assert sig_lo < sigma_bar < sig_hi

    atten = g.rahmati13_atten(np.array([-8.0, 2.0]), 4.0, 0.0, shielding="fg20-derived")
    assert abs(atten[0] - 1.0) < 1e-3
    assert atten[1] < 1e-3

    with pytest.raises(ValueError, match="unknown shielding mode"):
        g.rahmati13_atten(np.array([-3.0]), 4.0, 0.0, shielding="invalid-mode")

    deck_fg09 = g.make_deck(0.0, -1.0, 0.2, 4.0, shielding="temet-fg09")
    deck_fg20 = g.make_deck(0.0, -1.0, 0.2, 4.0, shielding="fg20-derived")
    assert "np." not in deck_fg20 and "float64" not in deck_fg20
    assert g.TRIM in deck_fg20.splitlines()
    assert deck_fg20 != deck_fg09  # self-shielding differs at log nH = -1.0


def test_gather_resume_and_pack_track_shielding_mode(tmp_path, monkeypatch):
    import argparse
    import json

    import h5py
    import pytest

    shard = tmp_path / "shard_0000.npz"
    np.savez_compressed(
        shard, ids=np.array([0]), ions=np.zeros((1, len(g.ELEMENTS), g.MAX_STAGES), np.float32),
        em=np.zeros((1, len(g.EMISSION_LABELS))), cpu=np.zeros(1, np.float32),
        trim=np.array(g.TRIM), shielding=np.array("temet-fg09"),
    )
    with pytest.raises(SystemExit, match="shielding="):
        g.cmd_gather(
            argparse.Namespace(
                out=str(tmp_path), h5=str(tmp_path / "x.h5"), allow_missing=True, shielding="fg20-derived"
            )
        )

    calls = []
    fake = (np.zeros((len(g.ELEMENTS), g.MAX_STAGES)), np.zeros(len(g.EMISSION_LABELS)), 1.0)
    monkeypatch.setattr(g, "run_model", lambda mid, wd, shielding=g.DEFAULT_SHIELDING: calls.append((mid, shielding)) or fake)
    g.cmd_run(argparse.Namespace(out=str(tmp_path), shard=0, nshards=1, ids=[0], shielding="fg20-derived"))
    assert calls == [(0, "fg20-derived")]
    assert str(np.load(shard)["shielding"]) == "fg20-derived"

    h5 = tmp_path / "grid.hdf5"
    with h5py.File(h5, "w") as f:
        for el, nst in g.ELEMENTS.items():
            f.create_dataset(el, data=np.full((nst, 1, 1, 1, 2), -3.0, dtype=np.float32))
        f.attrs["cloudy_trim"] = g.TRIM
        f.attrs["self_shielding"] = "fg20-derived"
    g.cmd_pack(argparse.Namespace(h5=str(h5), dest=str(tmp_path)))
    meta = json.loads((tmp_path / "cloudy_ions_c23_fg20_meta.json").read_text())
    assert meta["provenance"]["self_shielding"] == "fg20-derived"
    assert "FG20-derived" in meta["source"]


# A complete c23.01 'save last ionization means' file from `spot` (z=0, log nH=-3, [Z]=-0.6, log T=7):
# 30 rows, "Phosphorus" glued to its first value, rows wrapped after 17 columns.
ION_MEANS_30 = (ROOT / "scripts" / "tests" / "fixtures" / "cloudy_c2301_ion_means_30el.txt").read_text()


def test_the_30_element_set_extends_the_shipped_ten(monkeypatch):
    assert list(g.ELEMENTS_30) == list(g.SYMBOLS) and len(g.ELEMENTS_30) == 30
    assert {el: g.ELEMENTS_30[el] for el in g.ELEMENTS} == g.ELEMENTS  # same rows for the ten
    assert (g.ELEMENTS_30["Hydrogen"], g.ELEMENTS_30["Helium"], g.ELEMENTS_30["Zinc"]) == (3, 3, 31)
    assert sum(g.ELEMENTS_30.values()) == 495 + 1  # every stage of H to Zn, and H2
    assert g.ELEMENT_SETS == {"10": g.ELEMENTS, "30": g.ELEMENTS_30}
    # No 'element off' line in the deck: CLOUDY solves all 30 whichever set is kept.
    monkeypatch.setitem(
        g._FG20_CACHE, "tab", (np.array([0.0]), np.array([0.5, 1.0, 2.0]), np.array([[1e-21], [1e-21], [1e-22]]))
    )
    assert "element" not in g.make_deck(0.0, -3.0, 0.0, 5.5).lower()


def test_parse_ion_means_reads_all_30_rows_of_a_real_file():
    import pytest

    assert "\n Phosphorus-" in ION_MEANS_30  # the label CLOUDY prints with no space after it
    ions = g.parse_ion_means(ION_MEANS_30, g.ELEMENTS_30, strict=True)
    assert ions.shape == (30, 31)
    names = list(g.ELEMENTS_30)
    cols = g.read_ion_columns(ION_MEANS_30)  # the fixed-column reader, independent of the regex one
    assert list(cols) == names
    for k, el in enumerate(names):
        n = len(cols[el])
        assert 1 <= n <= g.ELEMENTS_30[el], el
        np.testing.assert_array_equal(ions[k, :n], np.array(cols[el], np.float32), err_msg=el)
        assert (ions[k, n:] == -30.0).all(), el  # trimmed stages are not printed
        assert abs((10.0 ** ions[k].astype(float)).sum() - 1.0) < 2e-3, el
    assert len(cols["Zinc"]) == 31 and len(cols["Hydrogen"]) == 3
    # The ten shipped elements parse to the same numbers with either set.
    ten = g.parse_ion_means(ION_MEANS_30)
    for k, el in enumerate(g.ELEMENTS):
        np.testing.assert_array_equal(ten[k, :g.ELEMENTS[el]], ions[names.index(el), :g.ELEMENTS[el]])
    # A missing row is an error for a grid run, not a silent -30.
    without_p = "\n".join(ln for ln in ION_MEANS_30.splitlines() if not ln.startswith(" Phosphorus"))
    with pytest.raises(ValueError, match="Phosphorus"):
        g.parse_ion_means(without_p, g.ELEMENTS_30, strict=True)
    assert g.parse_ion_means(without_p, g.ELEMENTS_30)[names.index("Phosphorus")].max() == -30.0
    # CLOUDY does not print the upper stages it trimmed (row copied from the z=0, log nH=-1, log T=4 model):
    # a short row is valid and its missing stages stay at -30.
    short = ION_MEANS_30.replace(
        next(ln for ln in ION_MEANS_30.splitlines() if ln.startswith(" Carbon")),
        " Carbon     -2.336 -0.003 -2.819 -6.778 -9.490-16.936",
    )
    carbon = g.parse_ion_means(short, g.ELEMENTS_30, strict=True)[names.index("Carbon")]
    np.testing.assert_array_equal(carbon[:7], np.array([-2.336, -0.003, -2.819, -6.778, -9.490, -16.936, -30.0], np.float32))
    assert g.read_ion_columns(short)["Carbon"] == [-2.336, -0.003, -2.819, -6.778, -9.490, -16.936]


def test_run_and_gather_keep_30_elements(tmp_path, monkeypatch):
    import argparse

    import h5py
    import pytest

    seen = []
    ions = g.parse_ion_means(ION_MEANS_30, g.ELEMENTS_30, strict=True)

    def fake(mid, wd, shielding=g.DEFAULT_SHIELDING, elements=g.ELEMENTS):
        seen.append(elements)
        return ions, np.ones(len(g.EMISSION_LABELS)), 1.0

    monkeypatch.setattr(g, "run_model", fake)
    ns = argparse.Namespace(out=str(tmp_path), shard=0, nshards=1, ids=[0, 7], elements="30")
    g.cmd_run(ns)
    assert seen == [g.ELEMENTS_30, g.ELEMENTS_30]
    assert np.load(tmp_path / "shard_0000.npz")["ions"].shape == (2, 30, 31)
    g.cmd_run(ns)
    assert len(seen) == 2  # resumed
    with pytest.raises(SystemExit, match="30 elements|10 elements"):  # a 30-element shard is not a 10-element one
        g.cmd_gather(argparse.Namespace(out=str(tmp_path), h5=str(tmp_path / "x.h5"), allow_missing=True))
    h5 = tmp_path / "grid30.hdf5"
    monkeypatch.setattr(g, "sha256", lambda path: "0" * 64)
    g.cmd_gather(argparse.Namespace(out=str(tmp_path), h5=str(h5), allow_missing=True, elements="30"))
    with h5py.File(h5, "r") as f:
        assert [el for el in g.ELEMENTS_30 if el in f] == list(g.ELEMENTS_30)
        assert f["Zinc"].shape == (31, 5, 56, 6, 61) and f["Phosphorus"].attrs["NumIons"] == 16
        np.testing.assert_array_equal(f["Zinc"][:, 0, 0, 0, 7], ions[29])  # model id 7 is (z0, nH0, Z0, T7)


def _stage_h5(path, elements):
    import h5py

    with h5py.File(path, "w") as f:
        for el in sorted(elements):  # h5py lists datasets alphabetically whatever the write order
            st = np.arange(elements[el], dtype=np.float32)
            base = -0.1 * (list(g.SYMBOLS).index(el) + 1) - 0.01 * st  # one distinct value per stage
            f.create_dataset(el, data=np.broadcast_to(base[:, None, None, None, None], (elements[el], 1, 1, 1, 2)).copy())
        f.attrs["cloudy_trim"] = g.TRIM


def test_pack_stages_writes_every_stage_in_atomic_number_order(tmp_path):
    import argparse
    import gzip
    import hashlib
    import json

    import h5py
    import pytest

    for elements, n_rows in ((g.ELEMENTS, 113), (g.ELEMENTS_30, 496)):
        h5 = tmp_path / f"grid{len(elements)}.hdf5"
        _stage_h5(h5, elements)
        g.cmd_pack_stages(argparse.Namespace(h5=str(h5), dest=str(tmp_path)))
        meta = json.loads((tmp_path / g.STAGES_META).read_text())
        raw = gzip.decompress((tmp_path / g.STAGES_BIN).read_bytes())
        assert meta["shape"] == [n_rows, 1, 1, 1, 2] and len(raw) == n_rows * 2
        assert hashlib.sha256(raw).hexdigest() == meta["raw_sha256"]
        assert meta["elements"][:3] == [{"symbol": "H", "stages": 2}, {"symbol": "H2", "stages": 1}, {"symbol": "He", "stages": 3}]
        assert [e["symbol"] for e in meta["elements"][3:]] == [g.SYMBOLS[el] for el in g.SYMBOLS if el in elements][2:]
        assert sum(e["stages"] for e in meta["elements"]) == n_rows
        lut = np.frombuffer(raw, np.uint8).reshape(n_rows, 2)
        row = 0
        for el in (el for el in g.SYMBOLS if el in elements):  # atomic number, not the HDF5's alphabetical order
            with h5py.File(h5, "r") as f:
                np.testing.assert_array_equal(lut[row:row + elements[el]], g.q8(f[el][:].astype(np.float64)).reshape(-1, 2), err_msg=el)
            row += elements[el]
    # The same file twice gives the same bytes, and the rows `pack` ships are the same bytes here.
    first = (tmp_path / g.STAGES_BIN).read_bytes()
    g.cmd_pack_stages(argparse.Namespace(h5=str(h5), dest=str(tmp_path)))
    assert (tmp_path / g.STAGES_BIN).read_bytes() == first
    assert first[4:8] == bytes(4)  # no timestamp in the gzip header
    g.cmd_pack(argparse.Namespace(h5=str(h5), dest=str(tmp_path)))
    ions16 = np.frombuffer((tmp_path / "cloudy_ions_16_c23_fg20.bin").read_bytes(), np.uint8).reshape(16, 2)
    offsets = dict(zip(g.ELEMENTS_30, np.cumsum([0] + list(g.ELEMENTS_30.values()))))
    for k, (name, el, st) in enumerate(g.IONS_16):
        np.testing.assert_array_equal(lut[offsets[el] + st], ions16[k], err_msg=name)

    with h5py.File(h5, "a") as f:
        f["Zinc"][30, 0, 0, 0, 1] = np.nan
    with pytest.raises(SystemExit, match="Zinc"):
        g.cmd_pack_stages(argparse.Namespace(h5=str(h5), dest=str(tmp_path)))


def test_shipped_stage_table_matches_meta_and_the_16_ion_table():
    import gzip
    import hashlib
    import json

    data = ROOT / "crates" / "cgs-core" / "data"
    meta = json.loads((data / g.STAGES_META).read_text())
    raw = gzip.decompress((data / meta["file"]).read_bytes())
    assert hashlib.sha256(raw).hexdigest() == meta["raw_sha256"]
    assert meta["shape"] == [496, g.REDSHIFTS.size, g.DENS.size, g.METALS.size, g.TEMPS.size]
    assert [(e["symbol"], e["stages"]) for e in meta["elements"]] == [
        ("H", 2), ("H2", 1), ("He", 3), *((sym, z + 1) for z, sym in enumerate(g.SYMBOLS.values(), start=1) if z > 2),
    ]
    meta16 = json.loads((data / "cloudy_ions_c23_fg20_meta.json").read_text())
    # Same deck, executable and background; the 30-element run has its own wall time.
    assert meta["provenance"].pop("model_wall_hours") > meta16["provenance"].pop("model_wall_hours") > 0
    assert meta["provenance"] == meta16["provenance"] and meta["source"] == meta16["source"]
    lut = np.frombuffer(raw, np.uint8).reshape(496, -1)
    ions16 = np.frombuffer((data / "cloudy_ions_16_c23_fg20.bin").read_bytes(), np.uint8).reshape(16, -1)
    extra = np.frombuffer((data / "cloudy_ions_extra_c23_fg20.bin").read_bytes(), np.uint8).reshape(5, -1)
    offsets = dict(zip(g.ELEMENTS_30, np.cumsum([0] + list(g.ELEMENTS_30.values()))))
    for k, (name, el, st) in enumerate(g.IONS_16 + g.IONS_EXTRA):
        np.testing.assert_array_equal(lut[offsets[el] + st], (ions16[k] if k < 16 else extra[k - 16]), err_msg=name)


def test_spot_writes_one_row_per_stage_from_the_fixed_columns(tmp_path, monkeypatch):
    import argparse

    def fake(mid, wd, shielding=g.DEFAULT_SHIELDING, elements=g.ELEMENTS, keep=None):
        assert elements is g.ELEMENTS_30  # spot always checks the 30-row parse
        keep.mkdir(parents=True, exist_ok=True)
        (keep / f"m{mid}_ion.txt").write_text(ION_MEANS_30)

    monkeypatch.setattr(g, "run_model", fake)
    monkeypatch.setattr(g, "sha256", lambda path: "0" * 64)
    tsv = tmp_path / "direct.tsv"
    g.cmd_spot(argparse.Namespace(ids=[7543], keep=str(tmp_path / "keep"), tsv=str(tsv), elements="10"))
    rows = [ln.split("\t") for ln in tsv.read_text().splitlines() if not ln.startswith("#")]
    assert rows[0] == ["z", "log_nh", "log_z", "log_t", "element", "stage", "log10_f"]
    assert len(rows) == 1 + 113 and all(r[:4] == ["0.0", "-3.0", "-0.6", "7.0"] for r in rows[1:])
    assert [r[4:6] for r in rows[1:5]] == [["H", "1"], ["H", "2"], ["H2", "1"], ["He", "1"]]
    cols = g.read_ion_columns(ION_MEANS_30)
    fe = [float(r[6]) for r in rows[1:] if r[4] == "Fe"]
    assert fe == cols["Iron"] + [-30.0] * (27 - len(cols["Iron"]))
