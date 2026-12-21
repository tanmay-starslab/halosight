"""Unit tests for Batch 47B security, schema, and paper/benchmark hardening."""

from __future__ import annotations

import importlib.util
import io
import json
import os
import re
import struct
import sys
import types
from pathlib import Path
from unittest import mock

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import hdf5_mmap_bridge  # noqa: E402
import reproduce_paper_benchmarks  # noqa: E402


def _load_module_with_playwright_stub(module_name: str, file_path: Path):
    """Import a Playwright-based script even in environments without playwright installed."""
    injected = {}
    if "playwright" not in sys.modules:
        pw_mod = types.ModuleType("playwright")
        pw_sync = types.ModuleType("playwright.sync_api")
        pw_sync.Frame = object
        pw_sync.Page = object
        pw_sync.Response = object
        pw_sync.sync_playwright = lambda: None
        pw_mod.sync_api = pw_sync
        injected["playwright"] = pw_mod
        injected["playwright.sync_api"] = pw_sync
        sys.modules.update(injected)
    try:
        spec = importlib.util.spec_from_file_location(module_name, file_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k in injected:
            sys.modules.pop(k, None)


def test_npy_header_cap_rejects_oversized_header() -> None:
    assert hdf5_mmap_bridge.MAX_NPY_HEADER_BYTES == 65536
    # NPY v2 header claiming 70,000 bytes
    bad_v2 = b"\x93NUMPY\x02\x00" + struct.pack("<I", 70_000)
    with pytest.raises(ValueError, match="MAX_NPY_HEADER_BYTES"):
        hdf5_mmap_bridge._read_npy_header_only(io.BytesIO(bad_v2))

    # Valid NPY v1 header still parses cleanly
    hdr_bytes = b"{'descr': '<f4', 'fortran_order': False, 'shape': (12, 3), }\n"
    good_v1 = b"\x93NUMPY\x01\x00" + struct.pack("<H", len(hdr_bytes)) + hdr_bytes
    meta = hdf5_mmap_bridge._read_npy_header_only(io.BytesIO(good_v1))
    assert meta == {"shape": [12, 3], "dtype": "<f4", "fortran_order": False}


def test_qa_visual_suite_server_manager_isolation_and_token_stripping(tmp_path: Path) -> None:
    mod = _load_module_with_playwright_stub("qa_visual_suite_test_mod", SCRIPTS_DIR / "qa_visual_suite.py")

    binary = tmp_path / "cgs-server"
    binary.write_text("#!/bin/sh\n", encoding="utf-8")
    ui_dir = tmp_path / "ui"
    ui_dir.mkdir()
    (ui_dir / "index.html").write_text("<html></html>", encoding="utf-8")
    portals_dir = tmp_path / "portals"
    portals_dir.mkdir()
    log_path = tmp_path / "server.log"

    mgr = mod.ServerManager(binary, 19999, ui_dir, portals_dir, log_path)

    captured_kwargs = {}
    fake_proc = mock.MagicMock()
    fake_proc.pid = 424242
    fake_proc.poll.return_value = None

    def fake_popen(cmd, **kwargs):
        captured_kwargs.update(kwargs)
        return fake_proc

    fake_resp = mock.MagicMock()
    fake_resp.status = 200
    fake_resp.__enter__.return_value = fake_resp
    fake_resp.__exit__.return_value = False

    fake_opener = mock.MagicMock()
    fake_opener.open.return_value = fake_resp

    with mock.patch.dict(
        os.environ,
        {"CGS_AUTH_TOKEN": "secret-auth", "CGS_LIVE_TOKEN": "secret-live", "CGS_SNAPSHOT": "/tmp/x"},
    ), mock.patch.object(mod.subprocess, "Popen", side_effect=fake_popen), mock.patch.object(
        mod.urllib.request, "build_opener", return_value=fake_opener
    ), mock.patch.object(mod.atexit, "register"):
        mgr.start()

    assert captured_kwargs.get("start_new_session") is True
    spawned_env = captured_kwargs["env"]
    assert "CGS_AUTH_TOKEN" not in spawned_env
    assert "CGS_LIVE_TOKEN" not in spawned_env
    assert "CGS_SNAPSHOT" not in spawned_env

    # When pgid equals our own pgrp, os.killpg MUST NOT be called (falls back to proc.terminate())
    with mock.patch.object(mod.os, "getpgid", return_value=os.getpgrp()), mock.patch.object(
        mod.os, "killpg"
    ) as mock_killpg:
        mgr.stop()
        mock_killpg.assert_not_called()
        fake_proc.terminate.assert_called_once()


def test_e2e_smoke_qa_url_validation_auth_and_read_cap() -> None:
    mod = _load_module_with_playwright_stub("e2e_smoke_qa_test_mod", SCRIPTS_DIR / "e2e_smoke_qa.py")

    # Default --url is 8790
    args = mod.parse_args([])
    assert args.url == "http://127.0.0.1:8790"

    # Scheme + host validation
    assert mod.validate_base_url("http://127.0.0.1:8790/") == "http://127.0.0.1:8790"
    assert mod.validate_base_url("https://halosight.example.org") == "https://halosight.example.org"
    for bad in ("file:///etc/passwd", "ftp://127.0.0.1:8790", "http://", "not-a-url"):
        with pytest.raises(ValueError):
            mod.validate_base_url(bad)

    # Forwards CGS_AUTH_TOKEN and bounds resp.read()
    seen_req = {}

    class _FakeResp:
        status = 200

        def __init__(self, payload: bytes) -> None:
            self._payload = payload

        def read(self, n: int = -1) -> bytes:
            return self._payload[:n] if n >= 0 else self._payload

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def fake_urlopen(req, timeout=5.0):
        seen_req["url"] = req.full_url
        seen_req["auth"] = req.get_header("Authorization")
        return _FakeResp(json.dumps({"status": "ok"}).encode("utf-8"))

    with mock.patch.dict(os.environ, {"CGS_AUTH_TOKEN": "tok-123"}), mock.patch.object(
        mod.urllib.request, "urlopen", side_effect=fake_urlopen
    ):
        data = mod.fetch_health("http://127.0.0.1:8790", 5.0)
    assert data == {"status": "ok"}
    assert seen_req["auth"] == "Bearer tok-123"

    # Oversized health response rejected
    with mock.patch.object(mod, "MAX_HEALTH_RESPONSE_BYTES", 8), mock.patch.object(
        mod.urllib.request, "urlopen", return_value=_FakeResp(b'{"status":"ok","pad":"0123456789"}')
    ):
        with pytest.raises(AssertionError, match="exceeded"):
            mod.fetch_health("http://127.0.0.1:8790", 5.0)

    # Origin-scoped auth header attaches Bearer token ONLY to same-origin requests
    assert mod.is_same_origin("http://127.0.0.1:8790/api/health", "http://127.0.0.1:8790")
    assert not mod.is_same_origin("https://huggingface.co/datasets/foo", "http://127.0.0.1:8790")
    assert not mod.is_same_origin("http://127.0.0.1:9999/api/health", "http://127.0.0.1:8790")
    assert not mod.is_same_origin("http://127.0.0.1:8790.evil.test/api/health", "http://127.0.0.1:8790")

    registered = {}

    class _FakeContext:
        def route(self, pattern, handler):
            registered["pattern"] = pattern
            registered["handler"] = handler

    mod.attach_origin_scoped_auth(_FakeContext(), "http://127.0.0.1:8790", "secret-tok")
    assert registered["pattern"] == "**/*"

    calls = []

    class _FakeRoute:
        def __init__(self, url: str, headers: dict):
            self.request = types.SimpleNamespace(url=url, headers=headers)

        def continue_(self, **kwargs):
            calls.append((self.request.url, kwargs))

    registered["handler"](_FakeRoute("http://127.0.0.1:8790/api/health", {"accept": "application/json"}))
    registered["handler"](_FakeRoute("https://huggingface.co/resolve/main/file.bin", {"accept": "*/*"}))

    assert calls[0][1]["headers"]["Authorization"] == "Bearer secret-tok"
    assert calls[0][1]["headers"]["accept"] == "application/json"
    assert calls[1][1] == {}


def test_benchmark_salsa_accuracy_no_hardcoded_paths_or_pickle() -> None:
    src = (SCRIPTS_DIR / "benchmark_salsa_accuracy.py").read_text(encoding="utf-8")
    assert "/scratch/tsingh65/" not in src
    assert "allow_pickle=True" not in src

    import benchmark_salsa_accuracy

    with mock.patch.dict(
        os.environ,
        {
            "CGS_BENCH_TNG50_CUTOUT": "/data/cutout.hdf5",
            "CGS_BENCH_THOR_SIGHTLINE": "/data/sightline.npz",
            "CGS_BENCH_GRID_IONS_HDF5": "/data/grid_ions.hdf5",
        },
        clear=False,
    ):
        args = benchmark_salsa_accuracy.parse_args([])
        assert args.tng50_cutout == Path("/data/cutout.hdf5")
        assert args.thor_sightline == Path("/data/sightline.npz")
        assert args.grid_ions_hdf5 == Path("/data/grid_ions.hdf5")

    cli_args = benchmark_salsa_accuracy.parse_args(
        ["--tng50-cutout", "/cli/cutout.hdf5", "--thor-sightline", "/cli/sl.npz"]
    )
    assert cli_args.tng50_cutout == Path("/cli/cutout.hdf5")
    assert cli_args.thor_sightline == Path("/cli/sl.npz")


def test_reproduce_paper_benchmarks_counts_actual_pass_statuses(tmp_path: Path) -> None:
    json_out = tmp_path / "benchmark_summary.json"
    md_out = tmp_path / "benchmark_summary.md"
    benchmarks = [
        {"id": "b1", "name": "B1", "module": "cgs_core::a", "measured_value": "0", "tolerance": "<1", "status": "PASS"},
        {"id": "b2", "name": "B2", "module": "cgs_core::b", "measured_value": "9", "tolerance": "<1", "status": "FAIL"},
    ]
    cff_info = {"version": "0.6.0", "cff_version": "1.2.0", "license": "MIT", "valid": True}
    paper_info = {"cited_count": 54, "bib_entries_count": 54, "valid": True}

    with mock.patch.object(reproduce_paper_benchmarks, "SUMMARY_JSON_PATH", json_out), mock.patch.object(
        reproduce_paper_benchmarks, "SUMMARY_MD_PATH", md_out
    ):
        reproduce_paper_benchmarks.write_summary_reports(benchmarks, cff_info, paper_info)

    summary_json = json.loads(json_out.read_text(encoding="utf-8"))
    summary_md = md_out.read_text(encoding="utf-8")
    assert summary_json["all_passed"] is False
    assert summary_json["passed_count"] == 1
    assert summary_json["benchmark_count"] == 2
    assert "# HaloSight Reproducible Verification Benchmark Summary" in summary_md
    assert "**Benchmarks Passed:** `1 / 2` (50%)" in summary_md


def test_paper_branding_and_reconciled_metrics() -> None:
    paper_md = (REPO_ROOT / "paper" / "paper.md").read_text(encoding="utf-8")
    summary_md = (REPO_ROOT / "paper" / "benchmark_summary.md").read_text(encoding="utf-8")
    summary_json = json.loads((REPO_ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
    core_lib = (REPO_ROOT / "crates" / "cgs-core" / "src" / "lib.rs").read_text(encoding="utf-8")
    pub_mod_count = len(re.findall(r"^pub mod\s+\w+;", core_lib, re.MULTILINE))
    spatial = next(b for b in summary_json["benchmarks"] if b["id"] == "spatial_morton_kdtree")
    speedup_x = spatial["measured_value"].split("/")[1].strip().split()[0]

    assert "Cosmic Gas Studio" not in paper_md
    assert "Cosmic Gas Studio" not in summary_md
    assert f"{pub_mod_count} public scientific modules" in paper_md
    assert f"{pub_mod_count} public modules" in paper_md
    assert f"{speedup_x}` NN speedup" in paper_md


def test_inspect_npz_or_npy_handles_3n_coordinates_and_single_npy(tmp_path: Path) -> None:
    import time
    import zipfile
    import numpy as np

    def _save_npy(arr: np.ndarray) -> bytes:
        buf = io.BytesIO()
        np.save(buf, arr, allow_pickle=False)
        return buf.getvalue()

    # 1. (3, N) Coordinates in .npz must report gas_count == N (not 3)
    npz_3n = tmp_path / "planar_3n.npz"
    with zipfile.ZipFile(npz_3n, "w") as zf:
        zf.writestr("Coordinates.npy", _save_npy(np.zeros((3, 17), dtype=np.float32)))
        zf.writestr("nh_cm3.npy", _save_npy(np.ones(17, dtype=np.float32)))
    res_3n = hdf5_mmap_bridge.inspect_npz_or_npy(str(npz_3n), time.perf_counter())
    assert res_3n["format"] == "npz"
    assert res_3n["gas_count"] == 17
    assert res_3n["part_counts"]["PartType0"] == 17
    assert res_3n["arrays"]["Coordinates"]["shape"] == [3, 17]

    # 2. (N, 3) Coordinates in .npz must report gas_count == N
    npz_n3 = tmp_path / "interleaved_n3.npz"
    with zipfile.ZipFile(npz_n3, "w") as zf:
        zf.writestr("Coordinates.npy", _save_npy(np.zeros((11, 3), dtype=np.float32)))
    res_n3 = hdf5_mmap_bridge.inspect_npz_or_npy(str(npz_n3), time.perf_counter())
    assert res_n3["gas_count"] == 11

    # 3. Standalone .npy inspection reports format == "npy" and shape
    npy_single = tmp_path / "nh_cm3.npy"
    npy_single.write_bytes(_save_npy(np.ones(9, dtype=np.float32)))
    res_npy = hdf5_mmap_bridge.inspect_npz_or_npy(str(npy_single), time.perf_counter())
    assert res_npy["format"] == "npy"
    assert res_npy["gas_count"] == 9
    assert res_npy["arrays"]["nh_cm3"]["shape"] == [9]


def test_benchmark_summary_schema_and_sha_stamp() -> None:
    summary = json.loads((REPO_ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
    reproduce_paper_benchmarks.validate_summary_schema(summary)
    with pytest.raises(ValueError, match="git_sha"):
        reproduce_paper_benchmarks.validate_summary_schema({**summary, "git_sha": "unknown"})
    with pytest.raises(ValueError, match="missing keys"):
        reproduce_paper_benchmarks.validate_summary_schema({**summary, "benchmarks": [{"id": "x"}], "benchmark_count": 1})


def test_reproduce_paper_benchmarks_validators_and_verify_only_cli(tmp_path: Path) -> None:
    # 1. Real repository artifacts validate cleanly
    cff_info = reproduce_paper_benchmarks.validate_citation_cff(reproduce_paper_benchmarks.CITATION_PATH)
    assert cff_info["valid"] is True
    assert cff_info["cff_version"] == "1.2.0"

    bib_entries = reproduce_paper_benchmarks.parse_bibtex_entries(reproduce_paper_benchmarks.PAPER_BIB_PATH)
    assert len(bib_entries) >= 69

    paper_info = reproduce_paper_benchmarks.validate_joss_paper(
        reproduce_paper_benchmarks.PAPER_MD_PATH,
        reproduce_paper_benchmarks.PAPER_BIB_PATH,
    )
    assert paper_info["valid"] is True
    assert paper_info["unresolved_citations"] == []

    with mock.patch("sys.argv", ["reproduce_paper_benchmarks.py", "--verify-only"]):
        assert reproduce_paper_benchmarks.main() == 0

    # 2. Failure paths: invalid YAML, mismatched Cargo.toml version, malformed BibTeX, unresolved cite
    with pytest.raises(ValueError, match="Tab indentation"):
        reproduce_paper_benchmarks.validate_yaml_lines("title:\tbad\n", "bad.yml")
    with pytest.raises(ValueError, match="top-level"):
        reproduce_paper_benchmarks.validate_yaml_lines("not_a_mapping\n", "bad.yml")

    bad_cff = tmp_path / "CITATION.cff"
    bad_cff.write_text(
        reproduce_paper_benchmarks.CITATION_PATH.read_text(encoding="utf-8").replace('version: "0.9.4"', 'version: "0.0.1"'),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="does not match Cargo.toml"):
        reproduce_paper_benchmarks.validate_citation_cff(bad_cff)

    dup_bib = tmp_path / "dup.bib"
    dup_bib.write_text("@article{K1,\n  title={A}\n}\n@article{K1,\n  title={B}\n}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Duplicate BibTeX key"):
        reproduce_paper_benchmarks.parse_bibtex_entries(dup_bib)

    unbal_bib = tmp_path / "unbal.bib"
    unbal_bib.write_text("@article{K1,\n  title={A}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Unbalanced braces"):
        reproduce_paper_benchmarks.parse_bibtex_entries(unbal_bib)

    ok_bib = tmp_path / "ok.bib"
    ok_bib.write_text("@article{Known2026,\n  author={Doe, J.},\n  title={Ok},\n  year={2026}\n}\n", encoding="utf-8")
    bad_md = tmp_path / "paper.md"
    bad_md.write_text(
        "---\ntitle: T\ntags: [a]\nauthors:\n  - name: X\naffiliations:\n  - name: Y\n    index: 1\n"
        "date: 03 December 2026\nbibliography: paper.bib\n---\n"
        "# Summary\nSee @Known2026 and @Missing2026.\n# Statement of Need\nBody.\n# References\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Missing2026"):
        reproduce_paper_benchmarks.validate_joss_paper(bad_md, ok_bib)

    # Inline code, fenced code, and emails must not be treated as citations
    clean_md = tmp_path / "clean.md"
    clean_md.write_text(
        "---\ntitle: T\ntags: [a]\nauthors:\n  - name: X\naffiliations:\n  - name: Y\n    index: 1\n"
        "date: 03 December 2026\nbibliography: paper.bib\n---\n"
        "# Summary\nSee @Known2026, user@example.com, `@IgnoredInline`, and:\n```\n@IgnoredFence\n```\n"
        "# Statement of Need\nBody.\n# References\n",
        encoding="utf-8",
    )
    clean_info = reproduce_paper_benchmarks.validate_joss_paper(clean_md, ok_bib)
    assert clean_info["cited_count"] == 1

    # 3. --verify-only fails when summary JSON is missing or failing
    missing_summary = tmp_path / "missing_summary.json"
    with mock.patch.object(reproduce_paper_benchmarks, "SUMMARY_JSON_PATH", missing_summary), mock.patch(
        "sys.argv", ["reproduce_paper_benchmarks.py", "--verify-only"]
    ):
        with pytest.raises(FileNotFoundError):
            reproduce_paper_benchmarks.main()

    failing_summary = tmp_path / "failing_summary.json"
    good = json.loads((REPO_ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
    failing_summary.write_text(json.dumps({**good, "all_passed": False}), encoding="utf-8")
    with mock.patch.object(reproduce_paper_benchmarks, "SUMMARY_JSON_PATH", failing_summary), mock.patch(
        "sys.argv", ["reproduce_paper_benchmarks.py", "--verify-only"]
    ):
        with pytest.raises(ValueError, match="incomplete or failing"):
            reproduce_paper_benchmarks.main()
