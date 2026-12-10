"""Tests for scripts/validate_local_sim_pack.py (Wave 92D self-hosting pack validator)."""

from __future__ import annotations

import json
import os
import shlex
import sys
import zlib
from pathlib import Path
from typing import Any

import numpy as np
import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_offline_preview_pack as packlib  # noqa: E402
import validate_local_sim_pack as validator  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers & fixtures
# ---------------------------------------------------------------------------


def make_valid_catalog(
    *,
    sim: str = "FIRE-2",
    redshift: float = 0.25,
    r200c_kpc: float = 215.0,
    m200c_msun: float = 1.2e12,
    mstar_msun: float = 5.4e10,
    sfr_msun_yr: float = 2.8,
    hubble_h: float = 0.702,
) -> dict[str, Any]:
    return {
        "version": 2,
        "registry_tag": "fire2_m12i_z025",
        "galaxy": {
            "sim": sim,
            "snapshot": 480,
            "redshift": redshift,
            "subhalo_id": "m12i_res7100",
            "central": True,
            "TNG_H": hubble_h,
            "R200c_kpc": r200c_kpc,
            "M200c_Msun": m200c_msun,
            "Mstar_Msun": mstar_msun,
            "SFR_Msun_yr": sfr_msun_yr,
            "SubhaloVel_kms": [12.5, -34.0, 8.2],
            "bounds_kpc": [[-300.0, -300.0, -300.0], [300.0, 300.0, 300.0]],
        },
        "ions": ["HI", "MgII", "CIV", "OVI"],
        "entries": [
            {
                "id": "ray_b025_a045",
                "orientation": "random",
                "b_kpc": 25.0,
                "azimuth_deg": 45.0,
                "inclination_deg": 60.0,
                "v_sys": -18.4,
                "source": "library",
                "lines": ["HI", "MgII", "CIV", "OVI"],
                "W_kms": {"HI": 420.0, "OVI": 85.0},
                "logN": {"HI": 18.4, "MgII": 13.8, "CIV": 14.1, "OVI": 14.6},
                "logN_aod": {"HI": 18.39, "MgII": 13.79, "CIV": 14.1, "OVI": 14.59},
                "p0": [-220.0, 17.7, 17.7],
                "p1": [220.0, 17.7, 17.7],
            },
            {
                "id": "ray_b090_a180",
                "orientation": "edge-on",
                "b_kpc": 90.0,
                "azimuth_deg": 180.0,
                "v_sys": 42.1,
                "source": "library",
                "lines": ["HI", "OVI"],
                "logN": {"HI": 15.2, "OVI": 14.2},
                "p0": [0.0, -240.0, 90.0],
                "p1": [0.0, 240.0, 90.0],
            },
        ],
    }


def write_valid_pack(path: Path, *, object_id: str = "m12i_res7100", dim: int = 16) -> Path:
    rng = np.random.default_rng(1234)
    cube = rng.integers(0, 256, size=(dim, dim, dim), dtype=np.uint8)
    item = packlib.VolumeItem(object_id=object_id, cube=cube, level=0, field="density")
    packlib.build_pack([item], path, target_dim=dim, codec="zlib", compression_level=6)
    return path


def create_valid_sim_dir(tmp_path: Path, name: str = "fire2_selfhost") -> Path:
    sim_dir = tmp_path / name
    sim_dir.mkdir(parents=True, exist_ok=True)
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog(), indent=2), encoding="utf-8")
    write_valid_pack(sim_dir / "fire2_preview.cgs-pack")
    return sim_dir


# ---------------------------------------------------------------------------
# Valid self-hosted catalog + pack validation
# ---------------------------------------------------------------------------


def test_valid_selfhosted_sim_dir_passes_and_emits_launch_command(tmp_path: Path) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "my fire2 halo")
    report = validator.validate_local_sim_dir(sim_dir, lookup_iterations=10)

    assert report.valid is True
    assert report.errors == ()
    assert report.warnings == ()
    assert report.catalog is not None
    assert report.catalog.valid is True
    assert report.catalog.sim == "FIRE-2"
    assert report.catalog.redshift == pytest.approx(0.25)
    assert report.catalog.entry_count == 2
    assert report.catalog.ion_count == 4

    assert len(report.packs) == 1
    pack_summary = report.packs[0]
    assert pack_summary.valid is True
    assert pack_summary.filename == "fire2_preview.cgs-pack"
    assert pack_summary.entry_count == 1
    assert pack_summary.toc_crc32 is not None and pack_summary.toc_crc32.startswith("0x")
    assert pack_summary.keys == ("m12i_res7100/L0/density",)

    expected_cmd = f"CGS_PACK_DIR={shlex.quote(str(sim_dir.resolve()))} cgs-server"
    assert report.launch_command == expected_cmd
    text = report.format_text()
    assert "PASS" in text
    assert expected_cmd in text


def test_valid_nested_layout_data_catalog_and_packs_subdir(tmp_path: Path) -> None:
    sim_dir = tmp_path / "eagle_nested"
    (sim_dir / "data").mkdir(parents=True)
    (sim_dir / "packs").mkdir(parents=True)
    (sim_dir / "data" / "catalog.json").write_text(
        json.dumps(make_valid_catalog(sim="EAGLE-RefL0100N1504", redshift=0.1)),
        encoding="utf-8",
    )
    write_valid_pack(sim_dir / "packs" / "eagle_64.cgs-pack", object_id="eagle_h42")

    report = validator.validate_local_sim_dir(sim_dir, lookup_iterations=5)
    assert report.valid is True
    assert report.pack_dir == str((sim_dir / "packs").resolve())
    assert report.catalog_path == str((sim_dir / "data" / "catalog.json").resolve())
    assert report.launch_command == f"CGS_PACK_DIR={shlex.quote(str((sim_dir / 'packs').resolve()))} cgs-server"


def test_bundled_portal_catalogs_pass_catalog_validation() -> None:
    repo_root = SCRIPTS_DIR.parent
    portals_dir = repo_root / "portals"
    checked = 0
    for portal in ("cgm", "icm", "igm", "ism"):
        cat_path = portals_dir / portal / "data" / "catalog.json"
        if not cat_path.exists():
            continue
        summary, issues = validator.validate_catalog_file(cat_path)
        errors = [i for i in issues if i.severity == "error"]
        assert summary is not None and summary.valid, f"{portal} catalog failed: {errors}"
        assert summary.entry_count > 0
        checked += 1
    assert checked > 0


# ---------------------------------------------------------------------------
# Missing & corrupt pack detection
# ---------------------------------------------------------------------------


def test_missing_packfiles_rejected_by_default_and_allowed_with_flag(tmp_path: Path) -> None:
    sim_dir = tmp_path / "no_packs"
    sim_dir.mkdir()
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog()), encoding="utf-8")

    rep_default = validator.validate_local_sim_dir(sim_dir)
    assert rep_default.valid is False
    assert rep_default.launch_command is None
    assert any(e.code == "MISSING_PACKFILES" for e in rep_default.errors)

    rep_allow = validator.validate_local_sim_dir(sim_dir, require_packs=False)
    assert rep_allow.valid is True
    assert rep_allow.launch_command is not None
    assert any(w.code == "MISSING_PACKFILES" for w in rep_allow.warnings)

    rep_strict = validator.validate_local_sim_dir(sim_dir, require_packs=False, strict=True)
    assert rep_strict.valid is False


def test_corrupt_pack_bad_magic_header_rejected(tmp_path: Path) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "bad_magic")
    pack_path = sim_dir / "fire2_preview.cgs-pack"
    raw = bytearray(pack_path.read_bytes())
    raw[0:8] = b"NOTAPACK"
    pack_path.write_bytes(bytes(raw))

    report = validator.validate_local_sim_dir(sim_dir)
    assert report.valid is False
    assert report.launch_command is None
    assert len(report.packs) == 1
    assert report.packs[0].valid is False
    assert any(e.code == "CORRUPT_PACKFILE" for e in report.errors)


def test_corrupt_pack_payload_crc32_mismatch_rejected(tmp_path: Path) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "bad_payload_crc")
    pack_path = sim_dir / "fire2_preview.cgs-pack"
    raw = bytearray(pack_path.read_bytes())
    # Flip a byte inside the compressed payload right after the 40-byte header.
    raw[packlib.HEADER_SIZE + 5] ^= 0xFF
    pack_path.write_bytes(bytes(raw))

    report = validator.validate_local_sim_dir(sim_dir)
    assert report.valid is False
    assert report.packs[0].valid is False
    assert any(e.code == "CORRUPT_PACKFILE" for e in report.errors)


def test_corrupt_pack_toc_crc32_mismatch_rejected(tmp_path: Path) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "bad_toc_crc")
    pack_path = sim_dir / "fire2_preview.cgs-pack"
    raw = bytearray(pack_path.read_bytes())
    # Flip the last byte inside the trailing TOC.
    raw[-1] ^= 0x01
    pack_path.write_bytes(bytes(raw))

    report = validator.validate_local_sim_dir(sim_dir)
    assert report.valid is False
    assert any(e.code == "CORRUPT_PACKFILE" for e in report.errors)


def test_corrupt_pack_truncated_file_rejected(tmp_path: Path) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "truncated_pack")
    pack_path = sim_dir / "fire2_preview.cgs-pack"
    pack_path.write_bytes(pack_path.read_bytes()[:24])

    report = validator.validate_local_sim_dir(sim_dir)
    assert report.valid is False
    assert any(e.code == "CORRUPT_PACKFILE" for e in report.errors)


def test_pack_symlink_escape_rejected(tmp_path: Path) -> None:
    outside = tmp_path / "outside.cgs-pack"
    write_valid_pack(outside)
    sim_dir = tmp_path / "symlink_sim"
    sim_dir.mkdir()
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog()), encoding="utf-8")
    os.symlink(outside, sim_dir / "escape.cgs-pack")

    report = validator.validate_local_sim_dir(sim_dir)
    assert report.valid is False
    assert any(e.code == "PACK_SYMLINK_ESCAPE" for e in report.errors)


def test_intra_directory_symlink_and_directory_pack_rejected(tmp_path: Path) -> None:
    sim_dir = tmp_path / "intra_symlink_sim"
    sim_dir.mkdir()
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog()), encoding="utf-8")
    nested = sim_dir / "nested"
    nested.mkdir()
    target = nested / "real.cgs-pack"
    write_valid_pack(target)
    os.symlink(target, sim_dir / "intra_alias.cgs-pack")
    (sim_dir / "bad_dir.cgs-pack").mkdir()

    report = validator.validate_local_sim_dir(sim_dir, lookup_iterations=5)
    assert report.valid is False
    assert report.launch_command is None
    codes = {e.code for e in report.errors}
    assert "PACK_SYMLINK_REJECTED" in codes
    assert "INVALID_PACK_FILE_TYPE" in codes


@pytest.mark.parametrize(
    "dtype_id,np_dtype,bad_val",
    [
        (packlib.DTYPE_F32_LE, "<f4", np.float32("nan")),
        (packlib.DTYPE_F64_LE, "<f8", np.float64("inf")),
    ],
)
def test_non_finite_float_pack_entries_rejected(
    tmp_path: Path, dtype_id: int, np_dtype: str, bad_val: Any
) -> None:
    sim_dir = tmp_path / f"nonfinite_{dtype_id}"
    sim_dir.mkdir()
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog()), encoding="utf-8")

    arr = np.ones((2, 2, 2), dtype=np_dtype)
    arr[0, 1, 0] = bad_val
    raw = arr.tobytes(order="C")
    entry = packlib.TocEntry(
        object_id="halo-000",
        level=0,
        field="nH",
        codec=packlib.CODEC_NONE,
        dtype=dtype_id,
        dims=(2, 2, 2),
        payload_offset=packlib.HEADER_SIZE,
        compressed_len=len(raw),
        raw_len=len(raw),
        raw_crc32=zlib.crc32(raw) & 0xFFFFFFFF,
    )
    toc = packlib.serialize_toc([entry])
    header = packlib.HEADER_STRUCT.pack(
        packlib.MAGIC,
        packlib.FORMAT_VERSION,
        0,
        1,
        packlib.HEADER_SIZE + len(raw),
        len(toc),
        zlib.crc32(toc) & 0xFFFFFFFF,
        0,
    )
    (sim_dir / "nonfinite.cgs-pack").write_bytes(header + raw + toc)

    report = validator.validate_local_sim_dir(sim_dir, lookup_iterations=5)
    assert report.valid is False
    assert any(e.code == "CORRUPT_PACKFILE" and "non-finite" in e.message for e in report.errors)


@pytest.mark.parametrize(
    "bad_name",
    [
        "a..b.cgs-pack",
        ".cgs-pack",
    ],
)
def test_invalid_pack_filename_rejected_in_dir(tmp_path: Path, bad_name: str) -> None:
    sim_dir = tmp_path / "bad_pack_name"
    sim_dir.mkdir()
    (sim_dir / "catalog.json").write_text(json.dumps(make_valid_catalog()), encoding="utf-8")
    write_valid_pack(sim_dir / bad_name)

    report = validator.validate_local_sim_dir(sim_dir, lookup_iterations=5)
    assert report.valid is False
    assert report.launch_command is None
    assert len(report.packs) == 1
    assert report.packs[0].valid is False
    assert any(e.code == "INVALID_PACK_FILENAME" for e in report.errors)


def test_validate_pack_filename_rejects_oversized_and_unsafe_names() -> None:
    assert validator.validate_pack_filename("valid_pack.cgs-pack") is None
    assert validator.validate_pack_filename("a" * 247 + ".cgs-pack") is not None  # 256 bytes > 255
    assert validator.validate_pack_filename("a..b.cgs-pack") is not None
    assert validator.validate_pack_filename(".cgs-pack") is not None
    assert validator.validate_pack_filename("sub/pack.cgs-pack") is not None
    assert validator.validate_pack_filename("pack\x00.cgs-pack") is not None
    # The pack builder and DREAMS bundles name packs volume.cgspack.
    assert validator.validate_pack_filename("volume.cgspack") is None
    assert validator.validate_pack_filename(".cgspack") is not None
    assert validator.validate_pack_filename("volume.pack") is not None


# ---------------------------------------------------------------------------
# Invalid redshift, mass, unit consistency, and finite bounds rejection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_z,expected_code",
    [
        (-0.05, "REDSHIFT_OUT_OF_RANGE"),
        (1500.0, "REDSHIFT_OUT_OF_RANGE"),
        (float("nan"), "INVALID_REDSHIFT"),
        (float("inf"), "INVALID_REDSHIFT"),
        ("0.5", "INVALID_REDSHIFT"),
        (True, "INVALID_REDSHIFT"),
        (None, "INVALID_REDSHIFT"),
    ],
)
def test_invalid_redshift_rejected(bad_z: Any, expected_code: str) -> None:
    cat = make_valid_catalog()
    cat["galaxy"]["redshift"] = bad_z
    summary, issues = validator.validate_catalog_data(cat)
    assert summary.valid is False
    assert any(i.code == expected_code and i.severity == "error" for i in issues)


@pytest.mark.parametrize(
    "m200,mstar,expected_code",
    [
        (-1e12, 1e10, "INVALID_M200C"),
        (0.0, 1e10, "INVALID_M200C"),
        (12.2, 1e10, "UNIT_MISMATCH_M200C"),  # log10(M) mistakenly stored as linear Msun
        (1e20, 1e10, "M200C_OUT_OF_RANGE"),
        (1e12, -5e9, "INVALID_MSTAR"),
        (1e12, 10.5, "UNIT_MISMATCH_MSTAR"),  # log10(Mstar) mistakenly stored as linear Msun
        (1e11, 5e11, "UNIT_INCONSISTENT_MASS_RATIO"),  # Mstar > M200c
    ],
)
def test_invalid_mass_metadata_and_unit_consistency_rejected(
    m200: float,
    mstar: float,
    expected_code: str,
) -> None:
    cat = make_valid_catalog(m200c_msun=m200, mstar_msun=mstar)
    summary, issues = validator.validate_catalog_data(cat)
    assert summary.valid is False
    assert any(i.code == expected_code and i.severity == "error" for i in issues)


def test_non_finite_json_token_rejected_strictly(tmp_path: Path) -> None:
    cat_path = tmp_path / "catalog.json"
    cat_path.write_text('{"version": 2, "galaxy": {"sim": "Enzo", "redshift": NaN}}', encoding="utf-8")
    summary, issues = validator.validate_catalog_file(cat_path)
    assert summary is None
    assert any(i.code == "INVALID_CATALOG_JSON" for i in issues)


def test_oversized_json_integer_rejected_without_crashing(tmp_path: Path) -> None:
    cat = make_valid_catalog()
    cat["galaxy"]["redshift"] = 10**400
    cat["galaxy"]["M200c_Msun"] = 10**400
    cat_path = tmp_path / "catalog.json"
    cat_path.write_text(json.dumps(cat), encoding="utf-8")

    summary, issues = validator.validate_catalog_file(cat_path)
    assert summary is not None
    assert summary.valid is False
    codes = {i.code for i in issues if i.severity == "error"}
    assert "INVALID_REDSHIFT" in codes
    assert "INVALID_M200C" in codes


def test_invalid_sightline_geometry_and_finite_bounds_rejected() -> None:
    cat = make_valid_catalog()
    # 1. Duplicate ID + negative b_kpc + degenerate ray + out-of-bounds ray + invalid logN & W_kms
    cat["entries"][1]["id"] = cat["entries"][0]["id"]
    cat["entries"][0]["b_kpc"] = -5.0
    cat["entries"][0]["p1"] = list(cat["entries"][0]["p0"])  # degenerate zero-length ray
    cat["entries"][1]["p0"] = [500.0, 0.0, 0.0]  # outside [-300, 300] bounds_kpc
    cat["entries"][0]["logN"]["HI"] = 99.0
    cat["entries"][0]["W_kms"]["HI"] = -10.0
    cat["galaxy"]["TNG_H"] = 4.5
    cat["galaxy"]["R200c_kpc"] = 0.0

    summary, issues = validator.validate_catalog_data(cat)
    assert summary.valid is False
    codes = {i.code for i in issues if i.severity == "error"}
    assert "DUPLICATE_ENTRY_ID" in codes
    assert "INVALID_IMPACT_PARAMETER" in codes
    assert "DEGENERATE_RAY" in codes
    assert "RAY_OUT_OF_BOUNDS" in codes
    assert "INVALID_LOGN_VALUE" in codes
    assert "INVALID_W_KMS_VALUE" in codes
    assert "INVALID_HUBBLE_H" in codes
    assert "INVALID_R200C" in codes


# ---------------------------------------------------------------------------
# CLI exit codes & output modes
# ---------------------------------------------------------------------------


def test_cli_exit_code_0_valid_text_and_json(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "simba_cli_ok")

    rc_text = validator.main([str(sim_dir), "--lookup-iterations", "5"])
    assert rc_text == 0
    out_text = capsys.readouterr().out
    assert "PASS" in out_text
    assert "CGS_PACK_DIR=" in out_text
    assert "cgs-server" in out_text

    rc_json = validator.main([str(sim_dir), "--json", "--lookup-iterations", "5", "--server-bin", "./target/release/cgs-server"])
    assert rc_json == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["valid"] is True
    assert payload["error_count"] == 0
    assert payload["launch_command"].startswith("CGS_PACK_DIR=")
    assert "./target/release/cgs-server" in payload["launch_command"]


def test_cli_exit_code_1_on_invalid_metadata_or_corrupt_pack(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    sim_dir = create_valid_sim_dir(tmp_path, "ramses_bad_z")
    cat = make_valid_catalog(sim="RAMSES", redshift=-2.0)
    (sim_dir / "catalog.json").write_text(json.dumps(cat), encoding="utf-8")

    rc = validator.main([str(sim_dir), "--json"])
    assert rc == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["valid"] is False
    assert payload["launch_command"] is None
    assert any(i["code"] == "REDSHIFT_OUT_OF_RANGE" for i in payload["issues"])


def test_cli_exit_code_2_on_missing_directory(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    missing = tmp_path / "does_not_exist"
    rc = validator.main([str(missing)])
    assert rc == 2
    err = capsys.readouterr().err
    assert "MISSING_SIM_DIR" in err
