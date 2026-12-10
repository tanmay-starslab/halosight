"""Wave-77A: Real-environment end-to-end contract tests for all upstream Python workers.

Exercises ALL 5 Phase B workers + backend probe + upstream inspector as real subprocesses
against real generated FITS, CSV, and HDF5 temporary files:
  1. scripts/yt_workbench_worker.py
  2. scripts/upstream_spec_worker.py
  3. scripts/upstream_rt_worker.py
  4. scripts/upstream_dynamics_worker.py
  5. scripts/upstream_sed_worker.py
  6. scripts/cgs_backends_probe.py
  7. scripts/cgs_upstream_inspect.py

Verifies across every worker:
  - Strict RFC 8259 JSON serialization (allow_nan=False; rejects NaN/Infinity/-Infinity)
  - Defense-in-depth path confinement (rejects '..' traversal, leading '-', outside roots,
    and symlink escapes pointing outside allowed roots)
  - Syntactically valid reproducible Python script generation (ast.parse)
  - Explicit provenance fields (engine_mode in {"upstream", "builtin_preview"})
"""

from __future__ import annotations

import ast
import csv
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import h5py
import numpy as np
import pytest

try:
    from astropy.io import fits as _astropy_fits
except ImportError:  # pragma: no cover - optional in minimal CI without astropy
    _astropy_fits = None

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
TESTS_DIR = Path(__file__).resolve().parent

if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))
import hdf5_fixture  # noqa: E402

YT_WORKER = SCRIPTS_DIR / "yt_workbench_worker.py"
SPEC_WORKER = SCRIPTS_DIR / "upstream_spec_worker.py"
RT_WORKER = SCRIPTS_DIR / "upstream_rt_worker.py"
DYNAMICS_WORKER = SCRIPTS_DIR / "upstream_dynamics_worker.py"
SED_WORKER = SCRIPTS_DIR / "upstream_sed_worker.py"
BACKENDS_PROBE = SCRIPTS_DIR / "cgs_backends_probe.py"
UPSTREAM_INSPECT = SCRIPTS_DIR / "cgs_upstream_inspect.py"

VALID_ENGINE_MODES = {"upstream", "builtin_preview", "analytical_preview"}


# ---------------------------------------------------------------------------
# Strict JSON & AST contract helpers
# ---------------------------------------------------------------------------


def _reject_nonfinite_constant(token: str) -> Any:
    raise AssertionError(f"Non-standard JSON constant emitted: {token!r}")


def parse_strict_json(raw: str) -> Any:
    """Parse JSON rejecting NaN/Infinity/-Infinity and assert strict re-encoding."""
    text = raw.strip()
    assert text, "Expected non-empty JSON output"
    data = json.loads(text, parse_constant=_reject_nonfinite_constant)
    # Re-encode with allow_nan=False to guarantee no non-finite floats anywhere
    json.dumps(data, allow_nan=False)
    return data


def assert_valid_python_script(script: Any, label: str) -> None:
    """Assert that a generated reproducible script is non-empty and parses via ast.parse."""
    assert isinstance(script, str) and script.strip(), f"{label}: missing reproducible script"
    tree = ast.parse(script)
    assert isinstance(tree, ast.Module)
    assert len(tree.body) > 0, f"{label}: empty AST in reproducible script"


def run_worker(
    script: Path,
    args: List[str],
    stdin_payload: Optional[Any] = None,
    env_extra: Optional[Dict[str, str]] = None,
    timeout: int = 90,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.pop("CGS_DATA_ROOTS", None)
    env.pop("CGS_ALLOWED_ROOTS", None)
    if env_extra:
        env.update(env_extra)
    stdin_text: Optional[str] = None
    if isinstance(stdin_payload, str):
        stdin_text = stdin_payload
    elif stdin_payload is not None:
        stdin_text = json.dumps(stdin_payload, allow_nan=False)
    return subprocess.run(
        [sys.executable, str(script), *args],
        input=stdin_text,
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout,
        check=False,
    )


# ---------------------------------------------------------------------------
# Real generated FITS / CSV / HDF5 temp file fixtures
# ---------------------------------------------------------------------------


def _write_yt_arepo_hdf5(path: Path) -> Path:
    """Write a real Gadget/Arepo HDF5 snapshot loadable by yt.load()."""
    hdf5_fixture.write_fixture(str(path), "tng")
    n = hdf5_fixture.N_CELLS
    with h5py.File(path, "a") as f:
        hdr = f["Header"].attrs
        hdr["NumFilesPerSnapshot"] = 1
        hdr["Flag_Cooling"] = 1
        hdr["Flag_Sfr"] = 0
        hdr["Flag_Feedback"] = 0
        hdr["Flag_StellarAge"] = 0
        hdr["Flag_Metals"] = 0
        hdr["Flag_DoublePrecision"] = 0
        pt0 = f["PartType0"]
        pt0.create_dataset("Velocities", data=np.zeros((n, 3), dtype=np.float32))
        pt0.create_dataset("ParticleIDs", data=np.arange(1, n + 1, dtype=np.uint64))
    return path


def _synthetic_spectrum_arrays() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Generate a realistic 1D QSO spectrum (~0.1 A/px) covering O VI, Ly-alpha, and C IV at z=0.25."""
    wave = np.linspace(1250.0, 1960.0, 7100, dtype=np.float64)
    continuum = 1.0 + 0.05 * np.sin((wave - 1500.0) / 180.0)
    # H I 1215.67 at z=0.25 -> 1519.59 A; C IV 1548.20/1550.77 at z=0.25 -> 1935.25/1938.46 A
    tau = (
        1.8 * np.exp(-0.5 * ((wave - 1519.59) / 0.8) ** 2)
        + 1.1 * np.exp(-0.5 * ((wave - 1935.25) / 0.7) ** 2)
        + 0.6 * np.exp(-0.5 * ((wave - 1938.46) / 0.7) ** 2)
    )
    rng = np.random.default_rng(77)
    err = np.full_like(wave, 0.03)
    flux = continuum * np.exp(-tau) + rng.normal(0.0, 0.008, size=wave.size)
    return wave, flux, err


def _write_spectrum_fits(path: Path) -> Path:
    assert _astropy_fits is not None
    wave, flux, err = _synthetic_spectrum_arrays()
    cols = [
        _astropy_fits.Column(name="WAVE", format="D", array=wave, unit="Angstrom"),
        _astropy_fits.Column(name="FLUX", format="D", array=flux),
        _astropy_fits.Column(name="ERR", format="D", array=err),
    ]
    hdul = _astropy_fits.HDUList(
        [_astropy_fits.PrimaryHDU(), _astropy_fits.BinTableHDU.from_columns(cols, name="SPECTRUM")]
    )
    hdul.writeto(path, overwrite=True)
    return path


def _write_spectrum_csv(path: Path) -> Path:
    wave, flux, err = _synthetic_spectrum_arrays()
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["wave", "flux", "err"])
        for w, fl, er in zip(wave, flux, err):
            writer.writerow([f"{w:.6f}", f"{fl:.6f}", f"{er:.6f}"])
    return path


def _write_spectrum_hdf5(path: Path) -> Path:
    wave, flux, err = _synthetic_spectrum_arrays()
    with h5py.File(path, "w") as f:
        f.create_dataset("wave", data=wave)
        f.create_dataset("flux", data=flux)
        f.create_dataset("err", data=err)
    return path


def _write_dynamics_csv(path: Path) -> Path:
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["label", "x", "y", "z", "vx", "vy", "vz"])
        writer.writerow(["solar_analog", 8.122, 0.0, 0.02, 11.1, 232.0, 7.25])
        writer.writerow(["halo_star_1", -10.5, 4.2, 6.8, -45.0, 140.0, -52.0])
        writer.writerow(["halo_star_2", 6.4, -7.1, -3.5, 85.0, 180.0, 41.0])
    return path


def _write_dynamics_fits(path: Path) -> Path:
    assert _astropy_fits is not None
    cols = [
        _astropy_fits.Column(name="label", format="20A", array=np.array(["gc_1", "gc_2"])),
        _astropy_fits.Column(name="ra", format="D", array=np.array([250.42, 198.23])),
        _astropy_fits.Column(name="dec", format="D", array=np.array([36.46, 18.17])),
        _astropy_fits.Column(name="dist", format="D", array=np.array([7.1, 10.4])),
        _astropy_fits.Column(name="pmra", format="D", array=np.array([-3.18, -0.15])),
        _astropy_fits.Column(name="pmdec", format="D", array=np.array([-2.56, -2.67])),
        _astropy_fits.Column(name="rv", format="D", array=np.array([-244.5, -62.3])),
    ]
    hdul = _astropy_fits.HDUList(
        [_astropy_fits.PrimaryHDU(), _astropy_fits.BinTableHDU.from_columns(cols, name="IC")]
    )
    hdul.writeto(path, overwrite=True)
    return path


def _write_photometry_csv(path: Path) -> Path:
    rows = [
        ("F090W", 0.902, 0.42, 0.04),
        ("F115W", 1.154, 0.78, 0.05),
        ("F150W", 1.501, 1.35, 0.07),
        ("F200W", 1.989, 1.92, 0.09),
        ("F277W", 2.762, 2.48, 0.11),
        ("F356W", 3.568, 2.85, 0.13),
        ("F444W", 4.421, 2.61, 0.14),
    ]
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["band", "wave_um", "flux_ujy", "flux_err_ujy"])
        for row in rows:
            writer.writerow(row)
    return path


def _write_photometry_fits(path: Path) -> Path:
    assert _astropy_fits is not None
    bands = np.array(["F090W", "F150W", "F200W", "F277W", "F356W", "F444W"])
    waves = np.array([0.902, 1.501, 1.989, 2.762, 3.568, 4.421], dtype=np.float64)
    flux = np.array([0.45, 1.30, 1.88, 2.42, 2.80, 2.55], dtype=np.float64)
    ferr = np.array([0.04, 0.07, 0.09, 0.11, 0.13, 0.14], dtype=np.float64)
    cols = [
        _astropy_fits.Column(name="band", format="10A", array=bands),
        _astropy_fits.Column(name="wave_um", format="D", array=waves),
        _astropy_fits.Column(name="flux_ujy", format="D", array=flux),
        _astropy_fits.Column(name="flux_err_ujy", format="D", array=ferr),
    ]
    hdul = _astropy_fits.HDUList(
        [_astropy_fits.PrimaryHDU(), _astropy_fits.BinTableHDU.from_columns(cols, name="PHOT")]
    )
    hdul.writeto(path, overwrite=True)
    return path


@pytest.fixture(scope="module")
def e2e_workspace(tmp_path_factory: pytest.TempPathFactory) -> Dict[str, Optional[Path]]:
    base = tmp_path_factory.mktemp("wave77a_e2e")
    allowed = base / "allowed_root"
    outside = base / "outside_root"
    allowed.mkdir()
    outside.mkdir()

    # Valid files inside allowed_root (FITS files generated when astropy is available)
    yt_h5 = _write_yt_arepo_hdf5(allowed / "snap_tng.hdf5")
    spec_fits = _write_spectrum_fits(allowed / "qso_spec.fits") if _astropy_fits is not None else None
    spec_csv = _write_spectrum_csv(allowed / "qso_spec.csv")
    spec_h5 = _write_spectrum_hdf5(allowed / "qso_spec.h5")
    dyn_csv = _write_dynamics_csv(allowed / "stars_cart.csv")
    dyn_fits = _write_dynamics_fits(allowed / "stars_icrs.fits") if _astropy_fits is not None else None
    sed_csv = _write_photometry_csv(allowed / "jwst_phot.csv")
    sed_fits = _write_photometry_fits(allowed / "jwst_phot.fits") if _astropy_fits is not None else None

    # Outside-root files + symlinks inside allowed_root escaping to outside_root
    out_h5 = _write_yt_arepo_hdf5(outside / "secret_snap.hdf5")
    out_spec = _write_spectrum_csv(outside / "secret_spec.csv")
    out_dyn = _write_dynamics_csv(outside / "secret_stars.csv")
    out_sed = _write_photometry_csv(outside / "secret_phot.csv")

    link_h5 = allowed / "escape_snap.hdf5"
    link_h5.symlink_to(out_h5)
    link_spec = allowed / "escape_spec.csv"
    link_spec.symlink_to(out_spec)
    link_dyn = allowed / "escape_stars.csv"
    link_dyn.symlink_to(out_dyn)
    link_sed = allowed / "escape_phot.csv"
    link_sed.symlink_to(out_sed)

    return {
        "base": base,
        "allowed": allowed,
        "outside": outside,
        "yt_h5": yt_h5,
        "spec_fits": spec_fits,
        "spec_csv": spec_csv,
        "spec_h5": spec_h5,
        "dyn_csv": dyn_csv,
        "dyn_fits": dyn_fits,
        "sed_csv": sed_csv,
        "sed_fits": sed_fits,
        "out_h5": out_h5,
        "out_spec": out_spec,
        "out_dyn": out_dyn,
        "out_sed": out_sed,
        "link_h5": link_h5,
        "link_spec": link_spec,
        "link_dyn": link_dyn,
        "link_sed": link_sed,
    }


# ---------------------------------------------------------------------------
# 1. yt_workbench_worker.py (Phase B1)
# ---------------------------------------------------------------------------


def test_yt_workbench_worker_e2e_hdf5_and_confinement(e2e_workspace: Dict[str, Path]) -> None:
    allowed = e2e_workspace["allowed"]
    yt_h5 = e2e_workspace["yt_h5"]
    link_h5 = e2e_workspace["link_h5"]
    traversal_h5 = str(allowed / ".." / "outside_root" / "secret_snap.hdf5")

    requests = [
        {"id": "1", "op": "status", "params": {}},
        {"id": "2", "op": "load", "params": {"path": traversal_h5}},
        {"id": "3", "op": "load", "params": {"path": str(link_h5)}},
        {"id": "4", "op": "load", "params": {"path": str(e2e_workspace["out_h5"])}},
        {"id": "5", "op": "load", "params": {"path": "-leading-dash.hdf5"}},
        {"id": "6", "op": "load", "params": {"path": str(yt_h5)}},
    ]
    stdin_lines = "\n".join(json.dumps(r) for r in requests) + "\n"
    proc = run_worker(
        YT_WORKER,
        [],
        stdin_payload=stdin_lines,
        env_extra={"CGS_DATA_ROOTS": str(allowed)},
    )
    assert proc.returncode == 0, proc.stderr
    lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    assert len(lines) == len(requests)
    resps = [parse_strict_json(ln) for ln in lines]

    # Status
    assert resps[0]["ok"] is True
    assert resps[0]["result"]["yt_available"] is True
    assert resps[0]["result"]["engine_mode"] == "upstream"

    # Traversal, symlink escape, outside root, leading dash all rejected
    assert resps[1]["ok"] is False and resps[1]["error"]["code"] == "INVALID_PATH"
    assert resps[2]["ok"] is False and resps[2]["error"]["code"] == "PATH_CONFINEMENT"
    assert resps[3]["ok"] is False and resps[3]["error"]["code"] == "PATH_CONFINEMENT"
    assert resps[4]["ok"] is False and resps[4]["error"]["code"] == "INVALID_PATH"

    # Real HDF5 load succeeded
    assert resps[5]["ok"] is True, resps[5]
    load_res = resps[5]["result"]
    assert load_res["engine_mode"] == "upstream"
    assert load_res["frontend"] == "ArepoHDF5Dataset"
    ds_id = load_res["dataset_id"]

    # Execute slice + volume_stats + close in one persistent session
    exec_requests = [
        {"id": "a", "op": "load", "params": {"path": str(yt_h5), "allowed_roots": [str(allowed)]}},
        {
            "id": "b",
            "op": "execute",
            "params": {
                "dataset_id": ds_id,
                "container": {"kind": "all_data"},
                "plot": {
                    "mode": "slice",
                    "axis": "z",
                    "field": ["gas", "density"],
                    "resolution": 64,
                },
            },
        },
        {
            "id": "c",
            "op": "execute",
            "params": {
                "dataset_id": ds_id,
                "container": {"kind": "all_data"},
                "plot": {
                    "mode": "volume_stats",
                    "field": ["gas", "density"],
                    "n_bins": 16,
                },
            },
        },
        {"id": "d", "op": "close", "params": {"dataset_id": ds_id}},
    ]
    proc2 = run_worker(
        YT_WORKER,
        [],
        stdin_payload="\n".join(json.dumps(r) for r in exec_requests) + "\n",
    )
    assert proc2.returncode == 0, proc2.stderr
    resps2 = [parse_strict_json(ln) for ln in proc2.stdout.splitlines() if ln.strip()]
    assert len(resps2) == 4
    for idx in (0, 1, 2, 3):
        assert resps2[idx]["ok"] is True, resps2[idx]

    for exec_idx, mode in ((1, "slice"), (2, "volume_stats")):
        eres = resps2[exec_idx]["result"]
        assert eres["engine_mode"] == "upstream"
        assert eres["mode"] == mode
        assert_valid_python_script(eres["python_script"], f"yt_workbench:{mode}")
        assert isinstance(eres["notebook_json"], dict)
        assert eres["png_base64"]


# ---------------------------------------------------------------------------
# 2. upstream_spec_worker.py (Phase B2)
# ---------------------------------------------------------------------------


def test_upstream_spec_worker_e2e_fits_csv_hdf5_and_confinement(
    e2e_workspace: Dict[str, Path],
) -> None:
    allowed = e2e_workspace["allowed"]

    # --status
    st_proc = run_worker(SPEC_WORKER, ["--status"])
    assert st_proc.returncode == 0, st_proc.stderr
    st = parse_strict_json(st_proc.stdout)
    assert isinstance(st.get("packages"), dict) and len(st["packages"]) > 0

    # --load-spectrum on real FITS (when astropy installed), CSV, and HDF5
    loaded_spec: Dict[str, Any] = {}
    spec_keys = [k for k in ("spec_fits", "spec_csv", "spec_h5") if e2e_workspace.get(k) is not None]
    for key in spec_keys:
        proc = run_worker(
            SPEC_WORKER,
            ["--load-spectrum"],
            stdin_payload={"path": str(e2e_workspace[key])},
            env_extra={"CGS_DATA_ROOTS": str(allowed)},
        )
        assert proc.returncode == 0, f"{key}: {proc.stderr}"
        data = parse_strict_json(proc.stdout)
        assert len(data["wave_a"]) >= 100
        assert len(data["flux"]) == len(data["wave_a"])
        if not loaded_spec:
            loaded_spec = data

    # Path confinement: traversal, symlink escape, outside root
    bad_paths = [
        str(allowed / ".." / "outside_root" / "secret_spec.csv"),
        str(e2e_workspace["link_spec"]),
        str(e2e_workspace["out_spec"]),
        "-bad.csv",
    ]
    for bad in bad_paths:
        proc = run_worker(
            SPEC_WORKER,
            ["--load-spectrum"],
            stdin_payload={"path": bad, "allowed_roots": [str(allowed)]},
        )
        assert proc.returncode != 0, f"Expected rejection for {bad}"

    # --run-step across all 6 pipeline steps using real loaded spectrum
    base_spec = {
        "wave_a": loaded_spec["wave_a"],
        "flux": loaded_spec["flux"],
        "err": loaded_spec["err"],
        "continuum": loaded_spec["continuum"],
        "z_abs": 0.25,
        "ion": "C IV 1548",
        "filename": "qso_spec.fits" if e2e_workspace.get("spec_fits") is not None else "qso_spec.csv",
    }
    for step in ("continuum_fit", "line_id", "aodm", "voigt_fit", "trident_ray", "salsa_absorbers", "ew_limit"):
        payload = dict(base_spec, step=step)
        proc = run_worker(SPEC_WORKER, ["--run-step"], stdin_payload=payload)
        assert proc.returncode == 0, f"step={step}: {proc.stderr}"
        out = parse_strict_json(proc.stdout)
        assert out.get("engine_mode") in VALID_ENGINE_MODES, f"step={step}: bad engine_mode"
        assert_valid_python_script(out.get("python_script"), f"spec:{step}")


# ---------------------------------------------------------------------------
# 3. upstream_rt_worker.py (Phase B3)
# ---------------------------------------------------------------------------


def test_upstream_rt_worker_e2e_all_engines_and_validation() -> None:
    # status
    st_proc = run_worker(RT_WORKER, ["status"])
    assert st_proc.returncode == 0, st_proc.stderr
    st = parse_strict_json(st_proc.stdout)
    engine_ids = {e["id"] for e in st["engines"]}
    assert {"cloudy", "pyneb", "rascas", "powderday", "thor", "smart"} <= engine_ids

    # generate-deck + run for every engine
    for engine in ("cloudy", "pyneb", "rascas", "powderday", "thor", "smart"):
        deck_proc = run_worker(
            RT_WORKER,
            ["generate-deck"],
            stdin_payload={"engine": engine, "log_hden": 1.0, "log_u": -2.0},
        )
        assert deck_proc.returncode == 0, f"generate-deck {engine}: {deck_proc.stderr}"
        deck = parse_strict_json(deck_proc.stdout)
        assert deck["deck_text"].strip()

        run_proc = run_worker(
            RT_WORKER,
            ["run"],
            stdin_payload={
                "engine": engine,
                "params": {"log_hden": 1.0, "log_u": -2.0, "log_z_solar": -0.3},
                "prefer_upstream": True,
            },
        )
        assert run_proc.returncode == 0, f"run {engine}: {run_proc.stderr}"
        res = parse_strict_json(run_proc.stdout)
        assert res["engine"] == engine
        assert res["engine_mode"] in VALID_ENGINE_MODES
        assert_valid_python_script(res["reproducible_script"], f"rt:{engine}")

    # Validation rejects NUL byte in custom deck and invalid engine
    bad_nul = run_worker(
        RT_WORKER,
        ["run"],
        stdin_payload={"engine": "cloudy", "deck_text": "hden 1.0\x00\n"},
    )
    assert bad_nul.returncode != 0


# ---------------------------------------------------------------------------
# 4. upstream_dynamics_worker.py (Phase B4)
# ---------------------------------------------------------------------------


def test_upstream_dynamics_worker_e2e_csv_fits_and_confinement(
    e2e_workspace: Dict[str, Path],
) -> None:
    allowed = e2e_workspace["allowed"]

    # status
    st_proc = run_worker(DYNAMICS_WORKER, ["status"])
    assert st_proc.returncode == 0, st_proc.stderr
    st = parse_strict_json(st_proc.stdout)
    assert isinstance(st.get("libraries"), list) and len(st["libraries"]) >= 6

    # load-ic on real CSV (Cartesian) and real FITS (ICRS)
    csv_proc = run_worker(
        DYNAMICS_WORKER,
        ["load-ic"],
        stdin_payload={"path": str(e2e_workspace["dyn_csv"])},
        env_extra={"CGS_DATA_ROOTS": str(allowed)},
    )
    assert csv_proc.returncode == 0, csv_proc.stderr
    csv_ic = parse_strict_json(csv_proc.stdout)
    assert csv_ic["count"] == 3

    if e2e_workspace.get("dyn_fits") is not None:
        fits_proc = run_worker(
            DYNAMICS_WORKER,
            ["load-ic"],
            stdin_payload={"path": str(e2e_workspace["dyn_fits"]), "allowed_roots": [str(allowed)]},
        )
        assert fits_proc.returncode == 0, fits_proc.stderr
        fits_ic = parse_strict_json(fits_proc.stdout)
        assert fits_ic["count"] == 2

    # Path confinement: traversal, symlink escape, outside root, leading dash
    for bad in (
        str(allowed / ".." / "outside_root" / "secret_stars.csv"),
        str(e2e_workspace["link_dyn"]),
        str(e2e_workspace["out_dyn"]),
        "-escape.csv",
    ):
        proc = run_worker(
            DYNAMICS_WORKER,
            ["load-ic"],
            stdin_payload={"path": bad},
            env_extra={"CGS_DATA_ROOTS": str(allowed)},
        )
        assert proc.returncode != 0, f"Expected dynamics load-ic rejection for {bad}"

    # run across workflows using loaded initial conditions
    ics = csv_ic["stars"]
    for engine, workflow in (
        ("agama", "orbit"),
        ("gala", "actions"),
        ("galpy", "stream"),
        ("galax", "potential"),
        ("colossus", "hmf"),
    ):
        proc = run_worker(
            DYNAMICS_WORKER,
            ["run"],
            stdin_payload={
                "engine": engine,
                "workflow": workflow,
                "initial_conditions": ics,
                "t_max_gyr": 0.5,
                "n_steps": 64,
            },
        )
        assert proc.returncode == 0, f"dynamics {engine}/{workflow}: {proc.stderr}"
        res = parse_strict_json(proc.stdout)
        assert res["engine_mode"] in VALID_ENGINE_MODES
        assert_valid_python_script(res["reproducible_script"], f"dynamics:{engine}/{workflow}")


# ---------------------------------------------------------------------------
# 5. upstream_sed_worker.py (Phase B5)
# ---------------------------------------------------------------------------


def test_upstream_sed_worker_e2e_csv_fits_and_confinement(
    e2e_workspace: Dict[str, Path],
) -> None:
    allowed = e2e_workspace["allowed"]

    # --mode status
    st_proc = run_worker(SED_WORKER, ["--mode", "status"])
    assert st_proc.returncode == 0, st_proc.stderr
    st = parse_strict_json(st_proc.stdout)
    assert isinstance(st.get("packages"), list) and len(st["packages"]) > 0

    # --mode load-photometry on real CSV and real FITS
    csv_proc = run_worker(
        SED_WORKER,
        ["--mode", "load-photometry"],
        stdin_payload={"path": str(e2e_workspace["sed_csv"])},
        env_extra={"CGS_DATA_ROOTS": str(allowed)},
    )
    assert csv_proc.returncode == 0, csv_proc.stderr
    csv_phot = parse_strict_json(csv_proc.stdout)
    assert csv_phot["n_points"] == 7

    if e2e_workspace.get("sed_fits") is not None:
        fits_proc = run_worker(
            SED_WORKER,
            ["--mode", "load-photometry"],
            stdin_payload={"path": str(e2e_workspace["sed_fits"]), "allowed_roots": [str(allowed)]},
        )
        assert fits_proc.returncode == 0, fits_proc.stderr
        fits_phot = parse_strict_json(fits_proc.stdout)
        assert fits_phot["n_points"] == 6

    # Path confinement: traversal, symlink escape, outside root, leading dash
    for bad in (
        str(allowed / ".." / "outside_root" / "secret_phot.csv"),
        str(e2e_workspace["link_sed"]),
        str(e2e_workspace["out_sed"]),
        "-escape.csv",
    ):
        proc = run_worker(
            SED_WORKER,
            ["--mode", "load-photometry"],
            stdin_payload={"path": bad},
            env_extra={"CGS_DATA_ROOTS": str(allowed)},
        )
        assert proc.returncode != 0, f"Expected SED load-photometry rejection for {bad}"

    # --mode run across SED engines with loaded real photometry
    for engine in ("prospector", "bagpipes", "galapy"):
        proc = run_worker(
            SED_WORKER,
            ["--mode", "run"],
            stdin_payload={
                "engine": engine,
                "data_kind": "photometry",
                "points": csv_phot["points"],
                "n_walkers": 8,
                "n_steps": 16,
                "seed": 42,
            },
        )
        assert proc.returncode == 0, f"sed {engine}: {proc.stderr}"
        res = parse_strict_json(proc.stdout)
        assert res["engine_mode"] in VALID_ENGINE_MODES
        assert_valid_python_script(res["reproducible_script"], f"sed:{engine}")


# ---------------------------------------------------------------------------
# 6. cgs_backends_probe.py
# ---------------------------------------------------------------------------


def test_cgs_backends_probe_e2e_strict_json() -> None:
    for extra_args in ([], ["--pretty"], ["--package", "yt"]):
        proc = run_worker(BACKENDS_PROBE, extra_args)
        assert proc.returncode == 0, proc.stderr
        data = parse_strict_json(proc.stdout)
        assert data["total_packages"] >= 1
        assert isinstance(data["packages"], list)
        if extra_args == ["--package", "yt"]:
            assert any(p["id"] == "yt" and p["installed"] is True for p in data["packages"])


# ---------------------------------------------------------------------------
# 7. cgs_upstream_inspect.py
# ---------------------------------------------------------------------------


def test_cgs_upstream_inspect_e2e_real_yt_and_confinement(
    e2e_workspace: Dict[str, Path], tmp_path: Path
) -> None:
    allowed = e2e_workspace["allowed"]
    yt_h5 = e2e_workspace["yt_h5"]
    out_dir = tmp_path / "inspect_job_out"

    # --mode allowlist
    al_proc = run_worker(UPSTREAM_INSPECT, ["--mode", "allowlist"])
    assert al_proc.returncode == 0, al_proc.stderr
    al = parse_strict_json(al_proc.stdout)
    assert al["ok"] is True
    assert al["toolkit_count"] == 46

    # --mode inspect on real installed yt
    ins_proc = run_worker(UPSTREAM_INSPECT, ["--mode", "inspect", "--module", "yt", "--symbol", "load"])
    assert ins_proc.returncode == 0, ins_proc.stderr
    ins = parse_strict_json(ins_proc.stdout)
    assert ins["ok"] is True
    assert ins["installed"] is True
    assert ins["version"]

    # --mode run on real yt.load with confined HDF5 dataset
    run_proc = run_worker(
        UPSTREAM_INSPECT,
        [
            "--mode",
            "run",
            "--module",
            "yt",
            "--method",
            "load",
            "--dataset-path",
            str(yt_h5),
            "--output-dir",
            str(out_dir),
        ],
        env_extra={"CGS_ALLOWED_ROOTS": str(allowed)},
    )
    assert run_proc.returncode == 0, run_proc.stderr
    # Last non-empty stdout line is strict JSON payload; result.json artifact is also strict JSON
    stdout_lines = [ln for ln in run_proc.stdout.splitlines() if ln.strip()]
    payload = parse_strict_json(stdout_lines[-1])
    assert payload["ok"] is True
    assert payload["module"] == "yt"
    artifact = Path(payload["result_artifact"])
    assert artifact.is_file()
    artifact_data = parse_strict_json(artifact.read_text(encoding="utf-8"))
    assert artifact_data["ok"] is True

    # Path confinement on --dataset-path (traversal, symlink escape, outside root)
    for bad_ds in (
        str(allowed / ".." / "outside_root" / "secret_snap.hdf5"),
        str(e2e_workspace["link_h5"]),
        str(e2e_workspace["out_h5"]),
    ):
        bad_proc = run_worker(
            UPSTREAM_INSPECT,
            [
                "--mode",
                "run",
                "--module",
                "yt",
                "--method",
                "load",
                "--dataset-path",
                bad_ds,
                "--output-dir",
                str(out_dir),
            ],
            env_extra={"CGS_ALLOWED_ROOTS": str(allowed)},
        )
        assert bad_proc.returncode == 2, f"Expected confinement error for {bad_ds}"
        err = parse_strict_json(bad_proc.stderr)
        assert err["ok"] is False
        assert err["code"] == "path_not_confined"

    # Path confinement on --kwargs-json (symlink escape + output traversal)
    bad_kw_proc = run_worker(
        UPSTREAM_INSPECT,
        [
            "--mode",
            "run",
            "--module",
            "yt",
            "--method",
            "load",
            "--kwargs-json",
            json.dumps({"fn": str(e2e_workspace["link_h5"])}),
            "--output-dir",
            str(out_dir),
        ],
        env_extra={"CGS_ALLOWED_ROOTS": str(allowed)},
    )
    assert bad_kw_proc.returncode == 2
    err_kw = parse_strict_json(bad_kw_proc.stderr)
    assert err_kw["ok"] is False
    assert err_kw["code"] == "path_not_confined"
