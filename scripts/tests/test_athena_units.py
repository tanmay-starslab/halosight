"""Unit tests for literature-cited `data/athena_units.json` presets and `scripts/athena_units.py`."""

from __future__ import annotations

import importlib
import importlib.util
import json
import math
import os
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
ROOT = SCRIPTS.parent
for _p in (str(SCRIPTS), str(HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

au = importlib.import_module("athena_units")
bridge = importlib.import_module("hdf5_mmap_bridge")

try:
    if importlib.util.find_spec("h5py") is None:
        raise ImportError("h5py not installed")
    yt = importlib.import_module("yt")
    write_athdf = importlib.import_module("athdf_fixture").write_athdf
    _unyt_consts = importlib.import_module("unyt.physical_constants")
    yt_kb = _unyt_consts.kb
    yt_mh = _unyt_consts.mh
except ImportError:  # pragma: no cover - optional yt test coverage
    yt = None
    write_athdf = None
    yt_kb = yt_mh = None


EXPECTED_PRESETS = {
    "tigress_solar_neighborhood",
    "draine_warm_ionized_ism",
    "molecular_cloud_gmc",
    "cats_trml_fielding2020_ism",
}


def test_preset_catalog_schema_honesty_and_citations() -> None:
    assert au.DEFAULT_PRESETS_PATH.is_file()
    catalog = au.load_athena_presets_catalog()
    assert catalog["schema"] == "halosight.athena_units_presets/1"
    warning = catalog["provenance_warning"].lower()
    assert "user-supplied" in warning
    assert "not intrinsic" in warning
    assert set(catalog["presets"]) == EXPECTED_PRESETS

    all_dois_and_notes = []
    for name, preset in catalog["presets"].items():
        origin = preset["calibration_origin"].lower()
        assert "user-supplied" in origin, name
        assert "not intrinsic" in origin, name
        assert isinstance(preset["citations"], list) and len(preset["citations"]) >= 1, name
        for cite in preset["citations"]:
            assert cite.get("short") and cite.get("title") and cite.get("authors") and cite.get("year")
            all_dois_and_notes.append(json.dumps(cite))

    joined = "\n".join(all_dois_and_notes)
    assert "10.3847/1538-4357/aa8599" in joined  # Kim & Ostriker (2017) TIGRESS
    assert "Draine" in joined  # Draine (2011)


def test_all_presets_satisfy_physical_positivity_and_cgs_identities() -> None:
    catalog = au.load_athena_presets_catalog()
    for name, preset in catalog["presets"].items():
        scales = preset["cgs_scales"]
        for key in (
            "L_box_pc",
            "code_box_length",
            "length_unit_cm",
            "mass_unit_g",
            "time_unit_s",
            "rho_unit",
            "vel_unit",
            "press_unit_cgs",
            "b_unit_gauss",
            "b_unit_ug",
            "nh_unit_cm3",
            "temp_unit_k",
            "mu",
        ):
            val = scales[key]
            assert math.isfinite(val) and val > 0.0, f"{name}.{key}={val!r}"
        assert 0.0 < scales["X_H"] <= 1.0
        assert math.isfinite(preset["parameters"]["gamma"]) and preset["parameters"]["gamma"] > 0.0
        assert scales["mass_unit_g"] == pytest.approx(
            scales["rho_unit"] * (scales["length_unit_cm"] ** 3), rel=1e-12
        )
        assert scales["time_unit_s"] == pytest.approx(
            scales["length_unit_cm"] / scales["vel_unit"], rel=1e-12
        )


def test_calibration_accuracy_for_cited_presets() -> None:
    tigress = au.load_athena_preset("tigress_solar_neighborhood")
    assert tigress["cgs_scales"]["length_unit_cm"] == pytest.approx(au.PC_CM, rel=1e-12)
    assert tigress["cgs_scales"]["vel_unit"] == pytest.approx(1.0e5, rel=1e-12)
    assert tigress["cgs_scales"]["nh_unit_cm3"] == pytest.approx(1.0, rel=1e-12)

    wim = au.load_athena_preset("draine_warm_ionized_ism")
    assert wim["cgs_scales"]["length_unit_cm"] == pytest.approx(100.0 * au.PC_CM, rel=1e-12)
    assert wim["cgs_scales"]["nh_unit_cm3"] == pytest.approx(1.0, rel=1e-12)
    assert wim["cgs_scales"]["mu"] == pytest.approx(1.0 / 1.62, rel=1e-12)

    gmc = au.load_athena_preset("molecular_cloud_gmc")
    assert gmc["cgs_scales"]["L_box_pc"] == pytest.approx(20.0, rel=1e-12)
    assert gmc["cgs_scales"]["nh_unit_cm3"] == pytest.approx(100.0, rel=1e-12)
    assert gmc["cgs_scales"]["mu"] == pytest.approx(1.0 / 0.42125, rel=1e-12)

    trml = au.load_athena_preset("cats_trml_fielding2020_ism")
    cal = au.calibrate_code_arrays(
        trml,
        rho_code=np.array([1.0, 100.0]),
        press_code=np.array([1.0, 1.0]),
        vel_code=np.array([[0.3, 0.0, -0.4], [0.0, 0.0, 0.0]]),
        b_code=np.array([1.0, 0.5]),
    )
    np.testing.assert_allclose(cal["nh_cm3"], [1.0e-3, 0.1], rtol=1e-12)
    expected_t_hot = trml["cgs_scales"]["mu"] * au.PROTON_MASS_G * (1.0e7 ** 2) / au.BOLTZMANN_K_ERG
    np.testing.assert_allclose(cal["temp_k"], [expected_t_hot, expected_t_hot / 100.0], rtol=1e-12)
    np.testing.assert_allclose(cal["vel_kms"], [[30.0, 0.0, -40.0], [0.0, 0.0, 0.0]], rtol=1e-12)
    expected_b_ug = math.sqrt(4.0 * math.pi * trml["cgs_scales"]["press_unit_cgs"]) * 1.0e6
    np.testing.assert_allclose(cal["b_ug"], [expected_b_ug, 0.5 * expected_b_ug], rtol=1e-12)


@pytest.mark.parametrize(
    "bad_patch",
    [
        {"L_box_pc": 0.0},
        {"L_box_pc": -10.0},
        {"rho_unit": float("nan")},
        {"rho_unit": -1e-24},
        {"vel_unit": float("inf")},
        {"vel_unit": 0.0},
        {"mu": -0.6},
        {"mu": True},
        {"X_H": 0.0},
        {"X_H": 1.2},
        {"gamma": -1.4},
        {"periodicity": ["true", "true", "false"]},
        {"periodicity": [True, False]},
        {"unknown_field": 1.0},
        {"length_unit_cm": 1.0},  # inconsistent with L_box_pc / code_box_length
        {"L_box_pc": 1.0, "length_unit": [1.0, "cm"]},
        {"L_box_pc": 1e295, "code_box_length": 1e-5},
        {"L_box_pc": 1e100},
        {"citations": [123]},
        {"citations": "not-a-list"},
    ],
)
def test_calibrate_cgs_preset_rejects_invalid_units(bad_patch: dict) -> None:
    base = {
        "L_box_pc": 100.0,
        "rho_unit": 2.389459890985714e-24,
        "vel_unit": 1.0e6,
        "mu": 0.61,
        "X_H": 0.70,
    }
    base.update(bad_patch)
    with pytest.raises(ValueError):
        au.calibrate_cgs_preset(base)


def test_loader_rejects_nonfinite_json_tokens_and_ambiguous_catalog(tmp_path: Path) -> None:
    nan_json = tmp_path / "nan_units.json"
    nan_json.write_text(
        '{"L_box_pc": 100.0, "rho_unit": NaN, "vel_unit": 1e6, "mu": 0.61, "X_H": 0.7}',
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Non-finite JSON"):
        au.load_athena_units_file(nan_json)

    inf_json = tmp_path / "inf_units.json"
    inf_json.write_text(
        '{"length_unit": [Infinity, "pc"], "mass_unit": [1e6, "Msun"], "time_unit": [1, "Myr"]}',
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Non-finite JSON"):
        au.load_athena_units_file(inf_json)

    with pytest.raises(ValueError, match="preset catalog"):
        au.load_athena_units_file(au.DEFAULT_PRESETS_PATH, allowed_root=au.DEFAULT_PRESETS_PATH.parent)

    with pytest.raises(ValueError, match="Unknown Athena\\+\\+ preset"):
        au.load_athena_preset("nonexistent_preset")


def test_calibrate_code_arrays_rejects_invalid_inputs() -> None:
    wim = au.load_athena_preset("draine_warm_ionized_ism")
    with pytest.raises(ValueError, match="strictly positive"):
        au.calibrate_code_arrays(wim, rho_code=np.array([1.0, 0.0]))
    with pytest.raises(ValueError, match="finite"):
        au.calibrate_code_arrays(wim, rho_code=np.array([1.0, np.nan]))
    with pytest.raises(ValueError, match="strictly positive"):
        au.calibrate_code_arrays(wim, rho_code=np.array([1.0]), press_code=np.array([-0.1]))


def test_path_confinement_rejects_traversal_and_escaping_symlinks(tmp_path: Path) -> None:
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()

    inside_file = allowed / "athena_units.json"
    inside_file.write_text(
        json.dumps(au.preset_to_sidecar_dict(au.load_athena_preset("draine_warm_ionized_ism"))),
        encoding="utf-8",
    )
    outside_file = outside / "secret.json"
    outside_file.write_text(inside_file.read_text(encoding="utf-8"), encoding="utf-8")

    # Traversal with '..'
    with pytest.raises(PermissionError, match="escaping allowed directory"):
        au.load_athena_units_file(allowed / ".." / "outside" / "secret.json", allowed_root=allowed)

    # Direct escaping symlink
    symlink_file = allowed / "escape.json"
    os.symlink(outside_file, symlink_file)
    with pytest.raises(PermissionError, match="escaping allowed directory"):
        au.load_athena_units_file(symlink_file, allowed_root=allowed)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        au.load_athena_units_file(symlink_file)

    # Intermediate directory symlink escaping allowed_root
    link_dir = allowed / "link_dir"
    os.symlink(outside, link_dir)
    with pytest.raises(PermissionError, match="escaping allowed directory"):
        au.load_athena_units_file(link_dir / "secret.json", allowed_root=allowed)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        au.load_athena_units_file(link_dir / "secret.json")

    sub_dir = allowed / "sub"
    sub_dir.mkdir()
    sub_link_dir = sub_dir / "link_dir"
    os.symlink(outside, sub_link_dir)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        au.ensure_no_escaping_symlink(sub_link_dir / "out.json")

    # Empty / NUL path rejected
    with pytest.raises(ValueError):
        au.ensure_confined_path("", allowed)
    with pytest.raises(ValueError):
        au.ensure_confined_path("bad\x00.json", allowed)

    # Confined valid path succeeds
    loaded = au.load_athena_units_file("athena_units.json", allowed_root=allowed)
    assert loaded["X_H"] == pytest.approx(0.70)


def test_cli_list_with_confinement() -> None:
    res_list = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS / "athena_units.py"),
            "--list",
            "--allowed-dir",
            str(au.DEFAULT_PRESETS_PATH.parent),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    listed = json.loads(res_list.stdout)
    assert set(listed["presets"]) == EXPECTED_PRESETS
    assert "not intrinsic" in listed["provenance_warning"].lower()


def test_cli_emit_sidecar_and_confinement_errors(tmp_path: Path) -> None:
    allowed = tmp_path / "run_dir"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    sidecar_out = allowed / "athena_units.json"

    res_ok = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS / "athena_units.py"),
            "--preset",
            "tigress_solar_neighborhood",
            "--emit-sidecar",
            str(sidecar_out),
        ],
        capture_output=True,
        text=True,
    )
    assert res_ok.returncode == 0, res_ok.stderr
    written = json.loads(sidecar_out.read_text(encoding="utf-8"))
    assert written["L_box_pc"] == 1024.0
    assert written["X_H"] == pytest.approx(1.0 / 1.4)
    assert "not intrinsic" in written["calibration_origin"].lower()

    # Copy catalog into allowed to test --allowed-dir confinement on both --presets-file and --emit-sidecar
    local_cat = allowed / "catalog.json"
    local_cat.write_text(au.DEFAULT_PRESETS_PATH.read_text(encoding="utf-8"), encoding="utf-8")
    res_esc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS / "athena_units.py"),
            "--presets-file",
            str(local_cat),
            "--allowed-dir",
            str(allowed),
            "--preset",
            "draine_warm_ionized_ism",
            "--emit-sidecar",
            str(outside / "escape.json"),
        ],
        capture_output=True,
        text=True,
    )
    assert res_esc.returncode != 0
    assert "escaping allowed directory" in res_esc.stderr


@pytest.mark.skipif(yt is None, reason="yt not installed")
def test_bridge_loads_athdf_with_preset_flag_and_cgs_sidecar(tmp_path: Path) -> None:
    dump = tmp_path / "mixing.out2.00010.athdf"
    write_athdf(dump)

    # 1. Using --athena-preset / athena_preset="draine_warm_ionized_ism"
    meta, arr, _, stats = bridge.load_amr_via_yt(str(dump), athena_preset="draine_warm_ionized_ism")
    # Default fixture RootGridX is [-1, 1] -> code width = 2.0, L_code_unit = 100 pc -> 0.2 kpc
    assert meta["box_size_kpc"] == pytest.approx(0.2, rel=1e-5)
    preset = au.load_athena_preset("draine_warm_ionized_ism")
    np.testing.assert_allclose(arr["nh_cm3"], preset["cgs_scales"]["nh_unit_cm3"], rtol=1e-5)
    # yt computes T using unyt's atomic hydrogen mass m_H (differs from m_p by ~0.067%).
    expected_yt_t_wim = float(
        preset["cgs_scales"]["mu"]
        * float(yt_mh.to("g").v)
        * (preset["cgs_scales"]["vel_unit"] ** 2)
        / float(yt_kb.to("erg/K").v)
    )
    np.testing.assert_allclose(arr["temp_k"], expected_yt_t_wim, rtol=1e-4)
    np.testing.assert_allclose(arr["temp_k"], preset["cgs_scales"]["temp_unit_k"], rtol=1e-3)
    np.testing.assert_allclose(arr["vx_kms"], 0.1 * 10.0, rtol=1e-5)
    warn = "\n".join(stats["unit_warnings"])
    assert "not intrinsic" in warn.lower()
    assert "X_H 0.7" in warn

    # 2. Using a CGS preset sidecar athena_units.json next to the dump
    sidecar = tmp_path / "athena_units.json"
    sidecar.write_text(
        json.dumps(au.preset_to_sidecar_dict(au.load_athena_preset("molecular_cloud_gmc"))),
        encoding="utf-8",
    )
    meta2, arr2, _, _ = bridge.load_amr_via_yt(str(dump))
    assert meta2["box_size_kpc"] == pytest.approx(0.04, rel=1e-5)
    gmc = au.load_athena_preset("molecular_cloud_gmc")
    np.testing.assert_allclose(arr2["nh_cm3"], gmc["cgs_scales"]["nh_unit_cm3"], rtol=1e-5)
    expected_yt_t_gmc = float(
        gmc["cgs_scales"]["mu"]
        * float(yt_mh.to("g").v)
        * (gmc["cgs_scales"]["vel_unit"] ** 2)
        / float(yt_kb.to("erg/K").v)
    )
    np.testing.assert_allclose(arr2["temp_k"], expected_yt_t_gmc, rtol=1e-4)
    np.testing.assert_allclose(arr2["temp_k"], gmc["cgs_scales"]["temp_unit_k"], rtol=1e-3)

    # 3. CLI --athena-preset streams CGS1 cleanly without sidecar
    dump_cli = tmp_path / "cli_only" / "mixing.out2.00010.athdf"
    dump_cli.parent.mkdir()
    write_athdf(dump_cli)
    res_cli = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS / "hdf5_mmap_bridge.py"),
            str(dump_cli),
            "--athena-preset",
            "tigress_solar_neighborhood",
        ],
        capture_output=True,
        timeout=120,
    )
    assert res_cli.returncode == 0, res_cli.stderr.decode(errors="replace")[-500:]
    assert res_cli.stdout[:4] == b"CGS1"

    # 4. Escaping symlink passed to --athena-units is rejected
    outside = tmp_path.parent / f"{tmp_path.name}_outside"
    outside.mkdir(exist_ok=True)
    secret = outside / "secret.json"
    secret.write_text(sidecar.read_text(encoding="utf-8"), encoding="utf-8")
    bad_flag = tmp_path / "bad_units.json"
    os.symlink(secret, bad_flag)
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        bridge._athena_options(str(dump), units_file=str(bad_flag))


def test_preset_reference_composition_overrides_recompute_cgs_scales(tmp_path: Path) -> None:
    ref_file = tmp_path / "athena_units.json"
    ref_file.write_text(
        json.dumps({"preset": "molecular_cloud_gmc", "X_H": 0.5, "mu": 2.4, "gamma": 1.4}),
        encoding="utf-8",
    )
    loaded = au.load_athena_units_file(ref_file, allowed_root=tmp_path)
    base = au.load_athena_preset("molecular_cloud_gmc")

    assert loaded["X_H"] == pytest.approx(0.5)
    assert loaded["cgs_scales"]["X_H"] == pytest.approx(0.5)
    assert loaded["cgs_scales"]["nh_unit_cm3"] == pytest.approx(
        base["cgs_scales"]["rho_unit"] * 0.5 / au.PROTON_MASS_G, rel=1e-12
    )
    assert loaded["parameters"]["mu"] == pytest.approx(2.4)
    assert loaded["cgs_scales"]["mu"] == pytest.approx(2.4)
    assert loaded["cgs_scales"]["temp_unit_k"] == pytest.approx(
        2.4 * au.PROTON_MASS_G * (base["cgs_scales"]["vel_unit"] ** 2) / au.BOLTZMANN_K_ERG,
        rel=1e-12,
    )
    assert loaded["parameters"]["gamma"] == pytest.approx(1.4)

    cal = au.calibrate_code_arrays(loaded, rho_code=np.array([1.0]), press_code=np.array([1.0]))
    np.testing.assert_allclose(cal["nh_cm3"], [loaded["cgs_scales"]["nh_unit_cm3"]], rtol=1e-12)
    np.testing.assert_allclose(cal["temp_k"], [loaded["cgs_scales"]["temp_unit_k"]], rtol=1e-12)

    emitted = au.preset_to_sidecar_dict(loaded)
    assert emitted["X_H"] == pytest.approx(0.5)
    assert emitted["mu"] == pytest.approx(2.4)
    reloaded_path = tmp_path / "emitted.json"
    reloaded_path.write_text(json.dumps(emitted), encoding="utf-8")
    reloaded = au.load_athena_units_file(reloaded_path, allowed_root=tmp_path)
    assert reloaded["cgs_scales"]["nh_unit_cm3"] == pytest.approx(loaded["cgs_scales"]["nh_unit_cm3"])


def test_traditional_sidecar_validation_and_unit_pair_consistency(tmp_path: Path) -> None:
    base_trad = {
        "length_unit": [1.0, "kpc"],
        "mass_unit": [1.0e6, "Msun"],
        "time_unit": [1.0, "Myr"],
    }

    # Extraneous / invalid CGS keys alongside traditional keys must fail
    for bad_extra in (
        {"rho_unit": -5.0, "L_box_pc": -100.0, "vel_unit": "garbage"},
        {"citations": "not-a-list"},
        {"citations": [123]},
        {"preset": "nonexistent_preset"},
    ):
        p = tmp_path / "bad.json"
        p.write_text(json.dumps({**base_trad, **bad_extra}), encoding="utf-8")
        with pytest.raises(ValueError):
            au.load_athena_units_file(p, allowed_root=tmp_path)

    # Traditional sidecar cannot silently ignore preset=... argument
    trad_path = tmp_path / "trad.json"
    trad_path.write_text(json.dumps({**base_trad, "calibration_origin": "intrinsic to dump"}), encoding="utf-8")
    with pytest.raises(ValueError, match="cannot combine preset"):
        au.load_athena_units_file(trad_path, preset="nonexistent_preset", allowed_root=tmp_path)

    loaded_trad = au.load_athena_units_file(trad_path, allowed_root=tmp_path)
    assert "not intrinsic" in loaded_trad["calibration_origin"].lower()

    # Consistent unit-pair in CGS preset succeeds; inconsistent fails
    consistent = au.calibrate_cgs_preset(
        {
            "L_box_pc": 1.0,
            "rho_unit": 2.389459890985714e-24,
            "vel_unit": 1.0e5,
            "mu": 1.0,
            "X_H": 0.7,
            "length_unit": [1.0, "pc"],
        }
    )
    assert consistent["units_override"]["length_unit"] == (1.0, "pc")


def test_runtime_images_package_athena_units_catalog() -> None:
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    apptainer = (ROOT / "packaging" / "halosight.def").read_text(encoding="utf-8")
    assert "data/athena_units.json /app/data/athena_units.json" in dockerfile
    assert "data/athena_units.json /opt/halosight/data/athena_units.json" in apptainer
