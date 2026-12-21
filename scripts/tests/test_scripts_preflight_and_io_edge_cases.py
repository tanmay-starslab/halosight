"""Offline edge-case tests for utility/preflight scripts without prior dedicated pytest suites."""

from __future__ import annotations

import importlib.util
import json
import struct
import subprocess
import sys
import urllib.error
import warnings
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
SCRIPTS = Path(__file__).resolve().parent.parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------- hires_sample.py


def test_hires_sample_suite_classification():
    hs = _load("hires_sample")
    assert hs.suite({"repo": "tng50-cutouts", "oid": "1"}) == "TNG50-1"
    assert hs.suite({"repo": "auriga-viz", "oid": "au6"}) == "Auriga"
    assert hs.suite({"repo": "fire2-viz", "oid": "m12i"}) == "FIRE-2"
    assert hs.suite({"repo": "simba-viz", "oid": "s1"}) == "SIMBA"
    assert hs.suite({"repo": "tng-ill", "oid": "tng100_1"}) == "TNG100-1"
    assert hs.suite({"repo": "tng-ill", "oid": "tng300_1"}) == "TNG300-1"
    assert hs.suite({"repo": "tng-ill", "oid": "ill_1"}) == "Illustris-1"
    assert hs.suite({"repo": "other", "oid": "camels_lh0"}) == "CAMELS"
    assert hs.suite({"repo": "other", "oid": "agora_1"}) == "AGORA"


def test_hires_sample_empty_and_over_cap_catalogs(tmp_path):
    hs = _load("hires_sample")
    assert hs.pick([]) == []
    assert hs.pick([{"repo": "tng50-x", "oid": "1", "bytes": hs.CAP + 1}]) == []

    inp = tmp_path / "empty_cat.json"
    out = tmp_path / "out.json"
    inp.write_text("[]")
    proc = subprocess.run([sys.executable, str(SCRIPTS / "hires_sample.py"), str(inp), str(out)], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    assert json.loads(out.read_text()) == []


def test_hires_sample_small_suite_under_quota_and_duplicates_terminate():
    hs = _load("hires_sample")
    # Fewer TNG50-1 bundles than quota=8 (plus a duplicate oid) used to spin forever.
    cat = [
        {"repo": "tng50-a", "oid": "10", "bytes": 100},
        {"repo": "tng50-a", "oid": "10", "bytes": 100},
        {"repo": "tng50-a", "oid": "488530", "bytes": 200},
        {"repo": "camels-a", "oid": "camels_1", "bytes": 300},
    ]
    picked = hs.pick(cat, total=40)
    oids = {r["oid"] for r in picked}
    assert oids == {"10", "488530", "camels_1"}
    assert picked == hs.pick(cat, total=40)


# ---------------------------------------------------------------- verify_hosted_cells_raycast.py


def test_raycast_clip_geometry_and_degenerate_inputs():
    vr = _load("verify_hosted_cells_raycast")
    p0, p1 = vr.clip([-500.0, 0.0, 0.0], [500.0, 0.0, 0.0], 395.0)
    np.testing.assert_allclose(p0, [-395.0, 0.0, 0.0])
    np.testing.assert_allclose(p1, [395.0, 0.0, 0.0])
    # Fully inside segment is unchanged.
    q0, q1 = vr.clip([-10.0, 0.0, 0.0], [10.0, 0.0, 0.0], 100.0)
    np.testing.assert_allclose(q0, [-10.0, 0.0, 0.0])
    np.testing.assert_allclose(q1, [10.0, 0.0, 0.0])
    # Outside, tangent, zero-length, non-positive radius, and non-finite endpoints return None.
    assert vr.clip([500.0, 0.0, 0.0], [600.0, 0.0, 0.0], 100.0) is None
    assert vr.clip([-100.0, 100.0, 0.0], [100.0, 100.0, 0.0], 100.0) is None
    assert vr.clip([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], 100.0) is None
    assert vr.clip([-10.0, 0.0, 0.0], [10.0, 0.0, 0.0], 0.0) is None
    assert vr.clip([-10.0, 0.0, 0.0], [10.0, 0.0, 0.0], -5.0) is None
    assert vr.clip([float("nan"), 0.0, 0.0], [10.0, 0.0, 0.0], 100.0) is None
    assert vr.clip([-10.0, 0.0, 0.0], [float("inf"), 0.0, 0.0], 100.0) is None
    assert vr.clip([-10.0, 0.0, 0.0], [10.0, 0.0, 0.0], float("nan")) is None


def test_raycast_link_cache_and_check_object_offline(tmp_path, monkeypatch):
    vr = _load("verify_hosted_cells_raycast")
    root, cache = tmp_path / "root", tmp_path / "cache"
    vr.link_cache(root, cache)  # missing hf/ dir is a clean no-op
    src = root / "hf" / "demo-repo" / "obj1" / "gas.cgs1"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"CGS1")
    vr.link_cache(root, cache)
    dst = cache / "hf" / "demo-repo" / "resolve" / "main" / "obj1" / "gas.cgs1"
    assert dst.read_bytes() == b"CGS1"

    gal_dir = tmp_path / "cutout"
    sl_dir = gal_dir / "library" / "sightlines"
    sl_dir.mkdir(parents=True)
    gal = gal_dir / "galaxy.json"
    gal.write_text(json.dumps({"xhat": [1, 0, 0], "yhat": [0, 1, 0], "Lhat": [0, 0, 1], "center_kpc": [0, 0, 0]}))
    rec = {"id": "1", "suite": "TNG50-1", "repo": "demo-repo", "path": "obj1/gas.cgs1", "galaxy": str(gal)}

    # Empty sightlines directory produces an empty report.
    empty_rep = vr.check_object(rec, 9999, 4)
    assert empty_rep == {"id": "1", "suite": "TNG50-1", "n_rays": 0, "ions": {}, "rows": []}

    # Add one unclipped and one clipped sightline.
    np.savez(
        sl_dir / "01_unclipped.npz",
        geom=json.dumps({"start_kpc": [-100.0, 0.0, 0.0], "end_kpc": [100.0, 0.0, 0.0], "half_kpc": 100.0}),
        logN_HI=15.0,
        logN_OVI=10.0,  # filtered out by > 12 threshold
    )
    np.savez(
        sl_dir / "02_clipped.npz",
        geom=json.dumps({"start_kpc": [-500.0, 0.0, 0.0], "end_kpc": [500.0, 0.0, 0.0], "half_kpc": 500.0}),
        logN_HI=14.0,
    )
    cols = [0.0] * len(vr.ORDER)
    cols[0] = 1e15
    monkeypatch.setattr(
        vr,
        "post",
        lambda _port, _body: {
            "source": "hosted_option_b",
            "synthetic": False,
            "abundance_source": "tracked_element_fractions",
            "column_densities_cm2": cols,
            "num_cells_intersected": 42,
            "cache_status": "hit",
        },
    )
    rep = vr.check_object(rec, 9999, 8)
    assert rep["n_rays"] == 2
    assert rep["ions"]["HI"]["unclipped"]["median_dex"] == pytest.approx(0.0)
    assert rep["ions"]["HI"]["clipped"]["median_dex"] == pytest.approx(1.0)
    assert "OVI" not in rep["ions"]

    monkeypatch.setattr(
        vr,
        "post",
        lambda _port, _body: {"source": "synthetic", "synthetic": True, "abundance_source": "solar"},
    )
    with pytest.raises(AssertionError):
        vr.check_object(rec, 9999, 8)


# ---------------------------------------------------------------- uvb_photon_flux.py


def test_uvb_sigma_hi_and_phi_gamma_edge_cases(tmp_path):
    uvb = _load("uvb_photon_flux")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        s = uvb.sigma_hi(np.array([-2.0, 0.0, 0.5, 1.0, 2.0]))
    assert not caught
    assert np.all(s[:3] == 0.0) and s[3] > 0.0 and s[4] < s[3]

    # Power-law J_nu = nu^-2 starting directly at 1.0 Ryd: int_1^inf 4*pi*J0/h * nu^-2 dln(nu) = 2*pi*J0/h.
    nu = np.geomspace(1.0, 1e4, 2000)
    j21 = nu**-2
    log_phi, gamma = uvb.phi_gamma(nu, j21)
    want_phi = 2.0 * np.pi * 1e-21 / uvb.H_ERG_S
    assert log_phi == pytest.approx(np.log10(want_phi), rel=1e-3)
    assert gamma > 0.0 and np.isfinite(gamma)

    for bad_nu, bad_j in (
        ([], []),
        ([1.0], [1.0]),
        ([0.5, 2.0], [1.0]),
        ([2.0, 0.5], [1.0, 1.0]),
        ([0.1, 0.9], [1.0, 1.0]),
        ([1.1, 5.0], [1.0, 1.0]),
        ([0.0, 2.0], [1.0, 1.0]),
        ([-1.0, 2.0], [1.0, 1.0]),
        ([0.5, 2.0], [0.0, 1.0]),
        ([1.0, 2.0], [0.0, 0.0]),
        ([0.5, float("nan"), 2.0], [1.0, 1.0, 1.0]),
    ):
        with pytest.raises(ValueError):
            uvb.phi_gamma(bad_nu, bad_j)

    # treecool_gamma handles single-row files and rejects empty/1-col/non-positive files.
    single = tmp_path / "single.dat"
    single.write_text("0.0 1e-13\n")
    assert uvb.treecool_gamma(single, 0.0) == pytest.approx(1e-13)
    empty = tmp_path / "empty.dat"
    empty.write_text("")
    with pytest.raises(ValueError):
        uvb.treecool_gamma(empty, 0.0)
    onecol = tmp_path / "onecol.dat"
    onecol.write_text("0.0\n0.3\n")
    with pytest.raises(ValueError):
        uvb.treecool_gamma(onecol, 0.0)
    nonpos = tmp_path / "nonpos.dat"
    nonpos.write_text("0.0 0.0\n0.3 -1e-13\n")
    with pytest.raises(ValueError):
        uvb.treecool_gamma(nonpos, 0.0)


def test_uvb_main_rejects_sha_mismatch(tmp_path):
    uvb = _load("uvb_photon_flux")
    fg11 = tmp_path / "fg_uvb_dec11" / "fg_uvb_dec11"
    fg11.mkdir(parents=True)
    (fg11 / "fg_uvb_dec11_z_0.0.dat").write_text("0.5 1.0\n2.0 0.5\n")
    with pytest.raises(SystemExit, match="does not match"):
        uvb.main(tmp_path)


# ---------------------------------------------------------------- validate_hires_maps.py


def _write_minimal_cgs1(path: Path, n: int, flags: int = (1 << 6) | (1 << 7)) -> Path:
    cols = np.ones((12, n), dtype="<f4") if n else np.zeros((12, 0), dtype="<f4")
    with open(path, "wb") as f:
        f.write(struct.pack("<4sIQ", b"CGS1", 4, n) + struct.pack("<6d", 0, 0, 0, 0, 0, 100.0) + struct.pack("<II", 0, flags))
        f.write(cols.tobytes())
        f.write(np.zeros((8, n), "<f4").tobytes())
        f.write(struct.pack("<9d", 1, 0, 0, 0, 1, 0, 0, 0, 1))
        f.write(struct.pack("<Q", 0))
    return path


def test_validate_hires_maps_selftest_and_edge_cases(tmp_path):
    vhm = _load("validate_hires_maps")
    vhm.cmd_selftest(None)

    # decode_bin rejects zero-byte, bad magic, truncated header, bad descriptor, and block overrun.
    with pytest.raises(ValueError, match="CGSBIN01"):
        vhm.decode_bin(b"")
    with pytest.raises(ValueError, match="CGSBIN01"):
        vhm.decode_bin(b"NOTCGSBIN0000")
    with pytest.raises(ValueError, match="overruns"):
        vhm.decode_bin(b"CGSBIN01" + struct.pack("<I", 500) + b"{}")
    for bad_desc in (["f16", 0, 1], ["f32", True, 1], ["f32", -4, 1], ["f32", 0, 10]):
        hdr = json.dumps({"v": {"$cgsbin": bad_desc}}).encode()
        hdr += b" " * ((-(12 + len(hdr))) % 8)
        raw = b"CGSBIN01" + struct.pack("<I", len(hdr)) + hdr + b"\x00" * 4
        with pytest.raises(ValueError):
            vhm.decode_bin(raw)

    # Valid f64 decode.
    hdr = json.dumps({"v": {"$cgsbin": ["f64", 0, 2]}}).encode()
    hdr += b" " * ((-(12 + len(hdr))) % 8)
    raw = b"CGSBIN01" + struct.pack("<I", len(hdr)) + hdr + np.array([1.5, np.nan], "<f8").tobytes()
    decoded = vhm.decode_bin(raw)
    assert decoded["v"][0] == pytest.approx(1.5) and np.isnan(decoded["v"][1])

    # Bundle rejects zero-byte, short header, and truncated payload (even with huge n).
    zero = tmp_path / "zero.cgs1"
    zero.write_bytes(b"")
    with pytest.raises(ValueError, match="truncated CGS1 header"):
        vhm.Bundle(str(zero))
    huge = tmp_path / "huge.cgs1"
    huge.write_bytes(struct.pack("<4sIQ", b"CGS1", 4, 10**9) + b"\x00" * 56)
    with pytest.raises(ValueError, match="truncated CGS1 bundle"):
        vhm.Bundle(str(huge))

    # Empty n=0 bundle propagates cleanly through reference helpers.
    empty_b = vhm.Bundle(str(_write_minimal_cgs1(tmp_path / "empty.cgs1", 0)))
    assert empty_b.n == 0
    assert vhm.ref_prov(empty_b, "face", 10.0, 16) == (0, None)
    assert vhm.capped_mass_frac(empty_b, "face", 10.0, 16) == 0.0
    assert vhm.ref_mass_bounds(empty_b, "face", 10.0, 16) == (0.0, 0.0)
    bf = vhm.brute_fast(empty_b, "face", 10.0, 8, ["nH", "T"])
    assert np.isnan(bf["nH"]).all() and np.isnan(bf["T"]).all()
    assert vhm.dex_stats(bf["nH"], bf["nH"], np.ones((8, 8), bool)) == {"n": 0}
    with pytest.raises(ValueError):
        empty_b.cam("diagonal")

    # find_bundle returns None on missing and finds pilot 488530 layout.
    assert vhm.find_bundle(str(tmp_path), "missing") is None
    pilot = tmp_path / "hf" / "x" / "tng50-sub488530-viz" / "resolve" / "main" / "gas.cgs1"
    pilot.parent.mkdir(parents=True)
    pilot.write_bytes(b"CGS1")
    assert vhm.find_bundle(str(tmp_path), "488530") == str(pilot)


# ---------------------------------------------------------------- build_salsa_compare_fixture.py


def _write_two_chunk_snapshot(snapdir: Path, counts=(2, 3), header_total=None, nfiles=2):
    h5py = pytest.importorskip("h5py")
    snapdir.mkdir(parents=True, exist_ok=True)
    total = sum(counts) if header_total is None else header_total
    offset = 0
    for idx, c in enumerate(counts):
        p = snapdir / f"snap_091.{idx}.hdf5"
        with h5py.File(p, "w") as f:
            h = f.create_group("Header")
            h.attrs["NumFilesPerSnapshot"] = nfiles
            h.attrs["NumPart_ThisFile"] = np.array([c, 0, 0, 0, 0, 0], dtype=np.int64)
            h.attrs["NumPart_Total"] = np.array([total, 0, 0, 0, 0, 0], dtype=np.uint32)
            h.attrs["NumPart_Total_HighWord"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.uint32)
            h.attrs["BoxSize"] = 100.0
            h.attrs["Redshift"] = 0.1
            h.attrs["Time"] = 1.0 / 1.1
            h.attrs["HubbleParam"] = 0.6774
            h.attrs["Omega0"] = 0.3089
            h.attrs["OmegaLambda"] = 0.6911
            pt0 = f.create_group("PartType0")
            vals = np.arange(offset, offset + c, dtype=np.float64)
            pt0.create_dataset("Density", data=vals + 1.0)
            pt0.create_dataset("Coordinates", data=np.column_stack([vals, vals + 10.0, vals + 20.0]))
        offset += c


def test_salsa_fixture_snapshot_geometry_and_window(tmp_path):
    pytest.importorskip("h5py")
    bsf = _load("build_salsa_compare_fixture")

    empty_dir = tmp_path / "empty_snap"
    empty_dir.mkdir()
    with pytest.raises(SystemExit, match="no snapshot"):
        bsf.Snapshot(str(empty_dir))

    bad_count = tmp_path / "bad_count"
    _write_two_chunk_snapshot(bad_count, counts=(2, 3), nfiles=3)
    with pytest.raises(SystemExit, match="expected 3"):
        bsf.Snapshot(str(bad_count))

    bad_total = tmp_path / "bad_total"
    _write_two_chunk_snapshot(bad_total, counts=(2, 3), header_total=9)
    with pytest.raises(SystemExit, match="chunk counts sum"):
        bsf.Snapshot(str(bad_total))

    snapdir = tmp_path / "snap"
    _write_two_chunk_snapshot(snapdir)
    snap = bsf.Snapshot(str(snapdir))
    fields = {"density": ("Density", None), "x_pos": ("Coordinates", 0)}
    # Empty index list returns empty arrays.
    empty = snap.read([], fields)
    assert empty["density"].size == 0 and empty["x_pos"].size == 0
    # Unsorted duplicates across chunks map back correctly.
    got = snap.read([4, 1, 4, 0, 2], fields)
    np.testing.assert_allclose(got["density"], [5.0, 2.0, 5.0, 1.0, 3.0])
    np.testing.assert_allclose(got["x_pos"], [4.0, 1.0, 4.0, 0.0, 2.0])
    # Negative and out-of-range indices raise IndexError instead of wrapping to last chunk.
    with pytest.raises(IndexError):
        snap.read([-1], fields)
    with pytest.raises(IndexError):
        snap.read([5], fields)

    # salsa_window handles empty and all-zero arrays, and clamps padding.
    assert bsf.salsa_window(np.array([])) == (0, 0)
    assert bsf.salsa_window(np.zeros(10)) == (0, 0)
    tau = np.zeros(20)
    tau[10] = 1.0
    assert bsf.salsa_window(tau, pad=5) == (5, 16)
    assert bsf.salsa_window(tau, pad=50) == (0, 20)

    # check_geometry rejects empty ray, non-finite/non-positive total_dl, bad sum, and off-ray cell.
    with pytest.raises(SystemExit, match="empty ray"):
        bsf.check_geometry({"dl": np.array([]), "total_dl": 0.0, "ray_pos": np.zeros(3)}, {}, 100.0)
    for bad_total in (0.0, -5.0, float("nan"), float("inf")):
        with pytest.raises(SystemExit, match="non-positive total_dl"):
            bsf.check_geometry({"dl": np.array([50.0, 50.0]), "total_dl": bad_total, "ray_pos": np.zeros(3)}, {}, 100.0)
    for bad_dl in (np.array([10.0, 10.0]), np.array([50.0, float("nan")])):
        with pytest.raises(SystemExit, match="path lengths sum"):
            bsf.check_geometry({"dl": bad_dl, "total_dl": 100.0, "ray_pos": np.zeros(3)}, {}, 100.0)
    good_ray = {"dl": np.array([50.0, 50.0]), "total_dl": 100.0, "ray_pos": np.array([10.0, 10.0, 0.0])}
    good_cells = {
        "mass": np.array([1.0, 1.0]),
        "density": np.array([1e-3, 1e-3]),
        "x_pos": np.array([10.0, 10.0]),
        "y_pos": np.array([10.0, 10.0]),
        "z_pos": np.array([25.0, 75.0]),
    }
    bsf.check_geometry(good_ray, good_cells, 100.0)
    off_cells = dict(good_cells, x_pos=np.array([45.0, 10.0]))
    with pytest.raises(SystemExit, match="not on the ray"):
        bsf.check_geometry(good_ray, off_cells, 100.0)

    # select() exits cleanly when groupdir lacks Group/GroupPos.
    empty_groups = tmp_path / "groups"
    empty_groups.mkdir()
    with pytest.raises(SystemExit, match="no Group/GroupPos"):
        bsf.select(str(snapdir), str(empty_groups), "fake-key")

    # ray_index is bijective on a 2x2-tiled 8x8 grid.
    seen = {bsf.ray_index(ix, iy, n=8, tiles=2) for ix in range(8) for iy in range(8)}
    assert seen == set(range(64))


# ---------------------------------------------------------------- salsa_live_index.py


def test_salsa_live_index_offline(monkeypatch, capsys):
    sli = _load("salsa_live_index")
    html = (
        '<a href="/api/TNG50-1/files/abs_spectra_TNG50-1_z0.1.hdf5">1</a>'
        '<a href="/api/TNG50-1/files/integral_TNG50-1_z0.1.hdf5">2</a>'
        '<a href="/api/TNG50-1/files/other.hdf5">ignored</a>'
    )
    monkeypatch.delenv("TNG_API_KEY", raising=False)
    monkeypatch.setattr(sli, "get", lambda _url, key=None: html)
    sli.main()
    cap = capsys.readouterr()
    assert cap.out.splitlines() == ["abs_spectra_TNG50-1_z0.1.hdf5", "integral_TNG50-1_z0.1.hdf5"]
    assert cap.err == ""

    def fake_get(url, key=None):
        assert key == "secret" or "/data/spectra/" in url
        if "/data/spectra/" in url:
            return html
        if "TNG50-1/files/abs_spectra" in url:
            return json.dumps(
                {"files": ["https://example/abs_spectra_TNG50-1_z0.1.hdf5", "https://example/abs_spectra_new.hdf5", 123]}
            )
        if "TNG100-1/files/abs_spectra" in url:
            raise urllib.error.HTTPError(url, 403, "Forbidden", {}, None)
        if "TNG100-1/files/abs_integrals" in url:
            return "<html>not json</html>"
        if "TNG300-1/files/abs_spectra" in url:
            return json.dumps({"detail": "unexpected shape"})
        return json.dumps({"files": []})

    monkeypatch.setenv("TNG_API_KEY", "secret")
    monkeypatch.setattr(sli, "get", fake_get)
    sli.main()
    cap = capsys.readouterr()
    assert cap.out.splitlines() == [
        "abs_spectra_TNG50-1_z0.1.hdf5",
        "abs_spectra_new.hdf5",
        "integral_TNG50-1_z0.1.hdf5",
    ]
    assert "TNG100-1 abs_spectra: HTTP 403" in cap.err
    assert "TNG100-1 abs_integrals: invalid JSON" in cap.err
    assert "TNG300-1 abs_spectra: missing 'files' list" in cap.err
