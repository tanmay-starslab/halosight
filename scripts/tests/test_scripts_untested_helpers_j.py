"""Offline unit and edge-case tests for tng_catalog_bridge, tng_spectra_bridge, and gen_toolkit_matrix."""

from __future__ import annotations

import builtins
import http.server
import importlib.util
import io
import json
import os
import socket
import stat
import subprocess
import sys
import threading
import urllib.error
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str, suffix: str = "r8_t9w9_j") -> Any:
    mod_name = f"{name}_{suffix}"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _run_cli(script_name: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / f"{script_name}.py"), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def _strict_json_loads(raw: str) -> Any:
    def _reject(token: str) -> Any:
        raise ValueError(f"Non-RFC-8259 JSON constant encountered: {token}")

    return json.loads(raw, parse_constant=_reject)


def _block_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def _deny(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("unexpected network access in offline test")

    monkeypatch.setattr(socket, "create_connection", _deny)


def _leftover_tmp(directory: Path) -> list[str]:
    if not directory.exists():
        return []
    return sorted(p.name for p in directory.iterdir() if p.name.endswith(".tmp"))


class _FakeOpener:
    def __init__(self, *, return_value: Any = None, side_effect: Any = None) -> None:
        self._return_value = return_value
        self._side_effect = side_effect

    def open(self, *_args: Any, **_kwargs: Any) -> Any:
        if self._side_effect is not None:
            raise self._side_effect
        return self._return_value


class _FakeResp:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._body = body
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _FakeResp:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None


def _write_min_salsa_spectra(
    path: Path,
    *,
    ray_pos: np.ndarray,
    redshift: float = 0.5,
    ray_dir: np.ndarray | None = None,
    ray_total_dl: np.ndarray | float | None = None,
) -> None:
    n_spec = int(ray_pos.shape[0])
    wave = np.array([2796.0, 2797.0, 2798.0], dtype=np.float64)
    flux = np.ones((n_spec, wave.size), dtype=np.float32)
    with h5py.File(path, "w") as f:
        f.attrs["simName"] = "TNG50-1"
        f.attrs["redshift"] = redshift
        f.attrs["snapshot"] = 67
        f.attrs["lineNames"] = np.array(["MgII_2796"], dtype="S")
        f.attrs["count"] = n_spec
        f.create_dataset("wave", data=wave)
        f.create_dataset("flux", data=flux)
        f.create_dataset("EW_MgII_2796", data=np.full(n_spec, 0.5, dtype=np.float64))
        f.create_dataset("N_MgII_2796", data=np.full(n_spec, 14.2, dtype=np.float64))
        f.create_dataset("v90_MgII_2796", data=np.full(n_spec, 55.0, dtype=np.float64))
        f.create_dataset("ray_pos", data=ray_pos.astype(np.float64))
        if ray_dir is not None:
            f.create_dataset("ray_dir", data=ray_dir)
        if ray_total_dl is not None:
            f.create_dataset("ray_total_dl", data=ray_total_dl)


# ---------------------------------------------------------------------------
# 1. gen_toolkit_matrix.py
# ---------------------------------------------------------------------------


def test_gen_toolkit_matrix_url_validation_and_secret_redaction(monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    gtm = _load("gen_toolkit_matrix")

    assert gtm._validate_http_url("http://127.0.0.1:8080/api") == "http://127.0.0.1:8080/api"
    assert gtm._validate_http_url("https://example.org/base") == "https://example.org/base"

    for bad_url in (
        "",
        "file:///etc/passwd",
        "ftp://example.org/data",
        "javascript:alert(1)",
        "data:application/json,{}",
        "gopher://127.0.0.1:70/",
        "http:///no-host",
        "http://127.0.0.1:badport/x",
        "http://127.0.0.1:8080/bad path",
        "http://127.0.0.1:8080/bad\nheader",
        "http://127.0.0.1:8080/bad\x00null",
        r"https://example.org\@evil.com",
        r"http://127.0.0.1:8080/a\b",
    ):
        with pytest.raises(ValueError):
            gtm.fetch(bad_url)

    with pytest.raises(ValueError, match="query or fragment"):
        gtm._validate_http_url("http://127.0.0.1:8080?token=supersecret", allow_query_or_fragment=False)
    with pytest.raises(ValueError, match="query or fragment"):
        gtm._validate_http_url("http://127.0.0.1:8080#frag", allow_query_or_fragment=False)

    # Secrets in userinfo, query parameters, Bearer headers, and hf_ tokens are redacted.
    secret_url = "https://alice:s3cr3tpw@example.org:8443/api?token=tok123&api_key=key456&ok=1"
    redacted = gtm._redact_url(secret_url)
    assert "alice" not in redacted
    assert "s3cr3tpw" not in redacted
    assert "tok123" not in redacted
    assert "key456" not in redacted
    assert "ok=1" in redacted

    with mock.patch.object(
        gtm.urllib.request, "build_opener", return_value=_FakeOpener(return_value=_FakeResp(b"{not-json"))
    ):
        with pytest.raises(ValueError, match="Malformed JSON") as exc:
            gtm.fetch(secret_url)
    msg = str(exc.value)
    assert "s3cr3tpw" not in msg
    assert "tok123" not in msg
    assert "key456" not in msg

    scrubbed = gtm._redact_secrets(
        "Bearer my_secret_token_99 hf_1234567890abcdef failed http://u:p@host/x?token=mysecret"
    )
    assert "my_secret_token_99" not in scrubbed
    assert "hf_1234567890abcdef" not in scrubbed
    assert "u:p" not in scrubbed
    assert "mysecret" not in scrubbed
    assert "Bearer ***" in scrubbed
    assert "hf_***" in scrubbed


def test_gen_toolkit_matrix_redirect_handler_blocks_ftp_and_backslash() -> None:
    gtm = _load("gen_toolkit_matrix")

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/redir-ftp":
                self.send_response(302)
                self.send_header("Location", "ftp://127.0.0.1:1/secret")
                self.end_headers()
            elif self.path == "/redir-backslash":
                self.send_response(302)
                self.send_header("Location", r"https://example.org\@evil.com")
                self.end_headers()
            elif self.path == "/redir-ok":
                self.send_response(302)
                self.send_header("Location", "/ok")
                self.end_headers()
            elif self.path == "/ok":
                body = b'{"ok": true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *_args: Any) -> None:
            return None

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        with pytest.raises(ValueError, match="Unsupported URL scheme"):
            gtm.fetch(f"{base}/redir-ftp", timeout=5)
        with pytest.raises(ValueError, match="backslash"):
            gtm.fetch(f"{base}/redir-backslash", timeout=5)
        assert gtm.fetch(f"{base}/redir-ok", timeout=5) == (200, {"ok": True})
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_gen_toolkit_matrix_fetch_timeout_nan_and_utf8(monkeypatch: pytest.MonkeyPatch) -> None:
    _block_network(monkeypatch)
    gtm = _load("gen_toolkit_matrix")

    for bad_timeout in (True, False, 0, -5, float("nan"), float("inf"), "10"):
        with pytest.raises(ValueError, match="timeout"):
            gtm.fetch("http://127.0.0.1:1/ok", timeout=bad_timeout)

    with pytest.raises(ValueError):
        gtm.fetch("http://127.0.0.1:1/ok", body={"x": float("nan")})

    for raw in (b'{"v": NaN}', b'{"v": Infinity}', b'{"v": -Infinity}', b"\xff\xfe"):
        with mock.patch.object(
            gtm.urllib.request, "build_opener", return_value=_FakeOpener(return_value=_FakeResp(raw))
        ):
            with pytest.raises(ValueError, match="Malformed JSON"):
                gtm.fetch("http://127.0.0.1:1/bad")

    err_nan = urllib.error.HTTPError("http://127.0.0.1:1/e", 500, "err", {}, io.BytesIO(b'{"x": NaN}'))
    with mock.patch.object(gtm.urllib.request, "build_opener", return_value=_FakeOpener(side_effect=err_nan)):
        assert gtm.fetch("http://127.0.0.1:1/e") == (500, {})


def test_gen_toolkit_matrix_render_and_atomic_write_edge_cases(tmp_path: Path) -> None:
    gtm = _load("gen_toolkit_matrix")

    for bad in (None, "", "builtin", 123, True, ["upstream_x"], {"a": 1}):
        assert gtm.is_upstream(bad) is False
    assert gtm.is_upstream("upstream_yt") is True
    assert gtm.is_upstream("EXTERNAL_cli") is True

    valid_row = {
        "slug": "yt",
        "module": "yt",
        "env_group": None,
        "upstream_importable": True,
        "upstream_version": None,
        "default_engine": "upstream",
    }
    valid_meas = {
        "date": "2026-12-21",
        "host": "ci",
        "server_version": "0.9.4",
        "envs_installed": ["core"],
        "toolkits": {"yt": {"default": "upstream_yt", "requested": "upstream_yt"}},
    }
    md = gtm.render({"toolkits": [valid_row]}, valid_meas)
    assert "| yt | yt | host python | yes | upstream |" in md

    # Missing required metadata keys and non-list envs_installed ("core" string trap).
    for missing in ("date", "host", "server_version", "envs_installed"):
        bad_m = dict(valid_meas)
        del bad_m[missing]
        with pytest.raises(ValueError, match=missing):
            gtm.render({"toolkits": [valid_row]}, bad_m)
    with pytest.raises(ValueError, match="envs_installed"):
        gtm.render({"toolkits": [valid_row]}, {**valid_meas, "envs_installed": "core"})
    with pytest.raises(ValueError, match="envs_installed"):
        gtm.render({"toolkits": [valid_row]}, {**valid_meas, "envs_installed": [123]})

    # Bad toolkit entries and bad measured toolkit entry.
    for bad_row in ("not-a-dict", {}, {"slug": ""}, {"slug": 5}, {"slug": "yt"}):
        with pytest.raises(ValueError):
            gtm.render({"toolkits": [bad_row]}, valid_meas)
    with pytest.raises(ValueError, match="must be an object"):
        gtm.render({"toolkits": [valid_row]}, {**valid_meas, "toolkits": {"yt": None}})

    # Atomic write refuses symlink target and leaves no .tmp files.
    target = tmp_path / "real.txt"
    target.write_text("orig", encoding="utf-8")
    link = tmp_path / "link.txt"
    link.symlink_to(target)
    with pytest.raises(ValueError, match="symlink"):
        gtm._atomic_write_text(link, "overwrite")
    assert target.read_text(encoding="utf-8") == "orig"
    assert _leftover_tmp(tmp_path) == []

    dest = tmp_path / "sub" / "out.txt"
    old_umask = os.umask(0o022)
    try:
        gtm._atomic_write_text(dest, "hello\n")
        assert stat.S_IMODE(dest.stat().st_mode) == 0o644
        os.chmod(dest, 0o640)
        gtm._atomic_write_text(dest, "world\n")
        assert stat.S_IMODE(dest.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)
    assert dest.read_text(encoding="utf-8") == "world\n"
    assert _leftover_tmp(dest.parent) == []


def test_gen_toolkit_matrix_main_hardening_and_no_clobber(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _block_network(monkeypatch)
    gtm = _load("gen_toolkit_matrix")
    snap_path = tmp_path / "snap.json"
    meas_path = tmp_path / "meas.json"
    out_path = tmp_path / "STATUS.md"
    monkeypatch.setattr(gtm, "SNAP", snap_path)
    monkeypatch.setattr(gtm, "MEAS", meas_path)
    monkeypatch.setattr(gtm, "OUT", out_path)

    orig_snap_obj = {
        "toolkits": [
            {
                "slug": "yt",
                "module": "yt",
                "env_group": "core",
                "upstream_importable": True,
                "upstream_version": "4.4",
                "default_engine": "upstream",
            }
        ]
    }
    orig_meas_obj = {
        "date": "2026-12-21",
        "host": "local",
        "server_version": "0.9.4",
        "envs_installed": ["core"],
        "toolkits": {"yt": {"default": "upstream_yt", "requested": "upstream_yt"}},
    }
    orig_snap = json.dumps(orig_snap_obj)
    orig_meas = json.dumps(orig_meas_obj)
    snap_path.write_text(orig_snap, encoding="utf-8")
    meas_path.write_text(orig_meas, encoding="utf-8")

    # Reject non-http scheme and query-bearing base URL before touching files.
    assert gtm.main(["--snapshot", "file:///etc/passwd"]) == 1
    assert "ERROR:" in capsys.readouterr().err
    assert gtm.main(["--snapshot", "http://127.0.0.1:9999?token=secret_xyz"]) == 1
    err = capsys.readouterr().err
    assert "secret_xyz" not in err

    # Failure during --measure run call must not clobber SNAP or MEAS.
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[
            (200, orig_snap_obj),
            (200, {"version": "1.0.0"}),
            urllib.error.URLError("Bearer secret_bearer_tok"),
        ],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    err = capsys.readouterr().err
    assert "secret_bearer_tok" not in err
    assert snap_path.read_text(encoding="utf-8") == orig_snap
    assert meas_path.read_text(encoding="utf-8") == orig_meas

    # Non-dict HTTP 200 payload or traversal slug during --measure fails cleanly.
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[
            (200, orig_snap_obj),
            (200, {"version": "1.0.0"}),
            (200, ["not-a-dict"]),
        ],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap

    bad_slug_snap = {"toolkits": [{**orig_snap_obj["toolkits"][0], "slug": "../admin"}]}
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[(200, bad_slug_snap), (200, {"version": "1.0.0"})],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap

    # Warm snapshot containing NaN fails without clobbering SNAP or MEAS.
    nan_snap = {"toolkits": [{**orig_snap_obj["toolkits"][0], "upstream_version": float("nan")}]}
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[
            (200, orig_snap_obj),
            (200, {"version": "1.0.0"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "upstream_yt"}),
            (200, {"engine_used": "upstream_yt"}),
            (200, nan_snap),
        ],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap
    assert meas_path.read_text(encoding="utf-8") == orig_meas

    # Symlink on MEAS must fail BEFORE overwriting SNAP.
    decoy_meas = tmp_path / "decoy_meas.json"
    decoy_meas.write_text('{"keep": true}', encoding="utf-8")
    sym_meas_path = tmp_path / "sym_meas.json"
    sym_meas_path.symlink_to(decoy_meas)
    monkeypatch.setattr(gtm, "MEAS", sym_meas_path)
    with mock.patch.object(
        gtm,
        "fetch",
        side_effect=[
            (200, orig_snap_obj),
            (200, {"version": "1.0.0"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "builtin"}),
            (200, {"engine_used": "upstream_yt"}),
            (200, {"engine_used": "upstream_yt"}),
            (200, orig_snap_obj),
        ],
    ):
        assert gtm.main(["--snapshot", "http://127.0.0.1:9999", "--measure"]) == 1
    assert snap_path.read_text(encoding="utf-8") == orig_snap
    assert decoy_meas.read_text(encoding="utf-8") == '{"keep": true}'
    monkeypatch.setattr(gtm, "MEAS", meas_path)

    # NaN in SNAP on disk is rejected by --check.
    snap_path.write_text('{"toolkits": [], "x": NaN}', encoding="utf-8")
    assert gtm.main(["--check"]) == 1
    assert "Non-RFC-8259" in capsys.readouterr().err
    assert _leftover_tmp(tmp_path) == []


# ---------------------------------------------------------------------------
# 2. tng_catalog_bridge.py
# ---------------------------------------------------------------------------


def test_tng_catalog_bridge_dangling_links_groups_shards_and_ids(tmp_path: Path) -> None:
    tcb = _load("tng_catalog_bridge")

    # Dangling soft links in root and Subhalo do not crash inspect or extract.
    p = tmp_path / "fof_subhalo_tab_099.0.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Time"] = 1.0
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([10, 20], dtype=np.int64))
        sub.create_dataset("SubhaloSFR", data=np.array([1.2, 3.4], dtype=np.float64))
        sub["broken_child"] = h5py.SoftLink("/nonexistent/child")
        f["broken_root"] = h5py.SoftLink("/nonexistent/root")

    insp = tcb.inspect_target(str(p))
    assert insp["row_count"] == 2
    ext = tcb.extract_hdf5_catalog(str(p))
    assert ext["row_ids"] == [10, 20]

    # Whitespace/root-only group name raises ValueError cleanly.
    for bad_grp in ("   ", "/"):
        with pytest.raises(ValueError, match="not found"):
            tcb.extract_hdf5_catalog(str(p), group_name=bad_grp)

    # bool/float max_rows rejected.
    for bad_max in (True, False, 1.5, 0, -2):
        with pytest.raises(ValueError, match="max_rows"):
            tcb.extract_hdf5_catalog(str(p), max_rows=bad_max)

    # Preceding shard missing requested /Subhalo group raises ValueError instead of counting root.
    s0 = tmp_path / "shard_cat.0.hdf5"
    s1 = tmp_path / "shard_cat.1.hdf5"
    with h5py.File(s0, "w") as f:
        f.create_dataset("unrelated", data=np.array([1, 2, 3], dtype=np.int64))
    with h5py.File(s1, "w") as f:
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubhaloSFR", data=np.array([0.5], dtype=np.float64))
    with pytest.raises(ValueError, match="missing group"):
        tcb.extract_hdf5_catalog(str(s1), group_name="Subhalo")

    # Unsupported ID dtypes: bool, complex, fixed bytes, vlen str, uint64 overflow, -inf.
    bad_ids = [
        ("bool_id.hdf5", np.array([True, False], dtype=bool)),
        ("cplx_id.hdf5", np.array([1 + 0j, 2 + 0j], dtype=np.complex128)),
        ("str_id.hdf5", np.array([b"a", b"b"], dtype="S4")),
        ("u64_id.hdf5", np.array([1, np.iinfo(np.uint64).max], dtype=np.uint64)),
        ("ninf_id.hdf5", np.array([1.0, -np.inf], dtype=np.float64)),
    ]
    for fname, arr in bad_ids:
        bp = tmp_path / fname
        with h5py.File(bp, "w") as f:
            f.create_dataset("SubfindID", data=arr)
            f.create_dataset("SubhaloSFR", data=np.array([1.0, 2.0], dtype=np.float64))
        with pytest.raises(ValueError, match="ID dataset"):
            tcb.extract_hdf5_catalog(str(bp))

    vlen_p = tmp_path / "vlen_id.hdf5"
    with h5py.File(vlen_p, "w") as f:
        dt = h5py.string_dtype(encoding="utf-8")
        f.create_dataset("SubfindID", data=np.array(["1", "2"], dtype=dt))
        f.create_dataset("SubhaloSFR", data=np.array([1.0, 2.0], dtype=np.float64))
    with pytest.raises(ValueError, match="ID dataset"):
        tcb.extract_hdf5_catalog(str(vlen_p))


def test_tng_catalog_bridge_atomic_demo_bundle_and_bh_helpers(tmp_path: Path) -> None:
    tcb = _load("tng_catalog_bridge")

    out_dir = tmp_path / "demo"
    old_umask = os.umask(0o022)
    try:
        res = tcb.generate_demo_tng_bundle(str(out_dir))
        assert len(res["files"]) == 6
        assert _leftover_tmp(out_dir) == []
        for fpath_str in res["files"]:
            assert stat.S_IMODE(Path(fpath_str).stat().st_mode) == 0o644

        # Overwriting an existing HDF5 file preserves its permissions.
        perm_h5 = tmp_path / "perm.hdf5"
        with tcb._atomic_hdf5_file(perm_h5) as f:
            f.create_dataset("x", data=np.array([1], dtype=np.int64))
        assert stat.S_IMODE(perm_h5.stat().st_mode) == 0o644
        os.chmod(perm_h5, 0o640)
        with tcb._atomic_hdf5_file(perm_h5) as f:
            f.create_dataset("x", data=np.array([2], dtype=np.int64))
        assert stat.S_IMODE(perm_h5.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    # Symlink target inside out_dir is refused cleanly.
    sym_dir = tmp_path / "sym_demo"
    sym_dir.mkdir()
    decoy = tmp_path / "decoy.hdf5"
    decoy.write_bytes(b"keep-me")
    (sym_dir / "fof_subhalo_tab_099.0.hdf5").symlink_to(decoy)
    with pytest.raises(ValueError, match="symlink"):
        tcb.generate_demo_tng_bundle(str(sym_dir))
    assert decoy.read_bytes() == b"keep-me"
    assert _leftover_tmp(sym_dir) == []

    # BH details: missing, corrupt, group masquerading as dataset, 2D (N, 1) arrays, NaN/Inf.
    assert tcb._read_optional_bh_details(None) == {}
    assert tcb._read_optional_bh_details(str(tmp_path / "missing.hdf5")) == {}
    bad_bh = tmp_path / "bad_bh.hdf5"
    bad_bh.write_bytes(b"not-hdf5")
    assert tcb._read_optional_bh_details(str(bad_bh)) == {}

    det_grp = tmp_path / "bh_det_grp.hdf5"
    with h5py.File(det_grp, "w") as f:
        f.create_group("BlackholeDetails").create_group("SnapNum")
    assert tcb._read_optional_bh_details(str(det_grp)) == {}

    det_ok = tmp_path / "bh_det_ok.hdf5"
    with h5py.File(det_ok, "w") as f:
        g = f.create_group("BlackholeDetails")
        g.create_dataset("SnapNum", data=np.array([[99], [98]], dtype=np.int64))
        g.create_dataset("cum_egy_therm", data=np.array([[1e55], [float("nan")]], dtype=np.float64))
        g.create_dataset("cum_egy_kin", data=np.array([[float("inf")], [2e54]], dtype=np.float64))
    assert tcb._read_optional_bh_details(str(det_ok)) == {99: (1e55, 0.0), 98: (0.0, 2e54)}

    # BH mergers: capped at 500, filters non-finite/non-positive, survives subnormal scale factor.
    assert tcb._read_optional_bh_mergers(None) == []
    assert tcb._read_optional_bh_mergers(str(tmp_path / "missing.hdf5")) == []
    assert tcb._read_optional_bh_mergers(str(bad_bh)) == []
    mrg = tmp_path / "bh_mergers.hdf5"
    with h5py.File(mrg, "w") as f:
        t = np.full(520, 0.5, dtype=np.float64)
        t[0] = 0.0
        t[1] = -0.2
        t[2] = float("nan")
        t[3] = float("inf")
        t[4] = 1e-320
        f.create_dataset("time", data=t)
        f.create_dataset("mass_in", data=np.ones(520, dtype=np.float64))
        f.create_dataset("mass_out", data=np.full(520, float("nan"), dtype=np.float64))
    events = tcb._read_optional_bh_mergers(str(mrg))
    assert len(events) == 496
    assert events[0]["redshift"] == 0.0  # 1/1e-320 overflows to inf -> _safe_float default 0.0
    assert events[0]["mass_out_msun"] == 0.0

    # 2D dataset of shape (1, 600) is still capped at 500 events after flattening.
    mrg_2d = tmp_path / "bh_mergers_2d.hdf5"
    with h5py.File(mrg_2d, "w") as f:
        f.create_dataset("time", data=np.full((1, 600), 0.5, dtype=np.float64))
        f.create_dataset("mass_in", data=np.ones((1, 600), dtype=np.float64))
        f.create_dataset("mass_out", data=np.ones((1, 600), dtype=np.float64))
    assert len(tcb._read_optional_bh_mergers(str(mrg_2d))) == 500


def test_tng_catalog_bridge_merger_tree_validation_and_cycles(tmp_path: Path) -> None:
    tcb = _load("tng_catalog_bridge")

    # Tree0 as a Dataset (not a Group) is ignored; falls through cleanly.
    tree_ds = tmp_path / "tree_ds.hdf5"
    with h5py.File(tree_ds, "w") as f:
        f.create_dataset("Tree0", data=np.array([1, 2], dtype=np.int64))
        f.create_dataset("SnapNum", data=np.array([99, 98], dtype=np.int64))
        f["broken"] = h5py.SoftLink("/missing")
    out_ds = tcb.extract_merger_tree(str(tree_ds))
    assert len(out_ds["nodes"]) == 2

    # Invalid max_nodes types.
    for bad_mn in (True, False, 1.5, 0, -3):
        with pytest.raises(ValueError, match="max_nodes"):
            tcb.extract_merger_tree(str(tree_ds), max_nodes=bad_mn)

    # Invalid SnapNum and SubhaloID dtypes/values and non-numeric SFR.
    cases = [
        ("nan_snap.hdf5", "SnapNum", np.array([99.0, float("nan")], dtype=np.float64)),
        ("frac_snap.hdf5", "SnapNum", np.array([99.0, 98.5], dtype=np.float64)),
        ("bool_snap.hdf5", "SnapNum", np.array([True, False], dtype=bool)),
        ("str_snap.hdf5", "SnapNum", np.array([b"99", b"98"], dtype="S4")),
    ]
    for fname, key, arr in cases:
        p = tmp_path / fname
        with h5py.File(p, "w") as f:
            f.create_dataset(key, data=arr)
        with pytest.raises(ValueError, match="non-integer|NaN|non-integral"):
            tcb.extract_merger_tree(str(p))

    bad_id = tmp_path / "bad_sid.hdf5"
    with h5py.File(bad_id, "w") as f:
        f.create_dataset("SnapNum", data=np.array([99, 98], dtype=np.int64))
        f.create_dataset("SubhaloID", data=np.array([1.0, float("inf")], dtype=np.float64))
    with pytest.raises(ValueError, match="NaN or Inf"):
        tcb.extract_merger_tree(str(bad_id))

    bad_sfr = tmp_path / "bad_sfr.hdf5"
    with h5py.File(bad_sfr, "w") as f:
        f.create_dataset("SnapNum", data=np.array([99, 98], dtype=np.int64))
        f.create_dataset("SubhaloSFR", data=np.array([b"hi", b"lo"], dtype="S4"))
    with pytest.raises(ValueError, match="non-numeric"):
        tcb.extract_merger_tree(str(bad_sfr))

    # NextProgenitorID cycle terminates via seen_ids + guard, preserves BFS FIFO order.
    cyc = tmp_path / "cyclic_tree.hdf5"
    with h5py.File(cyc, "w") as f:
        f.create_dataset("SnapNum", data=np.array([99, 98, 98, 98, 97], dtype=np.int64))
        f.create_dataset("SubhaloID", data=np.array([1, 2, 3, 4, 5], dtype=np.int64))
        f.create_dataset("FirstProgenitorID", data=np.array([2, 5, -1, -1, -1], dtype=np.int64))
        f.create_dataset("NextProgenitorID", data=np.array([-1, 3, 4, 2, -1], dtype=np.int64))
        f.create_dataset("DescendantID", data=np.array([-1, 1, 1, 1, 2], dtype=np.int64))
    res = tcb.extract_merger_tree(str(cyc), max_nodes=4)
    assert [n["subhalo_id"] for n in res["nodes"]] == [1, 2, 3, 4]


def test_tng_catalog_bridge_lightray_units_and_malformed_cases(tmp_path: Path) -> None:
    tcb = _load("tng_catalog_bridge")

    # Unit helper edge cases: all-NaN, Inf, empty, explicit unit conversions.
    empty = np.array([], dtype=np.float64)
    all_nan = np.array([float("nan"), float("inf"), float("-inf")], dtype=np.float64)
    assert tcb._normalize_length_kpc(empty, "", None).size == 0
    assert np.all(tcb._normalize_length_kpc(np.array([1000.0]), "pc", None) == pytest.approx([1.0]))
    code_len_norm = tcb._normalize_length_kpc(np.array([2.0]), "code_length", 2.0 * tcb._KPC_TO_CM)
    assert np.all(code_len_norm == pytest.approx([4.0]))
    nan_norm = tcb._normalize_length_kpc(all_nan, "", None)
    assert np.all(np.isnan(nan_norm) | np.isinf(nan_norm))
    assert np.all(tcb._normalize_velocity_kms(np.array([2000.0]), "m/s") == pytest.approx([2.0]))
    assert np.all(tcb._normalize_velocity_kms(np.array([5e5]), "",) == pytest.approx([5.0]))
    assert tcb._normalize_nh_cm3(all_nan, "g/cm**3", True).size == 3
    assert tcb._normalize_nh_cm3(np.array([float("inf"), 1e-27]), "", True).size == 2
    assert np.all(tcb._normalize_metallicity_zsun(np.array([1.5, -0.2]), "Zsun") == pytest.approx([1.5, 0.0]))
    z_nan = tcb._normalize_metallicity_zsun(all_nan, "")
    assert np.isnan(z_nan[0]) and np.isinf(z_nan[1]) and z_nan[2] == 0.0

    # LightRay with l-only single parcel, dangling soft link, non-numeric ion skipped, uG B_los, all-NaN optionals.
    p = tmp_path / "lr_edge.h5"
    with h5py.File(p, "w") as f:
        g = f.create_group("all_data")
        g.create_dataset("l", data=np.array([5.0], dtype=np.float64))
        g.create_dataset("H_nuclei_density", data=np.array([1e-3], dtype=np.float64))
        g.create_dataset("x_hi", data=np.array([float("nan")], dtype=np.float64))
        g.create_dataset("ne_cm3", data=np.array([float("inf")], dtype=np.float64))
        b = g.create_dataset("b_los_ug", data=np.array([2.5], dtype=np.float64))
        b.attrs["units"] = "uG"
        g.create_dataset("O_p5_number_density", data=np.array([b"bad"], dtype="S4"))
        g.create_dataset("HI", data=np.array([1e-6], dtype=np.float64))
        g["dangling"] = h5py.SoftLink("/nope")

    proc = _run_cli("tng_catalog_bridge", "--extract-lightray", str(p))
    assert proc.returncode == 0, proc.stderr
    ray = _strict_json_loads(proc.stdout)
    assert ray["layout"] == "yt_all_data"
    assert ray["dl_kpc"] == pytest.approx([1.0])
    assert ray["x_hi"] == [0.0]
    assert ray["ne_cm3"] == [0.0]
    assert ray["b_los_ug"] == pytest.approx([2.5])
    assert "O_p5_number_density" not in ray["precomputed_ions"]
    assert ray["precomputed_ions"]["HI"] == pytest.approx([1e-6])

    # Non-numeric dl exits 1 cleanly.
    bad_lr = tmp_path / "bad_lr.h5"
    with h5py.File(bad_lr, "w") as f:
        f.create_dataset("dl", data=np.array([b"oops"], dtype="S4"))
        f.create_dataset("density", data=np.array([1e-27], dtype=np.float64))
    proc_bad = _run_cli("tng_catalog_bridge", "--extract-lightray", str(bad_lr))
    assert proc_bad.returncode == 1
    assert "ERROR:" in proc_bad.stderr


# ---------------------------------------------------------------------------
# 3. tng_spectra_bridge.py
# ---------------------------------------------------------------------------


def _load_spectra_standalone_fallback(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Import tng_spectra_bridge forcing the standalone fallback (without _hdf5_common)."""
    real_import = builtins.__import__

    def _blocked_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "_hdf5_common" or name == "scripts._hdf5_common":
            raise ImportError("blocked for fallback test")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _blocked_import)
    monkeypatch.delitem(sys.modules, "_hdf5_common", raising=False)
    monkeypatch.delitem(sys.modules, "scripts._hdf5_common", raising=False)
    return _load("tng_spectra_bridge", suffix="fallback_r8_t9w9_j")


def test_tng_spectra_bridge_standalone_fallback_helpers(monkeypatch: pytest.MonkeyPatch) -> None:
    tsb = _load_spectra_standalone_fallback(monkeypatch)

    # _attr_str handles non-mapping / None / str / bytes / invalid UTF-8 cleanly.
    assert tsb._attr_str(None, "k", "d") == "d"
    assert tsb._attr_str("abc", "a", "d") == "d"
    assert tsb._attr_str(b"abc", "a", "d") == "d"
    assert tsb._attr_str({"k": b"\xffok "}, "k", "d").endswith("ok")
    assert tsb._attr_str(np.bytes_(b"hi")) == "hi"

    # _attr_float handles dicts, sets, byte memoryview, NaN/Inf, empty sequences.
    assert tsb._attr_float({"a": 1}, 9.0) == 9.0
    assert tsb._attr_float({1, 2}, 9.0) == 9.0
    assert tsb._attr_float(memoryview(b"1.5"), None) == pytest.approx(1.5)
    assert tsb._attr_float(None, "x", 2.0) == 2.0
    assert tsb._attr_float({"x": float("nan")}, "x", 2.0) == 2.0
    assert tsb._attr_float({"x": []}, "x", 2.0) == 2.0

    # _sanitize_json breaks cycles, caps depth, decodes bytes, and guards self-returning methods.
    cyc_dict: dict[str, Any] = {}
    cyc_dict["self"] = cyc_dict
    assert tsb._sanitize_json(cyc_dict) == {"self": None}

    cyc_list: list[Any] = []
    cyc_list.append(cyc_list)
    assert tsb._sanitize_json(cyc_list) == [None]

    deep: Any = 1
    for _ in range(80):
        deep = [deep]
    sanitized_deep = tsb._sanitize_json(deep)
    cur = sanitized_deep
    depth = 0
    while isinstance(cur, list):
        cur = cur[0]
        depth += 1
    assert depth <= 65
    assert cur is None

    class _SelfReturn:
        def tolist(self) -> _SelfReturn:
            return self

        def item(self) -> _SelfReturn:
            return self

    assert tsb._sanitize_json(_SelfReturn()) is None
    assert tsb._sanitize_json(b"hello") == "hello"
    assert tsb._sanitize_json(np.array([1.0, np.nan, np.inf, -np.inf])) == [1.0, None, None, None]


def test_tng_spectra_bridge_decode_attr_and_group_masquerade(tmp_path: Path) -> None:
    tsb = _load("tng_spectra_bridge")

    assert tsb._decode_str(bytearray(b" MgII ")) == "MgII"
    assert tsb._decode_str(np.array(b"CIV")) == "CIV"
    assert tsb._decode_str_list({"a": 1}) == []
    assert tsb._decode_str_list({1, 2}) == []
    assert tsb._decode_str_list(bytearray(b"HI")) == ["HI"]

    assert tsb._attr_int({"s": True}, "s", 7) == 7
    assert tsb._attr_int({"s": np.bool_(True)}, "s", 7) == 7
    assert tsb._attr_int({"s": 1 + 2j}, "s", 7) == 7
    assert tsb._attr_int({"s": float("nan")}, "s", 7) == 7
    assert tsb._attr_int({"s": float("inf")}, "s", 7) == 7
    assert tsb._attr_int({"s": np.array([], dtype=np.int64)}, "s", 7) == 7
    assert tsb._attr_int({"s": np.array([42], dtype=np.int64)}, "s", 7) == 42

    # Groups masquerading as datasets must not trigger AttributeError.
    grp_fake = tmp_path / "grp_fake.hdf5"
    with h5py.File(grp_fake, "w") as f:
        f.create_group("wave")
        f.create_group("flux")
        f.create_group("result")
    with pytest.raises(ValueError, match="Unrecognized SALSA"):
        tsb.inspect_file(grp_fake)

    grp_geom = tmp_path / "grp_geom.hdf5"
    _write_min_salsa_spectra(grp_geom, ray_pos=np.array([[10.0, 20.0, 30.0]]))
    with h5py.File(grp_geom, "r+") as f:
        f.create_group("ray_dir")
        f.create_group("ray_total_dl")
        f.create_group("EW_FAKE")
    insp = tsb.inspect_file(grp_geom)
    assert insp["ray_dir"] is None
    assert insp["ray_total_dl"] is None
    assert "FAKE" not in insp["available_ew_lines"]
    ext = tsb.extract_spectrum(grp_geom, 0)
    assert ext["ray_dir"] is None
    assert ext["ray_total_dl"] is None

    # Group masquerading as ray_pos fails cleanly in match_subhalo and returns None in extract_spectrum.
    grp_rpos = tmp_path / "grp_rpos.hdf5"
    with h5py.File(grp_rpos, "w") as f:
        f.create_dataset("wave", data=np.array([1.0, 2.0]))
        f.create_dataset("flux", data=np.ones((1, 2)))
        f.create_group("ray_pos")
    with pytest.raises(ValueError, match="ray_pos"):
        tsb.match_subhalo(grp_rpos, (0.0, 0.0, 0.0), 1000.0, 100.0, 10, None, 100.0)
    assert tsb.extract_spectrum(grp_rpos, 0)["ray_pos"] is None

    # Scalar result dataset in los_integral raises ValueError cleanly.
    scalar_res = tmp_path / "scalar_res.hdf5"
    with h5py.File(scalar_res, "w") as f:
        f.attrs["field"] = "dm"
        f.create_dataset("result", data=np.float64(12.3))
    assert tsb.inspect_file(scalar_res)["count"] == 0
    with pytest.raises(ValueError, match="at least 1 dimension"):
        tsb.extract_spectrum(scalar_res, 0)


def test_tng_spectra_bridge_validation_edges_and_cli_errors(tmp_path: Path) -> None:
    tsb = _load("tng_spectra_bridge")

    h5_path = tmp_path / "salsa_edges.hdf5"
    _write_min_salsa_spectra(h5_path, ray_pos=np.array([[10.0, 20.0, 0.0], [float("nan"), 0.0, 0.0]]))

    # match_subhalo validates all numeric arguments (including direct Python API calls).
    bad_calls = [
        ((float("nan"), 0.0, 0.0), 1000.0, 100.0, 10, None, 100.0),
        ((None, 0.0, 0.0), 1000.0, 100.0, 10, None, 100.0),
        ((np.bool_(True), 0.0, 0.0), 1000.0, 100.0, 10, None, 100.0),
        ((0.0, 0.0), 1000.0, 100.0, 10, None, 100.0),
        ((0.0, 0.0, 0.0), float("inf"), 100.0, 10, None, 100.0),
        ((0.0, 0.0, 0.0), True, 100.0, 10, None, 100.0),
        ((0.0, 0.0, 0.0), np.bool_(True), 100.0, 10, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, float("nan"), 10, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, np.bool_(True), 10, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, -1.0, 10, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, -1, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, True, None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, np.bool_(True), None, 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, 10, float("nan"), 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, 10, np.bool_(True), 100.0),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, 10, None, float("inf")),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, 10, None, np.bool_(True)),
        ((0.0, 0.0, 0.0), 1000.0, 100.0, 10, None, -10.0),
    ]
    for pos, box, max_b, lim, lh, ch in bad_calls:
        with pytest.raises(ValueError):
            tsb.match_subhalo(h5_path, pos, box, max_b, lim, lh, ch)  # type: ignore[arg-type]

    # np.int64(1) is accepted for limit and extract_spectrum index.
    matched_np = tsb.match_subhalo(h5_path, (10.0, 20.0, 0.0), 35000.0, 100.0, np.int64(1), None, 100.0)  # type: ignore[arg-type]
    assert len(matched_np["matches"]) == 1
    assert tsb.extract_spectrum(h5_path, np.int64(0))["ray_index"] == 0  # type: ignore[arg-type]

    # limit=0 returns all valid matches while NaN ray_pos is safely excluded.
    matched = tsb.match_subhalo(h5_path, (10.0, 20.0, 0.0), 35000.0, 100.0, 0, None, 100.0)
    assert [m["ray_index"] for m in matched["matches"]] == [0]
    # log10 N stored directly (14.2 <= 30) is preserved without double-log.
    assert matched["matches"][0]["lines"]["MgII_2796"]["log10_n_cm2"] == pytest.approx(14.2)

    # 0-row ray_pos returns empty matches cleanly.
    empty_path = tmp_path / "empty_rays.hdf5"
    _write_min_salsa_spectra(empty_path, ray_pos=np.empty((0, 3), dtype=np.float64))
    empty_out = tsb.match_subhalo(empty_path, (0.0, 0.0, 0.0), 35000.0, 100.0, 10, None, 100.0)
    assert empty_out["total_candidates"] == 0
    assert empty_out["matches"] == []

    # Short ray_dir / ray_total_dl raise ValueError cleanly.
    short_dir = tmp_path / "short_dir.hdf5"
    _write_min_salsa_spectra(
        short_dir,
        ray_pos=np.zeros((3, 3), dtype=np.float64),
        ray_dir=np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float64),
    )
    with pytest.raises(ValueError, match="ray_dir"):
        tsb.match_subhalo(short_dir, (0.0, 0.0, 0.0), 35000.0, 100.0, 10, None, 100.0)

    short_dl = tmp_path / "short_dl.hdf5"
    _write_min_salsa_spectra(
        short_dl,
        ray_pos=np.zeros((3, 3), dtype=np.float64),
        ray_total_dl=np.array([100.0, 200.0], dtype=np.float64),
    )
    with pytest.raises(ValueError, match="ray_total_dl"):
        tsb.match_subhalo(short_dl, (0.0, 0.0, 0.0), 35000.0, 100.0, 10, None, 100.0)

    # redshift == -1.0 raises in match_subhalo and produces ew_rest_a=None in extract_spectrum (no ZeroDivisionError).
    z_neg1 = tmp_path / "z_neg1.hdf5"
    _write_min_salsa_spectra(z_neg1, ray_pos=np.array([[0.0, 0.0, 0.0]]), redshift=-1.0)
    with pytest.raises(ValueError, match="redshift"):
        tsb.match_subhalo(z_neg1, (0.0, 0.0, 0.0), 35000.0, 100.0, 10, None, 100.0)
    ext_neg1 = tsb.extract_spectrum(z_neg1, 0)
    assert ext_neg1["lines"]["MgII_2796"]["ew_rest_a"] is None

    # extract_spectrum rejects bool / np.bool_ / float / negative index.
    for bad_idx in (True, False, np.bool_(True), 0.5):
        with pytest.raises(ValueError, match="integer"):
            tsb.extract_spectrum(h5_path, bad_idx)  # type: ignore[arg-type]
    with pytest.raises(IndexError):
        tsb.extract_spectrum(h5_path, -1)

    # _attach_signed_lists preserves "--", flags, and malformed lists.
    assert tsb._attach_signed_lists(["--pos", "-1,2,3", "--", "--pos", "-4,5,6"], ("--pos",)) == [
        "--pos=-1,2,3",
        "--",
        "--pos",
        "-4,5,6",
    ]
    assert tsb._attach_signed_lists(["--pos", "--help"], ("--pos",)) == ["--pos", "--help"]
    assert tsb._attach_signed_lists(["--pos", "-bad,2,3"], ("--pos",)) == ["--pos", "-bad,2,3"]

    # CLI emits strict JSON error objects on stderr for invalid inputs.
    for cli_args in (
        ("--match-subhalo", str(h5_path), "--pos", "1,2,3", "--box-size", "inf"),
        ("--match-subhalo", str(h5_path), "--pos", "1,2,3", "--little-h", "nan"),
        ("--match-subhalo", str(h5_path), "--pos", "1,2,3", "--max-b-kpc", "-1"),
        ("--match-subhalo", str(h5_path), "--pos", "-inf,0,0"),
        ("--match-subhalo", str(h5_path)),
        ("--extract", str(h5_path)),
    ):
        proc = _run_cli("tng_spectra_bridge", *cli_args)
        assert proc.returncode == 1, cli_args
        err = _strict_json_loads(proc.stderr)
        assert "error" in err and isinstance(err["error"], str)
