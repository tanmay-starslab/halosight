"""Tests for Astro-3DGS CGSSPLT1 pack builder (3D/2D rendering only) and cross-language wire parity."""

from __future__ import annotations

import json
import math
import shutil
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_astro_splat_pack as bsp  # noqa: E402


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
# 2. Strict Scientific Boundary (F-08) & Cross-Language Wire Parity (F-01)
# ---------------------------------------------------------------------------


def test_f08_scientific_boundary_no_1d_sightline_on_splats() -> None:
    """Astro-3DGS is strictly for 3D/2D rendering; 1D QSO sightlines must stay on native particles."""
    assert not hasattr(bsp, "extract_analytical_1d_sightline")
    assert not hasattr(bsp, "SightlineGaussianComponent")
    assert not hasattr(bsp, "AnalyticalSightlineResult")
    assert not hasattr(bsp, "_cmd_sightline")

    parser = bsp.build_arg_parser()
    with pytest.raises(SystemExit) as exc_info:
        parser.parse_args(["sightline", "dummy.cgs-splat"])
    assert exc_info.value.code != 0


def test_f01_cross_language_python_js_cgssplt1_byte_exact_roundtrip(tmp_path: Path) -> None:
    """Verify Python <-> JS CGSSPLT1 v1 wire format is byte-exact (40-byte header + 64-byte records)."""
    node_bin = shutil.which("node")
    if not node_bin:
        pytest.skip("node not available in PATH")

    repo_root = SCRIPTS_DIR.parent
    renderer_js = (repo_root / "portals" / "shared" / "js" / "gaussianSplatRenderer.js").resolve()
    webgpu_js = (repo_root / "portals" / "shared" / "js" / "gaussianSplatWebGPU.js").resolve()

    splats = [
        bsp.AstroGaussianSplat(
            position_kpc=(12.5, -4.25, 8.0),
            scale_kpc=(3.5, 1.5, 0.75),
            quat=bsp.quat_from_axis_angle((0.0, 1.0, 0.0), 0.7),
            weight=1.25e8,
            temperature_k=1.2e6,
            metallicity_zsun=0.25,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.GAS,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(-3.0, 2.0, -5.5),
            scale_kpc=(1.2, 1.2, 1.2),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=5.0e7,
            temperature_k=5778.0,
            metallicity_zsun=1.0,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.STAR,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(0.5, 0.25, -1.0),
            scale_kpc=(0.8, 0.6, 0.4),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=2.0e6,
            temperature_k=40.0,
            metallicity_zsun=1.5,
            opacity_kappa=2.5e-6,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(-18.0, 9.0, 4.0),
            scale_kpc=(6.0, 1.1, 1.1),
            quat=bsp.quat_from_axis_angle((1.0, 0.0, 1.0), 1.1),
            weight=8.0e7,
            temperature_k=3.5e4,
            metallicity_zsun=0.1,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.FILAMENT,
        ),
    ]

    hdr, py_bytes = bsp.write_splat_pack_bytes(splats)
    in_file = tmp_path / "py_out.cgs-splat"
    out_file = tmp_path / "js_roundtrip.cgs-splat"
    in_file.write_bytes(py_bytes)

    js_script = f"""
import fs from 'node:fs';
import {{
  parseCgsSplatHeader,
  decodeProgressiveSplatPrefix,
  packCgsSplats,
}} from {json.dumps(renderer_js.as_uri())};
import {{
  packSplatsToWebGPUStorageBuffer,
}} from {json.dumps(webgpu_js.as_uri())};

const raw = fs.readFileSync({json.dumps(str(in_file))});
const hdr = parseCgsSplatHeader(raw);
const dec = decodeProgressiveSplatPrefix(raw, 1.0);
const gpu = packSplatsToWebGPUStorageBuffer(raw);

// Validate decoded physical & GPU arrays
if (dec.count !== {len(splats)}) throw new Error('count mismatch: ' + dec.count);
if (gpu.count !== {len(splats)}) throw new Error('gpu count mismatch: ' + gpu.count);
for (let i = 0; i < dec.count; i++) {{
  if (!(dec.weights[i] > 0)) throw new Error('weight zeroed at ' + i);
  for (let c = 0; c < 4; c++) {{
    const ch = dec.colors[i * 4 + c];
    if (!Number.isFinite(ch) || ch < 0 || ch > 1) {{
      throw new Error('invalid RGBA channel at ' + i + ':' + c + ' = ' + ch);
    }}
  }}
}}

// Re-encode in JS from decoded physical fields and write out for byte-exact comparison
const recs = [];
for (let i = 0; i < dec.count; i++) {{
  recs.push({{
    position: [dec.positions[i*3], dec.positions[i*3+1], dec.positions[i*3+2]],
    scale: [dec.scales[i*3], dec.scales[i*3+1], dec.scales[i*3+2]],
    quaternion: [dec.quaternions[i*4], dec.quaternions[i*4+1], dec.quaternions[i*4+2], dec.quaternions[i*4+3]],
    weight: dec.weightsF64[i],
    temperatureK: dec.temperaturesK[i],
    metallicityZsun: dec.metallicitiesZsun[i],
    opacityKappa: dec.opacityKappas[i],
    phase: dec.phases[i],
  }});
}}
const repacked = packCgsSplats(recs, {{ sortByImportance: false }});
fs.writeFileSync({json.dumps(str(out_file))}, repacked);
console.log(JSON.stringify({{
  splatCount: hdr.splatCount,
  payloadCrc32: hdr.payloadCrc32,
  totalWeight: hdr.totalWeight,
  boundingRadiusKpc: hdr.boundingRadiusKpc,
  phases: Array.from(dec.phases),
}}));
"""
    proc = subprocess.run(
        [node_bin, "--input-type=module", "-e", js_script],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"Node cross-language test failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
    js_info = json.loads(proc.stdout)
    assert js_info["splatCount"] == hdr.splat_count
    assert js_info["payloadCrc32"] == hdr.payload_crc32
    assert math.isclose(js_info["totalWeight"], hdr.total_weight, rel_tol=1e-12)
    assert math.isclose(js_info["boundingRadiusKpc"], hdr.bounding_radius_kpc, rel_tol=1e-6)

    js_bytes = out_file.read_bytes()
    assert len(js_bytes) == len(py_bytes)
    assert js_bytes == py_bytes, "JS repacked CGSSPLT1 buffer must be byte-for-byte identical to Python/Rust pack"

    hdr_rt, loaded_rt = bsp.read_splat_pack(js_bytes)
    assert hdr_rt == hdr
    assert len(loaded_rt) == len(splats)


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


def test_cli_demo_verify_particles_and_cube(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Demo -> Verify
    demo_pack = tmp_path / "demo.cgs-splat"
    assert bsp.main(["demo", "--output", str(demo_pack), "--n-gas", "40", "--n-filaments", "10", "--n-dust", "5"]) == 0
    demo_out = json.loads(capsys.readouterr().out)
    assert demo_out["header"]["splat_count"] == 55

    assert bsp.main(["verify", str(demo_pack)]) == 0
    ver_out = json.loads(capsys.readouterr().out)
    assert ver_out["status"] == "ok"
    assert ver_out["importance_monotone_descending"] is True
    assert ver_out["header_weight_rel_err"] < 1e-12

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


def test_splats_from_particles_rejects_non_integer_phases() -> None:
    pos = np.array([[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]])
    for bad_phases in (
        np.array([1.7, 0.0]),
        1.7,
        np.array([float("nan"), 0.0]),
        np.array([True, False]),
    ):
        with pytest.raises(bsp.SplatFormatError):
            bsp.splats_from_particles(
                positions_kpc=pos,
                smoothing_h_kpc=1.0,
                masses_msun=1.0e7,
                temps_k=1.0e5,
                metallicities_zsun=0.3,
                phases=bad_phases,
            )


# ---------------------------------------------------------------------------
# 5. Permutation Invariance, f32 Bounds, Zero-Splat & Rust <-> Python Parity
# ---------------------------------------------------------------------------


def test_permutation_invariance_across_all_tiebreaker_fields() -> None:
    """Permuting splats tied on (importance_score, |weight|, position) must yield
    byte-for-byte identical CGSSPLT1 payloads and payload_crc32."""
    # All splats share position (1, -2, 0.5), |weight|=100, and scale volume 2*1*0.5 = 1.0
    # so importance_score == 100.0 for every splat.
    base_splats = [
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.2,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.1,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.25,
            opacity_kappa=0.2,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=5.0e3,
            metallicity_zsun=0.5,
            opacity_kappa=0.2,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 1.0, 0.0, 0.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.2,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(1.0, 2.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.GAS,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=-100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.GAS,
        ),
    ]

    hdr_ref, raw_ref = bsp.write_splat_pack_bytes(base_splats)
    rng = np.random.default_rng(12345)
    for _ in range(12):
        perm = [base_splats[i] for i in rng.permutation(len(base_splats))]
        hdr_p, raw_p = bsp.write_splat_pack_bytes(perm)
        assert raw_p == raw_ref
        assert hdr_p.payload_crc32 == hdr_ref.payload_crc32
        assert hdr_p.header_crc32 == hdr_ref.header_crc32

    # Signed weight +100.0 must precede -100.0 (matching Rust compare_splat_importance_desc)
    _, decoded = bsp.read_splat_pack(raw_ref)
    assert decoded[-1].weight == -100.0
    assert decoded[0].phase == bsp.SplatPhase.GAS
    assert decoded[0].weight == 100.0


def test_f32_underflow_and_overflow_raise_splat_format_error() -> None:
    """Sub-f32 positive scale_kpc and > f32::MAX fields must raise SplatFormatError."""
    # Positive in float64 but flushes to 0.0 in IEEE-754 f32 (< 1.4013e-45)
    underflow_scale = bsp.AstroGaussianSplat.isotropic(
        (0.0, 0.0, 0.0), 1.0e-50, 10.0, 1.0e4, 0.5
    )
    with pytest.raises(bsp.SplatFormatError):
        underflow_scale.validate()
    with pytest.raises(bsp.SplatFormatError):
        bsp.encode_splat_record(underflow_scale)

    # Overflow > f32::MAX (~3.4028235e38) in each f32-packed field
    overflow_cases = [
        bsp.AstroGaussianSplat.isotropic((1.0e39, 0.0, 0.0), 1.0, 10.0, 1.0e4, 0.5),
        bsp.AstroGaussianSplat.isotropic((0.0, 0.0, 0.0), 1.0e39, 10.0, 1.0e4, 0.5),
        bsp.AstroGaussianSplat(
            position_kpc=(0.0, 0.0, 0.0),
            scale_kpc=(1.0, 1.0, 1.0),
            quat=(1.0e39, 0.0, 0.0, 1.0),
            weight=10.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
        ),
        bsp.AstroGaussianSplat.isotropic((0.0, 0.0, 0.0), 1.0, 10.0, 1.0e39, 0.5),
        bsp.AstroGaussianSplat.isotropic((0.0, 0.0, 0.0), 1.0, 10.0, 1.0e4, 1.0e39),
        bsp.AstroGaussianSplat.isotropic((0.0, 0.0, 0.0), 1.0, 10.0, 1.0e4, 0.5, opacity_kappa=1.0e39),
    ]
    for bad in overflow_cases:
        with pytest.raises(bsp.SplatFormatError):
            bad.validate()
        with pytest.raises(bsp.SplatFormatError):
            bsp.encode_splat_record(bad)


def test_zero_splat_pack_roundtrip() -> None:
    hdr_w, raw = bsp.write_splat_pack_bytes([])
    assert hdr_w.splat_count == 0
    assert hdr_w.total_weight == 0.0
    assert hdr_w.bounding_radius_kpc == 0.0
    assert len(raw) == bsp.SPLAT_PACK_HEADER_SIZE

    hdr_r, loaded = bsp.read_splat_pack(raw)
    assert hdr_r == hdr_w
    assert loaded == []

    hdr_p, prefix = bsp.read_splat_pack_prefix(raw, 0)
    assert hdr_p == hdr_w
    assert prefix == []

    with pytest.raises(bsp.SplatFormatError):
        bsp.read_splat_pack_prefix(raw + b"\x00", 0)


def test_rust_python_cgssplt1_byte_exact_parity() -> None:
    """Verify byte-exact CGSSPLT1 parity with Rust
    `cgs_core::gaussian_splat::tests::test_cross_language_rust_python_golden_tiebreaker_parity`."""
    splats = [
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.2,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.1,
            phase=bsp.SplatPhase.DUST,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(1.0, 2.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.GAS,
        ),
        bsp.AstroGaussianSplat(
            position_kpc=(1.0, -2.0, 0.5),
            scale_kpc=(2.0, 1.0, 0.5),
            quat=(0.0, 0.0, 0.0, 1.0),
            weight=-100.0,
            temperature_k=1.0e4,
            metallicity_zsun=0.5,
            opacity_kappa=0.0,
            phase=bsp.SplatPhase.GAS,
        ),
    ]
    hdr_fwd, raw_fwd = bsp.write_splat_pack_bytes(splats)
    hdr_rev, raw_rev = bsp.write_splat_pack_bytes(list(reversed(splats)))
    assert raw_fwd == raw_rev
    assert hdr_fwd == hdr_rev
    # Exact wire CRCs pinned in Rust test_cross_language_rust_python_golden_tiebreaker_parity
    assert len(raw_fwd) == 296
    assert hdr_fwd.payload_crc32 == 0x42A5DF8F
    assert hdr_fwd.header_crc32 == 0xBC551498

    _, decoded = bsp.read_splat_pack(raw_fwd)
    assert [s.phase for s in decoded] == [
        bsp.SplatPhase.GAS,
        bsp.SplatPhase.DUST,
        bsp.SplatPhase.DUST,
        bsp.SplatPhase.GAS,
    ]
    assert decoded[0].weight == 100.0
    assert math.isclose(decoded[1].opacity_kappa, 0.1, rel_tol=1e-6)
    assert math.isclose(decoded[2].opacity_kappa, 0.2, rel_tol=1e-6)
    assert decoded[3].weight == -100.0
