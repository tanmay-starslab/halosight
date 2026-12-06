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


# ---------------------------------------------------------------------------
# Wave 97E: Real-Snapshot HDF5 Benchmark Mode Tests (FIRE-2 / TNG / EAGLE)
# ---------------------------------------------------------------------------


def _write_mock_fire2_gizmo_hdf5(path: Path, n_particles: int = 1024, seed: int = 101) -> dict[str, float]:
    """Create a realistic mock FIRE-2 (GIZMO) HDF5 snapshot with SmoothingLength."""
    h5py = pytest.importorskip("h5py")
    rng = np.random.default_rng(seed)

    h = 0.702
    z = 0.25
    box_code = 60_000.0  # kpc/h
    # Place galaxy halo near (30000, 30000, 30000) kpc/h
    coords = 30_000.0 + rng.normal(0.0, 8.5, size=(n_particles, 3))
    masses = rng.lognormal(mean=0.0, sigma=0.25, size=n_particles) * 7.0e-7  # ~7000 Msun/h in 1e10 Msun/h
    hsml = rng.uniform(0.08, 0.95, size=n_particles)
    metallicity = rng.uniform(0.001, 0.03, size=(n_particles, 11))

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = box_code
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Redshift"] = z
        hdr.attrs["Time"] = 1.0 / (1.0 + z)
        hdr.attrs["UnitLength_in_cm"] = bench.KPC_IN_CM
        hdr.attrs["UnitMass_in_g"] = 1.0e10 * bench.MSUN_IN_G
        hdr.attrs["CompactLevel"] = 1

        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=coords)
        p0.create_dataset("Masses", data=masses)
        p0.create_dataset("SmoothingLength", data=hsml)
        p0.create_dataset("Metallicity", data=metallicity)

    return {"h": h, "z": z, "box_code": box_code, "n": n_particles}


def _write_mock_tng_arepo_hdf5(path: Path, n_particles: int = 1024, seed: int = 202) -> dict[str, float]:
    """Create a realistic mock IllustrisTNG (Arepo) HDF5 snapshot with Density (no SmoothingLength)."""
    h5py = pytest.importorskip("h5py")
    rng = np.random.default_rng(seed)

    h = 0.6774
    z = 0.5
    box_code = 75_000.0  # kpc/h (TNG100)
    coords = 42_000.0 + rng.normal(0.0, 12.0, size=(n_particles, 3))
    masses = rng.lognormal(mean=0.0, sigma=0.3, size=n_particles) * 9.4e-5  # ~1.4e6 Msun in 1e10 Msun/h
    # Realistic Voronoi cell densities in code units (1e10 Msun/h) / (kpc/h)^3
    density = rng.lognormal(mean=-6.5, sigma=1.1, size=n_particles)
    gfm_z = rng.uniform(0.0005, 0.04, size=n_particles)

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = box_code
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Redshift"] = z
        hdr.attrs["Time"] = 1.0 / (1.0 + z)
        hdr.attrs["Git_commit"] = "arepo-tng-mock"

        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=coords)
        p0.create_dataset("Masses", data=masses)
        p0.create_dataset("Density", data=density)
        p0.create_dataset("GFM_Metallicity", data=gfm_z)

    return {"h": h, "z": z, "box_code": box_code, "n": n_particles}


def _write_mock_eagle_gadget_hdf5(path: Path, n_particles: int = 256, seed: int = 303) -> dict[str, float]:
    """Create a realistic mock EAGLE/SIMBA (Gadget) HDF5 snapshot with Mpc/h Units group."""
    h5py = pytest.importorskip("h5py")
    rng = np.random.default_rng(seed)

    h = 0.6777
    z = 0.0
    box_mpc_h = 25.0
    coords_mpc_h = 12.5 + rng.normal(0.0, 0.015, size=(n_particles, 3))  # ~15 kpc/h halo
    masses = rng.uniform(1.0e-4, 2.0e-4, size=n_particles)
    hsml_mpc_h = rng.uniform(0.0005, 0.003, size=n_particles)

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = box_mpc_h
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Redshift"] = z
        hdr.attrs["RunLabel"] = "EAGLE-L0025N0376-mock"

        units = f.create_group("Units")
        units.attrs["UnitLength_in_cm"] = 1000.0 * bench.KPC_IN_CM  # 1 Mpc/h
        units.attrs["UnitMass_in_g"] = 1.0e10 * bench.MSUN_IN_G

        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=coords_mpc_h)
        p0.create_dataset("Masses", data=masses)
        p0.create_dataset("SmoothingLengths", data=hsml_mpc_h)

    return {"h": h, "z": z, "box_mpc_h": box_mpc_h, "n": n_particles}


def test_load_hdf5_fire2_gizmo_smoothing_length_and_unit_scaling(tmp_path: Path):
    h5py = pytest.importorskip("h5py")
    snap = tmp_path / "snap_600_fire2.hdf5"
    info = _write_mock_fire2_gizmo_hdf5(snap, n_particles=512, seed=11)

    ensemble, meta = bench.load_hdf5_gas_particles(snap, center=False)
    assert meta.sim_code == "FIRE-2 / GIZMO"
    assert meta.radius_source == "SmoothingLength"
    assert meta.loaded_particles == 512
    assert meta.total_gas_particles == 512

    a = 1.0 / (1.0 + info["z"])
    expected_len_scale = a / info["h"]
    expected_mass_scale = 1.0e10 / info["h"]
    assert meta.length_scale_kpc == pytest.approx(expected_len_scale, rel=1.0e-12)
    assert meta.mass_scale_msun == pytest.approx(expected_mass_scale, rel=1.0e-12)
    assert meta.box_size_kpc == pytest.approx(info["box_code"] * expected_len_scale, rel=1.0e-12)

    with h5py.File(snap, "r") as f:
        raw_pos = f["PartType0/Coordinates"][:]
        raw_m = f["PartType0/Masses"][:]
        raw_h = f["PartType0/SmoothingLength"][:]

    np.testing.assert_allclose(ensemble.positions_kpc, raw_pos * expected_len_scale, rtol=1.0e-12)
    np.testing.assert_allclose(ensemble.weights_msun, raw_m * expected_mass_scale, rtol=1.0e-12)
    expected_var = (raw_h * expected_len_scale * bench.DEFAULT_HSML_TO_SIGMA) ** 2
    np.testing.assert_allclose(ensemble.covariances_kpc2[:, 0, 0], expected_var, rtol=1.0e-12)
    np.testing.assert_allclose(ensemble.covariances_kpc2[:, 1, 1], expected_var, rtol=1.0e-12)
    np.testing.assert_allclose(ensemble.covariances_kpc2[:, 2, 2], expected_var, rtol=1.0e-12)
    assert np.all(ensemble.covariances_kpc2[:, 0, 1] == 0.0)


def test_load_hdf5_illustristng_arepo_voronoi_radius_and_h_scaling(tmp_path: Path):
    h5py = pytest.importorskip("h5py")
    snap = tmp_path / "snap_067_tng100.hdf5"
    info = _write_mock_tng_arepo_hdf5(snap, n_particles=512, seed=22)

    ensemble, meta = bench.load_hdf5_gas_particles(snap, center=False)
    assert meta.sim_code == "IllustrisTNG / Arepo"
    assert meta.radius_source == "Density (Voronoi effective radius)"
    assert meta.hubble_param == pytest.approx(info["h"], rel=1.0e-12)
    assert meta.redshift == pytest.approx(info["z"], rel=1.0e-12)

    a = 1.0 / (1.0 + info["z"])
    expected_len_scale = a / info["h"]
    expected_mass_scale = 1.0e10 / info["h"]

    with h5py.File(snap, "r") as f:
        raw_m = f["PartType0/Masses"][:]
        raw_rho = f["PartType0/Density"][:]

    expected_r_eff_kpc = np.cbrt(3.0 * raw_m / (4.0 * np.pi * raw_rho)) * expected_len_scale
    expected_var = (expected_r_eff_kpc * bench.DEFAULT_HSML_TO_SIGMA) ** 2
    np.testing.assert_allclose(ensemble.covariances_kpc2[:, 0, 0], expected_var, rtol=1.0e-12)
    np.testing.assert_allclose(ensemble.weights_msun, raw_m * expected_mass_scale, rtol=1.0e-12)


def test_load_hdf5_eagle_simba_mpc_units(tmp_path: Path):
    snap = tmp_path / "snap_028_eagle.hdf5"
    info = _write_mock_eagle_gadget_hdf5(snap, n_particles=256, seed=33)

    ensemble, meta = bench.load_hdf5_gas_particles(snap, center=False)
    assert meta.sim_code == "EAGLE / SIMBA (Gadget)"
    assert meta.radius_source == "SmoothingLengths"
    assert meta.box_size_kpc == pytest.approx(info["box_mpc_h"] * 1000.0 / info["h"], rel=1.0e-12)
    assert ensemble.count == 256
    assert np.all(np.linalg.eigvalsh(ensemble.covariances_kpc2) > 0.0)


@pytest.mark.parametrize("sim_kind", ["fire2", "tng"])
def test_hdf5_benchmark_moment_conservation_below_1e_12(tmp_path: Path, sim_kind: str):
    snap = tmp_path / f"mock_{sim_kind}.hdf5"
    if sim_kind == "fire2":
        _write_mock_fire2_gizmo_hdf5(snap, n_particles=1024, seed=44)
    else:
        _write_mock_tng_arepo_hdf5(snap, n_particles=1024, seed=55)

    report = bench.run_hdf5_benchmark(
        snap,
        ratios=(1.0, 4.0, 16.0, 64.0),
        grid_size=48,
    )
    assert report["schema_version"] == "astro-3dgs-bench-v1"
    assert report["config"]["mode"] == "hdf5"
    assert report["summary"]["moment_conservation_passed"] is True
    assert report["summary"]["max_moment_rel_err"] < 1.0e-12
    assert report["summary"]["cgssplt1_roundtrip_passed"] is True
    assert report["summary"]["cgssplt1_max_mass_rel_err"] < 1.0e-12
    assert report["summary"]["cgssplt1_max_f32_moment_rel_err"] < bench.CGSSPLT1_F32_MOMENT_TOL
    assert len(report["results"]) == 4

    for row in report["results"]:
        assert row["moments"]["mass_rel_err"] < 1.0e-12
        assert row["moments"]["com_rel_err"] < 1.0e-12
        assert row["moments"]["cov_rel_err"] < 1.0e-12
        assert row["projection_2d"]["projected_flux_rel_err"] < 0.05


def test_cli_hdf5_mode_emits_valid_json_and_markdown(tmp_path: Path):
    snap = tmp_path / "snap_tng_cli.hdf5"
    _write_mock_tng_arepo_hdf5(snap, n_particles=800, seed=77)
    json_out = tmp_path / "hdf5_bench.json"
    md_out = tmp_path / "hdf5_bench.md"

    rc = bench.main(
        [
            "--hdf5",
            str(snap),
            "--max-particles",
            "512",
            "--ratios",
            "1",
            "4",
            "16",
            "--grid-size",
            "48",
            "--seed",
            "7",
            "--json-out",
            str(json_out),
            "--md-out",
            str(md_out),
            "--quiet",
        ]
    )
    assert rc == 0

    data = json.loads(json_out.read_text(encoding="utf-8"))
    assert data["config"]["mode"] == "hdf5"
    assert data["snapshot"]["sim_code"] == "IllustrisTNG / Arepo"
    assert data["snapshot"]["total_gas_particles"] == 800
    assert data["snapshot"]["loaded_particles"] == 512
    assert data["summary"]["moment_conservation_passed"] is True
    assert data["summary"]["max_moment_rel_err"] < 1.0e-12

    md_text = md_out.read_text(encoding="utf-8")
    assert "snap_tng_cli.hdf5" in md_text
    assert "IllustrisTNG / Arepo" in md_text
    assert "Density (Voronoi effective radius)" in md_text
    assert "| 512 | 16x |" in md_text


def test_load_hdf5_isolated_non_comoving_skips_a_and_h_scaling(tmp_path: Path):
    h5py = pytest.importorskip("h5py")
    snap = tmp_path / "snap_isolated_gizmo.hdf5"
    rng = np.random.default_rng(88)
    n_particles = 128
    coords = rng.normal(0.0, 5.0, size=(n_particles, 3))
    masses = rng.uniform(1.0e-6, 5.0e-6, size=n_particles)
    hsml = rng.uniform(0.05, 0.3, size=n_particles)

    with h5py.File(snap, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = 100.0
        hdr.attrs["HubbleParam"] = 0.7
        hdr.attrs["Time"] = 0.5  # physical simulation time, not expansion factor
        hdr.attrs["UnitLength_in_cm"] = bench.KPC_IN_CM
        hdr.attrs["UnitMass_in_g"] = 1.0e10 * bench.MSUN_IN_G

        params = f.create_group("Parameters")
        params.attrs["ComovingIntegrationOn"] = 0

        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=coords)
        p0.create_dataset("Masses", data=masses)
        p0.create_dataset("SmoothingLength", data=hsml)

    ensemble, meta = bench.load_hdf5_gas_particles(snap, center=False)
    assert meta.hubble_param == pytest.approx(0.7, rel=1.0e-12)
    assert meta.scale_factor == pytest.approx(1.0, rel=1.0e-12)
    assert meta.redshift == pytest.approx(0.0, abs=1.0e-12)
    assert meta.length_scale_kpc == pytest.approx(1.0, rel=1.0e-12)
    assert meta.mass_scale_msun == pytest.approx(1.0e10, rel=1.0e-12)
    assert meta.box_size_kpc == pytest.approx(100.0, rel=1.0e-12)
    np.testing.assert_allclose(ensemble.positions_kpc, coords, rtol=1.0e-12)
    np.testing.assert_allclose(ensemble.weights_msun, masses * 1.0e10, rtol=1.0e-12)
    expected_var = (hsml * bench.DEFAULT_HSML_TO_SIGMA) ** 2
    np.testing.assert_allclose(ensemble.covariances_kpc2[:, 0, 0], expected_var, rtol=1.0e-12)


def test_hdf5_mode_degrades_gracefully_without_h5py(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys):
    fake_snap = tmp_path / "missing_h5py.hdf5"
    fake_snap.write_bytes(b"")
    monkeypatch.setitem(sys.modules, "h5py", None)

    with pytest.raises(bench.H5pyUnavailableError, match="h5py"):
        bench.load_hdf5_gas_particles(fake_snap)

    rc = bench.main(["--hdf5", str(fake_snap), "--quiet"])
    captured = capsys.readouterr()
    assert rc == 2
    assert "h5py" in captured.err


def test_f09_compute_image_metrics_zero_peak_reference_does_not_raise() -> None:
    ref = np.zeros((8, 8), dtype=np.float64)
    cand = np.full((8, 8), 1.0e-3, dtype=np.float64)
    metrics = bench.compute_image_metrics(ref, cand)
    assert metrics["psnr_db"] is None
    assert np.isfinite(metrics["rel_l2"])
    assert np.isfinite(metrics["projected_flux_rel_err"])


def test_cli_center_flags_and_input_validation(tmp_path: Path) -> None:
    args_center = bench.parse_args(
        [
            "--hdf5",
            "/tmp/snap_600.hdf5",
            "--ratios",
            "1",
            "4",
            "16",
            "64",
            "--center",
            "--json-out",
            str(tmp_path / "out.json"),
        ]
    )
    assert args_center.center is True

    args_no_center = bench.parse_args(["--hdf5", "/tmp/snap_600.hdf5", "--no-center"])
    assert args_no_center.center is False

    args_default = bench.parse_args(["--hdf5", "/tmp/snap_600.hdf5"])
    assert args_default.center is True

    for bad_argv in (
        ["--grid-size", "0"],
        ["--grid-size", "-4"],
        ["--fov-kpc", "0"],
        ["--fov-kpc", "-10"],
        ["--warmup", "-1"],
        ["--repeats", "0"],
        ["--ratios", "0.5"],
        ["--counts", "0"],
    ):
        with pytest.raises(SystemExit) as exc_info:
            bench.parse_args(bad_argv)
        assert exc_info.value.code == 2

    ens = bench.generate_multiphase_galaxy(64, seed=3)
    rot = bench.make_camera_rotation()
    with pytest.raises(ValueError, match="grid_size"):
        bench.project_gaussians_2d(
            ens.positions_kpc, ens.weights_msun, ens.covariances_kpc2, rot, grid_size=0
        )
    with pytest.raises(ValueError, match="fov_kpc"):
        bench.project_gaussians_2d(
            ens.positions_kpc, ens.weights_msun, ens.covariances_kpc2, rot, fov_kpc=0.0
        )
    with pytest.raises(ValueError, match="grid_size"):
        bench.run_benchmark(counts=(64,), ratios=(1.0,), grid_size=0)
    with pytest.raises(ValueError, match="fov_kpc"):
        bench.run_benchmark(counts=(64,), ratios=(1.0,), fov_kpc=-5.0)


def test_environment_provenance_and_warmup_repeat_determinism(tmp_path: Path) -> None:
    report_warm = bench.run_benchmark(
        counts=(400,),
        ratios=(1.0, 4.0),
        grid_size=32,
        seed=17,
        warmup=1,
        repeats=3,
    )
    report_cold = bench.run_benchmark(
        counts=(400,),
        ratios=(1.0, 4.0),
        grid_size=32,
        seed=17,
        warmup=0,
        repeats=1,
    )

    for rep in (report_warm, report_cold):
        env = rep["environment"]
        for key in (
            "platform",
            "system",
            "machine",
            "processor",
            "cpu_model",
            "cpu_count",
            "python_version",
            "numpy_version",
            "omp_num_threads",
            "openblas_num_threads",
            "mkl_num_threads",
        ):
            assert key in env
        assert env["python_version"]
        assert env["numpy_version"]
        # Must serialize cleanly with allow_nan=False
        json.dumps(rep, allow_nan=False)

    assert report_warm["config"]["warmup"] == 1
    assert report_warm["config"]["repeats"] == 3
    for row_a, row_b in zip(report_warm["results"], report_cold["results"]):
        assert row_a["n_splats"] == row_b["n_splats"]
        assert row_a["achieved_ratio"] == row_b["achieved_ratio"]
        assert row_a["moments"] == row_b["moments"]
        assert row_a["cgssplt1_moments"] == row_b["cgssplt1_moments"]
        assert row_a["projection_2d"] == row_b["projection_2d"]
        assert row_a["memory"] == row_b["memory"]

    md = bench.render_markdown_report(report_warm)
    assert "**Environment:**" in md
    assert "warmup=1" in md
    assert "repeats=3" in md

    # HDF5 mode also records environment and respects center flag
    snap = tmp_path / "mock_fire2_env.hdf5"
    _write_mock_fire2_gizmo_hdf5(snap, n_particles=256, seed=5)
    hdf5_centered = bench.run_hdf5_benchmark(snap, ratios=(1.0, 4.0), grid_size=24, center=True)
    hdf5_uncentered = bench.run_hdf5_benchmark(snap, ratios=(1.0, 4.0), grid_size=24, center=False)
    assert "environment" in hdf5_centered
    assert hdf5_centered["config"]["center"] is True
    assert hdf5_uncentered["config"]["center"] is False
    json.dumps(hdf5_centered, allow_nan=False)


def test_markdown_preserves_fractional_target_ratios() -> None:
    report = bench.run_benchmark(
        counts=(300,),
        ratios=(1.0, 1.5, 2.25),
        grid_size=24,
        seed=13,
    )
    md = bench.render_markdown_report(report)
    assert "| 300 | 1x |" in md
    assert "| 300 | 1.5x |" in md
    assert "| 300 | 2.25x |" in md


def test_sub_micro_kpc_scale_parity_with_cgs_core_and_wire_roundtrip() -> None:
    import build_astro_splat_pack as pack_mod

    assert bench.MIN_SIGMA_KPC == pytest.approx(pack_mod.MIN_SCALE_KPC, rel=0.0, abs=0.0)
    assert bench.MIN_SIGMA_KPC == 1.0e-12
    assert bench.MIN_VARIANCE_KPC2 == 1.0e-24

    # Sub-1e-6 kpc scales (1e-9 kpc) must not be clamped up to 1e-6 kpc
    rng = np.random.default_rng(7)
    n = 32
    pos = rng.normal(0.0, 1.0e-7, size=(n, 3))
    weights = np.full(n, 1.0e3, dtype=np.float64)
    sigma = 1.0e-9
    cov = np.broadcast_to(np.eye(3) * (sigma ** 2), (n, 3, 3)).copy()
    rt_pos, rt_w, rt_cov = bench.roundtrip_cgssplt1_quantization(pos, weights, cov)
    rt_sigmas = np.sqrt(np.linalg.eigvalsh(rt_cov))
    np.testing.assert_allclose(rt_sigmas, sigma, rtol=1.0e-5)

    # Cross-verify roundtrip_cgssplt1_quantization against build_astro_splat_pack wire codec
    ensemble = bench.generate_multiphase_galaxy(2000, seed=42)
    orig = bench.compute_global_moments(
        ensemble.positions_kpc, ensemble.weights_msun, ensemble.covariances_kpc2
    )
    lod = bench.merge_octree_lod(ensemble, target_ratio=16.0)
    rt_pos, rt_w, rt_cov = bench.roundtrip_cgssplt1_quantization(
        lod.positions_kpc, lod.weights_msun, lod.covariances_kpc2
    )
    rt_moments = bench.compute_global_moments(rt_pos, rt_w, rt_cov)

    cov_sym = 0.5 * (lod.covariances_kpc2 + np.swapaxes(lod.covariances_kpc2, 1, 2))
    eigvals, eigvecs = np.linalg.eigh(cov_sym)
    neg = np.linalg.det(eigvecs) < 0.0
    if np.any(neg):
        eigvecs = eigvecs.copy()
        eigvecs[neg, :, 0] *= -1.0
    scales = np.sqrt(np.maximum(eigvals, bench.MIN_VARIANCE_KPC2))
    quats = bench._rotation_matrices_to_quats(eigvecs)

    splats = [
        pack_mod.AstroGaussianSplat(
            position_kpc=(float(lod.positions_kpc[i, 0]), float(lod.positions_kpc[i, 1]), float(lod.positions_kpc[i, 2])),
            scale_kpc=(float(scales[i, 0]), float(scales[i, 1]), float(scales[i, 2])),
            quat=(float(quats[i, 0]), float(quats[i, 1]), float(quats[i, 2]), float(quats[i, 3])),
            weight=float(lod.weights_msun[i]),
            temperature_k=1.0e4,
            metallicity_zsun=0.1,
        )
        for i in range(lod.count)
    ]
    header, raw = pack_mod.write_splat_pack_bytes(splats)
    decoded_header, decoded_splats = pack_mod.read_splat_pack(raw)
    assert decoded_header.splat_count == lod.count
    assert decoded_header.payload_crc32 == header.payload_crc32
    assert decoded_header.total_weight == pytest.approx(orig.total_mass, rel=1.0e-12)

    wire_pos = np.array([s.position_kpc for s in decoded_splats], dtype=np.float64)
    wire_w = np.array([s.weight for s in decoded_splats], dtype=np.float64)
    wire_cov = np.array([s.covariance_3d() for s in decoded_splats], dtype=np.float64)
    wire_moments = bench.compute_global_moments(wire_pos, wire_w, wire_cov)

    assert wire_moments.total_mass == pytest.approx(rt_moments.total_mass, rel=1.0e-12)
    np.testing.assert_allclose(wire_moments.center_of_mass, rt_moments.center_of_mass, rtol=1.0e-12, atol=1.0e-12)
    np.testing.assert_allclose(wire_moments.covariance, rt_moments.covariance, rtol=1.0e-12, atol=1.0e-12)




