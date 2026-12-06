"""Unit and CLI integration tests for `scripts/tng_catalog_bridge.py`."""

from __future__ import annotations

import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any

import h5py
import numpy as np
import pytest

BRIDGE = Path(__file__).resolve().parents[1] / "tng_catalog_bridge.py"


def _load_bridge_module():
    spec = importlib.util.spec_from_file_location("tng_catalog_bridge_under_test", BRIDGE)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run_bridge(*args: str, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(BRIDGE), *args],
        capture_output=True,
        text=True,
        check=check,
    )


def _strict_json_loads(raw: str) -> Any:
    def _reject_constant(token: str) -> Any:
        raise ValueError(f"Non-RFC-8259 JSON constant encountered: {token}")

    return json.loads(raw, parse_constant=_reject_constant)


# ---------------------------------------------------------------------------
# 1. CLI argument validation & error exit codes
# ---------------------------------------------------------------------------


def test_cli_no_args_exits_2_with_help() -> None:
    proc = _run_bridge()
    assert proc.returncode == 2
    assert "usage:" in proc.stderr.lower()


def test_cli_unknown_flag_exits_2() -> None:
    proc = _run_bridge("--definitely-not-a-flag", "foo")
    assert proc.returncode == 2
    assert "unrecognized arguments" in proc.stderr.lower()


@pytest.mark.parametrize(
    "bad_args",
    [
        ("--extract", "dummy.hdf5", "--snapshot", "notanint"),
        ("--extract", "dummy.hdf5", "--max-rows", "abc"),
        ("--extract-tree", "dummy.hdf5", "--subhalo-id", "xyz"),
    ],
)
def test_cli_invalid_typed_flags_exit_2(bad_args: tuple[str, ...]) -> None:
    proc = _run_bridge(*bad_args)
    assert proc.returncode == 2


@pytest.mark.parametrize(
    "flag",
    ["--inspect", "--extract", "--extract-tree", "--extract-lightray"],
)
def test_cli_missing_path_exits_1(tmp_path: Path, flag: str) -> None:
    missing = tmp_path / "does_not_exist.hdf5"
    proc = _run_bridge(flag, str(missing))
    assert proc.returncode == 1
    assert "ERROR:" in proc.stderr


# ---------------------------------------------------------------------------
# 2. Synthetic HDF5 catalog / subhalo parsing & demo bundle integration
# ---------------------------------------------------------------------------


def test_demo_bundle_inspect_and_extract_end_to_end(tmp_path: Path) -> None:
    out_dir = tmp_path / "demo_bundle"
    gen = _run_bridge("--generate-demo-tng-bundle", str(out_dir))
    assert gen.returncode == 0, gen.stderr
    gen_payload = _strict_json_loads(gen.stdout)
    assert len(gen_payload["files"]) == 6

    # Directory inspection
    insp_dir = _run_bridge("--inspect", str(out_dir))
    assert insp_dir.returncode == 0, insp_dir.stderr
    dir_payload = _strict_json_loads(insp_dir.stdout)
    assert dir_payload["is_dir"] is True
    assert dir_payload["file_count"] == 6
    by_name = {entry["name"]: entry for entry in dir_payload["files"]}

    assert by_name["fof_subhalo_tab_099.0.hdf5"]["family"] == "TngGroupCatalog"
    assert by_name["fof_subhalo_tab_099.0.hdf5"]["row_count"] == 120
    assert by_name["stellar_circs.hdf5"]["family"] == "TngStellarCircs"
    assert by_name["stellar_circs.hdf5"]["snapshot_num"] == 99
    assert by_name["hih2_galaxy_099.hdf5"]["family"] == "TngHiH2"
    assert by_name["stellar_assembly.hdf5"]["family"] == "TngStellarAssembly"
    assert by_name["disperse_099.hdf5"]["family"] == "TngDisperse"
    assert by_name["caesar_simba_demo.hdf5"]["family"] == "CaesarSimba"

    # Extract FOF/Subhalo catalog with truncation
    ext_fof = _run_bridge(
        "--extract",
        str(out_dir / "fof_subhalo_tab_099.0.hdf5"),
        "--max-rows",
        "10",
    )
    assert ext_fof.returncode == 0, ext_fof.stderr
    fof = _strict_json_loads(ext_fof.stdout)
    assert fof["family"] == "TngGroupCatalog"
    assert fof["row_count"] == 10
    assert fof["total_rows"] == 120
    assert fof["truncated"] is True
    assert fof["row_ids"][0] == 488530
    fof_cols = {c["key"]: c for c in fof["columns"]}
    assert {"M_gas", "M_dm", "M_star", "M_bh", "Phot_g", "Phot_r", "g_minus_r"} <= set(fof_cols)
    assert fof_cols["M_star"]["unit"] == "Msun"
    assert fof_cols["SubhaloGasMetallicity"]["unit"] == "Z_sun"
    z_vals = fof_cols["SubhaloGasMetallicity"]["values"]
    assert all(0.005 / 0.0127 - 1e-4 <= v <= 0.035 / 0.0127 + 1e-4 for v in z_vals)

    # Extract stellar_circs -> MassTensorEigenVals derived axis ratios & triaxiality
    ext_circs = _run_bridge("--extract", str(out_dir / "stellar_circs.hdf5"), "--max-rows", "15")
    assert ext_circs.returncode == 0, ext_circs.stderr
    circs = _strict_json_loads(ext_circs.stdout)
    circ_keys = {c["key"] for c in circs["columns"]}
    assert {"CircAbove07Frac", "AxisRatio_b_a", "AxisRatio_c_a", "Triaxiality"} <= circ_keys

    # Extract hih2 -> derived log_mh2_mhi & f_h2
    ext_hih2 = _run_bridge("--extract", str(out_dir / "hih2_galaxy_099.hdf5"), "--max-rows", "8")
    assert ext_hih2.returncode == 0, ext_hih2.stderr
    hih2 = _strict_json_loads(ext_hih2.stdout)
    hih2_keys = {c["key"] for c in hih2["columns"]}
    assert {"log_mh2_mhi", "f_h2"} <= hih2_keys

    # Extract stellar_assembly -> derived ExSituFrac & Msun scaling
    ext_asm = _run_bridge("--extract", str(out_dir / "stellar_assembly.hdf5"), "--max-rows", "8")
    assert ext_asm.returncode == 0, ext_asm.stderr
    asm = _strict_json_loads(ext_asm.stdout)
    asm_cols = {c["key"]: c for c in asm["columns"]}
    assert "ExSituFrac" in asm_cols
    assert asm_cols["StellarMassInSitu"]["unit"] == "Msun"

    # Extract CAESAR/SIMBA -> simulation_attributes header + dicts/ nested flattening
    ext_caesar = _run_bridge("--extract", str(out_dir / "caesar_simba_demo.hdf5"), "--max-rows", "6")
    assert ext_caesar.returncode == 0, ext_caesar.stderr
    caesar = _strict_json_loads(ext_caesar.stdout)
    assert caesar["header"]["HubbleParam"] == pytest.approx(0.68)
    caesar_keys = {c["key"] for c in caesar["columns"]}
    assert {"masses_stellar", "masses_gas", "sfr"} <= caesar_keys


def test_extract_explicit_snapshot_and_group_selection(tmp_path: Path) -> None:
    p = tmp_path / "stellar_circs_multi.hdf5"
    with h5py.File(p, "w") as f:
        g50 = f.create_group("Snapshot_50")
        g50.create_dataset("SubfindID", data=np.array([10, 20], dtype=np.int64))
        g50.create_dataset("CircAbove07Frac", data=np.array([0.25, 0.5], dtype=np.float32))
        g99 = f.create_group("Snapshot_99")
        g99.create_dataset("SubfindID", data=np.array([100, 200, 300], dtype=np.int64))
        g99.create_dataset("CircAbove07Frac", data=np.array([0.7, 0.8, 0.9], dtype=np.float32))

    # Default selects highest snapshot (99)
    proc_default = _run_bridge("--extract", str(p))
    assert proc_default.returncode == 0, proc_default.stderr
    d_default = _strict_json_loads(proc_default.stdout)
    assert d_default["snapshot_num"] == 99
    assert d_default["row_ids"] == [100, 200, 300]

    # Explicit --snapshot 50
    proc_50 = _run_bridge("--extract", str(p), "--snapshot", "50")
    assert proc_50.returncode == 0, proc_50.stderr
    d_50 = _strict_json_loads(proc_50.stdout)
    assert d_50["snapshot_num"] == 50
    assert d_50["row_ids"] == [10, 20]

    # Explicit --group Snapshot_50
    proc_grp = _run_bridge("--extract", str(p), "--group", "Snapshot_50")
    assert proc_grp.returncode == 0, proc_grp.stderr
    d_grp = _strict_json_loads(proc_grp.stdout)
    assert d_grp["group"] == "/Snapshot_50"
    assert d_grp["row_ids"] == [10, 20]


def test_extract_tng_group_catalog_normalizes_metallicity_to_zsun(tmp_path: Path) -> None:
    p = tmp_path / "fof_subhalo_tab_099.0.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Time"] = 1.0
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([10, 20, 30, 40], dtype=np.int64))
        sub.create_dataset(
            "SubhaloGasMetallicity",
            data=np.array([0.0127, 0.0254, 0.00635, 0.0], dtype=np.float64),
        )
        sub.create_dataset(
            "SubhaloGasMetallicityHalfRad",
            data=np.array([0.0127, 0.01905, 0.003175, 0.0], dtype=np.float64),
        )
        sub.create_dataset(
            "SubhaloStarMetallicity",
            data=np.array([0.0127, 0.00635, 0.0254, 0.0], dtype=np.float64),
        )

    proc = _run_bridge("--extract", str(p))
    assert proc.returncode == 0, proc.stderr
    payload = _strict_json_loads(proc.stdout)
    assert payload["family"] == "TngGroupCatalog"
    cols = {c["key"]: c for c in payload["columns"]}

    assert cols["SubhaloGasMetallicity"]["unit"] == "Z_sun"
    assert cols["SubhaloGasMetallicity"]["values"] == pytest.approx([1.0, 2.0, 0.5, 0.0], rel=1e-6)

    assert cols["SubhaloGasMetallicityHalfRad"]["unit"] == "Z_sun"
    assert cols["SubhaloGasMetallicityHalfRad"]["values"] == pytest.approx(
        [1.0, 1.5, 0.25, 0.0], rel=1e-6
    )

    assert cols["SubhaloStarMetallicity"]["unit"] == "Z_sun"
    assert cols["SubhaloStarMetallicity"]["values"] == pytest.approx(
        [1.0, 0.5, 2.0, 0.0], rel=1e-6
    )


# ---------------------------------------------------------------------------
# 3. Synthetic merger-tree parsing (SubLink, LHaloTree, BH attachments)
# ---------------------------------------------------------------------------


def _write_synthetic_sublink_tree(path: Path) -> None:
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        # 4-node tree: root (subhalo 100, snap 99) <- main prog (101, snap 98) + sibling (102, snap 98)
        #              main prog (101) <- prog (103, snap 97)
        f.create_dataset("SnapNum", data=np.array([99, 98, 98, 97], dtype=np.int64))
        f.create_dataset("SubhaloID", data=np.array([100, 101, 102, 103], dtype=np.int64))
        f.create_dataset("SubfindID", data=np.array([42, 43, 44, 45], dtype=np.int64))
        f.create_dataset("FirstProgenitorID", data=np.array([101, 103, -1, -1], dtype=np.int64))
        f.create_dataset("NextProgenitorID", data=np.array([-1, 102, -1, -1], dtype=np.int64))
        f.create_dataset("DescendantID", data=np.array([-1, 100, 100, 101], dtype=np.int64))
        mtype = np.zeros((4, 6), dtype=np.float64)
        mtype[:, 0] = [1.0, 0.8, 0.2, 0.5]
        mtype[:, 4] = [2.0, 1.5, 0.3, 1.0]
        mtype[:, 5] = [0.01, 0.008, 0.001, 0.005]
        f.create_dataset("SubhaloMassType", data=mtype)
        f.create_dataset("Group_M_Crit200", data=np.array([100.0, 85.0, 15.0, 60.0], dtype=np.float64))
        f.create_dataset("SubhaloSFR", data=np.array([3.5, 4.0, 0.5, 2.0], dtype=np.float64))
        f.create_dataset("SubhaloGasMetallicity", data=np.array([0.0127, 0.01, 0.005, 0.008], dtype=np.float64))
        rht = np.ones((4, 6), dtype=np.float64) * 5.0
        f.create_dataset("SubhaloHalfmassRadType", data=rht)
        f.create_dataset("SubhaloBHMdot", data=np.array([0.001, 0.002, 0.0, 0.0005], dtype=np.float64))


def test_extract_sublink_merger_tree_with_bh_files(tmp_path: Path) -> None:
    tree_path = tmp_path / "TNG50-1_mpb.hdf5"
    _write_synthetic_sublink_tree(tree_path)

    bh_mergers = tmp_path / "blackhole_mergers.hdf5"
    with h5py.File(bh_mergers, "w") as f:
        f.create_dataset("time", data=np.array([0.5, 0.8, np.nan], dtype=np.float64))
        f.create_dataset("mass_in", data=np.array([0.001, 0.002, 0.003], dtype=np.float64))
        f.create_dataset("mass_out", data=np.array([0.01, 0.02, 0.03], dtype=np.float64))

    bh_details = tmp_path / "blackhole_details.hdf5"
    with h5py.File(bh_details, "w") as f:
        g = f.create_group("BlackholeDetails")
        g.create_dataset("SnapNum", data=np.array([99, 98], dtype=np.int64))
        g.create_dataset("BH_CumEgyInjection_QM", data=np.array([1e58, 8e57], dtype=np.float64))
        g.create_dataset("BH_CumEgyInjection_RM", data=np.array([2e57, 1e57], dtype=np.float64))

    proc = _run_bridge(
        "--extract-tree",
        str(tree_path),
        "--bh-mergers",
        str(bh_mergers),
        "--bh-details",
        str(bh_details),
        "--subhalo-id",
        "42",
    )
    assert proc.returncode == 0, proc.stderr
    payload = _strict_json_loads(proc.stdout)
    assert payload["source_kind"] == "sublink_mpb"
    assert payload["sim_name"] == "TNG50-1"
    assert payload["root_subhalo_id"] == 100
    assert payload["root_subfind_id"] == 42
    assert payload["root_snap"] == 99
    assert len(payload["nodes"]) == 4
    # Physical unit conversions on root node
    root = payload["nodes"][0]
    assert root["mstar_msun"] == pytest.approx(2.0 * 1e10 / 0.6774, rel=1e-6)
    assert root["z_gas_zsun"] == pytest.approx(1.0, rel=1e-6)
    assert root["cum_egy_therm_erg"] == pytest.approx(1e58)
    assert root["cum_egy_kin_erg"] == pytest.approx(2e57)
    # Only finite positive-scale-factor BH mergers included
    assert len(payload["bh_mergers"]) == 2
    assert payload["bh_mergers"][0]["redshift"] == pytest.approx(1.0)


def test_extract_lhalotree_and_bfs_max_nodes_slicing(tmp_path: Path) -> None:
    mod = _load_bridge_module()
    p = tmp_path / "lhalotree_demo.hdf5"
    with h5py.File(p, "w") as f:
        t0 = f.create_group("Tree0")
        t0.create_dataset("SnapNum", data=np.array([99, 98, 98, 97], dtype=np.int64))
        t0.create_dataset("SubhaloID", data=np.array([10, 11, 12, 13], dtype=np.int64))
        t0.create_dataset("FirstProgenitorID", data=np.array([11, 13, -1, -1], dtype=np.int64))
        t0.create_dataset("NextProgenitorID", data=np.array([-1, 12, -1, -1], dtype=np.int64))
        t0.create_dataset("DescendantID", data=np.array([-1, 10, 10, 11], dtype=np.int64))
        t0.create_dataset("SubhaloMassStellar", data=np.array([1e10, 8e9, 2e9, 5e9], dtype=np.float64))

    res = mod.extract_merger_tree(str(p), max_nodes=2)
    assert res["source_kind"] == "lhalotree"
    assert len(res["nodes"]) == 2
    assert [n["subhalo_id"] for n in res["nodes"]] == [10, 11]


# ---------------------------------------------------------------------------
# 4. Synthetic yt/Trident LightRay parsing
# ---------------------------------------------------------------------------


def test_extract_trident_lightray_unit_normalization(tmp_path: Path) -> None:
    p = tmp_path / "trident_ray.h5"
    with h5py.File(p, "w") as f:
        f.attrs["current_redshift"] = 0.25
        g = f.create_group("grid")
        dl = g.create_dataset("dl", data=np.array([0.01, 0.02, 0.03], dtype=np.float64))
        dl.attrs["units"] = b"Mpc"
        dens = g.create_dataset("density", data=np.array([1e-27, 2e-27, 3e-27], dtype=np.float64))
        dens.attrs["units"] = "g/cm**3"
        g.create_dataset("temperature", data=np.array([1e5, 2e5, 5.0], dtype=np.float64))
        g.create_dataset("metallicity", data=np.array([0.0127, 0.0254, 0.00635], dtype=np.float64))
        vlos = g.create_dataset("velocity_los", data=np.array([1e7, -2e7, 0.0], dtype=np.float64))
        vlos.attrs["units"] = "cm/s"
        g.create_dataset("x_hi", data=np.array([0.1, 1.5, -0.2], dtype=np.float64))
        g.create_dataset("ne_cm3", data=np.array([1e-4, 2e-4, -1.0], dtype=np.float64))
        blos = g.create_dataset("B_los", data=np.array([1e-6, -2e-6, 0.0], dtype=np.float64))
        blos.attrs["units"] = "Gauss"
        g.create_dataset("O_p5_number_density", data=np.array([1e-9, 2e-9, 3e-9], dtype=np.float64))

    proc = _run_bridge("--extract-lightray", str(p))
    assert proc.returncode == 0, proc.stderr
    ray = _strict_json_loads(proc.stdout)
    assert ray["layout"] == "trident_grid"
    assert ray["redshift"] == pytest.approx(0.25)
    assert ray["dl_kpc"] == pytest.approx([10.0, 20.0, 30.0])
    assert ray["total_length_kpc"] == pytest.approx(60.0)
    assert ray["v_los_kms"] == pytest.approx([100.0, -200.0, 0.0])
    assert ray["temp_k"] == pytest.approx([1e5, 2e5, 10.0])  # floor at 10 K
    assert ray["z_zsun"] == pytest.approx([1.0, 2.0, 0.5], rel=1e-6)
    assert ray["x_hi"] == pytest.approx([0.1, 1.0, 0.0])
    assert ray["ne_cm3"] == pytest.approx([1e-4, 2e-4, 0.0])
    assert ray["b_los_ug"] == pytest.approx([1.0, -2.0, 0.0])
    assert "O_p5_number_density" in ray["precomputed_ions"]


# ---------------------------------------------------------------------------
# 5. JSON NaN / Inf sanitization
# ---------------------------------------------------------------------------


def test_nan_and_inf_sanitization_across_catalog_tree_and_lightray(tmp_path: Path) -> None:
    mod = _load_bridge_module()

    # Unit test _to_json_float_list & _safe_float
    sanitized = mod._to_json_float_list(np.array([1.5, np.nan, np.inf, -np.inf, 0.0]))
    assert sanitized == [1.5, None, None, None, 0.0]
    assert mod._safe_float(float("nan"), -1.0) == -1.0
    assert mod._safe_float(float("inf"), 0.0) == 0.0
    assert mod._safe_float(float("-inf"), 0.0) == 0.0
    assert mod._safe_float(3.25) == 3.25

    # Catalog HDF5 with NaN/Inf in header attributes and datasets
    cat_path = tmp_path / "nan_catalog.hdf5"
    with h5py.File(cat_path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = float("nan")
        hdr.attrs["Redshift"] = float("inf")
        hdr.attrs["BoxSize"] = 50000.0
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([1, 2, 3, 4], dtype=np.int64))
        sub.create_dataset("SubhaloSFR", data=np.array([1.0, np.nan, np.inf, -np.inf], dtype=np.float64))

    proc_cat = _run_bridge("--extract", str(cat_path))
    assert proc_cat.returncode == 0, proc_cat.stderr
    cat = _strict_json_loads(proc_cat.stdout)
    assert "HubbleParam" not in cat["header"]
    assert "Redshift" not in cat["header"]
    assert cat["header"]["BoxSize"] == 50000.0
    sfr_col = next(c for c in cat["columns"] if c["key"] == "SubhaloSFR")
    assert sfr_col["values"] == [1.0, None, None, None]

    # Merger tree with NaN/Inf
    tree_path = tmp_path / "nan_tree.hdf5"
    with h5py.File(tree_path, "w") as f:
        f.create_dataset("SnapNum", data=np.array([99, 98], dtype=np.int64))
        f.create_dataset("SubhaloSFR", data=np.array([np.nan, np.inf], dtype=np.float64))
        f.create_dataset("SubhaloMassStellar", data=np.array([-np.inf, 1e10], dtype=np.float64))

    proc_tree = _run_bridge("--extract-tree", str(tree_path))
    assert proc_tree.returncode == 0, proc_tree.stderr
    tree = _strict_json_loads(proc_tree.stdout)
    assert tree["nodes"][0]["sfr_msun_yr"] == 0.0
    assert tree["nodes"][1]["sfr_msun_yr"] == 0.0
    assert tree["nodes"][0]["mstar_msun"] == 0.0

    # LightRay with NaN/Inf
    ray_path = tmp_path / "nan_ray.h5"
    with h5py.File(ray_path, "w") as f:
        f.create_dataset("dl", data=np.array([1.0, np.nan, np.inf], dtype=np.float64))
        f.create_dataset("H_nuclei_density", data=np.array([1e-3, np.nan, -np.inf], dtype=np.float64))
        f.create_dataset("temperature", data=np.array([1e4, np.inf, np.nan], dtype=np.float64))
        f.create_dataset("velocity_los", data=np.array([np.nan, -np.inf, 50.0], dtype=np.float64))

    proc_ray = _run_bridge("--extract-lightray", str(ray_path))
    assert proc_ray.returncode == 0, proc_ray.stderr
    ray = _strict_json_loads(proc_ray.stdout)
    assert all(math.isfinite(v) for v in ray["dl_kpc"])
    assert all(math.isfinite(v) for v in ray["nh_cm3"])
    assert all(math.isfinite(v) for v in ray["temp_k"])
    assert all(math.isfinite(v) for v in ray["v_los_kms"])


# ---------------------------------------------------------------------------
# 6. Malformed-input handling and error exit codes
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "flag",
    ["--inspect", "--extract", "--extract-tree", "--extract-lightray"],
)
def test_corrupt_non_hdf5_file_exits_1(tmp_path: Path, flag: str) -> None:
    bad = tmp_path / "corrupt.hdf5"
    bad.write_bytes(b"this is definitely not an HDF5 file")
    proc = _run_bridge(flag, str(bad))
    assert proc.returncode == 1
    assert "ERROR:" in proc.stderr


def test_inspect_dir_records_error_for_corrupt_sibling(tmp_path: Path) -> None:
    good = tmp_path / "good.hdf5"
    with h5py.File(good, "w") as f:
        f.create_dataset("SubfindID", data=np.array([1, 2], dtype=np.int64))
        f.create_dataset("SubhaloSFR", data=np.array([0.5, 1.5], dtype=np.float32))
    bad = tmp_path / "broken.hdf5"
    bad.write_bytes(b"corrupt")

    proc = _run_bridge("--inspect", str(tmp_path))
    assert proc.returncode == 0, proc.stderr
    payload = _strict_json_loads(proc.stdout)
    assert payload["file_count"] == 2
    by_name = {entry["name"]: entry for entry in payload["files"]}
    assert by_name["good.hdf5"]["row_count"] == 2
    assert "error" in by_name["broken.hdf5"]


def test_malformed_merger_tree_missing_or_empty_snapnum_exits_1(tmp_path: Path) -> None:
    missing_snap = tmp_path / "no_snap.hdf5"
    with h5py.File(missing_snap, "w") as f:
        f.create_dataset("SubhaloID", data=np.array([1, 2], dtype=np.int64))
    proc1 = _run_bridge("--extract-tree", str(missing_snap))
    assert proc1.returncode == 1
    assert "SnapNum" in proc1.stderr

    empty_snap = tmp_path / "empty_snap.hdf5"
    with h5py.File(empty_snap, "w") as f:
        f.create_dataset("SnapNum", data=np.array([], dtype=np.int64))
    proc2 = _run_bridge("--extract-tree", str(empty_snap))
    assert proc2.returncode == 1
    assert "zero snapshot entries" in proc2.stderr


def test_malformed_lightray_missing_required_datasets_or_empty_exits_1(tmp_path: Path) -> None:
    no_dl = tmp_path / "no_dl.h5"
    with h5py.File(no_dl, "w") as f:
        f.create_dataset("density", data=np.array([1e-27], dtype=np.float64))
    proc1 = _run_bridge("--extract-lightray", str(no_dl))
    assert proc1.returncode == 1
    assert "path-length" in proc1.stderr

    no_dens = tmp_path / "no_dens.h5"
    with h5py.File(no_dens, "w") as f:
        f.create_dataset("dl", data=np.array([1.0], dtype=np.float64))
    proc2 = _run_bridge("--extract-lightray", str(no_dens))
    assert proc2.returncode == 1
    assert "density" in proc2.stderr

    empty_ray = tmp_path / "empty_ray.h5"
    with h5py.File(empty_ray, "w") as f:
        f.create_dataset("dl", data=np.array([], dtype=np.float64))
        f.create_dataset("density", data=np.array([], dtype=np.float64))
    proc3 = _run_bridge("--extract-lightray", str(empty_ray))
    assert proc3.returncode == 1
    assert "0 parcels" in proc3.stderr


# ---------------------------------------------------------------------------
# 7. R15 fixes: missing Header units, new TNG fields, ID safety, CLI errors, family parity
# ---------------------------------------------------------------------------


def test_stellar_assembly_without_header_preserves_explicit_code_units(tmp_path: Path) -> None:
    p = tmp_path / "stellar_assembly.hdf5"
    with h5py.File(p, "w") as f:
        g = f.create_group("Snapshot_99")
        g.create_dataset("SubfindID", data=np.array([10, 20], dtype=np.int64))
        g.create_dataset("StellarMassInSitu", data=np.array([1.5, 2.5], dtype=np.float64))
        g.create_dataset("StellarMassExSitu", data=np.array([0.5, 0.5], dtype=np.float64))

    proc = _run_bridge("--extract", str(p))
    assert proc.returncode == 0, proc.stderr
    payload = _strict_json_loads(proc.stdout)
    assert payload["family"] == "TngStellarAssembly"
    cols = {c["key"]: c for c in payload["columns"]}
    assert cols["StellarMassInSitu"]["unit"] == "1e10 Msun/h"
    assert cols["StellarMassInSitu"]["values"] == pytest.approx([1.5, 2.5])
    assert cols["StellarMassExSitu"]["unit"] == "1e10 Msun/h"
    assert cols["StellarMassExSitu"]["values"] == pytest.approx([0.5, 0.5])
    assert cols["ExSituFrac"]["unit"] == "fraction"
    assert cols["ExSituFrac"]["values"] == pytest.approx([0.25, 1.0 / 6.0])


def test_tng_group_catalog_scales_inrad_bhmdot_radii_and_missing_time_fallback(tmp_path: Path) -> None:
    h = 0.6774
    a = 0.5
    p_full = tmp_path / "fof_subhalo_tab_067.0.hdf5"
    with h5py.File(p_full, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Time"] = a
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([1, 2], dtype=np.int64))
        sub.create_dataset("SubhaloHalfmassRadStars", data=np.array([10.0, 20.0], dtype=np.float64))
        sub.create_dataset("SubhaloMassInRad", data=np.array([2.0, 4.0], dtype=np.float64))
        m_in_rad = np.zeros((2, 6), dtype=np.float64)
        m_in_rad[:, 0] = [0.4, 0.8]
        m_in_rad[:, 1] = [1.2, 2.4]
        m_in_rad[:, 4] = [0.3, 0.6]
        m_in_rad[:, 5] = [0.01, 0.02]
        sub.create_dataset("SubhaloMassInRadType", data=m_in_rad)
        sub.create_dataset("SubhaloBHMdot", data=np.array([0.001, 0.002], dtype=np.float64))
        grp = f.create_group("Group")
        grp.create_dataset("GroupID", data=np.array([10, 20], dtype=np.int64))
        grp.create_dataset("Group_R_Mean200", data=np.array([100.0, 200.0], dtype=np.float64))
        grp.create_dataset("Group_R_TopHat200", data=np.array([120.0, 240.0], dtype=np.float64))

    proc_sub = _run_bridge("--extract", str(p_full), "--group", "Subhalo")
    assert proc_sub.returncode == 0, proc_sub.stderr
    sub_out = _strict_json_loads(proc_sub.stdout)
    sub_cols = {c["key"]: c for c in sub_out["columns"]}
    assert sub_cols["SubhaloHalfmassRadStars"]["unit"] == "kpc"
    assert sub_cols["SubhaloHalfmassRadStars"]["values"] == pytest.approx([10.0 * a / h, 20.0 * a / h])
    assert sub_cols["SubhaloMassInRad"]["unit"] == "Msun"
    assert sub_cols["SubhaloMassInRad"]["values"] == pytest.approx([2.0 * 1e10 / h, 4.0 * 1e10 / h])
    assert sub_cols["M_star_in_rad"]["unit"] == "Msun"
    assert sub_cols["M_star_in_rad"]["values"] == pytest.approx([0.3 * 1e10 / h, 0.6 * 1e10 / h])
    assert sub_cols["M_bh_in_rad"]["unit"] == "Msun"
    assert sub_cols["SubhaloBHMdot"]["unit"] == "Msun/yr"
    assert sub_cols["SubhaloBHMdot"]["values"] == pytest.approx([0.001 * 10.2271216505, 0.002 * 10.2271216505])

    proc_grp = _run_bridge("--extract", str(p_full), "--group", "Group")
    assert proc_grp.returncode == 0, proc_grp.stderr
    grp_out = _strict_json_loads(proc_grp.stdout)
    grp_cols = {c["key"]: c for c in grp_out["columns"]}
    assert grp_cols["Group_R_Mean200"]["unit"] == "kpc"
    assert grp_cols["Group_R_Mean200"]["values"] == pytest.approx([100.0 * a / h, 200.0 * a / h])
    assert grp_cols["Group_R_TopHat200"]["unit"] == "kpc"
    assert grp_cols["Group_R_TopHat200"]["values"] == pytest.approx([120.0 * a / h, 240.0 * a / h])

    # Missing Time in Header -> lengths preserve explicit ckpc/h instead of empty unit
    p_notime = tmp_path / "fof_subhalo_tab_099.0.hdf5"
    with h5py.File(p_notime, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = h
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([1], dtype=np.int64))
        sub.create_dataset("SubhaloHalfmassRadStars", data=np.array([5.0], dtype=np.float64))
        sub.create_dataset("SubhaloMassInRad", data=np.array([3.0], dtype=np.float64))

    proc_nt = _run_bridge("--extract", str(p_notime))
    assert proc_nt.returncode == 0, proc_nt.stderr
    nt_cols = {c["key"]: c for c in _strict_json_loads(proc_nt.stdout)["columns"]}
    assert nt_cols["SubhaloHalfmassRadStars"]["unit"] == "ckpc/h"
    assert nt_cols["SubhaloHalfmassRadStars"]["values"] == pytest.approx([5.0])
    assert nt_cols["SubhaloMassInRad"]["unit"] == "Msun"
    assert nt_cols["SubhaloMassInRad"]["values"] == pytest.approx([3.0 * 1e10 / h])


def test_extract_rejects_nan_fractional_overflow_ids_and_eagle_groupnumber(tmp_path: Path) -> None:
    for name, arr in (
        ("nan_ids.hdf5", np.array([1.0, np.nan], dtype=np.float64)),
        ("frac_ids.hdf5", np.array([1.0, 1.5], dtype=np.float64)),
        ("overflow_ids.hdf5", np.array([1.0, 1e20], dtype=np.float64)),
    ):
        p = tmp_path / name
        with h5py.File(p, "w") as f:
            f.create_dataset("SubfindID", data=arr)
            f.create_dataset("SubhaloSFR", data=np.array([1.0, 2.0], dtype=np.float64))
        proc = _run_bridge("--extract", str(p))
        assert proc.returncode == 1, f"{name} should fail"
        assert "ERROR:" in proc.stderr

    # EAGLE GroupNumber is non-unique per subhalo and must not be picked as ID column
    eagle = tmp_path / "eagle_subfind.hdf5"
    with h5py.File(eagle, "w") as f:
        f.create_dataset("GroupNumber", data=np.array([1, 1, 2], dtype=np.int64))
        f.create_dataset("SubGroupNumber", data=np.array([0, 1, 0], dtype=np.int64))
    proc_eagle = _run_bridge("--extract", str(eagle))
    assert proc_eagle.returncode == 0, proc_eagle.stderr
    eagle_out = _strict_json_loads(proc_eagle.stdout)
    assert eagle_out["family"] == "EagleSubfind"
    assert eagle_out["id_column"] == "row_index"
    assert eagle_out["row_ids"] == [0, 1, 2]


def test_shard_fallback_ids_and_missing_shard_error(tmp_path: Path) -> None:
    s1 = tmp_path / "fof_subhalo_tab_099.1.hdf5"
    with h5py.File(s1, "w") as f:
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubhaloSFR", data=np.array([1.0, 2.0], dtype=np.float64))

    # Shard 1 without shard 0 must error instead of colliding on 0..2
    proc_missing = _run_bridge("--extract", str(s1))
    assert proc_missing.returncode == 1
    assert "preceding shard" in proc_missing.stderr

    # With shard 0 present (3 rows), shard 1 receives global IDs [3, 4]
    s0 = tmp_path / "fof_subhalo_tab_099.0.hdf5"
    with h5py.File(s0, "w") as f:
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubhaloSFR", data=np.array([0.1, 0.2, 0.3], dtype=np.float64))

    proc_ok = _run_bridge("--extract", str(s1))
    assert proc_ok.returncode == 0, proc_ok.stderr
    out = _strict_json_loads(proc_ok.stdout)
    assert out["id_column"] == "SubfindID"
    assert out["row_ids"] == [3, 4]


def test_invalid_group_snapshot_errors_and_no_duplicate_f_h2(tmp_path: Path) -> None:
    p = tmp_path / "stellar_circs_snaps.hdf5"
    with h5py.File(p, "w") as f:
        g99 = f.create_group("Snapshot_99")
        g99.create_dataset("SubfindID", data=np.array([1, 2], dtype=np.int64))
        g99.create_dataset("CircAbove07Frac", data=np.array([0.4, 0.7], dtype=np.float64))

    bad_grp = _run_bridge("--extract", str(p), "--group", "DoesNotExist")
    assert bad_grp.returncode == 1
    assert "not found" in bad_grp.stderr

    bad_snap = _run_bridge("--extract", str(p), "--snapshot", "50")
    assert bad_snap.returncode == 1
    assert "not found" in bad_snap.stderr

    hih2 = tmp_path / "hih2_with_fh2.hdf5"
    with h5py.File(hih2, "w") as f:
        f.create_dataset("id_subhalo", data=np.array([1, 2], dtype=np.int64))
        f.create_dataset("m_hi", data=np.array([1e9, 2e9], dtype=np.float64))
        f.create_dataset("m_h2_GK11", data=np.array([1e9, 4e9], dtype=np.float64))
        f.create_dataset("f_h2", data=np.array([0.5, 0.666], dtype=np.float64))

    proc_hi = _run_bridge("--extract", str(hih2))
    assert proc_hi.returncode == 0, proc_hi.stderr
    hi_out = _strict_json_loads(proc_hi.stdout)
    keys = [c["key"] for c in hi_out["columns"]]
    assert keys.count("f_h2") == 1
    assert keys.count("log_mh2_mhi") == 1


def test_detect_family_rejects_generic_substring_collisions_and_supports_camels() -> None:
    mod = _load_bridge_module()
    assert mod._detect_family("generic.hdf5", ["part_type", "mask_0", "valid_out"]) == "GenericTabular"
    assert mod._detect_family("camels_lh_0001.hdf5", ["Omega_m", "A_SN1", "A_AGN1"]) == "CamelsCatalog"
    assert mod._detect_family("custom.hdf5", ["SubhaloGasMetallicity"]) == "TngGroupCatalog"
    assert mod._detect_family("custom.hdf5", ["k_0"]) == "TngClusterCoolCore"
    assert mod._detect_family("custom.hdf5", ["formed_mass_Msun", "mean_SFR_Msun_per_yr"]) == "Fire2Catalog"
    assert mod._detect_family("custom.hdf5", ["caesar_galaxy_index"]) == "CaesarSimba"
