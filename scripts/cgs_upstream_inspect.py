#!/usr/bin/env python3
"""HaloSight Phase A2: Allowlisted Upstream Package Introspector & Safe Runner.

Provides two CLI modes (argv-only, zero shell interpolation):
  1. ``--mode inspect`` (default):
     Introspects an allowlisted upstream astronomy Python package (and optional
     dotted symbol) using ``inspect.signature`` and ``inspect.getdoc`` so GUI
     forms auto-adapt whenever upstream packages are installed or upgraded.
  2. ``--mode run``:
     Executes an allowlisted upstream package callable with validated JSON
     kwargs, optional local dataset path, and bounded JSON artifact output in
     ``--output-dir``.

Security:
  - Strict top-level package allowlist matching HaloSight's 46 upstream
    astrophysics toolkits.
  - Rejects non-identifier module/symbol paths and any dunder (``__...__``)
    attribute traversal.
  - Never executes arbitrary code strings (no ``eval``/``exec``/``shell=True``).
"""

from __future__ import annotations

import argparse
import contextlib
import importlib
import importlib.metadata
import importlib.util
import inspect
import json
import math
import os
import re
import sys
import traceback
from pathlib import Path
from typing import Any

# Canonical mapping of allowlisted upstream top-level Python module names
# to their HaloSight toolkit ID (covering all 46 upstream toolkits).
UPSTREAM_MODULE_TO_TOOLKIT: dict[str, str] = {
    # 1. cloudy
    "pyCloudy": "cloudy",
    "pycloudy": "cloudy",
    # 2. rebound
    "rebound": "rebound",
    # 3. colossus
    "colossus": "colossus",
    # 4. pynbody-tangos
    "pynbody": "pynbody-tangos",
    "tangos": "pynbody-tangos",
    # 5. rockstar (Consistent-Trees / ROCKSTAR Python analysis via ytree)
    "ytree": "rockstar",
    # 6. bagpipes
    "bagpipes": "bagpipes",
    # 7. pyneb
    "pyneb": "pyneb",
    # 8. ppxf
    "ppxf": "ppxf",
    # 9. athena
    "athena_read": "athena",
    "pyPLUTO": "athena",
    # 10. prospector
    "prospect": "prospector",
    "prospector": "prospector",
    "fsps": "prospector",
    "sedpy": "prospector",
    # 11. radex
    "despotic": "radex",
    "spectralradex": "radex",
    "pyradex": "radex",
    "pythonradex": "radex",
    # 12. phoebe
    "phoebe": "phoebe",
    # 13. skirt
    "pts": "skirt",
    "radmc3dPy": "skirt",
    # 14. vpfit
    "vpfit": "vpfit",
    "astrocook": "vpfit",
    # 15. galfit
    "statmorph": "galfit",
    "galfit": "galfit",
    # 16. trident-yt
    "trident": "trident-yt",
    "yt": "trident-yt",
    "salsa": "trident-yt",
    # 17. swift
    "swiftsimio": "swift",
    "velociraptor": "swift",
    # 18. mesa
    "mesa_reader": "mesa",
    "py_mesa_reader": "mesa",
    # 19. halotools
    "halotools": "halotools",
    "halomod": "halotools",
    "hmf": "halotools",
    # 20. halox
    "halox": "halox",
    # 21. dsps
    "dsps": "dsps",
    "diffstar": "dsps",
    # 22. powderday
    "powderday": "powderday",
    "firefly": "powderday",
    # 23. grizli
    "grizli": "grizli",
    # 24. galpy-gala
    "galpy": "galpy-gala",
    "gala": "galpy-gala",
    # 25. rbcodes
    "rbcodes": "rbcodes",
    # 26. galax
    "galax": "galax",
    "unxt": "galax",
    # 27. pianistpy
    "pianistpy": "pianistpy",
    # 28. agama
    "agama": "agama",
    # 29. gizmo-fire
    "gizmo_analysis": "gizmo-fire",
    "halo_analysis": "gizmo-fire",
    "fire_studio": "gizmo-fire",
    "firestudio": "gizmo-fire",
    # 30. msaexp
    "msaexp": "msaexp",
    # 31. linetools
    "linetools": "linetools",
    # 32. smart
    "smart": "smart",
    # 33. galapy
    "galapy": "galapy",
    # 34. voigtfit
    "VoigtFit": "voigtfit",
    "voigtfit": "voigtfit",
    # 35. rascas
    "rascas": "rascas",
    "colt": "rascas",
    # 36. thor
    "thor": "thor",
    # 37. pyigm
    "pyigm": "pyigm",
    # 38. eazy-sextractor
    "eazy": "eazy-sextractor",
    "sep": "eazy-sextractor",
    "photutils": "eazy-sextractor",
    # 39. cigale
    "pcigale": "cigale",
    # 40. enzo-grackle
    "gracklepy": "enzo-grackle",
    "pygrackle": "enzo-grackle",
    # 41. ramses
    "pymses": "ramses",
    "osyris": "ramses",
    # 42. camb-class
    "camb": "camb-class",
    "classy": "camb-class",
    # 43. lenstronomy
    "lenstronomy": "lenstronomy",
    # 44. arepo-sublink
    "illustris_python": "arepo-sublink",
    "temet": "arepo-sublink",
    # 45. xspec
    "xspec": "xspec",
    "sherpa": "xspec",
    # 46. emcee-dynesty
    "emcee": "emcee-dynesty",
    "dynesty": "emcee-dynesty",
}

ALLOWED_UPSTREAM_MODULES: frozenset[str] = frozenset(UPSTREAM_MODULE_TO_TOOLKIT.keys())

_IDENT_RE = re.compile(r"\A[A-Za-z_][A-Za-z0-9_]*\Z")
_TILDE_USER_RE = re.compile(r"\A~[A-Za-z0-9._-]+/")
_SECRET_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}"), r"\1 [REDACTED]"),
    (re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b"), "[REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"), "[REDACTED]"),
    (re.compile(r"(://)[^\s/@:]+:[^\s/@]+@"), r"\1[REDACTED]@"),
    (
        re.compile(
            r"(?i)\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)"
            r"(\s*[=:]\s*)(?:'[^'\r\n]*'?|\"[^\"\r\n]*\"?|[^\s'\",&;]+)"
        ),
        r"\1\2[REDACTED]",
    ),
)
MAX_IDENTIFIER_LEN = 128
MAX_DOCSTRING_CHARS = 8192
MAX_SYMBOLS_CAP = 500
MAX_RESULT_JSON_BYTES = 1024 * 1024  # 1 MiB


def _redact_secrets(text: str) -> str:
    """Redact common bearer tokens, API keys, and credential pairs from diagnostic output."""
    if not text:
        return text
    redacted = text
    for pattern, repl in _SECRET_PATTERNS:
        redacted = pattern.sub(repl, redacted)
    return redacted


def _safe_repr(obj: Any, limit: int) -> str:
    try:
        return repr(obj)[:limit]
    except Exception:
        return f"<unrepresentable {type(obj).__name__}>"


def _safe_find_spec(root_pkg: str) -> Any:
    try:
        return importlib.util.find_spec(root_pkg)
    except (ImportError, ValueError):
        return None


class ValidationError(ValueError):
    """Raised when module, symbol, or argument validation fails."""

    def __init__(self, message: str, code: str = "validation_error") -> None:
        super().__init__(message)
        self.code = code


def _validate_dotted_path(raw: str, label: str) -> list[str]:
    if not isinstance(raw, str):
        raise ValidationError(f"{label} must be a string")
    text = raw.strip()
    if not text or len(text) > MAX_IDENTIFIER_LEN:
        raise ValidationError(f"{label} must be 1..={MAX_IDENTIFIER_LEN} characters")
    parts = text.split(".")
    for seg in parts:
        if not seg or not _IDENT_RE.match(seg):
            raise ValidationError(
                f"Invalid {label} segment {seg!r}: must be a valid Python identifier"
            )
        if seg.startswith("__") or seg.endswith("__"):
            raise ValidationError(
                f"Dunder segment {seg!r} is not permitted in {label}"
            )
    return parts


def validate_module_name(module: str) -> tuple[str, str, str]:
    """Validate module path and enforce strict top-level allowlist.

    Returns ``(normalized_module, root_package, toolkit_id)``.
    """
    parts = _validate_dotted_path(module, "module")
    root = parts[0]
    if root not in ALLOWED_UPSTREAM_MODULES:
        raise ValidationError(
            f"Module {root!r} is not in the HaloSight upstream package allowlist",
            code="disallowed_module",
        )
    return ".".join(parts), root, UPSTREAM_MODULE_TO_TOOLKIT[root]


def validate_symbol_name(symbol: str) -> list[str]:
    """Validate a dotted symbol/method path (rejecting dunder traversal)."""
    return _validate_dotted_path(symbol, "symbol")


def _truncate_doc(doc: str | None) -> str | None:
    if not isinstance(doc, str) or not doc:
        return None
    if len(doc) <= MAX_DOCSTRING_CHARS:
        return doc
    return doc[:MAX_DOCSTRING_CHARS] + "\n... [truncated]"


def _safe_default_json(value: Any) -> Any:
    """Convert a Python default value into a JSON-safe scalar/list/dict if possible."""
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (list, tuple)) and len(value) <= 32:
        items = []
        for item in value:
            if item is None or isinstance(item, (bool, int, str)):
                items.append(item)
            elif isinstance(item, float):
                items.append(item if math.isfinite(item) else None)
            else:
                return None
        return items
    return None


def _infer_input_type(param: inspect.Parameter) -> str:
    """Infer a GUI form input type from parameter annotation and/or default value."""
    ann = param.annotation
    default = param.default

    if isinstance(default, bool):
        return "boolean"
    if isinstance(default, int) and not isinstance(default, bool):
        return "integer"
    if isinstance(default, float):
        return "number"
    if isinstance(default, (list, tuple)):
        return "array"
    if isinstance(default, dict):
        return "object"

    if ann is not inspect.Parameter.empty:
        ann_str = (
            ann.__name__ if isinstance(ann, type) else str(ann)
        ).lower()
        if "bool" in ann_str:
            return "boolean"
        if "int" in ann_str and "float" not in ann_str:
            return "integer"
        if "float" in ann_str or "number" in ann_str:
            return "number"
        if any(tok in ann_str for tok in ("list", "tuple", "sequence", "ndarray")):
            return "array"
        if "dict" in ann_str or "mapping" in ann_str:
            return "object"

    return "string"


def _format_annotation(ann: Any) -> str | None:
    if ann is inspect.Parameter.empty:
        return None
    if isinstance(ann, type):
        return ann.__name__
    text = str(ann)
    return text[:256]


def _serialize_signature(obj: Any) -> dict[str, Any] | None:
    try:
        sig = inspect.signature(obj)
    except (TypeError, ValueError, AttributeError, RuntimeError):
        return None

    params: list[dict[str, Any]] = []
    for name, param in sig.parameters.items():
        has_default = param.default is not inspect.Parameter.empty
        required = (
            not has_default
            and param.kind
            not in (
                inspect.Parameter.VAR_POSITIONAL,
                inspect.Parameter.VAR_KEYWORD,
            )
        )
        default_repr = None
        default_json = None
        if has_default:
            try:
                default_repr = repr(param.default)[:256]
            except Exception:
                default_repr = "<unrepresentable>"
            default_json = _safe_default_json(param.default)

        params.append(
            {
                "name": name,
                "kind": param.kind.name,
                "required": required,
                "default": default_repr,
                "default_json": default_json,
                "annotation": _format_annotation(param.annotation),
                "input_type": _infer_input_type(param),
            }
        )

    return {
        "text": str(sig)[:1024],
        "return_annotation": _format_annotation(sig.return_annotation),
        "parameters": params,
    }


def _classify_object(obj: Any) -> str:
    if inspect.ismodule(obj):
        return "module"
    if inspect.isclass(obj):
        return "class"
    if inspect.ismethod(obj):
        return "method"
    if inspect.isfunction(obj):
        return "function"
    if inspect.isbuiltin(obj) or inspect.isroutine(obj):
        return "builtin"
    if callable(obj):
        return "callable"
    return "attribute"


def _resolve_version(root_pkg: str, root_mod: Any | None = None) -> str | None:
    for dist_name in (root_pkg, root_pkg.replace("_", "-"), root_pkg.lower()):
        try:
            ver = importlib.metadata.version(dist_name)
            if isinstance(ver, str) and ver.strip():
                return ver.strip()
        except importlib.metadata.PackageNotFoundError:
            continue
        except Exception:
            continue
    if root_mod is not None:
        ver = getattr(root_mod, "__version__", None)
        if isinstance(ver, str) and ver.strip():
            return ver.strip()
    return None


def _resolve_symbol(module_obj: Any, symbol_parts: list[str]) -> Any:
    current = module_obj
    for part in symbol_parts:
        if not hasattr(current, part):
            raise ValidationError(
                f"Symbol segment {part!r} not found on {getattr(current, '__name__', type(current).__name__)}",
                code="symbol_not_found",
            )
        current = getattr(current, part)
    return current


def _collect_public_symbols(target: Any, max_symbols: int) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    try:
        names = sorted(dir(target))
    except Exception:
        return entries

    for name in names:
        if name.startswith("_"):
            continue
        if len(entries) >= max_symbols:
            break
        try:
            obj = getattr(target, name)
        except Exception:
            continue
        kind = _classify_object(obj)
        if kind not in ("function", "class", "method", "builtin", "callable"):
            continue
        sig_text = None
        try:
            sig_text = str(inspect.signature(obj))[:256]
        except (TypeError, ValueError, AttributeError, RuntimeError):
            sig_text = None
        try:
            doc = inspect.getdoc(obj) or ""
        except Exception:
            doc = ""
        lines = doc.splitlines() if isinstance(doc, str) else []
        summary = lines[0][:240] if lines else ""
        entries.append(
            {
                "name": name,
                "kind": kind,
                "signature": sig_text,
                "summary": summary,
            }
        )
    return entries


def inspect_upstream(
    module: str,
    symbol: str | None = None,
    max_symbols: int = 200,
) -> dict[str, Any]:
    """Introspect an allowlisted upstream package (and optional symbol)."""
    norm_module, root_pkg, toolkit_id = validate_module_name(module)
    symbol_parts = validate_symbol_name(symbol) if symbol else None
    if isinstance(max_symbols, bool) or not isinstance(max_symbols, int):
        raise ValidationError("max_symbols must be an integer")
    max_symbols = max(1, min(max_symbols, MAX_SYMBOLS_CAP))

    spec = _safe_find_spec(root_pkg)
    if spec is None:
        return {
            "ok": True,
            "installed": False,
            "module": norm_module,
            "root_package": root_pkg,
            "toolkit_id": toolkit_id,
            "symbol": ".".join(symbol_parts) if symbol_parts else None,
            "version": None,
            "kind": None,
            "signature": None,
            "docstring": None,
            "symbols": [],
            "message": f"Package '{root_pkg}' is not installed in the active Python environment",
        }

    root_mod = importlib.import_module(root_pkg)
    target_mod = (
        root_mod
        if norm_module == root_pkg
        else importlib.import_module(norm_module)
    )
    version = _resolve_version(root_pkg, root_mod)

    if symbol_parts:
        target = _resolve_symbol(target_mod, symbol_parts)
        kind = _classify_object(target)
        signature = _serialize_signature(target)
        docstring = _truncate_doc(inspect.getdoc(target))
        methods = (
            _collect_public_symbols(target, max_symbols)
            if inspect.isclass(target)
            else []
        )
        return {
            "ok": True,
            "installed": True,
            "module": norm_module,
            "root_package": root_pkg,
            "toolkit_id": toolkit_id,
            "symbol": ".".join(symbol_parts),
            "version": version,
            "kind": kind,
            "qualname": getattr(target, "__qualname__", ".".join(symbol_parts)),
            "signature": signature,
            "docstring": docstring,
            "symbols": methods,
        }

    return {
        "ok": True,
        "installed": True,
        "module": norm_module,
        "root_package": root_pkg,
        "toolkit_id": toolkit_id,
        "symbol": None,
        "version": version,
        "kind": "module",
        "qualname": norm_module,
        "signature": None,
        "docstring": _truncate_doc(inspect.getdoc(target_mod)),
        "symbols": _collect_public_symbols(target_mod, max_symbols),
    }


def _to_json_safe(obj: Any, depth: int = 0) -> Any:
    if depth > 6:
        return _safe_repr(obj, 512)
    if obj is None or isinstance(obj, (bool, int, str)):
        return obj
    if isinstance(obj, float):
        return obj if (obj == obj and obj not in (float("inf"), float("-inf"))) else None
    if isinstance(obj, Path):
        return str(obj)
    if isinstance(obj, (list, tuple)):
        return [_to_json_safe(x, depth + 1) for x in obj[:256]]
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for idx, (k, v) in enumerate(obj.items()):
            if idx >= 256:
                break
            out[str(k)] = _to_json_safe(v, depth + 1)
        return out
    # Handle numpy scalars / small arrays without importing numpy eagerly
    tolist = getattr(obj, "tolist", None)
    if callable(tolist):
        try:
            size = getattr(obj, "size", None)
            if size is None or (isinstance(size, int) and not isinstance(size, bool) and size <= 1024):
                return _to_json_safe(tolist(), depth + 1)
            shape = getattr(obj, "shape", None)
            dtype = getattr(obj, "dtype", None)
            return {
                "type": type(obj).__name__,
                "shape": list(shape) if shape is not None else None,
                "dtype": str(dtype) if dtype is not None else None,
                "size": size,
            }
        except Exception:
            pass
    return _safe_repr(obj, 1024)


_OUTPUT_PATH_KEYS: frozenset[str] = frozenset(
    {
        "output",
        "output_path",
        "output_file",
        "output_dir",
        "output_filename",
        "output_prefix",
        "out_path",
        "out_file",
        "out_dir",
        "outfile",
        "outdir",
        "save_path",
        "save_file",
        "save_to",
        "savefile",
        "dest",
        "destination",
        "dest_path",
        "export_path",
        "write_path",
        "target_path",
        "log_file",
        "logfile",
        "archive_file",
        "cache_dir",
        "working_dir",
        "workdir",
        "cwd",
        "prefix",
    }
)
_OUTPUT_PATH_SUFFIXES: tuple[str, ...] = (
    "_out",
    "_outfile",
    "_outdir",
    "_output",
    "_output_path",
    "_output_dir",
    "_output_file",
    "_save_path",
    "_dest",
    "_destination",
)
_INPUT_PATH_KEYS: frozenset[str] = frozenset(
    {
        "path",
        "file",
        "filename",
        "filepath",
        "file_path",
        "fn",
        "fname",
        "input",
        "input_path",
        "input_file",
        "input_dir",
        "infile",
        "indir",
        "dataset",
        "dataset_path",
        "data_path",
        "data_dir",
        "data_file",
        "dir",
        "directory",
        "folder",
        "snapshot",
        "snapshot_path",
        "snap",
        "catalog",
        "catalog_path",
        "table",
        "table_path",
        "spectrum",
        "spectrum_path",
        "model_path",
        "config",
        "config_path",
        "param_file",
        "parameter_file",
        "hdf5",
        "fits",
        "fits_file",
        "h5_file",
        "ray_file",
        "lightray_file",
        "cube_path",
        "map_path",
        "mask_path",
        "weights_path",
        "src",
        "source_path",
    }
)
_INPUT_PATH_SUFFIXES: tuple[str, ...] = (
    "_path",
    "_file",
    "_filename",
    "_filepath",
    "_dir",
    "_directory",
    "_folder",
    "_hdf5",
    "_fits",
    "_h5",
    "_csv",
    "_txt",
    "_dat",
)


def _is_output_path_key(key: str) -> bool:
    low = key.lower()
    return low in _OUTPUT_PATH_KEYS or low.endswith(_OUTPUT_PATH_SUFFIXES)


def _is_input_path_key(key: str) -> bool:
    low = key.lower()
    return low in _INPUT_PATH_KEYS or low.endswith(_INPUT_PATH_SUFFIXES)


def _parse_allowed_roots(allowed_roots: list[Path] | None = None) -> list[Path]:
    if allowed_roots is not None:
        return [p.resolve() for p in allowed_roots]
    raw = os.environ.get("CGS_ALLOWED_ROOTS", "").strip()
    if not raw:
        return []
    entries = [entry.strip() for entry in raw.split(os.pathsep) if entry.strip()]
    if not entries:
        raise ValidationError(
            "CGS_ALLOWED_ROOTS is set but contains no valid root paths",
            code="path_not_confined",
        )
    roots: list[Path] = []
    for entry in entries:
        try:
            roots.append(Path(entry).resolve())
        except (OSError, RuntimeError):
            continue
    if not roots:
        raise ValidationError(
            "CGS_ALLOWED_ROOTS is set but no allowed root paths could be resolved",
            code="path_not_confined",
        )
    return roots


def _is_within_roots(target: Path, roots: list[Path]) -> bool:
    for root in roots:
        try:
            target.relative_to(root)
            return True
        except ValueError:
            continue
    return False


def _confine_kwarg_value(
    key: str | None,
    val: Any,
    allowed_roots: list[Path],
    output_dir: Path | None,
    depth: int = 0,
) -> Any:
    if depth > 12:
        raise ValidationError("kwargs nesting depth exceeds maximum allowed limit")
    if isinstance(val, dict):
        return {
            k: _confine_kwarg_value(str(k), v, allowed_roots, output_dir, depth + 1)
            for k, v in val.items()
        }
    if isinstance(val, list):
        return [
            _confine_kwarg_value(key, item, allowed_roots, output_dir, depth + 1)
            for item in val
        ]
    if isinstance(val, tuple):
        return tuple(
            _confine_kwarg_value(key, item, allowed_roots, output_dir, depth + 1)
            for item in val
        )
    if isinstance(val, str):
        trimmed = val.strip()
        if "\x00" in trimmed:
            raise ValidationError("kwargs string contains NUL byte")
        norm_parts = Path(trimmed.replace("\\", "/")).parts
        if key and _is_output_path_key(key):
            if not trimmed:
                raise ValidationError(f"Output path kwarg {key!r} cannot be empty")
            if (
                trimmed.startswith(("/", "\\", "~"))
                or (len(trimmed) >= 2 and trimmed[1] == ":")
                or ".." in norm_parts
            ):
                raise ValidationError(
                    f"Output path kwarg {key!r} must be a relative path confined to the job artifact directory",
                    code="path_not_confined",
                )
            if output_dir is not None:
                try:
                    resolved_out = (output_dir / trimmed).resolve()
                    resolved_root = output_dir.resolve()
                except (OSError, RuntimeError) as exc:
                    raise ValidationError(
                        f"Output path kwarg {key!r} could not be resolved safely",
                        code="path_not_confined",
                    ) from exc
                if not _is_within_roots(resolved_out, [resolved_root]):
                    raise ValidationError(
                        f"Output path kwarg {key!r} escapes the job artifact directory",
                        code="path_not_confined",
                    )
            return trimmed
        if key and _is_input_path_key(key) and trimmed:
            if ".." in norm_parts:
                raise ValidationError(
                    f"Path traversal ('..') is not permitted in kwarg {key!r}",
                    code="path_not_confined",
                )
            if allowed_roots:
                try:
                    expanded = Path(trimmed).expanduser()
                    resolved = expanded.resolve(strict=True)
                except (OSError, RuntimeError) as exc:
                    raise ValidationError(
                        f"Input path kwarg {key!r} does not exist",
                        code="path_not_confined",
                    ) from exc
                if not _is_within_roots(resolved, allowed_roots):
                    raise ValidationError(
                        f"Input path kwarg {key!r} is outside allowed user data roots",
                        code="path_not_confined",
                    )
                return str(resolved)
            return trimmed
        if ".." in norm_parts:
            raise ValidationError(
                "Path traversal ('..') is not permitted in kwargs",
                code="path_not_confined",
            )
        if allowed_roots and (
            trimmed == "~"
            or trimmed.startswith(("~/", "/"))
            or _TILDE_USER_RE.match(trimmed) is not None
        ):
            try:
                expanded = Path(trimmed).expanduser()
                resolved = expanded.resolve(strict=False)
            except (OSError, RuntimeError) as exc:
                raise ValidationError(
                    "Path argument in kwargs could not be resolved safely",
                    code="path_not_confined",
                ) from exc
            if not _is_within_roots(resolved, allowed_roots):
                raise ValidationError(
                    "Path argument in kwargs is outside allowed user data roots",
                    code="path_not_confined",
                )
            return str(resolved)
    return val


def run_upstream(
    module: str,
    method: str,
    kwargs_json: str,
    dataset_path: str | None = None,
    output_dir: str | None = None,
) -> dict[str, Any]:
    """Execute an allowlisted upstream callable with validated JSON kwargs."""
    norm_module, root_pkg, toolkit_id = validate_module_name(module)
    symbol_parts = validate_symbol_name(method)

    try:
        kwargs = json.loads(kwargs_json) if kwargs_json else {}
    except (json.JSONDecodeError, TypeError, ValueError, RecursionError) as exc:
        raise ValidationError(f"Invalid kwargs JSON: {exc}") from exc

    if kwargs is None:
        kwargs = {}
    if not isinstance(kwargs, dict):
        raise ValidationError("kwargs must be a JSON object")

    allowed_roots = _parse_allowed_roots()
    out_path_obj: Path | None = None
    if output_dir is not None:
        if not isinstance(output_dir, str) or "\x00" in output_dir:
            raise ValidationError("Invalid output_dir", code="path_not_confined")
        out_trimmed = output_dir.strip()
        if out_trimmed:
            try:
                out_path_obj = Path(out_trimmed).resolve()
            except (OSError, RuntimeError) as exc:
                raise ValidationError(f"Invalid output_dir: {exc}", code="path_not_confined") from exc
    kwargs = _confine_kwarg_value(None, kwargs, allowed_roots, out_path_obj)
    if dataset_path is not None:
        if not isinstance(dataset_path, str):
            raise ValidationError("dataset_path must be a string", code="path_not_confined")
        ds_trimmed = dataset_path.strip()
        if ds_trimmed.startswith("-"):
            raise ValidationError(
                "Invalid dataset_path: leading '-' is not permitted",
                code="path_not_confined",
            )
        if ds_trimmed:
            dataset_path = _confine_kwarg_value("dataset_path", ds_trimmed, allowed_roots, out_path_obj)
        else:
            dataset_path = None

    spec = _safe_find_spec(root_pkg)
    if spec is None:
        raise ValidationError(
            f"Package '{root_pkg}' is not installed in the active Python environment",
            code="package_not_installed",
        )

    root_mod = importlib.import_module(root_pkg)
    target_mod = (
        root_mod
        if norm_module == root_pkg
        else importlib.import_module(norm_module)
    )
    target = _resolve_symbol(target_mod, symbol_parts)
    if not callable(target):
        raise ValidationError(
            f"Target '{norm_module}.{'.'.join(symbol_parts)}' is not callable",
            code="not_callable",
        )

    call_args: list[Any] = []
    call_kwargs = dict(kwargs)
    prev_ds_env = os.environ.get("CGS_DATASET_PATH")
    prev_out_env = os.environ.get("CGS_OUTPUT_DIR")
    changed_ds_env = False
    changed_out_env = False
    prev_cwd: Path | None = None
    try:
        if dataset_path:
            os.environ["CGS_DATASET_PATH"] = dataset_path
            changed_ds_env = True
            bound = False
            try:
                sig = inspect.signature(target)
                for candidate_param in ("dataset_path", "filename", "fn", "path", "input_path"):
                    if candidate_param in sig.parameters and candidate_param not in call_kwargs:
                        call_kwargs[candidate_param] = dataset_path
                        bound = True
                        break
                if not bound and sig.parameters:
                    first_name, first_param = next(iter(sig.parameters.items()))
                    if first_name not in call_kwargs and first_param.kind in (
                        inspect.Parameter.POSITIONAL_ONLY,
                        inspect.Parameter.POSITIONAL_OR_KEYWORD,
                    ):
                        call_args.append(dataset_path)
            except (TypeError, ValueError, AttributeError, RuntimeError):
                pass

        if out_path_obj is not None:
            out_path_obj.mkdir(parents=True, exist_ok=True)
            os.environ["CGS_OUTPUT_DIR"] = str(out_path_obj)
            changed_out_env = True
            cwd_before = Path.cwd()
            os.chdir(out_path_obj)
            prev_cwd = cwd_before

        print(
            f"[halosight] invoking {norm_module}.{'.'.join(symbol_parts)} (toolkit={toolkit_id})",
            file=sys.stderr,
            flush=True,
        )
        result = target(*call_args, **call_kwargs)
    finally:
        if prev_cwd is not None:
            os.chdir(prev_cwd)
        if changed_ds_env:
            if prev_ds_env is None:
                os.environ.pop("CGS_DATASET_PATH", None)
            else:
                os.environ["CGS_DATASET_PATH"] = prev_ds_env
        if changed_out_env:
            if prev_out_env is None:
                os.environ.pop("CGS_OUTPUT_DIR", None)
            else:
                os.environ["CGS_OUTPUT_DIR"] = prev_out_env
    safe_result = _to_json_safe(result)

    payload: dict[str, Any] = {
        "ok": True,
        "engine": "upstream",
        "module": norm_module,
        "root_package": root_pkg,
        "toolkit_id": toolkit_id,
        "method": ".".join(symbol_parts),
        "version": _resolve_version(root_pkg, root_mod),
        "result_type": type(result).__name__,
        "result": safe_result,
    }

    if out_path_obj is not None:
        result_file = out_path_obj / "result.json"
        encoded = json.dumps(payload, indent=2, default=str, allow_nan=False)
        if len(encoded.encode("utf-8")) > MAX_RESULT_JSON_BYTES:
            payload["result"] = _safe_repr(result, 1024)
            payload["result_truncated"] = True
            encoded = json.dumps(payload, indent=2, default=str, allow_nan=False)
        result_file.write_text(encoded, encoding="utf-8")
        payload["result_artifact"] = str(result_file)

    return payload


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="HaloSight allowlisted upstream package introspector and runner"
    )
    parser.add_argument(
        "--mode",
        choices=("inspect", "run", "allowlist"),
        default="inspect",
        help="Execution mode (default: inspect)",
    )
    parser.add_argument("--module", help="Allowlisted Python module path")
    parser.add_argument("--symbol", default=None, help="Optional dotted symbol to inspect")
    parser.add_argument("--method", default=None, help="Dotted callable method to run")
    parser.add_argument("--kwargs-json", default="{}", help="JSON object of keyword arguments")
    parser.add_argument("--dataset-path", default=None, help="Optional validated local dataset path")
    parser.add_argument("--output-dir", default=None, help="Optional job artifact output directory")
    parser.add_argument(
        "--max-symbols",
        type=int,
        default=200,
        help="Maximum symbols to return when inspecting a module/class",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    real_stdout = sys.stdout

    try:
        if args.mode == "allowlist":
            payload = {
                "ok": True,
                "count": len(ALLOWED_UPSTREAM_MODULES),
                "toolkit_count": len(set(UPSTREAM_MODULE_TO_TOOLKIT.values())),
                "modules": sorted(ALLOWED_UPSTREAM_MODULES),
            }
            print(json.dumps(payload, allow_nan=False), file=real_stdout)
            return 0

        if not args.module:
            raise ValidationError("--module is required")

        if args.mode == "inspect":
            with contextlib.redirect_stdout(sys.stderr):
                payload = inspect_upstream(
                    module=args.module,
                    symbol=args.symbol,
                    max_symbols=args.max_symbols,
                )
            print(json.dumps(payload, allow_nan=False), file=real_stdout)
            return 0

        if args.mode == "run":
            method = args.method or args.symbol
            if not method:
                raise ValidationError("--method is required in run mode")
            with contextlib.redirect_stdout(sys.stderr):
                payload = run_upstream(
                    module=args.module,
                    method=method,
                    kwargs_json=args.kwargs_json,
                    dataset_path=args.dataset_path,
                    output_dir=args.output_dir,
                )
            print(json.dumps(payload, allow_nan=False), file=real_stdout)
            return 0

        raise ValidationError(f"Unknown mode: {args.mode}")
    except ValidationError as exc:
        print(
            json.dumps(
                {"ok": False, "error": _redact_secrets(str(exc)), "code": exc.code},
                allow_nan=False,
            ),
            file=sys.stderr,
        )
        return 2
    except Exception as exc:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": _redact_secrets(f"{type(exc).__name__}: {exc}"),
                    "code": "execution_error",
                    "traceback": _redact_secrets(traceback.format_exc(limit=8)),
                },
                allow_nan=False,
            ),
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
