"""Offline edge-case and hardening unit tests for athena_units, ci_gate, and compare_cloudy_c23_fg20_tables."""

from __future__ import annotations

import importlib.util
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str) -> Any:
    spec = importlib.util.spec_from_file_location(f"{name}_r8_t9w6_d", SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def _base_cgs_preset() -> dict[str, Any]:
    return {
        "L_box_pc": 100.0,
        "rho_unit": 2.389459890985714e-24,
        "vel_unit": 1.0e6,
        "mu": 0.61,
        "X_H": 0.70,
    }


def _write_c23_dir(
    d: Path,
    main_arr: np.ndarray,
    extra_arr: np.ndarray,
    ions_a: list[str] | None = None,
    ions_b: list[str] | None = None,
    meta_override: Any = None,
) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    (d / "cloudy_ions_16_c23_fg20.bin").write_bytes(main_arr.tobytes())
    (d / "cloudy_ions_extra_c23_fg20.bin").write_bytes(extra_arr.tobytes())
    meta: Any = (
        meta_override
        if meta_override is not None
        else {
            "shape": list(main_arr.shape),
            "ions": ions_a if ions_a is not None else [f"A{i}" for i in range(main_arr.shape[0])],
            "extra": {
                "shape": list(extra_arr.shape),
                "ions": ions_b if ions_b is not None else [f"B{i}" for i in range(extra_arr.shape[0])],
            },
        }
    )
    (d / "cloudy_ions_c23_fg20_meta.json").write_text(json.dumps(meta), encoding="utf-8")
    return d


# ---------------------------------------------------------------------------
# scripts/athena_units.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw_json",
    [
        "",
        "   ",
        "{broken",
        "[]",
        '"str"',
        '{"L_box_pc": NaN}',
        '{"L_box_pc": Infinity}',
        '{"L_box_pc": -Infinity}',
        "[" * 1200 + "]" * 1200,
    ],
)
def test_athena_units_load_strict_json_rejects_bad_inputs(raw_json: str) -> None:
    au = _load("athena_units")
    with pytest.raises(ValueError):
        au._load_strict_json(raw_json, source_name="bad.json")


def test_athena_units_rejects_invalid_utf8_and_bad_raw_paths(tmp_path: Path) -> None:
    au = _load("athena_units")
    bad_utf8 = tmp_path / "bad_utf8.json"
    bad_utf8.write_bytes(b"\xff\xfe\x00\x01")
    with pytest.raises(ValueError, match="invalid UTF-8"):
        au.load_athena_units_file(bad_utf8)

    for bad_path in ("", "   ", b"athena_units.json", "a\x00b.json", "a\nb.json", "a\x7fb.json"):
        with pytest.raises(ValueError):
            au.ensure_no_escaping_symlink(bad_path)
        with pytest.raises(ValueError):
            au.ensure_confined_path(bad_path, tmp_path)

    not_dir = tmp_path / "file.txt"
    not_dir.write_text("hi", encoding="utf-8")
    with pytest.raises(ValueError, match="not an existing directory"):
        au.ensure_confined_path("a.json", not_dir)
    with pytest.raises(ValueError, match="regular file"):
        au.ensure_confined_path(tmp_path, tmp_path, must_exist=True)


def test_athena_units_symlink_check_blocks_dotdot_escape_and_dangling_links(tmp_path: Path) -> None:
    au = _load("athena_units")
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    nested = allowed / "nested" / "inner"
    allowed.mkdir()
    outside.mkdir()
    nested.mkdir(parents=True)

    # An escaping symlink hidden before `..` must NOT be normalized away before checking.
    esc_dir = allowed / "esc_dir"
    os.symlink(outside, esc_dir)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        au.ensure_no_escaping_symlink(esc_dir / ".." / "allowed" / "ok.json")

    # Dangling symlink pointing outside its parent directory is also rejected.
    dangling = allowed / "dangling.json"
    os.symlink(outside / "missing.json", dangling)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        au.ensure_no_escaping_symlink(dangling)

    # Non-escaping internal symlink resolves to real target before applying `..`.
    inner_link = allowed / "inner_link"
    os.symlink(nested, inner_link)
    sibling = allowed / "nested" / "sibling.json"
    sibling.write_text("{}", encoding="utf-8")
    resolved = au.ensure_no_escaping_symlink(inner_link / ".." / "sibling.json")
    assert resolved == sibling.resolve()

    # Plain path with `..` and no symlink works.
    plain = au.ensure_no_escaping_symlink(allowed / "nested" / ".." / "nested" / "sibling.json")
    assert plain == sibling.resolve()


@pytest.mark.parametrize(
    "bad_val",
    [0, 0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, np.bool_(True), 1 + 2j, "nan", "inf", ""],
)
def test_athena_units_require_positive_finite_rejects_bad_scalars(bad_val: Any) -> None:
    au = _load("athena_units")
    with pytest.raises(ValueError):
        au._require_positive_finite(bad_val, "test_param")


@pytest.mark.parametrize(
    "good, expected",
    [
        ([1.0, "kpc"], (1.0, "kpc")),
        (("2.5", "Msun"), (2.5, "Msun")),
        ("1 pc", (1.0, "pc")),
        ("3.5\tMyr", (3.5, "Myr")),
        ("  4   km  ", (4.0, "km")),
    ],
)
def test_athena_units_parse_unit_pair_valid(good: Any, expected: tuple[float, str]) -> None:
    au = _load("athena_units")
    assert au._parse_unit_pair(good) == expected


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "   ",
        "1",
        "1   ",
        "nan pc",
        "inf pc",
        "-1 pc",
        "0 pc",
        {"1": "pc", "2": "km"},
        {1.0, "pc"},
        b"1 pc",
        True,
        [True, "pc"],
        [np.bool_(True), "pc"],
        [1.0, ""],
        [1.0, "   "],
        [1.0, 123],
        [1.0],
        [1.0, "pc", "extra"],
    ],
)
def test_athena_units_parse_unit_pair_rejects_malformed(bad: Any) -> None:
    au = _load("athena_units")
    with pytest.raises(ValueError):
        au._parse_unit_pair(bad)


def test_athena_units_calibrate_cgs_preset_edge_cases() -> None:
    au = _load("athena_units")
    with pytest.raises(ValueError, match="JSON object"):
        au.calibrate_cgs_preset([])

    with pytest.raises(ValueError, match="missing required"):
        au.calibrate_cgs_preset({"L_box_pc": 1.0})

    for bad_patch in (
        {"vel_unit": 1.0e200},
        {"code_box_length": 1.0e-308, "L_box_pc": 1.0e30},
        {"mass_unit_g": 1.0},
        {"time_unit_s": 1.0},
        {"length_unit": [1.0, "not_a_real_unit_xyz"]},
        {"mass_unit": [1.0, "g"]},
        {"time_unit": [1.0, "s"]},
        {"calibration_origin": 123},
        {"iso_sound_speed": 0.0},
        {"gamma": float("nan")},
        {"X_H": 1.0001},
    ):
        with pytest.raises(ValueError):
            au.calibrate_cgs_preset({**_base_cgs_preset(), **bad_patch})

    cal = au.calibrate_cgs_preset({**_base_cgs_preset(), "calibration_origin": "  "})
    assert cal["calibration_origin"] == au.USER_CALIBRATION_NOTICE
    assert cal["citations"] == []


def test_athena_units_calibrate_code_arrays_hardening() -> None:
    au = _load("athena_units")
    preset = au.calibrate_cgs_preset(_base_cgs_preset())

    with pytest.raises(ValueError, match="cgs_scales"):
        au.calibrate_code_arrays({}, rho_code=[1.0])
    with pytest.raises(ValueError, match="cgs_scales"):
        au.calibrate_code_arrays({"cgs_scales": "bad"}, rho_code=[1.0])
    with pytest.raises(ValueError, match="missing required key"):
        au.calibrate_code_arrays({"cgs_scales": {"rho_unit": 1.0}}, rho_code=[1.0])
    with pytest.raises(ValueError, match="X_H"):
        au.calibrate_code_arrays({"cgs_scales": {"rho_unit": 1.0, "X_H": 1.5}}, rho_code=[1.0])
    with pytest.raises(ValueError, match="rho_unit"):
        au.calibrate_code_arrays({"cgs_scales": {"rho_unit": -1.0, "X_H": 0.7}}, rho_code=[1.0])

    for bad_arr in (True, np.array([True, True]), np.array([True, 1.0], dtype=object), "1.0", b"1.0", [1 + 2j]):
        with pytest.raises(ValueError):
            au.calibrate_code_arrays(preset, rho_code=bad_arr)

    with pytest.raises(ValueError, match="shape"):
        au.calibrate_code_arrays(preset, rho_code=[1.0, 2.0], press_code=[1.0])
    with pytest.raises(ValueError, match="overflows"):
        au.calibrate_code_arrays(preset, rho_code=[1.0e-300], press_code=[1.0e300])
    with pytest.raises(ValueError, match="overflows"):
        au.calibrate_code_arrays(preset, rho_code=[1.0], vel_code=[1.0e308])
    with pytest.raises(ValueError, match="overflows"):
        au.calibrate_code_arrays(preset, rho_code=[1.0], b_code=[1.0e308])

    # Empty arrays are accepted and return empty outputs.
    empty = au.calibrate_code_arrays(preset, rho_code=[], press_code=[], vel_code=[], b_code=[])
    assert empty["rho_cgs"].size == 0
    assert empty["temp_k"].size == 0
    assert empty["vel_kms"].size == 0
    assert empty["b_ug"].size == 0

    # Zero and negative velocity / magnetic field values are physically valid.
    ok = au.calibrate_code_arrays(
        preset,
        rho_code=[1.0, 2.0],
        vel_code=[[0.0, -1.0, 2.0], [1.0, 0.0, -0.5]],
        b_code=[0.0, -0.5],
    )
    assert math.isfinite(float(ok["vel_kms"][0, 1])) and float(ok["vel_kms"][0, 1]) < 0.0
    assert float(ok["b_ug"][0]) == 0.0 and float(ok["b_ug"][1]) < 0.0


def test_athena_units_catalog_and_sidecar_edge_cases(tmp_path: Path) -> None:
    au = _load("athena_units")

    # Malformed catalogs.
    for name, payload in (
        ("bad_consts.json", {"physical_constants_cgs": [], "presets": {"p": _base_cgs_preset()}}),
        (
            "wrong_const.json",
            {"physical_constants_cgs": {"pc_cm": 1.0}, "presets": {"p": _base_cgs_preset()}},
        ),
        ("empty_presets.json", {"presets": {}}),
        ("bad_warning.json", {"provenance_warning": 123, "presets": {"p": _base_cgs_preset()}}),
        ("blank_key.json", {"presets": {"   ": _base_cgs_preset()}}),
    ):
        p = tmp_path / name
        p.write_text(json.dumps(payload), encoding="utf-8")
        with pytest.raises(ValueError):
            au.load_athena_presets_catalog(p, allowed_root=tmp_path)

    # Whitespace-only preset name on catalog file.
    good_cat = tmp_path / "catalog.json"
    good_cat.write_text(json.dumps({"presets": {"p": _base_cgs_preset()}}), encoding="utf-8")
    with pytest.raises(ValueError, match="preset catalog"):
        au.load_athena_units_file(good_cat, preset="   ", allowed_root=tmp_path)

    # Invalid preset-reference sidecars and empty sidecar.
    for name, payload in (
        ("empty.json", {}),
        ("blank_ref.json", {"preset": "   "}),
        ("ref_with_scale.json", {"preset": "draine_warm_ionized_ism", "L_box_pc": 50.0}),
        ("ref_unknown.json", {"preset": "draine_warm_ionized_ism", "extra_key": 1}),
    ):
        p = tmp_path / name
        p.write_text(json.dumps(payload), encoding="utf-8")
        with pytest.raises(ValueError):
            au.load_athena_units_file(p, allowed_root=tmp_path)

    # preset_to_sidecar_dict validates required fields.
    with pytest.raises(ValueError):
        au.preset_to_sidecar_dict({})
    with pytest.raises(ValueError):
        au.preset_to_sidecar_dict({"cgs_scales": {}, "parameters": {}})
    good_cal = au.calibrate_cgs_preset(_base_cgs_preset())
    missing_mu = {**good_cal, "parameters": {}}
    with pytest.raises(ValueError, match="parameters.mu"):
        au.preset_to_sidecar_dict(missing_mu)
    missing_origin = {k: v for k, v in good_cal.items() if k != "calibration_origin"}
    with pytest.raises(ValueError, match="calibration_origin"):
        au.preset_to_sidecar_dict(missing_origin)


def test_athena_units_cli_empty_emit_and_error_exits(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    au = _load("athena_units")

    # Empty or whitespace --emit-sidecar must fail cleanly instead of printing to stdout.
    for bad_out in ("", "   "):
        rc = au.main(["--preset", "draine_warm_ionized_ism", "--emit-sidecar", bad_out])
        assert rc == 1
        captured = capsys.readouterr()
        assert captured.out == ""
        assert "ERROR:" in captured.err

    # --emit-sidecar without --preset fails.
    assert au.main(["--emit-sidecar", str(tmp_path / "out.json")]) == 1
    assert "requires --preset" in capsys.readouterr().err

    # Unknown preset fails.
    assert au.main(["--preset", "does_not_exist"]) == 1
    assert "Unknown Athena++ preset" in capsys.readouterr().err

    # Missing catalog file fails.
    assert au.main(["--presets-file", str(tmp_path / "missing.json")]) == 1
    assert "ERROR:" in capsys.readouterr().err

    # Valid --preset prints JSON sidecar to stdout with allow_nan=False.
    assert au.main(["--preset", "draine_warm_ionized_ism"]) == 0
    sidecar = json.loads(capsys.readouterr().out)
    assert sidecar["L_box_pc"] == 100.0
    assert sidecar["X_H"] == pytest.approx(0.7)

    # Escaping symlink rejected on --emit-sidecar.
    outside = tmp_path / "outside"
    inside = tmp_path / "inside"
    outside.mkdir()
    inside.mkdir()
    esc = inside / "esc.json"
    os.symlink(outside / "target.json", esc)
    assert au.main(["--preset", "draine_warm_ionized_ism", "--emit-sidecar", str(esc)]) == 1
    assert "ERROR:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# scripts/ci_gate.py
# ---------------------------------------------------------------------------


def test_ci_gate_evaluate_edge_cases() -> None:
    cg = _load("ci_gate")

    assert cg.evaluate({1: {"result": "success"}, "changes": {"result": "success"}}) == [  # type: ignore[dict-item]
        "needs: all job keys must be strings"
    ]
    assert cg.evaluate({}) == ["changes: missing or invalid job entry"]

    for bad_result in (None, "failure", "cancelled", "skipped", True, 123):
        errs = cg.evaluate({"changes": {"result": bad_result, "outputs": {}}})
        assert len(errs) == 1 and errs[0].startswith("changes: ")

    # Exact string equality with GitHub Actions `== 'true'`.
    needs_exact = {
        "changes": {"result": "success", "outputs": {"python": "TRUE", "rust": True}},
        "python": {"result": "skipped"},
        "rust": {"result": "skipped"},
    }
    assert cg.evaluate(needs_exact) == []

    # Non-success/non-skipped job states fail even when path filter did not select them.
    needs_bad_state = {
        "changes": {"result": "success", "outputs": {"python": "false"}},
        "python": {"result": "neutral"},
        "rust": {"result": None},
        "custom-job": {"result": "cancelled"},
    }
    assert cg.evaluate(needs_bad_state) == [
        "custom-job: cancelled",
        "python: neutral",
        "rust: None",
    ]

    # Full flag requires every job in JOB_FLAGS to run.
    needs_full_skip = {
        "changes": {"result": "success", "outputs": {"full": "true"}},
        "dataset-conformance": {"result": "skipped"},
    }
    assert cg.evaluate(needs_full_skip) == [
        "dataset-conformance: skipped but its paths changed, so it had to run"
    ]


@pytest.mark.parametrize(
    "bad_env",
    [
        "",
        "   ",
        "{not-json",
        '{"changes": {"result": "success", "outputs": {"x": NaN}}}',
        '{"changes": {"result": "success", "outputs": {"x": Infinity}}}',
        '{"changes": {"result": "success", "outputs": {"x": -Infinity}}}',
        "[" * 1200 + "]" * 1200,
        "null",
        "123",
        '"str"',
        "[]",
    ],
)
def test_ci_gate_main_rejects_invalid_env_json(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    bad_env: str,
) -> None:
    cg = _load("ci_gate")
    monkeypatch.setenv("NEEDS_JSON", bad_env)
    assert cg.main() == 1
    assert "FAIL: CI gate failed:" in capsys.readouterr().err


def test_ci_gate_main_handles_non_dict_outputs_cleanly(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    cg = _load("ci_gate")
    monkeypatch.setenv(
        "NEEDS_JSON",
        json.dumps({"changes": {"result": "success", "outputs": ["bad"]}, "python": {"result": "success"}}),
    )
    assert cg.main() == 1
    captured = capsys.readouterr()
    assert "path flags: {}" in captured.out
    assert "changes.outputs: expected a JSON object" in captured.err


# ---------------------------------------------------------------------------
# scripts/compare_cloudy_c23_fg20_tables.py
# ---------------------------------------------------------------------------


def test_compare_cloudy_path_and_metadata_edge_cases(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cc = _load("compare_cloudy_c23_fg20_tables")

    for bad_path in ("", "   ", b"dir", "bad\x00dir"):
        with pytest.raises(ValueError):
            cc.load(bad_path)

    base = _write_c23_dir(tmp_path / "base", np.full((1, 4), 10, np.uint8), np.full((1, 4), 20, np.uint8))
    for bad_json_arg in ("", "   ", "bad\x00.json"):
        assert cc.main([str(base), str(base), "--json", bad_json_arg]) == 1
        captured = capsys.readouterr()
        assert captured.out == ""
        assert "ERROR:" in captured.err

    # Directory in place of metadata file.
    meta_is_dir = tmp_path / "meta_is_dir"
    (meta_is_dir / "cloudy_ions_c23_fg20_meta.json").mkdir(parents=True)
    assert cc.main([str(base), str(meta_is_dir)]) == 1
    assert "ERROR:" in capsys.readouterr().err

    # Non-finite JSON constants and deeply nested JSON.
    for name, raw in (
        ("nan_meta", '{"shape": [1, NaN], "ions": ["A"], "extra": {"shape": [1, 1], "ions": ["B"]}}'),
        ("inf_meta", '{"shape": [1, Infinity], "ions": ["A"], "extra": {"shape": [1, 1], "ions": ["B"]}}'),
        ("deep_meta", "[" * 1200 + "]" * 1200),
        ("no_extra", '{"shape": [1, 4], "ions": ["A"]}'),
        ("bad_extra", '{"shape": [1, 4], "ions": ["A"], "extra": []}'),
    ):
        d = tmp_path / name
        d.mkdir()
        (d / "cloudy_ions_c23_fg20_meta.json").write_text(raw, encoding="utf-8")
        assert cc.main([str(base), str(d)]) == 1
        assert "ERROR:" in capsys.readouterr().err


def test_compare_cloudy_read_table_overflow_and_size_checks(tmp_path: Path) -> None:
    cc = _load("compare_cloudy_c23_fg20_tables")
    bin_path = tmp_path / "cloudy_ions_16_c23_fg20.bin"
    bin_path.write_bytes(b"\x01\x02\x03\x04")

    # Shape product exceeding int64 must fail before calling np.fromfile (no wraparound).
    with mock.patch.object(cc.np, "fromfile") as m_fromfile:
        with pytest.raises(ValueError, match="Binary size mismatch"):
            cc._read_table(bin_path, [1, 10**18, 10**18], ["A"])
    m_fromfile.assert_not_called()

    # Mismatched file size is rejected before allocating/reading via np.fromfile.
    with mock.patch.object(cc.np, "fromfile") as m_fromfile:
        with pytest.raises(ValueError, match="Binary size mismatch"):
            cc._read_table(bin_path, [1, 8], ["A"])
    m_fromfile.assert_not_called()

    # Short read after stat still raises ValueError.
    with mock.patch.object(cc.np, "fromfile", return_value=np.array([1, 2], dtype=np.uint8)):
        with pytest.raises(ValueError, match="Binary size mismatch"):
            cc._read_table(bin_path, [1, 4], ["A"])

    # Invalid shapes, ion lists, missing binary, and directory binary.
    for shape, ions in (
        ([], []),
        ((1, 4), ["A"]),
        ([True, 4], ["A"]),
        ([1, -1], ["A"]),
        ([1, 4], "A"),
        ([1, 4], [123]),
        ([2, 2], ["A"]),
    ):
        with pytest.raises(ValueError):
            cc._read_table(bin_path, shape, ions)

    with pytest.raises(FileNotFoundError):
        cc._read_table(tmp_path / "missing.bin", [1, 4], ["A"])
    with pytest.raises(ValueError, match="regular file"):
        cc._read_table(tmp_path, [1, 4], ["A"])


def test_compare_cloudy_1d_tables_incompatible_concat_thresholds_and_json_errors(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    cc = _load("compare_cloudy_c23_fg20_tables")

    # Incompatible trailing shapes between main and extra tables fail cleanly.
    bad_concat = _write_c23_dir(
        tmp_path / "bad_concat",
        np.full((1, 4), 10, np.uint8),
        np.full((1, 6), 10, np.uint8),
    )
    assert cc.main([str(bad_concat), str(bad_concat)]) == 1
    assert "ERROR:" in capsys.readouterr().err

    # 1-D tables (0-D per-ion slice) work cleanly via np.atleast_1d.
    old_1d = _write_c23_dir(tmp_path / "old_1d", np.array([10], np.uint8), np.array([20], np.uint8))
    new_1d = _write_c23_dir(tmp_path / "new_1d", np.array([10], np.uint8), np.array([25], np.uint8))
    assert cc.main([str(old_1d), str(new_1d)]) == 0
    out_1d = capsys.readouterr().out
    assert "NOT CLEAN" in out_1d

    # Exact threshold boundary: 1 / 1000 = 1e-3 is clean; 2 / 1000 = 2e-3 is not clean.
    base = np.full((1, 1000), 100, np.uint8)
    extra = np.full((1, 1000), 50, np.uint8)
    one_diff = base.copy()
    one_diff[0, 0] = 110
    two_diff = base.copy()
    two_diff[0, :2] = 110

    d_old = _write_c23_dir(tmp_path / "t_old", base, extra)
    d_one = _write_c23_dir(tmp_path / "t_one", one_diff, extra)
    d_two = _write_c23_dir(tmp_path / "t_two", two_diff, extra)

    out_json = tmp_path / "ok.json"
    assert cc.main([str(d_old), str(d_one), "--json", str(out_json)]) == 0
    assert "VERDICT: CLEAN" in capsys.readouterr().out
    assert json.loads(out_json.read_text(encoding="utf-8"))["clean"] is True

    assert cc.main([str(d_old), str(d_two)]) == 0
    assert "VERDICT: NOT CLEAN" in capsys.readouterr().out

    # --json write errors return exit code 1 with ERROR on stderr.
    assert cc.main([str(d_old), str(d_one), "--json", str(tmp_path / "no_such_dir" / "out.json")]) == 1
    assert "ERROR:" in capsys.readouterr().err
    assert cc.main([str(d_old), str(d_one), "--json", str(tmp_path)]) == 1
    assert "ERROR:" in capsys.readouterr().err

    # CLI check under python -O with empty OLD_DIR returns 1 instead of reading cwd.
    proc = subprocess.run(
        [sys.executable, "-O", str(SCRIPTS_DIR / "compare_cloudy_c23_fg20_tables.py"), "", str(d_old)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 1
    assert "ERROR:" in proc.stderr
