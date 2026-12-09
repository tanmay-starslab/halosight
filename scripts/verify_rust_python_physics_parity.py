#!/usr/bin/env python3
"""Pure-stdlib cross-language Rust-Python physics constant and formula parity auditor.

Verifies that physical constants, cosmological parameters, quadrature nodes,
and Morton (2003) / Verner+ (1996) / NIST ASD atomic transition tables stay
synchronized between:

  * Rust core (`crates/cgs-core/src/`):
      - `cosmology.rs`
      - `voigt_fit.rs` (`LINE_ID_CATALOG`)
      - `ionization.rs` (`ION_SPECS`)
      - `kinematics.rs`
  * Python client (`python/cgs_client/cgs_client/`):
      - `cosmology_utils.py`
      - `atomic_data.py` (`ATOMIC_TRANSITIONS`)
      - `spectra_utils.py`
      - `diagnostics.py`

All source files are parsed statically (Python `ast` + safe Rust literal /
arithmetic parsers) without importing or executing target modules.

Usage:
  python3 scripts/verify_rust_python_physics_parity.py
  python3 scripts/verify_rust_python_physics_parity.py --json
  python3 scripts/verify_rust_python_physics_parity.py --repo-root /path/to/repo

Exit codes:
  0  All physics parity checks passed (0 drift violations).
  1  One or more physics parity violations were detected.
  2  Invalid CLI arguments or missing/unparseable source files.
"""

from __future__ import annotations

import argparse
import ast
import dataclasses
import json
import math
import operator
import re
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

# Default relative source paths within the HaloSight repository.
RUST_COSMOLOGY_REL = Path("crates/cgs-core/src/cosmology.rs")
RUST_VOIGT_FIT_REL = Path("crates/cgs-core/src/voigt_fit.rs")
RUST_IONIZATION_REL = Path("crates/cgs-core/src/ionization.rs")
RUST_KINEMATICS_REL = Path("crates/cgs-core/src/kinematics.rs")

PY_COSMOLOGY_REL = Path("python/cgs_client/cgs_client/cosmology_utils.py")
PY_ATOMIC_DATA_REL = Path("python/cgs_client/cgs_client/atomic_data.py")
PY_SPECTRA_UTILS_REL = Path("python/cgs_client/cgs_client/spectra_utils.py")
PY_DIAGNOSTICS_REL = Path("python/cgs_client/cgs_client/diagnostics.py")
PY_UNITS_REL = Path("python/cgs_client/cgs_client/units.py")  # shared constants the modules import

# Documented Planck 2018 Table 2 (Planck Collaboration VI 2020) flat LCDM columns:
#   - Rust `cosmology.rs`: TT,TE,EE+lowE+lensing (H0=67.36, Om=0.3153, OL=0.6847)
#   - Python `cosmology_utils.py`: TT,TE,EE+lowE+lensing+BAO (H0=67.66, Om=0.3111, OL=0.6889)
DOCUMENTED_PLANCK18_TABLE2_PAIR: Dict[str, Tuple[float, float]] = {
    "H0": (67.36, 67.66),
    "omega_m": (0.3153, 0.3111),
    "omega_lambda": (0.6847, 0.6889),
}

# Tight numerical tolerances.
EXACT_REL_TOL = 1.0e-12
FLATNESS_ABS_TOL = 1.0e-12
WAVELENGTH_REL_TOL = 1.0e-7
ATOMIC_PARAM_REL_TOL = 1.0e-4
ION_SPEC_REL_TOL = 1.0e-6
PHYSICAL_CONST_REL_TOL = 1.0e-5


@dataclasses.dataclass(frozen=True)
class AtomicTransitionRecord:
    """Normalized atomic transition parameters extracted from Rust or Python."""

    name: str
    ion: str
    lambda_rest_a: float
    f_osc: float
    gamma_s: float
    mass_amu: float


@dataclasses.dataclass(frozen=True)
class ParityCheck:
    """Outcome of a single cross-language physics parity check."""

    category: str
    name: str
    rust_source: str
    python_source: str
    rust_value: Optional[float]
    python_value: Optional[float]
    rel_diff: Optional[float]
    abs_diff: Optional[float]
    tolerance: float
    tolerance_kind: str
    passed: bool
    note: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class ParityReport:
    """Complete cross-language physics parity audit report."""

    repo_root: str
    checks: Tuple[ParityCheck, ...]
    violations: Tuple[ParityCheck, ...]
    notes: Tuple[str, ...]
    counts: Dict[str, int]
    passed: bool

    def to_dict(self) -> Dict[str, Any]:
        return {
            "repo_root": self.repo_root,
            "passed": self.passed,
            "counts": dict(self.counts),
            "notes": list(self.notes),
            "violations": [v.to_dict() for v in self.violations],
            "checks": [c.to_dict() for c in self.checks],
        }


class ParityParseError(RuntimeError):
    """Raised when a required Rust or Python source file cannot be read or parsed."""


# ---------------------------------------------------------------------------
# Safe numeric expression evaluators (no eval/exec)
# ---------------------------------------------------------------------------

_PY_BINOPS: Dict[type, Callable[[float, float], float]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Pow: operator.pow,
}

_PY_UNARYOPS: Dict[type, Callable[[float], float]] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}


def _eval_python_numeric_ast(node: ast.AST, env: Mapping[str, float]) -> float:
    """Evaluate a pure numeric Python AST expression using a local symbol table."""
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool) or not isinstance(node.value, (int, float)):
            raise ValueError(f"Non-numeric constant: {node.value!r}")
        return float(node.value)
    if isinstance(node, ast.Name):
        if node.id in env:
            return env[node.id]
        raise ValueError(f"Unknown symbol: {node.id}")
    if isinstance(node, ast.Attribute):
        if isinstance(node.value, ast.Name) and node.value.id == "math":
            if node.attr == "pi":
                return math.pi
            if node.attr == "e":
                return math.e
        raise ValueError(f"Unsupported attribute: {ast.dump(node)}")
    if isinstance(node, ast.UnaryOp):
        op_fn = _PY_UNARYOPS.get(type(node.op))
        if op_fn is None:
            raise ValueError(f"Unsupported unary op: {type(node.op).__name__}")
        return float(op_fn(_eval_python_numeric_ast(node.operand, env)))
    if isinstance(node, ast.BinOp):
        op_fn = _PY_BINOPS.get(type(node.op))
        if op_fn is None:
            raise ValueError(f"Unsupported binary op: {type(node.op).__name__}")
        left = _eval_python_numeric_ast(node.left, env)
        right = _eval_python_numeric_ast(node.right, env)
        return float(op_fn(left, right))
    raise ValueError(f"Unsupported AST expression: {type(node).__name__}")


def _strip_rust_comments(text: str) -> str:
    """Remove Rust line comments (`// ...`) and nested block comments (`/* ... */`) while preserving strings."""
    out: List[str] = []
    n = len(text)
    i = 0
    in_str = False
    escaped = False
    block_depth = 0

    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""

        if block_depth > 0:
            if ch == "/" and nxt == "*":
                block_depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                block_depth -= 1
                i += 2
            else:
                if ch == "\n":
                    out.append("\n")
                i += 1
            continue

        if in_str:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            i += 1
            continue

        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
        elif ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            block_depth = 1
            i += 2
        else:
            out.append(ch)
            i += 1

    return "".join(out)


_RUST_TOKEN_RE = re.compile(
    r"""
    \s*(?:
        (?P<num>(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?(?:_?(?:f64|f32|usize|i64|u64))?)
        |(?P<ident>[A-Za-z_][A-Za-z0-9_:]*)
        |(?P<op>[+\-*/()])
    )
    """,
    re.VERBOSE,
)


def _eval_rust_numeric_expr(expr: str, env: Mapping[str, float]) -> float:
    """Safely evaluate a Rust constant arithmetic expression (numbers, +, -, *, /, parens, consts)."""
    cleaned = _strip_rust_comments(expr).strip()
    tokens: List[Tuple[str, str]] = []
    pos = 0
    while pos < len(cleaned):
        match = _RUST_TOKEN_RE.match(cleaned, pos)
        if not match or match.end() == pos:
            if cleaned[pos:].strip() == "":
                break
            raise ValueError(f"Unexpected token in Rust expr at {cleaned[pos:pos + 24]!r}")
        pos = match.end()
        if match.group("num") is not None:
            tokens.append(("NUM", match.group("num")))
        elif match.group("ident") is not None:
            tokens.append(("IDENT", match.group("ident")))
        elif match.group("op") is not None:
            tokens.append(("OP", match.group("op")))

    idx = 0

    def parse_expr() -> float:
        nonlocal idx
        val = parse_term()
        while idx < len(tokens) and tokens[idx] in {("OP", "+"), ("OP", "-")}:
            op = tokens[idx][1]
            idx += 1
            rhs = parse_term()
            val = val + rhs if op == "+" else val - rhs
        return val

    def parse_term() -> float:
        nonlocal idx
        val = parse_unary()
        while idx < len(tokens) and tokens[idx] in {("OP", "*"), ("OP", "/")}:
            op = tokens[idx][1]
            idx += 1
            rhs = parse_unary()
            val = val * rhs if op == "*" else val / rhs
        return val

    def parse_unary() -> float:
        nonlocal idx
        if idx < len(tokens) and tokens[idx] == ("OP", "+"):
            idx += 1
            return parse_unary()
        if idx < len(tokens) and tokens[idx] == ("OP", "-"):
            idx += 1
            return -parse_unary()
        return parse_primary()

    def parse_primary() -> float:
        nonlocal idx
        if idx >= len(tokens):
            raise ValueError(f"Unexpected end of Rust expression: {expr!r}")
        kind, text = tokens[idx]
        if kind == "NUM":
            idx += 1
            stripped = re.sub(r"_?(?:f64|f32|usize|i64|u64)$", "", text).replace("_", "")
            return float(stripped)
        if kind == "IDENT":
            idx += 1
            if text in {"std::f64::consts::PI", "PI"}:
                return math.pi
            if text in env:
                return env[text]
            raise ValueError(f"Unknown Rust identifier: {text!r}")
        if kind == "OP" and text == "(":
            idx += 1
            val = parse_expr()
            if idx >= len(tokens) or tokens[idx] != ("OP", ")"):
                raise ValueError(f"Unmatched '(' in Rust expression: {expr!r}")
            idx += 1
            return val
        raise ValueError(f"Unexpected token {(kind, text)!r} in Rust expression: {expr!r}")

    result = parse_expr()
    if idx != len(tokens):
        raise ValueError(f"Trailing tokens in Rust expression: {tokens[idx:]!r}")
    return result


# ---------------------------------------------------------------------------
# Python source extractors
# ---------------------------------------------------------------------------


def _parse_python_module(path: Path) -> ast.Module:
    if not path.is_file():
        raise ParityParseError(f"Missing Python source file: {path}")
    try:
        return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    except (OSError, SyntaxError) as exc:
        raise ParityParseError(f"Failed to parse Python file {path}: {exc}") from exc


def extract_python_constants(path: Path) -> Tuple[Dict[str, float], Dict[str, Tuple[float, ...]]]:
    """Extract top-level scalar float constants and float tuples from a Python module."""
    tree = _parse_python_module(path)
    scalars: Dict[str, float] = {}
    tuples: Dict[str, Tuple[float, ...]] = {}

    for stmt in tree.body:
        # SDK modules take shared constants from `cgs_client.units` (`from .units import X as Y`).
        if isinstance(stmt, ast.ImportFrom) and stmt.module == "units" and stmt.level == 1:
            unit_scalars, _ = extract_python_constants(path.parent / "units.py")
            for alias in stmt.names:
                if alias.name in unit_scalars:
                    scalars[alias.asname or alias.name] = unit_scalars[alias.name]
            continue

        target_name: Optional[str] = None
        value_node: Optional[ast.AST] = None
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
            target_name = stmt.target.id
            value_node = stmt.value
        elif isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            target_name = stmt.targets[0].id
            value_node = stmt.value

        if target_name is None or value_node is None:
            continue

        if isinstance(value_node, (ast.Tuple, ast.List)):
            try:
                vals = tuple(_eval_python_numeric_ast(el, scalars) for el in value_node.elts)
            except ValueError:
                continue
            if vals:
                tuples[target_name] = vals
            continue

        try:
            scalars[target_name] = _eval_python_numeric_ast(value_node, scalars)
        except ValueError:
            continue

    return scalars, tuples


def extract_python_atomic_transitions(path: Path) -> List[AtomicTransitionRecord]:
    """Extract `ATOMIC_TRANSITIONS` entries from `python/cgs_client/cgs_client/atomic_data.py`."""
    tree = _parse_python_module(path)
    scalars, _ = extract_python_constants(path)
    records: List[AtomicTransitionRecord] = []

    for stmt in tree.body:
        target_name: Optional[str] = None
        value_node: Optional[ast.AST] = None
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
            target_name = stmt.target.id
            value_node = stmt.value
        elif isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            target_name = stmt.targets[0].id
            value_node = stmt.value

        if target_name != "ATOMIC_TRANSITIONS" or not isinstance(value_node, (ast.Tuple, ast.List)):
            continue

        for elem in value_node.elts:
            if not isinstance(elem, ast.Call):
                continue
            func_name = elem.func.id if isinstance(elem.func, ast.Name) else ""
            if func_name != "AtomicTransition":
                continue
            kwargs: Dict[str, ast.AST] = {kw.arg: kw.value for kw in elem.keywords if kw.arg is not None}
            try:
                name_node = kwargs["name"]
                ion_node = kwargs["ion"]
                if not (isinstance(name_node, ast.Constant) and isinstance(name_node.value, str)):
                    raise ValueError("name must be a string literal")
                if not (isinstance(ion_node, ast.Constant) and isinstance(ion_node.value, str)):
                    raise ValueError("ion must be a string literal")
                records.append(
                    AtomicTransitionRecord(
                        name=name_node.value,
                        ion=ion_node.value,
                        lambda_rest_a=_eval_python_numeric_ast(kwargs["lambda_rest_a"], scalars),
                        f_osc=_eval_python_numeric_ast(kwargs["f_osc"], scalars),
                        gamma_s=_eval_python_numeric_ast(kwargs["gamma_s"], scalars),
                        mass_amu=_eval_python_numeric_ast(kwargs["atomic_mass_amu"], scalars),
                    )
                )
            except (KeyError, ValueError) as exc:
                raise ParityParseError(f"Malformed AtomicTransition in {path}: {exc}") from exc

    if not records:
        raise ParityParseError(f"No ATOMIC_TRANSITIONS entries found in {path}")
    return records


def extract_python_v90_quantiles(path: Path) -> Tuple[Optional[float], Optional[float]]:
    """Extract the lower/upper cumulative optical-depth quantiles used in `velocity_width_v90`."""
    tree = _parse_python_module(path)
    low_q: Optional[float] = None
    high_q: Optional[float] = None

    for stmt in tree.body:
        if isinstance(stmt, ast.FunctionDef) and stmt.name == "velocity_width_v90":
            for node in ast.walk(stmt):
                if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                    var = node.targets[0].id
                    if isinstance(node.value, ast.Call) and len(node.value.args) >= 3:
                        q_arg = node.value.args[2]
                        if isinstance(q_arg, ast.Constant) and isinstance(q_arg.value, (int, float)):
                            if var == "v05":
                                low_q = float(q_arg.value)
                            elif var == "v95":
                                high_q = float(q_arg.value)
    return low_q, high_q


# ---------------------------------------------------------------------------
# Rust source extractors
# ---------------------------------------------------------------------------


def _read_rust_file(path: Path) -> str:
    if not path.is_file():
        raise ParityParseError(f"Missing Rust source file: {path}")
    try:
        return path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ParityParseError(f"Failed to read Rust file {path}: {exc}") from exc


_RUST_F64_CONST_RE = re.compile(
    r"^\s*(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z0-9_]+)\s*:\s*f64\s*=\s*([^;]+);",
    re.MULTILINE,
)

_RUST_F64_ARRAY_RE = re.compile(
    r"^\s*(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z0-9_]+)\s*:\s*\[\s*f64\s*;\s*\d+\s*\]\s*=\s*\[([^\]]+)\];",
    re.MULTILINE | re.DOTALL,
)


def extract_rust_constants(path: Path) -> Tuple[Dict[str, float], Dict[str, Tuple[float, ...]]]:
    """Extract `const NAME: f64 = ...;` and `const NAME: [f64; N] = [...];` from a Rust file."""
    text = _strip_rust_comments(_read_rust_file(path))
    scalars: Dict[str, float] = {}
    arrays: Dict[str, Tuple[float, ...]] = {}

    for match in _RUST_F64_CONST_RE.finditer(text):
        name, expr = match.group(1), match.group(2)
        if name in scalars:
            continue
        try:
            scalars[name] = _eval_rust_numeric_expr(expr, scalars)
        except ValueError:
            continue

    for match in _RUST_F64_ARRAY_RE.finditer(text):
        name, body = match.group(1), match.group(2)
        if name in arrays:
            continue
        items = [part.strip() for part in body.split(",") if part.strip()]
        try:
            arrays[name] = tuple(_eval_rust_numeric_expr(item, scalars) for item in items)
        except ValueError:
            continue

    return scalars, arrays


def extract_rust_flatness_tol(path: Path) -> Optional[float]:
    """Extract the flatness tolerance `|omega_m + omega_l - 1.0| <= TOL` from `cosmology.rs`."""
    text = _strip_rust_comments(_read_rust_file(path))
    match = re.search(
        r"\(omega_m\s*\+\s*omega_l\s*-\s*1\.0\)\.abs\(\)\s*<=\s*([0-9_eE.+-]+)",
        text,
    )
    if not match:
        return None
    return _eval_rust_numeric_expr(match.group(1), {})


def extract_rust_v90_quantiles(path: Path) -> Tuple[Optional[float], Optional[float]]:
    """Extract the 5% and 95% cumulative optical depth thresholds from `kinematics.rs`."""
    text = _strip_rust_comments(_read_rust_file(path))
    low_match = re.search(r"if\s+!found_05\s+&&\s+next_cum\s*>=\s*([0-9_.eE+-]+)", text)
    high_match = re.search(r"if\s+next_cum\s*>=\s*([0-9_.eE+-]+)", text)
    low_q = _eval_rust_numeric_expr(low_match.group(1), {}) if low_match else None
    high_q = _eval_rust_numeric_expr(high_match.group(1), {}) if high_match else None
    return low_q, high_q


def _extract_rust_slice_block(text: str, marker: str) -> str:
    """Return the `[ ... ]` initializer block following a Rust `const NAME: ... = [` declaration."""
    start_idx = text.find(marker)
    if start_idx == -1:
        raise ParityParseError(f"Could not find declaration marker {marker!r}")
    eq_idx = text.find("=", start_idx + len(marker))
    if eq_idx == -1:
        raise ParityParseError(f"Could not find '=' after {marker!r}")
    bracket_start = text.find("[", eq_idx + 1)
    if bracket_start == -1:
        raise ParityParseError(f"Could not find opening '[' after {marker!r}")

    depth = 0
    in_str = False
    escaped = False
    for i in range(bracket_start, len(text)):
        ch = text[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return text[bracket_start + 1 : i]
    raise ParityParseError(f"Unterminated '[' block for {marker!r}")


def _extract_struct_blocks(block: str, struct_name: str) -> List[str]:
    """Extract all `StructName { ... }` bodies inside a Rust array/slice initializer."""
    pattern = re.compile(rf"\b{re.escape(struct_name)}\s*\{{")
    bodies: List[str] = []
    pos = 0
    while True:
        match = pattern.search(block, pos)
        if not match:
            break
        brace_start = match.end() - 1
        depth = 0
        in_str = False
        escaped = False
        end_idx = -1
        for i in range(brace_start, len(block)):
            ch = block[i]
            if in_str:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end_idx = i
                    break
        if end_idx == -1:
            raise ParityParseError(f"Unterminated {struct_name} struct literal")
        bodies.append(block[brace_start + 1 : end_idx])
        pos = end_idx + 1
    return bodies


def _extract_rust_str_field(body: str, field: str) -> str:
    match = re.search(rf'\b{re.escape(field)}\s*:\s*"([^"]*)"', body)
    if not match:
        raise ParityParseError(f"Missing string field {field!r} in Rust struct literal")
    return match.group(1)


def _extract_rust_float_field(body: str, field: str) -> float:
    match = re.search(rf"\b{re.escape(field)}\s*:\s*([^,\n}}]+)", body)
    if not match:
        raise ParityParseError(f"Missing numeric field {field!r} in Rust struct literal")
    return _eval_rust_numeric_expr(match.group(1), {})


def extract_rust_line_id_catalog(path: Path) -> Dict[str, AtomicTransitionRecord]:
    """Extract `LINE_ID_CATALOG` entries from `crates/cgs-core/src/voigt_fit.rs`."""
    text = _strip_rust_comments(_read_rust_file(path))
    slice_body = _extract_rust_slice_block(text, "pub const LINE_ID_CATALOG")
    blocks = _extract_struct_blocks(slice_body, "AtomicLineEntry")
    catalog: Dict[str, AtomicTransitionRecord] = {}

    for body in blocks:
        rec = AtomicTransitionRecord(
            name=_extract_rust_str_field(body, "id"),
            ion=_extract_rust_str_field(body, "ion"),
            lambda_rest_a=_extract_rust_float_field(body, "lambda_rest_a"),
            f_osc=_extract_rust_float_field(body, "f_osc"),
            gamma_s=_extract_rust_float_field(body, "gamma_s"),
            mass_amu=_extract_rust_float_field(body, "mass_amu"),
        )
        catalog[rec.name] = rec

    if not catalog:
        raise ParityParseError(f"No AtomicLineEntry entries found in {path}")
    return catalog


def extract_rust_ion_specs(path: Path) -> List[AtomicTransitionRecord]:
    """Extract `ION_SPECS` primary transition entries from `crates/cgs-core/src/ionization.rs`."""
    text = _strip_rust_comments(_read_rust_file(path))
    slice_body = _extract_rust_slice_block(text, "pub const ION_SPECS")
    blocks = _extract_struct_blocks(slice_body, "IonSpec")
    specs: List[AtomicTransitionRecord] = []

    for body in blocks:
        specs.append(
            AtomicTransitionRecord(
                name=_extract_rust_str_field(body, "label"),
                ion=_extract_rust_str_field(body, "name"),
                lambda_rest_a=_extract_rust_float_field(body, "lambda_a"),
                f_osc=_extract_rust_float_field(body, "f_osc"),
                gamma_s=_extract_rust_float_field(body, "gamma_s"),
                mass_amu=_extract_rust_float_field(body, "mass_amu"),
            )
        )

    if not specs:
        raise ParityParseError(f"No IonSpec entries found in {path}")
    return specs


# ---------------------------------------------------------------------------
# Comparison helpers
# ---------------------------------------------------------------------------


def _normalize_ion(raw: str) -> str:
    return "".join(ch for ch in raw.strip().lower() if ch not in {" ", "_", "-"})


def _rel_diff(a: float, b: float) -> float:
    denom = max(abs(a), abs(b))
    if denom == 0.0:
        return 0.0
    return abs(a - b) / denom


def _check_scalar_rel(
    *,
    category: str,
    name: str,
    rust_source: str,
    python_source: str,
    rust_value: Optional[float],
    python_value: Optional[float],
    rel_tol: float,
    note: Optional[str] = None,
) -> ParityCheck:
    if rust_value is None or python_value is None:
        missing = []
        if rust_value is None:
            missing.append("Rust")
        if python_value is None:
            missing.append("Python")
        return ParityCheck(
            category=category,
            name=name,
            rust_source=rust_source,
            python_source=python_source,
            rust_value=rust_value,
            python_value=python_value,
            rel_diff=None,
            abs_diff=None,
            tolerance=rel_tol,
            tolerance_kind="rel",
            passed=False,
            note=f"Missing constant in {' and '.join(missing)}",
        )

    abs_d = abs(rust_value - python_value)
    rel_d = _rel_diff(rust_value, python_value)
    passed = math.isfinite(rust_value) and math.isfinite(python_value) and rel_d <= rel_tol
    return ParityCheck(
        category=category,
        name=name,
        rust_source=rust_source,
        python_source=python_source,
        rust_value=rust_value,
        python_value=python_value,
        rel_diff=rel_d,
        abs_diff=abs_d,
        tolerance=rel_tol,
        tolerance_kind="rel",
        passed=passed,
        note=note,
    )


def _check_planck18_param(
    *,
    param_key: str,
    rust_source: str,
    python_source: str,
    rust_value: Optional[float],
    python_value: Optional[float],
    strict_exact: bool,
    notes: List[str],
) -> ParityCheck:
    if rust_value is None or python_value is None:
        return _check_scalar_rel(
            category="cosmology",
            name=f"cosmology.planck18.{param_key}",
            rust_source=rust_source,
            python_source=python_source,
            rust_value=rust_value,
            python_value=python_value,
            rel_tol=EXACT_REL_TOL,
        )

    abs_d = abs(rust_value - python_value)
    rel_d = _rel_diff(rust_value, python_value)
    if rel_d <= 1.0e-6:
        return ParityCheck(
            category="cosmology",
            name=f"cosmology.planck18.{param_key}",
            rust_source=rust_source,
            python_source=python_source,
            rust_value=rust_value,
            python_value=python_value,
            rel_diff=rel_d,
            abs_diff=abs_d,
            tolerance=1.0e-6,
            tolerance_kind="rel",
            passed=True,
            note="Identical Planck18 parameter across Rust and Python",
        )

    expected_rust, expected_py = DOCUMENTED_PLANCK18_TABLE2_PAIR[param_key]
    matches_documented_split = (
        not strict_exact
        and _rel_diff(rust_value, expected_rust) <= EXACT_REL_TOL
        and _rel_diff(python_value, expected_py) <= EXACT_REL_TOL
    )
    if matches_documented_split:
        note = (
            f"Documented Planck18 Table 2 split: Rust TT,TE,EE+lowE+lensing={rust_value:g} "
            f"vs Python TT,TE,EE+lowE+lensing+BAO={python_value:g}"
        )
        notes.append(f"{param_key}: {note}")
        return ParityCheck(
            category="cosmology",
            name=f"cosmology.planck18.{param_key}",
            rust_source=rust_source,
            python_source=python_source,
            rust_value=rust_value,
            python_value=python_value,
            rel_diff=rel_d,
            abs_diff=abs_d,
            tolerance=EXACT_REL_TOL,
            tolerance_kind="documented_planck18_table2_pair",
            passed=True,
            note=note,
        )

    return ParityCheck(
        category="cosmology",
        name=f"cosmology.planck18.{param_key}",
        rust_source=rust_source,
        python_source=python_source,
        rust_value=rust_value,
        python_value=python_value,
        rel_diff=rel_d,
        abs_diff=abs_d,
        tolerance=1.0e-6,
        tolerance_kind="rel",
        passed=False,
        note=(
            f"Planck18 {param_key} drifted: Rust={rust_value!r}, Python={python_value!r} "
            f"(neither identical nor documented Table 2 pair ({expected_rust}, {expected_py}))"
        ),
    )


# ---------------------------------------------------------------------------
# Main audit routine
# ---------------------------------------------------------------------------


def audit_repository(
    repo_root: Path,
    *,
    strict_planck18_exact: bool = False,
) -> ParityReport:
    """Run all cross-language Rust-Python physics parity checks on ``repo_root``."""
    root = repo_root.resolve()
    rust_cosmo_path = root / RUST_COSMOLOGY_REL
    rust_voigt_path = root / RUST_VOIGT_FIT_REL
    rust_ion_path = root / RUST_IONIZATION_REL
    rust_kin_path = root / RUST_KINEMATICS_REL

    py_cosmo_path = root / PY_COSMOLOGY_REL
    py_atomic_path = root / PY_ATOMIC_DATA_REL
    py_spectra_path = root / PY_SPECTRA_UTILS_REL
    py_diag_path = root / PY_DIAGNOSTICS_REL

    checks: List[ParityCheck] = []
    notes: List[str] = []

    # 1. Cosmology & halo-scaling parity
    rust_cosmo_scalars, rust_cosmo_arrays = extract_rust_constants(rust_cosmo_path)
    py_cosmo_scalars, py_cosmo_tuples = extract_python_constants(py_cosmo_path)

    for param_key, rust_name, py_name in (
        ("H0", "PLANCK18_H0_KMS_MPC", "DEFAULT_H0_KMS_MPC"),
        ("omega_m", "PLANCK18_OMEGA_M", "DEFAULT_OMEGA_M"),
        ("omega_lambda", "PLANCK18_OMEGA_L", "DEFAULT_OMEGA_LAMBDA"),
    ):
        checks.append(
            _check_planck18_param(
                param_key=param_key,
                rust_source=f"{RUST_COSMOLOGY_REL}::{rust_name}",
                python_source=f"{PY_COSMOLOGY_REL}::{py_name}",
                rust_value=rust_cosmo_scalars.get(rust_name),
                python_value=py_cosmo_scalars.get(py_name),
                strict_exact=strict_planck18_exact,
                notes=notes,
            )
        )

    # Flatness invariants (Omega_m + Omega_Lambda == 1.0) in both Rust and Python
    rust_om = rust_cosmo_scalars.get("PLANCK18_OMEGA_M")
    rust_ol = rust_cosmo_scalars.get("PLANCK18_OMEGA_L")
    rust_sum = (rust_om + rust_ol) if (rust_om is not None and rust_ol is not None) else None
    checks.append(
        ParityCheck(
            category="cosmology",
            name="cosmology.planck18.rust_flatness",
            rust_source=f"{RUST_COSMOLOGY_REL}::PLANCK18_OMEGA_M + PLANCK18_OMEGA_L",
            python_source="invariant == 1.0",
            rust_value=rust_sum,
            python_value=1.0,
            rel_diff=abs(rust_sum - 1.0) if rust_sum is not None else None,
            abs_diff=abs(rust_sum - 1.0) if rust_sum is not None else None,
            tolerance=FLATNESS_ABS_TOL,
            tolerance_kind="abs",
            passed=(rust_sum is not None and abs(rust_sum - 1.0) <= FLATNESS_ABS_TOL),
        )
    )

    py_om = py_cosmo_scalars.get("DEFAULT_OMEGA_M")
    py_ol = py_cosmo_scalars.get("DEFAULT_OMEGA_LAMBDA")
    py_sum = (py_om + py_ol) if (py_om is not None and py_ol is not None) else None
    checks.append(
        ParityCheck(
            category="cosmology",
            name="cosmology.planck18.python_flatness",
            rust_source="invariant == 1.0",
            python_source=f"{PY_COSMOLOGY_REL}::DEFAULT_OMEGA_M + DEFAULT_OMEGA_LAMBDA",
            rust_value=1.0,
            python_value=py_sum,
            rel_diff=abs(py_sum - 1.0) if py_sum is not None else None,
            abs_diff=abs(py_sum - 1.0) if py_sum is not None else None,
            tolerance=FLATNESS_ABS_TOL,
            tolerance_kind="abs",
            passed=(py_sum is not None and abs(py_sum - 1.0) <= FLATNESS_ABS_TOL),
        )
    )

    # Exact shared cosmology & virial constants
    for const_name in (
        "C_KMS",
        "G_KPC_KMS2_MSUN",
        "MU_IONIZED_PRIMORDIAL",
        "MP_OVER_2KB_K_PER_KMS2",
    ):
        checks.append(
            _check_scalar_rel(
                category="cosmology",
                name=f"cosmology.{const_name}",
                rust_source=f"{RUST_COSMOLOGY_REL}::{const_name}",
                python_source=f"{PY_COSMOLOGY_REL}::{const_name}",
                rust_value=rust_cosmo_scalars.get(const_name),
                python_value=py_cosmo_scalars.get(const_name),
                rel_tol=EXACT_REL_TOL,
            )
        )

    # Flatness tolerance parity
    checks.append(
        _check_scalar_rel(
            category="cosmology",
            name="cosmology.FLATNESS_TOL",
            rust_source=f"{RUST_COSMOLOGY_REL}::from_h0_om_ol",
            python_source=f"{PY_COSMOLOGY_REL}::_FLATNESS_TOL",
            rust_value=extract_rust_flatness_tol(rust_cosmo_path),
            python_value=py_cosmo_scalars.get("_FLATNESS_TOL"),
            rel_tol=EXACT_REL_TOL,
        )
    )

    # 16-point Gauss-Legendre quadrature nodes and weights
    for rust_arr_name, py_tup_name in (
        ("GL16_HALF_X", "_GL16_HALF_X"),
        ("GL16_HALF_W", "_GL16_HALF_W"),
    ):
        r_vals = rust_cosmo_arrays.get(rust_arr_name, ())
        p_vals = py_cosmo_tuples.get(py_tup_name, ())
        if len(r_vals) != len(p_vals) or len(r_vals) == 0:
            checks.append(
                ParityCheck(
                    category="cosmology",
                    name=f"cosmology.{rust_arr_name}.length",
                    rust_source=f"{RUST_COSMOLOGY_REL}::{rust_arr_name}",
                    python_source=f"{PY_COSMOLOGY_REL}::{py_tup_name}",
                    rust_value=float(len(r_vals)),
                    python_value=float(len(p_vals)),
                    rel_diff=None,
                    abs_diff=abs(float(len(r_vals) - len(p_vals))),
                    tolerance=0.0,
                    tolerance_kind="exact",
                    passed=False,
                    note=f"Quadrature array length mismatch: Rust={len(r_vals)}, Python={len(p_vals)}",
                )
            )
        else:
            for idx, (rv, pv) in enumerate(zip(r_vals, p_vals)):
                checks.append(
                    _check_scalar_rel(
                        category="cosmology",
                        name=f"cosmology.{rust_arr_name}[{idx}]",
                        rust_source=f"{RUST_COSMOLOGY_REL}::{rust_arr_name}[{idx}]",
                        python_source=f"{PY_COSMOLOGY_REL}::{py_tup_name}[{idx}]",
                        rust_value=rv,
                        python_value=pv,
                        rel_tol=EXACT_REL_TOL,
                    )
                )

    # 2. Morton (2003) / Verner+ (1996) / NIST ASD atomic transition parity
    rust_catalog = extract_rust_line_id_catalog(rust_voigt_path)
    rust_ion_specs = extract_rust_ion_specs(rust_ion_path)
    py_transitions = extract_python_atomic_transitions(py_atomic_path)

    # 2a. Every Python ATOMIC_TRANSITIONS entry must exist in Rust LINE_ID_CATALOG and match.
    for py_tr in py_transitions:
        rust_tr = rust_catalog.get(py_tr.name)
        if rust_tr is None:
            checks.append(
                ParityCheck(
                    category="atomic_data",
                    name=f"atomic.voigt_fit.{py_tr.name}.present",
                    rust_source=f"{RUST_VOIGT_FIT_REL}::LINE_ID_CATALOG[{py_tr.name}]",
                    python_source=f"{PY_ATOMIC_DATA_REL}::ATOMIC_TRANSITIONS[{py_tr.name}]",
                    rust_value=None,
                    python_value=py_tr.lambda_rest_a,
                    rel_diff=None,
                    abs_diff=None,
                    tolerance=0.0,
                    tolerance_kind="exact",
                    passed=False,
                    note=f"Transition {py_tr.name!r} present in Python atomic_data.py but missing from Rust LINE_ID_CATALOG",
                )
            )
            continue

        for field_name, rust_val, py_val, tol in (
            ("lambda_rest_a", rust_tr.lambda_rest_a, py_tr.lambda_rest_a, WAVELENGTH_REL_TOL),
            ("f_osc", rust_tr.f_osc, py_tr.f_osc, ATOMIC_PARAM_REL_TOL),
            ("gamma_s", rust_tr.gamma_s, py_tr.gamma_s, ATOMIC_PARAM_REL_TOL),
            ("mass_amu", rust_tr.mass_amu, py_tr.mass_amu, ATOMIC_PARAM_REL_TOL),
        ):
            checks.append(
                _check_scalar_rel(
                    category="atomic_data",
                    name=f"atomic.voigt_fit.{py_tr.name}.{field_name}",
                    rust_source=f"{RUST_VOIGT_FIT_REL}::LINE_ID_CATALOG[{py_tr.name}].{field_name}",
                    python_source=f"{PY_ATOMIC_DATA_REL}::ATOMIC_TRANSITIONS[{py_tr.name}].{field_name}",
                    rust_value=rust_val,
                    python_value=py_val,
                    rel_tol=tol,
                )
            )

    # 2b. Every Rust ION_SPECS primary transition (16 core CGM ions) must exist in Python ATOMIC_TRANSITIONS and match.
    py_by_ion: Dict[str, List[AtomicTransitionRecord]] = {}
    for py_tr in py_transitions:
        py_by_ion.setdefault(_normalize_ion(py_tr.ion), []).append(py_tr)

    for spec in rust_ion_specs:
        ion_key = _normalize_ion(spec.ion)
        candidates = py_by_ion.get(ion_key, [])
        if not candidates:
            checks.append(
                ParityCheck(
                    category="atomic_data",
                    name=f"atomic.ionization.{spec.ion}.present",
                    rust_source=f"{RUST_IONIZATION_REL}::ION_SPECS[{spec.ion}]",
                    python_source=f"{PY_ATOMIC_DATA_REL}::ATOMIC_TRANSITIONS[{spec.ion}]",
                    rust_value=spec.lambda_rest_a,
                    python_value=None,
                    rel_diff=None,
                    abs_diff=None,
                    tolerance=0.0,
                    tolerance_kind="exact",
                    passed=False,
                    note=f"Core ion {spec.ion!r} ({spec.name}) in Rust ION_SPECS is missing from Python ATOMIC_TRANSITIONS",
                )
            )
            continue

        # Select the Python transition for this ion closest in wavelength to the ION_SPECS primary line.
        matched = min(candidates, key=lambda tr: abs(tr.lambda_rest_a - spec.lambda_rest_a))
        for field_name, rust_val, py_val, tol in (
            ("lambda_a", spec.lambda_rest_a, matched.lambda_rest_a, WAVELENGTH_REL_TOL),
            ("f_osc", spec.f_osc, matched.f_osc, ION_SPEC_REL_TOL),
            ("gamma_s", spec.gamma_s, matched.gamma_s, ION_SPEC_REL_TOL),
            ("mass_amu", spec.mass_amu, matched.mass_amu, ION_SPEC_REL_TOL),
        ):
            checks.append(
                _check_scalar_rel(
                    category="atomic_data",
                    name=f"atomic.ionization.{spec.ion}.{field_name}",
                    rust_source=f"{RUST_IONIZATION_REL}::ION_SPECS[{spec.ion}].{field_name}",
                    python_source=f"{PY_ATOMIC_DATA_REL}::ATOMIC_TRANSITIONS[{matched.name}].{field_name}",
                    rust_value=rust_val,
                    python_value=py_val,
                    rel_tol=tol,
                )
            )

    # 3. Fundamental physical constants & kinematics/spectroscopy prefactors
    rust_kin_scalars, _ = extract_rust_constants(rust_kin_path)
    py_atomic_scalars, _ = extract_python_constants(py_atomic_path)
    py_spectra_scalars, _ = extract_python_constants(py_spectra_path)

    # Speed of light across kinematics.rs, cosmology.rs, cosmology_utils.py, spectra_utils.py
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.C_KMS.kinematics_vs_spectra",
            rust_source=f"{RUST_KINEMATICS_REL}::C_KMS",
            python_source=f"{PY_SPECTRA_UTILS_REL}::SPEED_OF_LIGHT_KMS",
            rust_value=rust_kin_scalars.get("C_KMS"),
            python_value=py_spectra_scalars.get("SPEED_OF_LIGHT_KMS"),
            rel_tol=EXACT_REL_TOL,
        )
    )
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.C_KMS.kinematics_vs_cosmology",
            rust_source=f"{RUST_KINEMATICS_REL}::C_KMS",
            python_source=f"{PY_COSMOLOGY_REL}::C_KMS",
            rust_value=rust_kin_scalars.get("C_KMS"),
            python_value=py_cosmo_scalars.get("C_KMS"),
            rel_tol=EXACT_REL_TOL,
        )
    )
    c_cms = py_spectra_scalars.get("SPEED_OF_LIGHT_CMS")
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.C_CMS_TO_KMS",
            rust_source=f"{RUST_KINEMATICS_REL}::C_KMS",
            python_source=f"{PY_SPECTRA_UTILS_REL}::SPEED_OF_LIGHT_CMS / 1e5",
            rust_value=rust_kin_scalars.get("C_KMS"),
            python_value=(c_cms / 1.0e5) if c_cms is not None else None,
            rel_tol=EXACT_REL_TOL,
        )
    )

    # Thermal Doppler broadening prefactor: 2 k_B / u [km^2 s^-2 K^-1]
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.TWO_KB_OVER_U_KMS2_PER_K",
            rust_source=f"{RUST_KINEMATICS_REL}::TWO_KB_OVER_MP_KMS2_PER_K",
            python_source=f"{PY_ATOMIC_DATA_REL}::TWO_KB_OVER_U_KMS2_PER_K",
            rust_value=rust_kin_scalars.get("TWO_KB_OVER_MP_KMS2_PER_K"),
            python_value=py_atomic_scalars.get("TWO_KB_OVER_U_KMS2_PER_K"),
            rel_tol=PHYSICAL_CONST_REL_TOL,
        )
    )

    # Savage & Sembach (1991) AOD prefactor: (m_e c) / (pi e^2) * 1e13 [cm^-2 (km/s)^-1 A]
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.AOD_PREFACTOR_CM2_KMS_A",
            rust_source=f"{RUST_KINEMATICS_REL}::AOD_CONST",
            python_source=f"{PY_SPECTRA_UTILS_REL}::AOD_PREFACTOR_CM2_KMS_A",
            rust_value=rust_kin_scalars.get("AOD_CONST"),
            python_value=py_spectra_scalars.get("AOD_PREFACTOR_CM2_KMS_A"),
            rel_tol=PHYSICAL_CONST_REL_TOL,
        )
    )

    # Prochaska & Wolfe (1997) dv90 quantile bounds (0.05 and 0.95)
    rust_v05_q, rust_v95_q = extract_rust_v90_quantiles(rust_kin_path)
    py_v05_q, py_v95_q = extract_python_v90_quantiles(py_diag_path)
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.DV90_LOWER_QUANTILE",
            rust_source=f"{RUST_KINEMATICS_REL}::v05_kms",
            python_source=f"{PY_DIAGNOSTICS_REL}::velocity_width_v90(v05)",
            rust_value=rust_v05_q,
            python_value=py_v05_q,
            rel_tol=EXACT_REL_TOL,
        )
    )
    checks.append(
        _check_scalar_rel(
            category="constants",
            name="constants.DV90_UPPER_QUANTILE",
            rust_source=f"{RUST_KINEMATICS_REL}::v95_kms",
            python_source=f"{PY_DIAGNOSTICS_REL}::velocity_width_v90(v95)",
            rust_value=rust_v95_q,
            python_value=py_v95_q,
            rel_tol=EXACT_REL_TOL,
        )
    )

    violations = tuple(c for c in checks if not c.passed)
    counts = {
        "total_checks": len(checks),
        "passed_checks": len(checks) - len(violations),
        "violation_count": len(violations),
        "cosmology_checks": sum(1 for c in checks if c.category == "cosmology"),
        "atomic_checks": sum(1 for c in checks if c.category == "atomic_data"),
        "constant_checks": sum(1 for c in checks if c.category == "constants"),
        "python_atomic_transitions": len(py_transitions),
        "rust_line_id_catalog": len(rust_catalog),
        "rust_ion_specs": len(rust_ion_specs),
    }

    return ParityReport(
        repo_root=str(root),
        checks=tuple(checks),
        violations=violations,
        notes=tuple(notes),
        counts=counts,
        passed=len(violations) == 0,
    )


def format_human_report(report: ParityReport) -> str:
    """Format a concise human-readable parity audit summary."""
    status = "PASS" if report.passed else "FAIL"
    c = report.counts
    lines = [
        f"Rust-Python Physics Parity Audit: {status}",
        f"  Repo root: {report.repo_root}",
        (
            f"  Checks: {c['passed_checks']}/{c['total_checks']} passed "
            f"(cosmology={c['cosmology_checks']}, atomic_data={c['atomic_checks']}, "
            f"constants={c['constant_checks']}, violations={c['violation_count']})"
        ),
        (
            f"  Catalogs: Python ATOMIC_TRANSITIONS={c['python_atomic_transitions']}, "
            f"Rust LINE_ID_CATALOG={c['rust_line_id_catalog']}, "
            f"Rust ION_SPECS={c['rust_ion_specs']}"
        ),
    ]
    if report.notes:
        lines.append("  Notes:")
        for note in report.notes:
            lines.append(f"    - {note}")
    if report.violations:
        lines.append("  Violations:")
        for v in report.violations:
            diff_str = f"rel_diff={v.rel_diff:.3e}" if v.rel_diff is not None else "missing"
            detail = f" ({v.note})" if v.note else ""
            lines.append(
                f"    - [{v.category}] {v.name}: rust={v.rust_value!r} vs "
                f"python={v.python_value!r} ({diff_str}, tol={v.tolerance:.1e}){detail}"
            )
    return "\n".join(lines)


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify cross-language physics constant and atomic data parity between Rust and Python.",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Path to the HaloSight repository root (default: inferred from script location).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit the full structured audit report as JSON to stdout.",
    )
    parser.add_argument(
        "--strict-planck18-exact",
        action="store_true",
        help="Require Rust and Python Planck18 defaults to use the identical Table 2 column.",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)
    try:
        report = audit_repository(
            args.repo_root,
            strict_planck18_exact=args.strict_planck18_exact,
        )
    except ParityParseError as exc:
        if args.json:
            print(json.dumps({"passed": False, "error": str(exc)}, indent=2))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(format_human_report(report))
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
