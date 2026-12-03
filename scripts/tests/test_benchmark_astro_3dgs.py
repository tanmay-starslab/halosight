"""Tests for scripts/benchmark_astro_3dgs.py (Wave 94E Astro-3DGS Benchmark Harness)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import benchmark_astro_3dgs as bench  # noqa: E402


def test_multiphase_galaxy_generator_is_deterministic_and_spd():
    ens_a = bench.generate_multiphase_galaxy(2000, seed=123)
    ens_b = bench.generate_multiphase_galaxy(2000, seed=123)

    assert ens_a.count == 2000
    np.testing.assert_array_equal(ens_a.positions_kpc, ens_b.positions_kpc)
    np.testing.assert_array_equal(ens_a.weights_msun, ens_b.weights_msun)
    np.testing.assert_array_equal(ens_a.covariances_kpc2, ens_b.covariances_kpc2)
    np.testing.assert_array_equal(ens_a.phases, ens_b.phases)

    # All three astrophysical phases (disk, filament, clump) must be populated
    assert set(np.unique(ens_a.phases).tolist()) == {0, 1, 2}
    assert np.all(ens_a.weights_msun > 0.0)
    assert np.isclose(np.sum(ens_a.weights_msun), 1.0e10, rtol=1.0e-12)

    # All intrinsic covariances must be symmetric positive definite
    np.testing.assert_allclose(
        ens_a.covariances_kpc2,
        np.swapaxes(ens_a.covariances_kpc2, 1, 2),
        atol=1.0e-14,
    )
    eigvals = np.linalg.eigvalsh(ens_a.covariances_kpc2)
    assert np.all(eigvals > 0.0)


@pytest.mark.parametrize("ratio", [1.0, 4.0, 16.0, 64.0])
def test_moment_conservation_below_1e_12_across_all_lods(ratio: float):
    ensemble = bench.generate_multiphase_galaxy(10_000, seed=42)
    orig = bench.compute_global_moments(
        ensemble.positions_kpc, ensemble.weights_msun, ensemble.covariances_kpc2
    )
    lod = bench.merge_octree_lod(ensemble, target_ratio=ratio)
    merged = bench.compute_global_moments(
        lod.positions_kpc, lod.weights_msun, lod.covariances_kpc2
    )
    errs = bench.evaluate_moment_conservation(orig, merged)

    assert errs["mass_rel_err"] < 1.0e-12
    assert errs["com_rel_err"] < 1.0e-12
    assert errs["cov_rel_err"] < 1.0e-12
    assert errs["max_moment_rel_err"] < 1.0e-12

    # Merged covariances remain symmetric positive definite
    eigvals = np.linalg.eigvalsh(lod.covariances_kpc2)
    assert np.all(eigvals > 0.0)

    # Achieved compression ratio tracks requested target closely
    assert lod.achieved_ratio == pytest.approx(ratio, rel=0.05)


def test_2d_projection_accuracy_degrades_monotonically_with_compression():
    ensemble = bench.generate_multiphase_galaxy(4000, seed=7)
    rot = bench.make_camera_rotation(inclination_deg=35.0, azimuth_deg=25.0)
    ref = bench.project_gaussians_2d(
        ensemble.positions_kpc,
        ensemble.weights_msun,
        ensemble.covariances_kpc2,
        rotation=rot,
        grid_size=64,
        fov_kpc=70.0,
    )
    assert np.all(np.isfinite(ref))
    assert np.all(ref >= 0.0)
    assert float(np.max(ref)) > 0.0

    rel_l2s = []
    psnrs = []
    for ratio in (4.0, 16.0, 64.0):
        lod = bench.merge_octree_lod(ensemble, target_ratio=ratio)
        cand = bench.project_gaussians_2d(
            lod.positions_kpc,
            lod.weights_msun,
            lod.covariances_kpc2,
            rotation=rot,
            grid_size=64,
            fov_kpc=70.0,
        )
        metrics = bench.compute_image_metrics(ref, cand)
        assert metrics["psnr_db"] is not None
        assert metrics["projected_flux_rel_err"] < 0.02
        rel_l2s.append(metrics["rel_l2"])
        psnrs.append(metrics["psnr_db"])

    # Coarser LOD should have non-decreasing L2 error and strong 4x PSNR (> 25 dB)
    assert rel_l2s[0] <= rel_l2s[1] <= rel_l2s[2]
    assert psnrs[0] > 25.0


def test_memory_footprint_and_voxel_grid_compression_ratios():
    mem = bench.compute_memory_metrics(n_particles=100_000, n_splats=6_250)
    assert mem["splat_bytes"] == 40 + 64 * 6_250
    assert mem["grid_256_f32_mb"] == pytest.approx(64.0)
    assert mem["grid_256_u8_mb"] == pytest.approx(16.0)
    assert mem["vs_grid_256_f32_ratio"] > 150.0
    assert mem["vs_grid_256_u8_ratio"] > 35.0


def test_cli_emits_valid_deterministic_json_and_markdown(tmp_path: Path):
    json_a = tmp_path / "bench_a.json"
    md_a = tmp_path / "bench_a.md"
    json_b = tmp_path / "bench_b.json"

    rc_a = bench.main(
        [
            "--counts",
            "2000",
            "--ratios",
            "1",
            "4",
            "16",
            "--grid-size",
            "48",
            "--seed",
            "99",
            "--json-out",
            str(json_a),
            "--md-out",
            str(md_a),
            "--quiet",
        ]
    )
    rc_b = bench.main(
        [
            "--counts",
            "2000",
            "--ratios",
            "1",
            "4",
            "16",
            "--grid-size",
            "48",
            "--seed",
            "99",
            "--json-out",
            str(json_b),
            "--quiet",
        ]
    )

    assert rc_a == 0
    assert rc_b == 0

    data_a = json.loads(json_a.read_text(encoding="utf-8"))
    data_b = json.loads(json_b.read_text(encoding="utf-8"))

    assert data_a["schema_version"] == "astro-3dgs-bench-v1"
    assert "1D synthetic absorption spectroscopy" in data_a["scientific_boundary"]
    assert data_a["summary"]["moment_conservation_passed"] is True
    assert data_a["summary"]["max_moment_rel_err"] < 1.0e-12
    assert data_a["summary"]["cgssplt1_roundtrip_passed"] is True
    assert data_a["summary"]["cgssplt1_max_mass_rel_err"] < 1.0e-12
    assert data_a["summary"]["cgssplt1_max_f32_moment_rel_err"] < bench.CGSSPLT1_F32_MOMENT_TOL
    assert len(data_a["results"]) == 3

    # All non-timing scientific & memory metrics must be bit-for-bit deterministic
    for row_a, row_b in zip(data_a["results"], data_b["results"]):
        assert row_a["n_splats"] == row_b["n_splats"]
        assert row_a["achieved_ratio"] == row_b["achieved_ratio"]
        assert row_a["moments"] == row_b["moments"]
        assert row_a["cgssplt1_moments"] == row_b["cgssplt1_moments"]
        assert row_a["projection_2d"] == row_b["projection_2d"]
        assert row_a["memory"] == row_b["memory"]

    md_text = md_a.read_text(encoding="utf-8")
    assert "# Astro-3DGS Training-Free Moment-Conserving Hierarchical LOD Benchmark" in md_text
    assert "| 2,000 | 16x |" in md_text
    assert "CGSSPLT1 f32 Err" in md_text
    assert "vs 256^3 f32" in md_text
    assert "PASS" in md_text


def test_cgssplt1_quantization_roundtrip_preserves_f64_mass_and_f32_moments():
    ensemble = bench.generate_multiphase_galaxy(4000, seed=42)
    orig = bench.compute_global_moments(
        ensemble.positions_kpc, ensemble.weights_msun, ensemble.covariances_kpc2
    )
    lod = bench.merge_octree_lod(ensemble, target_ratio=16.0)
    rt_pos, rt_w, rt_cov = bench.roundtrip_cgssplt1_quantization(
        lod.positions_kpc, lod.weights_msun, lod.covariances_kpc2
    )
    rt_moments = bench.compute_global_moments(rt_pos, rt_w, rt_cov)
    errs = bench.evaluate_moment_conservation(orig, rt_moments)

    # CGSSPLT1 stores weight as f64 -> 0th moment remains exact (< 1e-12)
    assert errs["mass_rel_err"] < 1.0e-12
    # position_kpc, scale_kpc, and quat are f32 -> 1st & 2nd moments remain at single-precision floor
    assert errs["com_rel_err"] < bench.CGSSPLT1_F32_MOMENT_TOL
    assert errs["cov_rel_err"] < bench.CGSSPLT1_F32_MOMENT_TOL
    # Reconstructed covariances remain symmetric positive definite
    eigvals = np.linalg.eigvalsh(rt_cov)
    assert np.all(eigvals > 0.0)


def test_exact_analytical_parallel_axis_merging_and_cpu_speed():
    # Analytical check on 16-particle ensemble merged to 1 splat (ratio=16)
    ens = bench.generate_multiphase_galaxy(16, seed=5)
    orig = bench.compute_global_moments(ens.positions_kpc, ens.weights_msun, ens.covariances_kpc2)
    lod_single = bench.merge_octree_lod(ens, target_ratio=16.0)
    assert lod_single.count == 1
    np.testing.assert_allclose(lod_single.weights_msun[0], orig.total_mass, rtol=1.0e-13)
    np.testing.assert_allclose(lod_single.positions_kpc[0], orig.center_of_mass, atol=1.0e-12)
    np.testing.assert_allclose(lod_single.covariances_kpc2[0], orig.covariance, rtol=1.0e-12)

    # Verify zero-training O(N log N) CPU build speed on 20k particles (< 500 ms)
    ens_20k = bench.generate_multiphase_galaxy(20_000, seed=42)
    lod_16x = bench.merge_octree_lod(ens_20k, target_ratio=16.0)
    assert lod_16x.build_time_ms < 500.0
    assert lod_16x.count > 0

