"""Offline unit tests for uvb_photon_flux, validate_hires_maps, and validate_local_sim_pack."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import struct
import sys
import urllib.error
import urllib.request
import warnings
import zlib
from pathlib import Path
from typing import Any

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_offline_preview_pack as packlib  # noqa: E402
import uvb_photon_flux as uvb  # noqa: E402
import validate_hires_maps as vhm  # noqa: E402
import validate_local_sim_pack as vlsp  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _write_cgs1(
    path: Path,
    cols: np.ndarray | None = None,
    *,
    magic: bytes = b"CGS1",
    ver: int = 4,
    flags: int = (1 << 6) | (1 << 7),
    basis: tuple[float, ...] = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0),
    nstar: int = 0,
) -> Path:
    if cols is None:
        arr = np.zeros((12, 0), dtype="<f4")
    else:
        arr = np.asarray(cols, dtype="<f4")
    n = arr.shape[1]
    skip = (3 if (flags & 1) else 0) + sum(1 for b in (1, 2, 3) if flags & (1 << b))
    if flags & (1 << 6):
        skip += 7 + (1 if flags & (1 << 7) else 0)
    with path.open("wb") as fh:
        fh.write(
            struct.pack("<4sIQ", magic, ver, n)
            + struct.pack("<6d", 0.0, 0.0, 0.0, 0.0, 0.0, 100.0)
            + struct.pack("<II", 0, flags)
        )
        fh.write(arr.tobytes())
        fh.write(np.zeros((skip, n), dtype="<f4").tobytes())
        fh.write(struct.pack("<9d", *basis))
        fh.write(struct.pack("<Q", nstar))
    return path


def _make_cgsbin(header: dict[str, Any], payload: bytes = b"") -> bytes:
    hdr = json.dumps(header).encode("utf-8")
    hdr += b" " * ((-(12 + len(hdr))) % 8)
    return b"CGSBIN01" + struct.pack("<I", len(hdr)) + hdr + payload


def _make_valid_catalog() -> dict[str, Any]:
    return {
        "version": 2,
        "galaxy": {
            "sim": "FIRE-2",
            "snapshot": 480,
            "redshift": 0.25,
            "TNG_H": 0.7,
            "R200c_kpc": 200.0,
            "M200c_Msun": 1.0e12,
            "Mstar_Msun": 5.0e10,
            "SFR_Msun_yr": 2.0,
            "SubhaloVel_kms": [1.0, -2.0, 3.0],
            "center_kpc": [0.0, 0.0, 0.0],
            "box_size_kpc": 600.0,
            "bounds_kpc": [-300.0, 300.0, -300.0, 300.0, -300.0, 300.0],
        },
        "ions": ["HI", "OVI"],
        "entries": [
            {
                "id": "s1",
                "b_kpc": 20.0,
                "azimuth_deg": 30.0,
                "inclination_deg": 45.0,
                "v_sys": 12.0,
                "p0": [-100.0, 20.0, 0.0],
                "p1": [100.0, 20.0, 0.0],
                "logN": {"HI": 15.0, "OVI": None},
                "logN_aod": {"HI": 15.0},
                "W_kms": {"HI": 120.0, "OVI": None},
            }
        ],
    }


def _write_valid_pack(path: Path, *, dim: int = 8, object_id: str = "halo-1") -> Path:
    cube = np.arange(dim**3, dtype=np.uint8).reshape(dim, dim, dim)
    item = packlib.VolumeItem(object_id=object_id, cube=cube, level=0, field="density")
    packlib.build_pack([item], path, target_dim=dim, codec="zlib", compression_level=1)
    return path


def _write_raw_pack(path: Path, entries: list[packlib.TocEntry], payloads: list[bytes]) -> Path:
    blob = b"".join(payloads)
    toc = packlib.serialize_toc(entries)
    header = packlib.HEADER_STRUCT.pack(
        packlib.MAGIC,
        packlib.FORMAT_VERSION,
        0,
        len(entries),
        packlib.HEADER_SIZE + len(blob),
        len(toc),
        zlib.crc32(toc) & 0xFFFFFFFF,
        0,
    )
    path.write_bytes(header + blob + toc)
    return path


class _FakeHTTPResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._body = body
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _FakeHTTPResponse:
        return self

    def __exit__(self, *exc: object) -> None:
        return None


# ---------------------------------------------------------------------------
# scripts/uvb_photon_flux.py
# ---------------------------------------------------------------------------


def test_uvb_sigma_hi_handles_special_values_without_warnings() -> None:
    arr = np.array([-np.inf, -10.0, 0.0, 0.999, 1.0, 2.0, 1.0e150, np.inf, np.nan])
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        out = uvb.sigma_hi(arr)
    assert not caught
    assert out.shape == arr.shape
    assert np.all(out[:4] == 0.0)
    assert out[4] == pytest.approx(6.3e-18, rel=0.05)
    assert 0.0 < out[5] < out[4]
    assert out[6] == 0.0
    assert out[7] == 0.0
    assert np.isnan(out[8])

    # Scalar, 2-D, and empty inputs keep shapes.
    assert uvb.sigma_hi(1.0).shape == ()
    assert uvb.sigma_hi(np.array([[0.5, 1.0], [2.0, np.inf]])).shape == (2, 2)
    assert uvb.sigma_hi([]).shape == (0,)

    for bad in ([True, False], [1.0 + 1.0j, 2.0], ["bad"]):
        with pytest.raises(ValueError):
            uvb.sigma_hi(bad)  # type: ignore[arg-type]


def test_uvb_phi_gamma_accuracy_and_rejections() -> None:
    # Exact power-law straddling 1.0 Ryd verifies log-log interpolation + trapezoidal integral.
    nu = np.geomspace(0.5, 1.0e4, 4000)
    j21 = nu ** (-2.0)
    log_phi, gamma = uvb.phi_gamma(nu, j21)
    expected_phi = 2.0 * np.pi * 1.0e-21 / uvb.H_ERG_S
    assert log_phi == pytest.approx(math.log10(expected_phi), rel=1.0e-3)
    assert gamma > 0.0 and math.isfinite(gamma)

    # Zero flux strictly below 1.0 Ryd is fine when nu == 1.0 Ryd is explicitly present.
    lp_knot, g_knot = uvb.phi_gamma([0.5, 1.0, 2.0, 4.0], [0.0, 1.0, 0.25, 0.0625])
    assert math.isfinite(lp_knot) and g_knot > 0.0

    for bad_nu, bad_j in (
        ([], []),
        ([1.0], [1.0]),
        ([[1.0, 2.0]], [[1.0, 1.0]]),
        ([0.5, 2.0], [1.0]),
        ([1.0, 1.0, 2.0], [1.0, 1.0, 1.0]),
        ([2.0, 1.0], [1.0, 1.0]),
        ([0.0, 2.0], [1.0, 1.0]),
        ([-1.0, 2.0], [1.0, 1.0]),
        ([0.2, 0.8], [1.0, 1.0]),
        ([0.5, 1.0], [1.0, 1.0]),
        ([1.5, 4.0], [1.0, 1.0]),
        ([1.0, 2.0], [1.0, -0.1]),
        ([0.5, 2.0], [0.0, 1.0]),
        ([0.5, 2.0], [1.0, 0.0]),
        ([1.0, 2.0], [0.0, 0.0]),
        ([0.5, float("nan"), 2.0], [1.0, 1.0, 1.0]),
        ([0.5, 2.0], [1.0, float("inf")]),
        ([1.0, 2.0], [1.0e308, 1.0e308]),
        ([True, True], [1.0, 1.0]),
        ([1.0, 2.0], [True, False]),
        ([1.0 + 0.0j, 2.0], [1.0, 1.0]),
    ):
        with pytest.raises(ValueError):
            uvb.phi_gamma(bad_nu, bad_j)  # type: ignore[arg-type]


def test_uvb_treecool_gamma_edge_cases(tmp_path: Path) -> None:
    good = tmp_path / "good.dat"
    good.write_text("# header comment\n\n0.0 1.0e-13\n0.30103 4.0e-13 # inline comment\n0.60206 0.0\n")
    assert uvb.treecool_gamma(good, 0.0) == pytest.approx(1.0e-13)
    assert uvb.treecool_gamma(str(good), 1.0) == pytest.approx(4.0e-13, rel=1.0e-4)  # type: ignore[arg-type]
    assert uvb.treecool_gamma(good, 0.41421356237) == pytest.approx(2.0e-13, rel=1.0e-3)
    assert uvb.treecool_gamma(good, 10.0) == pytest.approx(4.0e-13, rel=1.0e-4)  # clamped

    for bad_z in (-0.01, -1.0, float("nan"), float("inf"), True, "0.5"):
        with pytest.raises(ValueError):
            uvb.treecool_gamma(good, bad_z)  # type: ignore[arg-type]

    with pytest.raises(FileNotFoundError):
        uvb.treecool_gamma(tmp_path / "missing.dat", 0.0)
    with pytest.raises(FileNotFoundError):
        uvb.treecool_gamma(tmp_path, 0.0)
    with pytest.raises(ValueError):
        uvb.treecool_gamma(Path("bad\x00.dat"), 0.0)

    bad_files = {
        "empty.dat": "",
        "comments.dat": "# only comments\n   \n",
        "onecol.dat": "0.0\n0.3\n",
        "text.dat": "abc def\n",
        "nan_x.dat": "nan 1e-13\n0.3 2e-13\n",
        "inf_y.dat": "0.0 inf\n0.3 2e-13\n",
        "nonpos.dat": "0.0 0.0\n0.3 -1e-13\n",
        "unsorted.dat": "0.3 2e-13\n0.0 1e-13\n",
        "duplicate.dat": "0.0 1e-13\n0.0 2e-13\n",
        "underflow.dat": "0.0 1e-324\n",
    }
    for name, content in bad_files.items():
        p = tmp_path / name
        p.write_text(content, encoding="utf-8")
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            with pytest.raises(ValueError):
                uvb.treecool_gamma(p, 0.0)
        assert not caught, f"unexpected warnings for {name}: {caught}"


def test_uvb_main_end_to_end_and_failures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        uvb.main(tmp_path / "nope")
    with pytest.raises(SystemExit):
        uvb.main(Path("bad\x00dir"))

    fg11_dir = tmp_path / "fg_uvb_dec11" / "fg_uvb_dec11"
    fg20_dir = tmp_path / "fg20"
    fg11_dir.mkdir(parents=True)
    fg20_dir.mkdir(parents=True)

    tc_text = "0.0 1.0e-13\n0.7 1.0e-12\n"
    (fg11_dir / "TREECOOL_fg_dec11").write_text(tc_text, encoding="utf-8")
    (fg20_dir / "fg20_treecool_eff_default.dat").write_text(tc_text, encoding="utf-8")

    fg11_hashes: dict[float, str] = {}
    spec_text = "0.5 1.0\n1.0 0.5\n2.0 0.125\n4.0 0.03125\n"
    for z in uvb.Z_NODES:
        p = fg11_dir / f"fg_uvb_dec11_z_{z}.dat"
        data = spec_text.encode("utf-8")
        p.write_bytes(data)
        fg11_hashes[z] = hashlib.sha256(data).hexdigest()

    f20 = fg20_dir / "fg20_spec_nu.dat"
    header = " ".join(str(z) for z in uvb.Z_NODES)
    rows = [
        "0.5 " + " ".join(["1.0"] * len(uvb.Z_NODES)),
        "1.0 " + " ".join(["0.5"] * len(uvb.Z_NODES)),
        "2.0 " + " ".join(["0.125"] * len(uvb.Z_NODES)),
        "4.0 " + " ".join(["0.03125"] * len(uvb.Z_NODES)),
    ]
    f20_bytes = (header + "\n" + "\n".join(rows) + "\n").encode("utf-8")
    f20.write_bytes(f20_bytes)

    monkeypatch.setattr(uvb, "FG11_SHA256", fg11_hashes)
    monkeypatch.setattr(uvb, "FG20_SHA256", hashlib.sha256(f20_bytes).hexdigest())

    uvb.main(tmp_path)
    out = capsys.readouterr().out
    assert "FG11  z  log10_Phi_H  Gamma_HI/TREECOOL" in out
    assert "FG20  z  log10_Phi_H  Gamma_HI/TREECOOL" in out

    # Malformed FG20 row width (with matching patched hash) exits cleanly.
    bad_f20 = (header + "\n0.5 1.0\n1.0 0.5\n").encode("utf-8")
    f20.write_bytes(bad_f20)
    monkeypatch.setattr(uvb, "FG20_SHA256", hashlib.sha256(bad_f20).hexdigest())
    with pytest.raises(SystemExit, match="header width"):
        uvb.main(tmp_path)

    # Missing z node in FG20 exits cleanly instead of AssertionError.
    miss_z = ("0.0 0.5 1.0 2.0 9.0\n0.5 1 1 1 1 1\n2.0 1 1 1 1 1\n").encode("utf-8")
    f20.write_bytes(miss_z)
    monkeypatch.setattr(uvb, "FG20_SHA256", hashlib.sha256(miss_z).hexdigest())
    with pytest.raises(SystemExit, match="missing redshift"):
        uvb.main(tmp_path)

    # Malformed FG11 file (with matching patched hash) exits cleanly.
    bad_fg11 = b"# empty\n"
    p0 = fg11_dir / "fg_uvb_dec11_z_0.0.dat"
    p0.write_bytes(bad_fg11)
    fg11_hashes[0.0] = hashlib.sha256(bad_fg11).hexdigest()
    with pytest.raises(SystemExit, match="no data rows"):
        uvb.main(tmp_path)


# ---------------------------------------------------------------------------
# scripts/validate_hires_maps.py
# ---------------------------------------------------------------------------


def test_vhm_validators_and_output_path_safety(tmp_path: Path) -> None:
    assert vhm._parse_sizes(" 64 , 128 ") == (64, 128)
    for bad in ("", "0", "-8", "64,abc", "64,0"):
        with pytest.raises(ValueError):
            vhm._parse_sizes(bad)

    for bad_id in ("", "  ", ".", "..", "a/b", "a\\b", "a..b", "a\x00b", 123):
        with pytest.raises(ValueError):
            vhm._require_safe_id(bad_id)

    out_dir = tmp_path / "out"
    out_dir.mkdir()
    assert vhm._safe_output_path(str(out_dir), "488530.run.json").endswith("488530.run.json")
    outside = tmp_path / "escape.json"
    outside.write_text("{}", encoding="utf-8")
    os.symlink(outside, out_dir / "link.json")
    with pytest.raises(ValueError, match="escapes directory"):
        vhm._safe_output_path(str(out_dir), "link.json")

    for bad_url in ("", "file:///etc/passwd", "ftp://example.com/a", "http://", "javascript:alert(1)"):
        with pytest.raises(ValueError):
            vhm._validate_http_url(bad_url)
    with pytest.raises(ValueError):
        vhm._validate_http_url("https://evil.example/a", allowed_schemes=("https",), allowed_hosts=("huggingface.co",))

    dest: dict[str, Any] = {}
    vhm._read_proc_mem(None, dest)
    vhm._read_proc_mem(-1, dest)
    vhm._read_proc_mem(True, dest)
    vhm._read_proc_mem(999999999, dest)
    assert dest == {}


def test_vhm_srv_offline_edge_cases(monkeypatch: pytest.MonkeyPatch) -> None:
    for bad_base in ("", "file:///etc/passwd", "ftp://127.0.0.1:8000"):
        with pytest.raises(ValueError):
            vhm.Srv(bad_base)

    srv = vhm.Srv("http://127.0.0.1:8801/")
    with pytest.raises(ValueError, match="must start with"):
        srv.call("GET", "api/maps")

    closed = {"flag": False}

    class _TrackedHTTPError(urllib.error.HTTPError):
        def close(self) -> None:
            closed["flag"] = True
            super().close()

    def fake_http_err(req: Any, timeout: float = 0) -> Any:
        raise _TrackedHTTPError(req.full_url, 503, "Busy", {}, io.BytesIO(b'{"code":"busy"}'))  # type: ignore[arg-type]

    monkeypatch.setattr(urllib.request, "urlopen", fake_http_err)
    st, payload, _ = srv.call("GET", "/api/health")
    assert st == 503 and payload == {"code": "busy"} and closed["flag"] is True

    # Non-JSON raw response fallback.
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _FakeHTTPResponse(b"<html>err</html>", 502))
    st, payload, _ = srv.call("GET", "/api/health")
    assert st == 502 and "raw" in payload

    # Job flow with special ID (quoted in URL) and CGSBIN01 payload.
    seen_urls: list[str] = []
    vals = np.array([1.0, 2.0, np.nan, 4.0], dtype="<f4")
    cgsbin = _make_cgsbin({"width": 2, "height": 2, "values": {"$cgsbin": ["f32", 0, 4]}}, vals.tobytes())

    def fake_job_flow(req: Any, timeout: float = 0) -> _FakeHTTPResponse:
        seen_urls.append(req.full_url)
        if req.full_url.endswith("/api/maps/render"):
            return _FakeHTTPResponse(b'{"code":"use_jobs"}', 409)
        if req.full_url.endswith("/api/maps/jobs"):
            return _FakeHTTPResponse(b'{"id":"job/1?x=2"}', 202)
        if "result=false" in req.full_url:
            return _FakeHTTPResponse(b'{"state":"done","stages":{"render":1}}', 200)
        return _FakeHTTPResponse(_make_cgsbin({"result": {"width": 2, "height": 2, "values": {"$cgsbin": ["f32", 0, 4]}}}, vals.tobytes()), 200)

    monkeypatch.setattr(urllib.request, "urlopen", fake_job_flow)
    res = srv.map(vhm.body("obj1", "face", "nH", "column", 2, 10.0), poll=0.0, timeout=5.0)
    assert res["status"] == 200 and res["path"] == "job" and res["vals"].shape == (2, 2)
    assert np.isnan(res["vals"][1, 0])
    assert any("job%2F1%3Fx%3D2" in u for u in seen_urls)

    # timeout=0 does not raise UnboundLocalError.
    def fake_timeout(req: Any, timeout: float = 0) -> _FakeHTTPResponse:
        if req.full_url.endswith("/api/maps/render"):
            return _FakeHTTPResponse(b'{"code":"use_jobs"}', 409)
        return _FakeHTTPResponse(b'{"id":"j1"}', 202)

    monkeypatch.setattr(urllib.request, "urlopen", fake_timeout)
    res_to = srv.map(vhm.body("obj1", "face", "nH", "column", 2, 10.0), poll=0.0, timeout=0.0)
    assert res_to["status"] == 0 and res_to["path"] == "job"

    # Malformed 202 without job id.
    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda req, timeout=0: _FakeHTTPResponse(b'{"code":"use_jobs"}', 409)
        if req.full_url.endswith("/render")
        else _FakeHTTPResponse(b"{}", 202),
    )
    res_bad_job = srv.map(vhm.body("obj1", "face", "nH", "column", 2, 10.0))
    assert res_bad_job["status"] == 202 and res_bad_job["path"] == "job"

    # Malformed poll response (non-dict) and non-200 poll status.
    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda req, timeout=0: _FakeHTTPResponse(b'{"code":"use_jobs"}', 409)
        if req.full_url.endswith("/render")
        else (
            _FakeHTTPResponse(b'{"id":"j2"}', 202)
            if req.full_url.endswith("/jobs")
            else _FakeHTTPResponse(b"[1,2,3]", 200)
        ),
    )
    res_nondict = srv.map(vhm.body("obj1", "face", "nH", "column", 2, 10.0))
    assert res_nondict["code"] == "invalid_response"

    # Malformed sync 200 shapes / dims.
    for bad_hdr in (
        {"width": 2, "height": 2},
        {"width": 0, "height": 2, "values": []},
        {"width": True, "height": 2, "values": [1.0, 2.0]},
        {"width": 2, "height": 2, "values": [1.0, 2.0]},
    ):
        monkeypatch.setattr(
            urllib.request, "urlopen", lambda req, timeout=0, h=bad_hdr: _FakeHTTPResponse(_make_cgsbin(h), 200)
        )
        bad_res = srv.map(vhm.body("obj1", "face", "nH", "column", 2, 10.0))
        assert bad_res["code"] == "invalid_response"

    # Normal CGSBIN01 decode via call().
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _FakeHTTPResponse(cgsbin, 200))
    st, dec, _ = srv.call("POST", "/api/maps/render", binary=True)
    assert st == 200 and dec["width"] == 2 and dec["values"].dtype == np.float32


def test_vhm_decode_bin_bundle_and_find_bundle(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="bytes-like"):
        vhm.decode_bin("not bytes")
    with pytest.raises(ValueError, match="non-finite"):
        vhm.decode_bin(_make_cgsbin({"x": 1.0}).replace(b"1.0", b"NaN"))

    mem_raw = memoryview(_make_cgsbin({"a": [{"$cgsbin": ["f64", 0, 2]}]}, np.array([2.5, -1.0], "<f8").tobytes()))
    assert np.allclose(vhm.decode_bin(mem_raw)["a"][0], [2.5, -1.0])

    # Bundle rejects bad magic with ValueError (not AssertionError), NUL path, and non-finite basis.
    bad_magic = _write_cgs1(tmp_path / "bad_magic.cgs1", magic=b"NOPE")
    with pytest.raises(ValueError, match="magic"):
        vhm.Bundle(str(bad_magic))
    with pytest.raises(ValueError, match="invalid CGS1 path"):
        vhm.Bundle("bad\x00.cgs1")
    bad_basis = _write_cgs1(tmp_path / "bad_basis.cgs1", basis=(float("nan"), 0, 0, 0, 1, 0, 0, 0, 1))
    with pytest.raises(ValueError, match="non-finite"):
        vhm.Bundle(str(bad_basis))

    # find_bundle rejects traversal and escapes glob metacharacters.
    cache = tmp_path / "cache"
    b1 = cache / "hf" / "repo" / "obj1" / "gas.cgs1"
    b1.parent.mkdir(parents=True)
    _write_cgs1(b1)
    assert vhm.find_bundle(None, "obj1") is None
    assert vhm.find_bundle(str(tmp_path / "missing"), "obj1") is None
    assert vhm.find_bundle(str(cache), "*") is None
    assert vhm.find_bundle(str(cache), "obj?") is None
    assert vhm.find_bundle(str(cache), "obj[1]") is None
    assert vhm.find_bundle(str(cache), "obj1") == str(b1.resolve())
    for bad_oid in ("../secret", "a/b", "a\\b", "obj..1", "", ".."):
        with pytest.raises(ValueError):
            vhm.find_bundle(str(cache), bad_oid)

    # Symlink escaping cache is ignored.
    outside = tmp_path / "outside.cgs1"
    _write_cgs1(outside)
    esc = cache / "hf" / "repo" / "esc_obj" / "gas.cgs1"
    esc.parent.mkdir(parents=True)
    os.symlink(outside, esc)
    assert vhm.find_bundle(str(cache), "esc_obj") is None


def test_vhm_reference_math_edge_cases(tmp_path: Path) -> None:
    # One valid cell and one invalid cell with NaN nH.
    cols = np.zeros((12, 2), dtype="<f4")
    cols[6] = [1.0, float("nan")]  # nH
    cols[7] = [1.0e5, 1.0e5]  # T
    cols[8] = [0.2, 0.2]  # Z
    cols[9] = [2.0, 2.0]  # hsml
    cols[10] = [2.0 / vhm.VOLC, 0.0]  # m (second invalid)
    bundle = vhm.Bundle(str(_write_cgs1(tmp_path / "two.cgs1", cols)))

    lo, hi = vhm.ref_mass_bounds(bundle, "face", 10.0, 32)
    assert math.isfinite(lo) and math.isfinite(hi) and lo == pytest.approx(hi)

    for bad_half in (0.0, -1.0, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            vhm.ref_mass_bounds(bundle, "face", bad_half, 16)
        with pytest.raises(ValueError):
            vhm.coarse_mass_frac(bundle, "face", bad_half, 16)
        with pytest.raises(ValueError):
            vhm.map_mass(np.zeros((16, 16)), bad_half, 16)
        with pytest.raises(ValueError):
            vhm.ref_prov(bundle, "face", bad_half, 16)
    for bad_n in (0, -4, True, 4.5):
        with pytest.raises(ValueError):
            vhm.ref_mass_bounds(bundle, "face", 10.0, bad_n)
        with pytest.raises(ValueError):
            vhm.brute_fast(bundle, "face", 10.0, bad_n, ["nH"])

    for bad_depth in (0.0, -1.0, float("nan"), float("inf"), False):
        with pytest.raises(ValueError):
            vhm.ref_prov(bundle, "face", 10.0, 16, depth=bad_depth)
    assert vhm.ref_prov(bundle, "face", 10.0, 16, depth=5.0)[0] == 2

    with pytest.raises(ValueError):
        vhm.m4_projected_table(0)
    with pytest.raises(ValueError):
        vhm.m4_projected_table(True)

    # kern handles NaN and +/-inf without crashing or warning.
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        kv = vhm.kern(np.array([-np.inf, -1.0, -0.5, 0.0, 0.5, 1.0, np.inf, np.nan]))
    assert not caught
    assert kv[0] == 0.0 and kv[1] == 0.0 and kv[2] == pytest.approx(kv[4])
    assert kv[3] == 1.0 and kv[5] == 0.0 and kv[6] == 0.0 and np.isnan(kv[7])

    with pytest.raises(ValueError, match="unsupported field"):
        vhm.brute_fast(bundle, "face", 10.0, 16, ["m"])
    with pytest.raises(ValueError, match="shift"):
        vhm.brute_fast(bundle, "face", 10.0, 16, ["nH"], shift=(float("nan"), 0.0))

    for bad_arr, bad_f in (
        (np.zeros((4, 4)), 0),
        (np.zeros((4, 4)), -2),
        (np.zeros((4, 4)), True),
        (np.zeros((4, 6)), 2),
        (np.zeros((0, 0)), 2),
        (np.zeros((5, 5)), 2),
        (np.zeros(4), 2),
    ):
        with pytest.raises(ValueError):
            vhm.blockmean(bad_arr, bad_f)

    # dex_stats suppresses inf-inf warnings and checks shape mismatches.
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        st = vhm.dex_stats([np.inf, 1.0, np.nan], [np.inf, 1.5, 2.0], [True, True, True])
    assert not caught
    assert st["n"] == 1 and st["p50"] == pytest.approx(0.5)
    with pytest.raises(ValueError, match="shape mismatch"):
        vhm.dex_stats(np.zeros((2, 2)), np.zeros((2, 3)), np.ones((2, 2), bool))


def test_vhm_cmd_guards_and_cli_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # _decode_nh_cube rejects unsafe repo/oid and bad manifest paths/dims before network (mocked).
    pytest.importorskip("PIL")
    for bad_repo, bad_oid in (("../r", "1"), ("repo", "a/b")):
        with pytest.raises(ValueError):
            vhm._decode_nh_cube(bad_repo, bad_oid, "L1")

    bad_man = {
        "levels": {"L1": {"n": 0, "half_kpc": 10.0, "voxel_kpc": 1.0}},
        "gas": {"fields": {"nH": {"cubes": {"L1": {"vmin": -5, "vmax": 0, "webp": {"paths": ["a.webp"]}}}}}},
    }
    monkeypatch.setattr(
        urllib.request, "urlopen", lambda url, timeout=0: _FakeHTTPResponse(json.dumps(bad_man).encode(), 200)
    )
    with pytest.raises(ValueError, match="dimension"):
        vhm._decode_nh_cube("repo", "obj1", "L1")

    bad_man["levels"]["L1"]["n"] = 4
    for bad_path in ([], ["../escape.webp"], ["/abs.webp"], ["a\\b.webp"]):
        bad_man["gas"]["fields"]["nH"]["cubes"]["L1"]["webp"]["paths"] = bad_path
        monkeypatch.setattr(
            urllib.request, "urlopen", lambda url, timeout=0: _FakeHTTPResponse(json.dumps(bad_man).encode(), 200)
        )
        with pytest.raises(ValueError):
            vhm._decode_nh_cube("repo", "obj1", "L1")

    # cmd_cmp handles all-NaN difference (finite vs NaN) without warning/crash.
    out_dir = tmp_path / "out"
    out_dir.mkdir()

    class _DiffSrv:
        def __init__(self, base: str) -> None:
            self.base = base

        def map(self, body: dict[str, Any]) -> dict[str, Any]:
            arr = np.full((2, 2), 1.0 if "8801" in self.base else np.nan, dtype=np.float32)
            return {"status": 200, "vals": arr, "wall_s": 0.01}

    monkeypatch.setattr(vhm, "Srv", _DiffSrv)
    args = argparse.Namespace(server="http://127.0.0.1:8801", server2="http://127.0.0.1:8802", object="488530", out=str(out_dir))
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        vhm.cmd_cmp(args)
    assert not caught
    cmp_doc = json.loads((out_dir / "488530.threads.json").read_text(encoding="utf-8"))
    assert all(not c["ok"] and math.isnan(c["max_abs_diff"]) for c in cmp_doc["checks"])

    # cmd_run raises FileNotFoundError when render succeeds but bundle is missing.
    class _OkSrv:
        def __init__(self, base: str) -> None:
            self.base = base

        def call(self, *a: Any, **kw: Any) -> tuple[int, dict[str, Any], float]:
            return 200, {}, 0.0

        def map(self, body: dict[str, Any]) -> dict[str, Any]:
            return {"status": 200, "vals": np.ones((2, 2), dtype=np.float32), "wall_s": 0.01, "path": "render"}

    monkeypatch.setattr(vhm, "Srv", _OkSrv)
    run_args = argparse.Namespace(
        server="http://127.0.0.1:8801",
        cache=str(tmp_path),
        object="missing_oid",
        out=str(out_dir),
        pid=None,
        sha=None,
        expected_bytes=None,
    )
    with pytest.raises(FileNotFoundError):
        vhm.cmd_run(run_args)

    # CLI validation rejects bad dims, IDs, and schemes with exit code 2.
    for argv in (
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--n", "0"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--clients", "-1"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--fov", "nan"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--cube-half", "0"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--pid", "0"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--object", "../bad"],
        ["run", "--server", "http://127.0.0.1:8801", "--out", str(out_dir), "--cold", "a/b"],
        ["run", "--server", "file:///etc/passwd", "--out", str(out_dir)],
        ["cmp", "--server", "http://127.0.0.1:8801", "--server2", "ftp://bad", "--out", str(out_dir)],
    ):
        monkeypatch.setattr(sys, "argv", ["validate_hires_maps.py", *argv])
        with pytest.raises(SystemExit) as exc:
            vhm.main()
        assert exc.value.code == 2


# ---------------------------------------------------------------------------
# scripts/validate_local_sim_pack.py
# ---------------------------------------------------------------------------


def test_vlsp_numeric_catalog_and_json_bomb_edges(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert vlsp._is_finite_number(np.float32(1.5)) is True
    for bad in (True, False, np.bool_(True), float("nan"), float("inf"), 10**400, 1 + 2j, "1.0"):
        assert vlsp._is_finite_number(bad) is False

    # Non-dict root.
    summary, issues = vlsp.validate_catalog_data([])
    assert summary.valid is False and any(i.code == "CATALOG_NOT_OBJECT" for i in issues)

    # Alias 'z' validated even when 'redshift' is also present; extreme ray yields non-finite message.
    cat = _make_valid_catalog()
    cat["galaxy"]["z"] = -0.5
    cat["galaxy"]["version"] = 2
    cat["version"] = True
    cat["ions"] = ["HI", " ", "HI"]
    cat["galaxy"]["SFR_Msun_yr"] = -1.0
    cat["galaxy"]["snapshot"] = -1
    cat["galaxy"]["box_size_kpc"] = 0.0
    cat["galaxy"]["bounds_kpc"] = [10.0, 5.0, 0.0, 1.0, 0.0, 1.0]
    cat["entries"][0]["azimuth_deg"] = 500.0
    cat["entries"][0]["inclination_deg"] = 200.0
    cat["entries"][0]["v_sys"] = vlsp.SPEED_OF_LIGHT_KMS
    cat["entries"][0]["p0"] = [-1.0e308, 0.0, 0.0]
    cat["entries"][0]["p1"] = [1.0e308, 0.0, 0.0]
    cat["entries"].append("not-a-dict")

    summary, issues = vlsp.validate_catalog_data(cat)
    assert summary.valid is False
    codes = {i.code for i in issues}
    assert {
        "INVALID_VERSION",
        "INVALID_ION_NAME",
        "DUPLICATE_ION",
        "REDSHIFT_OUT_OF_RANGE",
        "INVALID_SFR",
        "INVALID_SNAPSHOT",
        "INVALID_BOX_SIZE",
        "DEGENERATE_BOUNDS",
        "INVALID_AZIMUTH",
        "INVALID_INCLINATION",
        "INVALID_V_SYS",
        "DEGENERATE_RAY",
        "INVALID_ENTRY_TYPE",
    }.issubset(codes)
    assert any(i.code == "DEGENERATE_RAY" and "non-finite" in i.message for i in issues)

    # Also test invalid alias z = NaN.
    cat_nan_z = _make_valid_catalog()
    cat_nan_z["galaxy"]["z"] = float("nan")
    _, issues_nan = vlsp.validate_catalog_data(cat_nan_z)
    assert any(i.code == "INVALID_REDSHIFT" and i.location.endswith("galaxy.z") for i in issues_nan)

    # validate_catalog_file rejects empty, directory, NUL, invalid UTF-8, and deep JSON nesting.
    for bad_path in ("", "bad\x00catalog.json"):
        s, iss = vlsp.validate_catalog_file(bad_path)
        assert s is None and any(i.code == "INVALID_CATALOG_JSON" for i in iss)
    s_dir, iss_dir = vlsp.validate_catalog_file(tmp_path)
    assert s_dir is None and any(i.code == "CATALOG_NOT_FILE" for i in iss_dir)
    s_miss, iss_miss = vlsp.validate_catalog_file(tmp_path / "missing.json")
    assert s_miss is None and any(i.code == "MISSING_CATALOG" for i in iss_miss)

    deep = tmp_path / "deep.json"
    deep.write_text("[" * 200 + "]" * 200, encoding="utf-8")
    s_deep, iss_deep = vlsp.validate_catalog_file(deep)
    assert s_deep is not None and s_deep.valid is False
    assert any(i.code == "CATALOG_NOT_OBJECT" for i in iss_deep)

    # Past the interpreter's recursion limit (1000 up to Python 3.11, more in the C scanner of 3.12 and
    # newer) the same nesting is a JSON error. Either way it is rejected, not raised.
    deep.write_text("[" * 2000 + "]" * 2000, encoding="utf-8")
    s_deep, iss_deep = vlsp.validate_catalog_file(deep)
    assert s_deep is None or s_deep.valid is False
    assert {i.code for i in iss_deep} in ({"CATALOG_NOT_OBJECT"}, {"INVALID_CATALOG_JSON"})

    # Also verify RecursionError from deeply nested JSON is caught cleanly.
    real_loads = json.loads

    def _boom_loads(*a: Any, **kw: Any) -> Any:
        raise RecursionError("max recursion depth")

    monkeypatch.setattr(json, "loads", _boom_loads)
    s_rec, iss_rec = vlsp.validate_catalog_file(deep)
    monkeypatch.setattr(json, "loads", real_loads)
    assert s_rec is None and any(i.code == "INVALID_CATALOG_JSON" for i in iss_rec)

    bad_utf8 = tmp_path / "utf8.json"
    bad_utf8.write_bytes(b"\xff\xfe")
    s_u8, iss_u8 = vlsp.validate_catalog_file(bad_utf8)
    assert s_u8 is None and any(i.code == "INVALID_CATALOG_JSON" for i in iss_u8)

    empty = tmp_path / "empty.json"
    empty.write_text("", encoding="utf-8")
    s_empty, iss_empty = vlsp.validate_catalog_file(empty)
    assert s_empty is None and any(i.code == "INVALID_CATALOG_JSON" for i in iss_empty)


def test_vlsp_pack_symlink_escape_unreadable_and_cli(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pack = _write_valid_pack(tmp_path / "volume.cgspack")
    for bad_iters in (-1, True, 1.5):
        with pytest.raises(ValueError):
            vlsp.validate_pack_file(pack, lookup_iterations=bad_iters)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            vlsp.validate_local_sim_dir(tmp_path, lookup_iterations=bad_iters)  # type: ignore[arg-type]

    ps0, iss0 = vlsp.validate_pack_file(pack, lookup_iterations=0)
    assert ps0.valid is True and not iss0

    for bad_pack_path in ("", "bad\x00.cgs-pack"):
        ps_bad, iss_bad = vlsp.validate_pack_file(bad_pack_path)
        assert ps_bad.valid is False and any(i.code == "INVALID_PACK_FILENAME" for i in iss_bad)

    # Empty 0-entry pack triggers EMPTY_PACKFILE warning and fails strict mode.
    sim_empty_pack = tmp_path / "sim_empty_pack"
    sim_empty_pack.mkdir()
    (sim_empty_pack / "catalog.json").write_text(json.dumps(_make_valid_catalog()), encoding="utf-8")
    _write_raw_pack(sim_empty_pack / "empty.cgs-pack", [], [])
    rep_warn = vlsp.validate_local_sim_dir(sim_empty_pack, lookup_iterations=5)
    assert rep_warn.valid is True and any(w.code == "EMPTY_PACKFILE" for w in rep_warn.warnings)
    rep_strict = vlsp.validate_local_sim_dir(sim_empty_pack, lookup_iterations=5, strict=True)
    assert rep_strict.valid is False

    # Auto-discovered packs/ symlink escaping sim_dir is rejected.
    outside_packs = tmp_path / "outside_packs"
    outside_packs.mkdir()
    _write_valid_pack(outside_packs / "ext.cgs-pack")
    sim_esc = tmp_path / "sim_esc"
    sim_esc.mkdir()
    (sim_esc / "catalog.json").write_text(json.dumps(_make_valid_catalog()), encoding="utf-8")
    os.symlink(outside_packs, sim_esc / "packs")
    rep_esc = vlsp.validate_local_sim_dir(sim_esc)
    assert rep_esc.valid is False and any(e.code == "PACK_SYMLINK_ESCAPE" for e in rep_esc.errors)

    # Unreadable pack_dir emits PACK_DIR_UNREADABLE instead of crashing.
    sim_unreadable = tmp_path / "sim_unreadable"
    sim_unreadable.mkdir()
    (sim_unreadable / "catalog.json").write_text(json.dumps(_make_valid_catalog()), encoding="utf-8")
    real_iterdir = Path.iterdir

    def fake_iterdir(self: Path):
        if self == sim_unreadable:
            raise PermissionError("denied")
        return real_iterdir(self)

    monkeypatch.setattr(Path, "iterdir", fake_iterdir)
    rep_perm = vlsp.validate_local_sim_dir(sim_unreadable)
    assert rep_perm.valid is False and any(e.code == "PACK_DIR_UNREADABLE" for e in rep_perm.errors)
    monkeypatch.setattr(Path, "iterdir", real_iterdir)

    # format_launch_command rejects blank/NUL inputs.
    for bad_bin in ("", "   ", "cgs\x00server"):
        with pytest.raises(ValueError):
            vlsp.format_launch_command(tmp_path, server_bin=bad_bin)
    with pytest.raises(ValueError):
        vlsp.format_launch_command("bad\x00dir")

    # NUL sim_dir/pack_dir handled cleanly.
    rep_nul = vlsp.validate_local_sim_dir("bad\x00sim")
    assert rep_nul.valid is False and any(e.code == "MISSING_SIM_DIR" for e in rep_nul.errors)
    rep_nul_pack = vlsp.validate_local_sim_dir(sim_empty_pack, pack_dir="bad\x00packs")
    assert rep_nul_pack.valid is False and any(e.code == "MISSING_PACK_DIR" for e in rep_nul_pack.errors)

    # CLI exits cleanly with code 2 on invalid args.
    for argv in (
        [str(sim_empty_pack), "--lookup-iterations", "-1"],
        [str(sim_empty_pack), "--server-bin", "   "],
        ["bad\x00dir"],
        [str(sim_empty_pack), "--catalog", "bad\x00.json"],
        [str(sim_empty_pack), "--pack-dir", "bad\x00dir"],
    ):
        with pytest.raises(SystemExit) as exc:
            vlsp.main(argv)
        assert exc.value.code == 2

    # Valid CLI run with --allow-no-packs returns 0.
    sim_nopacks = tmp_path / "sim_nopacks"
    sim_nopacks.mkdir()
    (sim_nopacks / "catalog.json").write_text(json.dumps(_make_valid_catalog()), encoding="utf-8")
    assert vlsp.main([str(sim_nopacks), "--allow-no-packs"]) == 0
    assert "PASS" in capsys.readouterr().out
