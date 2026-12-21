#!/usr/bin/env python3
"""Literature-cited CGS unit calibration presets and safe loaders for dimensionless Athena++ dumps.

Note on provenance:
  Dimensionless Athena++ `.athdf` files do not encode intrinsic physical CGS units. All presets
  in `data/athena_units.json` are user-supplied calibration presets (with explicit literature
  citations) for local inspection, calibration, and HaloSight `hdf5_mmap_bridge.py` ingestion.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Optional

try:
    import numpy as np
except ImportError:  # pragma: no cover - numpy is standard in HaloSight test/runtime envs
    np = None  # type: ignore[assignment]

# Physical constants (CGS, matching scripts/hdf5_mmap_bridge.py)
PROTON_MASS_G = 1.67262192369e-24
BOLTZMANN_K_ERG = 1.380649e-16
PC_CM = 3.0856775814913673e18
MSUN_G = 1.988409870698051e33
KM_CM = 1.0e5
GAUSS_TO_UG = 1.0e6

DEFAULT_PRESETS_PATH = Path(__file__).resolve().parent.parent / "data" / "athena_units.json"
USER_CALIBRATION_NOTICE = (
    "User-supplied calibration preset, not intrinsic to dimensionless Athena++ dumps."
)

ATHENA_UNIT_KEYS = ("length_unit", "mass_unit", "time_unit")
CGS_PRESET_REQUIRED_KEYS = ("L_box_pc", "rho_unit", "vel_unit", "mu", "X_H")
CGS_SCALE_DEFINING_KEYS = (
    *ATHENA_UNIT_KEYS,
    "L_box_pc",
    "code_box_length",
    "length_unit_cm",
    "mass_unit_g",
    "time_unit_s",
    "rho_unit",
    "vel_unit",
)
ATHENA_OPTIONAL_PHYSICS_KEYS = ("mu", "gamma", "iso_sound_speed", "periodicity", "X_H")
TRADITIONAL_SIDECAR_ALLOWED_KEYS = frozenset({
    *ATHENA_UNIT_KEYS,
    *ATHENA_OPTIONAL_PHYSICS_KEYS,
    "calibration_origin",
    "citations",
    "label",
    "description",
    "notes",
    "schema",
})
CGS_PRESET_ALLOWED_KEYS = frozenset({
    *TRADITIONAL_SIDECAR_ALLOWED_KEYS,
    "L_box_pc",
    "code_box_length",
    "length_unit_cm",
    "mass_unit_g",
    "time_unit_s",
    "rho_unit",
    "vel_unit",
})

_LENGTH_TO_CM: dict[str, float] = {
    "cm": 1.0,
    "m": 100.0,
    "km": KM_CM,
    "pc": PC_CM,
    "kpc": 1.0e3 * PC_CM,
    "Mpc": 1.0e6 * PC_CM,
    "au": 1.495978707e13,
    "AU": 1.495978707e13,
    "Rsun": 6.957e10,
    "rsun": 6.957e10,
}
_MASS_TO_G: dict[str, float] = {
    "g": 1.0,
    "kg": 1.0e3,
    "Msun": MSUN_G,
    "msun": MSUN_G,
    "M_sun": MSUN_G,
}
_TIME_TO_S: dict[str, float] = {
    "s": 1.0,
    "yr": 31557600.0,
    "kyr": 1.0e3 * 31557600.0,
    "Myr": 1.0e6 * 31557600.0,
    "Gyr": 1.0e9 * 31557600.0,
}


def _is_bool(value: Any) -> bool:
    return isinstance(value, bool) or (np is not None and isinstance(value, np.bool_))


def _reject_nonfinite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON numeric constant {token!r} is not allowed in Athena++ units")


def _load_strict_json(raw_text: str, *, source_name: str) -> dict[str, Any]:
    try:
        data = json.loads(raw_text, parse_constant=_reject_nonfinite_json_constant)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError(f"{source_name}: invalid JSON ({exc})") from None
    if not isinstance(data, dict):
        raise ValueError(f"{source_name}: expected a JSON object, got {type(data).__name__}")
    return data


def _validate_raw_path_string(raw_path: str | Path, *, label: str) -> str:
    text = os.fspath(raw_path)
    if not isinstance(text, str):
        raise ValueError(f"{label} path must be a string path, got {type(text).__name__}")
    if not text or not text.strip():
        raise ValueError(f"{label} path must be non-empty")
    if "\x00" in text or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise ValueError(f"{label} path contains invalid control characters")
    return text


def ensure_no_escaping_symlink(candidate: str | Path, *, label: str = "athena_units.json") -> Path:
    """Reject symlinks (at leaf or any parent directory) whose resolved target escapes their parent directory."""
    text = _validate_raw_path_string(candidate, label=label)
    if os.path.isabs(text):
        drive, _ = os.path.splitdrive(text)
        cur = Path(drive + os.sep if drive else os.sep)
        raw_parts = Path(text).parts[1:]
    else:
        cur = Path(os.getcwd())
        raw_parts = Path(text).parts
    for part in raw_parts:
        if not part or part == ".":
            continue
        if part == "..":
            cur = cur.parent
            continue
        cur = cur / part
        cur_str = os.fspath(cur)
        if os.path.islink(cur_str):
            real_dir = os.path.realpath(os.path.dirname(cur_str))
            real_cur = os.path.realpath(cur_str)
            try:
                in_dir = os.path.commonpath([real_dir, real_cur]) == real_dir
            except ValueError:
                in_dir = False
            if not in_dir:
                raise PermissionError(
                    f"Refusing symlink escaping snapshot directory: {os.path.basename(cur_str)}"
                )
            cur = Path(real_cur)
    return Path(os.path.realpath(os.fspath(cur)))


def ensure_confined_path(
    candidate: str | Path,
    allowed_root: str | Path,
    *,
    must_exist: bool = True,
    label: str = "athena_units.json",
) -> Path:
    """Resolve `candidate` and reject traversal or symlinks escaping `allowed_root`."""
    text = _validate_raw_path_string(candidate, label=label)
    root_text = _validate_raw_path_string(allowed_root, label="allowed_root")
    real_root = os.path.realpath(os.path.abspath(root_text))
    if not os.path.isdir(real_root):
        raise ValueError(f"allowed_root is not an existing directory: {allowed_root}")

    if os.path.isabs(text):
        joined = os.path.abspath(text)
    else:
        joined = os.path.abspath(os.path.join(real_root, text))
    real_cand = os.path.realpath(joined)
    try:
        in_root = os.path.commonpath([real_root, real_cand]) == real_root
    except ValueError:
        in_root = False
    if not in_root:
        raise PermissionError(f"Refusing {label} path escaping allowed directory: {candidate}")

    if must_exist:
        if not os.path.exists(real_cand):
            raise FileNotFoundError(f"{label} not found: {real_cand}")
        if not os.path.isfile(real_cand):
            raise ValueError(f"{label} must be a regular file: {real_cand}")
    return Path(real_cand)


def _require_positive_finite(value: Any, name: str) -> float:
    if _is_bool(value):
        raise ValueError(f"Athena++ {name} must be a positive finite number, got {value!r}")
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"Athena++ {name} must be a positive finite number, got {value!r}") from None
    if not (math.isfinite(num) and num > 0.0):
        raise ValueError(f"Athena++ {name} must be a positive finite number, got {value!r}")
    return num


def _require_xh(value: Any) -> float:
    xh = _require_positive_finite(value, "X_H")
    if xh > 1.0:
        raise ValueError(f"Athena++ X_H must be in (0, 1], got {value!r}")
    return xh


def _validate_periodicity(value: Any) -> tuple[bool, bool, bool]:
    if not (isinstance(value, (list, tuple)) and len(value) == 3 and all(isinstance(p, bool) for p in value)):
        raise ValueError(f"periodicity needs 3 booleans, got {value!r}")
    return (bool(value[0]), bool(value[1]), bool(value[2]))


def _parse_unit_pair(value: Any) -> tuple[float, str]:
    """Parse `[1.0, "kpc"]` or `"1 kpc"` into `(1.0, "kpc")` with positivity/finiteness checks."""
    if isinstance(value, str):
        parts = value.strip().split(None, 1)
        if len(parts) != 2:
            raise ValueError(f"Athena++ unit must be a positive finite number and a unit name, got {value!r}")
        value = (parts[0], parts[1].strip())
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError(f"Athena++ unit must be [number, unit name], got {value!r}")
    raw_num, unit = value
    if _is_bool(raw_num):
        raise ValueError(f"Athena++ unit must be a positive finite number and a unit name, got {value!r}")
    try:
        num = float(raw_num)
    except (TypeError, ValueError):
        raise ValueError(f"Athena++ unit must be [number, unit name], got {value!r}") from None
    if not (math.isfinite(num) and num > 0.0) or not isinstance(unit, str) or not unit.strip():
        raise ValueError(f"Athena++ unit must be a positive finite number and a unit name, got {value!r}")
    return num, unit.strip()


def _check_consistent_optional(
    raw: dict[str, Any], key: str, derived: float, *, rtol: float = 1.0e-6
) -> None:
    if key not in raw:
        return
    explicit = _require_positive_finite(raw[key], key)
    if not math.isclose(explicit, derived, rel_tol=rtol, abs_tol=0.0):
        raise ValueError(
            f"Athena++ {key}={explicit!r} is inconsistent with derived CGS scale {derived!r}"
        )


def _unit_pair_to_cgs(pair: tuple[float, str], key: str, cgs_unit: str, table: dict[str, float]) -> float:
    num, unit = pair
    if unit in table:
        try:
            val = num * table[unit]
        except OverflowError:
            raise ValueError(f"Athena++ {key}={pair!r} overflows CGS conversion") from None
        return _require_positive_finite(val, key)
    try:
        import unyt

        val = float(unyt.unyt_quantity(num, unit).to(cgs_unit).v)
    except Exception:
        raise ValueError(f"Athena++ {key}={pair!r} has unsupported or incompatible unit {unit!r}") from None
    return _require_positive_finite(val, key)


def _validate_citations(raw_citations: Any, *, source_name: str) -> list[dict[str, Any]]:
    if raw_citations is None:
        return []
    if not isinstance(raw_citations, list):
        raise ValueError(f"{source_name}: citations must be a list")
    for idx, entry in enumerate(raw_citations):
        if not isinstance(entry, dict):
            raise ValueError(
                f"{source_name}: citations[{idx}] must be a JSON object, got {type(entry).__name__}"
            )
    return raw_citations


def _normalize_calibration_origin(raw_origin: Any, *, source_name: str) -> str:
    if raw_origin is not None and not isinstance(raw_origin, str):
        raise ValueError(f"{source_name}: calibration_origin must be a string, got {type(raw_origin).__name__}")
    origin = (raw_origin or "").strip() or USER_CALIBRATION_NOTICE
    if "not intrinsic" not in origin.lower():
        origin = f"{origin} ({USER_CALIBRATION_NOTICE})"
    return origin


def calibrate_cgs_preset(raw: dict[str, Any], *, source_name: str = "athena_units.json") -> dict[str, Any]:
    """Validate a CGS Athena++ calibration preset and derive exact yt/HaloSight CGS scalings."""
    if not isinstance(raw, dict):
        raise ValueError(f"{source_name}: preset entry must be a JSON object")
    unknown = set(raw) - CGS_PRESET_ALLOWED_KEYS
    if unknown:
        raise ValueError(f"{source_name}: unknown keys {sorted(unknown)}")

    missing = [k for k in CGS_PRESET_REQUIRED_KEYS if k not in raw]
    if missing:
        raise ValueError(
            f"{source_name}: missing required CGS preset keys {', '.join(missing)}"
        )

    l_box_pc = _require_positive_finite(raw["L_box_pc"], "L_box_pc")
    code_box_length = (
        _require_positive_finite(raw["code_box_length"], "code_box_length")
        if "code_box_length" in raw
        else 1.0
    )
    rho_unit = _require_positive_finite(raw["rho_unit"], "rho_unit")
    vel_unit = _require_positive_finite(raw["vel_unit"], "vel_unit")
    mu = _require_positive_finite(raw["mu"], "mu")
    x_h = _require_xh(raw["X_H"])

    try:
        length_unit_cm = _require_positive_finite((l_box_pc / code_box_length) * PC_CM, "length_unit_cm")
        mass_unit_g = _require_positive_finite(rho_unit * (length_unit_cm ** 3), "mass_unit_g")
        time_unit_s = _require_positive_finite(length_unit_cm / vel_unit, "time_unit_s")
        _check_consistent_optional(raw, "length_unit_cm", length_unit_cm)
        _check_consistent_optional(raw, "mass_unit_g", mass_unit_g)
        _check_consistent_optional(raw, "time_unit_s", time_unit_s)

        press_unit_cgs = _require_positive_finite(rho_unit * (vel_unit ** 2), "press_unit_cgs")
        b_unit_gauss = _require_positive_finite(math.sqrt(4.0 * math.pi * press_unit_cgs), "b_unit_gauss")
        b_unit_ug = _require_positive_finite(GAUSS_TO_UG * b_unit_gauss, "b_unit_ug")
        nh_unit_cm3 = _require_positive_finite(rho_unit * x_h / PROTON_MASS_G, "nh_unit_cm3")
        temp_unit_k = _require_positive_finite(
            mu * PROTON_MASS_G * (vel_unit ** 2) / BOLTZMANN_K_ERG, "temp_unit_k"
        )
    except OverflowError as exc:
        raise ValueError(f"{source_name}: derived CGS scale overflow ({exc})") from None

    parameters: dict[str, Any] = {"mu": mu}
    if "gamma" in raw:
        parameters["gamma"] = _require_positive_finite(raw["gamma"], "gamma")
    if "iso_sound_speed" in raw:
        parameters["iso_sound_speed"] = _require_positive_finite(
            raw["iso_sound_speed"], "iso_sound_speed"
        )
    if "periodicity" in raw:
        parameters["periodicity"] = _validate_periodicity(raw["periodicity"])

    citations = _validate_citations(raw.get("citations"), source_name=source_name)
    calibration_origin = _normalize_calibration_origin(raw.get("calibration_origin"), source_name=source_name)

    units_override = {
        "length_unit": (length_unit_cm, "cm"),
        "mass_unit": (mass_unit_g, "g"),
        "time_unit": (time_unit_s, "s"),
    }
    for key, derived, cgs_unit, table in (
        ("length_unit", length_unit_cm, "cm", _LENGTH_TO_CM),
        ("mass_unit", mass_unit_g, "g", _MASS_TO_G),
        ("time_unit", time_unit_s, "s", _TIME_TO_S),
    ):
        if key in raw:
            pair = _parse_unit_pair(raw[key])
            cgs_val = _unit_pair_to_cgs(pair, key, cgs_unit, table)
            if not math.isclose(cgs_val, derived, rel_tol=1.0e-6, abs_tol=0.0):
                raise ValueError(
                    f"Athena++ {key}={pair!r} ({cgs_val!r} {cgs_unit}) is inconsistent with "
                    f"derived CGS scale {derived!r} {cgs_unit}"
                )
            units_override[key] = pair

    return {
        "label": raw.get("label"),
        "description": raw.get("description"),
        "calibration_origin": calibration_origin,
        "citations": citations or [],
        "source": source_name,
        "X_H": x_h,
        "units_override": units_override,
        "parameters": parameters,
        "cgs_scales": {
            "L_box_pc": l_box_pc,
            "code_box_length": code_box_length,
            "length_unit_cm": length_unit_cm,
            "mass_unit_g": mass_unit_g,
            "time_unit_s": time_unit_s,
            "rho_unit": rho_unit,
            "vel_unit": vel_unit,
            "press_unit_cgs": press_unit_cgs,
            "b_unit_gauss": b_unit_gauss,
            "b_unit_ug": b_unit_ug,
            "nh_unit_cm3": nh_unit_cm3,
            "temp_unit_k": temp_unit_k,
            "mu": mu,
            "X_H": x_h,
        },
    }


def _as_finite_float_array(values: Any, name: str, *, strictly_positive: bool = False) -> Any:
    if isinstance(values, (str, bytes)) or _is_bool(values):
        raise ValueError(f"{name} must be a numeric array, got {values!r}")
    raw = np.asarray(values)
    if raw.dtype == np.bool_ or np.iscomplexobj(raw):
        raise ValueError(f"{name} must contain real numeric values")
    if raw.dtype == np.object_ and any(_is_bool(item) for item in raw.flat):
        raise ValueError(f"{name} must contain real numeric values")
    try:
        arr = np.asarray(raw, dtype=np.float64)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must contain numeric values") from None
    if not np.all(np.isfinite(arr)):
        raise ValueError(f"{name} must contain only finite values")
    if strictly_positive and np.any(arr <= 0.0):
        raise ValueError(f"{name} must be strictly positive")
    return arr


def _require_scale(scales: dict[str, Any], key: str) -> float:
    if key not in scales:
        raise ValueError(f"calibration['cgs_scales'] missing required key {key!r}")
    return _require_positive_finite(scales[key], f"cgs_scales.{key}")


def calibrate_code_arrays(
    calibration: dict[str, Any],
    *,
    rho_code: Any,
    press_code: Any = None,
    vel_code: Any = None,
    b_code: Any = None,
) -> dict[str, Any]:
    """Convert dimensionless Athena++ arrays into physical CGS / HaloSight arrays."""
    if np is None:  # pragma: no cover
        raise RuntimeError("numpy is required for array calibration")

    if not isinstance(calibration, dict) or not isinstance(calibration.get("cgs_scales"), dict):
        raise ValueError("calibration must be a dict containing a 'cgs_scales' dict")
    scales = calibration["cgs_scales"]
    rho_unit = _require_scale(scales, "rho_unit")
    if "X_H" not in scales:
        raise ValueError("calibration['cgs_scales'] missing required key 'X_H'")
    x_h = _require_xh(scales["X_H"])

    rho = _as_finite_float_array(rho_code, "rho_code", strictly_positive=True)
    with np.errstate(over="ignore"):
        rho_cgs = rho * rho_unit
        nh_cm3 = rho_cgs * x_h / PROTON_MASS_G
    if not (np.all(np.isfinite(rho_cgs)) and np.all(np.isfinite(nh_cm3))):
        raise ValueError("rho_code overflows physical CGS calibration")
    out: dict[str, Any] = {
        "rho_cgs": rho_cgs,
        "nh_cm3": nh_cm3,
    }

    if press_code is not None:
        press_unit_cgs = _require_scale(scales, "press_unit_cgs")
        temp_unit_k = _require_scale(scales, "temp_unit_k")
        press = _as_finite_float_array(press_code, "press_code", strictly_positive=True)
        if press.shape != rho.shape:
            raise ValueError(f"press_code shape {press.shape} does not match rho_code shape {rho.shape}")
        with np.errstate(over="ignore"):
            press_cgs = press * press_unit_cgs
            temp_k = (press / rho) * temp_unit_k
        if not (np.all(np.isfinite(press_cgs)) and np.all(np.isfinite(temp_k))):
            raise ValueError("press_code overflows physical CGS calibration")
        out["press_cgs"] = press_cgs
        out["temp_k"] = temp_k

    if vel_code is not None:
        vel_unit = _require_scale(scales, "vel_unit")
        vel = _as_finite_float_array(vel_code, "vel_code")
        with np.errstate(over="ignore"):
            vel_cms = vel * vel_unit
            vel_kms = vel * (vel_unit / KM_CM)
        if not (np.all(np.isfinite(vel_cms)) and np.all(np.isfinite(vel_kms))):
            raise ValueError("vel_code overflows physical CGS calibration")
        out["vel_cms"] = vel_cms
        out["vel_kms"] = vel_kms

    if b_code is not None:
        b_unit_gauss = _require_scale(scales, "b_unit_gauss")
        b_unit_ug = _require_scale(scales, "b_unit_ug")
        bf = _as_finite_float_array(b_code, "b_code")
        with np.errstate(over="ignore"):
            b_gauss = bf * b_unit_gauss
            b_ug = bf * b_unit_ug
        if not (np.all(np.isfinite(b_gauss)) and np.all(np.isfinite(b_ug))):
            raise ValueError("b_code overflows physical CGS calibration")
        out["b_gauss"] = b_gauss
        out["b_ug"] = b_ug

    return out


def _read_confined_json(
    path: str | Path, *, allowed_root: Optional[str | Path] = None, label: str = "athena_units.json"
) -> tuple[Path, dict[str, Any]]:
    if allowed_root is not None:
        resolved = ensure_confined_path(path, allowed_root, must_exist=True, label=label)
    else:
        resolved = ensure_no_escaping_symlink(path, label=label)
        if not resolved.exists():
            raise FileNotFoundError(f"{label} not found: {resolved}")
        if not resolved.is_file():
            raise ValueError(f"{label} must be a regular file: {resolved}")
    try:
        raw_text = resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"{resolved.name}: invalid UTF-8 ({exc})") from None
    return resolved, _load_strict_json(raw_text, source_name=resolved.name)


def load_athena_presets_catalog(
    path: str | Path = DEFAULT_PRESETS_PATH,
    *,
    allowed_root: Optional[str | Path] = None,
) -> dict[str, Any]:
    """Load and validate a literature-cited Athena++ CGS preset catalog (`data/athena_units.json`)."""
    effective_root = allowed_root
    if effective_root is None and Path(path) == DEFAULT_PRESETS_PATH:
        effective_root = DEFAULT_PRESETS_PATH.parent
    resolved, data = _read_confined_json(path, allowed_root=effective_root, label="athena_units preset catalog")

    constants_raw = data.get("physical_constants_cgs")
    if constants_raw is not None:
        if not isinstance(constants_raw, dict):
            raise ValueError(f"{resolved.name}: physical_constants_cgs must be a JSON object")
        for key, expected in (
            ("proton_mass_g", PROTON_MASS_G),
            ("boltzmann_k_erg_k", BOLTZMANN_K_ERG),
            ("pc_cm", PC_CM),
            ("msun_g", MSUN_G),
        ):
            if key in constants_raw:
                actual = _require_positive_finite(constants_raw[key], f"physical_constants_cgs.{key}")
                if not math.isclose(actual, expected, rel_tol=1.0e-12, abs_tol=0.0):
                    raise ValueError(
                        f"{resolved.name}: physical_constants_cgs.{key}={actual!r} mismatches {expected!r}"
                    )

    raw_warning = data.get("provenance_warning")
    if raw_warning is not None and not isinstance(raw_warning, str):
        raise ValueError(
            f"{resolved.name}: provenance_warning must be a string, got {type(raw_warning).__name__}"
        )

    presets_raw = data.get("presets")
    if not isinstance(presets_raw, dict) or not presets_raw:
        raise ValueError(f"{resolved.name}: expected non-empty 'presets' mapping")

    calibrated_presets = {}
    for name, entry in presets_raw.items():
        if not isinstance(name, str) or not name.strip():
            raise ValueError(f"{resolved.name}: preset name must be a non-empty string, got {name!r}")
        calibrated_presets[name] = calibrate_cgs_preset(entry, source_name=f"{resolved.name}:{name}")
    return {
        "schema": data.get("schema"),
        "provenance_warning": (raw_warning or "").strip() or USER_CALIBRATION_NOTICE,
        "path": str(resolved),
        "presets": calibrated_presets,
    }


def load_athena_preset(
    name: str,
    path: str | Path = DEFAULT_PRESETS_PATH,
    *,
    allowed_root: Optional[str | Path] = None,
) -> dict[str, Any]:
    """Load and calibrate a single named preset from an Athena++ preset catalog."""
    catalog = load_athena_presets_catalog(path, allowed_root=allowed_root)
    if name not in catalog["presets"]:
        available = ", ".join(sorted(catalog["presets"]))
        raise ValueError(f"Unknown Athena++ preset {name!r}; available presets: {available}")
    return catalog["presets"][name]


def load_athena_units_file(
    path: str | Path,
    *,
    preset: Optional[str] = None,
    allowed_root: Optional[str | Path] = None,
) -> dict[str, Any]:
    """Load either a sidecar `athena_units.json` or a CGS preset file/catalog with path confinement."""
    resolved, user = _read_confined_json(path, allowed_root=allowed_root, label="athena_units.json")

    if "presets" in user:
        if not isinstance(preset, str) or not preset.strip():
            available = ", ".join(sorted(user["presets"])) if isinstance(user["presets"], dict) else ""
            raise ValueError(
                f"{resolved.name} is a preset catalog; specify --athena-preset NAME "
                f"(available: {available})"
            )
        return load_athena_preset(preset, resolved, allowed_root=allowed_root)

    if preset is not None:
        raise ValueError(
            f"{resolved.name}: cannot combine preset={preset!r} with a non-catalog units sidecar"
        )

    if "preset" in user:
        if any(k in user for k in CGS_SCALE_DEFINING_KEYS):
            raise ValueError(
                f"{resolved.name}: 'preset' reference cannot be combined with explicit unit/scale keys"
            )
        raw_preset = user["preset"]
        if not isinstance(raw_preset, str) or not raw_preset.strip():
            raise ValueError(f"{resolved.name}: 'preset' must be a non-empty string")
        preset_name = raw_preset.strip()
        unknown = set(user) - {"preset", *ATHENA_OPTIONAL_PHYSICS_KEYS, "calibration_origin"}
        if unknown:
            raise ValueError(f"{resolved.name}: unknown keys {sorted(unknown)}")
        base = load_athena_preset(preset_name)
        base_scales = base["cgs_scales"]
        base_params = base["parameters"]
        merged_raw: dict[str, Any] = {
            "L_box_pc": base_scales["L_box_pc"],
            "code_box_length": base_scales["code_box_length"],
            "rho_unit": base_scales["rho_unit"],
            "vel_unit": base_scales["vel_unit"],
            "mu": user["mu"] if "mu" in user else base_scales["mu"],
            "X_H": user["X_H"] if "X_H" in user else base_scales["X_H"],
            "label": base.get("label"),
            "description": base.get("description"),
            "citations": base.get("citations", []),
            "calibration_origin": (
                user["calibration_origin"]
                if "calibration_origin" in user
                else base.get("calibration_origin")
            ),
        }
        for key in ("gamma", "iso_sound_speed", "periodicity"):
            if key in user:
                merged_raw[key] = user[key]
            elif key in base_params:
                merged_raw[key] = base_params[key]
        return calibrate_cgs_preset(merged_raw, source_name=f"{resolved.name} (preset:{preset_name})")

    if any(
        k in user
        for k in (
            "L_box_pc",
            "code_box_length",
            "length_unit_cm",
            "mass_unit_g",
            "time_unit_s",
            "rho_unit",
            "vel_unit",
        )
    ):
        return calibrate_cgs_preset(user, source_name=resolved.name)

    unknown = set(user) - TRADITIONAL_SIDECAR_ALLOWED_KEYS
    if unknown:
        raise ValueError(f"{resolved.name}: unknown keys {sorted(unknown)}")

    missing = [k for k in ATHENA_UNIT_KEYS if k not in user]
    if missing:
        raise ValueError(
            f"{resolved.name}: missing {', '.join(missing)} (or CGS preset keys L_box_pc, rho_unit, vel_unit, mu, X_H)"
        )

    units_override = {k: _parse_unit_pair(user[k]) for k in ATHENA_UNIT_KEYS}
    parameters: dict[str, Any] = {}
    for key in ("mu", "gamma", "iso_sound_speed"):
        if key in user:
            parameters[key] = _require_positive_finite(user[key], key)
    if "periodicity" in user:
        parameters["periodicity"] = _validate_periodicity(user["periodicity"])
    x_h = _require_xh(user["X_H"]) if "X_H" in user else None
    citations = _validate_citations(user.get("citations"), source_name=resolved.name)
    calibration_origin = _normalize_calibration_origin(user.get("calibration_origin"), source_name=resolved.name)

    return {
        "units_override": units_override,
        "parameters": parameters,
        "X_H": x_h,
        "calibration_origin": calibration_origin,
        "citations": citations,
        "source": resolved.name,
    }


def preset_to_sidecar_dict(calibrated: dict[str, Any]) -> dict[str, Any]:
    """Serialize a calibrated preset into an `athena_units.json` sidecar compatible with HaloSight."""
    if (
        not isinstance(calibrated, dict)
        or not isinstance(calibrated.get("cgs_scales"), dict)
        or not isinstance(calibrated.get("parameters"), dict)
    ):
        raise ValueError("calibrated preset must be a dict with 'cgs_scales' and 'parameters' dicts")
    scales = calibrated["cgs_scales"]
    params = calibrated["parameters"]
    for key in ("L_box_pc", "code_box_length", "rho_unit", "vel_unit", "length_unit_cm", "mass_unit_g", "time_unit_s"):
        if key not in scales:
            raise ValueError(f"calibrated preset missing cgs_scales.{key}")
    if "X_H" not in scales:
        raise ValueError("calibrated preset missing cgs_scales.X_H")
    if "mu" not in params:
        raise ValueError("calibrated preset missing parameters.mu")
    if "calibration_origin" not in calibrated:
        raise ValueError("calibrated preset missing calibration_origin")
    out: dict[str, Any] = {
        "calibration_origin": calibrated["calibration_origin"],
        "L_box_pc": scales["L_box_pc"],
        "code_box_length": scales["code_box_length"],
        "rho_unit": scales["rho_unit"],
        "vel_unit": scales["vel_unit"],
        "length_unit": [scales["length_unit_cm"], "cm"],
        "mass_unit": [scales["mass_unit_g"], "g"],
        "time_unit": [scales["time_unit_s"], "s"],
        "mu": params["mu"],
        "X_H": scales["X_H"],
    }
    if "gamma" in params:
        out["gamma"] = params["gamma"]
    if "iso_sound_speed" in params:
        out["iso_sound_speed"] = params["iso_sound_speed"]
    if "periodicity" in params:
        out["periodicity"] = list(params["periodicity"])
    if calibrated.get("citations"):
        out["citations"] = calibrated["citations"]
    return out


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--presets-file",
        type=str,
        default=str(DEFAULT_PRESETS_PATH),
        help="Path to Athena++ preset catalog JSON (default: data/athena_units.json)",
    )
    parser.add_argument(
        "--allowed-dir",
        type=str,
        default=None,
        help="Optional confinement directory for --presets-file and --emit-sidecar",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="List available literature-cited Athena++ calibration presets",
    )
    parser.add_argument(
        "--preset",
        type=str,
        default=None,
        help="Preset name to inspect or emit as an athena_units.json sidecar",
    )
    parser.add_argument(
        "--emit-sidecar",
        type=str,
        default=None,
        metavar="OUT_JSON",
        help="Write a HaloSight-compatible athena_units.json sidecar file for --preset",
    )
    args = parser.parse_args(argv)

    try:
        catalog = load_athena_presets_catalog(args.presets_file, allowed_root=args.allowed_dir)
        if args.list or (args.preset is None and args.emit_sidecar is None):
            summary = {
                "schema": catalog["schema"],
                "provenance_warning": catalog["provenance_warning"],
                "presets": {
                    k: {
                        "label": v["label"],
                        "L_box_pc": v["cgs_scales"]["L_box_pc"],
                        "rho_unit": v["cgs_scales"]["rho_unit"],
                        "vel_unit": v["cgs_scales"]["vel_unit"],
                        "mu": v["cgs_scales"]["mu"],
                        "X_H": v["cgs_scales"]["X_H"],
                        "citations": [c.get("short") or c.get("doi") for c in v["citations"]],
                    }
                    for k, v in catalog["presets"].items()
                },
            }
            sys.stdout.write(json.dumps(summary, indent=2, allow_nan=False) + "\n")
            return 0

        if args.preset is None:
            raise ValueError("--emit-sidecar requires --preset NAME")
        if args.preset not in catalog["presets"]:
            available = ", ".join(sorted(catalog["presets"]))
            raise ValueError(f"Unknown Athena++ preset {args.preset!r}; available presets: {available}")
        sidecar = preset_to_sidecar_dict(catalog["presets"][args.preset])
        if args.emit_sidecar is not None:
            if args.allowed_dir is not None:
                out_path = ensure_confined_path(
                    args.emit_sidecar, args.allowed_dir, must_exist=False, label="--emit-sidecar"
                )
            else:
                out_path = ensure_no_escaping_symlink(args.emit_sidecar, label="--emit-sidecar")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(sidecar, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        else:
            sys.stdout.write(json.dumps(sidecar, indent=2, allow_nan=False) + "\n")
        return 0
    except Exception as exc:
        sys.stderr.write(f"ERROR: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
