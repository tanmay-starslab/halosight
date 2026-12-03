"""Tests for Astro-3DGS CGSSPLT1 pack builder and exact analytical 1D sightlines."""

from __future__ import annotations

import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_astro_splat_pack as bsp  # noqa: E402


def _trapz(y: np.ndarray, x: np.ndarray) -> float:
    fn = getattr(np, "trapezoid", None) or np.trapz
    return float(fn(y, x))


def _orthonormal_basis(direction: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    d = np.asarray(direction, dtype=np.float64)
    d = d / np.linalg.norm(d)
    ref = np.array([1.0, 0.0, 0.0]) if abs(d[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    e1 = np.cross(d, ref)
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(d, e1)
    e2 /= np.linalg.norm(e2)
    return e1, e2, d


# ---------------------------------------------------------------------------
# 1. Exact Mass Conservation (Particles & 3D Cubes)
# ---------------------------------------------------------------------------


def test_particles_isotropic_and_anisotropic_mass_conservation() -> None:
    rng = np.random.default_rng(123)
    n = 64
    pos = rng.uniform(-50.0, 50.0, size=(n, 3))
    hsml = rng.uniform(0.5, 8.0, size=n)
    masses = rng.lognormal(mean=math.log(1.0e7), sigma=1.1, size=n)
    temps = rng.uniform(1.0e4, 2.0e6, size=n)
    metals = rng.uniform(0.05, 1.5, size=n)
    vels = rng.normal(0.0, 180.0, size=(n, 3))

    iso_splats = bsp.splats_from_particles(pos, hsml, masses, temps, metals)
    aniso_splats = bsp.splats_from_particles(
        pos, hsml, masses, temps, metals, velocities_kms=vels, max_anisotropy=3.0
    )

    expected_mass = float(np.sum(masses))
    assert math.isclose(sum(s.weight for s in iso_splats), expected_mass, rel_tol=1e-14)
    assert math.isclose(sum(s.weight for s in aniso_splats), expected_mass, rel_tol=1e-14)

    # Velocity-shear elongation preserves ellipsoid volume sx * sy * sz == s0^3
    for iso, aniso in zip(iso_splats, aniso_splats):
        v_iso = iso.scale_kpc[0] * iso.scale_kpc[1] * iso.scale_kpc[2]
        v_aniso = aniso.scale_kpc[0] * aniso.scale_kpc[1] * aniso.scale_kpc[2]
        assert math.isclose(v_aniso, v_iso, rel_tol=1e-12)


def test_particles_explicit_covariance_roundtrip_and_mass_conservation() -> None:
    rng = np.random.default_rng(7)
    n = 12
    pos = rng.normal(0.0, 20.0, size=(n, 3))
    masses = rng.uniform(1.0e6, 5.0e7, size=n)
    covs = np.empty((n, 3, 3), dtype=np.float64)
    for i in range(n):
        axis = rng.normal(size=3)
        q = bsp.quat_from_axis_angle(axis, float(rng.uniform(0.0, 2.0 * math.pi)))
        r = bsp.quat_to_rotation_matrix(q)
        scales = np.sort(rng.uniform(0.4, 6.0, size=3))[::-1]
        covs[i] = (r * (scales**2)[np.newaxis, :]) @ r.T

    splats = bsp.splats_from_particles(
        pos, 1.0, masses, 1.0e5, 0.3, covariances_kpc2=covs
    )
    assert math.isclose(sum(s.weight for s in splats), float(np.sum(masses)), rel_tol=1e-14)
    for sp, expected_cov in zip(splats, covs):
        np.testing.assert_allclose(sp.covariance_3d(), expected_cov, rtol=1e-11, atol=1e-11)


def test_cube_to_splats_exact_mass_conservation() -> None:
    rng = np.random.default_rng(99)
    nx, ny, nz = 8, 6, 5
    box = (80.0, 60.0, 50.0)
    dx, dy, dz = box[0] / nx, box[1] / ny, box[2] / nz
    voxel_vol = dx * dy * dz

    dens = rng.uniform(0.0, 1.0e5, size=(nx, ny, nz))
    dens[0, :, :] = 0.0  # ensure zero voxels are skipped cleanly
    temps = rng.uniform(1.0e4, 5.0e6, size=(nx, ny, nz))
    metals = rng.uniform(0.1, 1.0, size=(nx, ny, nz))

    splats = bsp.splats_from_cube(dens, temps, metals, box_size_kpc=box)
    expected_mass = float(np.sum(dens) * voxel_vol)
    assert len(splats) == int(np.count_nonzero(dens > 0.0))
    assert math.isclose(sum(s.weight for s in splats), expected_mass, rel_tol=1e-14)

    # Also verify density_is_mass=True mode
    splats_m = bsp.splats_from_cube(
        dens, temps, metals, box_size_kpc=box, density_is_mass=True
    )
    assert math.isclose(sum(s.weight for s in splats_m), float(np.sum(dens)), rel_tol=1e-14)


# ---------------------------------------------------------------------------
# 2. Exact Analytical 1D Ray-Gaussian Sightline & 2D Column Conservation
# ---------------------------------------------------------------------------


def test_analytical_1d_sightline_matches_direct_3d_gaussian_pointwise() -> None:
    q = bsp.quat_from_axis_angle((0.3, -0.7, 0.65), 1.17)
    splat = bsp.AstroGaussianSplat(
        position_kpc=(3.5, -2.2, 4.1),
        scale_kpc=(5.2, 1.8, 0.9),
        quat=q,
        weight=2.5e8,
        temperature_k=3.5e5,
        metallicity_zsun=0.45,
        opacity_kappa=0.0,
        phase=bsp.SplatPhase.FILAMENT,
    )
    origin = np.array([-4.0, 1.5, -18.0])
    direction = np.array([0.35, -0.25, 0.90])
    d_hat = direction / np.linalg.norm(direction)
    s_grid = np.linspace(-25.0, 55.0, 2001)

    res = bsp.extract_analytical_1d_sightline([splat], origin, d_hat, s_kpc=s_grid)
    assert res.n_intersected_splats == 1

    # Direct 3D evaluation using explicit matrix inverse Sigma^{-1}
    sigma = splat.covariance_3d()
    inv_sigma = np.linalg.inv(sigma)
    det_sigma = np.linalg.det(sigma)
    norm_3d = splat.weight / (((2.0 * math.pi) ** 1.5) * math.sqrt(det_sigma))
    mu = np.array(splat.position_kpc)
    pts = origin[np.newaxis, :] + s_grid[:, np.newaxis] * d_hat[np.newaxis, :]
    diff = pts - mu[np.newaxis, :]
    quad = np.einsum("ni,ij,nj->n", diff, inv_sigma, diff)
    direct_rho = norm_3d * np.exp(-0.5 * quad)

    np.testing.assert_allclose(res.rho_msun_per_kpc3, direct_rho, rtol=1e-12, atol=1e-12)

    # Exact integral matches high-resolution trapezoidal quadrature
    quad_col = _trapz(res.rho_msun_per_kpc3, s_grid)
    assert math.isclose(res.total_column_msun_per_kpc2, quad_col, rel_tol=1e-10)
    assert math.isclose(res.segment_column_msun_per_kpc2, quad_col, rel_tol=1e-10)

    # Shifting origin along the ray leaves total column density identically invariant
    shifted = bsp.extract_analytical_1d_sightline(
        [splat], origin + 17.3 * d_hat, d_hat, s_kpc=s_grid - 17.3
    )
    assert math.isclose(
        shifted.total_column_msun_per_kpc2, res.total_column_msun_per_kpc2, rel_tol=1e-14
    )

    # Descending, duplicate, or non-finite sample grids are rejected
    with pytest.raises(bsp.SplatFormatError):
        bsp.extract_analytical_1d_sightline([splat], origin, d_hat, s_kpc=s_grid[::-1])
    with pytest.raises(bsp.SplatFormatError):
        bsp.extract_analytical_1d_sightline([splat], origin, d_hat, s_kpc=np.array([0.0, 1.0, 1.0]))
    with pytest.raises(bsp.SplatFormatError):
        bsp.extract_analytical_1d_sightline([splat], origin, d_hat, s_kpc=np.array([0.0, float("nan")]))


def test_analytical_1d_column_density_exact_2d_mass_conservation() -> None:
    """Verify iint N(x, y) dx dy == M_total for rotated anisotropic 3D Gaussians."""
    splats = [
        bsp.AstroGaussianSplat(
            position_kpc=(1.2, -0.8, 0.5),
            scale_kpc=(2.8, 1.3, 0.7),
            quat=bsp.quat_from_axis_angle((1.0, 2.0, -0.5), 0.9),
            weight=1.4e8,
            temperature_k=2.0e5,
            metallicity_zsun=0.3,
            phase=bsp.SplatPhase.GAS,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(-1.7, 1.4, -2.0),
            scale_kpc=(1.9, 1.1, 0.8),
            quat=bsp.quat_from_axis_angle((-0.4, 0.5, 1.0), 2.1),
            weight=8.5e7,
            temperature_k=5.0e4,
            metallicity_zsun=0.8,
            phase=bsp.SplatPhase.FILAMENT,
        ),
        bsp.AstroGaussianSplat.isotropic(
            position_kpc=(0.3, 0.6, 1.8),
            sigma_kpc=1.6,
            weight=6.0e7,
            temperature_k=1.2e6,
            metallicity_zsun=0.2,
            phase=bsp.SplatPhase.GAS,
        ),
    ]
    m_total = sum(s.weight for s in splats)

    # Test under an oblique viewing direction (not axis-aligned!)
    e1, e2, d_hat = _orthonormal_basis(np.array([0.42, -0.61, 0.67]))

    # 2D Gauss-Legendre / uniform midpoint grid covering > 8 sigma in transverse plane
    n_xy = 81
    extent = 18.0
    coords = np.linspace(-extent, extent, n_xy)
    dxy = float(coords[1] - coords[0])

    # Evaluate exact analytical 1D sightline column density on every (x, y) pixel
    col_grid = np.zeros((n_xy, n_xy), dtype=np.float64)
    s_dummy = np.array([-1.0, 1.0], dtype=np.float64)
    for ix, x in enumerate(coords):
        for iy, y in enumerate(coords):
            origin = x * e1 + y * e2 - 20.0 * d_hat
            res = bsp.extract_analytical_1d_sightline(
                splats, origin, d_hat, s_kpc=s_dummy, cutoff_sigma=12.0
            )
            col_grid[ix, iy] = res.total_column_msun_per_kpc2

    integrated_mass = float(np.sum(col_grid) * dxy * dxy)
    # Periodic-like Gaussian tails vanish to < 1e-10 on [-18, 18] with dx=0.45 kpc
    assert math.isclose(integrated_mass, m_total, rel_tol=1e-9)


def test_analytical_sightline_density_weighted_temp_metal_and_phase_filter() -> None:
    s_cold = bsp.AstroGaussianSplat.isotropic(
        (0.0, 0.0, 0.0), sigma_kpc=2.0, weight=1.0e8, temperature_k=1.0e4, metallicity_zsun=1.0, phase=bsp.SplatPhase.GAS
    )
    s_hot = bsp.AstroGaussianSplat.isotropic(
        (0.0, 0.0, 0.0), sigma_kpc=2.0, weight=3.0e8, temperature_k=1.0e6, metallicity_zsun=0.2, phase=bsp.SplatPhase.GAS
    )
    s_dust = bsp.AstroGaussianSplat.isotropic(
        (0.0, 0.0, 0.0), sigma_kpc=2.0, weight=5.0e7, temperature_k=30.0, metallicity_zsun=2.0, opacity_kappa=1e-7, phase=bsp.SplatPhase.DUST
    )

    res_gas = bsp.extract_analytical_1d_sightline(
        [s_cold, s_hot, s_dust],
        origin_kpc=(0.0, 0.0, -10.0),
        dir_unit=(0.0, 0.0, 1.0),
        s_kpc=np.array([10.0]),
        phase_filter={bsp.SplatPhase.GAS},
    )
    assert res_gas.n_intersected_splats == 2
    expected_t = (1.0e8 * 1.0e4 + 3.0e8 * 1.0e6) / 4.0e8
    expected_z = (1.0e8 * 1.0 + 3.0e8 * 0.2) / 4.0e8
    assert math.isclose(float(res_gas.temperature_k[0]), expected_t, rel_tol=1e-12)
    assert math.isclose(float(res_gas.metallicity_zsun[0]), expected_z, rel_tol=1e-12)


# ---------------------------------------------------------------------------
# 3. CGSSPLT1 Format, Importance Ordering, Prefix Streaming & CRC32 Security
# ---------------------------------------------------------------------------


def test_cgssplt1_roundtrip_importance_sorting_and_prefix_streaming(tmp_path: Path) -> None:
    splats = bsp.build_demo_halo_splats(n_gas=120, n_filaments=30, n_dust=10, seed=11)
    pack_path = tmp_path / "halo.cgs-splat"

    hdr_w = bsp.write_splat_pack(pack_path, splats)
    raw = pack_path.read_bytes()
    assert raw[:8] == b"CGSSPLT1"
    assert len(raw) == bsp.SPLAT_PACK_HEADER_SIZE + len(splats) * bsp.SPLAT_RECORD_BYTES

    hdr_r, loaded = bsp.read_splat_pack(pack_path)
    assert hdr_r == hdr_w
    assert len(loaded) == len(splats)

    # Exact mass conservation across binary round-trip
    expected_mass = sum(s.weight for s in splats)
    assert math.isclose(hdr_r.total_weight, expected_mass, rel_tol=1e-14)
    assert math.isclose(sum(s.weight for s in loaded), expected_mass, rel_tol=1e-14)

    # Strict descending physical importance ordering
    scores = [s.importance_score() for s in loaded]
    for i in range(len(scores) - 1):
        assert scores[i] >= scores[i + 1] - 1e-12 * max(1.0, scores[i])

    # Prefix streaming fidelity: top 25% of splats captures super-linear mass and importance
    k = len(loaded) // 4
    hdr_p, prefix = bsp.read_splat_pack_prefix(pack_path, k)
    assert hdr_p == hdr_r
    assert len(prefix) == k
    assert prefix == loaded[:k]
    assert sum(s.weight for s in prefix) / expected_mass > 0.35
    assert sum(s.importance_score() for s in prefix) / sum(scores) > 0.65

    # Sightline column density converges monotonically as prefix grows
    cols = []
    for frac in (0.1, 0.25, 0.5, 1.0):
        _, sub = bsp.read_splat_pack_prefix(pack_path, max(1, int(len(loaded) * frac)))
        sl = bsp.extract_analytical_1d_sightline(
            sub, origin_kpc=(0.0, 0.0, -150.0), dir_unit=(0.0, 0.0, 1.0), n_samples=64
        )
        cols.append(sl.total_column_msun_per_kpc2)
    assert cols[0] <= cols[1] <= cols[2] <= cols[3]
    full_sl = bsp.extract_analytical_1d_sightline(
        loaded, origin_kpc=(0.0, 0.0, -150.0), dir_unit=(0.0, 0.0, 1.0), n_samples=64
    )
    assert math.isclose(cols[-1], full_sl.total_column_msun_per_kpc2, rel_tol=1e-14)


def test_cgssplt1_crc32_corruption_and_format_rejection() -> None:
    splats = bsp.build_demo_halo_splats(n_gas=8, n_filaments=2, n_dust=0, seed=5)
    _, raw = bsp.write_splat_pack_bytes(splats)

    # 1. Corrupt 1 bit in header -> SplatCrcError
    bad_hdr = bytearray(raw)
    bad_hdr[12] ^= 0x01
    with pytest.raises(bsp.SplatCrcError):
        bsp.read_splat_pack(bytes(bad_hdr))

    # 2. Corrupt 1 bit in payload -> SplatCrcError
    bad_pay = bytearray(raw)
    bad_pay[bsp.SPLAT_PACK_HEADER_SIZE + 5] ^= 0x80
    with pytest.raises(bsp.SplatCrcError):
        bsp.read_splat_pack(bytes(bad_pay))

    # 3. Invalid magic -> SplatFormatError
    bad_magic = bytearray(raw)
    bad_magic[0:4] = b"NOPE"
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack(bytes(bad_magic))

    # 4. Truncated payload -> SplatFormatError
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack(raw[:-10])

    # 5. Trailing bytes -> SplatFormatError (both full read and full-prefix read)
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack(raw + b"\x00")
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack_prefix(raw + b"\x00", len(splats))
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack_prefix(raw + b"\x00", len(splats) + 5)

    # 6. Non-zero reserved byte in record (with recomputed payload CRC) -> SplatFormatError
    bad_res = bytearray(raw)
    bad_res[bsp.SPLAT_PACK_HEADER_SIZE + 63] = 0x01
    new_pay_crc = bsp.crc32_ieee(bad_res[bsp.SPLAT_PACK_HEADER_SIZE:])
    struct.pack_into("<I", bad_res, 20, new_pay_crc)
    new_hdr_crc = bsp.crc32_ieee(bad_res[:36])
    struct.pack_into("<I", bad_res, 36, new_hdr_crc)
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack(bytes(bad_res))

    # 7. Invalid phase discriminant (99) -> SplatFormatError
    bad_phase = bytearray(raw)
    bad_phase[bsp.SPLAT_PACK_HEADER_SIZE + 60] = 99
    new_pay_crc = bsp.crc32_ieee(bad_phase[bsp.SPLAT_PACK_HEADER_SIZE:])
    struct.pack_into("<I", bad_phase, 20, new_pay_crc)
    new_hdr_crc = bsp.crc32_ieee(bad_phase[:36])
    struct.pack_into("<I", bad_phase, 36, new_hdr_crc)
    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack(bytes(bad_phase))


# ---------------------------------------------------------------------------
# 4. CLI Smoke Tests
# ---------------------------------------------------------------------------


def test_cli_demo_verify_sightline_particles_and_cube(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Demo -> Verify -> Sightline
    demo_pack = tmp_path / "demo.cgs-splat"
    assert bsp.main(["demo", "--output", str(demo_pack), "--n-gas", "40", "--n-filaments", "10", "--n-dust", "5"]) == 0
    demo_out = json.loads(capsys.readouterr().out)
    assert demo_out["header"]["splat_count"] == 55

    assert bsp.main(["verify", str(demo_pack)]) == 0
    ver_out = json.loads(capsys.readouterr().out)
    assert ver_out["status"] == "ok"
    assert ver_out["importance_monotone_descending"] is True
    assert ver_out["header_weight_rel_err"] < 1e-12

    assert bsp.main([
        "sightline",
        str(demo_pack),
        "--origin",
        "0,0,-150",
        "--dir",
        "0,0,1",
        "--n-samples",
        "64",
        "--summary-only",
    ]) == 0
    sl_out = json.loads(capsys.readouterr().out)
    assert sl_out["total_column_msun_per_kpc2"] > 0.0
    assert sl_out["total_nh_cm2"] > 0.0
    assert sl_out["n_intersected_splats"] > 0

    # Particles CLI
    part_npz = tmp_path / "particles.npz"
    np.savez(
        part_npz,
        positions_kpc=np.array([[0.0, 0.0, 0.0], [5.0, -3.0, 2.0]]),
        smoothing_h_kpc=np.array([2.0, 3.0]),
        masses_msun=np.array([1.0e8, 2.5e8]),
        temps_k=np.array([1.0e5, 5.0e5]),
        metallicities_zsun=np.array([0.4, 0.2]),
    )
    part_pack = tmp_path / "particles.cgs-splat"
    assert bsp.main(["particles", "--input", str(part_npz), "--output", str(part_pack)]) == 0
    part_out = json.loads(capsys.readouterr().out)
    assert part_out["header"]["splat_count"] == 2
    assert math.isclose(part_out["header"]["total_weight"], 3.5e8, rel_tol=1e-14)

    # Cube CLI
    cube_npz = tmp_path / "cube.npz"
    np.savez(
        cube_npz,
        density_cube=np.full((4, 4, 4), 1.0e4),
        temp_cube=np.full((4, 4, 4), 2.0e5),
        metallicity_cube=np.full((4, 4, 4), 0.5),
    )
    cube_pack = tmp_path / "cube.cgs-splat"
    assert bsp.main(["cube", "--input", str(cube_npz), "--output", str(cube_pack), "--box-size-kpc", "40.0"]) == 0
    cube_out = json.loads(capsys.readouterr().out)
    assert cube_out["header"]["splat_count"] == 64
    assert math.isclose(cube_out["header"]["total_weight"], 1.0e4 * (40.0**3), rel_tol=1e-14)
