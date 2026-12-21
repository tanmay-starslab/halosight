"""Offline edge-case unit tests for scripts/hires_report.py, scripts/bench_maps_vs_temet.py,
and scripts/toolkit_upstream_matrix.py.
"""

from __future__ import annotations

import importlib.util
import io
import json
import math
import subprocess
import sys
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import pytest

SCRIPTS = Path(__file__).resolve().parent.parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_r8_t9w4_a", SCRIPTS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------------------
# scripts/hires_report.py
# ---------------------------------------------------------------------------


def test_hires_report_pct_edge_cases_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load("hires_report")
    assert math.isnan(mod.pct([], 50))
    assert math.isnan(mod.pct([None, True, False, "x", float("nan"), float("inf"), float("-inf")], 50))
    assert mod.pct([42.0], 99) == 42.0

    data = [1.0, 2.0, 4.0, 8.0, float("nan"), None, True]
    with_np = mod.pct(data, 50)
    monkeypatch.setattr(mod, "np", None)
    without_np = mod.pct(data, 50)
    assert math.isclose(with_np, without_np, rel_tol=1e-12, abs_tol=1e-12)
    assert math.isclose(mod.pct([10.0, 20.0, 30.0, 40.0], 25), 17.5, rel_tol=1e-12)

    for bad_p in (-1, 101, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            mod.pct([1.0, 2.0], bad_p)


def test_hires_report_validate_tag_rejects_traversal() -> None:
    mod = _load("hires_report")
    assert mod._validate_tag("B") == "B"
    assert mod._validate_tag("run_2026-12-21") == "run_2026-12-21"
    for bad in ("", ".", "..", "a/b", "a\\b", "a..b", "bad\x00tag"):
        with pytest.raises(ValueError):
            mod._validate_tag(bad)


def test_hires_report_empty_and_malformed_cli_exits(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    mod = _load("hires_report")

    # Missing sample40.json
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Failed to read" in capsys.readouterr().err

    # Malformed sample40.json
    (tmp_path / "sample40.json").write_text("{not json", encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Malformed JSON" in capsys.readouterr().err

    # Non-list sample40.json
    (tmp_path / "sample40.json").write_text("{}", encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Expected JSON array" in capsys.readouterr().err

    # Invalid sample entry (missing oid)
    (tmp_path / "sample40.json").write_text(json.dumps([{"suite": "tng50"}]), encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Invalid sample entry" in capsys.readouterr().err

    # Valid empty sample, missing out/<tag>
    (tmp_path / "sample40.json").write_text("[]", encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Output directory does not exist" in capsys.readouterr().err

    # Tag traversal
    assert mod.main(["../escape", "--base-dir", str(tmp_path)]) == 1
    assert "Invalid tag" in capsys.readouterr().err

    # Invalid CLI flag
    with pytest.raises(SystemExit) as exc:
        mod.main(["--unknown-flag"])
    assert exc.value.code == 2

    # Empty out/<tag> succeeds cleanly without min()/max() crashes
    out_dir = tmp_path / "out" / "T"
    out_dir.mkdir(parents=True)
    dest = tmp_path / "custom" / "report.md"
    assert mod.main(["T", "--base-dir", str(tmp_path), "--out", str(dest)]) == 0
    text = dest.read_text(encoding="utf-8")
    assert "## Pass counts per invariant and suite (server T)" in text
    assert "0 of 0 bundles" in text
    assert "no bundles over 30 MiB" in text
    assert "## Pass counts per invariant and suite (server T)" in capsys.readouterr().out

    # Malformed *.run.json and non-object JSON
    bad_run = out_dir / "100.run.json"
    bad_run.write_text("{broken", encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Malformed JSON" in capsys.readouterr().err

    bad_run.write_text("[]", encoding="utf-8")
    assert mod.main(["T", "--base-dir", str(tmp_path)]) == 1
    assert "Expected JSON object" in capsys.readouterr().err


def test_hires_report_full_sections_and_edge_cases(tmp_path: Path) -> None:
    mod = _load("hires_report")
    out_dir = tmp_path / "out" / "R1"
    out_dir.mkdir(parents=True)
    sample = {"100": {"oid": "100", "suite": "tng50", "bytes": 40_000_000}}

    # Valid run with big bundle, plus a run with missing/None fields and non-finite floats
    (out_dir / "100.run.json").write_text(
        json.dumps(
            {
                "bundle": {
                    "bytes": 40_000_000,
                    "n": 1_500_000,
                    "sha256": "abc",
                    "expected_sha": "abc",
                    "nstar": 10,
                    "n_invalid_cells": 2,
                },
                "cold": {
                    "status": 200,
                    "wall_s": 5.2,
                    "path": "fast",
                    "prov": {
                        "bundle_sha256": "abc",
                        "bundle_bytes": 40_000_000,
                        "elapsed_ms": {"download": 1000, "parse": 250},
                    },
                },
                "maps": [
                    {
                        "n": 512,
                        "fov": 400.0,
                        "status": 200,
                        "wall_s": 0.8,
                        "prov": {"elapsed_ms": {"render": 400}},
                    },
                    {"n": 512, "fov": 100.0, "status": 503, "code": "busy"},
                    {"n": 512, "fov": float("nan"), "status": 200, "wall_s": float("inf")},
                ],
                "timings": {"VmHWM": 2**30},
                "checks": [
                    {"name": "mass", "ok": True, "tight": True, "exact_rel": 1e-6, "rel_hi": -1e-6},
                    {"name": "mass", "ok": False, "rel_lo": float("nan")},
                    {
                        "name": "convergence",
                        "ok": True,
                        "capped_mass_frac_fine": 0.005,
                        "capped_mass_frac_coarse": 0.002,
                        "p50": 0.01,
                    },
                    {"name": "kernel_truncation", "ok": True, "key": ["v", "f", 400.0, 512], "capped_mass_frac": 0.02},
                    {"name": "kernel_truncation", "ok": True, "key": ["short"]},
                    {"name": "cube_vs_cells", "ok": True, "key": "xy", "best_orientation": []},
                    "not-a-dict",
                ],
            }
        ),
        encoding="utf-8",
    )
    # None sha256s must NOT count as matching!
    (out_dir / "101.run.json").write_text(
        json.dumps(
            {
                "bundle": {"bytes": 1000, "n": 100},
                "cold": {"status": 200, "prov": {"elapsed_ms": {"download": 0}}},
                "checks": "bad-type",
                "maps": "bad-type",
            }
        ),
        encoding="utf-8",
    )
    # Failed run without bundle dict is filtered out
    (out_dir / "102.run.json").write_text(json.dumps({"error": "timeout"}), encoding="utf-8")

    # 15 extra files to verify exact table does NOT duplicate rows when 12 < n <= 24
    for i in range(15):
        (out_dir / f"{200 + i}.extra.json").write_text(
            json.dumps(
                {
                    "exact": {"512": {"status": 200, "wall_s": 1.0, "mass_rel": 1e-5}},
                    "checks": [
                        {
                            "name": "zoom_cross_res",
                            "ok": True,
                            "key": ["face", "T" if i == 0 else "nH"],
                            "capped_mass_frac_fine": 0.2,
                            "p50": 0.03,
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

    # Determinism: one populated dir, one empty dir
    t4 = out_dir / "threads_4"
    t4.mkdir()
    (t4 / "100.json").write_text(
        json.dumps({"checks": [{"ok": True, "max_abs_diff": 0.0}, {"ok": False, "max_abs_diff": float("nan")}]}),
        encoding="utf-8",
    )
    (out_dir / "threads_8").mkdir()

    # Optional sections with missing keys & NaN values
    (out_dir / "100.temet.json").write_text(
        json.dumps({"object_id": "100", "rows": [{"view": "xy", "field": "nH", "p50": 0.01, "p99": 0.05}]}),
        encoding="utf-8",
    )
    (out_dir / "100.cap.json").write_text(
        json.dumps({"object_id": "100", "rows": [{"fov": float("nan"), "n": 512, "fast_vs_exact": None}]}),
        encoding="utf-8",
    )
    (out_dir / "concurrency.json").write_text(
        json.dumps(
            {
                "parallel": [{"wall_s": 1.2, "retries": 1}, {"wall_s": float("nan"), "retries": None}],
                "parallel_jobs": "bad-type",
                "stampede": [{"status": 200}],
            }
        ),
        encoding="utf-8",
    )
    (out_dir / "100.convx.json").write_text(
        json.dumps({"object_id": "100", "rows": [{"fov": 100.0, "deposition": "fast", "p50": 0.02}]}),
        encoding="utf-8",
    )
    fc = out_dir / "failed_cold_504"
    fc.mkdir()
    (fc / "100.run.json").write_text(json.dumps({"object_id": "100", "cold": {"stages": []}}), encoding="utf-8")
    (out_dir / "100.cubes.json").write_text(
        json.dumps({"object_id": "100", "checks": [{"key": ["L1"], "ok": True, "rms_dex": 0.04}]}),
        encoding="utf-8",
    )
    (out_dir / "100.holes.json").write_text(
        json.dumps(
            {
                "object_id": "100",
                "rows": [
                    {"fov": 400.0, "n": 512, "fast_nan": 0.05, "exact_nan": 0.01, "exact_status": 200},
                    {"fov": 400.0, "n": 512, "fast_nan": float("nan"), "exact_nan": 0.02, "exact_status": 503},
                ],
            }
        ),
        encoding="utf-8",
    )

    report = mod.build_report(out_dir, sample, tag="R1")
    assert "zoom_cross_res_TZ_informational" in report
    assert "1 of 2 bundles: sha256" in report
    assert "star blocks present in 1" in report
    assert "2 cells in 1 bundles" in report
    assert "threads_8: 0 bundles, 0/0 requests bit-identical" in report
    assert "100 at 0 of 0 MiB" in report
    assert "## temet sphMap" in report
    assert "## Fast vs Exact vs temet" in report
    assert "## Concurrency" in report
    assert "## Convergence, Fast vs Exact" in report
    assert "## Hosted cell map vs the hosted 256 cube" in report
    assert "## Empty pixels, Fast vs Exact" in report
    # Count exact-deposition rows: header + separator + 15 unique rows (not 24 duplicated)
    exact_section = report.split("## Exact deposition on real bundles")[1].split("## Hosted cell map")[0]
    exact_data_rows = [line for line in exact_section.splitlines() if line.startswith("| 2")]
    assert len(exact_data_rows) == 15


# ---------------------------------------------------------------------------
# scripts/bench_maps_vs_temet.py
# ---------------------------------------------------------------------------


def test_bench_maps_vs_temet_build_lattice_and_validation() -> None:
    np = pytest.importorskip("numpy")
    mod = _load("bench_maps_vs_temet")

    pos, hsml, w, q, dx = mod.build_lattice(nx=4, nz=3, half=10.0)
    assert pos.shape == (48, 3)
    assert pos.dtype == np.float32
    assert hsml.shape == (48,) and hsml.dtype == np.float32
    assert w.shape == (48,) and q.shape == (48,)
    assert math.isclose(dx, 5.0)
    assert np.allclose(hsml, 15.0)
    assert np.all(np.isfinite(pos))
    assert float(pos.min()) > -10.0 and float(pos.max()) < 10.0

    for bad_nx in (0, -2, True, 2.5):
        with pytest.raises(ValueError):
            mod.build_lattice(nx=bad_nx)
    for bad_nz in (0, -1, False):
        with pytest.raises(ValueError):
            mod.build_lattice(nz=bad_nz)
    for bad_half in (0.0, -5.0, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            mod.build_lattice(half=bad_half)


def test_bench_maps_vs_temet_run_offline_and_cli(capsys: pytest.CaptureFixture[str]) -> None:
    pytest.importorskip("numpy")
    mod = _load("bench_maps_vs_temet")

    calls: list[dict] = []

    def fake_sph_map(pos, hsml, w, q, **kw):
        calls.append({"n_cells": len(pos), **kw})

    records = mod.run_benchmark(threads=3, sizes=(16, 32), nx=2, nz=2, half=5.0, sph_map_fn=fake_sph_map)
    assert len(records) == 4
    assert [c["nPixels"] for c in calls] == [[16, 16], [16, 16], [32, 32], [32, 32]]
    assert calls[0]["colDens"] is False
    assert "maxIntProj" not in calls[0]
    assert calls[1]["maxIntProj"] is True
    assert all(c["nThreads"] == 3 for c in calls)
    out = capsys.readouterr().out
    assert "cells 8 threads 3" in out
    assert "BENCH temet weighted n=16:" in out
    assert "BENCH temet maxip n=32:" in out

    with pytest.raises(ValueError):
        mod.run_benchmark(threads=0, sph_map_fn=fake_sph_map)
    with pytest.raises(ValueError):
        mod.run_benchmark(sizes=(), sph_map_fn=fake_sph_map)
    with pytest.raises(ValueError):
        mod.run_benchmark(sizes=(0,), sph_map_fn=fake_sph_map)

    for bad_argv in (["0"], ["-1"], ["abc"], ["4", "5"]):
        with pytest.raises(SystemExit) as exc:
            mod.main(bad_argv)
        assert exc.value.code == 2

    # When optional astro dep `temet` is absent, main() exits cleanly with code 1.
    real_import = __import__

    def block_temet(name, *args, **kwargs):
        if name == "temet" or name.startswith("temet."):
            raise ModuleNotFoundError("No module named 'temet'")
        return real_import(name, *args, **kwargs)

    with mock.patch("builtins.__import__", side_effect=block_temet):
        assert mod.main(["2"]) == 1
    assert "missing dependency" in capsys.readouterr().err


def test_bench_maps_vs_temet_real_temet_smoke() -> None:
    pytest.importorskip("numpy")
    pytest.importorskip("temet")
    mod = _load("bench_maps_vs_temet")
    records = mod.run_benchmark(threads=1, sizes=(16,), nx=4, nz=4, half=10.0)
    assert len(records) == 2


# ---------------------------------------------------------------------------
# scripts/toolkit_upstream_matrix.py
# ---------------------------------------------------------------------------


def test_toolkit_matrix_spectrum_and_url_validation() -> None:
    mod = _load("toolkit_upstream_matrix")

    pts = mod._nirspec_g235m_points(z=2.0, n=5)
    assert len(pts) == 5
    assert math.isclose(pts[0]["wave_um"], 1.66)
    assert math.isclose(pts[-1]["wave_um"], 3.17)
    assert all(math.isfinite(p["flux_ujy"]) and p["flux_ujy"] >= 1.1 for p in pts)

    for bad_n in (1, 0, -3, True, 4.5):
        with pytest.raises(ValueError):
            mod._nirspec_g235m_points(n=bad_n)
    for bad_z in (-1.0, -2.5, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            mod._nirspec_g235m_points(z=bad_z)

    spec = mod._synthetic_spectrum()
    assert len(spec["wave_a"]) == len(spec["flux"]) == len(spec["err"]) == len(spec["continuum"])
    assert min(spec["flux"]) < 0.5

    assert mod._validate_server_url("http://127.0.0.1:8790/") == "http://127.0.0.1:8790"
    assert mod._validate_server_url("https://example.org") == "https://example.org"
    for bad_url in (
        "",
        "   ",
        "file:///etc/passwd",
        "ftp://example.org",
        "http://user:pw@example.org",
        "http://example.org?q=1",
        "http://example.org#frag",
        "http://example.org:0",
        "http://example.org:70000",
        "http://example.org:abc",
        "http://example.org\n",
        123,
    ):
        with pytest.raises(ValueError):
            mod._validate_server_url(bad_url)  # type: ignore[arg-type]


def test_toolkit_matrix_run_edge_cases() -> None:
    mod = _load("toolkit_upstream_matrix")

    # Rejects non-finite payload without spawning subprocess
    with mock.patch.object(mod.subprocess, "run") as mock_run:
        res = mod._run("w.py", [], {"x": float("nan")})
    assert "error" in res and "invalid worker payload" in res["error"]
    mock_run.assert_not_called()

    # Subprocess timeout and OSError
    with mock.patch.object(
        mod.subprocess, "run", side_effect=subprocess.TimeoutExpired(cmd="w.py", timeout=5)
    ):
        assert "TimeoutExpired" in mod._run("w.py", [], {})["error"]
    with mock.patch.object(mod.subprocess, "run", side_effect=OSError("missing")):
        assert "OSError" in mod._run("w.py", [], {})["error"]

    # Non-zero exit code with stderr and empty stderr
    with mock.patch.object(
        mod.subprocess,
        "run",
        return_value=SimpleNamespace(returncode=2, stdout="", stderr="line1\nboom"),
    ):
        assert mod._run("w.py", [], {}) == {"error": "boom"}
    with mock.patch.object(
        mod.subprocess,
        "run",
        return_value=SimpleNamespace(returncode=3, stdout="", stderr=""),
    ):
        assert mod._run("w.py", [], {}) == {"error": "exit 3"}

    # Empty, non-JSON, non-dict JSON outputs
    for stdout, expected in (
        ("   \n", "empty worker output"),
        ("not json", "non-JSON worker output"),
        ("[1, 2, 3]", "non-object JSON worker output"),
    ):
        with mock.patch.object(
            mod.subprocess,
            "run",
            return_value=SimpleNamespace(returncode=0, stdout=stdout, stderr=""),
        ):
            assert expected in mod._run("w.py", [], {})["error"]

    # Banner before JSON last line + non-string warnings items
    banner_out = "noisy banner\n" + json.dumps(
        {"engine_mode": "upstream", "upstream_version": "1.2", "warnings": ["w1", None, 42]}
    )
    with mock.patch.object(
        mod.subprocess,
        "run",
        return_value=SimpleNamespace(returncode=0, stdout=banner_out, stderr=""),
    ):
        assert mod._run("w.py", [], {}) == {
            "engine_mode": "upstream",
            "version": "1.2",
            "note": "w1; 42",
        }

    # String warning works without joining characters
    with mock.patch.object(
        mod.subprocess,
        "run",
        return_value=SimpleNamespace(
            returncode=0, stdout=json.dumps({"engine_mode": "builtin_preview", "warnings": "warn"}), stderr=""
        ),
    ):
        assert mod._run("w.py", [], {})["note"] == "warn"

    # SED sampler path
    with mock.patch.object(
        mod.subprocess,
        "run",
        return_value=SimpleNamespace(
            returncode=0, stdout=json.dumps({"sampler_used": "emcee", "sampler_version": "3.1"}), stderr=""
        ),
    ):
        assert mod._run("upstream_sed_worker.py", [], {"sampler": "emcee"}) == {
            "engine_mode": "upstream",
            "version": "3.1",
            "note": "sampler_used=emcee",
        }


def test_toolkit_matrix_endpoints_reject_non_http_schemes_without_network() -> None:
    mod = _load("toolkit_upstream_matrix")

    with mock.patch("urllib.request.urlopen") as mock_urlopen:
        for bad in ("file:///etc/passwd", "ftp://example.org", "gopher://example.org", ""):
            with pytest.raises(ValueError):
                mod._endpoints(bad)
        mock_urlopen.assert_not_called()

    # Defense-in-depth: even if _validate_server_url were bypassed, the pre-urlopen scheme guard rejects it.
    with (
        mock.patch.object(mod, "_validate_server_url", side_effect=lambda s: s),
        mock.patch("urllib.request.urlopen") as mock_urlopen,
    ):
        for bad in ("file:///etc/passwd", "ftp://example.org", "custom://host", "/relative"):
            with pytest.raises(ValueError, match="non-http"):
                mod._endpoints(bad)
        mock_urlopen.assert_not_called()


def test_toolkit_matrix_endpoints_observe_render_and_main(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    mod = _load("toolkit_upstream_matrix")

    with pytest.raises(ValueError):
        mod._endpoints("file:///etc/passwd")

    class _FakeResp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.close()

    def fake_urlopen(req, timeout=0):
        url = req.full_url
        if "/camb-class/" in url:
            return _FakeResp(json.dumps({"engine_mode": "upstream_camb"}).encode())
        if "/rebound/" in url:
            return _FakeResp(json.dumps({"execution_mode": "upstream"}).encode())
        if "/pyneb/" in url:
            return _FakeResp(b"[]")
        if "/radex/" in url:
            raise urllib.error.URLError("offline")
        return _FakeResp(json.dumps({"engine_used": "native"}).encode())

    with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
        ep = mod._endpoints("http://127.0.0.1:8790")
    assert ep["camb-class"] == "upstream_camb"
    assert ep["rebound"] == "upstream"
    assert ep["pyneb"].startswith("error: non-object JSON response")
    assert ep["radex"].startswith("error:")
    assert ep["agama"] == "native"

    # observe() failure modes
    with mock.patch.object(mod.subprocess, "run", return_value=SimpleNamespace(returncode=1, stdout="", stderr="nope")):
        with pytest.raises(RuntimeError, match="nope"):
            mod.observe()
    with mock.patch.object(
        mod.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout="{bad", stderr="")
    ):
        with pytest.raises(RuntimeError, match="malformed JSON"):
            mod.observe()
    with mock.patch.object(mod.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout="[]", stderr="")):
        with pytest.raises(RuntimeError, match="unexpected schema"):
            mod.observe()
    with mock.patch.object(mod.subprocess, "run", side_effect=OSError("no python")):
        with pytest.raises(RuntimeError, match="no python"):
            mod.observe()

    # observe() happy path with malformed package entry skipped
    probe = {
        "packages": [
            "bad-entry",
            {"toolkit_id": "pyneb", "pip_package": "PyNeb", "installed": True, "version": "1.1"},
            {"toolkit_id": "unknown_missing_flag"},
        ]
    }
    with (
        mock.patch.object(
            mod.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=json.dumps(probe), stderr="")
        ),
        mock.patch.object(mod, "_write_swift_matrix_fixture", side_effect=ImportError("no h5py")),
        mock.patch.object(mod, "_run", return_value={"engine_mode": "builtin_preview", "version": None, "note": "n/a"}),
        mock.patch.object(mod, "_endpoints", return_value={"pyneb": "external_pyneb"}),
    ):
        obs = mod.observe("http://127.0.0.1:8790")
    assert obs["installed"]["pyneb"] == ["PyNeb 1.1"]
    assert obs["endpoints"] == {"pyneb": "external_pyneb"}

    # render() tolerates empty/malformed observations
    empty_md = mod.render({}, "2026-12-21")
    assert "Observed 2026-12-21 on `unknown` (Python unknown)" in empty_md
    bad_md = mod.render(
        {
            "host": "h",
            "python": "3.11",
            "installed": {"pyneb": ["PyNeb 1.1"]},
            "routes": {
                "pyneb": ["skip", {"route": "r1", "engine_mode": "builtin_preview", "note": "fallback"}],
                "agama": "not-a-list",
            },
            "endpoints": {"pyneb": "external_pyneb"},
        },
        "2026-12-21",
    )
    assert "- pyneb (r1): fallback" in bad_md

    # main() CLI validation and write path
    assert mod.main(["--server", "file:///etc/passwd"]) == 2
    assert "Invalid server URL" in capsys.readouterr().err
    assert mod.main(["--date", "2026-01-01\n# bad"]) == 2
    assert "must not contain newlines" in capsys.readouterr().err

    with mock.patch.object(mod, "observe", side_effect=RuntimeError("probe down")):
        assert mod.main([]) == 1
    assert "probe down" in capsys.readouterr().err

    with mock.patch.object(mod, "observe", return_value={"bad": float("nan")}):
        assert mod.main([]) == 1
    assert capsys.readouterr().err

    doc_out = tmp_path / "MATRIX.md"
    monkeypatch.setattr(mod, "DOC", doc_out)
    with mock.patch.object(
        mod, "observe", return_value={"python": "3.11", "host": "ci", "installed": {}, "routes": {}, "endpoints": {}}
    ):
        assert mod.main(["--write", "--date", "2026-12-21"]) == 0
    assert "Observed 2026-12-21 on `ci`" in doc_out.read_text(encoding="utf-8")
    assert json.loads(capsys.readouterr().out)["host"] == "ci"
