"""Tests for scripts/cgs_backends_probe.py (Phase A1 Scientific Backends Manager)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cgs_backends_probe as probe  # noqa: E402
import cgs_live_client  # noqa: E402


REQUIRED_ITEM_KEYS = {
    "id",
    "toolkit_id",
    "name",
    "category",
    "kind",
    "import_name",
    "pip_package",
    "installed",
    "version",
    "mode",
    "effective_mode",
    "install_cmd",
    "upgrade_cmd",
    "mamba_cmd",
}


def test_catalog_covers_all_46_canonical_toolkits_and_core_packages() -> None:
    toolkit_ids = {spec.toolkit_id for spec in probe.BACKEND_CATALOG if spec.toolkit_id != "core"}
    canonical = set(cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
    assert toolkit_ids == canonical, f"Mismatch: missing={canonical - toolkit_ids}, extra={toolkit_ids - canonical}"
    assert len(toolkit_ids) == 46

    ids = {spec.id for spec in probe.BACKEND_CATALOG}
    for required in (
        "yt",
        "trident",
        "linetools",
        "voigtfit",
        "pianistpy",
        "msaexp",
        "pyigm",
        "rbcodes",
        "galax",
        "halox",
        "thor",
        "galapy",
        "rascas",
        "smart",
        "agama",
        "powderday",
        "grizli",
        "dsps",
        "prospector",
        "bagpipes",
        "colossus",
        "gala",
        "galpy",
        "pyneb",
        "ppxf",
        "lenstronomy",
        "emcee",
        "dynesty",
        "astropy",
        "scipy",
        "cloudy",
        "skirt",
        "radmc3d",
        "eazy-sextractor",
        "sep",
    ):
        assert required in ids, f"Missing required backend entry: {required}"

    sep_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "sep")
    assert sep_spec.toolkit_id == "eazy-sextractor"
    assert sep_spec.import_name == "sep"

    cloudy_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "cloudy")
    assert cloudy_spec.kind == "binary"
    assert "cloudy" in cloudy_spec.binary_names

    smart_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "smart")
    assert smart_spec.install_cmd.startswith("No pip package:")
    assert "https://github.com/ch-var/SMART" in smart_spec.install_cmd
    assert "pip install smart-astro" not in smart_spec.install_cmd

    rascas_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "rascas")
    assert rascas_spec.kind == "binary"
    assert "rascas" in rascas_spec.binary_names


def test_probe_all_contract_and_filtering() -> None:
    result = probe.probe_all()
    assert result["ok"] is True
    assert result["toolkit_count"] == 46
    assert result["total_packages"] == len(probe.BACKEND_CATALOG)
    assert result["total_packages"] >= 46
    assert result["env_type"] in {"conda", "mamba", "venv", "system"}
    assert isinstance(result["python_version"], str) and "." in result["python_version"]
    assert isinstance(result["python_executable"], str) and len(result["python_executable"]) > 0
    assert isinstance(result["probe_duration_ms"], int) and result["probe_duration_ms"] >= 0

    for pkg in result["packages"]:
        assert REQUIRED_ITEM_KEYS.issubset(pkg.keys())
        assert isinstance(pkg["installed"], bool)
        assert pkg["mode"] == "auto"
        assert pkg["effective_mode"] == ("upstream" if pkg["installed"] else "preview")
        assert pkg["install_cmd"]
        if pkg["installed"]:
            assert isinstance(pkg["version"], str) and len(pkg["version"]) > 0
        else:
            assert pkg["version"] is None

    single = probe.probe_all(package_filter="pyneb")
    assert single["total_packages"] == 1
    assert single["packages"][0]["id"] == "pyneb"


def test_detect_env_info_variants(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CONDA_PREFIX", raising=False)
    monkeypatch.delenv("MAMBA_ROOT_PREFIX", raising=False)
    monkeypatch.delenv("CONDA_DEFAULT_ENV", raising=False)
    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.setattr(sys, "prefix", "/usr")
    monkeypatch.setattr(sys, "base_prefix", "/usr")
    monkeypatch.setattr(sys, "executable", "/usr/bin/python3")

    env_type, env_name = probe.detect_env_info()
    assert env_type == "system"
    assert env_name is None

    monkeypatch.setenv("VIRTUAL_ENV", "/tmp/my-astro-venv")
    env_type, env_name = probe.detect_env_info()
    assert env_type == "venv"
    assert env_name == "my-astro-venv"

    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.setenv("CONDA_PREFIX", "/opt/conda/envs/astro")
    monkeypatch.setenv("CONDA_DEFAULT_ENV", "astro")
    env_type, env_name = probe.detect_env_info()
    assert env_type == "conda"
    assert env_name == "astro"

    monkeypatch.setenv("MAMBA_ROOT_PREFIX", "/opt/micromamba")
    env_type, env_name = probe.detect_env_info()
    assert env_type == "mamba"
    assert env_name == "astro"


def test_cli_main_emits_valid_json(capsys: pytest.CaptureFixture[str]) -> None:
    rc = probe.main(["--package", "astropy"])
    assert rc == 0
    captured = capsys.readouterr()
    data = json.loads(captured.out)
    assert data["ok"] is True
    assert data["total_packages"] == 1
    assert data["packages"][0]["id"] == "astropy"


# 89C: these pip names do not exist on PyPI (checked 2026-12-04), so a copied bulk "pip install ..."
# failed as a whole. They now install from the upstream repository or say there is no pip package.
# spectralradex is on PyPI (wheels for CPython 3.9-3.11 only) and keeps its pip name.
@pytest.mark.parametrize("pkg_id,expected", [
    ("pyigm", "pip install git+https://github.com/pyigm/pyigm.git"),
    ("rbcodes", "pip install git+https://github.com/rongmon/rbcodes.git"),
    ("cigale", "pip install git+https://gitlab.lam.fr/cigale/cigale.git"),
    ("radex", "pip install pythonradex"),
    ("powderday", "pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion"),
])
def test_install_cmds_point_at_real_sources(pkg_id: str, expected: str) -> None:
    spec = next(s for s in probe.BACKEND_CATALOG if s.id == pkg_id)
    assert spec.install_cmd == expected


def test_no_install_cmd_names_a_package_missing_from_pypi() -> None:
    missing = {"pip install rascas", "pip install thor-orbit", "pip install athena-read", "pip install pygrackle",
               "pip install pymses", "pip install pyigm", "pip install rbcodes", "pip install pcigale",
               "pip install powderday"}
    for spec in probe.BACKEND_CATALOG:
        for cmd in (spec.install_cmd, spec.upgrade_cmd.replace(" --upgrade", ""), spec.mamba_cmd):
            assert cmd not in missing, f"{spec.id}: {cmd}"


def test_cloudy_exe_env_var_detected_by_probe_spec(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_cloudy = tmp_path / "cloudy.exe"
    fake_cloudy.write_text("#!/bin/sh\necho 'Cloudy 23.01'\n", encoding="utf-8")
    fake_cloudy.chmod(0o755)
    monkeypatch.setenv("CLOUDY_EXE", str(fake_cloudy))
    monkeypatch.setattr(probe.shutil, "which", lambda _name: None)

    cloudy_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "cloudy")
    probed = probe.probe_spec(cloudy_spec)
    assert probed["installed"] is True
    assert probed["binary_path"] == str(fake_cloudy)
    assert probed["effective_mode"] == "upstream"


def test_thor_backend_spec_is_binary_without_thor_orbit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    spec = next(s for s in probe.BACKEND_CATALOG if s.id == "thor")
    assert spec.kind == "binary"
    assert spec.pip_package == "thor"
    assert spec.binary_names == ("thor",)
    assert "thor-orbit" not in spec.dist_names
    assert "thor-orbit" not in spec.install_cmd
    assert "cbyrohl/thor" in spec.install_cmd

    fake_thor = tmp_path / "thor"
    fake_thor.write_text("#!/bin/sh\necho 'THOR 1.0.0'\n", encoding="utf-8")
    fake_thor.chmod(0o755)
    monkeypatch.setenv("THOR_EXE", str(fake_thor))
    probed = probe.probe_spec(spec)
    assert probed["kind"] == "binary"
    assert probed["installed"] is True
    assert probed["binary_name"] == "thor"


def test_skirt_and_radmc3d_env_var_binary_probes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_skirt = tmp_path / "skirt"
    fake_skirt.write_text("#!/bin/sh\necho 'SKIRT 9.0.1'\n", encoding="utf-8")
    fake_skirt.chmod(0o755)
    fake_radmc = tmp_path / "radmc3d"
    fake_radmc.write_text("#!/bin/sh\necho 'RADMC-3D 2.0.1'\n", encoding="utf-8")
    fake_radmc.chmod(0o755)

    monkeypatch.setenv("SKIRT_EXE", str(fake_skirt))
    monkeypatch.setenv("RADMC3D_EXE", str(fake_radmc))

    skirt_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "skirt")
    radmc_spec = next(s for s in probe.BACKEND_CATALOG if s.id == "radmc3d")
    assert radmc_spec.toolkit_id == "skirt"
    assert radmc_spec.kind == "binary"

    skirt_res = probe.probe_spec(skirt_spec)
    radmc_res = probe.probe_spec(radmc_spec)
    assert skirt_res["installed"] is True
    assert skirt_res["binary_path"] == str(fake_skirt)
    assert radmc_res["installed"] is True
    assert radmc_res["binary_path"] == str(fake_radmc)
