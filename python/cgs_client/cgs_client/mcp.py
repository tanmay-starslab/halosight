#!/usr/bin/env python3
"""Zero-dependency Python 3 stdio JSON-RPC 2.0 MCP bridge for HaloSight.

Bridges external MCP clients (Orca, Claude Code, Codex, Antigravity) to a running
HaloSight server (`CGS_URL`, default `http://127.0.0.1:8790`) via:
  - `GET /api/ai/tools`    -> MCP `tools/list`
  - `POST /api/ai/execute` -> MCP `tools/call`
  - Built-in policy-gated bridge tools (`halosight_*`) for agent workflows,
    CAMELS, observational archives, and dual-engine toolkits.

Environment variables:
  - `CGS_URL`               Base URL of the HaloSight server (default: http://127.0.0.1:8790)
  - `CGS_AUTH_TOKEN`        Optional Bearer token if the HaloSight server requires auth
  - `CGS_TOOL_POLICY`       Execution policy: ask | auto_readonly | full_auto (default: auto_readonly)
  - `CGS_TIMEOUT_S`         HTTP request timeout in seconds (default: 60)
  - `CGS_CA_BUNDLE`         Optional path to a custom CA bundle PEM file for HTTPS verification
  - `CGS_MAX_RETRIES`       Optional non-negative integer retry count for idempotent HTTP requests (default: 0)
  - `CGS_USER_TOOLS_MODULE` Opt-in dotted Python module path(s) (comma-separated) exporting
                            `@halosight_tool` user tools. Unset by default (never loads
                            arbitrary code unless explicitly configured).
"""

from __future__ import annotations

import argparse
import base64
import copy
import http.client
import json
import math
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from .client import (
    BINARY_MIME,
    CANONICAL_TOOLKIT_SLUGS,
    DEFAULT_B_TURB_KMS,
    REAL_UPSTREAM_TOOLKIT_SLUGS,
    TOOLKIT_STATUS_SUBPATH,
    _BINARY_ACCEPT,
    _TASK_ID_RE,
    _TOOLKIT_SLUG_RE,
    _TRANSIENT_HTTP_STATUSES,
    _is_retryable_request,
    _resolve_ssl_context,
    _validate_no_crlf,
    _validate_timeout,
    decode_binary_payload,
    validate_base_url,
)

BINARY_ACCEPT = _BINARY_ACCEPT

SUPPORTED_PROTOCOL_VERSIONS: Tuple[str, ...] = ("2025-06-18", "2025-03-26", "2024-11-05")
MCP_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]
SERVER_NAME = "halosight-mcp"
SERVER_VERSION = "0.9.5"

MAX_RESPONSE_BYTES = 32 * 1024 * 1024  # 32 MiB cap on HTTP response reads

_CANONICAL_TOOLKIT_SLUG_SET = frozenset(CANONICAL_TOOLKIT_SLUGS)
_REAL_UPSTREAM_TOOLKIT_SLUG_SET = frozenset(REAL_UPSTREAM_TOOLKIT_SLUGS)
_VALID_ENGINE_MODES = frozenset(("auto", "preview", "upstream"))
_VALID_DAG_EXECUTION_MODES = frozenset(("live", "simulated"))


def extract_toolkit_provenance(toolkit_id: str, body: Any) -> Dict[str, Any]:
    """Extract honest, structured provenance from a toolkit `/run` response.

    Recognizes explicit ``upstream_executed`` booleans as well as verified handler signals
    (``engine_used`` starting with ``"upstream"`` such as ``pyigm``, or ``engine_mode == "upstream"``
    without fallback errors such as ``galfit``/``voigtfit``). Never claims
    ``upstream_executed=True`` when explicitly ``False`` or when a fallback reason is present.
    """
    data: Dict[str, Any] = body if isinstance(body, dict) else {}
    raw_prov = data.get("provenance")
    prov_obj: Dict[str, Any] = raw_prov if isinstance(raw_prov, dict) else {}

    raw_fallback = (
        data.get("fallback_reason")
        or data.get("upstream_error")
        or prov_obj.get("fallback_reason")
        or prov_obj.get("upstream_error")
    )
    fallback_reason = str(raw_fallback).strip() if isinstance(raw_fallback, str) and raw_fallback.strip() else None

    raw_source = (
        data.get("execution_source")
        or data.get("engine_used")
        or data.get("engine")
        or data.get("backend")
        or prov_obj.get("execution_source")
        or prov_obj.get("engine_used")
        or prov_obj.get("engine")
        or prov_obj.get("backend")
    )
    execution_source = str(raw_source) if isinstance(raw_source, str) else None

    raw_mode = data.get("engine_mode") or data.get("mode") or prov_obj.get("engine_mode") or prov_obj.get("mode")
    normalized_mode = str(raw_mode).strip() if isinstance(raw_mode, str) and raw_mode.strip() else None

    explicit_upstream = data.get("upstream_executed")
    if not isinstance(explicit_upstream, bool):
        explicit_upstream = prov_obj.get("upstream_executed")

    if isinstance(explicit_upstream, bool):
        upstream_executed = explicit_upstream
    elif fallback_reason is not None:
        upstream_executed = False
    else:
        source_is_upstream = bool(execution_source and execution_source.strip().lower().startswith("upstream"))
        mode_is_upstream = bool(normalized_mode and normalized_mode.lower() in ("upstream", "real_upstream"))
        upstream_executed = source_is_upstream or mode_is_upstream

    engine_mode = normalized_mode or ("upstream" if upstream_executed else "analytical_preview")
    engine_provenance = data.get("engine_provenance") or prov_obj.get("engine_provenance")
    return {
        "toolkit_id": toolkit_id,
        "real_upstream_supported": toolkit_id in _REAL_UPSTREAM_TOOLKIT_SLUG_SET,
        "upstream_executed": upstream_executed,
        "engine_mode": engine_mode,
        "execution_source": execution_source,
        "engine_provenance": str(engine_provenance) if isinstance(engine_provenance, str) else None,
        "fallback_reason": fallback_reason,
    }

# Built-in policy-gated MCP bridge tools mapped directly to HaloSight REST routes.
BRIDGE_TOOL_SPECS: Dict[str, Dict[str, Any]] = {
    "halosight_agent_plan_and_run": {
        "name": "halosight_agent_plan_and_run",
        "description": "Plan and execute a multi-step scientific workflow via POST /api/ai/agent/plan-and-run.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "goal": {"type": "string", "description": "Scientific analysis goal to plan and execute."},
                "tool_allowlist": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional allowlist of AI tool names the agent may invoke.",
                },
                "max_steps": {"type": "integer", "description": "Maximum number of planned steps."},
                "confirmed_tool": {
                    "type": "string",
                    "description": "Optional canonical tool name explicitly confirmed for the next gated step.",
                },
                "task_id": {
                    "type": "string",
                    "description": "Optional task ID to resume an awaiting_confirmation agent workflow.",
                },
            },
            "required": ["goal"],
        },
    },
    "halosight_camels_analyze": {
        "name": "halosight_camels_analyze",
        "description": (
            "Run a CAMELS cosmological suite analysis (evaluating IllustrisTNG, SIMBA, and Astrid together) "
            "via POST /api/camels/analyze."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "set_kind": {
                    "type": "string",
                    "enum": ["1P", "LH"],
                    "description": "CAMELS parameter set kind ('1P' or 'LH').",
                },
                "omega_m": {"type": "number", "description": "Matter density parameter Omega_m."},
                "sigma_8": {"type": "number", "description": "Power spectrum normalization sigma_8."},
                "a_sn1": {"type": "number", "description": "Supernova feedback energy factor A_SN1 (> 0)."},
                "a_sn2": {"type": "number", "description": "Supernova wind speed factor A_SN2 (> 0)."},
                "a_agn1": {"type": "number", "description": "AGN feedback energy factor A_AGN1 (> 0)."},
                "a_agn2": {"type": "number", "description": "AGN jet/heating factor A_AGN2 (> 0)."},
                "log10_m_halo": {"type": "number", "description": "Halo mass log10(M_halo / M_sun)."},
                "z": {"type": "number", "description": "Redshift z (>= 0)."},
                "n_radial": {"type": "integer", "description": "Number of radial profile bins (16..96)."},
                "n_k": {"type": "integer", "description": "Number of power spectrum k-bins (24..128)."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/camels/analyze.",
                },
            },
        },
    },
    "halosight_obs_archive_catalog": {
        "name": "halosight_obs_archive_catalog",
        "description": "List curated observational spectrum archive targets via GET /api/obs-archive/catalog.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_obs_archive_fetch": {
        "name": "halosight_obs_archive_fetch",
        "description": "Fetch an observational spectrum from allowlisted archives via POST /api/obs-archive/fetch.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "target_id": {"type": "string", "description": "Curated observational archive target ID."},
                "url": {"type": "string", "description": "Allowlisted MAST/ESO/KOA/SDSS spectrum URL."},
            },
            "anyOf": [
                {"required": ["target_id"]},
                {"required": ["url"]},
            ],
        },
    },
    "halosight_toolkit_status": {
        "name": "halosight_toolkit_status",
        "description": (
            "Check dual-engine toolkit availability and uv-managed upstream package status via "
            "GET /api/toolkits/{toolkit_id}/status (or /bridge, /engines for toolkits mounted on those subpaths) "
            f"across all {len(CANONICAL_TOOLKIT_SLUGS)} canonical toolkits "
            f"({len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} support direct real upstream execution)."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "toolkit_id": {
                    "type": "string",
                    "enum": list(CANONICAL_TOOLKIT_SLUGS),
                    "pattern": "^[a-z0-9_-]+$",
                    "description": (
                        f"Canonical dual-engine toolkit slug (one of the {len(CANONICAL_TOOLKIT_SLUGS)} "
                        f"mounted toolkits; {len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} "
                        "support direct uv-managed real upstream execution)."
                    ),
                },
                "refresh": {
                    "type": "boolean",
                    "description": "When true, bypass cached availability probes and re-check the managed uv Python environment (?refresh=true).",
                },
            },
            "required": ["toolkit_id"],
        },
    },
    "halosight_toolkit_run": {
        "name": "halosight_toolkit_run",
        "description": (
            "Run any of the 46 canonical dual-engine astrophysics toolkits via POST /api/toolkits/{toolkit_id}/run "
            f"with structured mcp_provenance. {len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} "
            "toolkits support direct uv-managed real upstream Python execution when prefer_upstream=true or "
            "engine_mode='upstream' (falling back honestly to analytical preview if the managed env is not installed)."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "toolkit_id": {
                    "type": "string",
                    "enum": list(CANONICAL_TOOLKIT_SLUGS),
                    "pattern": "^[a-z0-9_-]+$",
                    "description": (
                        f"Canonical dual-engine toolkit slug (one of the {len(CANONICAL_TOOLKIT_SLUGS)} "
                        f"mounted toolkits; {len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} "
                        "support direct uv-managed real upstream execution)."
                    ),
                },
                "payload": {
                    "type": "object",
                    "description": "JSON request payload forwarded to the toolkit endpoint.",
                },
                "prefer_upstream": {
                    "type": "boolean",
                    "description": (
                        "When true, dispatch to the real uv-managed upstream Python package "
                        f"(supported on {len(REAL_UPSTREAM_TOOLKIT_SLUGS)}/{len(CANONICAL_TOOLKIT_SLUGS)} toolkits) when installed."
                    ),
                },
                "engine_mode": {
                    "type": "string",
                    "enum": ["auto", "preview", "upstream"],
                    "description": "Execution mode preference ('auto', 'preview', or 'upstream').",
                },
            },
            "required": ["toolkit_id"],
        },
    },
    "halosight_dsps_run": {
        "name": "halosight_dsps_run",
        "description": (
            "Run the Dual-Engine DSPS/Diffstar differentiable stellar population synthesis solver "
            "(Diffstar main-sequence + quenching SFH(t), SSP convolution across Z(t), Calzetti/Charlot-Fall "
            "dust attenuation, JWST/HST/SDSS/LSST AB photometry, and analytic parameter gradients) via "
            "POST /api/toolkits/dsps/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Preset ID (mw_starforming_z0, quenched_elliptical_z05, dusty_starburst_z2, highz_jwst_z6)."},
                "redshift": {"type": "number", "description": "Observation redshift z in [0.0, 12.0]."},
                "lgm_halo": {"type": "number", "description": "Log10 halo mass at t_obs in M_sun."},
                "lgm_crit": {"type": "number", "description": "Diffstar critical halo mass log10(M_crit / M_sun)."},
                "t_quench_gyr": {"type": "number", "description": "Quenching onset cosmic time in Gyr."},
                "dt_quench_gyr": {"type": "number", "description": "Quenching transition width in Gyr."},
                "lg_q_drop": {"type": "number", "description": "Post-quenching SFR floor log10(q_drop)."},
                "lg_z_solar": {"type": "number", "description": "Present-day metallicity log10(Z / Z_sun)."},
                "a_v": {"type": "number", "description": "Dust V-band attenuation A_V in mag."},
                "dust_law": {"type": "string", "enum": ["calzetti", "charlot_fall"]},
                "filter_suite": {"type": "string", "enum": ["all", "jwst", "hst", "sdss", "lsst"]},
                "payload": {"type": "object", "description": "Optional full DSPS/Diffstar request payload."},
            },
        },
    },
    "halosight_galapy_run": {
        "name": "halosight_galapy_run",
        "description": (
            "Run Dual-Engine GalaPy panchromatic UV-to-radio SED modeling with parametric SFHs "
            "(in-situ, delayed-exponential, log-normal), two-component Charlot & Fall (2000) dust "
            "attenuation, energy-balanced MBB + PAH dust re-emission, free-free + synchrotron radio "
            "continuum, and 25-band broadband photometry via POST /api/toolkits/galapy/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Astrophysical preset ID (e.g. 'highz_dsfg', 'local_starburst')."},
                "sfh_kind": {"type": "string", "enum": ["in_situ", "delayed_exponential", "log_normal"], "description": "Parametric SFH model."},
                "age_gyr": {"type": "number", "description": "Galaxy age in Gyr (0.01..13.5)."},
                "tau_star_gyr": {"type": "number", "description": "Characteristic SFH timescale in Gyr (0.01..10.0)."},
                "psi_max_msun_yr": {"type": "number", "description": "Peak SFR normalization in M_sun/yr."},
                "redshift": {"type": "number", "description": "Cosmological redshift z (0..12)."},
                "tau_v_bc": {"type": "number", "description": "Birth-cloud V-band dust optical depth."},
                "tau_v_ism": {"type": "number", "description": "Diffuse ISM V-band dust optical depth."},
                "t_dust_bc_k": {"type": "number", "description": "Birth-cloud dust temperature in K."},
                "t_dust_ism_k": {"type": "number", "description": "Diffuse ISM dust temperature in K."},
                "f_pah": {"type": "number", "description": "MIR PAH luminosity fraction of diffuse dust."},
                "include_radio": {"type": "boolean", "description": "Include free-free + synchrotron radio continuum."},
                "prefer_upstream": {"type": "boolean", "description": "When true, execute real upstream galapy-fit via scripts/upstream_galapy_worker.py when installed."},
                "engine_mode": {"type": "string", "enum": ["auto", "preview", "upstream"], "description": "Execution mode preference ('auto', 'preview', or 'upstream')."},
                "payload": {"type": "object", "description": "Optional raw request payload override."},
            },
        },
    },
    "halosight_galax_run": {
        "name": "halosight_galax_run",
        "description": (
            "Run Dual-Engine galax (GalacticDynamics/galax) Milky Way symplectic orbit integration "
            "(Leapfrog/Yoshida4), mock tidal stellar stream spray (Chen+25/Fardal+15), and forward-mode "
            "analytic parameter gradients d(orbit)/d(M_vir, R_s) via POST /api/toolkits/galax/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Curated preset ID (gd1_chen25, solar_circle, pal5_fardal15, sgr_triaxial, orphan_chenab).",
                },
                "integrator": {
                    "type": "string",
                    "enum": ["yoshida4", "leapfrog"],
                    "description": "Symplectic integrator ('yoshida4' or 'leapfrog').",
                },
                "t_total_gyr": {"type": "number", "description": "Total integration duration in Gyr (0.05..10.0)."},
                "n_steps": {"type": "integer", "description": "Number of integration steps (50..4000)."},
                "potential": {"type": "object", "description": "Composite Milky Way potential parameters."},
                "initial": {"type": "object", "description": "Initial 6D Galactocentric phase-space coordinates."},
                "stream": {"type": "object", "description": "Mock tidal stream particle spray configuration."},
                "compute_gradients": {"type": "boolean", "description": "Compute forward-mode d(orbit)/d(M_vir, R_s)."},
                "prefer_upstream": {"type": "boolean", "description": "When true, execute real upstream galax via scripts/upstream_dynamics_worker.py when installed."},
                "engine_mode": {"type": "string", "enum": ["auto", "preview", "upstream"], "description": "Execution mode preference ('auto', 'preview', or 'upstream')."},
                "payload": {"type": "object", "description": "Optional full JSON payload forwarded to /api/toolkits/galax/run."},
            },
        },
    },
    "halosight_halox_run": {
        "name": "halosight_halox_run",
        "description": "Run the Dual-Engine halox differentiable HMF, linear bias, concentration-mass, and cosmological sensitivity solver via POST /api/toolkits/halox/run.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Preset ID (planck18_z0, cluster_survey_z05, highz_jwst_z6, des_y3_low_s8)."},
                "omega_m": {"type": "number", "description": "Present-day matter density Omega_m,0."},
                "omega_b": {"type": "number", "description": "Present-day baryon density Omega_b,0."},
                "h": {"type": "number", "description": "Dimensionless Hubble parameter h."},
                "sigma8": {"type": "number", "description": "Linear fluctuation amplitude sigma_8."},
                "n_s": {"type": "number", "description": "Primordial scalar spectral index n_s."},
                "redshift": {"type": "number", "description": "Evaluation redshift z."},
                "mdef": {
                    "type": "string",
                    "enum": ["200m", "200c", "500c", "vir"],
                    "description": "Halo overdensity mass definition ('200m', '200c', '500c', or 'vir').",
                },
                "hmf_model": {
                    "type": "string",
                    "enum": ["tinker08", "tinker10"],
                    "description": "Halo mass function model ('tinker08' or 'tinker10').",
                },
                "conc_model": {
                    "type": "string",
                    "enum": ["diemer19", "dutton14"],
                    "description": "Concentration-mass relation model ('diemer19' or 'dutton14').",
                },
                "n_mass_bins": {
                    "type": "integer",
                    "minimum": 16,
                    "maximum": 128,
                    "description": "Number of halo mass grid bins (16..128).",
                },
                "payload": {"type": "object", "description": "Optional full halox request payload."},
            },
        },
    },
    "halosight_powderday_run": {
        "name": "halosight_powderday_run",
        "description": "Run the Dual-Engine Powderday/Firefly 3D dust radiative transfer, multi-band mock imaging (UV/Optical/JWST/ALMA), and Firefly full-spectrum chi^2 stellar population inversion solver via POST /api/toolkits/powderday/run.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Preset ID (fire2_m12i_z0, tng50_starburst_z2, simba_smg_z3, fire2_dwarf_z6)."},
                "snapshot_suite": {
                    "type": "string",
                    "enum": ["fire2", "illustris_tng", "gizmo_simba", "custom"],
                    "description": "Hydrodynamic simulation snapshot suite ('fire2', 'illustris_tng', 'gizmo_simba', or 'custom').",
                },
                "log10_mstar_msun": {"type": "number", "description": "Total stellar mass log10(M_star/M_sun)."},
                "sfr_msun_yr": {"type": "number", "description": "Star formation rate in M_sun/yr."},
                "metallicity_z_solar": {"type": "number", "description": "Metallicity Z/Z_sun."},
                "dust_to_metals_ratio": {"type": "number", "description": "Dust-to-metals ratio DTM."},
                "inclination_deg": {"type": "number", "description": "Viewing inclination in degrees (0-90)."},
                "redshift": {"type": "number", "description": "Cosmological redshift z."},
                "dust_law": {
                    "type": "string",
                    "enum": ["draine_mw", "calzetti", "smc"],
                    "description": "Dust extinction/attenuation law ('draine_mw', 'calzetti', or 'smc').",
                },
                "firefly_snr": {"type": "number", "description": "Firefly optical spectrum S/N per pixel."},
                "payload": {"type": "object", "description": "Optional full Powderday/Firefly request payload."},
            },
        },
    },
    "halosight_pyigm_run": {
        "name": "halosight_pyigm_run",
        "description": (
            "Run Dual-Engine pyigm IGM/CGM H I CDDF f(N_HI, X), cosmic incidence l(z) for "
            "pLLS/LLS/DLA, Worseck+14 mean free path lambda_mfp(z), and radial CGM covering "
            "fraction f_c(R/R_vir) via POST /api/toolkits/pyigm/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Curated IGM/CGM preset ID."},
                "cddf_model": {
                    "type": "string",
                    "enum": ["prochaska2014", "inoue2014", "double_power_law"],
                    "description": "H I CDDF model family.",
                },
                "redshift": {"type": "number", "description": "Target redshift z in [0.0, 6.5]."},
                "r_vir_kpc": {"type": "number", "description": "Halo virial radius R_vir in kpc."},
                "log_nhi_threshold": {
                    "type": "number",
                    "description": "CGM covering fraction threshold log10(N_HI / cm^-2).",
                },
                "galaxy_population": {
                    "type": "string",
                    "enum": ["star_forming", "quiescent", "all"],
                    "description": "Host galaxy population for radial CGM covering fraction.",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/pyigm/run.",
                },
            },
        },
    },
    "halosight_grizli_run": {
        "name": "halosight_grizli_run",
        "description": (
            "Run grizli slitless grism redshift & line analysis via POST /api/toolkits/grizli/run. "
            "Supply a confined *.beams.fits path (`beams_fits_path`) to execute real upstream grizli "
            "(multifit.MultiBeam + fit_redshift); omit it to run HaloSight's Analytical Preview "
            "(synthetic multi-PA grism forward model) with a run_grizli.py export."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "beams_fits_path": {
                    "type": "string",
                    "description": "Optional confined server path to a *.beams.fits file for real upstream grizli MultiBeam execution.",
                },
                "preset_id": {"type": "string", "description": "Preset ID (niriss_glass_z185, nircam_fresco_z52, nircam_eiger_z61, hst_wfc3_g141_z135)."},
                "grism": {
                    "type": "string",
                    "enum": ["niriss_gr150r", "niriss_gr150c", "nircam_wfss_f356w", "nircam_wfss_f444w", "hst_wfc3_g102", "hst_wfc3_g141"],
                    "description": "JWST/HST slitless grism disperser element.",
                },
                "z_true": {"type": "number", "description": "Target galaxy redshift z_true."},
                "z_min": {"type": "number", "description": "Minimum redshift for p(z) scan."},
                "z_max": {"type": "number", "description": "Maximum redshift for p(z) scan."},
                "position_angles_deg": {"type": "array", "items": {"type": "number"}, "description": "Observing position angles in degrees (1-4 entries)."},
                "contam_strength": {"type": "number", "description": "Relative contamination flux strength."},
                "r_eff_arcsec": {"type": "number", "description": "Continuum morphological half-light radius in arcsec."},
                "line_flux_ha_1e17": {"type": "number", "description": "H-alpha flux in 1e-17 erg s^-1 cm^-2."},
                "line_flux_oiii_1e17": {"type": "number", "description": "[OIII] 5007 flux in 1e-17 erg s^-1 cm^-2."},
                "line_flux_oii_1e17": {"type": "number", "description": "[OII] 3727 flux in 1e-17 erg s^-1 cm^-2."},
                "payload": {"type": "object", "description": "Optional full grizli request payload."},
            },
        },
    },
    "halosight_linetools_run": {
        "name": "halosight_linetools_run",
        "description": (
            "Run Dual-Engine linetools UV/optical atomic line lookup (Morton 2003 / Cashman+17), "
            "velocity-space slicing, AODM N_a(v), rest-frame equivalent width W_r, and CGM AbsSystem "
            "builder via POST /api/toolkits/linetools/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Curated preset ID (e.g. 'cos_halos_lstar')."},
                "z_abs": {"type": "number", "description": "Absorber systemic redshift z_abs (0..12)."},
                "transitions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Atomic transition IDs (e.g. ['HI 1215', 'OVI 1031', 'OVI 1037']).",
                },
                "v_window_kms": {"type": "number", "description": "Velocity slice half-width in km/s."},
                "v_int_min_kms": {"type": "number", "description": "Lower AODM/EW integration bound in km/s."},
                "v_int_max_kms": {"type": "number", "description": "Upper AODM/EW integration bound in km/s."},
                "resolving_power": {"type": "number", "description": "Spectrograph resolving power R."},
                "snr": {"type": "number", "description": "Continuum signal-to-noise ratio per pixel."},
                "catalog_query": {"type": "string", "description": "Optional Morton03/Cashman17 catalog filter."},
                "payload": {"type": "object", "description": "Optional raw request payload override."},
            },
        },
    },
    "halosight_rascas_run": {
        "name": "halosight_rascas_run",
        "description": (
            "Run Dual-Engine RASCAS/COLT cosmological resonant-line MCRT (Ly-alpha, Mg II, C IV) "
            "and mock MUSE/KCWI 3D IFU cube synthesis, narrowband SB & moment-1/2 maps, "
            "blue/red peak asymmetry diagnostics, and escape fraction f_esc via POST /api/toolkits/rascas/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Curated preset ID (e.g. 'muse_lya_outflow_z3')."},
                "line": {"type": "string", "enum": ["lya", "mgii", "civ"], "description": "Resonant emission line."},
                "instrument": {
                    "type": "string",
                    "enum": ["muse_wide", "muse_deep", "kcwi_medium", "kcwi_small"],
                    "description": "IFU instrument PSF/LSF preset.",
                },
                "redshift": {"type": "number", "description": "Halo systemic redshift z (0.05..10)."},
                "log_nhi_cm2": {"type": "number", "description": "log10(N_HI / cm^-2) (16..22)."},
                "v_exp_kms": {"type": "number", "description": "Radial outflow (>0) or inflow (<0) velocity in km/s."},
                "v_turb_kms": {"type": "number", "description": "Turbulent velocity dispersion in km/s."},
                "temperature_k": {"type": "number", "description": "Gas kinetic temperature in K."},
                "tau_dust": {"type": "number", "description": "Dust absorption optical depth (0..5)."},
                "halo_scale_kpc": {"type": "number", "description": "Exponential CGM halo scale length in kpc."},
                "payload": {"type": "object", "description": "Optional raw request payload override."},
            },
        },
    },
    "halosight_thor_run": {
        "name": "halosight_thor_run",
        "description": (
            "Run Dual-Engine THOR Voronoi Monte Carlo radiative transfer "
            "(Ly-alpha, Mg II 2796/2803, C IV 1548/1551) via POST /api/toolkits/thor/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Curated THOR preset ID (e.g. 'lya_outflow_shell')."},
                "line": {"type": "string", "enum": ["lya", "mgii", "civ"], "description": "Resonant transition."},
                "log10_column_density_cm2": {"type": "number", "description": "log10(N_ion / cm^-2) radial column density."},
                "v_exp_kms": {"type": "number", "description": "Radial expansion (>0) or infall (<0) velocity in km/s."},
                "tau_dust": {"type": "number", "description": "Radial dust optical depth tau_dust."},
                "n_voronoi_cells": {"type": "integer", "description": "Number of unstructured 3D Voronoi halo cells (32..2048)."},
                "n_photons": {"type": "integer", "description": "Number of seeded Monte Carlo photon packets (100..20000)."},
                "core_skipping": {"type": "boolean", "description": "Enable Ahn+02 / THOR core-skipping acceleration."},
                "seed": {"type": "integer", "description": "Deterministic PRNG seed."},
                "payload": {"type": "object", "description": "Optional raw request payload override."},
            },
        },
    },
    "halosight_camels_export": {
        "name": "halosight_camels_export",
        "description": "Export CAMELS cosmological suite analysis results via POST /api/camels/export.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "format": {
                    "type": "string",
                    "enum": ["csv", "latex", "apj_latex", "tex"],
                    "description": "Export format ('csv' or 'latex'; aliases 'apj_latex', 'tex').",
                },
                "params": {
                    "type": "object",
                    "description": "Optional CAMELS analysis parameters forwarded to /api/camels/export.",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/camels/export.",
                },
            },
        },
    },
    "halosight_smart_run": {
        "name": "halosight_smart_run",
        "description": "Run Dual-Engine SMART (ch-var/SMART) Bayesian MCMC radiative-transfer SED fitting for JWST-era galaxies via POST /api/toolkits/smart/run.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Curated JWST-era preset ID (e.g. 'ceers_obscured_agn', 'jwst_highz_starburst', 'little_red_dot_z5').",
                },
                "redshift": {"type": "number", "description": "Galaxy redshift z in [0.0, 15.0]."},
                "n_walkers": {"type": "integer", "description": "Even number of MCMC ensemble walkers (8..32)."},
                "n_steps": {"type": "integer", "description": "Number of MCMC steps per walker (100..1200)."},
                "seed": {"type": "integer", "description": "Deterministic PRNG seed."},
                "photometry": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "Optional observed broadband photometry list ({band, flux_ujy, err_ujy}).",
                },
                "payload": {"type": "object", "description": "Optional raw request payload override."},
            },
        },
    },
    "halosight_jwst_nebular_presets": {
        "name": "halosight_jwst_nebular_presets",
        "description": "List curated JWST nebular line diagnostic presets via GET /api/jwst-nebular/presets.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_jwst_nebular_analyze": {
        "name": "halosight_jwst_nebular_analyze",
        "description": "Run JWST nebular line diagnostic analysis via POST /api/jwst-nebular/analyze.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Optional JWST nebular preset identifier (e.g., ceers_z8).",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/jwst-nebular/analyze.",
                },
            },
        },
    },
    "halosight_maps_render": {
        "name": "halosight_maps_render",
        "description": "Render a 2D temet-style field map via POST /api/maps/render.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "description": "Physical field name (e.g., nH, T, Z, OVI)."},
                "weight": {"type": "string", "description": "Projection weight (e.g., mass, volume)."},
                "method": {"type": "string", "description": "Projection method (e.g., column, slice, average)."},
                "view": {"type": "string", "description": "Camera view preset (e.g., face-on, edge-on, xy, xz, yz)."},
                "n_pix": {"type": "integer", "description": "Output square image resolution in pixels."},
                "box_rvir": {"type": "number", "description": "Full box width in units of R_200c."},
                "width_rvir": {"type": "number", "description": "Image width in units of virial radius."},
                "half_extent_kpc": {"type": "number", "description": "Explicit half-width in kpc."},
                "demo_scale": {"type": "string", "description": "Asks for made-up demo gas (cgm or icm) instead of the opened snapshot. Leave out for real data."},
                "scale": {"type": "string", "description": "Object scale (ISM, CGM, ICM, IGM)."},
                "deposition": {
                    "type": "string",
                    "enum": ["fast", "exact_cubic", "exact_wendland"],
                    "description": "SPH kernel deposition method ('fast' default, 'exact_cubic', or 'exact_wendland').",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/maps/render.",
                },
            },
        },
    },
    "halosight_maps_fits": {
        "name": "halosight_maps_fits",
        "description": "Render a 2D field map and export as FITS/WCS via POST /api/maps/fits.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "description": "Physical field name (e.g., nH, T, Z, OVI)."},
                "weight": {"type": "string", "description": "Projection weight (e.g., mass, volume)."},
                "method": {"type": "string", "description": "Projection method (e.g., column, slice, average)."},
                "view": {"type": "string", "description": "Camera view preset."},
                "n_pix": {"type": "integer", "description": "Output square image resolution in pixels."},
                "box_rvir": {"type": "number", "description": "Full box width in units of R_200c."},
                "width_rvir": {"type": "number", "description": "Image width in units of virial radius."},
                "half_extent_kpc": {"type": "number", "description": "Explicit half-width in kpc."},
                "demo_scale": {"type": "string", "description": "Asks for made-up demo gas (cgm or icm) instead of the opened snapshot. Leave out for real data."},
                "scale": {"type": "string", "description": "Object scale (ISM, CGM, ICM, IGM)."},
                "deposition": {
                    "type": "string",
                    "enum": ["fast", "exact_cubic", "exact_wendland"],
                    "description": "SPH kernel deposition method ('fast' default, 'exact_cubic', or 'exact_wendland').",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/maps/fits.",
                },
            },
        },
    },
    "halosight_maps_panel_grid": {
        "name": "halosight_maps_panel_grid",
        "description": "Render a synchronized multi-panel 2D field map grid via POST /api/maps/panel-grid.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "panels": {
                    "type": "array",
                    "minItems": 1,
                    "items": {
                        "oneOf": [
                            {"type": "string"},
                            {
                                "type": "object",
                                "properties": {
                                    "field": {"type": "string", "description": "Physical field name (e.g., nH, T, Z, OVI)."},
                                    "weight": {"type": "string", "description": "Optional projection weight (e.g., mass, volume)."},
                                    "method": {"type": "string", "description": "Optional projection method (e.g., column, slice, average)."},
                                },
                                "required": ["field"],
                            },
                        ]
                    },
                    "description": "List of panel field names or detailed panel spec objects.",
                },
                "view": {"type": "string", "description": "Shared camera view preset."},
                "n_pix": {"type": "integer", "description": "Per-panel square resolution in pixels."},
                "box_rvir": {"type": "number", "description": "Shared full box width in units of R_200c."},
                "demo_scale": {"type": "string", "description": "Asks for made-up demo gas (cgm or icm) instead of the opened snapshot. Leave out for real data."},
                "deposition": {
                    "type": "string",
                    "enum": ["fast", "exact_cubic", "exact_wendland"],
                    "description": "SPH kernel deposition method ('fast' default, 'exact_cubic', or 'exact_wendland').",
                },
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/maps/panel-grid.",
                },
            },
            "anyOf": [
                {"required": ["panels"]},
                {"required": ["payload"]},
            ],
        },
    },
    "halosight_ai_tasks": {
        "name": "halosight_ai_tasks",
        "description": "List AI workspace tasks via GET /api/ai/tasks.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_ai_task_cancel": {
        "name": "halosight_ai_task_cancel",
        "description": "Cancel a running AI workspace task via POST /api/ai/tasks/{task_id}/cancel.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "task_id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]+$",
                    "description": "Identifier of the AI workspace task to cancel.",
                },
            },
            "required": ["task_id"],
        },
    },
    "halosight_pianistpy_run": {
        "name": "halosight_pianistpy_run",
        "description": (
            "Solve a spherical velocity-anisotropic, radially tapered equilibrium halo "
            "(NFW/Hernquist/Dehnen/Plummer; Isotropic/Osipkov-Merritt/Cuddeford) and sample "
            "seeded 6D N-body particle ICs with virial ratio 2T/|W| diagnostics via "
            "POST /api/toolkits/pianistpy/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Optional preset identifier (e.g., mw_nfw_om)."},
                "profile": {
                    "type": "string",
                    "enum": ["nfw", "hernquist", "dehnen", "plummer"],
                    "description": "Spherical halo density profile.",
                },
                "mass_msun": {"type": "number", "description": "Characteristic halo mass M_0 in M_sun."},
                "r_s_kpc": {"type": "number", "description": "Scale radius r_s in kpc."},
                "dehnen_gamma": {"type": "number", "description": "Dehnen inner slope gamma in [0, 2)."},
                "anisotropy": {
                    "type": "string",
                    "enum": ["isotropic", "osipkov_merritt", "cuddeford"],
                    "description": "Velocity anisotropy model.",
                },
                "r_a_kpc": {"type": "number", "description": "Anisotropy radius r_a in kpc."},
                "beta_0": {"type": "number", "description": "Cuddeford central anisotropy beta_0 in [-0.5, 0.5]."},
                "r_t_kpc": {"type": "number", "description": "Energy/phase-space truncation radius r_t in kpc."},
                "smooth_truncation": {"type": "boolean", "description": "Smoothly taper density toward r_t."},
                "n_radial": {"type": "integer", "description": "Number of radial bins (24..160)."},
                "n_particles": {"type": "integer", "description": "Number of N-body IC particles (64..4000)."},
                "seed": {"type": "integer", "description": "Deterministic PRNG seed."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/pianistpy/run.",
                },
            },
        },
    },
    "halosight_agama_run": {
        "name": "halosight_agama_run",
        "description": (
            "Run the Dual-Engine Agama action-angle galactic dynamics solver "
            "(Staeckel-fudge J_r/J_z/J_phi, DoublePowerLaw & QuasiIsothermal f(J), "
            "iterative self-consistent bulge+disk+halo potential-density model, "
            "rotation curve & velocity ellipsoid profiles, and seeded mock stars) via "
            "POST /api/toolkits/agama/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {"type": "string", "description": "Optional preset ID (e.g., mw_mcmillan_qiso)."},
                "df_kind": {
                    "type": "string",
                    "enum": ["quasi_isothermal", "double_power_law"],
                    "description": "Action-based distribution function family.",
                },
                "bulge_mass_msun": {"type": "number", "description": "Hernquist bulge mass in M_sun."},
                "disk_mass_msun": {"type": "number", "description": "Miyamoto-Nagai disk mass in M_sun."},
                "halo_mass_msun": {"type": "number", "description": "NFW dark halo characteristic mass in M_sun."},
                "disk_scale_r_kpc": {"type": "number", "description": "Disk radial scale length in kpc."},
                "disk_scale_z_kpc": {"type": "number", "description": "Disk vertical scale height in kpc."},
                "halo_scale_kpc": {"type": "number", "description": "NFW dark halo scale radius in kpc."},
                "sigma_r0_kms": {"type": "number", "description": "Central radial dispersion sigma_r0 in km/s."},
                "sigma_z0_kms": {"type": "number", "description": "Central vertical dispersion sigma_z0 in km/s."},
                "n_iterations": {"type": "integer", "description": "Self-consistent iterations (1..15)."},
                "n_radial": {"type": "integer", "description": "Radial profile grid points (16..160)."},
                "n_particles": {"type": "integer", "description": "Mock phase-space stars to sample (64..4000)."},
                "seed": {"type": "integer", "description": "Deterministic PRNG seed."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/agama/run.",
                },
            },
        },
    },
    "halosight_msaexp_run": {
        "name": "halosight_msaexp_run",
        "description": (
            "Run Dual-Engine msaexp JWST NIRSpec MSA 2D trace synthesis, Horne (1986) optimal "
            "1D extraction, and continuum + emission-line template redshift fitting via "
            "POST /api/toolkits/msaexp/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Curated JWST NIRSpec preset ID (jades_gs_z14, gn_z11, glass_z7_oiii, ceers_z2_balmer, cosmos_z08_pa_alpha).",
                },
                "grating": {
                    "type": "string",
                    "enum": ["prism_clear", "g140m_f100lp", "g235m_f170lp", "g395m_f290lp"],
                    "description": "JWST NIRSpec MSA disperser/filter combination.",
                },
                "true_redshift": {"type": "number", "description": "True galaxy redshift z for mock observation (0.05..15.0)."},
                "z_min": {"type": "number", "description": "Lower redshift bound for template search grid (0.0..14.9)."},
                "z_max": {"type": "number", "description": "Upper redshift bound for template search grid (0.1..15.0)."},
                "snr_continuum": {"type": "number", "description": "Continuum signal-to-noise ratio per pixel (2.0..200.0)."},
                "dust_ebv": {"type": "number", "description": "Nebular dust reddening E(B-V) in magnitudes (0.0..2.0)."},
                "line_strength": {"type": "number", "description": "Emission-line equivalent width scale factor (0.0..10.0)."},
                "lsf_scale": {"type": "number", "description": "Compact-source MSA shutter LSF scale factor (0.5..2.5)."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/msaexp/run.",
                },
            },
        },
    },
    "halosight_voigtfit_run": {
        "name": "halosight_voigtfit_run",
        "description": (
            "Run Dual-Engine VoigtFit multi-component Levenberg-Marquardt absorption-line profile "
            "fitting with COS/Gaussian LSF convolution via POST /api/toolkits/voigtfit/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Curated absorber preset ID (dla_z25, sub_dla_z18, cgm_civ_siiv, mgii_outflow).",
                },
                "z_sys": {"type": "number", "description": "Systemic absorber redshift z_abs."},
                "resolving_power": {"type": "number", "description": "Spectral resolving power R = lambda / FWHM."},
                "lsf_mode": {
                    "type": "string",
                    "enum": ["gaussian", "cos_g130m_lp4", "cos_g160m_lp4"],
                    "description": "Line-spread function kernel mode.",
                },
                "snr": {"type": "number", "description": "Continuum signal-to-noise ratio per pixel."},
                "v_half_kms": {"type": "number", "description": "Velocity window half-width around z_sys in km/s."},
                "n_pixels": {"type": "integer", "description": "Number of spectral pixels per transition window."},
                "line_tags": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Transition tags to include (e.g., ['HI_1215', 'FeII_1608', 'SiII_1526']).",
                },
                "components": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "Optional multi-component Voigt initial parameter list.",
                },
                "run_lm_fit": {"type": "boolean", "description": "Whether to run Levenberg-Marquardt nonlinear least-squares fitting."},
                "seed": {"type": "integer", "description": "Deterministic PRNG seed."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/voigtfit/run.",
                },
            },
        },
    },
    "halosight_rbcodes_run": {
        "name": "halosight_rbcodes_run",
        "description": (
            "Run Dual-Engine rbcodes CGM/IGM absorption spectroscopy (iterative sigma-clipped "
            "continuum normalization, AODM column density, W_r, and kinematic diagnostics) via "
            "POST /api/toolkits/rbcodes/run."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "preset_id": {
                    "type": "string",
                    "description": "Curated preset ID (cos_ovi_cgm, hires_mgii_outflow, uves_civ_highz, muse_mgii_downbarrel, jwst_hi_lya_highz).",
                },
                "instrument": {
                    "type": "string",
                    "enum": ["cos", "hires", "uves", "muse", "jwst"],
                    "description": "Spectrograph instrument preset (cos, hires, uves, muse, jwst).",
                },
                "z_abs": {"type": "number", "description": "Absorber systemic redshift z_abs."},
                "continuum_basis": {
                    "type": "string",
                    "enum": ["legendre", "chebyshev"],
                    "description": "Orthogonal polynomial basis for continuum fitting.",
                },
                "poly_order": {"type": "integer", "minimum": 0, "maximum": 6, "description": "Continuum polynomial order (0..6)."},
                "sigma_clip_low": {"type": "number", "description": "Lower sigma-clipping threshold for continuum fitting."},
                "sigma_clip_high": {"type": "number", "description": "Upper sigma-clipping threshold for continuum fitting."},
                "max_clip_iters": {"type": "integer", "minimum": 1, "maximum": 20, "description": "Maximum iterative sigma-clipping iterations (1..20)."},
                "payload": {
                    "type": "object",
                    "description": "Optional full JSON payload forwarded to /api/toolkits/rbcodes/run.",
                },
            },
        },
    },
    "halosight_backends_status": {
        "name": "halosight_backends_status",
        "description": (
            "Query local Python/native backend availability, installed astronomy packages, "
            "and execution mode overrides via GET /api/backends/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "description": "Bypass cached backend probe results and re-probe local Python packages.",
                },
            },
        },
    },
    "halosight_cluster_status": {
        "name": "halosight_cluster_status",
        "description": (
            "Query local host resources (CPU/RAM) and Slurm HPC cluster availability, "
            "partitions, and active jobs via GET /api/cluster/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_health": {
        "name": "halosight_health",
        "title": "HaloSight Server Health & Snapshot Status",
        "description": (
            "Query HaloSight server health, engine version, loaded snapshot summary, "
            "and subsystem readiness via GET /api/health."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_obs_surveys": {
        "name": "halosight_obs_surveys",
        "title": "List Observational Surveys",
        "description": (
            "List all built-in and custom CGM/IGM observational surveys (e.g., COS-Halos, "
            "CUBS, CASBaH) and valid survey_id identifiers for obs_crossmatch via GET /api/obs/surveys."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_orchestrator_templates": {
        "name": "halosight_orchestrator_templates",
        "description": (
            "List curated multi-step Agent Orchestrator scientific workflow DAG templates "
            "via GET /api/orchestrator/templates."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_orchestrator_dags": {
        "name": "halosight_orchestrator_dags",
        "title": "List Agent Orchestrator DAGs",
        "description": (
            "List active and completed Agent Orchestrator scientific workflow DAGs "
            "and their node execution states via GET /api/orchestrator/dags."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_orchestrator_dag_create": {
        "name": "halosight_orchestrator_dag_create",
        "title": "Create Agent Orchestrator DAG",
        "description": (
            "Create a new multi-step Agent Orchestrator workflow DAG from a template_id "
            "or custom nodes/edges via POST /api/orchestrator/dags."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "template_id": {"type": "string", "description": "Optional curated DAG template ID from halosight_orchestrator_templates."},
                "name": {"type": "string", "description": "Optional human-readable DAG title."},
                "description": {"type": "string", "description": "Optional DAG description."},
                "execution_mode": {
                    "type": "string",
                    "enum": ["live", "simulated"],
                    "description": "Optional DAG execution mode ('live' for real local/Slurm tool execution, or 'simulated' for dry-run stubs).",
                },
                "nodes": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "Custom DAG node specs when not using template_id.",
                },
                "edges": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "Custom directed dependency edges between node IDs.",
                },
                "payload": {"type": "object", "description": "Optional full JSON payload forwarded to /api/orchestrator/dags."},
            },
            "anyOf": [
                {"required": ["template_id"]},
                {"required": ["nodes"]},
                {"required": ["payload"]},
            ],
        },
    },
    "halosight_orchestrator_dag_run": {
        "name": "halosight_orchestrator_dag_run",
        "title": "Run Agent Orchestrator DAG",
        "description": (
            "Execute or resume an Agent Orchestrator workflow DAG up to completion or the next "
            "approval gate via POST /api/orchestrator/dags/{dag_id}/run."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "dag_id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]+$",
                    "description": "Identifier of the Agent Orchestrator DAG to run.",
                },
            },
            "required": ["dag_id"],
        },
    },
    "halosight_orchestrator_dag_approve": {
        "name": "halosight_orchestrator_dag_approve",
        "title": "Approve or Reject DAG Node",
        "description": (
            "Approve or reject an awaiting_approval node in an Agent Orchestrator DAG via "
            "POST /api/orchestrator/dags/{dag_id}/nodes/{node_id}/approve."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "dag_id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]+$",
                    "description": "Identifier of the Agent Orchestrator DAG.",
                },
                "node_id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]+$",
                    "description": "Identifier of the DAG node awaiting approval.",
                },
                "approved": {
                    "type": "boolean",
                    "description": "Explicit boolean decision: true to approve and execute, false to reject.",
                },
                "note": {"type": "string", "description": "Optional reviewer rationale note."},
                "decided_by": {"type": "string", "description": "Optional approver identity."},
                "auto_resume": {
                    "type": "boolean",
                    "description": "Whether to automatically resume downstream DAG nodes after approval (default true).",
                },
            },
            "required": ["dag_id", "node_id", "approved"],
        },
    },
    "halosight_orchestrator_dag_cancel": {
        "name": "halosight_orchestrator_dag_cancel",
        "title": "Cancel Agent Orchestrator DAG",
        "description": (
            "Cancel a running or paused Agent Orchestrator workflow DAG via "
            "POST /api/orchestrator/dags/{dag_id}/cancel."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "dag_id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]+$",
                    "description": "Identifier of the Agent Orchestrator DAG to cancel.",
                },
            },
            "required": ["dag_id"],
        },
    },
    "halosight_yt_workbench_status": {
        "name": "halosight_yt_workbench_status",
        "description": (
            "Query Phase B1 native yt Workbench Python environment, supported frontends, "
            "and worker readiness via GET /api/yt-workbench/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "description": "Bypass cached yt environment probe and re-check availability.",
                },
            },
        },
    },
    "halosight_upstream_spec_status": {
        "name": "halosight_upstream_spec_status",
        "description": (
            "Query Phase B2 upstream absorption spectroscopy wrapper status "
            "(linetools, rbcodes, VoigtFit, pyigm) via GET /api/upstream-spec/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "description": "Bypass cached probe results and re-probe upstream spectroscopy packages.",
                },
            },
        },
    },
    "halosight_upstream_rt_status": {
        "name": "halosight_upstream_rt_status",
        "description": (
            "Query Phase B3 upstream radiative-transfer wrapper status "
            "(CLOUDY, SKIRT, RASCAS, THOR, RADEX) via GET /api/upstream-rt/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "description": "Bypass cached probe results and re-probe upstream RT packages.",
                },
            },
        },
    },
    "halosight_upstream_dynamics_status": {
        "name": "halosight_upstream_dynamics_status",
        "description": (
            "Query Phase B4 upstream galactic dynamics wrapper status "
            "(galpy, gala, galax, agama) via GET /api/upstream-dynamics/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "refresh": {
                    "type": "boolean",
                    "description": "Bypass cached probe results and re-probe upstream dynamics packages.",
                },
            },
        },
    },
    "halosight_upstream_sed_status": {
        "name": "halosight_upstream_sed_status",
        "description": (
            "Query Phase B5 upstream panchromatic SED fitting wrapper status "
            "(prospector, bagpipes, galapy, dsps, msaexp, grizli, ppxf) via GET /api/upstream-sed/status."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {"type": "object", "properties": {}},
    },
    "halosight_envs_status": {
        "name": "halosight_envs_status",
        "description": (
            "Inspect managed uv Python environments (cgm, sed, dyn, jax, ppxf, radex, cigale), lock hashes, "
            "installed package versions, and self-test status via GET /api/envs."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "sizes": {"type": "boolean", "description": "Include disk size computation."},
            },
        },
    },
    "halosight_envs_action": {
        "name": "halosight_envs_action",
        "description": (
            "Install, update, repair, or remove a managed uv toolkit environment group "
            "via POST /api/envs/{group}/{action}."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "group": {"type": "string", "pattern": "^[a-z0-9_-]+$", "description": "Environment group (cgm, sed, dyn, jax, ppxf, radex, cigale)."},
                "action": {"type": "string", "enum": ["install", "update", "repair", "remove"], "description": "Lifecycle action."},
            },
            "required": ["group", "action"],
        },
    },
    "halosight_envs_op_cancel": {
        "name": "halosight_envs_op_cancel",
        "description": "Cancel a running managed environment install/update operation via POST /api/envs/ops/{op_id}/cancel.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "op_id": {"type": "string", "pattern": "^[A-Za-z0-9._-]+$", "description": "Environment operation ID."},
            },
            "required": ["op_id"],
        },
    },
    "halosight_labs_list": {
        "name": "halosight_labs_list",
        "description": (
            "List all manifest-backed real-tool labs with live upstream probe status (GET /api/labs), "
            "or inspect one lab manifest by toolkit ID (GET /api/labs/{toolkit})."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "toolkit": {"type": "string", "pattern": "^[a-z0-9_-]+$", "description": "Optional lab toolkit ID."},
            },
        },
    },
    "halosight_lab_run": {
        "name": "halosight_lab_run",
        "description": (
            "Run a manifest-backed real upstream toolkit action in its managed uv environment "
            "via POST /api/labs/run, recording provenance.json and run.py."
        ),
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "toolkit": {"type": "string", "pattern": "^[a-z0-9_-]+$", "description": "Lab toolkit ID (e.g. pyneb)."},
                "action": {"type": "string", "pattern": "^[a-z0-9_-]+$", "description": "Manifest action ID."},
                "session_id": {"type": "string", "description": "Optional lab session ID."},
                "inputs": {"type": "object", "additionalProperties": {"type": "string"}, "description": "Slot-to-input reference map."},
                "options": {"type": "object", "description": "Validated manifest options."},
                "timeout_s": {"type": "integer", "minimum": 1, "description": "Optional timeout override in seconds."},
                "target": {"type": "string", "enum": ["local"], "description": "Execution target (local)."},
            },
            "required": ["toolkit", "action"],
        },
    },
    "halosight_lab_job_status": {
        "name": "halosight_lab_job_status",
        "description": (
            "List recent real-tool lab jobs (GET /api/labs/jobs) or inspect one job's progress, "
            "engine provenance, artifacts, and log tail (GET /api/labs/jobs/{job_id})."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "job_id": {"type": "string", "pattern": "^lab-[a-z0-9_-]+$", "description": "Optional lab job ID."},
            },
        },
    },
    "halosight_lab_job_cancel": {
        "name": "halosight_lab_job_cancel",
        "description": "Cancel a queued or running real-tool lab job via POST /api/labs/jobs/{job_id}/cancel.",
        "read_only": False,
        "requires_confirmation": True,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "job_id": {"type": "string", "pattern": "^lab-[a-z0-9_-]+$", "description": "Lab job ID to cancel."},
            },
            "required": ["job_id"],
        },
    },
    "halosight_export_fits_2d": {
        "name": "halosight_export_fits_2d",
        "description": "Render or wrap a 2D projected gas/ion/X-ray image as FITS 4.0 WCS via POST /api/export/fits-2d.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "description": "Physical field (nH, T, Z, OVI, MgII, HI, CIV, Xray)."},
                "axis": {"type": "string", "description": "Projection axis (x, y, z, xy, xz, yz)."},
                "nx": {"type": "integer", "minimum": 16, "maximum": 512},
                "ny": {"type": "integer", "minimum": 16, "maximum": 512},
                "size": {"type": "integer", "minimum": 16, "maximum": 512},
                "half_extent_kpc": {"type": "number"},
                "center_kpc": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3},
                "ra_deg": {"type": "number"},
                "dec_deg": {"type": "number"},
                "scale": {"type": "string"},
                "payload": {"type": "object", "description": "Optional full JSON payload forwarded to /api/export/fits-2d."},
            },
        },
    },
    "halosight_export_fits_cube": {
        "name": "halosight_export_fits_cube",
        "description": "Voxelize a 3D physical datacube and export as FITS 4.0 WCS via POST /api/export/fits-cube.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "field": {"type": "string", "description": "Physical field (nH, T, Z, OVI, MgII, HI, CIV, Xray, Pth, K, EM, tcool, Mach)."},
                "grid_n": {"type": "integer", "minimum": 8, "maximum": 128},
                "half_extent_kpc": {"type": "number"},
                "center_kpc": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3},
                "scale": {"type": "string"},
                "payload": {"type": "object", "description": "Optional full JSON payload forwarded to /api/export/fits-cube."},
            },
        },
    },
    "halosight_spectrum_export": {
        "name": "halosight_spectrum_export",
        "description": "Export a 1D absorption spectrum as FITS or ASCII via POST /api/spectrum/export.",
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "format": {"type": "string", "enum": ["fits", "ascii"], "description": "Export format ('fits' or 'ascii')."},
                "object": {"type": "string"},
                "ion": {"type": "string"},
                "lambda_rest_a": {"type": "number"},
                "redshift": {"type": "number"},
                "resolving_power": {"type": "number"},
                "snr": {"type": "number"},
                "vel_kms": {"type": "array", "items": {"type": "number"}},
                "flux": {"type": "array", "items": {"type": "number"}},
                "error": {"type": "array", "items": {"type": "number"}},
                "tau": {"type": "array", "items": {"type": "number"}},
                "payload": {"type": "object", "description": "Optional full JSON payload forwarded to /api/spectrum/export."},
            },
            "anyOf": [
                {"required": ["vel_kms", "flux"]},
                {"required": ["payload"]},
            ],
        },
    },
    "halosight_raycast_two_point": {
        "name": "halosight_raycast_two_point",
        "description": (
            "Cast a custom 2-point sightline from p0_kpc to p1_kpc through the loaded 3D gas "
            "snapshot via POST /api/raycast."
        ),
        "read_only": True,
        "requires_confirmation": False,
        "executable": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "p0_kpc": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": "Start 3D point [x,y,z] in kpc."},
                "p1_kpc": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3, "description": "End 3D point [x,y,z] in kpc."},
                "snr": {"type": "number", "minimum": 1.0, "maximum": 1000.0},
                "b_turb_kms": {
                    "type": "number",
                    "minimum": 0.0,
                    "maximum": 500.0,
                    "description": "Turbulent broadening added to the thermal line width [km/s] (default 0, none).",
                },
                "run_voigt_fit": {"type": "boolean"},
                "include_samples": {"type": "boolean"},
                "redshift": {"type": "number", "minimum": 0.0},
                "object_id": {"type": "string"},
                "scale": {"type": "string"},
                "suite": {"type": "string"},
                "model": {"type": "string"},
                "hi_model": {
                    "type": "string",
                    "enum": ["snapshot", "cloudy", "eeos"],
                    "description": "H I neutral-fraction source ('snapshot' default, 'cloudy' or 'eeos').",
                },
                "estimator": {
                    "type": "string",
                    "enum": ["auto", "kernel", "nearest_cell"],
                    "description": "Sightline estimator: 'auto' (default) integrates the smoothing kernel of particle data, crosses the boxes of grid cells, and uses the nearest cell otherwise.",
                },
                "include_absorbers": {
                    "type": "boolean",
                    "description": "Include SPICE absorber extraction for all ions.",
                },
                "spice": {
                    "type": "object",
                    "description": "Optional SPICE absorber extraction config (e.g. {'salsa_compat': true}).",
                },
                "salsa_compat": {
                    "type": "boolean",
                    "description": "Opt into literal biboyd/SALSA (5fa2162) SPICE extraction semantics.",
                },
            },
            "required": ["p0_kpc", "p1_kpc"],
        },
    },
}

_DEDICATED_TOOLKIT_BRIDGE_SLUGS: Dict[str, str] = {
    "halosight_agama_run": "agama",
    "halosight_dsps_run": "dsps",
    "halosight_galapy_run": "galapy",
    "halosight_galax_run": "galax",
    "halosight_grizli_run": "grizli",
    "halosight_halox_run": "halox",
    "halosight_linetools_run": "linetools",
    "halosight_msaexp_run": "msaexp",
    "halosight_pianistpy_run": "pianistpy",
    "halosight_powderday_run": "powderday",
    "halosight_pyigm_run": "pyigm",
    "halosight_rascas_run": "rascas",
    "halosight_rbcodes_run": "rbcodes",
    "halosight_smart_run": "smart",
    "halosight_thor_run": "thor",
    "halosight_voigtfit_run": "voigtfit",
}

for _tool_name, _slug in _DEDICATED_TOOLKIT_BRIDGE_SLUGS.items():
    if _slug in _REAL_UPSTREAM_TOOLKIT_SLUG_SET and _tool_name in BRIDGE_TOOL_SPECS:
        _props = BRIDGE_TOOL_SPECS[_tool_name].setdefault("input_schema", {}).setdefault("properties", {})
        _props.setdefault(
            "prefer_upstream",
            {
                "type": "boolean",
                "description": (
                    f"When true, execute the real uv-managed upstream '{_slug}' Python package when installed "
                    "(falling back honestly to analytical preview otherwise)."
                ),
            },
        )
        _props.setdefault(
            "engine_mode",
            {
                "type": "string",
                "enum": ["auto", "preview", "upstream"],
                "description": "Execution mode preference ('auto', 'preview', or 'upstream').",
            },
        )

BRIDGE_TOOL_NAMES = frozenset(BRIDGE_TOOL_SPECS.keys())


def validate_toolkit_id(toolkit_id: Any) -> str:
    """Validate that `toolkit_id` is a known canonical toolkit slug."""
    if not isinstance(toolkit_id, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit_id):
        raise ValueError(f"Invalid toolkit_id {toolkit_id!r}: must match ^[a-z0-9_-]+$")
    if toolkit_id not in _CANONICAL_TOOLKIT_SLUG_SET:
        raise ValueError(
            f"Unknown toolkit_id {toolkit_id!r}; expected one of: {', '.join(CANONICAL_TOOLKIT_SLUGS)}"
        )
    return toolkit_id


def validate_task_id(task_id: Any) -> str:
    """Validate that `task_id` is a safe identifier (`[A-Za-z0-9._-]+`, no `..`)."""
    if (
        not isinstance(task_id, str)
        or not task_id
        or ".." in task_id
        or not _TASK_ID_RE.fullmatch(task_id)
    ):
        raise ValueError(f"Invalid task_id {task_id!r}")
    return task_id


def _json_dumps_strict(obj: Any, **kwargs: Any) -> str:
    """Serialize to strict RFC-8259 JSON, rejecting NaN/Infinity."""
    return json.dumps(obj, allow_nan=False, **kwargs)
# Fallback allowlist matching `EXECUTABLE_TOOLS` in crates/cgs-server/src/ai_workspace.rs
# when talking to a server manifest that omits the `executable` boolean field.
EXECUTABLE_TOOL_NAMES = frozenset(
    {
        "raycast",
        "hosted_raycast",
        "voigt_fit",
        "tng_spectra",
        "field_map",
        "survey",
        "export",
        "tng_spectra_catalog",
        "obs_crossmatch",
        "survey_catalog",
        "export_citations",
        "list_artifacts",
        "save_artifact",
        "maps_render",
        "maps_fits",
        "export_fits_2d",
        "export_fits_cube",
        "spectrum_export",
        "envs_status",
        "backends_status",
        "envs_action",
        "labs_list",
        "labs_run",
        "labs_job_status",
        "labs_job_cancel",
        "toolkit_status",
        "toolkit_run",
    }
)

JSONRPC_PARSE_ERROR = -32700
JSONRPC_INVALID_REQUEST = -32600
JSONRPC_METHOD_NOT_FOUND = -32601
JSONRPC_INVALID_PARAMS = -32602
JSONRPC_INTERNAL_ERROR = -32603

HttpRequester = Callable[[str, str, Optional[Dict[str, Any]], Dict[str, str], float], Tuple[int, Dict[str, Any]]]


def _validate_request_url(raw_url: str) -> str:
    """Validate a full HTTP(S) request URL (allowing query strings, rejecting userinfo and bad ports)."""
    if not isinstance(raw_url, str):
        raise ValueError(f"Invalid URL {raw_url!r}: expected a string")
    if "\r" in raw_url or "\n" in raw_url or any(ord(ch) < 32 for ch in raw_url):
        raise ValueError("Invalid URL: control characters are not permitted")
    cleaned = raw_url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(
            f"Invalid CGS_URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
        )
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid URL: embedded credentials are not permitted")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid URL port: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid URL port {port}: must be in 1..65535")
    return cleaned


def _is_valid_jsonrpc_id(req_id: Any) -> bool:
    """Return True if `req_id` is a valid JSON-RPC 2.0 id (str, non-bool int/finite float, or None)."""
    if req_id is None or isinstance(req_id, str):
        return True
    if isinstance(req_id, bool):
        return False
    if isinstance(req_id, int):
        return True
    if isinstance(req_id, float):
        return math.isfinite(req_id)
    return False


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block cross-host, cross-port, or scheme-changing redirects to prevent Bearer token leaks."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        orig = urllib.parse.urlsplit(req.full_url)
        dest = urllib.parse.urlsplit(resolved)
        try:
            orig_raw_port = orig.port
            dest_raw_port = dest.port
        except ValueError as exc:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked redirect with invalid port: {exc}",
                headers,
                fp,
            ) from exc
        if (orig_raw_port is not None and not (1 <= orig_raw_port <= 65535)) or (
            dest_raw_port is not None and not (1 <= dest_raw_port <= 65535)
        ):
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked redirect with invalid port in {resolved}",
                headers,
                fp,
            )
        orig_port = orig_raw_port if orig_raw_port is not None else (443 if orig.scheme.lower() == "https" else 80)
        dest_port = dest_raw_port if dest_raw_port is not None else (443 if dest.scheme.lower() == "https" else 80)
        if (
            dest.scheme.lower() not in ("http", "https")
            or dest.username is not None
            or dest.password is not None
            or (
                dest.scheme.lower(),
                (dest.hostname or "").lower(),
                dest_port,
            )
            != (
                orig.scheme.lower(),
                (orig.hostname or "").lower(),
                orig_port,
            )
        ):
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked cross-host redirect to {resolved}",
                headers,
                fp,
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_CAMELS_EXPORT_FORMATS = frozenset({"csv", "latex", "apj_latex", "tex"})


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _read_bounded(stream: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Read at most `max_bytes` from an HTTP response stream."""
    raw_data = stream.read(max_bytes + 1)
    data = raw_data if isinstance(raw_data, bytes) else bytes(raw_data)
    if len(data) > max_bytes:
        raise RuntimeError(f"HTTP response exceeded {max_bytes} byte limit")
    return data


def default_http_request(
    method: str,
    url: str,
    payload: Optional[Dict[str, Any]],
    headers: Dict[str, str],
    timeout_s: float,
    *,
    ssl_context: Optional[ssl.SSLContext] = None,
    max_retries: int = 0,
    retry_backoff_s: float = 0.25,
) -> Tuple[int, Dict[str, Any]]:
    """Perform an HTTP request using Python stdlib urllib only."""
    _validate_request_url(url)
    validated_timeout = _validate_timeout(timeout_s, "timeout_s")
    if isinstance(max_retries, bool) or not isinstance(max_retries, int) or max_retries < 0:
        raise ValueError(f"max_retries must be a non-negative integer, got {max_retries!r}")
    if isinstance(retry_backoff_s, bool) or not math.isfinite(float(retry_backoff_s)) or float(retry_backoff_s) < 0.0:
        raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}")
    backoff_base = float(retry_backoff_s)

    data = None
    req_headers = dict(headers)
    if payload is not None:
        data = _json_dumps_strict(payload).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")

    handlers: List[Any] = [_SameOriginRedirectHandler]
    if ssl_context is not None:
        handlers.append(urllib.request.HTTPSHandler(context=ssl_context))
    opener = urllib.request.build_opener(*handlers)

    can_retry = _is_retryable_request(method, req_headers)
    attempt = 0
    while True:
        req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
        try:
            with opener.open(req, timeout=validated_timeout) as resp:
                raw_bytes = _read_bounded(resp, MAX_RESPONSE_BYTES)
                content_type = (resp.headers.get("Content-Type") or "").lower()
                if content_type.split(";")[0].strip() == BINARY_MIME:
                    try:
                        body = decode_binary_payload(raw_bytes)
                    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                        raise RuntimeError(
                            f"Invalid {BINARY_MIME} HTTP {resp.status} response from HaloSight at {url}: {exc}"
                        ) from exc
                    return int(resp.status), body if isinstance(body, dict) else {"result": body}
                if "application/fits" in content_type or "application/octet-stream" in content_type:
                    return int(resp.status), {
                        "ok": True,
                        "content_type": content_type,
                        "size_bytes": len(raw_bytes),
                        "fits_b64": base64.b64encode(raw_bytes).decode("ascii"),
                        "content_disposition": resp.headers.get("Content-Disposition", ""),
                    }
                try:
                    raw = raw_bytes.decode("utf-8")
                except UnicodeDecodeError as exc:
                    raise RuntimeError(
                        f"Non-UTF-8 HTTP {resp.status} response from HaloSight at {url}: {exc}"
                    ) from exc
                if content_type.split(";")[0].strip() == "text/plain":
                    return int(resp.status), {
                        "ok": True,
                        "content_type": content_type,
                        "size_bytes": len(raw_bytes),
                        "text": raw,
                        "content_disposition": resp.headers.get("Content-Disposition", ""),
                    }
                try:
                    body = (
                        json.loads(raw, parse_constant=_reject_non_finite_json_constant)
                        if raw.strip()
                        else {}
                    )
                except (json.JSONDecodeError, ValueError) as exc:
                    raise RuntimeError(
                        f"Non-JSON HTTP {resp.status} response from HaloSight at {url}: {exc}"
                    ) from exc
                return int(resp.status), body if isinstance(body, dict) else {"result": body}
        except urllib.error.HTTPError as err:
            try:
                raw_bytes = err.read(MAX_RESPONSE_BYTES) if err.fp is not None else b""
            except (http.client.HTTPException, OSError):
                raw_bytes = b""
            finally:
                try:
                    err.close()
                except Exception:  # noqa: BLE001
                    pass
            status_code = int(err.code)
            if can_retry and status_code in _TRANSIENT_HTTP_STATUSES and attempt < max_retries:
                delay = backoff_base * (2**attempt)
                if delay > 0.0:
                    time.sleep(delay)
                attempt += 1
                continue
            raw = raw_bytes.decode("utf-8", errors="replace")
            try:
                body = (
                    json.loads(raw, parse_constant=_reject_non_finite_json_constant)
                    if raw.strip()
                    else {"error": str(err)}
                )
            except (json.JSONDecodeError, ValueError):
                body = {"error": raw or str(err)}
            return status_code, body if isinstance(body, dict) else {"error": str(body)}
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError) as err:
            if can_retry and attempt < max_retries:
                delay = backoff_base * (2**attempt)
                if delay > 0.0:
                    time.sleep(delay)
                attempt += 1
                continue
            reason = getattr(err, "reason", err)
            raise RuntimeError(f"Unable to reach HaloSight at {url}: {reason}") from err


def _is_executable_tool(spec: Dict[str, Any]) -> bool:
    """Return True if a `/api/ai/tools` spec is executable via `/api/ai/execute`."""
    if "executable" in spec:
        return bool(spec.get("executable"))
    return str(spec.get("name", "")) in EXECUTABLE_TOOL_NAMES


def _tool_needs_confirmation(spec: Dict[str, Any], policy: str) -> bool:
    if policy == "ask":
        return True
    if policy == "auto_readonly":
        return (not bool(spec.get("read_only", True))) or bool(spec.get("requires_confirmation", False))
    return False


def _convert_manifest_tool(spec: Dict[str, Any], policy: str = "auto_readonly") -> Dict[str, Any]:
    """Convert a CGS `/api/ai/tools` tool spec to an MCP Tool descriptor."""
    raw_schema = spec.get("input_schema")
    if isinstance(raw_schema, dict):
        schema = copy.deepcopy(raw_schema)
    else:
        schema = {"type": "object", "properties": {}}
    if _tool_needs_confirmation(spec, policy):
        props = schema.get("properties")
        if not isinstance(props, dict):
            props = {}
            schema["properties"] = props
        props.setdefault(
            "confirmed",
            {
                "type": "boolean",
                "description": "Set to true to explicitly confirm execution when required by server policy.",
            },
        )
    read_only = bool(spec.get("read_only", True))
    requires_confirmation = bool(spec.get("requires_confirmation", False))
    annotations: Dict[str, Any] = {
        "readOnlyHint": read_only,
        "destructiveHint": (not read_only) and requires_confirmation,
        "idempotentHint": read_only,
        "openWorldHint": False,
    }
    title = spec.get("title")
    if isinstance(title, str) and title.strip():
        annotations["title"] = title.strip()
    return {
        "name": str(spec.get("name", "")),
        "description": str(spec.get("description") or spec.get("title") or ""),
        "inputSchema": schema,
        "annotations": annotations,
    }


def _ensure_sdk_importable() -> None:
    """Ensure the `cgs_client` package root is on `sys.path` when running from source."""
    pkg_root = Path(__file__).resolve().parents[1]
    if pkg_root.is_dir() and str(pkg_root) not in sys.path:
        sys.path.insert(0, str(pkg_root))


def _load_opt_in_user_tools(module_spec: str) -> Any:
    """Safely load opt-in `@halosight_tool` user tools from `CGS_USER_TOOLS_MODULE`."""
    cleaned = module_spec.strip()
    if not cleaned:
        return None
    _ensure_sdk_importable()
    from cgs_client.tools import load_user_tools_module

    return load_user_tools_module(cleaned, reserved_names=EXECUTABLE_TOOL_NAMES | BRIDGE_TOOL_NAMES)


class CgsMcpServer:
    """Stateless JSON-RPC 2.0 MCP server delegating to a live HaloSight HTTP backend."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        auth_token: Optional[str] = None,
        policy: Optional[str] = None,
        timeout_s: Optional[float] = None,
        http_request: HttpRequester = default_http_request,
        user_tools_module: Optional[str] = None,
        user_tools_registry: Optional[Any] = None,
        ssl_context: Optional[ssl.SSLContext] = None,
        ca_bundle: Optional[str] = None,
        max_retries: Optional[int] = None,
        retry_backoff_s: float = 0.25,
        binary: Optional[bool] = None,
    ) -> None:
        raw_url = base_url if base_url is not None else os.environ.get("CGS_URL", "http://127.0.0.1:8790")
        self.base_url = validate_base_url(raw_url)
        raw_token = auth_token if auth_token is not None else os.environ.get("CGS_AUTH_TOKEN", "")
        self.auth_token = _validate_no_crlf(raw_token, "auth_token")
        raw_policy = policy if policy is not None else os.environ.get("CGS_TOOL_POLICY", "auto_readonly")
        if raw_policy not in ("ask", "auto_readonly", "full_auto"):
            raise ValueError(
                f"Invalid policy {raw_policy!r}; expected one of 'ask', 'auto_readonly', 'full_auto'"
            )
        self.policy = raw_policy
        if timeout_s is not None:
            self.timeout_s = _validate_timeout(timeout_s, "timeout_s")
        else:
            try:
                env_timeout = float(os.environ.get("CGS_TIMEOUT_S", "60"))
                self.timeout_s = max(1.0, env_timeout) if (math.isfinite(env_timeout) and env_timeout > 0.0) else 60.0
            except ValueError:
                self.timeout_s = 60.0
        self._ssl_context = _resolve_ssl_context(ssl_context, ca_bundle)
        if binary is not None:
            self.binary = bool(binary)
        else:
            self.binary = os.environ.get("CGS_MCP_BINARY", "").strip().lower() in ("1", "true", "yes")
        if max_retries is not None:
            if isinstance(max_retries, bool) or not isinstance(max_retries, int) or max_retries < 0:
                raise ValueError(f"max_retries must be a non-negative integer, got {max_retries!r}")
            self.max_retries = max_retries
        else:
            try:
                env_retries = int(os.environ.get("CGS_MAX_RETRIES", "0"))
                self.max_retries = max(0, env_retries)
            except ValueError:
                self.max_retries = 0
        if isinstance(retry_backoff_s, bool) or not math.isfinite(float(retry_backoff_s)) or float(retry_backoff_s) < 0.0:
            raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}")
        self.retry_backoff_s = float(retry_backoff_s)

        if http_request is default_http_request and (self._ssl_context is not None or self.max_retries > 0):
            _ctx = self._ssl_context
            _retries = self.max_retries
            _backoff = self.retry_backoff_s

            def _bound_http(
                method: str,
                url: str,
                payload: Optional[Dict[str, Any]],
                headers: Dict[str, str],
                req_timeout: float,
            ) -> Tuple[int, Dict[str, Any]]:
                return default_http_request(
                    method,
                    url,
                    payload,
                    headers,
                    req_timeout,
                    ssl_context=_ctx,
                    max_retries=_retries,
                    retry_backoff_s=_backoff,
                )

            self._http: HttpRequester = _bound_http
        else:
            self._http = http_request
        self._backend_tool_names: Optional[Set[str]] = None

        if user_tools_registry is not None:
            reserved = EXECUTABLE_TOOL_NAMES | BRIDGE_TOOL_NAMES
            for spec in user_tools_registry.list_tools():
                if spec.name in reserved:
                    raise ValueError(
                        f"User tool '{spec.name}' cannot shadow a built-in HaloSight server tool."
                    )
            self.user_tools = user_tools_registry
        else:
            raw_user_mod = (
                user_tools_module
                if user_tools_module is not None
                else os.environ.get("CGS_USER_TOOLS_MODULE", "")
            )
            self.user_tools = _load_opt_in_user_tools(raw_user_mod)

    def _headers(self) -> Dict[str, str]:
        headers = {"Accept": BINARY_ACCEPT if self.binary else "application/json"}
        token = self.auth_token.strip()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def _ok(self, req_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _err(self, req_id: Any, code: int, message: str, data: Optional[Any] = None) -> Dict[str, Any]:
        err_obj: Dict[str, Any] = {"code": code, "message": message}
        if data is not None:
            err_obj["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": err_obj}

    def _resolve_backend_tool_names(self) -> Set[str]:
        """Return live executable backend tool names (cached from `/api/ai/tools`) plus static allowlist."""
        if self._backend_tool_names is not None:
            return self._backend_tool_names | set(EXECUTABLE_TOOL_NAMES)
        try:
            status, body = self._http(
                "GET",
                f"{self.base_url}/api/ai/tools",
                None,
                self._headers(),
                self.timeout_s,
            )
        except Exception:  # noqa: BLE001
            return set(EXECUTABLE_TOOL_NAMES)
        if status < 400 and isinstance(body, dict) and isinstance(body.get("tools"), list):
            live_names = {
                str(t["name"])
                for t in body["tools"]
                if isinstance(t, dict) and t.get("name") and _is_executable_tool(t)
            }
            self._backend_tool_names = live_names
            return live_names | set(EXECUTABLE_TOOL_NAMES)
        return set(EXECUTABLE_TOOL_NAMES)

    def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
        """Process one decoded JSON-RPC 2.0 request/notification.

        Returns a JSON-RPC response dict, or None for notifications (no `id`).
        """
        if (
            not isinstance(msg, dict)
            or msg.get("jsonrpc") != "2.0"
            or not isinstance(msg.get("method"), str)
            or not msg["method"].strip()
        ):
            raw_id = msg.get("id") if isinstance(msg, dict) else None
            safe_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
            return self._err(safe_id, JSONRPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 request")

        method = msg["method"]
        has_id = "id" in msg
        req_id = msg.get("id")

        if has_id and not _is_valid_jsonrpc_id(req_id):
            return self._err(None, JSONRPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 'id'")

        # Notifications have no id and expect no response.
        if not has_id:
            return None

        raw_params = msg.get("params")
        if raw_params is not None and not isinstance(raw_params, dict):
            return self._err(req_id, JSONRPC_INVALID_PARAMS, "JSON-RPC 'params' must be an object")
        params = raw_params if isinstance(raw_params, dict) else {}

        if method == "initialize":
            client_ver = params.get("protocolVersion")
            proto_ver = (
                client_ver
                if isinstance(client_ver, str) and client_ver in SUPPORTED_PROTOCOL_VERSIONS
                else MCP_PROTOCOL_VERSION
            )
            return self._ok(
                req_id,
                {
                    "protocolVersion": proto_ver,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                },
            )

        if method == "ping":
            return self._ok(req_id, {})

        if method == "tools/list":
            try:
                status, body = self._http(
                    "GET",
                    f"{self.base_url}/api/ai/tools",
                    None,
                    self._headers(),
                    self.timeout_s,
                )
            except Exception as exc:  # noqa: BLE001
                return self._err(req_id, JSONRPC_INTERNAL_ERROR, str(exc))
            if status >= 400:
                err_msg = body.get("error") if isinstance(body, dict) else None
                return self._err(
                    req_id,
                    JSONRPC_INTERNAL_ERROR,
                    str(err_msg or f"HaloSight /api/ai/tools returned HTTP {status}"),
                )
            raw_tools = body.get("tools", []) if isinstance(body, dict) else None
            if not isinstance(raw_tools, list):
                return self._err(
                    req_id,
                    JSONRPC_INTERNAL_ERROR,
                    "Malformed /api/ai/tools response: 'tools' must be a list",
                )
            mcp_tools: List[Dict[str, Any]] = [
                _convert_manifest_tool(t, self.policy)
                for t in raw_tools
                if isinstance(t, dict) and t.get("name") and _is_executable_tool(t)
            ]
            server_names = {t["name"] for t in mcp_tools}
            self._backend_tool_names = server_names
            for bridge_name, bridge_spec in BRIDGE_TOOL_SPECS.items():
                if bridge_name not in server_names:
                    mcp_tools.append(_convert_manifest_tool(bridge_spec, self.policy))
                    server_names.add(bridge_name)
            if self.user_tools is not None:
                for user_spec in self.user_tools.list_tools():
                    if user_spec.name not in server_names:
                        mcp_tools.append(_convert_manifest_tool(user_spec.to_manifest_spec(), self.policy))
            return self._ok(req_id, {"tools": mcp_tools})

        if method == "tools/call":
            tool_name = params.get("name")
            if not isinstance(tool_name, str) or not tool_name.strip():
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call requires non-empty 'name'")
            arguments = params.get("arguments")
            if arguments is None:
                arguments = {}
            if not isinstance(arguments, dict):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call 'arguments' must be an object")

            clean_arguments = dict(arguments)
            if "confirmed" in clean_arguments:
                arg_confirmed = clean_arguments.pop("confirmed")
                if not isinstance(arg_confirmed, bool):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "tools/call 'confirmed' argument must be a boolean",
                    )
                confirmed = arg_confirmed
            elif "confirmed" in params:
                if not isinstance(params["confirmed"], bool):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "tools/call 'confirmed' parameter must be a boolean",
                    )
                confirmed = params["confirmed"]
            else:
                confirmed = False

            tool_name_clean = tool_name.strip()

            # Policy-gated built-in HaloSight REST bridge tools
            matched_bridge_spec = BRIDGE_TOOL_SPECS.get(tool_name_clean)
            if matched_bridge_spec is not None:
                return self._call_bridge_tool(req_id, tool_name_clean, matched_bridge_spec, clean_arguments, confirmed)

            user_spec = None
            if self.user_tools is not None and self.user_tools.has(tool_name_clean):
                if tool_name_clean not in self._resolve_backend_tool_names():
                    user_spec = self.user_tools.get(tool_name_clean)
            if user_spec is not None:
                manifest_spec = user_spec.to_manifest_spec()
                if _tool_needs_confirmation(manifest_spec, self.policy) and not confirmed:
                    blocked_body: Dict[str, Any] = {
                        "ok": False,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "requires_confirmation": True,
                        "policy": self.policy,
                        "error": (
                            f"Confirmation required to execute user tool '{tool_name_clean}' "
                            f"under policy '{self.policy}'. Re-run with confirmed=true."
                        ),
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": _json_dumps_strict(blocked_body, indent=2, sort_keys=False)}],
                            "isError": True,
                            "structuredContent": blocked_body,
                        },
                    )
                t0 = time.monotonic()
                effective_timeout = min(float(user_spec.timeout_s), float(self.timeout_s))
                try:
                    result_val = user_spec.invoke(clean_arguments, timeout_s=effective_timeout)
                    latency_ms = int(round((time.monotonic() - t0) * 1000.0))
                    ok_body: Dict[str, Any] = {
                        "ok": True,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "latency_ms": latency_ms,
                        "result": result_val,
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": _json_dumps_strict(ok_body, indent=2, sort_keys=False)}],
                            "isError": False,
                            "structuredContent": ok_body,
                        },
                    )
                except Exception as exc:  # noqa: BLE001
                    latency_ms = int(round((time.monotonic() - t0) * 1000.0))
                    err_body: Dict[str, Any] = {
                        "ok": False,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "latency_ms": latency_ms,
                        "error": str(exc),
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": _json_dumps_strict(err_body, indent=2, sort_keys=False)}],
                            "isError": True,
                            "structuredContent": err_body,
                        },
                    )

            exec_payload: Dict[str, Any] = {
                "tool": tool_name_clean,
                "arguments": clean_arguments,
                "policy": self.policy,
                "confirmed": confirmed,
            }
            if isinstance(params.get("task_id"), str) and params["task_id"].strip():
                exec_payload["task_id"] = params["task_id"].strip()

            try:
                status, body = self._http(
                    "POST",
                    f"{self.base_url}/api/ai/execute",
                    exec_payload,
                    self._headers(),
                    self.timeout_s,
                )
            except Exception as exc:  # noqa: BLE001
                return self._err(req_id, JSONRPC_INTERNAL_ERROR, str(exc))

            structured_body = body if isinstance(body, dict) else {"result": body}
            is_error = status >= 400 or (isinstance(body, dict) and not body.get("ok", status < 400))
            try:
                text = _json_dumps_strict(structured_body, indent=2, sort_keys=False)
            except (TypeError, ValueError) as exc:
                return self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Non-JSON-compliant tool response: {exc}")
            return self._ok(
                req_id,
                {
                    "content": [{"type": "text", "text": text}],
                    "isError": bool(is_error),
                    "structuredContent": structured_body,
                },
            )

        return self._err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Unsupported method: {method}")

    def _call_bridge_tool(
        self,
        req_id: Any,
        tool_name: str,
        bridge_spec: Dict[str, Any],
        arguments: Dict[str, Any],
        confirmed: bool,
    ) -> Dict[str, Any]:
        """Dispatch a policy-gated built-in `halosight_*` MCP bridge tool."""
        if _tool_needs_confirmation(bridge_spec, self.policy) and not confirmed:
            blocked_body: Dict[str, Any] = {
                "ok": False,
                "tool": tool_name,
                "source": "halosight_mcp_bridge",
                "requires_confirmation": True,
                "policy": self.policy,
                "error": (
                    f"Confirmation required to execute '{tool_name}' "
                    f"under policy '{self.policy}'. Re-run with confirmed=true."
                ),
            }
            return self._ok(
                req_id,
                {
                    "content": [{"type": "text", "text": _json_dumps_strict(blocked_body, indent=2, sort_keys=False)}],
                    "isError": True,
                    "structuredContent": blocked_body,
                },
            )

        http_method = "GET"
        path = ""
        payload: Optional[Dict[str, Any]] = None
        resolved_toolkit_slug: Optional[str] = None

        if tool_name == "halosight_agent_plan_and_run":
            goal = arguments.get("goal")
            if not isinstance(goal, str) or not goal.strip():
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_agent_plan_and_run requires non-empty 'goal'")
            http_method = "POST"
            path = "/api/ai/agent/plan-and-run"
            payload = {
                k: v
                for k, v in arguments.items()
                if k not in ("policy", "tool_policy", "confirmed")
            }
            if "task_id" in payload:
                if payload["task_id"] is None:
                    payload.pop("task_id")
                else:
                    try:
                        payload["task_id"] = validate_task_id(payload["task_id"])
                    except ValueError as exc:
                        return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            payload["goal"] = goal.strip()
            payload["tool_policy"] = self.policy
            payload["confirmed"] = confirmed
        elif tool_name == "halosight_camels_analyze":
            http_method = "POST"
            path = "/api/camels/analyze"
            raw_payload = arguments.get("payload")
            if raw_payload is not None:
                if not isinstance(raw_payload, dict):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_camels_analyze 'payload' must be an object")
                payload = dict(raw_payload)
                for k, v in arguments.items():
                    if k != "payload" and k not in payload:
                        payload[k] = v
            else:
                payload = dict(arguments)
            # Translate legacy `set` alias -> backend `set_kind` so callers never silently default to 1P.
            if "set" in payload:
                alias_set = payload.pop("set")
                if "set_kind" not in payload and alias_set is not None:
                    payload["set_kind"] = alias_set
        elif tool_name == "halosight_obs_archive_catalog":
            http_method = "GET"
            path = "/api/obs-archive/catalog"
            payload = None
        elif tool_name == "halosight_obs_archive_fetch":
            target_id = arguments.get("target_id")
            url_val = arguments.get("url")
            has_target = isinstance(target_id, str) and bool(target_id.strip())
            has_url = isinstance(url_val, str) and bool(url_val.strip())
            if not (has_target or has_url):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_obs_archive_fetch requires a non-empty 'target_id' or 'url'",
                )
            http_method = "POST"
            path = "/api/obs-archive/fetch"
            payload = dict(arguments)
        elif tool_name == "halosight_toolkit_status":
            try:
                slug = validate_toolkit_id(arguments.get("toolkit_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            refresh_val = arguments.get("refresh")
            if refresh_val is not None and not isinstance(refresh_val, bool):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_toolkit_status 'refresh' must be a boolean")
            subpath = TOOLKIT_STATUS_SUBPATH.get(slug, "status")
            http_method = "GET"
            path = f"/api/toolkits/{slug}/{subpath}" + ("?refresh=true" if refresh_val is True else "")
            payload = None
        elif tool_name == "halosight_toolkit_run":
            try:
                slug = validate_toolkit_id(arguments.get("toolkit_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            raw_payload = arguments.get("payload")
            if raw_payload is None:
                payload = {}
            elif isinstance(raw_payload, dict):
                payload = dict(raw_payload)
            else:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_toolkit_run 'payload' must be an object")
            if "prefer_upstream" in arguments and arguments["prefer_upstream"] is not None:
                if not isinstance(arguments["prefer_upstream"], bool):
                    return self._err(
                        req_id, JSONRPC_INVALID_PARAMS, "halosight_toolkit_run 'prefer_upstream' must be a boolean"
                    )
                if "prefer_upstream" not in payload:
                    payload["prefer_upstream"] = arguments["prefer_upstream"]
            if "engine_mode" in arguments and arguments["engine_mode"] is not None:
                em = arguments["engine_mode"]
                if not isinstance(em, str) or em.strip() not in _VALID_ENGINE_MODES:
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_toolkit_run 'engine_mode' must be one of 'auto', 'preview', or 'upstream'",
                    )
                if "engine_mode" not in payload:
                    payload["engine_mode"] = em.strip()
            http_method = "POST"
            path = f"/api/toolkits/{slug}/run"
            resolved_toolkit_slug = slug
        elif tool_name == "halosight_pianistpy_run":
            http_method = "POST"
            path = "/api/toolkits/pianistpy/run"
            raw_payload = arguments.get("payload")
            if raw_payload is not None:
                if not isinstance(raw_payload, dict):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_pianistpy_run 'payload' must be an object")
                payload = dict(raw_payload)
                for k, v in arguments.items():
                    if k != "payload" and k not in payload:
                        payload[k] = v
            else:
                payload = dict(arguments)
        elif tool_name == "halosight_agama_run":
            http_method = "POST"
            path = "/api/toolkits/agama/run"
            raw_payload = arguments.get("payload")
            if raw_payload is not None:
                if not isinstance(raw_payload, dict):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_agama_run 'payload' must be an object")
                payload = dict(raw_payload)
                for k, v in arguments.items():
                    if k != "payload" and k not in payload:
                        payload[k] = v
            else:
                payload = dict(arguments)
        elif tool_name in (
            "halosight_camels_export",
            "halosight_galapy_run",
            "halosight_galax_run",
            "halosight_jwst_nebular_analyze",
            "halosight_linetools_run",
            "halosight_msaexp_run",
            "halosight_rascas_run",
            "halosight_rbcodes_run",
            "halosight_smart_run",
            "halosight_thor_run",
            "halosight_voigtfit_run",
            "halosight_maps_render",
            "halosight_maps_fits",
            "halosight_maps_panel_grid",
            "halosight_dsps_run",
            "halosight_halox_run",
            "halosight_powderday_run",
            "halosight_grizli_run",
            "halosight_pyigm_run",
            "halosight_export_fits_2d",
            "halosight_export_fits_cube",
            "halosight_spectrum_export",
        ):
            endpoint_map = {
                "halosight_dsps_run": "/api/toolkits/dsps/run",
                "halosight_halox_run": "/api/toolkits/halox/run",
                "halosight_powderday_run": "/api/toolkits/powderday/run",
                "halosight_grizli_run": "/api/toolkits/grizli/run",
                "halosight_camels_export": "/api/camels/export",
                "halosight_galapy_run": "/api/toolkits/galapy/run",
                "halosight_galax_run": "/api/toolkits/galax/run",
                "halosight_jwst_nebular_analyze": "/api/jwst-nebular/analyze",
                "halosight_linetools_run": "/api/toolkits/linetools/run",
                "halosight_msaexp_run": "/api/toolkits/msaexp/run",
                "halosight_rascas_run": "/api/toolkits/rascas/run",
                "halosight_rbcodes_run": "/api/toolkits/rbcodes/run",
                "halosight_smart_run": "/api/toolkits/smart/run",
                "halosight_thor_run": "/api/toolkits/thor/run",
                "halosight_voigtfit_run": "/api/toolkits/voigtfit/run",
                "halosight_maps_render": "/api/maps/render",
                "halosight_maps_fits": "/api/maps/fits",
                "halosight_maps_panel_grid": "/api/maps/panel-grid",
                "halosight_pyigm_run": "/api/toolkits/pyigm/run",
                "halosight_export_fits_2d": "/api/export/fits-2d",
                "halosight_export_fits_cube": "/api/export/fits-cube",
                "halosight_spectrum_export": "/api/spectrum/export",
            }
            raw_payload = arguments.get("payload")
            if raw_payload is not None:
                if not isinstance(raw_payload, dict):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, f"{tool_name} 'payload' must be an object")
                payload = dict(raw_payload)
                for k, v in arguments.items():
                    if k != "payload" and k not in payload:
                        payload[k] = v
            else:
                payload = dict(arguments)
            if tool_name == "halosight_jwst_nebular_analyze":
                # Translate legacy `preset` alias -> backend `preset_id` so callers never silently fall back.
                if "preset" in payload:
                    alias_preset = payload.pop("preset")
                    if "preset_id" not in payload and alias_preset is not None:
                        payload["preset_id"] = alias_preset
            elif tool_name == "halosight_camels_export":
                fmt = payload.get("format")
                if fmt is not None:
                    if not isinstance(fmt, str) or fmt.strip().lower() not in _CAMELS_EXPORT_FORMATS:
                        return self._err(
                            req_id,
                            JSONRPC_INVALID_PARAMS,
                            f"halosight_camels_export unsupported format {fmt!r} (expected csv or latex)",
                        )
            elif tool_name == "halosight_spectrum_export":
                fmt = payload.get("format")
                if fmt is not None:
                    if not isinstance(fmt, str) or fmt.strip().lower() not in ("fits", "ascii"):
                        return self._err(
                            req_id,
                            JSONRPC_INVALID_PARAMS,
                            f"halosight_spectrum_export unsupported format {fmt!r} (expected fits or ascii)",
                        )
                vel = payload.get("vel_kms")
                flux = payload.get("flux")
                if not isinstance(vel, list) or not isinstance(flux, list) or len(vel) < 2 or len(vel) != len(flux):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_spectrum_export requires equal-length 'vel_kms' and 'flux' arrays (len >= 2)",
                    )
            elif tool_name == "halosight_maps_panel_grid":
                panels = payload.get("panels")
                if not isinstance(panels, list) or not panels:
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_maps_panel_grid requires a non-empty 'panels' list",
                    )
                for idx, item in enumerate(panels):
                    valid_str = isinstance(item, str) and bool(item.strip())
                    valid_obj = (
                        isinstance(item, dict)
                        and isinstance(item.get("field"), str)
                        and bool(item["field"].strip())
                    )
                    if not (valid_str or valid_obj):
                        return self._err(
                            req_id,
                            JSONRPC_INVALID_PARAMS,
                            f"halosight_maps_panel_grid 'panels[{idx}]' must be a non-empty field name or object with 'field'",
                        )
            http_method = "POST"
            path = endpoint_map[tool_name]
        elif tool_name == "halosight_jwst_nebular_presets":
            http_method = "GET"
            path = "/api/jwst-nebular/presets"
            payload = None
        elif tool_name == "halosight_ai_tasks":
            http_method = "GET"
            path = "/api/ai/tasks"
            payload = None
        elif tool_name in (
            "halosight_health",
            "halosight_obs_surveys",
            "halosight_backends_status",
            "halosight_cluster_status",
            "halosight_orchestrator_templates",
            "halosight_orchestrator_dags",
            "halosight_yt_workbench_status",
            "halosight_upstream_spec_status",
            "halosight_upstream_rt_status",
            "halosight_upstream_dynamics_status",
            "halosight_upstream_sed_status",
        ):
            readonly_phase_abc_routes: Dict[str, Tuple[str, Optional[str]]] = {
                "halosight_health": ("/api/health", None),
                "halosight_obs_surveys": ("/api/obs/surveys", None),
                "halosight_backends_status": ("/api/backends/status", "true"),
                "halosight_cluster_status": ("/api/cluster/status", None),
                "halosight_orchestrator_templates": ("/api/orchestrator/templates", None),
                "halosight_orchestrator_dags": ("/api/orchestrator/dags", None),
                "halosight_yt_workbench_status": ("/api/yt-workbench/status", "1"),
                "halosight_upstream_spec_status": ("/api/upstream-spec/status", "true"),
                "halosight_upstream_rt_status": ("/api/upstream-rt/status", "true"),
                "halosight_upstream_dynamics_status": ("/api/upstream-dynamics/status", "true"),
                "halosight_upstream_sed_status": ("/api/upstream-sed/status", None),
            }
            base_path, refresh_param = readonly_phase_abc_routes[tool_name]
            refresh_val = arguments.get("refresh")
            if refresh_val is not None:
                if not isinstance(refresh_val, bool):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        f"{tool_name} 'refresh' argument must be a boolean",
                    )
            http_method = "GET"
            if refresh_val is True and refresh_param is not None:
                path = f"{base_path}?refresh={refresh_param}"
            else:
                path = base_path
            payload = None
        elif tool_name == "halosight_orchestrator_dag_create":
            raw_payload = arguments.get("payload")
            if raw_payload is not None:
                if not isinstance(raw_payload, dict):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_orchestrator_dag_create 'payload' must be an object")
                payload = dict(raw_payload)
                for k, v in arguments.items():
                    if k != "payload" and k not in payload:
                        payload[k] = v
            else:
                payload = dict(arguments)
            if "execution_mode" in payload and payload["execution_mode"] is not None:
                dag_mode = payload["execution_mode"]
                if not isinstance(dag_mode, str) or dag_mode.strip() not in _VALID_DAG_EXECUTION_MODES:
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_orchestrator_dag_create 'execution_mode' must be 'live' or 'simulated'",
                    )
                payload["execution_mode"] = dag_mode.strip()
            has_template = isinstance(payload.get("template_id"), str) and bool(payload["template_id"].strip())
            has_nodes = isinstance(payload.get("nodes"), list) and len(payload["nodes"]) > 0
            if not (has_template or has_nodes):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_orchestrator_dag_create requires non-empty 'template_id' or 'nodes'",
                )
            http_method = "POST"
            path = "/api/orchestrator/dags"
        elif tool_name == "halosight_orchestrator_dag_run":
            try:
                dag_id = validate_task_id(arguments.get("dag_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            http_method = "POST"
            path = f"/api/orchestrator/dags/{urllib.parse.quote(dag_id, safe='')}/run"
            payload = {}
        elif tool_name == "halosight_orchestrator_dag_approve":
            try:
                dag_id = validate_task_id(arguments.get("dag_id"))
                node_id = validate_task_id(arguments.get("node_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            approved_val = arguments.get("approved")
            if not isinstance(approved_val, bool):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_orchestrator_dag_approve requires boolean 'approved'",
                )
            payload = {"approved": approved_val}
            if "note" in arguments and arguments["note"] is not None:
                payload["note"] = str(arguments["note"])
            if "decided_by" in arguments and arguments["decided_by"] is not None:
                payload["decided_by"] = str(arguments["decided_by"])
            if "auto_resume" in arguments and arguments["auto_resume"] is not None:
                if not isinstance(arguments["auto_resume"], bool):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_orchestrator_dag_approve 'auto_resume' must be a boolean",
                    )
                payload["auto_resume"] = arguments["auto_resume"]
            http_method = "POST"
            path = (
                f"/api/orchestrator/dags/{urllib.parse.quote(dag_id, safe='')}"
                f"/nodes/{urllib.parse.quote(node_id, safe='')}/approve"
            )
        elif tool_name == "halosight_orchestrator_dag_cancel":
            try:
                dag_id = validate_task_id(arguments.get("dag_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            http_method = "POST"
            path = f"/api/orchestrator/dags/{urllib.parse.quote(dag_id, safe='')}/cancel"
            payload = {}
        elif tool_name == "halosight_ai_task_cancel":
            try:
                task_id = validate_task_id(arguments.get("task_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            http_method = "POST"
            path = f"/api/ai/tasks/{urllib.parse.quote(task_id, safe='')}/cancel"
            payload = {}
        elif tool_name == "halosight_envs_status":
            sizes_val = arguments.get("sizes")
            if sizes_val is not None and not isinstance(sizes_val, bool):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "halosight_envs_status 'sizes' must be a boolean")
            http_method = "GET"
            path = "/api/envs?sizes=1" if sizes_val is True else "/api/envs"
            payload = None
        elif tool_name == "halosight_envs_action":
            group = arguments.get("group")
            action = arguments.get("action")
            if not isinstance(group, str) or not _TOOLKIT_SLUG_RE.fullmatch(group):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid environment group {group!r}")
            if action not in ("install", "update", "repair", "remove"):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Unsupported envs action {action!r}")
            http_method = "POST"
            path = f"/api/envs/{urllib.parse.quote(group, safe='')}/{action}"
            payload = {}
        elif tool_name == "halosight_envs_op_cancel":
            try:
                op_id = validate_task_id(arguments.get("op_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            http_method = "POST"
            path = f"/api/envs/ops/{urllib.parse.quote(op_id, safe='')}/cancel"
            payload = {}
        elif tool_name == "halosight_labs_list":
            toolkit = arguments.get("toolkit")
            http_method = "GET"
            payload = None
            if toolkit is not None:
                if not isinstance(toolkit, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid lab toolkit {toolkit!r}")
                path = f"/api/labs/{urllib.parse.quote(toolkit, safe='')}"
            else:
                path = "/api/labs"
        elif tool_name == "halosight_lab_run":
            toolkit = arguments.get("toolkit")
            action = arguments.get("action")
            if not isinstance(toolkit, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid lab toolkit {toolkit!r}")
            if not isinstance(action, str) or not _TOOLKIT_SLUG_RE.fullmatch(action):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid lab action {action!r}")
            http_method = "POST"
            path = "/api/labs/run"
            payload = dict(arguments)
        elif tool_name == "halosight_lab_job_status":
            job_id = arguments.get("job_id")
            http_method = "GET"
            payload = None
            if job_id is not None:
                try:
                    jid = validate_task_id(job_id)
                except ValueError as exc:
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
                if not jid.startswith("lab-"):
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid lab job_id {job_id!r}")
                path = f"/api/labs/jobs/{urllib.parse.quote(jid, safe='')}"
            else:
                path = "/api/labs/jobs"
        elif tool_name == "halosight_lab_job_cancel":
            try:
                jid = validate_task_id(arguments.get("job_id"))
            except ValueError as exc:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, str(exc))
            if not jid.startswith("lab-"):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Invalid lab job_id {arguments.get('job_id')!r}")
            http_method = "POST"
            path = f"/api/labs/jobs/{urllib.parse.quote(jid, safe='')}/cancel"
            payload = {}
        elif tool_name == "halosight_raycast_two_point":
            p0 = arguments.get("p0_kpc")
            p1 = arguments.get("p1_kpc")
            if not (isinstance(p0, list) and len(p0) == 3 and isinstance(p1, list) and len(p1) == 3):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_raycast_two_point requires 3-element arrays 'p0_kpc' and 'p1_kpc'",
                )
            try:
                p0_f = [float(x) for x in p0]
                p1_f = [float(x) for x in p1]
            except (TypeError, ValueError):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "p0_kpc and p1_kpc must contain finite numbers")
            if any(isinstance(x, bool) for x in (*p0, *p1)) or not all(math.isfinite(x) for x in (*p0_f, *p1_f)):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "p0_kpc and p1_kpc must contain finite numbers")
            dx, dy, dz = p1_f[0] - p0_f[0], p1_f[1] - p0_f[1], p1_f[2] - p0_f[2]
            seg_len = math.sqrt(dx * dx + dy * dy + dz * dz)
            if not math.isfinite(seg_len) or seg_len <= 1e-6:
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "p0_kpc and p1_kpc must be distinct points (length > 1e-6 kpc)")
            ray_obj: Dict[str, Any] = {
                "origin_kpc": p0_f,
                "direction": [dx / seg_len, dy / seg_len, dz / seg_len],
                "length_kpc": seg_len,
            }
            if "redshift" in arguments and arguments["redshift"] is not None:
                raw_z = arguments["redshift"]
                if (
                    isinstance(raw_z, bool)
                    or not isinstance(raw_z, (int, float))
                    or not math.isfinite(float(raw_z))
                    or float(raw_z) < 0.0
                ):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_raycast_two_point 'redshift' must be a finite non-negative number",
                    )
                ray_obj["redshift"] = float(raw_z)
            snr_val: Optional[float] = 30.0
            if "snr" in arguments:
                raw_snr = arguments["snr"]
                if raw_snr is None:
                    snr_val = None
                elif (
                    isinstance(raw_snr, bool)
                    or not isinstance(raw_snr, (int, float))
                    or not math.isfinite(float(raw_snr))
                    or float(raw_snr) <= 0.0
                ):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_raycast_two_point 'snr' must be a finite positive number",
                    )
                else:
                    snr_val = float(raw_snr)
            b_turb_val = arguments.get("b_turb_kms")
            if b_turb_val is None:
                b_turb_val = DEFAULT_B_TURB_KMS
            elif (
                isinstance(b_turb_val, bool)
                or not isinstance(b_turb_val, (int, float))
                or not 0.0 <= b_turb_val <= 500.0
            ):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_raycast_two_point 'b_turb_kms' must be a number from 0 to 500",
                )
            synth: Dict[str, Any] = {
                "v_min_kms": -600.0,
                "v_max_kms": 600.0,
                "num_pixels": 601,
                "b_turb_kms": b_turb_val,
                "resolving_power": 20000.0,
                "snr": snr_val,
                "noise_seed": 2026,
                "run_voigt_fit": bool(arguments.get("run_voigt_fit", False)),
            }
            payload = {
                "ray": ray_obj,
                "synthesis": synth,
                "include_samples": bool(arguments.get("include_samples", False)),
            }
            for opt_key in ("object_id", "scale", "suite", "model"):
                if opt_key in arguments:
                    payload[opt_key] = arguments[opt_key]
            if "hi_model" in arguments and arguments["hi_model"] is not None:
                raw_hi = arguments["hi_model"]
                if raw_hi not in ("snapshot", "cloudy", "eeos"):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_raycast_two_point 'hi_model' must be 'snapshot', 'cloudy' or 'eeos'",
                    )
                payload["hi_model"] = raw_hi
            if arguments.get("estimator") is not None:
                if arguments["estimator"] not in ("auto", "kernel", "nearest_cell"):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "halosight_raycast_two_point 'estimator' must be 'auto', 'kernel' or 'nearest_cell'",
                    )
                payload["estimator"] = arguments["estimator"]
            if arguments.get("include_absorbers") is True:
                payload["include_absorbers"] = True
            raw_spice = arguments.get("spice")
            raw_salsa_compat = arguments.get("salsa_compat")
            if raw_spice is not None and not isinstance(raw_spice, dict):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_raycast_two_point 'spice' must be an object",
                )
            if raw_salsa_compat is not None and not isinstance(raw_salsa_compat, bool):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "halosight_raycast_two_point 'salsa_compat' must be a boolean",
                )
            if raw_spice is not None or raw_salsa_compat is not None:
                merged_spice: Dict[str, Any] = dict(raw_spice) if isinstance(raw_spice, dict) else {}
                if raw_salsa_compat is not None:
                    merged_spice["salsa_compat"] = raw_salsa_compat
                payload["spice"] = merged_spice
            http_method = "POST"
            path = "/api/raycast"
        else:  # pragma: no cover
            return self._err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Unknown bridge tool: {tool_name}")

        if resolved_toolkit_slug is None and tool_name in _DEDICATED_TOOLKIT_BRIDGE_SLUGS:
            resolved_toolkit_slug = _DEDICATED_TOOLKIT_BRIDGE_SLUGS[tool_name]
            if isinstance(payload, dict):
                if "prefer_upstream" in payload and payload["prefer_upstream"] is not None:
                    if not isinstance(payload["prefer_upstream"], bool):
                        return self._err(
                            req_id, JSONRPC_INVALID_PARAMS, f"{tool_name} 'prefer_upstream' must be a boolean"
                        )
                if "engine_mode" in payload and payload["engine_mode"] is not None:
                    em = payload["engine_mode"]
                    if not isinstance(em, str) or em.strip() not in _VALID_ENGINE_MODES:
                        return self._err(
                            req_id,
                            JSONRPC_INVALID_PARAMS,
                            f"{tool_name} 'engine_mode' must be one of 'auto', 'preview', or 'upstream'",
                        )
                    payload["engine_mode"] = em.strip()

        try:
            status, body = self._http(
                http_method,
                f"{self.base_url}{path}",
                payload,
                self._headers(),
                self.timeout_s,
            )
        except Exception as exc:  # noqa: BLE001
            return self._err(req_id, JSONRPC_INTERNAL_ERROR, str(exc))

        structured_body = dict(body) if isinstance(body, dict) else {"result": body}
        is_error = status >= 400 or (isinstance(body, dict) and body.get("ok") is False)
        if not is_error and resolved_toolkit_slug is not None and "mcp_provenance" not in structured_body:
            structured_body["mcp_provenance"] = extract_toolkit_provenance(resolved_toolkit_slug, structured_body)
        try:
            text = _json_dumps_strict(structured_body, indent=2, sort_keys=False)
        except (TypeError, ValueError) as exc:
            return self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Non-JSON-compliant bridge response: {exc}")
        return self._ok(
            req_id,
            {
                "content": [{"type": "text", "text": text}],
                "isError": bool(is_error),
                "structuredContent": structured_body,
            },
        )

    def run_stdio(self, stdin: Any = None, stdout: Any = None) -> int:
        """Read newline-delimited JSON-RPC 2.0 messages from stdin and write responses to stdout."""
        in_stream = stdin if stdin is not None else sys.stdin
        out_stream = stdout if stdout is not None else sys.stdout
        for raw_line in in_stream:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line, parse_constant=_reject_non_finite_json_constant)
            except (json.JSONDecodeError, ValueError) as exc:
                parse_err_resp = self._err(None, JSONRPC_PARSE_ERROR, f"Parse error: {exc}")
                out_stream.write(_json_dumps_strict(parse_err_resp) + "\n")
                out_stream.flush()
                continue
            resp: Optional[Dict[str, Any]]
            try:
                resp = self.handle_message(msg)
            except Exception as exc:  # noqa: BLE001
                raw_id = msg.get("id") if isinstance(msg, dict) else None
                req_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
                resp = self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Internal MCP server error: {exc}")
            if resp is not None:
                try:
                    encoded = _json_dumps_strict(resp)
                except (TypeError, ValueError) as exc:
                    raw_id = msg.get("id") if isinstance(msg, dict) else None
                    req_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
                    encoded = _json_dumps_strict(
                        self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Response serialization error: {exc}")
                    )
                out_stream.write(encoded + "\n")
                out_stream.flush()
        return 0


def parse_args() -> None:
    """Answer ``--help`` and ``--version`` and refuse anything else; without this the server just waits on stdin."""
    parser = argparse.ArgumentParser(
        prog=SERVER_NAME,
        description="HaloSight MCP server. It reads requests on stdin and answers on stdout.",
    )
    parser.add_argument("-V", "--version", action="version", version=f"{SERVER_NAME} {SERVER_VERSION}")
    parser.parse_args()


def main() -> int:
    parse_args()
    server = CgsMcpServer()
    return server.run_stdio()


if __name__ == "__main__":
    raise SystemExit(main())
