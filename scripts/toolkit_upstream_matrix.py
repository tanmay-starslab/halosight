#!/usr/bin/env python3
"""Toolkit upstream execution matrix (item 89C).

Runs every upstream route of the four Python workbench workers in the active
Python environment, reads the backend probe, and writes
`docs/TOOLKIT_UPSTREAM_MATRIX.md`: one row per toolkit with the engine its run
endpoint uses and the engine the workbench route actually reported.

    python scripts/toolkit_upstream_matrix.py            # print JSON observations
    python scripts/toolkit_upstream_matrix.py --write    # also rewrite the Markdown
"""

from __future__ import annotations

import argparse
import json
import math
import platform
import subprocess
import sys
import urllib.parse
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SCRIPTS = REPO / "scripts"
DOC = REPO / "docs" / "TOOLKIT_UPSTREAM_MATRIX.md"
TIMEOUT_S = 600

# cgs-core stem -> UI toolkit id (ui/src/lib/toolkitIds.ts).
TOOLKITS = {
    "agama": "agama", "arepo_sublink": "arepo-sublink", "athena": "athena", "bagpipes": "bagpipes",
    "camb_class": "camb-class", "cigale": "cigale", "cloudy": "cloudy", "colossus": "colossus",
    "dsps": "dsps", "eazy_sextractor": "eazy-sextractor", "emcee_dynesty": "emcee-dynesty",
    "enzo_grackle": "enzo-grackle", "galapy": "galapy", "galax": "galax", "galfit": "galfit",
    "galpy": "galpy-gala", "gizmo_fire": "gizmo-fire", "grizli": "grizli", "halotools": "halotools",
    "halox": "halox", "lenstronomy": "lenstronomy", "linetools": "linetools", "mesa": "mesa",
    "msaexp": "msaexp", "phoebe": "phoebe", "pianistpy": "pianistpy", "powderday": "powderday",
    "ppxf": "ppxf", "prospector": "prospector", "pyigm": "pyigm", "pynbody": "pynbody-tangos",
    "pyneb": "pyneb", "radex": "radex", "ramses": "ramses", "rascas": "rascas", "rbcodes": "rbcodes",
    "rebound": "rebound", "rockstar": "rockstar", "skirt": "skirt", "smart": "smart", "swift": "swift",
    "thor": "thor", "trident_yt": "trident-yt", "voigtfit": "voigtfit", "vpfit": "vpfit", "xspec": "xspec",
}

# Toolkit run endpoints that can execute the upstream package (everything else is native Rust;
# the only other subprocesses in crates/cgs-core/src/*_toolkit.rs are install probes).
ENDPOINT_UPSTREAM = {
    "agama": "upstream_agama (<ver>) via POST /api/toolkits/agama/run when agama is importable and backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_dynamics_worker.py)",
    "arepo-sublink": "upstream_illustris_python (<ver>) via POST /api/toolkits/arepo-sublink/run when an HDF5 snapshot/SubFind catalog upload_ref is supplied and backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_mcmc_sim_worker.py)",
    "bagpipes": "upstream_bagpipes (<ver>) via POST /api/toolkits/bagpipes/upstream or POST /api/toolkits/bagpipes/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_bagpipes_prospector_worker.py)",
    "camb-class": "engine_mode=\"upstream\" via POST /api/toolkits/camb-class/upstream or POST /api/toolkits/camb-class/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_cosmo_igm_worker.py)",
    "cigale": "upstream_pcigale (<ver>) via POST /api/toolkits/cigale/upstream or POST /api/toolkits/cigale/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_cosmo_igm_worker.py)",
    "colossus": "upstream_colossus (<ver>) via POST /api/toolkits/colossus/upstream or POST /api/toolkits/colossus/run with JSON prefer_upstream=true or engine_mode=\"upstream\" (scripts/upstream_cosmo_igm_worker.py)",
    "dsps": "upstream_dsps (<ver>) via POST /api/toolkits/dsps/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_dsps_worker.py)",
    "eazy-sextractor": "upstream_sep (<ver>) via POST /api/toolkits/eazy-sextractor/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_eazy_sextractor_worker.py)",
    "emcee-dynesty": "upstream_emcee / upstream_dynesty (<ver>) via POST /api/toolkits/emcee-dynesty/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_emcee_dynesty_worker.py)",
    "galapy": "upstream_galapy (<ver>) via POST /api/toolkits/galapy/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_galapy_worker.py)",
    "galax": "upstream_galax (<ver>) via POST /api/toolkits/galax/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_dynamics_worker.py)",
    "galfit": "upstream_statmorph (<ver>) Python companion (compiled GALFIT C binary is external/user-installed only) via POST /api/toolkits/galfit/upstream or POST /api/toolkits/galfit/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_mcmc_sim_worker.py)",
    "galpy-gala": "upstream_galpy / upstream_gala (<ver>) via POST /api/toolkits/galpy-gala/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_dynamics_worker.py)",
    "gizmo-fire": "upstream_gizmo_analysis (<ver>) via POST /api/toolkits/gizmo-fire/run when an HDF5 snapshot upload_ref is supplied and backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_mcmc_sim_worker.py)",
    "grizli": "engine_mode=\"upstream\" via POST /api/toolkits/grizli/run when beams_fits_path (*.beams.fits) is supplied and backend mode is not preview (scripts/upstream_grizli_worker.py)",
    "halotools": "upstream halomod/halotools via POST /api/toolkits/halotools/upstream or POST /api/toolkits/halotools/run?prefer_upstream=true (scripts/upstream_cosmo_igm_worker.py)",
    "halox": "upstream_halox (<ver>) via POST /api/toolkits/halox/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_dynamics_worker.py)",
    "lenstronomy": "engine_used=\"upstream\" / engine_mode=\"upstream\" via POST /api/toolkits/lenstronomy/run when lenstronomy is installed and engine_mode is auto or upstream (scripts/upstream_lenstronomy_worker.py)",
    "linetools": "upstream_linetools (<ver>) via POST /api/toolkits/linetools/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_spec_worker.py)",
    "msaexp": "upstream_msaexp (<ver>) via POST /api/toolkits/msaexp/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_sed_worker.py)",
    "phoebe": "engine_used=\"upstream_phoebe\" / engine_mode=\"upstream\" via POST /api/toolkits/phoebe/run when phoebe is installed and engine_mode is auto or upstream (scripts/upstream_phoebe_worker.py)",
    "pianistpy": "upstream_pianistpy (<ver>) via POST /api/toolkits/pianistpy/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_pianistpy_worker.py)",
    "ppxf": "engine_mode=\"upstream\" via POST /api/toolkits/ppxf/run when ppxf is installed and engine_mode is auto or upstream (scripts/upstream_ppxf_worker.py)",
    "prospector": "upstream_prospector (<ver>) via POST /api/toolkits/prospector/upstream or POST /api/toolkits/prospector/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_bagpipes_prospector_worker.py)",
    "pyigm": "upstream_pyigm (<ver>) via POST /api/toolkits/pyigm/upstream or POST /api/toolkits/pyigm/run with JSON prefer_upstream=true or engine_mode=\"upstream\" (scripts/upstream_cosmo_igm_worker.py)",
    "pynbody-tangos": "upstream_pynbody (<ver>) via POST /api/toolkits/pynbody-tangos/upstream or POST /api/toolkits/pynbody-tangos/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_wave3d_worker.py)",
    "pyneb": "external_pyneb when PyNeb is installed and mode is Upstream / external_pyneb (crates/cgs-server/src/pyneb_toolkit_api.rs)",
    "radex": "engine_used=\"upstream_pythonradex\" / engine_mode=\"upstream\" via POST /api/toolkits/radex/run when pythonradex is installed and engine_mode is auto or upstream (scripts/upstream_radex_worker.py)",
    "ramses": "upstream_osyris / upstream_yt (<ver>) via POST /api/toolkits/ramses/run when a RAMSES/AMR upload_ref is supplied and backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_mcmc_sim_worker.py)",
    "rbcodes": "python_rbcodes_bridge when prefer_python_bridge, Legendre continuum, rbcodes is installed and its line list has the "
               "requested line within one pixel; its log N is used only when rbcodes' own f-value equals the request f_osc "
               "and it is a detection (crates/cgs-core/src/rbcodes_toolkit.rs)",
    "rebound": "execution_mode=\"upstream\" via POST /api/toolkits/rebound/run when rebound is installed and engine_mode is auto or upstream (scripts/upstream_rebound_worker.py)",
    "rockstar": "upstream_pynbody (<ver>), pynbody measuring the built-in finder's host halo, via POST /api/toolkits/rockstar/upstream or POST /api/toolkits/rockstar/run when backend mode is Upstream or prefer_upstream=true (scripts/upstream_lab_worker.py; scripts/upstream_rockstar_worker.py for an uploaded catalog)",
    "swift": "upstream_swiftsimio (<ver>) HDF5 snapshot reader (compiled SWIFT C/MPI binary is external/user-installed only) via POST /api/toolkits/swift/upstream or POST /api/toolkits/swift/run when confined snapshot_path (*.hdf5/*.h5) is supplied and backend mode is not preview (scripts/upstream_mcmc_sim_worker.py)",
    "trident-yt": "upstream_yt / upstream_yt+trident (<ver>) via POST /api/toolkits/trident-yt/upstream or POST /api/toolkits/trident-yt/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (scripts/upstream_wave3d_worker.py)",
    "voigtfit": "upstream_voigtfit (<ver>) via POST /api/toolkits/voigtfit/upstream or POST /api/toolkits/voigtfit/run when backend mode is Upstream or JSON prefer_upstream=true / engine_mode=\"upstream\" (crates/cgs-server/src/voigtfit_toolkit_api.rs)",
}

# Workbench routes: toolkit id -> list of (worker, argv, payload, label).
_SPEC = {"z_abs": 0.0}
_IC = None  # dynamics worker falls back to its default initial conditions
_PHOT = {"data_kind": "photometry", "n_walkers": 10, "n_steps": 40, "seed": 42}


def _validate_server_url(server: str) -> str:
    """Validate an http(s) server base URL (no control chars, userinfo, query, or fragment)."""
    if not isinstance(server, str):
        raise ValueError(f"Invalid server URL {server!r}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in server):
        raise ValueError("Invalid server URL: control characters are not allowed")
    cleaned = server.strip().rstrip("/")
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid server URL {server!r}: only http:// and https:// URLs with a host are allowed")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Invalid server URL: embedded credentials are not allowed")
    if parsed.query or parsed.fragment:
        raise ValueError("Invalid server URL: query strings and fragments are not allowed")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in server URL {server!r}: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port} in server URL {server!r}: must be in 1..=65535")
    return cleaned


def _nirspec_g235m_points(z: float = 2.55, n: int = 1200) -> list:
    """Noise-free G235M-sampled spectrum: 1.1 uJy continuum plus H-beta, [OIII] and H-alpha at R = 1500."""
    if isinstance(n, bool) or not isinstance(n, int) or n < 2:
        raise ValueError(f"n must be an integer >= 2, got {n!r}")
    if isinstance(z, bool) or not isinstance(z, (int, float)) or not math.isfinite(float(z)) or float(z) <= -1.0:
        raise ValueError(f"z must be a finite number > -1, got {z!r}")
    z_f = float(z)
    lines = ((0.486268, 3.0), (0.496030, 4.0), (0.500824, 12.0), (0.656461, 9.0))
    pts = []
    for i in range(n):
        w = 1.66 + (3.17 - 1.66) * i / (n - 1)
        f = 1.1 + sum(
            a * math.exp(-0.5 * ((w - c * (1 + z_f)) / (c * (1 + z_f) / (2.3548 * 1500.0))) ** 2)
            for c, a in lines
        )
        pts.append({"label": f"p{i}", "wave_um": w, "flux_ujy": f, "err_ujy": 0.05})
    return pts


_NIRSPEC = {"engine": "msaexp", "data_kind": "spectrum_1d", "grating": "g235m", "priors": {"z": [2.3, 2.8]},
            "points": _nirspec_g235m_points()}
_RT = {"params": {"log_hden": 1.0, "log_u": -2.0, "log_z_solar": -0.3}, "prefer_upstream": True}
ROUTES = {
    "linetools": [("upstream_spec_worker.py", ["--run-step"], {**_SPEC, "step": "line_id"}, "spec line_id")],
    "rbcodes": [("upstream_spec_worker.py", ["--run-step"], {**_SPEC, "step": "aodm"}, "spec aodm")],
    "voigtfit": [("upstream_spec_worker.py", ["--run-step"], {**_SPEC, "step": "voigt_fit"}, "spec voigt_fit")],
    "trident-yt": [("upstream_spec_worker.py", ["--run-step"], {**_SPEC, "step": "trident_ray"}, "spec trident_ray")],
    **{e: [("upstream_rt_worker.py", ["run"], {"engine": e, **_RT}, f"rt {e}")]
       for e in ("cloudy", "pyneb", "rascas", "powderday", "thor", "smart")},
    "agama": [("upstream_dynamics_worker.py", ["run"], {"engine": "agama", "workflow": "orbit", "t_max_gyr": 0.5, "n_steps": 64}, "dynamics agama orbit")],
    "galax": [("upstream_dynamics_worker.py", ["run"], {"engine": "galax", "workflow": "potential", "t_max_gyr": 0.5, "n_steps": 64}, "dynamics galax potential")],
    "galpy-gala": [
        ("upstream_dynamics_worker.py", ["run"], {"engine": "galpy", "workflow": "orbit", "t_max_gyr": 0.5, "n_steps": 64}, "dynamics galpy orbit"),
        ("upstream_dynamics_worker.py", ["run"], {"engine": "gala", "workflow": "orbit", "t_max_gyr": 0.5, "n_steps": 64}, "dynamics gala orbit"),
    ],
    "halox": [("upstream_dynamics_worker.py", ["run"], {"engine": "halox", "workflow": "hmf"}, "dynamics halox hmf")],
    "colossus": [
        ("upstream_dynamics_worker.py", ["run"], {"engine": "colossus", "workflow": "hmf"}, "dynamics colossus hmf"),
        ("upstream_cosmo_igm_worker.py", ["--toolkit", "colossus"], {"redshift": 0.2}, "cosmo_igm colossus"),
    ],
    "halotools": [("upstream_cosmo_igm_worker.py", ["--toolkit", "halotools"], {"preset": "sdss_mr21", "redshift": 0.1}, "cosmo_igm halotools")],
    "camb-class": [("upstream_cosmo_igm_worker.py", ["--toolkit", "camb-class"], {"code_target": "camb", "h0": 67.36, "l_max": 1200, "num_k": 48}, "cosmo_igm camb-class")],
    "pyigm": [("upstream_cosmo_igm_worker.py", ["--toolkit", "pyigm"], {"cddf_model": "prochaska2014", "redshift": 2.4}, "cosmo_igm pyigm")],
    # msaexp fits 1D spectra, so it gets a NIRSpec G235M spectrum rather than photometry.
    "msaexp": [("upstream_sed_worker.py", ["--mode", "run"], _NIRSPEC, "sed msaexp")],
    **{e: [("upstream_sed_worker.py", ["--mode", "run"], {"engine": e, **_PHOT}, f"sed {e}")]
       for e in ("grizli", "bagpipes", "prospector", "dsps", "galapy", "ppxf")},
    "emcee-dynesty": [
        ("upstream_sed_worker.py", ["--mode", "run"], {"engine": "prospector", "sampler": "emcee", **_PHOT}, "sed sampler emcee"),
        ("upstream_sed_worker.py", ["--mode", "run"], {"engine": "prospector", "sampler": "dynesty", **_PHOT}, "sed sampler dynesty"),
    ],
    "galfit": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "galfit"], {"params": {"preset": "exp_disk_n1", "psf_fwhm_px": 2.2, "snr": 80.0}}, "mcmc-sim galfit"),
    ],
    "swift": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "swift"], {"params": {"preset": "flamingo_l1_m8"}}, "mcmc-sim swift"),
    ],
    "pynbody-tangos": [
        ("upstream_wave3d_worker.py", ["--mode", "run", "--toolkit", "pynbody"], {"params": {"preset": "nihao_mw", "alignment": "face_on", "n_bins": 16, "log10_m200": 12.08, "concentration": 10.5, "r200_kpc": 212.0}}, "wave3d pynbody"),
    ],
    "enzo-grackle": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "enzo-grackle"], {"params": {"preset": "pop3_minihalo"}}, "mcmc-sim enzo-grackle"),
    ],
    "gizmo-fire": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "gizmo-fire"], {"params": {"r_vir_kpc": 200.0}}, "mcmc-sim gizmo-fire"),
    ],
    "arepo-sublink": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "arepo-sublink"], {"params": {"snap_num": 99}}, "mcmc-sim arepo-sublink"),
    ],
    "ramses": [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "ramses"], {"params": {}}, "mcmc-sim ramses"),
    ],
}
# Backend probe toolkit ids that differ from the UI id.
PROBE_ALIAS = {"trident": "trident-yt", "athena-read": "athena", "smart-astro": "smart", "thor-orbit": "thor"}


def _synthetic_spectrum() -> dict:
    """Unit-continuum spectrum, 1000-1600 A, with Gaussian O VI 1032, H I 1216 and C IV 1548 absorbers at z=0 (S/N 30).

    Each workbench step uses its own default transition, so the spectrum covers all three.
    """
    wave = [1000.0 + 0.05 * i for i in range(12000)]
    lines = (1031.926, 1215.670, 1548.204)
    flux = [1.0 - sum(0.6 * math.exp(-0.5 * ((w - c) / 0.12) ** 2) for c in lines) for w in wave]
    return {"wave_a": wave, "flux": flux, "err": [1.0 / 30.0] * len(wave), "continuum": [1.0] * len(wave)}


def _format_warnings(raw_warnings: object) -> str:
    if isinstance(raw_warnings, str):
        return raw_warnings
    if isinstance(raw_warnings, (list, tuple)):
        return "; ".join(str(item) for item in raw_warnings if item is not None)
    return ""


def _run(worker: str, argv: list[str], payload: dict) -> dict:
    try:
        body = json.dumps(payload, allow_nan=False)
    except (TypeError, ValueError) as exc:
        return {"error": f"invalid worker payload: {exc}"[:200]}
    try:
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / worker), *argv],
            input=body, capture_output=True, text=True, timeout=TIMEOUT_S,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"error": f"{type(exc).__name__}: {exc}"[:200]}
    if proc.returncode != 0:
        return {"error": (proc.stderr.strip().splitlines() or ["exit %d" % proc.returncode])[-1][:200]}
    stdout = proc.stdout.strip()
    if not stdout:
        return {"error": "empty worker output"}
    try:
        out = json.loads(stdout)
    except json.JSONDecodeError:
        # Some upstream packages print banners on stdout; the worker's JSON is then the last line.
        last = stdout.splitlines()[-1]
        try:
            out = json.loads(last)
        except json.JSONDecodeError:
            return {"error": "non-JSON worker output: " + stdout[:160]}
    if not isinstance(out, dict):
        return {"error": f"non-object JSON worker output: {type(out).__name__}"}
    if worker == "upstream_sed_worker.py" and payload.get("sampler") in ("emcee", "dynesty"):
        # Samplers are upstream when sampler_used names them; the SED forward model is reported separately.
        used = str(out.get("sampler_used", ""))
        return {"engine_mode": "upstream" if used == payload["sampler"] else "builtin_preview",
                "version": out.get("sampler_version"), "note": f"sampler_used={used}"}
    return {
        "engine_mode": out.get("engine_mode"),
        "version": out.get("upstream_version") or out.get("engine_version") or out.get("version"),
        "note": str(out.get("fallback_reason") or out.get("provenance_note") or out.get("note")
                    or _format_warnings(out.get("warnings")))[:200],
    }


def _endpoints(server: str) -> dict:
    """POST toolkit `/run` endpoints that can execute upstream code and record their engine field.

    The server must run with the same Python on PATH/CGS_PYTHON. Note that `grizli` requires a
    confined `*.beams.fits` path to trigger upstream mode on `/run`, so it is skipped here unless
    probed separately.
    """
    import urllib.request

    base_server = _validate_server_url(server)
    full = _synthetic_spectrum()
    keep = [i for i, w in enumerate(full["wave_a"]) if 1530.0 <= w < 1560.0]  # stay under the point cap
    spec = {k: [full[k][i] for i in keep] for k in ("wave_a", "flux", "err")}
    bodies = {
        "agama": {"prefer_upstream": True},
        "arepo-sublink": {"prefer_upstream": True},
        "bagpipes": {"prefer_upstream": True},
        "camb-class": {"prefer_upstream": True},
        "cigale": {"prefer_upstream": True},
        "colossus": {"prefer_upstream": True},
        "dsps": {"prefer_upstream": True},
        "eazy-sextractor": {"prefer_upstream": True},
        "emcee-dynesty": {"prefer_upstream": True},
        "galapy": {"prefer_upstream": True},
        "galax": {"prefer_upstream": True},
        "galfit": {"prefer_upstream": True},
        "galpy-gala": {"prefer_upstream": True},
        "gizmo-fire": {"prefer_upstream": True},
        "halotools": {"prefer_upstream": True},
        "halox": {"prefer_upstream": True},
        "lenstronomy": {"engine_mode": "auto"},
        "linetools": {"prefer_upstream": True},
        "msaexp": {"prefer_upstream": True},
        "phoebe": {"engine_mode": "auto"},
        "pianistpy": {"prefer_upstream": True},
        "ppxf": {"engine_mode": "auto"},
        "prospector": {"prefer_upstream": True},
        "pyigm": {"prefer_upstream": True},
        "pynbody-tangos": {"prefer_upstream": True},
        "pyneb": {"engine_mode": "external_pyneb"},
        "radex": {"engine_mode": "auto"},
        "ramses": {"prefer_upstream": True},
        "rbcodes": {
            "custom_spectrum": {"wavelength_obs_a": spec["wave_a"], "flux": spec["flux"], "error": spec["err"]},
            "z_abs": 0.0, "rest_wavelength_a": 1548.204, "f_osc": 0.1908, "prefer_python_bridge": True,
        },
        "rebound": {"engine_mode": "auto"},
        "rockstar": {"prefer_upstream": True},
        "trident-yt": {"prefer_upstream": True},
        "voigtfit": {"prefer_upstream": True},
    }
    out = {}
    for tid, body in bodies.items():
        url = f"{base_server}/api/toolkits/{tid}/run"
        if urllib.parse.urlparse(url).scheme not in ("https", "http"):
            raise ValueError(f"Refusing non-http(s) URL scheme: {url!r}")
        req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                     headers={"content-type": "application/json"})
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:  # nosec B310
                res = json.load(resp)
            if not isinstance(res, dict):
                out[tid] = f"error: non-object JSON response ({type(res).__name__})"
                continue
            if tid in ("camb-class", "ppxf", "grizli"):
                out[tid] = res.get("engine_mode") or res.get("engine_used")
            elif tid == "rebound":
                out[tid] = res.get("execution_mode") or res.get("engine_used")
            else:
                out[tid] = res.get("engine_used") or res.get("engine_mode")
        except Exception as exc:  # report, never hide, an endpoint failure
            out[tid] = f"error: {exc}"[:120]
    return out


def _write_swift_matrix_fixture(path: Path) -> None:
    """Create a minimal valid SWIFT HDF5 snapshot when h5py + numpy are available."""
    import h5py  # type: ignore
    import numpy as np  # type: ignore

    mpc_cm = 3.0856775814913673e24
    msun_g = 1.988409870698051e33
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Scale-factor"] = 1.0
        hdr.attrs["BoxSize"] = np.array([25.0, 25.0, 25.0], dtype=np.float64)
        hdr.attrs["NumPart_ThisFile"] = np.array([8, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([8, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["Cosmological run"] = 1
        units = f.create_group("Units")
        units.attrs["Unit length in cgs (U_L)"] = mpc_cm
        units.attrs["Unit mass in cgs (U_M)"] = 1.0e10 * msun_g
        units.attrs["Unit time in cgs (U_t)"] = mpc_cm / 1.0e5
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.zeros((8, 3), dtype=np.float32))
        p0.create_dataset("Velocities", data=np.zeros((8, 3), dtype=np.float32))
        p0.create_dataset("Densities", data=np.full(8, 1.0e-5, dtype=np.float32))
        p0.create_dataset("Temperatures", data=np.full(8, 1.0e5, dtype=np.float32))
        p0.create_dataset("Masses", data=np.full(8, 1.0e-4, dtype=np.float32))


def observe(server: str = "") -> dict:
    import tempfile

    base_server = _validate_server_url(server) if server else ""
    try:
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS / "cgs_backends_probe.py")],
            capture_output=True, text=True, timeout=TIMEOUT_S,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"cgs_backends_probe.py failed: {exc}") from exc
    if proc.returncode != 0:
        detail = (proc.stderr.strip().splitlines() or [f"exit {proc.returncode}"])[-1]
        raise RuntimeError(f"cgs_backends_probe.py failed: {detail}")
    try:
        probe = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"cgs_backends_probe.py emitted malformed JSON: {exc}") from exc
    if not isinstance(probe, dict) or not isinstance(probe.get("packages"), list):
        raise RuntimeError("cgs_backends_probe.py emitted unexpected schema (expected dict with 'packages' list)")
    installed: dict[str, list[str]] = {}
    for pkg in probe["packages"]:
        if not isinstance(pkg, dict) or not isinstance(pkg.get("toolkit_id"), str):
            continue
        tid = PROBE_ALIAS.get(pkg["toolkit_id"], pkg["toolkit_id"])
        if pkg.get("installed"):
            pip_name = str(pkg.get("pip_package") or "")
            ver = str(pkg.get("version") or "")
            installed.setdefault(tid, []).append(f"{pip_name} {ver}".strip())
    spec = _synthetic_spectrum()
    routes: dict[str, list[dict]] = {}
    with tempfile.TemporaryDirectory() as tmp_dir:
        swift_fixture = Path(tmp_dir) / "matrix_swift_snap.hdf5"
        try:
            _write_swift_matrix_fixture(swift_fixture)
        except Exception:
            swift_fixture = None  # type: ignore[assignment]
        for tid, entries in ROUTES.items():
            for worker, argv, payload, label in entries:
                if worker == "upstream_spec_worker.py":
                    payload = {**spec, **payload}
                elif tid == "swift" and swift_fixture is not None and swift_fixture.is_file():
                    payload = {**payload, "file_path": str(swift_fixture), "filename": swift_fixture.name}
                routes.setdefault(tid, []).append({"route": label, **_run(worker, argv, payload)})
    endpoints = _endpoints(base_server) if base_server else {}
    return {"python": platform.python_version(), "host": platform.node(), "installed": installed,
            "routes": routes, "endpoints": endpoints}


def render(obs: dict, date: str) -> str:
    host = obs.get("host") or "unknown"
    py_ver = obs.get("python") or "unknown"
    installed_map = obs.get("installed") if isinstance(obs.get("installed"), dict) else {}
    routes_map = obs.get("routes") if isinstance(obs.get("routes"), dict) else {}
    endpoints_map = obs.get("endpoints") if isinstance(obs.get("endpoints"), dict) else {}
    lines = [
        "# Toolkit upstream execution matrix",
        "",
        f"Observed {date} on `{host}` (Python {py_ver}) with `scripts/toolkit_upstream_matrix.py --write`,",
        "in a clean venv with every upstream package that pip could install. pip failed for agama (C++ build",
        "error on this host), pyigm, pyxspec and sherpa (no distribution); rbcodes came from its GitHub repository.",
        "`scripts/tests/test_upstream_toolkit_contracts.py` checks this file against the code.",
        "",
        "`docs/TOOLKIT_ENGINE_STATUS.md` (generated, tested) has the current default-versus-requested numbers; the \"35\" below counts toolkits with an upstream code path, not toolkits that ran upstream (25 of 46 did in the 2026-12-17 measurement: 18 by default, 7 only when requested).",
        "",
        "Two surfaces run a toolkit:",
        "",
        "- **Toolkit endpoint** (`/api/toolkits/<id>/run` and siblings, the toolkit window): native Rust in `crates/cgs-core`.",
        "  35 toolkits (`agama`, `arepo-sublink`, `bagpipes`, `camb-class`, `cigale`, `colossus`, `dsps`, `eazy-sextractor`, `emcee-dynesty`, `galapy`, `galax`, `galfit`,",
        "  `galpy-gala`, `gizmo-fire`, `grizli`, `halotools`, `halox`, `lenstronomy`, `linetools`, `msaexp`, `phoebe`, `pianistpy`, `ppxf`,",
        "  `prospector`, `pyigm`, `pynbody-tangos`, `pyneb`, `radex`, `ramses`, `rbcodes`, `rebound`, `rockstar`, `swift`, `trident-yt`, and `voigtfit`) can hand the computation to the uv-managed upstream package directly.",
        "- **Workbench route** (`scripts/upstream_*_worker.py`, the Upstream workbenches): calls the upstream",
        "  package when it is importable and reports `engine_mode` (`upstream` or `builtin_preview`).",
        "",
        "A third path, `POST /api/upstream/run` (`crates/cgs-server/src/upstream_runner.rs`), calls a named function",
        "of any allowlisted upstream module (`scripts/cgs_upstream_inspect.py --mode allowlist`, 79 modules)",
        "directly. `scripts/tests/test_all_upstream_workers_e2e.py` exercises it with `yt.load`. No UI, SDK or MCP",
        "client calls it yet, so it is not counted per toolkit below.",
        "",
        "`not installed` means pip or the binary was not available on this host, so the route was only seen in",
        "its built-in mode. Binary codes (CLOUDY, RASCAS, VPFIT, GALFIT, XSPEC, SKIRT, MESA, Rockstar) were not",
        "installed and are not verified.",
        "",
        "| Toolkit | Installed here | Toolkit endpoint | Workbench route | Workbench engine_mode (version) |",
        "|---|---|---|---|---|",
    ]
    for stem in sorted(TOOLKITS):
        tid = TOOLKITS[stem]
        inst = ", ".join(str(x) for x in (installed_map.get(tid) or [])) or "not installed"
        endpoint = "native Rust"
        if tid in ENDPOINT_UPSTREAM:
            seen = endpoints_map.get(tid)
            endpoint = f"native Rust or upstream (observed `{seen}`)" if seen else "native Rust or upstream (not run)"
        raw_routes = routes_map.get(tid)
        routes = [r for r in raw_routes if isinstance(r, dict)] if isinstance(raw_routes, list) else []
        if not routes:
            routes = [{"route": "none", "engine_mode": "-", "version": None}]
        route_txt = "<br>".join(str(r.get("route") or "none") for r in routes)
        mode_txt = "<br>".join(
            (f"error: {r['error']}" if "error" in r else f"{r.get('engine_mode')}" + (f" ({r['version']})" if r.get("version") and r.get("engine_mode") == "upstream" else ""))
            for r in routes
        )
        lines.append(f"| {tid} | {inst} | {endpoint} | {route_txt} | {mode_txt} |")
    gaps = [
        f"- {tid} ({r.get('route') or 'none'}): {r.get('note') or r.get('error')}"
        for tid, rs in sorted(routes_map.items())
        if isinstance(rs, list) and installed_map.get(tid)
        for r in rs
        if isinstance(r, dict) and r.get("engine_mode") != "upstream"
    ]
    lines += ["", "Installed here but the workbench route did not execute it:", "", *gaps]
    lines += ["", "Endpoint upstream conditions:", ""]
    lines += [f"- {tid}: {why}" for tid, why in sorted(ENDPOINT_UPSTREAM.items())]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--write", action="store_true", help="rewrite docs/TOOLKIT_UPSTREAM_MATRIX.md")
    ap.add_argument("--date", default="", help="observation date for the Markdown header")
    ap.add_argument("--server", default="", help="running cgs-server URL, to check the pyneb/rbcodes endpoints")
    args = ap.parse_args(argv)
    if args.date and ("\r" in args.date or "\n" in args.date):
        print("toolkit_upstream_matrix: --date must not contain newlines", file=sys.stderr)
        return 2
    server = ""
    if args.server:
        try:
            server = _validate_server_url(args.server)
        except ValueError as exc:
            print(f"toolkit_upstream_matrix: {exc}", file=sys.stderr)
            return 2
    try:
        obs = observe(server)
        rendered_json = json.dumps(obs, indent=1, allow_nan=False)
        print(rendered_json)
        if args.write:
            import datetime
            DOC.write_text(render(obs, args.date or datetime.date.today().isoformat()), encoding="utf-8")
    except (RuntimeError, ValueError, OSError) as exc:
        print(f"toolkit_upstream_matrix: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
