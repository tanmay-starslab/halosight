"""Pytest suite for scripts/yt_workbench_worker.py (Phase B1).

Covers:
  - Strict AST injection rejection (zero eval/exec)
  - Path confinement (traversal, NUL, leading dash, symlink escape)
  - Status probe & supported frontends catalog
  - Real yt + unyt execution across all container types, cut_region, boolean ops,
    unyt-validated derived fields, dimensional mismatch rejection, all 6 plot/product
    modes, FRB numeric readout, and reproducible PEP 8 script + notebook export.
"""

from __future__ import annotations

import ast
import base64
import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import yt_workbench_worker as yw  # noqa: E402

HAS_YT = (
    importlib.util.find_spec("yt") is not None
    and importlib.util.find_spec("unyt") is not None
    and importlib.util.find_spec("numpy") is not None
    and importlib.util.find_spec("matplotlib") is not None
)


# ---------------------------------------------------------------------------
# Security: AST Injection Rejection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "malicious_formula",
    [
        "__import__('os').system('id')",
        "open('/etc/passwd').read()",
        "getattr(rho, '__class__')",
        "(lambda x: x)(rho)",
        "[x for x in range(10)]",
        "eval('1+1')",
        "exec('import os')",
        "rho.__class__.__mro__",
        "rho[0]",
        "print(rho)",
        "unknown_var * 2",
        "'string_literal'",
    ],
)
def test_ast_whitelist_rejects_injection(malicious_formula: str) -> None:
    with pytest.raises(yw.WorkerError) as exc_info:
        yw.validate_derived_field_ast(malicious_formula, ["rho", "T"])
    assert exc_info.value.code == "INVALID_FIELD"


def test_ast_whitelist_accepts_safe_physics_formulas() -> None:
    for formula in [
        "(rho / (0.6 * m_p)) * T",
        "(k_B * T) / ((rho / (1.16 * m_p)) ** (2 / 3))",
        "sqrt((5 / 3) * k_B * T / (0.6 * m_p))",
        "log10(maximum(abs(rho), 1e-30))",
    ]:
        tree = yw.validate_derived_field_ast(formula, ["rho", "T"])
        assert isinstance(tree, ast.Expression)


# ---------------------------------------------------------------------------
# Security: Path Confinement & Symlink Escape Rejection
# ---------------------------------------------------------------------------


def test_path_confinement_blocks_traversal_and_escape(tmp_path: Path) -> None:
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    ok_file = allowed / "snap.hdf5"
    ok_file.write_bytes(b"data")
    secret = outside / "secret.hdf5"
    secret.write_bytes(b"secret")
    escape_link = allowed / "escape_link.hdf5"
    escape_link.symlink_to(secret)

    # Valid path inside allowed root succeeds
    resolved = yw.validate_confined_path(str(ok_file), [str(allowed)])
    assert resolved == ok_file.resolve()

    # Traversal rejected
    with pytest.raises(yw.WorkerError) as e1:
        yw.validate_confined_path(str(allowed / "../outside/secret.hdf5"), [str(allowed)])
    assert e1.value.code == "INVALID_PATH"

    # NUL byte rejected
    with pytest.raises(yw.WorkerError) as e2:
        yw.validate_confined_path("snap\x00.hdf5", [str(allowed)])
    assert e2.value.code == "INVALID_PATH"

    # Leading dash rejected
    with pytest.raises(yw.WorkerError) as e3:
        yw.validate_confined_path("-rf", [str(allowed)])
    assert e3.value.code == "INVALID_PATH"

    # Out-of-root file rejected
    with pytest.raises(yw.WorkerError) as e4:
        yw.validate_confined_path(str(secret), [str(allowed)])
    assert e4.value.code == "PATH_CONFINEMENT"

    # Symlink escaping allowed root rejected
    with pytest.raises(yw.WorkerError) as e5:
        yw.validate_confined_path(str(escape_link), [str(allowed)])
    assert e5.value.code == "PATH_CONFINEMENT"


# ---------------------------------------------------------------------------
# Worker Status Probe
# ---------------------------------------------------------------------------


def test_worker_status_reports_frontends() -> None:
    worker = yw.YtWorkbenchWorker()
    resp = worker.handle_request({"id": "s1", "op": "status", "params": {}})
    assert resp["ok"] is True
    res = resp["result"]
    codes = {f["code"] for f in res["supported_frontends"]}
    for expected in ("Enzo", "AREPO", "Gizmo", "RAMSES", "FLASH", "Athena++", "Gadget", "Nyx"):
        assert expected in codes
    assert res["install_command"] == "pip install yt unyt"


# ---------------------------------------------------------------------------
# Real yt + unyt Execution Tests (Synthetic Uniform Grid + Particles)
# ---------------------------------------------------------------------------


@pytest.fixture()
def synthetic_yt_worker() -> yw.YtWorkbenchWorker:
    if not HAS_YT:
        pytest.skip("yt/unyt/matplotlib not installed in test environment")
    import numpy as np
    import yt

    yt.set_log_level(40)
    rng = np.random.default_rng(42)
    n = 16
    x = np.linspace(-1.0, 1.0, n)
    xx, yy, zz = np.meshgrid(x, x, x, indexing="ij")
    r2 = xx**2 + yy**2 + zz**2
    density = 1e-26 * np.exp(-2.0 * r2) + 1e-28
    temperature = 1e4 + 5e5 * np.exp(-1.5 * r2)
    n_part = 64
    data = {
        ("gas", "density"): (density, "g/cm**3"),
        ("gas", "temperature"): (temperature, "K"),
        ("io", "particle_position_x"): (rng.uniform(0.1, 0.9, n_part), "code_length"),
        ("io", "particle_position_y"): (rng.uniform(0.1, 0.9, n_part), "code_length"),
        ("io", "particle_position_z"): (rng.uniform(0.1, 0.9, n_part), "code_length"),
        ("io", "particle_mass"): (np.full(n_part, 1e6), "Msun"),
    }
    ds = yt.load_uniform_grid(data, (n, n, n), length_unit="Mpc", bbox=np.array([[0.0, 1.0]] * 3))
    worker = yw.YtWorkbenchWorker()
    worker.register_dataset_instance("syn-ds-1", ds, "synthetic_cgm_box")
    return worker


@pytest.mark.skipif(not HAS_YT, reason="yt/unyt not installed")
@pytest.mark.parametrize(
    "mode,extra_plot",
    [
        ("slice", {"field": ["gas", "density"], "axis": "z", "resolution": 64}),
        ("projection", {"field": ["gas", "density"], "axis": "z", "method": "mip", "resolution": 64}),
        ("profile_1d", {"field": ["gas", "temperature"], "x_field": ["gas", "density"], "n_bins": 16}),
        ("phase_2d", {"x_field": ["gas", "density"], "y_field": ["gas", "temperature"], "z_field": ["gas", "mass"], "n_bins": 16}),
        ("particle", {"field": ["gas", "density"], "ptype": "io", "n_bins": 16}),
        ("volume_stats", {"field": ["gas", "temperature"], "n_bins": 16}),
    ],
)
def test_real_yt_all_six_plot_modes(
    synthetic_yt_worker: yw.YtWorkbenchWorker, mode: str, extra_plot: dict
) -> None:
    plot = {"mode": mode, **extra_plot}
    resp = synthetic_yt_worker.handle_request(
        {
            "id": f"plot-{mode}",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": plot,
            },
        }
    )
    assert resp["ok"] is True, f"Mode {mode} failed: {resp}"
    res = resp["result"]
    assert res["mode"] == mode
    assert res["png_base64"] is not None
    raw_png = base64.b64decode(res["png_base64"])
    assert raw_png[:8] == b"\x89PNG\r\n\x1a\n"

    # Reproducible Python script must parse cleanly as valid Python
    ast.parse(res["python_script"])
    assert "import yt" in res["python_script"]
    assert res["notebook_json"]["nbformat"] == 4

    if mode in ("slice", "projection", "phase_2d", "particle"):
        assert res["frb"] is not None
        assert res["frb"]["width"] > 0
        assert res["frb"]["height"] > 0
        ab = res["frb"].get("axes_bounds")
        assert isinstance(ab, dict)
        assert 0.0 <= ab["left"] < ab["right"] <= 1.0
        assert 0.0 <= ab["top"] < ab["bottom"] <= 1.0
    elif mode == "profile_1d":
        assert res["profile_1d"] is not None
        assert len(res["profile_1d"]["x_centers"]) > 0
    elif mode == "volume_stats":
        assert res["volume_stats"] is not None
        assert res["volume_stats"]["cell_count"] == 16**3


@pytest.mark.skipif(not HAS_YT, reason="yt/unyt not installed")
def test_real_yt_containers_cut_region_boolean_and_derived_fields(
    synthetic_yt_worker: yw.YtWorkbenchWorker,
) -> None:
    # 1. Valid unyt-checked derived field + cut_region + boolean AND
    resp = synthetic_yt_worker.handle_request(
        {
            "id": "df-cut-bool",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {
                    "kind": "boolean",
                    "op": "AND",
                    "children": [
                        {"kind": "sphere", "center": "c", "radius": 0.45, "radius_units": "code_length"},
                        {
                            "kind": "cut_region",
                            "source": {"kind": "all_data"},
                            "combinator": "and",
                            "conditions": [
                                {"field": ["gas", "temperature"], "op": ">", "value": 5e4, "units": "K"}
                            ],
                        },
                    ],
                },
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "thermal_pressure_over_kb",
                        "formula": "(rho / (0.6 * m_p)) * T",
                        "units": "K/cm**3",
                        "aliases": {
                            "rho": ["gas", "density"],
                            "T": ["gas", "temperature"],
                        },
                        "sampling_type": "local",
                    }
                ],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "thermal_pressure_over_kb"],
                    "n_bins": 16,
                },
            },
        }
    )
    assert resp["ok"] is True, f"Derived field + boolean failed: {resp}"
    res = resp["result"]
    assert res["volume_stats"]["cell_count"] > 0
    assert res["volume_stats"]["field_mean"] > 0.0
    assert "@yt.derived_field" in res["python_script"]
    ast.parse(res["python_script"])

    # 2. Dimensional mismatch returns structured UNIT_ERROR
    bad_unit_resp = synthetic_yt_worker.handle_request(
        {
            "id": "bad-unit",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "bad_dim",
                        "formula": "rho + T",
                        "units": "km/s",
                        "aliases": {
                            "rho": ["gas", "density"],
                            "T": ["gas", "temperature"],
                        },
                    }
                ],
                "plot": {"mode": "volume_stats", "field": ["gas", "density"]},
            },
        }
    )
    assert bad_unit_resp["ok"] is False
    assert bad_unit_resp["error"]["code"] == "UNIT_ERROR"


@pytest.mark.skipif(not HAS_YT, reason="yt/unyt not installed")
def test_ortho_ray_applies_units_and_preserves_export_path_and_executable_derived_fields(
    synthetic_yt_worker: yw.YtWorkbenchWorker,
) -> None:
    # Register a dataset with distinct display label vs canonical export path
    ds, _, _ = synthetic_yt_worker._datasets["syn-ds-1"]
    canonical_path = "/data/simulations/run42/DD0010/DD0010"
    synthetic_yt_worker.register_dataset_instance(
        "syn-ds-path", ds, "DD0010", export_path=canonical_path
    )

    # 1. ortho_ray with kpc units (500 kpc == 0.5 Mpc on a 1 Mpc box)
    resp_kpc = synthetic_yt_worker.handle_request(
        {
            "id": "ortho-kpc",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-path",
                "container": {
                    "kind": "ortho_ray",
                    "axis": "x",
                    "coords": [500.0, 500.0],
                    "units": "kpc",
                },
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "sound_speed_test",
                        "formula": "sqrt((5 / 3) * k_B * T / (0.6 * m_p))",
                        "units": "km/s",
                        "aliases": {"T": ["gas", "temperature"]},
                        "sampling_type": "local",
                    },
                    {
                        "ftype": "gas",
                        "name": "unity_scalar_test",
                        "formula": "1.0",
                        "units": "dimensionless",
                        "aliases": {},
                        "sampling_type": "local",
                    },
                ],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "sound_speed_test"],
                    "n_bins": 16,
                },
            },
        }
    )
    assert resp_kpc["ok"] is True, f"ortho_ray kpc failed: {resp_kpc}"
    res_kpc = resp_kpc["result"]

    # Compare against code_length [0.5, 0.5] — must yield identical cell count & mean
    resp_code = synthetic_yt_worker.handle_request(
        {
            "id": "ortho-code",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-path",
                "container": {
                    "kind": "ortho_ray",
                    "axis": "x",
                    "coords": [0.5, 0.5],
                    "units": "code_length",
                },
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "sound_speed_test",
                        "formula": "sqrt((5 / 3) * k_B * T / (0.6 * m_p))",
                        "units": "km/s",
                        "aliases": {"T": ["gas", "temperature"]},
                        "sampling_type": "local",
                    },
                ],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "sound_speed_test"],
                    "n_bins": 16,
                },
            },
        }
    )
    assert resp_code["ok"] is True
    assert res_kpc["volume_stats"]["cell_count"] == resp_code["result"]["volume_stats"]["cell_count"]
    assert res_kpc["volume_stats"]["field_mean"] == pytest.approx(
        resp_code["result"]["volume_stats"]["field_mean"], rel=1e-6
    )

    # 2. Exported script preserves full canonical path and units for ortho_ray
    script = res_kpc["python_script"]
    assert f"yt.load({canonical_path!r})" in script
    assert "ds.ortho_ray('x', ds.arr([500.0, 500.0], 'kpc'))" in script

    # 3. Exported derived field functions execute without NameError or AttributeError
    import numpy as np
    import unyt

    mod_ast = ast.parse(script)
    func_defs = [node for node in mod_ast.body if isinstance(node, ast.FunctionDef)]
    assert len(func_defs) == 2
    ns: dict = {"np": np, "unyt": unyt}
    for fn_node in func_defs:
        fn_node.decorator_list = []
        exec(compile(ast.Module(body=[fn_node], type_ignores=[]), "<export>", "exec"), ns)

    ad = ds.all_data()
    cs_out = ns["_sound_speed_test"](("gas", "sound_speed_test"), ad)
    assert str(cs_out.units) == "km/s"
    assert float(cs_out.mean().v) > 0.0

    unity_out = ns["_unity_scalar_test"](("gas", "unity_scalar_test"), ad)
    assert float(unity_out.v) == pytest.approx(1.0)


# ---------------------------------------------------------------------------
# Wave-74D Phase B1 Hardening Regression Tests
# ---------------------------------------------------------------------------


def test_b1_sec_01_bounded_exponentiation_prevents_dos() -> None:
    tree_nested = yw.validate_derived_field_ast("9**9**9", [])
    with pytest.raises(yw.WorkerError) as exc1:
        yw.evaluate_ast_safe(tree_nested, {}, {})
    assert exc1.value.code == "INVALID_FIELD"

    tree_large = yw.validate_derived_field_ast("2**1000", [])
    with pytest.raises(yw.WorkerError) as exc2:
        yw.evaluate_ast_safe(tree_large, {}, {})
    assert exc2.value.code == "INVALID_FIELD"

    # Safe small exponents still work
    tree_ok = yw.validate_derived_field_ast("2**10", [])
    assert yw.evaluate_ast_safe(tree_ok, {}, {}) == pytest.approx(1024.0)


def test_b1_confinement_02_empty_or_unresolvable_allowed_roots_fails_closed(tmp_path: Path) -> None:
    f = tmp_path / "snap.hdf5"
    f.write_bytes(b"data")

    with pytest.raises(yw.WorkerError) as exc1:
        yw.validate_confined_path(str(f), [])
    assert exc1.value.code == "PATH_CONFINEMENT"

    with pytest.raises(yw.WorkerError) as exc2:
        yw.validate_confined_path(str(f), [str(tmp_path / "does_not_exist")])
    assert exc2.value.code == "PATH_CONFINEMENT"


def test_b1_phys_03_sanitizes_derived_field_function_identifier() -> None:
    script, _ = yw.generate_reproducible_script(
        "snap.hdf5",
        {"kind": "all_data"},
        [
            {
                "ftype": "gas",
                "name": "my-field.v2 test",
                "formula": "rho / rho_0",
                "units": "dimensionless",
                "aliases": {"rho": ["gas", "density"]},
                "sampling_type": "local",
            }
        ],
        {"mode": "slice", "field": ["gas", "my-field.v2 test"], "axis": "z"},
    )
    ast.parse(script)
    assert "def _my_field_v2_test(field, data):" in script
    assert "name=('gas', 'my-field.v2 test')" in script


@pytest.mark.skipif(not HAS_YT, reason="yt/unyt not installed")
def test_b1_phys_01_02_04_05_06_hardening(synthetic_yt_worker: yw.YtWorkbenchWorker) -> None:
    # B1-PHYS-01: slice & projection with center='max' and center='min'
    for mode in ("slice", "projection"):
        for center in ("max", "min"):
            resp = synthetic_yt_worker.handle_request(
                {
                    "id": f"center-{mode}-{center}",
                    "op": "execute",
                    "params": {
                        "dataset_id": "syn-ds-1",
                        "container": {"kind": "all_data"},
                        "derived_fields": [],
                        "plot": {
                            "mode": mode,
                            "field": ["gas", "density"],
                            "axis": "x",
                            "center": center,
                            "resolution": 64,
                        },
                    },
                }
            )
            assert resp["ok"] is True, f"{mode} center={center} failed: {resp}"

    # B1-PHYS-02: Log Density Contrast preset with rho_0 passes unyt dimensional validation
    dc_resp = synthetic_yt_worker.handle_request(
        {
            "id": "density-contrast",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "density_contrast",
                        "formula": "log10(maximum(rho / rho_0, 1e-12))",
                        "units": "dimensionless",
                        "aliases": {"rho": ["gas", "density"]},
                        "sampling_type": "local",
                    }
                ],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "density_contrast"],
                    "n_bins": 16,
                },
            },
        }
    )
    assert dc_resp["ok"] is True, f"density_contrast failed: {dc_resp}"

    # B1-PHYS-05: removing derived field cleans it up from cached dataset
    removed_resp = synthetic_yt_worker.handle_request(
        {
            "id": "density-contrast-removed",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "density_contrast"],
                    "n_bins": 16,
                },
            },
        }
    )
    assert removed_resp["ok"] is False
    assert removed_resp["error"]["code"] == "INVALID_FIELD"

    # B1-PHYS-04: particle mode respects axis='x' (y, z)
    part_resp = synthetic_yt_worker.handle_request(
        {
            "id": "particle-x",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "particle",
                    "field": ["gas", "density"],
                    "axis": "x",
                    "ptype": "io",
                    "n_bins": 16,
                },
            },
        }
    )
    assert part_resp["ok"] is True
    assert part_resp["result"]["frb"]["x_label"] == "particle_position_y"
    assert part_resp["result"]["frb"]["y_label"] == "particle_position_z"
    assert "particle_position_y" in part_resp["result"]["python_script"]
    assert "particle_position_z" in part_resp["result"]["python_script"]

    # B1-PHYS-06: 2D phase FRB labels reflect log10 when x_log/y_log enabled
    phase_resp = synthetic_yt_worker.handle_request(
        {
            "id": "phase-log",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "phase_2d",
                    "x_field": ["gas", "density"],
                    "y_field": ["gas", "temperature"],
                    "z_field": ["gas", "mass"],
                    "x_log": True,
                    "y_log": True,
                    "n_bins": 16,
                },
            },
        }
    )
    assert phase_resp["ok"] is True
    assert phase_resp["result"]["frb"]["x_label"] == "log10(density)"
    assert phase_resp["result"]["frb"]["y_label"] == "log10(temperature)"


@pytest.mark.skipif(not HAS_YT, reason="yt/unyt not installed")
def test_r30_derived_field_safety_center_units_nan_particles_annotations_and_container_kind(
    synthetic_yt_worker: yw.YtWorkbenchWorker,
    tmp_path: Path,
) -> None:
    # 1. Built-in yt derived field and on-disk field overrides must be rejected without deleting
    #    the underlying field on subsequent requests.
    for target_name in ("mass", "density"):
        resp = synthetic_yt_worker.handle_request(
            {
                "id": f"collide-{target_name}",
                "op": "execute",
                "params": {
                    "dataset_id": "syn-ds-1",
                    "container": {"kind": "all_data"},
                    "derived_fields": [
                        {
                            "ftype": "gas",
                            "name": target_name,
                            "formula": "rho * 2.0",
                            "units": "g/cm**3" if target_name == "density" else "Msun",
                            "aliases": {"rho": ["gas", "density"]},
                            "sampling_type": "local",
                        }
                    ],
                    "plot": {"mode": "volume_stats", "field": ["gas", "mass"], "n_bins": 16},
                },
            }
        )
        assert resp["ok"] is False
        assert resp["error"]["code"] == "INVALID_FIELD"

    # Built-in ("gas", "mass") must still exist after the failed collision above
    after_resp = synthetic_yt_worker.handle_request(
        {
            "id": "mass-intact",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {"mode": "volume_stats", "field": ["gas", "mass"], "n_bins": 16},
            },
        }
    )
    assert after_resp["ok"] is True, after_resp

    # 2. Self-referential alias must return INVALID_FIELD (not RecursionError)
    self_alias_resp = synthetic_yt_worker.handle_request(
        {
            "id": "self-alias",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [
                    {
                        "ftype": "gas",
                        "name": "self_ref_test",
                        "formula": "x * 2.0",
                        "units": "g/cm**3",
                        "aliases": {"x": ["gas", "self_ref_test"]},
                        "sampling_type": "local",
                    }
                ],
                "plot": {"mode": "volume_stats", "field": ["gas", "density"], "n_bins": 16},
            },
        }
    )
    assert self_alias_resp["ok"] is False
    assert self_alias_resp["error"]["code"] == "INVALID_FIELD"

    # 3. Missing container "kind" must return INVALID_CONTAINER (not silently default to all_data)
    bad_cont_resp = synthetic_yt_worker.handle_request(
        {
            "id": "missing-kind",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"type": "all_data"},
                "derived_fields": [],
                "plot": {"mode": "volume_stats", "field": ["gas", "density"], "n_bins": 16},
            },
        }
    )
    assert bad_cont_resp["ok"] is False
    assert bad_cont_resp["error"]["code"] == "INVALID_CONTAINER"

    # 4. generate_reproducible_script preserves center_units on sphere & disk
    for kind in ("sphere", "disk"):
        cont = {
            "kind": kind,
            "center": [500.0, 500.0, 500.0],
            "center_units": "kpc",
            "radius": 200.0,
            "radius_units": "kpc",
            "normal": [0.0, 0.0, 1.0],
            "height": 50.0,
            "height_units": "kpc",
        }
        script, _ = yw.generate_reproducible_script(
            "/data/DD0010/DD0010",
            cont,
            [],
            {"mode": "slice", "field": ["gas", "density"], "axis": "z"},
        )
        assert "ds.arr([500.0, 500.0, 500.0], 'kpc')" in script

    # 5. Annotations are validated, rendered on slice, and exported to python_script
    ann_resp = synthetic_yt_worker.handle_request(
        {
            "id": "slice-ann",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "slice",
                    "field": ["gas", "density"],
                    "axis": "z",
                    "resolution": 64,
                    "annotations": ["timestamp", "scale", "grids"],
                },
            },
        }
    )
    assert ann_resp["ok"] is True, ann_resp
    assert ann_resp["result"]["annotations"] == ["timestamp", "scale", "grids"]
    assert "p.annotate_timestamp()" in ann_resp["result"]["python_script"]
    assert "p.annotate_scale()" in ann_resp["result"]["python_script"]
    assert "p.annotate_grids()" in ann_resp["result"]["python_script"]

    bad_ann_resp = synthetic_yt_worker.handle_request(
        {
            "id": "vol-ann",
            "op": "execute",
            "params": {
                "dataset_id": "syn-ds-1",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "density"],
                    "annotations": ["timestamp"],
                },
            },
        }
    )
    assert bad_ann_resp["ok"] is False
    assert bad_ann_resp["error"]["code"] == "PLOT_ERROR"

    # 6. Particle mode sanitizes NaN/Inf particle coordinates instead of crashing in np.histogram2d
    import numpy as np
    import yt

    n = 8
    px = np.linspace(100.0, 900.0, 16)
    py = np.linspace(100.0, 900.0, 16)
    pz = np.linspace(100.0, 900.0, 16)
    px[0] = np.nan
    py[1] = np.inf
    ds_nan_p = yt.load_uniform_grid(
        {
            "density": (np.full((n, n, n), 1e-26), "g/cm**3"),
            ("io", "particle_position_x"): (px, "kpc"),
            ("io", "particle_position_y"): (py, "kpc"),
            ("io", "particle_position_z"): (pz, "kpc"),
            ("io", "particle_mass"): (np.full(16, 1e6), "Msun"),
        },
        (n, n, n),
        length_unit="kpc",
        bbox=np.array([[0.0, 1000.0]] * 3),
    )
    synthetic_yt_worker.register_dataset_instance("syn-nan-p", ds_nan_p, "syn_nan_p")
    nan_p_resp = synthetic_yt_worker.handle_request(
        {
            "id": "nan-particles",
            "op": "execute",
            "params": {
                "dataset_id": "syn-nan-p",
                "container": {"kind": "all_data"},
                "derived_fields": [],
                "plot": {
                    "mode": "particle",
                    "field": ["gas", "density"],
                    "axis": "z",
                    "ptype": "io",
                    "n_bins": 16,
                },
            },
        }
    )
    assert nan_p_resp["ok"] is True, nan_p_resp
    assert nan_p_resp["result"]["png_base64"]

    # 7. _dataset_key reflects child file changes inside directory-based datasets
    ds_dir = tmp_path / "plt00000"
    ds_dir.mkdir()
    hdr = ds_dir / "Header"
    hdr.write_text("v1\n", encoding="utf-8")
    key1 = synthetic_yt_worker._dataset_key(ds_dir)
    hdr.write_text("v2-changed\n", encoding="utf-8")
    key2 = synthetic_yt_worker._dataset_key(ds_dir)
    assert key1 != key2


def test_worker_imports_and_reports_rss_without_unix_resource_module(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Windows lacks Unix `resource`; yt_workbench_worker must still start and answer status."""
    monkeypatch.setitem(sys.modules, "resource", None)
    reloaded = importlib.util.spec_from_file_location(
        "yt_workbench_worker_no_resource",
        SCRIPTS_DIR / "yt_workbench_worker.py",
    )
    assert reloaded is not None and reloaded.loader is not None
    mod = importlib.util.module_from_spec(reloaded)
    reloaded.loader.exec_module(mod)
    assert mod.resource is None
    assert mod._get_rss_mb() >= 0.0
    worker = mod.YtWorkbenchWorker()
    status = worker.handle_request({"id": "1", "op": "status"})
    assert status["ok"] is True
    assert "rss_mb" in status["result"] and isinstance(status["result"]["rss_mb"], float)
