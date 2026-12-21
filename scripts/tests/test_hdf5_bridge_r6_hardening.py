"""Fast offline hardening tests for scripts/hdf5_mmap_bridge.py and scripts/_hdf5_common.py.

Covers:
  1. `_hdf5_common` attribute decoding and strict JSON sanitization edge cases.
  2. EAGLE element-group discovery and `_dataset_cgs_factor` / `_local_scale` edge cases.
  3. Simba/multi-shard `_plan_shard_slices`, `--max-cells` validation, and bbox bounds.
  4. Athena++ AMR detection and empty/missing-field error handling.

Run: python3 -m pytest -q scripts/tests/test_hdf5_bridge_r6_hardening.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import types
from pathlib import Path
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import _hdf5_common as common  # noqa: E402
import hdf5_mmap_bridge as bridge  # noqa: E402


class _ContainsGetItemOnly:
    """Minimal mapping without `.get()` to mirror stripped-down HDF5 wrappers."""

    def __init__(self, data: dict):
        self._data = data

    def __contains__(self, key):
        return key in self._data

    def __getitem__(self, key):
        return self._data[key]

    def keys(self):
        return self._data.keys()


class _FakeDset:
    def __init__(self, attrs=None, shape=(4,)):
        self.attrs = attrs
        self.shape = shape


class _FakeGroup(_ContainsGetItemOnly):
    pass


# ---------------------------------------------------------------------------
# 1. _hdf5_common helpers
# ---------------------------------------------------------------------------


def test_hdf5_common_missing_or_none_attrs_and_bytes_sanitization():
    assert common._attr_str(None, "Missing", "fallback") == "fallback"
    assert common._attr_str(123, "Missing", "fallback") == "fallback"
    assert common._attr_str({"Name": b"  eagle \xff "}, "Name", "") == "eagle \ufffd"
    assert common._attr_str(_ContainsGetItemOnly({"Run": "simba"}), "Run", "") == "simba"

    assert common._attr_float(None, "HubbleParam", 0.7) == 0.7
    assert common._attr_float(123, "HubbleParam", 0.7) == 0.7
    assert common._attr_float({"H": float("nan")}, "H", 0.6774) == 0.6774
    assert common._attr_float({"H": float("inf")}, "H", 0.6774) == 0.6774
    assert common._attr_float({"H": []}, "H", 0.6774) == 0.6774
    assert common._attr_float({"H": [1.25, 2.5]}, "H", 0.0) == 1.25

    sanitized = common._sanitize_json(
        {
            "ok": 1.5,
            "nan": float("nan"),
            "inf": float("-inf"),
            "bytes": b"athena\xff",
            "nested": (bytearray(b"simba"), float("inf"), True),
        }
    )
    assert sanitized == {
        "ok": 1.5,
        "nan": None,
        "inf": None,
        "bytes": "athena\ufffd",
        "nested": ["simba", None, True],
    }
    encoded = json.dumps(sanitized, allow_nan=False)
    assert '"bytes": "athena' in encoded


# ---------------------------------------------------------------------------
# 2. EAGLE element-group discovery & _dataset_cgs_factor edge cases
# ---------------------------------------------------------------------------


def test_eagle_element_group_discovery_edge_cases():
    assert bridge._find_eagle_element_group(None) is None
    assert bridge._find_eagle_element_group(object()) is None
    assert bridge._eagle_element_dset(None, "Oxygen") == (None, None)
    assert bridge._eagle_element_dset({}, "") == (None, None)

    o_dset = _FakeDset({"CGSConversionFactor": 1.0})
    fe_dset = _FakeDset({"CGSConversionFactor": 1.0})

    # Works on mappings without `.get()`, fixing previous asymmetry with `_find_eagle_element_group`
    pt0_no_get = _ContainsGetItemOnly(
        {
            "SmoothedElementAbundance": _FakeGroup({"Oxygen": o_dset}),
            "ElementAbundance": _FakeGroup({"Iron": fe_dset}),
        }
    )
    assert bridge._find_eagle_element_group(pt0_no_get) is pt0_no_get["SmoothedElementAbundance"]
    assert bridge._eagle_element_dset(pt0_no_get, "Oxygen") == (o_dset, "SmoothedElementAbundance")
    assert bridge._eagle_element_dset(pt0_no_get, "Iron") == (fe_dset, "ElementAbundance")
    assert bridge._eagle_element_dset(pt0_no_get, "Carbon") == (None, None)

    # Empty SmoothedElementAbundance falls back to populated ElementAbundance
    pt0_empty_smoothed = {
        "SmoothedElementAbundance": _FakeGroup({}),
        "ElementAbundance": _FakeGroup({"Oxygen": o_dset}),
    }
    assert bridge._find_eagle_element_group(pt0_empty_smoothed) is pt0_empty_smoothed["ElementAbundance"]
    assert bridge._eagle_element_dset(pt0_empty_smoothed, "Oxygen") == (o_dset, "ElementAbundance")

    # Dataset shadowing group name & nested subgroup shadowing element dataset are skipped
    pt0_shadowed = {
        "SmoothedElementAbundance": _FakeDset({}),
        "ElementAbundance": _FakeGroup(
            {
                "Oxygen": _FakeGroup({"nested": o_dset}),
                "Iron": fe_dset,
            }
        ),
    }
    assert bridge._find_eagle_element_group(pt0_shadowed) is pt0_shadowed["ElementAbundance"]
    assert bridge._eagle_element_dset(pt0_shadowed, "Oxygen") == (None, None)
    assert bridge._eagle_element_dset(pt0_shadowed, "Iron") == (fe_dset, "ElementAbundance")


def test_dataset_cgs_factor_and_local_scale_edge_cases():
    assert bridge._dataset_cgs_factor(None, 0.5, 0.7) is None
    assert bridge._dataset_cgs_factor(_FakeDset(None), 0.5, 0.7) is None
    assert bridge._dataset_cgs_factor(_FakeDset({}), 0.5, 0.7) is None
    assert bridge._dataset_cgs_factor(_FakeDset(object()), 0.5, 0.7) is None

    # Mapping without `.get()`
    d_no_get = _FakeDset(
        _ContainsGetItemOnly(
            {
                "CGSConversionFactor": 1.0e5,
                "aexp-scale-exponent": 0.5,
                "h-scale-exponent": -1.0,
            }
        )
    )
    assert bridge._dataset_cgs_factor(d_no_get, 0.25, 0.5) == pytest.approx(1.0e5 * 0.5 / 0.5)

    # Zero, negative, non-finite CGS factor
    for bad_cgs in (0.0, -1.0, float("nan"), float("inf"), "bad"):
        assert bridge._dataset_cgs_factor(_FakeDset({"CGSConversionFactor": bad_cgs}), 0.5, 0.7) is None

    # Bad scale factor `a` or Hubble `h` with nonzero exponents must not raise or return complex
    d_exp = _FakeDset({"CGSConversionFactor": 10.0, "aexp-scale-exponent": -3.0, "h-scale-exponent": 2.0})
    for bad_a, bad_h in ((0.0, 0.7), (-0.5, 0.7), (float("nan"), 0.7), (0.5, 0.0), (0.5, -0.7), (True, 0.7)):
        assert bridge._dataset_cgs_factor(d_exp, bad_a, bad_h) is None

    # Zero exponents tolerate zero scale factor without crashing
    d_zero_exp = _FakeDset({"CGSConversionFactor": 4.2, "aexp-scale-exponent": 0.0, "h-scale-exponent": 0.0})
    assert bridge._dataset_cgs_factor(d_zero_exp, 0.0, 0.0) == pytest.approx(4.2)

    # Overflow returns None
    d_ovf = _FakeDset({"CGSConversionFactor": 1.0e300, "aexp-scale-exponent": -100.0})
    assert bridge._dataset_cgs_factor(d_ovf, 1.0e-10, 0.7) is None

    # NaN primary exponent falls back to alias exponent; SWIFT keys still work
    d_alias = _FakeDset(
        {
            "Conversion factor to CGS (not including cosmological corrections)": 2.0,
            "aexp-scale-exponent": float("nan"),
            "a-scale exponent": 1.0,
            "h-scale exponent": -1.0,
        }
    )
    assert bridge._dataset_cgs_factor(d_alias, 0.5, 0.8) == pytest.approx(2.0 * 0.5 / 0.8)

    # _local_scale guards bad denom / overflow
    assert bridge._local_scale(d_zero_exp, 1.0, 1.0, 0.0, 9.9) == 9.9
    assert bridge._local_scale(d_zero_exp, 1.0, 1.0, -2.0, 9.9) == 9.9
    assert bridge._local_scale(d_zero_exp, 1.0, 1.0, float("nan"), 9.9) == 9.9
    assert bridge._local_scale(d_zero_exp, 1.0, 1.0, True, 9.9) == 9.9
    assert bridge._local_scale(d_zero_exp, 1.0, 1.0, 2.0, 9.9) == pytest.approx(2.1)


# ---------------------------------------------------------------------------
# 3. _plan_shard_slices, max_cells validation, and bbox bounds
# ---------------------------------------------------------------------------


def test_plan_shard_slices_bounds_and_ranges():
    assert bridge._plan_shard_slices(0, 100, 1) == []
    assert bridge._plan_shard_slices(-10, 100, 1) == []
    assert bridge._plan_shard_slices(0, None, 1, ranges=[(0, 100)]) == []

    # Zero/negative target_for_shard returns empty instead of reading 1 row
    assert bridge._plan_shard_slices(10_000, 0, 20, chunked=True) == []
    assert bridge._plan_shard_slices(10_000, -50, 20, chunked=True) == []
    assert bridge._plan_shard_slices(10_000, 0, 2, chunked=False) == []

    # Zero/negative step is clamped to >= 1 in BOTH ranges and stride paths
    assert bridge._plan_shard_slices(100, None, 0, ranges=[(10, 40)]) == [(10, 40, 1)]
    assert bridge._plan_shard_slices(100, None, -3, ranges=[(10, 40)]) == [(10, 40, 1)]
    assert bridge._plan_shard_slices(100, None, 0, chunked=False) == [(0, 100, 1)]
    assert bridge._plan_shard_slices(100, None, -5, chunked=False) == [(0, 100, 1)]

    # Inverted or out-of-bounds brick ranges produce empty output safely
    assert bridge._plan_shard_slices(100, None, 1, ranges=[(80, 20), (120, 200), (-50, 0)]) == []

    # Negative/large phase stays inside [0, step) and returns [] when phase >= n_sh
    assert bridge._plan_shard_slices(5, None, 10, chunked=False, phase=7) == []
    assert bridge._plan_shard_slices(10, None, 4, chunked=False, phase=-1) == [(3, 10, 4)]


@pytest.mark.parametrize("bad_max", [0, -1, -100, True, False, 10.5, "10", b"10"])
def test_validate_max_cells_rejects_invalid_values(bad_max):
    with pytest.raises(ValueError, match="max_cells"):
        bridge._validate_max_cells(bad_max)


def test_validate_max_cells_accepts_none_and_positive_ints():
    assert bridge._validate_max_cells(None) is None
    assert bridge._validate_max_cells(1) == 1
    assert bridge._validate_max_cells(50_000) == 50_000


def test_main_and_bridge_worker_reject_zero_and_negative_max_cells(tmp_path: Path, capsys):
    snap = tmp_path / "dummy.hdf5"
    snap.write_bytes(b"")
    for flag_val in ("0", "-5"):
        argv = ["hdf5_mmap_bridge.py", str(snap), "--max-cells", flag_val]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(
            bridge, "load_parttype0_multifile"
        ) as loader:
            rc = bridge.main()
        assert rc == 1
        loader.assert_not_called()
        assert "must be a positive integer" in capsys.readouterr().err

    # Verify persistent --bridge-worker also rejects invalid max_cells cleanly
    worker_reqs = (
        json.dumps({"op": "load", "snapshot": str(snap), "max_cells": 0})
        + "\n"
        + json.dumps({"op": "load", "snapshot": str(snap), "max_cells": -5})
        + "\n"
        + json.dumps({"op": "load", "snapshot": str(snap), "max_cells": True})
        + "\n"
        + json.dumps({"op": "load", "snapshot": str(snap), "max_cells": 1.5})
        + "\n"
        + json.dumps({"op": "shutdown"})
        + "\n"
    )
    res = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "hdf5_mmap_bridge.py"), "--bridge-worker"],
        input=worker_reqs.encode("utf-8"),
        capture_output=True,
        timeout=30,
        check=True,
    )
    lines = [ln for ln in res.stdout.decode("utf-8", errors="replace").splitlines() if ln.strip().startswith("{")]
    assert len(lines) >= 4
    for ln in lines[:4]:
        resp = json.loads(ln)
        assert resp["ok"] is False
        assert "must be a positive integer" in resp["error"]

    # Also verify direct call guards
    np = pytest.importorskip("numpy")
    with pytest.raises(ValueError, match="max_stars"):
        bridge._load_stars_multifile(
            [str(snap)], 1.0, 1.0, 1.0, 1.0, 1.0, np.zeros(3), np.zeros(3), np.eye(3), max_stars=0
        )
    with pytest.raises(ValueError, match="max_cells"):
        bridge.load_parttype0_multifile(str(snap), max_cells=-3)
    with pytest.raises(ValueError, match="max_cells"):
        bridge.amr_cells_from_yt(object(), code_type=5, max_cells=0)


def test_bbox_inversion_and_nonfinite_box_bounds():
    pytest.importorskip("numpy")
    with pytest.raises(ValueError, match="expected 6 coordinates"):
        bridge._bbox_center_and_extent((0.0, 0.0, 0.0, 1.0), 0.0)
    with pytest.raises(ValueError, match="periodic_box"):
        bridge._bbox_center_and_extent((0.0, 0.0, 0.0, 1.0, 1.0, 1.0), float("nan"))
    with pytest.raises(ValueError, match="non-periodic bbox"):
        bridge._bbox_center_and_extent((10.0, 0.0, 0.0, 5.0, 10.0, 10.0), 0.0)

    # Periodic wraparound (`min > max`) remains intact
    centre, half, span = bridge._bbox_center_and_extent((90.0, 10.0, 10.0, 10.0, 20.0, 20.0), 100.0)
    assert list(centre) == pytest.approx([0.0, 15.0, 15.0])
    assert list(half) == pytest.approx([10.0, 5.0, 5.0])
    assert list(span) == pytest.approx([20.0, 10.0, 10.0])

    # Non-finite domain width in _yt_periodic_bbox_boxes rejects inverted bbox cleanly
    with pytest.raises(ValueError, match="Invalid bbox on axis 0"):
        bridge._yt_periodic_bbox_boxes(
            (10.0, 0.0, 0.0, 5.0, 10.0, 10.0),
            [0.0, 0.0, 0.0],
            [10.0, 10.0, 10.0],
            [float("nan"), 10.0, 10.0],
            [True, False, False],
        )


# ---------------------------------------------------------------------------
# 4. Athena++ AMR detection & empty/missing-field error handling
# ---------------------------------------------------------------------------


def test_detect_sim_code_handles_none_attrs_and_non_string_keys():
    class _WeirdFile(dict):
        attrs = None

    assert bridge.detect_sim_code(_WeirdFile({123: {}})) == ("Generic", 1)
    assert bridge.detect_sim_code(_WeirdFile({"Header": _FakeDset(None), "PartType0": _FakeDset(None)})) == (
        "Generic",
        1,
    )


def _valid_athena_attrs(**overrides):
    attrs = {
        "RootGridX1": [-1.0, 1.0, 1.0],
        "RootGridX2": [-1.0, 1.0, 1.0],
        "RootGridX3": [-1.0, 1.0, 1.0],
        "RootGridSize": [16, 8, 8],
        "MeshBlockSize": [8, 8, 8],
        "NumMeshBlocks": 2,
        "DatasetNames": [b"prim"],
        "VariableNames": [b"rho", b"press"],
        "Coordinates": b"cartesian",
        "Time": 1.5,
        "NumCycles": 10,
        "MaxLevel": 0,
    }
    attrs.update(overrides)
    return attrs


def test_inspect_athena_pp_valid_and_malformed_attrs(tmp_path: Path):
    dump = tmp_path / "blast.out1.00001.athdf"
    dump.write_bytes(b"placeholder")

    manifest = bridge.inspect_athena_pp(str(dump), _valid_athena_attrs(), 0.0)
    assert manifest["sim_code"] == "Athena++"
    assert manifest["gas_count"] == 2 * 8 * 8 * 8
    assert manifest["gas_fields"] == ["rho", "press"]
    assert manifest["datasets"] == ["prim"]
    assert "athena_units.json" in manifest["units_error"]

    # Non-finite Time/NumCycles/MaxLevel degrade cleanly to 0 rather than crashing or emitting NaN
    nan_manifest = bridge.inspect_athena_pp(
        str(dump),
        _valid_athena_attrs(Time=float("nan"), NumCycles=float("inf"), MaxLevel=float("nan")),
        0.0,
    )
    assert nan_manifest["time_code"] == 0.0
    assert nan_manifest["cycle"] == 0
    assert nan_manifest["max_level"] == 0

    bad_cases = [
        (None, "no readable root attributes"),
        ({k: v for k, v in _valid_athena_attrs().items() if k != "RootGridX3"}, "RootGridX3"),
        (_valid_athena_attrs(RootGridX1=[-1.0, 1.0]), "needs 3 entries"),
        (_valid_athena_attrs(RootGridX2=[-1.0, float("nan"), 1.0]), "finite numbers"),
        (_valid_athena_attrs(MeshBlockSize=[8, 8]), "MeshBlockSize"),
        (_valid_athena_attrs(MeshBlockSize=[8, 0, 8]), "MeshBlockSize"),
        (_valid_athena_attrs(MeshBlockSize=[8, True, 8]), "MeshBlockSize"),
        (_valid_athena_attrs(RootGridSize=[16, -8, 8]), "RootGridSize"),
        (_valid_athena_attrs(NumMeshBlocks=-1), "NumMeshBlocks"),
        (_valid_athena_attrs(VariableNames=[]), "must not be empty"),
        (_valid_athena_attrs(VariableNames=[b"  ", ""]), "no field names"),
        (_valid_athena_attrs(VariableNames=b"rho"), "must be a sequence"),
        (_valid_athena_attrs(DatasetNames=[]), "must not be empty"),
    ]
    for bad_attrs, pattern in bad_cases:
        with pytest.raises(ValueError, match=pattern):
            bridge.inspect_athena_pp(str(dump), bad_attrs, 0.0)


def test_load_amr_via_yt_empty_fields_and_particle_types_messages(tmp_path: Path):
    dump = tmp_path / "empty_amr.bin"
    dump.write_bytes(b"")

    class _FakeParticleIndex:
        pass

    class _FakeDs:
        dimensionality = 3
        geometry = "cartesian"
        derived_field_list = []
        field_list = []
        _sph_ptypes = ()
        particle_types_raw = ()

        def __init__(self, index):
            self.index = index
            self.dataset_type = "mock_amr"

    yt_mod = types.ModuleType("yt")
    yt_mod.__version__ = "0.0-mock"
    yt_mod.set_log_level = lambda _lvl: None
    yt_exc_pkg = types.ModuleType("yt.utilities")
    yt_exc_mod = types.ModuleType("yt.utilities.exceptions")
    yt_exc_mod.YTAmbiguousDataType = type("YTAmbiguousDataType", (Exception,), {})
    yt_exc_mod.YTUnidentifiedDataType = type("YTUnidentifiedDataType", (Exception,), {})
    yt_geom_pkg = types.ModuleType("yt.geometry")
    yt_pgh_mod = types.ModuleType("yt.geometry.particle_geometry_handler")
    yt_pgh_mod.ParticleIndex = _FakeParticleIndex

    fake_modules = {
        "yt": yt_mod,
        "yt.utilities": yt_exc_pkg,
        "yt.utilities.exceptions": yt_exc_mod,
        "yt.geometry": yt_geom_pkg,
        "yt.geometry.particle_geometry_handler": yt_pgh_mod,
    }

    yt_mod.load = lambda _p: _FakeDs(index=object())
    with mock.patch.dict(sys.modules, fake_modules):
        with pytest.raises(ValueError, match=r"fields on disk: none"):
            bridge.load_amr_via_yt(str(dump))

    yt_mod.load = lambda _p: _FakeDs(index=_FakeParticleIndex())
    with mock.patch.dict(sys.modules, fake_modules):
        with pytest.raises(ValueError, match=r"particle types: none"):
            bridge.load_amr_via_yt(str(dump))


def test_optional_h5py_latest_athena_dump_handles_nan_time(tmp_path: Path):
    h5py = pytest.importorskip("h5py")
    for name, t_val, cyc in (
        ("run.00001.athdf", float("nan"), 5),
        ("run.00002.athdf", 2.0, 10),
        ("run.00003.athdf", 2.0, 20),
    ):
        p = tmp_path / name
        with h5py.File(p, "w") as f:
            for k, v in _valid_athena_attrs(Time=t_val, NumCycles=cyc).items():
                f.attrs[k] = v

    assert Path(bridge._latest_athena_dump(str(tmp_path))).name == "run.00003.athdf"


def test_bridge_standalone_fallback_matches_hdf5_common_for_none_and_bytes():
    # Ensure `_hdf5_common` and the standalone fallback stay consistent via source inspection
    src = (SCRIPTS_DIR / "hdf5_mmap_bridge.py").read_text(encoding="utf-8")
    assert "isinstance(obj, (bytes, bytearray)):" in src
    assert 'not hasattr(val_or_attrs, "__contains__")' in src
