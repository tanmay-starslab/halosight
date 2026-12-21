"""Fast offline edge-case tests for catalog and pack builder scripts in scripts/."""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import json
import math
import subprocess
import sys
import warnings
from pathlib import Path
from typing import Any

import numpy as np
import pytest

SCRIPTS = Path(__file__).resolve().parent.parent


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_edge_test", SCRIPTS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def _strict_json_loads(raw: str) -> Any:
    def _reject_constant(token: str) -> Any:
        raise ValueError(f"Non-RFC-8259 JSON constant encountered: {token}")

    return json.loads(raw, parse_constant=_reject_constant)


def _run(script: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPTS / f"{script}.py"), *args],
        capture_output=True,
        text=True,
        check=False,
    )


# ---------------------------------------------------------------------------
# 1. pack_hybrid_zoom.py
# ---------------------------------------------------------------------------


def test_pack_hybrid_zoom_zero_cells_and_invalid_params(tmp_path: Path) -> None:
    phz = _load("pack_hybrid_zoom")
    pos, h, m, vals, vel, vol = phz.synthetic_cells(16)

    # Zero-row input rejected cleanly
    empty_vals = {k: np.empty(0, dtype=np.float64) for k in phz.LOG_FIELDS}
    with pytest.raises(ValueError, match="zero gas cells"):
        phz.pack(
            np.empty((0, 3)),
            np.empty(0),
            np.empty(0),
            empty_vals,
            np.empty((0, 3)),
            np.empty(0),
            out=str(tmp_path / "empty"),
            manifest=None,
            source={"kind": "test"},
        )

    # Invalid max_brick / max_cells
    with pytest.raises(ValueError, match="positive"):
        phz.octree_bricks(np.array([0, 1], dtype=np.uint64), max_cells=0)
    with pytest.raises(ValueError, match="positive"):
        phz.pack(pos, h, m, vals, vel, vol, out=str(tmp_path / "bad"), manifest=None, source={}, max_brick=0)

    # Invalid quant_log bounds
    with pytest.raises(ValueError, match="finite lo < hi"):
        phz.quant_log(np.array([1.0]), 1.0, 1.0)
    with pytest.raises(ValueError, match="finite lo < hi"):
        phz.quant_log(np.array([1.0]), float("nan"), 1.0)

    # Missing optional/required field
    missing_vals = {k: v for k, v in vals.items() if k != "OVI"}
    with pytest.raises(ValueError, match="missing required fields"):
        phz.pack(pos, h, m, missing_vals, vel, vol, out=str(tmp_path / "miss"), manifest=None, source={})


def test_pack_hybrid_zoom_non_finite_negative_and_f32_overflow(tmp_path: Path) -> None:
    phz = _load("pack_hybrid_zoom")
    pos, h, m, vals, vel, vol = phz.synthetic_cells(16)

    bad_pos = pos.copy()
    bad_pos[0, 1] = float("nan")
    with pytest.raises(ValueError, match="non-finite"):
        phz.pack(bad_pos, h, m, vals, vel, vol, out=str(tmp_path / "nan_pos"), manifest=None, source={})

    bad_m = m.copy()
    bad_m[2] = float("inf")
    with pytest.raises(ValueError, match="non-finite"):
        phz.pack(pos, h, bad_m, vals, vel, vol, out=str(tmp_path / "inf_m"), manifest=None, source={})

    neg_m = m.copy()
    neg_m[1] = -5.0
    with pytest.raises(ValueError, match="non-negative"):
        phz.pack(pos, h, neg_m, vals, vel, vol, out=str(tmp_path / "neg_m"), manifest=None, source={})

    bad_field = dict(vals)
    f0 = vals["OVI"].copy()
    f0[3] = float("inf")
    bad_field["OVI"] = f0
    with pytest.raises(ValueError, match="non-finite"):
        phz.pack(pos, h, m, bad_field, vel, vol, out=str(tmp_path / "inf_f"), manifest=None, source={})

    neg_h = h.copy()
    neg_h[0] = -1.0
    with pytest.raises(ValueError, match="strictly positive"):
        phz.pack(pos, neg_h, m, vals, vel, vol, out=str(tmp_path / "neg_h"), manifest=None, source={})

    neg_v = vol.copy()
    neg_v[0] = 0.0
    with pytest.raises(ValueError, match="strictly positive"):
        phz.pack(pos, h, m, vals, vel, neg_v, out=str(tmp_path / "neg_v"), manifest=None, source={})

    # Finite float64 that overflows to inf in float32
    huge_pos = pos.copy()
    huge_pos[0, 0] = 1.0e40
    with pytest.raises(ValueError, match="float32"):
        phz.pack(huge_pos, h, m, vals, vel, vol, out=str(tmp_path / "ovf_pos"), manifest=None, source={})

    # Manifest with null optional gas/fields/entry values works cleanly
    out_dir = tmp_path / "null_manifest"
    meta = phz.pack(
        pos,
        h,
        m,
        vals,
        vel,
        vol,
        out=str(out_dir),
        manifest={"gas": {"fields": {"OVI": None}}},
        source={"kind": "synthetic"},
        max_brick=8,
    )
    assert meta["n_cells"] == 16
    loaded_meta = _strict_json_loads((out_dir / "pack.json").read_text(encoding="utf-8"))
    assert loaded_meta["n_cells"] == 16


def test_pack_hybrid_zoom_load_cells_and_cli_exit_codes(tmp_path: Path) -> None:
    phz = _load("pack_hybrid_zoom")

    # Mismatched load_cells shapes raise ValueError cleanly
    cdir = tmp_path / "cells"
    cdir.mkdir()
    np.save(cdir / "cells_pos_disk.npy", np.zeros((4, 3)))
    np.save(cdir / "cells_h.npy", np.ones(4))
    np.save(cdir / "cells_m.npy", np.ones(4))
    np.save(cdir / "cells_V_cm3.npy", np.ones(4))
    for k in phz.LOG_FIELDS:
        np.save(cdir / f"cells_{k}.npy", np.ones(3 if k == "HI" else 4))
    vel_path = tmp_path / "vel.npy"
    np.save(vel_path, np.zeros((4, 3)))
    with pytest.raises(ValueError, match="HI"):
        phz.load_cells(str(cdir), str(vel_path))

    # Bad CLI args exit 2
    assert _run("pack_hybrid_zoom", "--synthetic", "-1", "--out", str(tmp_path / "o1")).returncode == 2
    assert _run("pack_hybrid_zoom", "--synthetic", "10", "--max-brick", "0", "--out", str(tmp_path / "o2")).returncode == 2
    assert _run("pack_hybrid_zoom", "--out", str(tmp_path / "o3")).returncode == 2

    # Bad manifest JSON exits 1 without traceback
    bad_man = tmp_path / "bad_manifest.json"
    bad_man.write_text("[]", encoding="utf-8")
    proc_man = _run("pack_hybrid_zoom", "--synthetic", "16", "--manifest", str(bad_man), "--out", str(tmp_path / "o4"))
    assert proc_man.returncode == 1
    assert "ERROR:" in proc_man.stderr
    assert "Traceback" not in proc_man.stderr

    # Missing cells directory exits 1 without traceback
    proc_miss = _run("pack_hybrid_zoom", "--cells", str(tmp_path / "nope"), "--vel", str(vel_path), "--out", str(tmp_path / "o5"))
    assert proc_miss.returncode == 1
    assert "ERROR:" in proc_miss.stderr


# ---------------------------------------------------------------------------
# 2. make_star_gz.py
# ---------------------------------------------------------------------------


def test_make_star_gz_atlas_validation_and_legacy_alpha() -> None:
    msg = _load("make_star_gz")

    for bad_n in (0, -4, True):
        with pytest.raises(ValueError, match="positive integer"):
            msg.atlas_to_raw([np.zeros((16, 64, 4), dtype=np.uint8)], bad_n)

    with pytest.raises(ValueError, match="non-empty"):
        msg.atlas_to_raw([], 4)
    with pytest.raises(ValueError, match="RGBA"):
        msg.atlas_to_raw([np.zeros((16, 64, 3), dtype=np.uint8)], 4)
    with pytest.raises(ValueError, match="uint8"):
        msg.atlas_to_raw([np.zeros((16, 64, 4), dtype=np.float32)], 4)
    with pytest.raises(ValueError, match="missing atlas part"):
        msg.atlas_to_raw([np.zeros((4 * 65, 16 * 65, 4), dtype=np.uint8)], 65)
    with pytest.raises(ValueError, match="too small"):
        msg.atlas_to_raw([np.zeros((8, 8, 4), dtype=np.uint8)], 4)

    # Legacy cube (all alpha == 255) sets alpha=255 where RGB lit and 0 where dark
    n = 2
    part = np.full((4 * n, 16 * n, 4), 0, dtype=np.uint8)
    part[..., 3] = 255
    part[0, 0, :3] = (10, 0, 0)
    raw = msg.atlas_to_raw([part], n)
    assert raw[0, 0, 0, 3] == 255
    assert raw[0, 0, 1, 3] == 0


def test_make_star_gz_rebuild_selftest_and_cli_edges(tmp_path: Path) -> None:
    PIL = pytest.importorskip("PIL.Image")
    msg = _load("make_star_gz")
    msg.selftest()

    with pytest.raises(ValueError, match="webp.paths"):
        msg.rebuild({}, 4, tmp_path)
    with pytest.raises(ValueError, match="raw_sha256"):
        msg.rebuild({"webp": {"paths": ["a.webp"]}}, 4, tmp_path)
    with pytest.raises(ValueError, match="missing atlas WebP"):
        msg.rebuild({"webp": {"paths": ["a.webp"]}, "raw_sha256": "00"}, 4, tmp_path)

    # CLI missing args exits 2
    assert _run("make_star_gz").returncode == 2

    # Valid empty cubes dict exits 0 cleanly; requesting unknown --level exits 1
    empty_man = tmp_path / "empty_man.json"
    empty_man.write_text(json.dumps({"stars": {"cubes": {}}, "levels": {}}), encoding="utf-8")
    assert _run("make_star_gz", str(empty_man), str(tmp_path), str(tmp_path / "out_empty")).returncode == 0
    proc_lvl = _run("make_star_gz", str(empty_man), str(tmp_path), str(tmp_path / "out_empty"), "--level", "S9")
    assert proc_lvl.returncode == 1
    assert "ERROR:" in proc_lvl.stderr

    # Missing stars.cubes / invalid n / missing gz.path exit 1 without traceback
    for name, payload in (
        ("no_stars.json", {"levels": {}}),
        ("bad_n.json", {"stars": {"cubes": {"S1": {"gz": {"path": "x.gz"}, "webp": {"paths": ["p.webp"]}, "raw_sha256": "aa"}}}, "levels": {"S1": {"n": 0}}}),
        ("no_gz.json", {"stars": {"cubes": {"S1": {"webp": {"paths": ["p.webp"]}, "raw_sha256": "aa"}}}, "levels": {"S1": {"n": 2}}}),
    ):
        mp = tmp_path / name
        mp.write_text(json.dumps(payload), encoding="utf-8")
        proc = _run("make_star_gz", str(mp), str(tmp_path), str(tmp_path / "out_bad"))
        assert proc.returncode == 1
        assert "ERROR:" in proc.stderr
        assert "Traceback" not in proc.stderr

    # Round-trip CLI write + sha256 mismatch rejection
    n = 4
    img = np.zeros((4 * n, 16 * n, 4), dtype=np.uint8)
    img[0, 0] = (12, 34, 56, 0)  # RGB under alpha=0 must survive
    img_path = tmp_path / "p0.webp"
    PIL.fromarray(img, "RGBA").save(img_path, lossless=True, exact=True)
    expected = msg.atlas_to_raw([img], n).tobytes()
    sha = hashlib.sha256(expected).hexdigest()
    good_man = tmp_path / "good_man.json"
    good_man.write_text(
        json.dumps(
            {
                "levels": {"S1": {"n": n}},
                "stars": {
                    "cubes": {
                        "S1": {
                            "webp": {"paths": ["p0.webp"]},
                            "raw_sha256": sha,
                            "gz": {"path": "stars/s1.rgba.gz"},
                        }
                    }
                },
            }
        ),
        encoding="utf-8",
    )
    out_dir = tmp_path / "out_good"
    proc_ok = _run("make_star_gz", str(good_man), str(tmp_path), str(out_dir), "--level", "S1")
    assert proc_ok.returncode == 0, proc_ok.stderr
    assert gzip.decompress((out_dir / "stars/s1.rgba.gz").read_bytes()) == expected

    bad_sha_man = tmp_path / "bad_sha.json"
    bad_sha_man.write_text(good_man.read_text(encoding="utf-8").replace(sha, "0" * 64), encoding="utf-8")
    proc_sha = _run("make_star_gz", str(bad_sha_man), str(tmp_path), str(tmp_path / "out_sha"))
    assert proc_sha.returncode != 0
    assert "sha256 mismatch" in proc_sha.stderr


# ---------------------------------------------------------------------------
# 3. tng_catalog_bridge.py
# ---------------------------------------------------------------------------


def test_tng_catalog_bridge_zero_rows_bad_flags_and_edge_cases(tmp_path: Path) -> None:
    h5py = pytest.importorskip("h5py")
    tcb = _load("tng_catalog_bridge")

    # Zero-row catalog extraction (with explicit empty ID dataset + 2D MassTensorEigenVals)
    zero_cat = tmp_path / "zero_catalog.hdf5"
    with h5py.File(zero_cat, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["Time"] = 1.0
        sub = f.create_group("Subhalo")
        sub.create_dataset("SubfindID", data=np.array([], dtype=np.int64))
        sub.create_dataset("SubhaloSFR", data=np.array([], dtype=np.float64))
        sub.create_dataset("MassTensorEigenVals", data=np.empty((0, 3), dtype=np.float64))

    proc_zero = _run("tng_catalog_bridge", "--extract", str(zero_cat))
    assert proc_zero.returncode == 0, proc_zero.stderr
    payload = _strict_json_loads(proc_zero.stdout)
    assert payload["row_count"] == 0
    assert payload["row_ids"] == []
    assert payload["total_rows"] == 0

    # Zero-row catalog without ID dataset
    zero_noid = tmp_path / "zero_noid.hdf5"
    with h5py.File(zero_noid, "w") as f:
        f.create_dataset("SubhaloSFR", data=np.array([], dtype=np.float64))
    out_noid = tcb.extract_hdf5_catalog(str(zero_noid))
    assert out_noid["row_count"] == 0
    assert out_noid["row_ids"] == []

    # Invalid --max-rows and --snapshot exit 2 cleanly
    assert _run("tng_catalog_bridge", "--extract", str(zero_cat), "--max-rows", "0").returncode == 2
    assert _run("tng_catalog_bridge", "--extract", str(zero_cat), "--max-rows", "-5").returncode == 2
    assert _run("tng_catalog_bridge", "--extract", str(zero_cat), "--snapshot", "-1").returncode == 2
    with pytest.raises(ValueError, match="max_rows"):
        tcb.extract_hdf5_catalog(str(zero_cat), max_rows=0)

    # Non-finite HubbleParam/Time fall back to explicit code units; uint photometry avoids wraparound
    cols = tcb._flatten_and_normalize_dataset(
        "SubhaloMass",
        np.array([1.0, 2.0]),
        "TngGroupCatalog",
        {"HubbleParam": float("nan"), "Time": float("inf")},
    )
    assert cols[0][2] == "1e10 Msun/h"
    r_cols = tcb._flatten_and_normalize_dataset(
        "SubhaloHalfmassRad",
        np.array([5.0]),
        "TngGroupCatalog",
        {"HubbleParam": 0.7, "Time": float("nan")},
    )
    assert r_cols[0][2] == "ckpc/h"
    phot_cols = dict((k, v) for k, v, _ in tcb._flatten_and_normalize_dataset(
        "SubhaloStellarPhotometrics",
        np.array([[10, 10, 10, 10, 1, 5, 10, 10]], dtype=np.uint16),
        "TngGroupCatalog",
        {},
    ))
    assert phot_cols["g_minus_r"][0] == pytest.approx(-4.0)

    # Negative mass component does not yield nonsensical f_h2 > 1 or ExSituFrac > 1
    neg_frac = tmp_path / "hih2_neg.hdf5"
    with h5py.File(neg_frac, "w") as f:
        f.create_dataset("id_subhalo", data=np.array([1], dtype=np.int64))
        f.create_dataset("m_hi", data=np.array([-1.0e9], dtype=np.float64))
        f.create_dataset("m_h2_GK11", data=np.array([2.0e9], dtype=np.float64))
        f.create_dataset("StellarMassInSitu", data=np.array([-1.0], dtype=np.float64))
        f.create_dataset("StellarMassExSitu", data=np.array([2.0], dtype=np.float64))
    neg_out = tcb.extract_hdf5_catalog(str(neg_frac))
    neg_cols = {c["key"]: c["values"] for c in neg_out["columns"]}
    assert neg_cols["f_h2"] == [None]
    assert neg_cols["ExSituFrac"] == [None]

    # Truncated merger-tree arrays raise ValueError cleanly; max_nodes <= 0 rejected
    short_tree = tmp_path / "short_tree.hdf5"
    with h5py.File(short_tree, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = float("nan")
        f.create_dataset("SnapNum", data=np.array([99, 98, 97], dtype=np.int64))
        f.create_dataset("Redshift", data=np.array([0.0], dtype=np.float64))
    with pytest.raises(ValueError, match="shorter than SnapNum"):
        tcb.extract_merger_tree(str(short_tree))
    with pytest.raises(ValueError, match="max_nodes"):
        tcb.extract_merger_tree(str(short_tree), max_nodes=0)

    # All-NaN LightRay normalization emits no RuntimeWarning and length mismatch raises ValueError
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        tcb._normalize_length_kpc(np.array([np.nan, np.nan]), "", None)
        tcb._normalize_velocity_kms(np.array([np.nan, np.nan]), "")
    assert not [w for w in caught if "All-NaN" in str(w.message)]

    ragged_ray = tmp_path / "ragged_ray.h5"
    with h5py.File(ragged_ray, "w") as f:
        f.create_dataset("dl", data=np.array([1.0, 2.0, 3.0], dtype=np.float64))
        f.create_dataset("H_nuclei_density", data=np.array([1e-3, 2e-3], dtype=np.float64))
    with pytest.raises(ValueError, match="does not match dl length"):
        tcb.extract_trident_lightray(str(ragged_ray))


# ---------------------------------------------------------------------------
# 4. build_offline_preview_pack.py
# ---------------------------------------------------------------------------


def test_build_offline_preview_pack_zero_entries_and_cli_validation(tmp_path: Path) -> None:
    bopp = _load("build_offline_preview_pack")

    # Empty pack round-trips cleanly as a valid 0-entry CGSPACK1 archive
    empty_pack = tmp_path / "empty.cgspack"
    rep = bopp.build_pack([], empty_pack, target_dim=8, codec="zlib")
    assert rep.entry_count == 0
    vrep = bopp.verify_pack(empty_pack, lookup_iterations=10)
    assert vrep.valid is True
    assert vrep.entry_count == 0
    assert vrep.lookup_iterations == 0

    # Key/dim/raw-shape validation
    with pytest.raises(ValueError, match="strings"):
        bopp.validate_key_parts(None, 0, "density")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="integer"):
        bopp.validate_key_parts("halo", True, "density")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="positive"):
        bopp.generate_synthetic_halo_cube(dim=0)
    with pytest.raises(ValueError, match="channel count"):
        bopp._parse_raw_shape("4,4,4,1")

    # CLI invalid flags return exit code 2 without raw tracebacks
    out_p = str(tmp_path / "out.cgspack")
    bad_cli_cases = [
        ("--verify", str(empty_pack), "--lookup-iters", "0"),
        ("--verify", str(empty_pack), "--lookup-iters", "-3"),
        ("--synthetic", "-1", "--output", out_p),
        ("--synthetic", "1", "--synthetic-dim", "0", "--output", out_p),
        ("--synthetic", "1", "--target-dim", "0", "--output", out_p),
        ("--synthetic", "1", "--target-dim", "70000", "--output", out_p),
        ("--synthetic", "1", "--level", "10", "--output", out_p),
        ("--synthetic", "1", "--level", "-1", "--output", out_p),
        ("--synthetic", "1", "--lod-level", "-1", "--output", out_p),
        ("--synthetic", "1", "--raw-shape", "not_a_shape", "--output", out_p),
    ]
    for args in bad_cli_cases:
        proc = _run("build_offline_preview_pack", *args)
        assert proc.returncode == 2, f"expected exit 2 for {args}, got {proc.returncode}: {proc.stderr}"
        assert "Traceback" not in proc.stderr

    # Invalid manifest entry exits 2 cleanly
    bad_man = tmp_path / "bad_manifest.json"
    bad_man.write_text(json.dumps([{"object_id": "x"}]), encoding="utf-8")
    proc_man = _run("build_offline_preview_pack", "--manifest", str(bad_man), "--output", out_p)
    assert proc_man.returncode == 2
    assert "CGSPACK1 build FAILED" in proc_man.stderr
    assert "Traceback" not in proc_man.stderr

    # Empty .npz with no other inputs exits 2 cleanly
    empty_npz = tmp_path / "empty.npz"
    np.savez(empty_npz)
    proc_empty = _run("build_offline_preview_pack", "--input", str(empty_npz), "--output", out_p)
    assert proc_empty.returncode == 2
    assert "no input volumes" in proc_empty.stderr


# ---------------------------------------------------------------------------
# 5. build_astro_splat_pack.py
# ---------------------------------------------------------------------------


def test_build_astro_splat_pack_edge_cases_and_cli_hygiene(tmp_path: Path) -> None:
    bsp = _load("build_astro_splat_pack")

    # Zero-row particle array and zero-size / all-zero cube return []
    assert bsp.splats_from_particles(np.empty((0, 3)), [], [], [], []) == []
    assert bsp.splats_from_cube(np.empty((0, 2, 2)), 1e5) == []
    assert bsp.splats_from_cube(np.zeros((2, 2, 2)), 1e5) == []
    assert bsp.build_demo_halo_splats(n_gas=0, n_filaments=0, n_dust=0) == []

    # Invalid scale/anisotropy/shear/phase parameters raise SplatFormatError
    pos = np.array([[0.0, 0.0, 0.0]])
    for kwargs in (
        {"min_scale_kpc": float("nan")},
        {"min_scale_kpc": 0.0},
        {"max_anisotropy": float("nan")},
        {"max_anisotropy": 0.5},
        {"shear_v_scale_kms": float("inf")},
        {"shear_v_scale_kms": -1.0},
        {"phases": np.array([99])},
        {"masses_msun": np.array([float("nan")])},
        {"positions_kpc": np.array([[float("inf"), 0.0, 0.0]])},
    ):
        base = dict(
            positions_kpc=pos,
            smoothing_h_kpc=np.array([1.0]),
            masses_msun=np.array([1e6]),
            temps_k=np.array([1e5]),
            metallicities_zsun=np.array([0.3]),
        )
        base.update(kwargs)
        with pytest.raises(bsp.SplatFormatError):
            bsp.splats_from_particles(**base)

    # Cube rejects NaN density, non-finite threshold/origin, invalid opacity/phase (even if all zero)
    zeros = np.zeros((2, 2, 2))
    nan_cube = zeros.copy()
    nan_cube[0, 0, 0] = float("nan")
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(nan_cube, 1e5)
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(zeros, 1e5, density_threshold=float("nan"))
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(zeros, 1e5, origin_kpc=(float("inf"), 0.0, 0.0))
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(zeros, 1e5, opacity_kappa=-1.0)
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(zeros, 1e5, phase=99)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.splats_from_cube(zeros, 1e5, box_size_kpc=True)  # type: ignore[arg-type]
    with pytest.raises(bsp.SplatFormatError):
        bsp.build_demo_halo_splats(n_gas=-1)

    # CLI returns clean nonzero exit codes with no traceback on bad inputs
    missing_npz = tmp_path / "missing_keys.npz"
    np.savez(missing_npz, foo=np.array([1.0]))
    out_splat = tmp_path / "out.cgs-splat"

    proc_part = _run("build_astro_splat_pack", "particles", "--input", str(missing_npz), "--output", str(out_splat))
    assert proc_part.returncode == 1
    assert "ERROR:" in proc_part.stderr and "Traceback" not in proc_part.stderr

    proc_cube = _run("build_astro_splat_pack", "cube", "--input", str(missing_npz), "--output", str(out_splat))
    assert proc_cube.returncode == 1
    assert "ERROR:" in proc_cube.stderr and "Traceback" not in proc_cube.stderr

    empty_cube_npz = tmp_path / "empty_cube.npz"
    np.savez(empty_cube_npz, density_cube=np.zeros((2, 2, 2)))
    proc_temp = _run(
        "build_astro_splat_pack",
        "cube",
        "--input",
        str(empty_cube_npz),
        "--output",
        str(out_splat),
        "--default-temp-k",
        "-5",
    )
    assert proc_temp.returncode == 1
    assert "ERROR:" in proc_temp.stderr and "Traceback" not in proc_temp.stderr

    proc_demo = _run("build_astro_splat_pack", "demo", "--output", str(out_splat), "--n-gas", "-1")
    assert proc_demo.returncode == 1
    assert "ERROR:" in proc_demo.stderr and "Traceback" not in proc_demo.stderr

    bad_pack = tmp_path / "corrupt.cgs-splat"
    bad_pack.write_bytes(b"BAD")
    proc_ver = _run("build_astro_splat_pack", "verify", str(bad_pack))
    assert proc_ver.returncode == 1
    assert "ERROR:" in proc_ver.stderr and "Traceback" not in proc_ver.stderr

    assert math.isfinite(bsp.write_splat_pack_bytes([])[0].total_weight)
