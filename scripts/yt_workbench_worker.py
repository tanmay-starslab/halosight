#!/usr/bin/env python3
"""HaloSight Persistent Native yt Workbench Worker Daemon (Phase B1).

Newline-delimited JSON-RPC over stdin/stdout backed by real `yt` + `unyt`.
Security invariants:
  - ZERO `eval()` / `exec()` / `__import__()` anywhere in this module.
  - Derived field formulas are parsed with `ast.parse(..., mode="eval")` and
    evaluated recursively against a strict AST allowlist + `unyt` dry-run check.
  - `cut_region` predicates are compiled from strictly validated JSON tuples
    checked against `ds.derived_field_list`, a 6-operator static table, finite
    floats, and `unyt.Unit(...)`.
  - Dataset paths are validated against optional `allowed_roots` / `CGS_DATA_ROOTS`
    with symlink-escape and traversal rejection.
  - Bounded LRU dataset cache (capacity 3) with explicit `ds.close()` + `gc.collect()`
    and RSS ceiling guard (`CGS_YT_MAX_RSS_MB`, default 8192 MiB).
"""

from __future__ import annotations

import ast
import base64
import collections
import contextlib
import gc
import hashlib
import importlib.metadata
import importlib.util
import io
import json
import math
import os
import re
try:
    import resource
except ImportError:  # Windows stdlib omits `resource`
    resource = None
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# Ensure matplotlib never attempts to open an X11/GUI display
os.environ.setdefault("MPLBACKEND", "Agg")

SUPPORTED_FRONTENDS: List[Dict[str, str]] = [
    {"code": "Enzo", "frontend": "EnzoDataset", "pattern": "DDxxxx/DDxxxx (.hierarchy)"},
    {"code": "AREPO", "frontend": "ArepoHDF5Dataset", "pattern": "snap_xxx.0.hdf5 / cutout.hdf5"},
    {"code": "Gizmo", "frontend": "GizmoDataset", "pattern": "snapshot_xxx.0.hdf5 (FIRE/SIMBA)"},
    {"code": "RAMSES", "frontend": "RamsesDataset", "pattern": "output_XXXXX/info_XXXXX.txt"},
    {"code": "FLASH", "frontend": "FLASHDataset", "pattern": "*_hdf5_plt_cnt_* / *_hdf5_chk_*"},
    {"code": "Athena++", "frontend": "AthenaPPDataset", "pattern": "*.athdf"},
    {"code": "Gadget", "frontend": "GadgetHDF5Dataset", "pattern": "snap_xxx.hdf5 / binary"},
    {"code": "Nyx", "frontend": "NyxDataset", "pattern": "pltXXXXX/ (Header + Level_0)"},
    {"code": "SWIFT", "frontend": "SWIFTDataset", "pattern": "snapshot_xxxx.hdf5"},
    {"code": "AMReX/BoxLib", "frontend": "BoxlibDataset", "pattern": "pltXXXXX/Header"},
    {"code": "Chombo", "frontend": "ChomboDataset", "pattern": "*.hdf5"},
    {"code": "Tipsy", "frontend": "TipsyDataset", "pattern": "*.std / *.bin"},
]

ALLOWED_COMPARISON_OPS = frozenset({"<", "<=", ">", ">=", "==", "!="})
MAX_CONTAINER_DEPTH = 6
MAX_CONTAINER_NODES = 16
MAX_DERIVED_FIELDS = 16
MAX_FRB_JSON_DIM = 128
MAX_POW_EXPONENT = 100.0
LRU_CAPACITY = 3
DEFAULT_MAX_RSS_MB = 8192

FIELD_IDENT_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_ .-]{0,95}$")
ALIAS_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,47}$")

ALLOWED_BINOPS = (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow, ast.Mod)
ALLOWED_UNARYOPS = (ast.UAdd, ast.USub)
WHITELISTED_FUNC_NAMES = frozenset(
    {
        "abs",
        "sqrt",
        "exp",
        "log",
        "log10",
        "log2",
        "sin",
        "cos",
        "tan",
        "arcsin",
        "arccos",
        "arctan",
        "arctan2",
        "minimum",
        "maximum",
        "clip",
        "where",
    }
)
BUILTIN_CONSTANT_NAMES = frozenset(
    {"k_B", "m_p", "m_e", "G", "c", "M_sun", "Z_sun", "pi", "rho_0"}
)

ALLOWED_ANNOTATIONS = frozenset(
    {
        "grids",
        "velocity",
        "magnetic_field",
        "particles",
        "timestamp",
        "scale",
        "sphere",
        "contour",
    }
)


class WorkerError(Exception):
    """Structured error returned over JSON-RPC."""

    def __init__(self, code: str, message: str, detail: Optional[str] = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail


def _reject_non_finite(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _validated_bounded_int(raw: Any, label: str, lo: int, hi: int, code: str = "PLOT_ERROR") -> int:
    if isinstance(raw, bool):
        raise WorkerError(code, f"{label} must be an integer, not boolean")
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise WorkerError(code, f"{label} must be a finite integer")
        val = int(raw)
    else:
        try:
            val = int(raw)
        except (TypeError, ValueError, OverflowError) as exc:
            raise WorkerError(code, f"{label} must be an integer") from exc
    return max(lo, min(hi, val))


def _validated_finite_float(raw: Any, label: str, code: str = "INVALID_CONTAINER") -> float:
    if isinstance(raw, bool):
        raise WorkerError(code, f"{label} must be a finite number, not boolean")
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise WorkerError(code, f"{label} must be a finite number") from exc
    if not math.isfinite(val):
        raise WorkerError(code, f"{label} must be finite")
    return val


def _pkg_version(name: str) -> Optional[str]:
    if importlib.util.find_spec(name) is None:
        return None
    try:
        return importlib.metadata.version(name)
    except Exception:
        return "installed"


def _get_rss_mb() -> float:
    # Prefer current resident set size (VmRSS) on Linux over lifetime peak ru_maxrss
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return round(float(parts[1]) / 1024.0, 2)
    except OSError:
        pass
    if resource is None:
        return 0.0
    try:
        usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # On Linux ru_maxrss is in KiB; on macOS it is in bytes.
        if sys.platform == "darwin":
            return round(usage / (1024.0 * 1024.0), 2)
        return round(usage / 1024.0, 2)
    except Exception:
        return 0.0


def _sanitize_path_label(raw: str) -> str:
    base = Path(raw).name
    return base if base else "path"


def validate_confined_path(
    raw_path: str, allowed_roots: Optional[Sequence[str]] = None
) -> Path:
    """Validate and confine a local path against allowed_roots (or CGS_DATA_ROOTS)."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise WorkerError("INVALID_PATH", "Dataset path cannot be empty")
    trimmed = raw_path.strip()
    if "\x00" in trimmed:
        raise WorkerError("INVALID_PATH", "Invalid path: contains NUL byte")
    if trimmed.startswith("-"):
        raise WorkerError("INVALID_PATH", "Invalid path: leading '-' is not permitted")

    expanded = os.path.expanduser(trimmed)
    parts = Path(expanded).parts
    if ".." in parts:
        raise WorkerError("INVALID_PATH", "Path traversal ('..') is not permitted")

    label = _sanitize_path_label(expanded)
    p = Path(expanded)
    if not p.exists():
        raise WorkerError("LOAD_FAILED", f"Path '{label}' not found or inaccessible")

    try:
        canonical = p.resolve(strict=True)
    except OSError as exc:
        raise WorkerError(
            "LOAD_FAILED", f"Path '{label}' could not be resolved: {exc.strerror or exc}"
        ) from exc

    roots: List[Path] = []
    confinement_requested = False
    if allowed_roots is not None:
        if not isinstance(allowed_roots, (list, tuple)):
            raise WorkerError(
                "PATH_CONFINEMENT",
                "allowed_roots must be a list of directory paths",
            )
        confinement_requested = True
        for r in allowed_roots:
            if not isinstance(r, str) or not r.strip() or "\x00" in r:
                continue
            try:
                rc = Path(os.path.expanduser(r)).resolve(strict=True)
                if rc.is_dir():
                    roots.append(rc)
            except OSError:
                continue
    else:
        env_roots = os.environ.get("CGS_DATA_ROOTS", "").strip()
        if env_roots:
            confinement_requested = True
            for r in env_roots.split(os.pathsep):
                r = r.strip()
                if not r:
                    continue
                try:
                    rc = Path(os.path.expanduser(r)).resolve(strict=True)
                    if rc.is_dir():
                        roots.append(rc)
                except OSError:
                    continue

    if confinement_requested and not roots:
        raise WorkerError(
            "PATH_CONFINEMENT",
            "No valid allowed data roots configured",
        )

    if roots:
        inside = False
        for root in roots:
            try:
                canonical.relative_to(root)
                inside = True
                break
            except ValueError:
                continue
        if not inside:
            raise WorkerError(
                "PATH_CONFINEMENT",
                f"Path '{label}' is outside allowed data roots",
            )

    return canonical


# ---------------------------------------------------------------------------
# Strict AST Whitelist for Derived Fields (ZERO eval()/exec())
# ---------------------------------------------------------------------------


def validate_derived_field_ast(
    formula: str, allowed_aliases: Sequence[str]
) -> ast.Expression:
    """Parse and strictly validate a derived field expression AST.

    Rejects any node outside basic arithmetic, whitelisted math functions,
    numeric constants, and bound alias/constant names.
    """
    if not isinstance(formula, str) or not formula.strip():
        raise WorkerError("INVALID_FIELD", "Derived field formula cannot be empty")
    if len(formula) > 512:
        raise WorkerError(
            "INVALID_FIELD", "Derived field formula exceeds 512 character limit"
        )

    try:
        tree = ast.parse(formula.strip(), mode="eval")
    except SyntaxError as exc:
        raise WorkerError(
            "INVALID_FIELD", f"Syntax error in derived field formula: {exc.msg}"
        ) from exc

    valid_names = set(allowed_aliases) | set(BUILTIN_CONSTANT_NAMES)

    def _walk(node: ast.AST, depth: int) -> None:
        if depth > 32:
            raise WorkerError(
                "INVALID_FIELD", "Derived field expression nesting exceeds limit (32)"
            )
        if isinstance(node, ast.Expression):
            _walk(node.body, depth + 1)
        elif isinstance(node, ast.BinOp):
            if not isinstance(node.op, ALLOWED_BINOPS):
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Disallowed binary operator: {type(node.op).__name__}",
                )
            _walk(node.left, depth + 1)
            _walk(node.right, depth + 1)
        elif isinstance(node, ast.UnaryOp):
            if not isinstance(node.op, ALLOWED_UNARYOPS):
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Disallowed unary operator: {type(node.op).__name__}",
                )
            _walk(node.operand, depth + 1)
        elif isinstance(node, ast.Constant):
            if isinstance(node.value, bool) or not isinstance(
                node.value, (int, float)
            ):
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Only numeric constants are permitted (got {type(node.value).__name__})",
                )
            try:
                fval = float(node.value)
            except OverflowError as exc:
                raise WorkerError(
                    "INVALID_FIELD", "Numeric constant overflows float64"
                ) from exc
            if not math.isfinite(fval):
                raise WorkerError("INVALID_FIELD", "Non-finite numeric constant")
        elif isinstance(node, ast.Name):
            if node.id.startswith("__") or node.id not in valid_names:
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Unknown or disallowed identifier '{node.id}'",
                )
        elif isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name):
                raise WorkerError(
                    "INVALID_FIELD",
                    "Only direct calls to whitelisted math functions are permitted",
                )
            if node.func.id not in WHITELISTED_FUNC_NAMES:
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Disallowed function call '{node.func.id}'",
                )
            if node.keywords:
                raise WorkerError(
                    "INVALID_FIELD",
                    "Keyword arguments are not permitted in derived field formulas",
                )
            for arg in node.args:
                _walk(arg, depth + 1)
        else:
            raise WorkerError(
                "INVALID_FIELD",
                f"Disallowed syntax element in derived field formula: {type(node).__name__}",
            )

    _walk(tree, 0)
    return tree


def _build_math_env(np: Any, unyt: Any) -> Tuple[Dict[str, Any], Dict[str, Callable]]:
    constants: Dict[str, Any] = {
        "k_B": unyt.kb_cgs,
        "m_p": unyt.mp_cgs,
        "m_e": unyt.me_cgs,
        "G": unyt.G_cgs,
        "c": unyt.c_cgs,
        "M_sun": unyt.Msun_cgs,
        "Z_sun": unyt.unyt_quantity(0.0127, "dimensionless"),
        "pi": math.pi,
        "rho_0": unyt.unyt_quantity(1e-28, "g/cm**3"),
    }
    funcs: Dict[str, Callable] = {
        "abs": np.abs,
        "sqrt": np.sqrt,
        "exp": np.exp,
        "log": np.log,
        "log10": np.log10,
        "log2": np.log2,
        "sin": np.sin,
        "cos": np.cos,
        "tan": np.tan,
        "arcsin": np.arcsin,
        "arccos": np.arccos,
        "arctan": np.arctan,
        "arctan2": np.arctan2,
        "minimum": np.minimum,
        "maximum": np.maximum,
        "clip": np.clip,
        "where": np.where,
    }
    return constants, funcs


def evaluate_ast_safe(
    tree: ast.Expression,
    variables: Dict[str, Any],
    funcs: Dict[str, Callable],
) -> Any:
    """Recursively evaluate a pre-validated AST without eval()/exec()."""

    def _eval(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Name):
            return variables[node.id]
        if isinstance(node, ast.UnaryOp):
            val = _eval(node.operand)
            if isinstance(node.op, ast.UAdd):
                return +val
            if isinstance(node.op, ast.USub):
                return -val
            raise WorkerError("INVALID_FIELD", "Unsupported unary op")
        if isinstance(node, ast.BinOp):
            left = _eval(node.left)
            right = _eval(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if isinstance(node.op, ast.Div):
                return left / right
            if isinstance(node.op, ast.Pow):
                # Enforce strict exponent bound & avoid Python bignum DoS (e.g. 9**9**9)
                raw_exp = getattr(right, "v", right)
                if isinstance(raw_exp, (int, float)):
                    if not math.isfinite(float(raw_exp)) or abs(float(raw_exp)) > MAX_POW_EXPONENT:
                        raise WorkerError(
                            "INVALID_FIELD",
                            f"Exponent magnitude exceeds safe bound ({int(MAX_POW_EXPONENT)})",
                        )
                else:
                    try:
                        import numpy as _np

                        exp_arr = _np.asarray(raw_exp, dtype=float)
                        if not _np.all(_np.isfinite(exp_arr)) or _np.any(_np.abs(exp_arr) > MAX_POW_EXPONENT):
                            raise WorkerError(
                                "INVALID_FIELD",
                                f"Exponent magnitude exceeds safe bound ({int(MAX_POW_EXPONENT)})",
                            )
                    except WorkerError:
                        raise
                    except Exception as exc:
                        raise WorkerError("INVALID_FIELD", f"Invalid exponent: {exc}") from exc
                if isinstance(left, int):
                    left = float(left)
                try:
                    res = left**right
                except OverflowError as exc:
                    raise WorkerError("INVALID_FIELD", "Arithmetic overflow in exponentiation") from exc
                if isinstance(res, (int, float)) and not math.isfinite(float(res)):
                    raise WorkerError("INVALID_FIELD", "Non-finite result in exponentiation")
                return res
            if isinstance(node.op, ast.Mod):
                return left % right
            raise WorkerError("INVALID_FIELD", "Unsupported binary op")
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            fn = funcs[node.func.id]
            args = [_eval(a) for a in node.args]
            return fn(*args)
        raise WorkerError(
            "INVALID_FIELD", f"Unsupported AST node: {type(node).__name__}"
        )

    return _eval(tree)


def _validate_field_tuple(field: Any) -> Tuple[str, str]:
    if (
        not isinstance(field, (list, tuple))
        or len(field) != 2
        or not isinstance(field[0], str)
        or not isinstance(field[1], str)
    ):
        raise WorkerError(
            "INVALID_FIELD", "Field must be a 2-element [ftype, fname] tuple"
        )
    ftype, fname = field[0].strip(), field[1].strip()
    if not FIELD_IDENT_RE.match(ftype) or not FIELD_IDENT_RE.match(fname):
        raise WorkerError(
            "INVALID_FIELD", f"Invalid field identifier: ({ftype!r}, {fname!r})"
        )
    return (ftype, fname)


def _ensure_yt() -> Tuple[Any, Any, Any]:
    if importlib.util.find_spec("yt") is None or importlib.util.find_spec("unyt") is None:
        raise WorkerError(
            "YT_NOT_INSTALLED",
            "Python packages 'yt' and 'unyt' are not installed in the active Python environment. "
            "Install them with: pip install yt unyt",
        )
    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np
        import unyt
        import yt

        yt.set_log_level(40)
    return yt, unyt, np


def _sim_code_label_from_frontend(frontend_name: str) -> str:
    low = frontend_name.lower()
    if "enzo" in low:
        return "Enzo"
    if "arepo" in low:
        return "AREPO"
    if "gizmo" in low:
        return "Gizmo"
    if "ramses" in low:
        return "RAMSES"
    if "flash" in low:
        return "FLASH"
    if "athena" in low:
        return "Athena++"
    if "gadget" in low:
        return "Gadget"
    if "nyx" in low:
        return "Nyx"
    if "swift" in low:
        return "SWIFT"
    if "boxlib" in low or "amrex" in low:
        return "AMReX/BoxLib"
    if "chombo" in low:
        return "Chombo"
    if "tipsy" in low:
        return "Tipsy"
    if "stream" in low:
        return "Stream"
    return frontend_name


def _validate_container_ast_limits(node: Any) -> None:
    """Enforce bounded container depth & node count."""
    count = 0

    def _walk(n: Any, depth: int) -> None:
        nonlocal count
        if not isinstance(n, dict):
            raise WorkerError("INVALID_CONTAINER", "Container node must be a JSON object")
        count += 1
        if depth > MAX_CONTAINER_DEPTH:
            raise WorkerError(
                "INVALID_CONTAINER",
                f"Container nesting exceeds maximum depth ({MAX_CONTAINER_DEPTH})",
            )
        if count > MAX_CONTAINER_NODES:
            raise WorkerError(
                "INVALID_CONTAINER",
                f"Container tree exceeds maximum node count ({MAX_CONTAINER_NODES})",
            )
        raw_kind = n.get("kind")
        if not isinstance(raw_kind, str) or not raw_kind.strip():
            raise WorkerError(
                "INVALID_CONTAINER",
                "Container node must include a non-empty 'kind' field",
            )
        kind = raw_kind.strip().lower()
        if kind not in (
            "all_data",
            "sphere",
            "disk",
            "box",
            "ray",
            "ortho_ray",
            "cut_region",
            "boolean",
        ):
            raise WorkerError(
                "INVALID_CONTAINER", f"Unsupported container kind: {kind!r}"
            )
        if kind == "cut_region":
            src = n.get("source")
            if src is None:
                raise WorkerError(
                    "INVALID_CONTAINER", "cut_region container requires 'source'"
                )
            _walk(src, depth + 1)
        elif kind == "boolean":
            children = n.get("children", [])
            if not isinstance(children, list) or len(children) == 0:
                raise WorkerError(
                    "INVALID_CONTAINER", "Boolean container requires non-empty children"
                )
            for child in children:
                _walk(child, depth + 1)

    _walk(node, 1)


def _resolve_center(
    ds: Any,
    center_spec: Any,
    units: Optional[str],
    fallback_field: Optional[Tuple[str, str]] = None,
) -> Any:
    if center_spec is None or center_spec == "c" or center_spec == "center":
        return ds.domain_center
    if center_spec in ("max", "min"):
        known = set(getattr(ds, "derived_field_list", [])) | set(getattr(ds, "field_list", []))
        target_field = ("gas", "density") if ("gas", "density") in known else fallback_field
        if target_field is not None and target_field in known:
            try:
                if center_spec == "max":
                    return ds.find_max(target_field)[1]
                return ds.find_min(target_field)[1]
            except Exception:
                return ds.domain_center
        return ds.domain_center
    if isinstance(center_spec, (list, tuple)) and len(center_spec) == 3:
        vals = [_validated_finite_float(v, "Center coordinate") for v in center_spec]
        if units and units != "code_length":
            return ds.arr(vals, units)
        return vals
    raise WorkerError("INVALID_CONTAINER", f"Unsupported center spec: {center_spec!r}")


def _in_plane_axes(axis: Any) -> Tuple[int, int, str, str]:
    """Return (ax_x_idx, ax_y_idx, x_label, y_label) for a slice/projection/particle axis."""
    if not isinstance(axis, bool) and axis in ("x", 0):
        return (1, 2, "y", "z")
    if not isinstance(axis, bool) and axis in ("y", 1):
        return (2, 0, "z", "x")
    return (0, 1, "x", "y")


def _resolve_quantity(ds: Any, value: Any, units: Optional[str]) -> Any:
    v = _validated_finite_float(value, "Container size")
    if v <= 0.0:
        raise WorkerError("INVALID_CONTAINER", "Container size must be a positive finite number")
    u = (units or "code_length").strip() if isinstance(units, (str, type(None))) else ""
    if not u:
        raise WorkerError("INVALID_CONTAINER", "Container units must be a non-empty string")
    return (v, u)


def _build_container(ds: Any, node: Dict[str, Any], unyt: Any) -> Any:
    """Compile a validated declarative Container AST into a real yt data object."""
    raw_kind = node.get("kind")
    if not isinstance(raw_kind, str) or not raw_kind.strip():
        raise WorkerError(
            "INVALID_CONTAINER",
            "Container node must include a non-empty 'kind' field",
        )
    kind = raw_kind.strip().lower()

    if kind == "all_data":
        return ds.all_data()

    if kind == "sphere":
        center = _resolve_center(ds, node.get("center", "c"), node.get("center_units"))
        radius = _resolve_quantity(
            ds, node.get("radius", 0.25), node.get("radius_units", "code_length")
        )
        return ds.sphere(center, radius)

    if kind == "disk":
        center = _resolve_center(ds, node.get("center", "c"), node.get("center_units"))
        normal = node.get("normal", [0.0, 0.0, 1.0])
        if not isinstance(normal, (list, tuple)) or len(normal) != 3:
            raise WorkerError("INVALID_CONTAINER", "Disk normal must be a 3-vector")
        nvec = [_validated_finite_float(x, "Disk normal component") for x in normal]
        if sum(x * x for x in nvec) <= 0.0:
            raise WorkerError("INVALID_CONTAINER", "Disk normal must be finite and non-zero")
        radius = _resolve_quantity(
            ds, node.get("radius", 0.25), node.get("radius_units", node.get("units", "code_length"))
        )
        height = _resolve_quantity(
            ds, node.get("height", 0.1), node.get("height_units", node.get("units", "code_length"))
        )
        return ds.disk(center, nvec, radius, height)

    if kind == "box":
        left = node.get("left_edge", [0.25, 0.25, 0.25])
        right = node.get("right_edge", [0.75, 0.75, 0.75])
        units = node.get("units", "code_length")
        if (
            not isinstance(left, (list, tuple))
            or len(left) != 3
            or not isinstance(right, (list, tuple))
            or len(right) != 3
        ):
            raise WorkerError("INVALID_CONTAINER", "Box edges must be 3-vectors")
        lv = [_validated_finite_float(x, "Box left_edge component") for x in left]
        rv = [_validated_finite_float(x, "Box right_edge component") for x in right]
        if any(l >= r for l, r in zip(lv, rv)):
            raise WorkerError("INVALID_CONTAINER", "Box left_edge must be strictly less than right_edge")
        if units and units != "code_length":
            return ds.box(ds.arr(lv, units), ds.arr(rv, units))
        return ds.box(lv, rv)

    if kind == "ray":
        start = node.get("start_point", [0.1, 0.5, 0.5])
        end = node.get("end_point", [0.9, 0.5, 0.5])
        units = node.get("units", "code_length")
        if (
            not isinstance(start, (list, tuple))
            or len(start) != 3
            or not isinstance(end, (list, tuple))
            or len(end) != 3
        ):
            raise WorkerError("INVALID_CONTAINER", "Ray start/end must be 3-vectors")
        sv = [_validated_finite_float(x, "Ray start_point component") for x in start]
        ev = [_validated_finite_float(x, "Ray end_point component") for x in end]
        if units and units != "code_length":
            return ds.ray(ds.arr(sv, units), ds.arr(ev, units))
        return ds.ray(sv, ev)

    if kind == "ortho_ray":
        axis = node.get("axis", "x")
        if isinstance(axis, bool) or axis not in ("x", "y", "z", 0, 1, 2):
            raise WorkerError("INVALID_CONTAINER", f"Invalid ortho_ray axis: {axis!r}")
        coords = node.get("coords", [0.5, 0.5])
        units = node.get("units", "code_length")
        if not isinstance(coords, (list, tuple)) or len(coords) != 2:
            raise WorkerError("INVALID_CONTAINER", "ortho_ray coords must be a 2-vector")
        cv = [_validated_finite_float(x, "ortho_ray coordinate") for x in coords]
        if units and units != "code_length":
            return ds.ortho_ray(axis, ds.arr(cv, units))
        return ds.ortho_ray(axis, cv)

    if kind == "cut_region":
        source_node = node.get("source", {"kind": "all_data"})
        base_obj = _build_container(ds, source_node, unyt)
        conditions = node.get("conditions", [])
        if not isinstance(conditions, list) or len(conditions) == 0:
            return base_obj
        if len(conditions) > 12:
            raise WorkerError("INVALID_CONTAINER", "cut_region supports at most 12 conditions")
        combinator = str(node.get("combinator", "and")).strip().lower()
        if combinator not in ("and", "or"):
            raise WorkerError("INVALID_CONTAINER", f"Invalid combinator: {combinator!r}")

        known_fields = set(ds.derived_field_list) | set(ds.field_list)
        clauses: List[str] = []
        for cond in conditions:
            if not isinstance(cond, dict):
                raise WorkerError("INVALID_CONTAINER", "Each cut_region condition must be an object")
            ftype, fname = _validate_field_tuple(cond.get("field"))
            if (ftype, fname) not in known_fields:
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Field ({ftype!r}, {fname!r}) is not present on this dataset",
                )
            op = str(cond.get("op", ">")).strip()
            if op not in ALLOWED_COMPARISON_OPS:
                raise WorkerError("INVALID_CONTAINER", f"Disallowed comparison operator: {op!r}")
            val = _validated_finite_float(cond.get("value", 0.0), "cut_region threshold")
            units = str(cond.get("units", "")).strip()
            if units:
                try:
                    unyt.Unit(units, registry=ds.unit_registry)
                except Exception as exc:
                    raise WorkerError(
                        "UNIT_ERROR", f"Invalid unyt unit '{units}': {exc}"
                    ) from exc
                clauses.append(
                    f"(obj[{ftype!r}, {fname!r}].in_units({units!r}) {op} {val!r})"
                )
            else:
                clauses.append(f"(obj[{ftype!r}, {fname!r}] {op} {val!r})")

        if combinator == "and":
            return base_obj.cut_region(clauses)
        # yt cut_region accepts a list of boolean expressions joined with ' | ' for OR
        joined = " | ".join(clauses)
        return base_obj.cut_region([joined])

    if kind == "boolean":
        op = str(node.get("op", "AND")).strip().upper()
        children = node.get("children", [])
        if not isinstance(children, list) or len(children) == 0:
            raise WorkerError("INVALID_CONTAINER", "Boolean container requires children")
        objs = [_build_container(ds, ch, unyt) for ch in children]
        if op in ("AND", "INTERSECTION"):
            acc = objs[0]
            for nxt in objs[1:]:
                acc = acc & nxt
            return acc
        if op in ("OR", "UNION"):
            acc = objs[0]
            for nxt in objs[1:]:
                acc = acc | nxt
            return acc
        if op in ("NOT", "DIFFERENCE", "COMPLEMENT"):
            if len(objs) == 1:
                return ds.all_data() - objs[0]
            acc = objs[0]
            for nxt in objs[1:]:
                acc = acc - nxt
            return acc
        raise WorkerError("INVALID_CONTAINER", f"Unsupported boolean op: {op!r}")

    raise WorkerError("INVALID_CONTAINER", f"Unsupported container kind: {kind!r}")


def _register_derived_fields(
    ds: Any,
    derived_fields: Sequence[Dict[str, Any]],
    unyt: Any,
    np: Any,
    user_fields: Optional[Sequence[Tuple[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """Validate and register AST-whitelisted derived fields on `ds`."""
    if len(derived_fields) > MAX_DERIVED_FIELDS:
        raise WorkerError(
            "INVALID_FIELD", f"At most {MAX_DERIVED_FIELDS} derived fields may be supplied"
        )
    constants, funcs = _build_math_env(np, unyt)
    registered: List[Dict[str, Any]] = []
    user_field_set = set(user_fields or ())
    known_fields = set(ds.derived_field_list) | set(ds.field_list)
    seen_new: set[Tuple[str, str]] = set()

    for spec in derived_fields:
        if not isinstance(spec, dict):
            raise WorkerError("INVALID_FIELD", "Derived field spec must be an object")
        ftype = str(spec.get("ftype", "gas")).strip() or "gas"
        fname = str(spec.get("name", "")).strip()
        if not FIELD_IDENT_RE.match(ftype) or not FIELD_IDENT_RE.match(fname):
            raise WorkerError(
                "INVALID_FIELD", f"Invalid derived field name: ({ftype!r}, {fname!r})"
            )
        target_key = (ftype, fname)
        if target_key in seen_new:
            raise WorkerError(
                "INVALID_FIELD",
                f"Duplicate derived field ({ftype!r}, {fname!r}) in request",
            )
        if target_key in known_fields and target_key not in user_field_set:
            raise WorkerError(
                "INVALID_FIELD",
                f"Cannot override built-in or on-disk field ({ftype!r}, {fname!r}); choose a distinct derived field name",
            )
        formula = str(spec.get("formula", "")).strip()
        target_units = str(spec.get("units", "dimensionless")).strip() or "dimensionless"
        sampling_type = str(spec.get("sampling_type", "local")).strip() or "local"
        if sampling_type not in ("local", "cell", "particle"):
            raise WorkerError(
                "INVALID_FIELD", f"Invalid sampling_type: {sampling_type!r}"
            )

        raw_aliases = spec.get("aliases", {})
        if not isinstance(raw_aliases, dict) or len(raw_aliases) > 12:
            raise WorkerError("INVALID_FIELD", "Derived field aliases must be a dict (<= 12 entries)")
        aliases: Dict[str, Tuple[str, str]] = {}
        for alias, fspec in raw_aliases.items():
            if not isinstance(alias, str) or not ALIAS_IDENT_RE.match(alias):
                raise WorkerError("INVALID_FIELD", f"Invalid alias name: {alias!r}")
            ft, fn = _validate_field_tuple(fspec)
            if (ft, fn) == target_key:
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Derived field ({ftype!r}, {fname!r}) cannot reference itself in alias '{alias}'",
                )
            if (ft, fn) not in known_fields:
                raise WorkerError(
                    "INVALID_FIELD",
                    f"Alias '{alias}' references unknown field ({ft!r}, {fn!r})",
                )
            aliases[alias] = (ft, fn)

        tree = validate_derived_field_ast(formula, list(aliases.keys()))

        # Dry-run dimensional validation on 4-element synthetic unyt_arrays
        try:
            unyt.Unit(target_units, registry=ds.unit_registry)
        except Exception as exc:
            raise WorkerError(
                "UNIT_ERROR", f"Invalid target units '{target_units}': {exc}"
            ) from exc

        dry_env = dict(constants)
        for alias, field_key in aliases.items():
            finfo = ds.field_info.get(field_key)
            f_units = str(finfo.units) if finfo is not None and finfo.units else "dimensionless"
            dry_env[alias] = unyt.unyt_array(
                [1.0, 2.0, 3.0, 4.0], f_units, registry=ds.unit_registry
            )

        try:
            dry_result = evaluate_ast_safe(tree, dry_env, funcs)
            if isinstance(dry_result, (int, float)):
                dry_result = unyt.unyt_array([float(dry_result)] * 4, "dimensionless")
            elif not hasattr(dry_result, "to"):
                dry_result = unyt.unyt_array(np.asarray(dry_result, dtype=float), "dimensionless")
            inferred_units = str(dry_result.units)
            dry_result.to(target_units)
        except WorkerError:
            raise
        except Exception as exc:
            raise WorkerError(
                "UNIT_ERROR",
                f"Dimensional mismatch for derived field '{fname}': {exc}",
            ) from exc

        # Register the validated AST evaluator as a real yt derived field
        def _make_field_fn(
            _tree: ast.Expression,
            _aliases: Dict[str, Tuple[str, str]],
            _target_units: str,
        ) -> Callable:
            def _field_fn(field: Any, data: Any) -> Any:
                env = dict(constants)
                for a, fk in _aliases.items():
                    env[a] = data[fk]
                out = evaluate_ast_safe(_tree, env, funcs)
                if hasattr(out, "to"):
                    return out.to(_target_units)
                return data.ds.arr(out, _target_units)

            return _field_fn

        ds.add_field(
            target_key,
            function=_make_field_fn(tree, aliases, target_units),
            units=target_units,
            sampling_type=sampling_type,
            force_override=target_key in user_field_set,
        )
        seen_new.add(target_key)
        known_fields.add(target_key)
        registered.append(
            {
                "field": [ftype, fname],
                "formula": formula,
                "units": target_units,
                "inferred_units": inferred_units,
                "sampling_type": sampling_type,
            }
        )

    return registered


def _downsample_2d(arr: Any, np: Any, max_dim: int = MAX_FRB_JSON_DIM) -> List[List[Optional[float]]]:
    data = np.asarray(arr, dtype=np.float64)
    if data.ndim != 2:
        return []
    h, w = data.shape
    step_y = max(1, int(math.ceil(h / float(max_dim))))
    step_x = max(1, int(math.ceil(w / float(max_dim))))
    sub = data[::step_y, ::step_x]
    out: List[List[Optional[float]]] = []
    for row in sub:
        out.append([float(v) if math.isfinite(float(v)) else None for v in row])
    return out


def _render_matplotlib_2d(
    img2d: Any,
    xmin: float,
    xmax: float,
    ymin: float,
    ymax: float,
    x_label: str,
    y_label: str,
    colorbar_label: str,
    title: str,
    colormap: str,
    log_scale: bool,
    zlim: Optional[Sequence[float]],
    np: Any,
    on_axes: Optional[Callable[[Any, Any], None]] = None,
) -> Tuple[str, float, float, Dict[str, float]]:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import LogNorm, Normalize

    data = np.asarray(img2d, dtype=np.float64)
    finite = data[np.isfinite(data)]
    if log_scale:
        pos = finite[finite > 0.0]
        if pos.size > 0:
            vmin = float(zlim[0]) if (zlim and len(zlim) == 2 and zlim[0] > 0) else float(np.percentile(pos, 1))
            vmax = float(zlim[1]) if (zlim and len(zlim) == 2 and zlim[1] > vmin) else float(np.percentile(pos, 99.5))
            if vmax <= vmin:
                vmax = vmin * 10.0
            norm: Any = LogNorm(vmin=vmin, vmax=vmax)
            plot_data = np.where(data > 0.0, data, np.nan)
        else:
            log_scale = False
            vmin = float(finite.min()) if finite.size else 0.0
            vmax = float(finite.max()) if finite.size else 1.0
            if vmax <= vmin:
                vmax = vmin + 1.0
            norm = Normalize(vmin=vmin, vmax=vmax)
            plot_data = data
    else:
        vmin = float(zlim[0]) if (zlim and len(zlim) == 2) else (float(finite.min()) if finite.size else 0.0)
        vmax = float(zlim[1]) if (zlim and len(zlim) == 2 and zlim[1] > vmin) else (float(finite.max()) if finite.size else 1.0)
        if vmax <= vmin:
            vmax = vmin + 1.0
        norm = Normalize(vmin=vmin, vmax=vmax)
        plot_data = data

    fig, ax = plt.subplots(figsize=(5.6, 4.6), dpi=130)
    fig.patch.set_facecolor("#0f141c")
    ax.set_facecolor("#0b0f16")
    cmap_name = colormap if colormap in plt.colormaps() else "viridis"
    im = ax.imshow(
        plot_data,
        origin="lower",
        extent=[xmin, xmax, ymin, ymax],
        aspect="auto",
        cmap=cmap_name,
        norm=norm,
        interpolation="nearest",
    )
    cbar = fig.colorbar(im, ax=ax, pad=0.02, fraction=0.046)
    cbar.set_label(colorbar_label, color="#e2e8f0", fontsize=9)
    cbar.ax.yaxis.set_tick_params(color="#94a3b8", labelcolor="#cbd5e1", labelsize=8)
    ax.set_xlabel(x_label, color="#e2e8f0", fontsize=9)
    ax.set_ylabel(y_label, color="#e2e8f0", fontsize=9)
    ax.set_title(title, color="#f8fafc", fontsize=10, pad=8)
    ax.tick_params(colors="#94a3b8", labelsize=8)
    for spine in ax.spines.values():
        spine.set_color("#334155")
    if on_axes is not None:
        on_axes(fig, ax)
    fig.tight_layout()
    fig.canvas.draw()
    pos = ax.get_position()
    axes_bounds = {
        "left": float(pos.x0),
        "right": float(pos.x1),
        "top": float(1.0 - pos.y1),
        "bottom": float(1.0 - pos.y0),
    }
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=130, facecolor=fig.get_facecolor())
    plt.close(fig)
    return base64.b64encode(buf.getvalue()).decode("ascii"), vmin, vmax, axes_bounds


def _render_matplotlib_1d(
    x_vals: Any,
    y_vals: Any,
    x_label: str,
    y_label: str,
    title: str,
    x_log: bool,
    y_log: bool,
    np: Any,
) -> str:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    x = np.asarray(x_vals, dtype=np.float64)
    y = np.asarray(y_vals, dtype=np.float64)
    mask = np.isfinite(x) & np.isfinite(y)
    if x_log:
        mask &= x > 0
    if y_log:
        mask &= y > 0

    fig, ax = plt.subplots(figsize=(5.6, 4.2), dpi=130)
    fig.patch.set_facecolor("#0f141c")
    ax.set_facecolor("#0b0f16")
    if np.any(mask):
        ax.plot(x[mask], y[mask], color="#38bdf8", linewidth=2.0, marker="o", markersize=3)
    if x_log and np.any(mask):
        ax.set_xscale("log")
    if y_log and np.any(mask):
        ax.set_yscale("log")
    ax.grid(True, color="#1e293b", linestyle="--", linewidth=0.6)
    ax.set_xlabel(x_label, color="#e2e8f0", fontsize=9)
    ax.set_ylabel(y_label, color="#e2e8f0", fontsize=9)
    ax.set_title(title, color="#f8fafc", fontsize=10, pad=8)
    ax.tick_params(colors="#94a3b8", labelsize=8)
    for spine in ax.spines.values():
        spine.set_color("#334155")
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=130, facecolor=fig.get_facecolor())
    plt.close(fig)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _validate_annotations(raw: Any) -> List[str]:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 16:
        raise WorkerError("PLOT_ERROR", "plot annotations must be a list of at most 16 items")
    out: List[str] = []
    for item in raw:
        ann = str(item).strip()
        if ann not in ALLOWED_ANNOTATIONS:
            raise WorkerError("PLOT_ERROR", f"Unsupported plot annotation: {item!r}")
        if ann not in out:
            out.append(ann)
    return out


def _apply_annotations_mpl(
    ax: Any,
    annotations: Sequence[str],
    ds: Any,
    data_source: Any,
    frb: Any,
    img_arr: Any,
    axis: Any,
    bounds: Sequence[float],
    w_units: Any,
    center_arg: Any,
    np: Any,
) -> None:
    """Apply supported plot annotations onto the matplotlib Axes for slice/projection plots."""
    if not annotations:
        return
    xmin, xmax, ymin, ymax = float(bounds[0]), float(bounds[1]), float(bounds[2]), float(bounds[3])
    ax_x_idx, ax_y_idx, ax_x_lbl, ax_y_lbl = _in_plane_axes(axis)
    for ann in annotations:
        if ann == "timestamp":
            if getattr(ds, "cosmological_simulation", False):
                lbl = f"z = {float(getattr(ds, 'current_redshift', 0.0)):.3f}"
            else:
                ct = getattr(ds, "current_time", None)
                lbl = f"t = {float(ct.v):.3g} {ct.units}" if ct is not None else "t = 0"
            ax.text(
                0.03, 0.95, lbl, transform=ax.transAxes,
                color="#f8fafc", fontsize=8, va="top",
                bbox=dict(boxstyle="round,pad=0.2", facecolor="#0f172a", alpha=0.75, edgecolor="#475569"),
            )
        elif ann == "scale":
            span_x = xmax - xmin
            bar_len = span_x * 0.2
            x0 = xmax - span_x * 0.06 - bar_len
            y0 = ymin + (ymax - ymin) * 0.07
            ax.plot([x0, x0 + bar_len], [y0, y0], color="#f8fafc", linewidth=2.2)
            ax.text(
                x0 + 0.5 * bar_len, y0 + (ymax - ymin) * 0.025,
                f"{bar_len:.3g} {w_units}", color="#f8fafc", fontsize=7.5, ha="center", va="bottom",
            )
        elif ann == "contour":
            data = np.asarray(img_arr, dtype=np.float64)
            finite = data[np.isfinite(data)]
            if finite.size > 0 and float(np.max(finite)) > float(np.min(finite)):
                ax.contour(
                    data, levels=5, origin="lower", extent=[xmin, xmax, ymin, ymax],
                    colors="#e2e8f0", linewidths=0.7, alpha=0.65,
                )
        elif ann == "grids":
            from matplotlib.patches import Rectangle
            for g in getattr(ds.index, "grids", [])[:256]:
                le = g.LeftEdge.in_units(w_units).v
                re_ = g.RightEdge.in_units(w_units).v
                ax.add_patch(
                    Rectangle(
                        (float(le[ax_x_idx]), float(le[ax_y_idx])),
                        float(re_[ax_x_idx] - le[ax_x_idx]),
                        float(re_[ax_y_idx] - le[ax_y_idx]),
                        fill=False, edgecolor="#94a3b8", linewidth=0.5, alpha=0.5,
                    )
                )
        elif ann == "sphere":
            from matplotlib.patches import Circle
            cx = float(center_arg[ax_x_idx].in_units(w_units).v) if hasattr(center_arg[ax_x_idx], "in_units") else float(center_arg[ax_x_idx])
            cy = float(center_arg[ax_y_idx].in_units(w_units).v) if hasattr(center_arg[ax_y_idx], "in_units") else float(center_arg[ax_y_idx])
            r = 0.2 * min(abs(xmax - xmin), abs(ymax - ymin))
            ax.add_patch(Circle((cx, cy), r, fill=False, edgecolor="#38bdf8", linewidth=1.1, linestyle="--"))
        elif ann in ("velocity", "magnetic_field"):
            prefix = "velocity" if ann == "velocity" else "magnetic_field"
            fx, fy = ("gas", f"{prefix}_{ax_x_lbl}"), ("gas", f"{prefix}_{ax_y_lbl}")
            known = set(ds.derived_field_list) | set(ds.field_list)
            if fx in known and fy in known:
                vx = np.asarray(frb[fx].v, dtype=np.float64)
                vy = np.asarray(frb[fy].v, dtype=np.float64)
                step = max(1, min(vx.shape) // 16)
                xs = np.linspace(xmin, xmax, vx.shape[1])[::step]
                ys = np.linspace(ymin, ymax, vx.shape[0])[::step]
                ax.quiver(xs, ys, vx[::step, ::step], vy[::step, ::step], color="#f8fafc", alpha=0.7)
        elif ann == "particles":
            px_f, py_f = ("all", f"particle_position_{ax_x_lbl}"), ("all", f"particle_position_{ax_y_lbl}")
            known = set(ds.derived_field_list) | set(ds.field_list)
            if px_f in known and py_f in known:
                px = np.asarray(data_source[px_f].in_units(w_units).v, dtype=np.float64)
                py = np.asarray(data_source[py_f].in_units(w_units).v, dtype=np.float64)
                m = np.isfinite(px) & np.isfinite(py)
                if np.any(m):
                    stride = max(1, int(np.count_nonzero(m)) // 500)
                    ax.scatter(px[m][::stride], py[m][::stride], s=4, c="#fbbf24", alpha=0.7)


def _emit_container_python(node: Dict[str, Any], var_name: str = "ad") -> Tuple[List[str], str]:
    """Emit safe PEP 8 Python lines constructing the container AST."""
    lines: List[str] = []
    counter = [0]

    def _emit_center(n: Dict[str, Any]) -> str:
        c_spec = n.get("center", "c")
        c_units = str(n.get("center_units") or "code_length").strip() or "code_length"
        if isinstance(c_spec, (list, tuple)) and len(c_spec) == 3:
            vals = [float(x) for x in c_spec]
            if c_units != "code_length":
                return f"ds.arr({vals!r}, {c_units!r})"
            return repr(vals)
        return repr(c_spec)

    def _emit(n: Dict[str, Any], target: Optional[str] = None) -> str:
        counter[0] += 1
        name = target or f"reg_{counter[0]}"
        raw_kind = n.get("kind")
        if not isinstance(raw_kind, str) or not raw_kind.strip():
            raise WorkerError(
                "INVALID_CONTAINER",
                "Container node must include a non-empty 'kind' field",
            )
        kind = raw_kind.strip().lower()
        if kind == "all_data":
            lines.append(f"{name} = ds.all_data()")
        elif kind == "sphere":
            c = _emit_center(n)
            r = (float(n.get("radius", 0.25)), str(n.get("radius_units", "code_length")))
            lines.append(f"{name} = ds.sphere({c}, {r!r})")
        elif kind == "disk":
            c = _emit_center(n)
            norm = [float(x) for x in n.get("normal", [0.0, 0.0, 1.0])]
            r = (float(n.get("radius", 0.25)), str(n.get("radius_units", "code_length")))
            h = (float(n.get("height", 0.1)), str(n.get("height_units", "code_length")))
            lines.append(f"{name} = ds.disk({c}, {norm!r}, {r!r}, {h!r})")
        elif kind == "box":
            le = [float(x) for x in n.get("left_edge", [0.25, 0.25, 0.25])]
            re_ = [float(x) for x in n.get("right_edge", [0.75, 0.75, 0.75])]
            units = str(n.get("units", "code_length")).strip()
            if units and units != "code_length":
                lines.append(
                    f"{name} = ds.box(ds.arr({le!r}, {units!r}), ds.arr({re_!r}, {units!r}))"
                )
            else:
                lines.append(f"{name} = ds.box({le!r}, {re_!r})")
        elif kind == "ray":
            sp = [float(x) for x in n.get("start_point", [0.1, 0.5, 0.5])]
            ep = [float(x) for x in n.get("end_point", [0.9, 0.5, 0.5])]
            units = str(n.get("units", "code_length")).strip()
            if units and units != "code_length":
                lines.append(
                    f"{name} = ds.ray(ds.arr({sp!r}, {units!r}), ds.arr({ep!r}, {units!r}))"
                )
            else:
                lines.append(f"{name} = ds.ray({sp!r}, {ep!r})")
        elif kind == "ortho_ray":
            ax = n.get("axis", "x")
            co = [float(x) for x in n.get("coords", [0.5, 0.5])]
            units = str(n.get("units", "code_length")).strip()
            if units and units != "code_length":
                lines.append(
                    f"{name} = ds.ortho_ray({ax!r}, ds.arr({co!r}, {units!r}))"
                )
            else:
                lines.append(f"{name} = ds.ortho_ray({ax!r}, {co!r})")
        elif kind == "cut_region":
            src_var = _emit(n.get("source", {"kind": "all_data"}))
            conds = n.get("conditions", [])
            clauses = []
            for cond in conds:
                ft, fn = _validate_field_tuple(cond.get("field"))
                op = str(cond.get("op", ">"))
                if op not in ALLOWED_COMPARISON_OPS:
                    raise WorkerError("INVALID_CONTAINER", f"Disallowed comparison operator: {op!r}")
                val = _validated_finite_float(cond.get("value", 0.0), "cut_region threshold")
                u = str(cond.get("units", "")).strip()
                if u:
                    clauses.append(f"(obj[{ft!r}, {fn!r}].in_units({u!r}) {op} {val!r})")
                else:
                    clauses.append(f"(obj[{ft!r}, {fn!r}] {op} {val!r})")
            comb = str(n.get("combinator", "and")).lower()
            if comb == "or" and clauses:
                lines.append(f"{name} = {src_var}.cut_region([{' | '.join(clauses)!r}])")
            else:
                lines.append(f"{name} = {src_var}.cut_region({clauses!r})")
        elif kind == "boolean":
            child_vars = [_emit(ch) for ch in n.get("children", [])]
            op = str(n.get("op", "AND")).upper()
            if op in ("AND", "INTERSECTION"):
                expr = " & ".join(child_vars)
            elif op in ("OR", "UNION"):
                expr = " | ".join(child_vars)
            else:
                expr = f"ds.all_data() - {child_vars[0]}" if len(child_vars) == 1 else " - ".join(child_vars)
            lines.append(f"{name} = {expr}")
        else:
            lines.append(f"{name} = ds.all_data()")
        return name

    final_var = _emit(node, var_name)
    return lines, final_var


def generate_reproducible_script(
    dataset_path_label: str,
    container: Dict[str, Any],
    derived_fields: Sequence[Dict[str, Any]],
    plot_spec: Dict[str, Any],
    yt_version: Optional[str] = None,
) -> Tuple[str, Dict[str, Any]]:
    """Generate a deterministic, injection-safe PEP 8 `import yt` script and .ipynb JSON."""
    safe_yt_ver = re.sub(r"[\r\n\"]+", " ", str(yt_version or "4.x")).strip() or "4.x"
    lines: List[str] = [
        '"""Reproducible yt analysis script exported by HaloSight Native yt Workbench.',
        "",
        "Citation: Turk et al. (2011), ApJS, 192, 9 (doi:10.1088/0067-0049/192/1/9)",
        f"yt version: {safe_yt_ver}",
        '"""',
        "",
        "import numpy as np",
        "import unyt",
        "import yt",
        "",
        f"ds = yt.load({dataset_path_label!r})",
        "",
    ]

    if derived_fields:
        lines.append("# User-defined Derived Fields")
        for df in derived_fields:
            ft = str(df.get("ftype", "gas"))
            fn = str(df.get("name", "custom_field"))
            units = str(df.get("units", "dimensionless"))
            stype = str(df.get("sampling_type", "local"))
            formula = str(df.get("formula", "1.0"))
            aliases = df.get("aliases", {})
            if not isinstance(aliases, dict):
                raise WorkerError("INVALID_FIELD", "Derived field aliases must be a dict")
            validated_aliases: Dict[str, Tuple[str, str]] = {}
            for alias, fspec in aliases.items():
                if not isinstance(alias, str) or not ALIAS_IDENT_RE.match(alias):
                    raise WorkerError("INVALID_FIELD", f"Invalid alias name: {alias!r}")
                validated_aliases[alias] = _validate_field_tuple(fspec)
            validate_derived_field_ast(formula, list(validated_aliases.keys()))
            lines.append(
                f"@yt.derived_field(name=({ft!r}, {fn!r}), units={units!r}, "
                f"sampling_type={stype!r}, force_override=True)"
            )
            safe_fn = re.sub(r"[^A-Za-z0-9_]", "_", fn)
            lines.append(f"def _{safe_fn}(field, data):")
            for alias, (aft, afn) in validated_aliases.items():
                lines.append(f"    {alias} = data[({aft!r}, {afn!r})]")
            lines.append("    k_B, m_p, m_e = unyt.kb_cgs, unyt.mp_cgs, unyt.me_cgs")
            lines.append("    G, c, M_sun = unyt.G_cgs, unyt.c_cgs, unyt.Msun_cgs")
            lines.append("    Z_sun, pi = unyt.unyt_quantity(0.0127, 'dimensionless'), np.pi")
            lines.append("    rho_0 = unyt.unyt_quantity(1e-28, 'g/cm**3')")
            lines.append("    abs, sqrt, exp, log, log10, log2 = np.abs, np.sqrt, np.exp, np.log, np.log10, np.log2")
            lines.append("    sin, cos, tan, arcsin, arccos, arctan, arctan2 = np.sin, np.cos, np.tan, np.arcsin, np.arccos, np.arctan, np.arctan2")
            lines.append("    minimum, maximum, clip, where = np.minimum, np.maximum, np.clip, np.where")
            lines.append(f"    _res = {formula}")
            lines.append("    if hasattr(_res, 'to'):")
            lines.append(f"        return _res.to({units!r})")
            lines.append(f"    return data.ds.arr(_res, 'dimensionless').to({units!r})")
            lines.append("")

    c_lines, c_var = _emit_container_python(container, "data_source")
    lines.append("# Data Container")
    lines.extend(c_lines)
    lines.append("")

    mode = str(plot_spec.get("mode", "slice")).lower()
    field = tuple(plot_spec.get("field", ["gas", "density"]))
    axis = plot_spec.get("axis", "z")
    cmap = str(plot_spec.get("colormap", "viridis"))
    log_scale = bool(plot_spec.get("log_scale", True))
    weight_field = plot_spec.get("weight_field")
    method = str(plot_spec.get("method", "integrate"))

    annotations = [str(a).strip() for a in (plot_spec.get("annotations") or []) if str(a).strip() in ALLOWED_ANNOTATIONS]

    def _emit_annotations(target_lines: List[str]) -> None:
        for ann in annotations:
            if ann == "grids":
                target_lines.append("p.annotate_grids()")
            elif ann == "velocity":
                target_lines.append("p.annotate_velocity()")
            elif ann == "magnetic_field":
                target_lines.append("p.annotate_magnetic_field()")
            elif ann == "particles":
                target_lines.append("p.annotate_particles(1.0)")
            elif ann == "timestamp":
                target_lines.append("p.annotate_timestamp()")
            elif ann == "scale":
                target_lines.append("p.annotate_scale()")
            elif ann == "sphere":
                target_lines.append("p.annotate_sphere(ds.domain_center, radius=(0.2, 'unitary'))")
            elif ann == "contour":
                target_lines.append(f"p.annotate_contour({field!r})")

    lines.append(f"# Plot / Product ({mode})")
    if mode == "slice":
        lines.append(
            f"p = yt.SlicePlot(ds, {axis!r}, {field!r}, data_source={c_var})"
        )
        lines.append(f"p.set_cmap({field!r}, {cmap!r})")
        lines.append(f"p.set_log({field!r}, {log_scale!r})")
        _emit_annotations(lines)
        lines.append("p.save('halosight_yt_slice.png')")
    elif mode == "projection":
        wf_arg = f", weight_field={tuple(weight_field)!r}" if weight_field else ""
        lines.append(
            f"p = yt.ProjectionPlot(ds, {axis!r}, {field!r}, data_source={c_var}"
            f"{wf_arg}, method={method!r})"
        )
        lines.append(f"p.set_cmap({field!r}, {cmap!r})")
        lines.append(f"p.set_log({field!r}, {log_scale!r})")
        _emit_annotations(lines)
        lines.append("p.save('halosight_yt_projection.png')")
    elif mode == "profile_1d":
        x_field = tuple(plot_spec.get("x_field", ["index", "radius"]))
        n_bins = int(plot_spec.get("n_bins", 64))
        wf_arg = f", weight_field={tuple(weight_field)!r}" if weight_field else ""
        lines.append(
            f"prof = yt.create_profile({c_var}, {x_field!r}, [{field!r}], "
            f"n_bins={n_bins!r}{wf_arg})"
        )
        lines.append("p = yt.ProfilePlot.from_profiles([prof])")
        lines.append("p.save('halosight_yt_profile1d.png')")
    elif mode == "phase_2d":
        x_field = tuple(plot_spec.get("x_field", ["gas", "density"]))
        y_field = tuple(plot_spec.get("y_field", ["gas", "temperature"]))
        z_field = tuple(plot_spec.get("z_field", ["gas", "mass"]))
        n_bins = int(plot_spec.get("n_bins", 64))
        lines.append(
            f"p = yt.PhasePlot({c_var}, {x_field!r}, {y_field!r}, [{z_field!r}], "
            f"x_bins={n_bins!r}, y_bins={n_bins!r})"
        )
        lines.append(f"p.set_cmap({z_field!r}, {cmap!r})")
        lines.append("p.save('halosight_yt_phase2d.png')")
    elif mode == "particle":
        ptype = str(plot_spec.get("ptype", "all"))
        _, _, ax_x_lbl, ax_y_lbl = _in_plane_axes(axis)
        lines.append(
            f"p = yt.ParticlePlot(ds, ({ptype!r}, 'particle_position_{ax_x_lbl}'), "
            f"({ptype!r}, 'particle_position_{ax_y_lbl}'), data_source={c_var})"
        )
        lines.append("p.save('halosight_yt_particle.png')")
    else:
        lines.append(f"vals = {c_var}[{field!r}]")
        lines.append("print('Count:', vals.size, 'Min:', vals.min(), 'Max:', vals.max(), 'Mean:', vals.mean())")

    script = "\n".join(lines) + "\n"

    notebook = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python", "version": "3.11"},
        },
        "cells": [
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "# HaloSight Native yt Workbench Export\n",
                    f"Dataset: `{dataset_path_label}` | Mode: `{mode}`\n",
                ],
            },
            {
                "cell_type": "code",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": [line + "\n" for line in script.splitlines()],
            },
        ],
    }
    return script, notebook


# ---------------------------------------------------------------------------
# Persistent Worker State (LRU Dataset Cache + RPC Dispatcher)
# ---------------------------------------------------------------------------


class YtWorkbenchWorker:
    def __init__(self, lru_capacity: int = LRU_CAPACITY) -> None:
        self.lru_capacity = lru_capacity
        self._datasets: "collections.OrderedDict[str, Tuple[Any, str, str]]" = (
            collections.OrderedDict()
        )
        self._user_derived_fields: Dict[str, List[Tuple[str, str]]] = {}
        raw_max_rss = os.environ.get("CGS_YT_MAX_RSS_MB", str(DEFAULT_MAX_RSS_MB)).strip()
        try:
            parsed_rss = int(raw_max_rss)
            self.max_rss_mb = parsed_rss if parsed_rss > 0 else DEFAULT_MAX_RSS_MB
        except ValueError:
            self.max_rss_mb = DEFAULT_MAX_RSS_MB

    def _evict_if_needed(self) -> None:
        while len(self._datasets) >= self.lru_capacity:
            old_id, (old_ds, _, _) = self._datasets.popitem(last=False)
            self._user_derived_fields.pop(old_id, None)
            with contextlib.suppress(Exception):
                old_ds.close()
            gc.collect()
        if _get_rss_mb() > self.max_rss_mb and len(self._datasets) > 1:
            old_id, (old_ds, _, _) = self._datasets.popitem(last=False)
            self._user_derived_fields.pop(old_id, None)
            with contextlib.suppress(Exception):
                old_ds.close()
            gc.collect()

    def _dataset_key(self, canonical: Path) -> str:
        h = hashlib.sha256()
        st = canonical.stat()
        h.update(f"{canonical}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8"))
        if canonical.is_dir():
            for child in sorted(canonical.iterdir(), key=lambda p: p.name)[:64]:
                with contextlib.suppress(OSError):
                    cst = child.stat()
                    h.update(f"|{child.name}:{cst.st_mtime_ns}:{cst.st_size}".encode("utf-8"))
        elif canonical.parent.is_dir():
            for sib in sorted(canonical.parent.iterdir(), key=lambda p: p.name)[:64]:
                if sib.name.startswith(canonical.stem) or sib.name in ("Header", "Level_0"):
                    with contextlib.suppress(OSError):
                        sst = sib.stat()
                        h.update(f"|{sib.name}:{sst.st_mtime_ns}:{sst.st_size}".encode("utf-8"))
        return h.hexdigest()[:16]

    def register_dataset_instance(
        self, dataset_id: str, ds: Any, label: str, export_path: Optional[str] = None
    ) -> None:
        """Register an in-memory yt dataset (useful for tests & uniform grids)."""
        self._evict_if_needed()
        self._datasets[dataset_id] = (ds, label, export_path if export_path is not None else label)
        self._datasets.move_to_end(dataset_id)

    def _extract_metadata(self, dataset_id: str, ds: Any, label: str) -> Dict[str, Any]:
        frontend_cls = type(ds).__name__
        sim_code = _sim_code_label_from_frontend(frontend_cls)

        try:
            le_vals = [float(x) for x in ds.domain_left_edge.v]
            le_units = str(ds.domain_left_edge.units)
        except Exception:
            le_vals, le_units = [0.0, 0.0, 0.0], "code_length"
        try:
            re_vals = [float(x) for x in ds.domain_right_edge.v]
            re_units = str(ds.domain_right_edge.units)
        except Exception:
            re_vals, re_units = [1.0, 1.0, 1.0], "code_length"

        try:
            width_kpc = [float(x) for x in ds.domain_width.in_units("kpc").v]
            center_kpc = [float(x) for x in ds.domain_center.in_units("kpc").v]
        except Exception:
            width_kpc = [re_vals[i] - le_vals[i] for i in range(3)]
            center_kpc = [0.5 * (le_vals[i] + re_vals[i]) for i in range(3)]

        try:
            ct_val = float(ds.current_time.v)
            ct_units = str(ds.current_time.units)
        except Exception:
            ct_val, ct_units = 0.0, "code_time"

        cosmo = bool(getattr(ds, "cosmological_simulation", 0))
        redshift = (
            float(getattr(ds, "current_redshift", 0.0)) if cosmo else None
        )

        field_list = [[str(a), str(b)] for (a, b) in getattr(ds, "field_list", [])]
        derived_list = [
            [str(a), str(b)] for (a, b) in getattr(ds, "derived_field_list", [])
        ]
        # Build concise field catalog (up to 250 fields, prioritizing gas/index)
        field_catalog: List[Dict[str, Any]] = []
        raw_set = set(getattr(ds, "field_list", []))
        prioritized = sorted(
            getattr(ds, "derived_field_list", []),
            key=lambda pair: (0 if pair[0] == "gas" else (1 if pair[0] == "index" else 2), pair[0], pair[1]),
        )
        for ft, fn in prioritized[:250]:
            finfo = ds.field_info.get((ft, fn))
            units_str = str(finfo.units) if finfo is not None and finfo.units else "dimensionless"
            stype = str(getattr(finfo, "sampling_type", "cell")) if finfo is not None else "cell"
            field_catalog.append(
                {
                    "ftype": str(ft),
                    "name": str(fn),
                    "units": units_str,
                    "sampling_type": stype,
                    "is_derived": (ft, fn) not in raw_set,
                }
            )

        particle_types = [str(p) for p in getattr(ds, "particle_types", [])]
        particle_counts: Dict[str, int] = {}
        raw_counts = getattr(ds, "particle_type_counts", None)
        if isinstance(raw_counts, dict):
            for k, v in raw_counts.items():
                with contextlib.suppress(Exception):
                    particle_counts[str(k)] = int(v)

        max_level = None
        num_grids = None
        idx = getattr(ds, "index", None)
        if idx is not None:
            with contextlib.suppress(Exception):
                max_level = int(getattr(idx, "max_level", 0))
            with contextlib.suppress(Exception):
                num_grids = int(getattr(idx, "num_grids", 0))

        return {
            "dataset_id": dataset_id,
            "engine_mode": "upstream",
            "basename": label,
            "frontend": frontend_cls,
            "sim_code_label": sim_code,
            "dimensionality": int(getattr(ds, "dimensionality", 3)),
            "geometry": str(getattr(ds, "geometry", "cartesian")),
            "cosmological_simulation": cosmo,
            "current_redshift": redshift,
            "current_time": {"value": ct_val, "units": ct_units},
            "domain_left_edge": {"values": le_vals, "units": le_units},
            "domain_right_edge": {"values": re_vals, "units": re_units},
            "domain_width_kpc": width_kpc,
            "domain_center_kpc": center_kpc,
            "field_list": field_list[:250],
            "derived_field_list": derived_list[:250],
            "field_catalog": field_catalog,
            "particle_types": particle_types,
            "particle_counts": particle_counts,
            "amr_stats": {"max_level": max_level, "num_grids": num_grids},
        }

    def op_status(self) -> Dict[str, Any]:
        yt_ver = _pkg_version("yt")
        unyt_ver = _pkg_version("unyt")
        return {
            "yt_available": yt_ver is not None,
            "unyt_available": unyt_ver is not None,
            "engine_mode": "upstream" if yt_ver is not None else "unavailable",
            "yt_version": yt_ver,
            "unyt_version": unyt_ver,
            "python_executable": Path(sys.executable).name,
            "loaded_datasets": len(self._datasets),
            "rss_mb": _get_rss_mb(),
            "supported_frontends": SUPPORTED_FRONTENDS,
            "install_command": "pip install yt unyt",
        }

    def op_load(self, params: Dict[str, Any]) -> Dict[str, Any]:
        yt, _, _ = _ensure_yt()
        raw_path = params.get("path", "")
        allowed_roots = params.get("allowed_roots")
        canonical = validate_confined_path(raw_path, allowed_roots)
        ds_id = self._dataset_key(canonical)
        export_path = str(canonical)
        label = _sanitize_path_label(export_path)

        if ds_id in self._datasets:
            self._datasets.move_to_end(ds_id)
            ds, cached_label, _ = self._datasets[ds_id]
            return self._extract_metadata(ds_id, ds, cached_label)

        self._evict_if_needed()
        try:
            with contextlib.redirect_stdout(sys.stderr):
                ds = yt.load(export_path)
                # Touch index/field_list eagerly so metadata is complete
                _ = ds.field_list
        except Exception as exc:
            raise WorkerError(
                "LOAD_FAILED",
                f"yt.load('{label}') failed: {exc}",
            ) from exc

        self._datasets[ds_id] = (ds, label, export_path)
        return self._extract_metadata(ds_id, ds, label)

    def op_close(self, params: Dict[str, Any]) -> Dict[str, Any]:
        raw_id = params.get("dataset_id", "")
        if raw_id is not None and not isinstance(raw_id, str):
            raise WorkerError("BAD_JSON", "dataset_id must be a string")
        ds_id = (raw_id or "").strip()
        if ds_id in self._datasets:
            ds, _, _ = self._datasets.pop(ds_id)
            self._user_derived_fields.pop(ds_id, None)
            with contextlib.suppress(Exception):
                ds.close()
            gc.collect()
            return {"closed": True, "dataset_id": ds_id}
        return {"closed": False, "dataset_id": ds_id}

    def op_execute(self, params: Dict[str, Any]) -> Dict[str, Any]:
        yt, unyt, np = _ensure_yt()

        raw_id = params.get("dataset_id", "")
        if raw_id is not None and not isinstance(raw_id, str):
            raise WorkerError("BAD_JSON", "dataset_id must be a string")
        ds_id = (raw_id or "").strip()
        ds: Any = None
        label = "dataset"
        export_path = "dataset"
        if ds_id and ds_id in self._datasets:
            self._datasets.move_to_end(ds_id)
            ds, label, export_path = self._datasets[ds_id]
        elif params.get("path"):
            meta = self.op_load(
                {
                    "path": params["path"],
                    "allowed_roots": params.get("allowed_roots"),
                }
            )
            ds_id = meta["dataset_id"]
            ds, label, export_path = self._datasets[ds_id]
        else:
            raise WorkerError(
                "LOAD_FAILED",
                "Either a loaded dataset_id or a confined local path must be provided",
            )

        raw_derived = params.get("derived_fields")
        if raw_derived is not None and not isinstance(raw_derived, (list, tuple)):
            raise WorkerError("INVALID_FIELD", "derived_fields must be a list")
        derived_fields = list(raw_derived) if raw_derived is not None else []
        prev_user_fields = self._user_derived_fields.get(ds_id, [])
        # Validate new derived fields against non-user built-in/on-disk fields before mutating ds.
        registered_fields = _register_derived_fields(
            ds, derived_fields, unyt, np, user_fields=prev_user_fields
        )
        next_keys = {(r["field"][0], r["field"][1]) for r in registered_fields}
        for stale_key in prev_user_fields:
            if stale_key not in next_keys:
                with contextlib.suppress(Exception):
                    ds.field_info.pop(stale_key, None)
                with contextlib.suppress(Exception):
                    if stale_key in ds.derived_field_list:
                        ds.derived_field_list.remove(stale_key)
        self._user_derived_fields[ds_id] = [
            (r["field"][0], r["field"][1]) for r in registered_fields
        ]

        container_ast = params.get("container")
        if container_ast is None:
            container_ast = {"kind": "all_data"}
        _validate_container_ast_limits(container_ast)
        data_source = _build_container(ds, container_ast, unyt)

        raw_plot = params.get("plot")
        if raw_plot is not None and not isinstance(raw_plot, dict):
            raise WorkerError("PLOT_ERROR", "plot specification must be a JSON object")
        plot_spec = raw_plot if raw_plot is not None else {}
        mode = str(plot_spec.get("mode", "slice")).strip().lower()
        if mode not in (
            "slice",
            "projection",
            "profile_1d",
            "phase_2d",
            "particle",
            "volume_stats",
        ):
            raise WorkerError("PLOT_ERROR", f"Unsupported plot mode: {mode!r}")
        annotations = _validate_annotations(plot_spec.get("annotations"))
        if annotations and mode not in ("slice", "projection"):
            raise WorkerError(
                "PLOT_ERROR",
                f"Plot annotations are only supported for slice and projection modes, not {mode!r}",
            )

        field = _validate_field_tuple(plot_spec.get("field", ["gas", "density"]))
        known_fields = set(ds.derived_field_list) | set(ds.field_list)
        if field not in known_fields:
            raise WorkerError(
                "INVALID_FIELD", f"Field {field!r} is not available on this dataset"
            )

        axis = plot_spec.get("axis", "z")
        if isinstance(axis, bool) or axis not in ("x", "y", "z", 0, 1, 2):
            raise WorkerError("PLOT_ERROR", f"Invalid plot axis: {axis!r}")
        colormap = str(plot_spec.get("colormap", "viridis")).strip() or "viridis"
        log_scale = bool(plot_spec.get("log_scale", True))
        zlim = plot_spec.get("zlim")
        if zlim is not None:
            if not isinstance(zlim, (list, tuple)) or len(zlim) != 2:
                raise WorkerError("PLOT_ERROR", "zlim must be a 2-element [min, max] array")
            z_lo = _validated_finite_float(zlim[0], "zlim[0]", code="PLOT_ERROR")
            z_hi = _validated_finite_float(zlim[1], "zlim[1]", code="PLOT_ERROR")
            if z_hi <= z_lo:
                raise WorkerError("PLOT_ERROR", "zlim[1] must be greater than zlim[0]")
            zlim = [z_lo, z_hi]
        resolution = _validated_bounded_int(plot_spec.get("resolution", 256), "resolution", 64, 1024)
        n_bins = _validated_bounded_int(plot_spec.get("n_bins", 64), "n_bins", 8, 256)
        weight_field = (
            _validate_field_tuple(plot_spec["weight_field"])
            if plot_spec.get("weight_field")
            else None
        )
        method = str(plot_spec.get("method", "integrate")).strip().lower()
        if method not in ("integrate", "mip", "sum"):
            raise WorkerError("PLOT_ERROR", f"Invalid projection method: {method!r}")

        width_val = plot_spec.get("width")
        width_units = str(plot_spec.get("width_units", "code_length")).strip() or "code_length"
        if width_val is not None:
            wv = _validated_finite_float(width_val, "plot width", code="PLOT_ERROR")
            if wv <= 0.0:
                raise WorkerError("PLOT_ERROR", "plot width must be positive")
            width_arg = (wv, width_units)
        else:
            width_arg = None
        center_arg = (
            _resolve_center(ds, plot_spec.get("center"), plot_spec.get("center_units"), fallback_field=field)
            if plot_spec.get("center") is not None
            else ds.domain_center
        )
        ax_x_idx, ax_y_idx, ax_x_lbl, ax_y_lbl = _in_plane_axes(axis)

        png_base64: Optional[str] = None
        frb_payload: Optional[Dict[str, Any]] = None
        profile_payload: Optional[Dict[str, Any]] = None
        stats_payload: Optional[Dict[str, Any]] = None

        with contextlib.redirect_stdout(sys.stderr):
            if mode == "slice":
                slc = ds.slice(axis, center_arg[0 if axis in ("x", 0) else (1 if axis in ("y", 1) else 2)], data_source=data_source)
                if width_arg is None:
                    w: Any = (ds.domain_width[ax_x_idx], ds.domain_width[ax_y_idx])
                    w_units = ds.domain_width.units
                else:
                    w = ds.quan(width_arg[0], width_arg[1])
                    w_units = w.units
                frb = slc.to_frb(w, resolution, center=center_arg)
                img = frb[field]
                z_units = str(img.units)
                bounds = [float(b.in_units(w_units).v) for b in frb.bounds]
                png_base64, vmin, vmax, axes_bounds = _render_matplotlib_2d(
                    img.v,
                    bounds[0],
                    bounds[1],
                    bounds[2],
                    bounds[3],
                    f"{ax_x_lbl} [{w_units}]",
                    f"{ax_y_lbl} [{w_units}]",
                    f"{field[1]} [{z_units}]",
                    f"Slice ({axis}) {field[0]}:{field[1]}",
                    colormap,
                    log_scale,
                    zlim,
                    np,
                    on_axes=lambda _fig, ax_obj: _apply_annotations_mpl(
                        ax_obj, annotations, ds, data_source, frb, img.v, axis, bounds, w_units, center_arg, np
                    ),
                )
                down = _downsample_2d(img.v, np)
                frb_payload = {
                    "width": len(down[0]) if down else 0,
                    "height": len(down),
                    "values": down,
                    "xmin": bounds[0],
                    "xmax": bounds[1],
                    "ymin": bounds[2],
                    "ymax": bounds[3],
                    "x_label": ax_x_lbl,
                    "y_label": ax_y_lbl,
                    "x_units": str(w_units),
                    "y_units": str(w_units),
                    "z_units": z_units,
                    "vmin": vmin,
                    "vmax": vmax,
                    "log_scale": log_scale,
                    "axes_bounds": axes_bounds,
                }

            elif mode == "projection":
                yt_method = "max" if method == "mip" else method
                proj = ds.proj(
                    field,
                    axis,
                    weight_field=weight_field,
                    data_source=data_source,
                    method=yt_method,
                )
                if width_arg is None:
                    w = (ds.domain_width[ax_x_idx], ds.domain_width[ax_y_idx])
                    w_units = ds.domain_width.units
                else:
                    w = ds.quan(width_arg[0], width_arg[1])
                    w_units = w.units
                frb = proj.to_frb(w, resolution, center=center_arg)
                img = frb[field]
                z_units = str(img.units)
                bounds = [float(b.in_units(w_units).v) for b in frb.bounds]
                png_base64, vmin, vmax, axes_bounds = _render_matplotlib_2d(
                    img.v,
                    bounds[0],
                    bounds[1],
                    bounds[2],
                    bounds[3],
                    f"{ax_x_lbl} [{w_units}]",
                    f"{ax_y_lbl} [{w_units}]",
                    f"{field[1]} [{z_units}]",
                    f"Projection ({method}, {axis}) {field[0]}:{field[1]}",
                    colormap,
                    log_scale,
                    zlim,
                    np,
                    on_axes=lambda _fig, ax_obj: _apply_annotations_mpl(
                        ax_obj, annotations, ds, data_source, frb, img.v, axis, bounds, w_units, center_arg, np
                    ),
                )
                down = _downsample_2d(img.v, np)
                frb_payload = {
                    "width": len(down[0]) if down else 0,
                    "height": len(down),
                    "values": down,
                    "xmin": bounds[0],
                    "xmax": bounds[1],
                    "ymin": bounds[2],
                    "ymax": bounds[3],
                    "x_label": ax_x_lbl,
                    "y_label": ax_y_lbl,
                    "x_units": str(w_units),
                    "y_units": str(w_units),
                    "z_units": z_units,
                    "vmin": vmin,
                    "vmax": vmax,
                    "log_scale": log_scale,
                    "axes_bounds": axes_bounds,
                }

            elif mode == "profile_1d":
                x_field = _validate_field_tuple(
                    plot_spec.get("x_field", ["index", "radius"])
                )
                if x_field not in known_fields:
                    raise WorkerError(
                        "INVALID_FIELD", f"x_field {x_field!r} not found on dataset"
                    )
                x_log = bool(plot_spec.get("x_log", True))
                y_log = bool(plot_spec.get("y_log", log_scale))
                prof = yt.create_profile(
                    data_source,
                    x_field,
                    [field],
                    n_bins=n_bins,
                    weight_field=weight_field,
                    logs={x_field: x_log},
                )
                x_centers = [float(v) if math.isfinite(float(v)) else None for v in prof.x.v]
                x_edges = [float(v) if math.isfinite(float(v)) else None for v in prof.x_bins.v]
                y_vals = [float(v) if math.isfinite(float(v)) else None for v in prof[field].v]
                std_map = getattr(prof, "standard_deviation", None)
                if std_map is not None and field in std_map:
                    y_std = [
                        float(v) if math.isfinite(float(v)) else None
                        for v in std_map[field].v
                    ]
                else:
                    y_std = [None for _ in y_vals]
                png_base64 = _render_matplotlib_1d(
                    prof.x.v,
                    prof[field].v,
                    f"{x_field[1]} [{prof.x.units}]",
                    f"{field[1]} [{prof[field].units}]",
                    f"1D Profile: {field[1]} vs {x_field[1]}",
                    x_log,
                    y_log,
                    np,
                )
                profile_payload = {
                    "x_centers": x_centers,
                    "x_edges": x_edges,
                    "x_label": x_field[1],
                    "x_units": str(prof.x.units),
                    "y_values": y_vals,
                    "y_std": y_std,
                    "y_label": field[1],
                    "y_units": str(prof[field].units),
                }

            elif mode == "phase_2d":
                x_field = _validate_field_tuple(
                    plot_spec.get("x_field", ["gas", "density"])
                )
                y_field = _validate_field_tuple(
                    plot_spec.get("y_field", ["gas", "temperature"])
                )
                z_field = _validate_field_tuple(
                    plot_spec.get("z_field", field)
                )
                for fk in (x_field, y_field, z_field):
                    if fk not in known_fields:
                        raise WorkerError(
                            "INVALID_FIELD", f"Field {fk!r} not found on dataset"
                        )
                x_log = bool(plot_spec.get("x_log", True))
                y_log = bool(plot_spec.get("y_log", True))
                prof = yt.create_profile(
                    data_source,
                    [x_field, y_field],
                    [z_field],
                    n_bins=(n_bins, n_bins),
                    weight_field=weight_field,
                    logs={x_field: x_log, y_field: y_log},
                )
                mat = prof[z_field].v.T  # (ny, nx)
                x_edges = prof.x_bins.v
                y_edges = prof.y_bins.v
                xmin = float(np.log10(x_edges[0])) if x_log and x_edges[0] > 0 else float(x_edges[0])
                xmax = float(np.log10(x_edges[-1])) if x_log and x_edges[-1] > 0 else float(x_edges[-1])
                ymin = float(np.log10(y_edges[0])) if y_log and y_edges[0] > 0 else float(y_edges[0])
                ymax = float(np.log10(y_edges[-1])) if y_log and y_edges[-1] > 0 else float(y_edges[-1])
                x_lbl = f"log10({x_field[1]}) [{prof.x.units}]" if x_log else f"{x_field[1]} [{prof.x.units}]"
                y_lbl = f"log10({y_field[1]}) [{prof.y.units}]" if y_log else f"{y_field[1]} [{prof.y.units}]"
                png_base64, vmin, vmax, axes_bounds = _render_matplotlib_2d(
                    mat,
                    xmin,
                    xmax,
                    ymin,
                    ymax,
                    x_lbl,
                    y_lbl,
                    f"{z_field[1]} [{prof[z_field].units}]",
                    f"2D Phase: {x_field[1]} vs {y_field[1]}",
                    colormap,
                    log_scale,
                    zlim,
                    np,
                )
                down = _downsample_2d(mat, np)
                frb_payload = {
                    "width": len(down[0]) if down else 0,
                    "height": len(down),
                    "values": down,
                    "xmin": xmin,
                    "xmax": xmax,
                    "ymin": ymin,
                    "ymax": ymax,
                    "x_label": f"log10({x_field[1]})" if x_log else x_field[1],
                    "y_label": f"log10({y_field[1]})" if y_log else y_field[1],
                    "x_units": str(prof.x.units),
                    "y_units": str(prof.y.units),
                    "z_units": str(prof[z_field].units),
                    "vmin": vmin,
                    "vmax": vmax,
                    "log_scale": log_scale,
                    "axes_bounds": axes_bounds,
                }

            elif mode == "particle":
                ptype = str(plot_spec.get("ptype", "all")).strip() or "all"
                px_field = (ptype, f"particle_position_{ax_x_lbl}")
                py_field = (ptype, f"particle_position_{ax_y_lbl}")
                if px_field not in known_fields or py_field not in known_fields:
                    raise WorkerError(
                        "PLOT_ERROR",
                        f"Dataset has no particle positions for particle type '{ptype}'",
                    )
                px = np.asarray(data_source[px_field].v, dtype=np.float64)
                py = np.asarray(data_source[py_field].v, dtype=np.float64)
                finite_mask = np.isfinite(px) & np.isfinite(py)
                px = px[finite_mask]
                py = py[finite_mask]
                if px.size == 0:
                    raise WorkerError(
                        "PLOT_ERROR", f"No finite particles found for type '{ptype}' in container"
                    )
                hist, xedges, yedges = np.histogram2d(px, py, bins=n_bins)
                mat = hist.T
                png_base64, vmin, vmax, axes_bounds = _render_matplotlib_2d(
                    mat,
                    float(xedges[0]),
                    float(xedges[-1]),
                    float(yedges[0]),
                    float(yedges[-1]),
                    f"{ax_x_lbl} [{data_source[px_field].units}]",
                    f"{ax_y_lbl} [{data_source[py_field].units}]",
                    f"{ptype} count",
                    f"Particle Map ({ptype}, {axis}, N={px.size})",
                    colormap,
                    log_scale,
                    zlim,
                    np,
                )
                down = _downsample_2d(mat, np)
                frb_payload = {
                    "width": len(down[0]) if down else 0,
                    "height": len(down),
                    "values": down,
                    "xmin": float(xedges[0]),
                    "xmax": float(xedges[-1]),
                    "ymin": float(yedges[0]),
                    "ymax": float(yedges[-1]),
                    "x_label": px_field[1],
                    "y_label": py_field[1],
                    "x_units": str(data_source[px_field].units),
                    "y_units": str(data_source[py_field].units),
                    "z_units": "count",
                    "vmin": vmin,
                    "vmax": vmax,
                    "log_scale": log_scale,
                    "axes_bounds": axes_bounds,
                }

            # Compute volume_stats (always for volume_stats mode, and fast summary)
            if mode == "volume_stats":
                arr = data_source[field]
                vals = np.asarray(arr.v, dtype=np.float64)
                finite = vals[np.isfinite(vals)]
                if finite.size == 0:
                    raise WorkerError(
                        "PLOT_ERROR",
                        f"Selected container contains zero finite cells for field {field!r}",
                    )
                total_mass_msun = None
                if ("gas", "mass") in known_fields:
                    with contextlib.suppress(Exception):
                        total_mass_msun = float(
                            data_source[("gas", "mass")].in_units("Msun").sum().v
                        )
                volume_kpc3 = None
                if ("index", "cell_volume") in known_fields:
                    with contextlib.suppress(Exception):
                        volume_kpc3 = float(
                            data_source[("index", "cell_volume")].in_units("kpc**3").sum().v
                        )

                pos = finite[finite > 0.0]
                if log_scale and pos.size > 0:
                    h_counts, h_edges = np.histogram(np.log10(pos), bins=min(n_bins, 64))
                    centers = 0.5 * (h_edges[:-1] + h_edges[1:])
                    png_base64 = _render_matplotlib_1d(
                        centers,
                        h_counts.astype(float),
                        f"log10({field[1]}) [{arr.units}]",
                        "Cell Count",
                        f"Volume Distribution: {field[0]}:{field[1]} (N={finite.size})",
                        False,
                        False,
                        np,
                    )
                else:
                    h_counts, h_edges = np.histogram(finite, bins=min(n_bins, 64))
                    centers = 0.5 * (h_edges[:-1] + h_edges[1:])
                    png_base64 = _render_matplotlib_1d(
                        centers,
                        h_counts.astype(float),
                        f"{field[1]} [{arr.units}]",
                        "Cell Count",
                        f"Volume Distribution: {field[0]}:{field[1]} (N={finite.size})",
                        False,
                        False,
                        np,
                    )

                stats_payload = {
                    "cell_count": int(finite.size),
                    "total_mass_msun": total_mass_msun,
                    "volume_kpc3": volume_kpc3,
                    "field_min": float(np.min(finite)),
                    "field_max": float(np.max(finite)),
                    "field_mean": float(np.mean(finite)),
                    "field_median": float(np.median(finite)),
                    "field_std": float(np.std(finite)),
                    "field_units": str(arr.units),
                    "histogram_edges": [float(e) for e in h_edges],
                    "histogram_counts": [int(c) for c in h_counts],
                }

        yt_ver = _pkg_version("yt")
        python_script, notebook_json = generate_reproducible_script(
            export_path, container_ast, derived_fields, plot_spec, yt_ver
        )

        return {
            "dataset_id": ds_id,
            "engine_mode": "upstream",
            "mode": mode,
            "field": list(field),
            "annotations": annotations,
            "registered_derived_fields": registered_fields,
            "png_base64": png_base64,
            "frb": frb_payload,
            "profile_1d": profile_payload,
            "volume_stats": stats_payload,
            "python_script": python_script,
            "notebook_json": notebook_json,
        }

    def handle_request(self, req: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(req, dict):
            return {
                "id": "",
                "ok": False,
                "elapsed_ms": 0.0,
                "error": {"code": "BAD_JSON", "message": "Request must be a JSON object"},
            }
        raw_req_id = req.get("id", "")
        req_id = "" if raw_req_id is None else str(raw_req_id)
        raw_op = req.get("op", "")
        t0 = time.monotonic()
        try:
            if not isinstance(raw_op, str):
                raise WorkerError("UNKNOWN_OP", f"Unsupported worker op: {raw_op!r}")
            op = raw_op.strip().lower()
            raw_params = req.get("params")
            if raw_params is None:
                params: Dict[str, Any] = {}
            elif not isinstance(raw_params, dict):
                raise WorkerError("BAD_JSON", "Request 'params' must be a JSON object")
            else:
                params = raw_params
            with contextlib.redirect_stdout(sys.stderr):
                if op in ("ping", "status"):
                    result = self.op_status()
                elif op == "load":
                    result = self.op_load(params)
                elif op == "execute":
                    result = self.op_execute(params)
                elif op == "close":
                    result = self.op_close(params)
                else:
                    raise WorkerError("UNKNOWN_OP", f"Unsupported worker op: {op!r}")
            return {
                "id": req_id,
                "ok": True,
                "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2),
                "result": result,
            }
        except WorkerError as exc:
            return {
                "id": req_id,
                "ok": False,
                "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2),
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "detail": exc.detail,
                },
            }
        except Exception as exc:
            tb = traceback.format_exc()[-1800:]
            tb_sanitized = re.sub(r'(File ")(?:[^"]*[\\/])?([^"\\/]+")', r"\1\2", tb)
            return {
                "id": req_id,
                "ok": False,
                "elapsed_ms": round((time.monotonic() - t0) * 1000.0, 2),
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": str(exc),
                    "traceback_summary": tb_sanitized,
                },
            }


def _sanitize_json_strict(obj: Any) -> Any:
    """Recursively replace non-finite floats (NaN/Inf) with None for strict JSON."""
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json_strict(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_json_strict(v) for v in obj]
    if isinstance(obj, tuple):
        return [_sanitize_json_strict(v) for v in obj]
    return obj


def serve_stdio() -> int:
    real_stdout = sys.stdout
    worker = YtWorkbenchWorker()
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line, parse_constant=_reject_non_finite)
        except (json.JSONDecodeError, ValueError, RecursionError, UnicodeDecodeError) as exc:
            resp = {
                "id": "",
                "ok": False,
                "elapsed_ms": 0.0,
                "error": {"code": "BAD_JSON", "message": f"Malformed JSON request: {exc}"},
            }
        else:
            if not isinstance(req, dict):
                resp = {
                    "id": "",
                    "ok": False,
                    "elapsed_ms": 0.0,
                    "error": {"code": "BAD_JSON", "message": "Request must be a JSON object"},
                }
            else:
                resp = worker.handle_request(req)
        real_stdout.write(json.dumps(_sanitize_json_strict(resp), separators=(",", ":"), allow_nan=False) + "\n")
        real_stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(serve_stdio())
