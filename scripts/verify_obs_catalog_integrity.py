#!/usr/bin/env python3
"""Observational Survey & Benchmark Catalog Integrity Auditor for HaloSight.

Fast, stdlib-only Python 3 CLI and library that validates every bundled
observational CGM/ICM/IGM/ISM benchmark catalog and literature provenance
registry in the repository:

  1. Rust embedded observational survey benchmark suites
     (`crates/cgs-core/src/obs_benchmarks.rs`: COS-Halos, COS-Dwarfs, CUBS,
     ACCEPT, Planck+13 SZ, TNG-Cluster Lehle+24).
  2. Portal CGM/ICM/IGM sightline benchmark catalogs
     (`portals/{cgm,icm,igm}/data/catalog.json`; the ISM objects are real cell
     bundles with no precomputed sightline library, so none is bundled) and cosmic-web halo
     catalog (`portals/igm/data/cosmic_web_halos.json`).
  3. Bundled UI multi-scale halo catalog (`ui/src/data/catalog_901.json`) and
     NASA ADS primary-literature registry (`ui/src/data/literatureRegistry.ts`).
  4. Generic observational survey JSON and CSV/TSV catalog files (via
     `audit_obs_json_file` / `audit_obs_csv_file` or `--extra-json` /
     `--extra-csv`).

Enforced invariants:
  - Strict valid JSON / CSV / Rust-table schema (zero NaN/Inf literals).
  - Finite numeric values everywhere.
  - Physical bounds: redshift z >= 0, impact parameter b >= 0,
    column density log10(N / cm^-2) within [9.0, 24.0] for observational
    absorption measurements and H I columns, covering fraction f_c in [0, 1],
    non-negative uncertainties, and ordered envelope bands (lo <= med <= hi).
  - Non-empty survey provenance / citation metadata (citation, ADS bibcode,
    BibTeX, simulation/survey source).
  - Zero duplicate identifiers within every catalog or survey.

Exits 0 when all checks pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import csv
import dataclasses
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

LOG_N_MIN = 9.0
LOG_N_MAX = 24.0
MIN_REDSHIFT = 0.0
MIN_IMPACT_PARAM = 0.0

ADS_BIBCODE_RE = re.compile(r"^\d{4}[A-Za-z0-9&.-]{15}$")
FLOAT_TOKEN_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
NON_FINITE_RUST_RE = re.compile(r"\b(?:f64|f32)::(?:NAN|INFINITY|NEG_INFINITY)\b|\b(?:NaN|INFINITY)\b")

PORTAL_CATALOG_PATHS: Tuple[str, ...] = (
    "portals/cgm/data/catalog.json",
    "portals/icm/data/catalog.json",
    "portals/igm/data/catalog.json",
)
COSMIC_WEB_HALOS_PATH = "portals/igm/data/cosmic_web_halos.json"
UI_HALO_CATALOG_PATH = "ui/src/data/catalog_901.json"
LITERATURE_REGISTRY_PATH = "ui/src/data/literatureRegistry.ts"
RUST_OBS_BENCHMARKS_PATH = "crates/cgs-core/src/obs_benchmarks.rs"

REDSHIFT_KEYS: Tuple[str, ...] = ("z", "redshift", "z_abs", "z_gal")
IMPACT_PARAM_KEYS: Tuple[str, ...] = ("b", "b_kpc", "b_rvir", "b_r_vir", "impact_param", "impact_parameter")
LOG_N_KEYS: Tuple[str, ...] = ("logn", "log_n", "log10_n", "logn_cm2", "col_dens", "log10n")
COVERING_FRAC_KEYS: Tuple[str, ...] = ("fc", "f_c", "covering_fraction", "covering_frac")
ERROR_KEYS: Tuple[str, ...] = ("y_err_lo", "y_err_hi", "err_lo", "err_hi", "logn_err", "sigma", "err")


@dataclasses.dataclass(frozen=True)
class AuditViolation:
    """Single catalog integrity violation."""

    source: str
    code: str
    message: str

    def to_dict(self) -> Dict[str, str]:
        return {
            "source": self.source,
            "code": self.code,
            "message": self.message,
        }


@dataclasses.dataclass
class CatalogAuditSummary:
    """Audit result for one catalog file or embedded registry."""

    source: str
    kind: str
    records_checked: int = 0
    points_checked: int = 0
    violations: List[AuditViolation] = dataclasses.field(default_factory=list)

    @property
    def ok(self) -> bool:
        return len(self.violations) == 0

    def add(self, code: str, message: str) -> None:
        self.violations.append(AuditViolation(source=self.source, code=code, message=message))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source": self.source,
            "kind": self.kind,
            "ok": self.ok,
            "records_checked": self.records_checked,
            "points_checked": self.points_checked,
            "violation_count": len(self.violations),
            "violations": [v.to_dict() for v in self.violations],
        }


@dataclasses.dataclass
class AuditReport:
    """Aggregated audit report across all checked catalogs."""

    root: str
    summaries: List[CatalogAuditSummary]

    @property
    def total_sources(self) -> int:
        return len(self.summaries)

    @property
    def total_records(self) -> int:
        return sum(s.records_checked for s in self.summaries)

    @property
    def total_points(self) -> int:
        return sum(s.points_checked for s in self.summaries)

    @property
    def total_violations(self) -> int:
        return sum(len(s.violations) for s in self.summaries)

    @property
    def ok(self) -> bool:
        return self.total_violations == 0 and self.total_sources > 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "root": self.root,
            "ok": self.ok,
            "total_sources": self.total_sources,
            "total_records": self.total_records,
            "total_points": self.total_points,
            "total_violations": self.total_violations,
            "summaries": [s.to_dict() for s in self.summaries],
        }


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON numeric constant not allowed: {token}")


def _is_within_root(path: Path, root: Path) -> bool:
    """Return True if ``path`` resolves inside ``root`` (prevents symlink traversal)."""
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, RuntimeError, ValueError):
        return False


def _load_strict_json(path: Path) -> Any:
    """Parse JSON while rejecting NaN, Infinity, and -Infinity constants."""
    text = path.read_text(encoding="utf-8")
    return json.loads(text, parse_constant=_reject_json_constant)


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _check_finite_tree(value: Any, path_label: str, summary: CatalogAuditSummary) -> int:
    """Iteratively verify every numeric leaf is finite; return count of numeric leaves."""
    count = 0
    stack: List[Tuple[Any, str]] = [(value, path_label)]
    while stack:
        current, label = stack.pop()
        if isinstance(current, bool) or current is None or isinstance(current, str):
            continue
        if isinstance(current, (int, float)):
            count += 1
            if not math.isfinite(float(current)):
                summary.add("non_finite_value", f"{label}: non-finite number {current!r}")
            continue
        if isinstance(current, dict):
            for k, v in reversed(list(current.items())):
                stack.append((v, f"{label}.{k}"))
            continue
        if isinstance(current, list):
            for idx in range(len(current) - 1, -1, -1):
                stack.append((current[idx], f"{label}[{idx}]"))
    return count


def _extract_ts_brace_block(text: str, open_brace_idx: int) -> Tuple[str, int]:
    """Return substring inside TypeScript `{...}` while skipping ', \", and ` strings."""
    depth = 0
    quote: Optional[str] = None
    escape = False
    i = open_brace_idx
    n = len(text)
    while i < n:
        ch = text[i]
        if quote is not None:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == quote:
                quote = None
        else:
            if ch in ("'", '"', "`"):
                quote = ch
            elif ch == "/" and i + 1 < n and text[i + 1] == "/":
                nl = text.find("\n", i)
                if nl == -1:
                    break
                i = nl
            elif ch == "/" and i + 1 < n and text[i + 1] == "*":
                end_c = text.find("*/", i + 2)
                if end_c == -1:
                    break
                i = end_c + 1
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return text[open_brace_idx + 1 : i], i
        i += 1
    return text[open_brace_idx + 1 :], n - 1


def _extract_brace_block(text: str, open_brace_idx: int) -> Tuple[str, int]:
    """Return substring inside `{...}` starting at `open_brace_idx` and closing index."""
    depth = 0
    in_str = False
    escape = False
    i = open_brace_idx
    n = len(text)
    while i < n:
        ch = text[i]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "/" and i + 1 < n and text[i + 1] == "/":
                nl = text.find("\n", i)
                if nl == -1:
                    break
                i = nl
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return text[open_brace_idx + 1 : i], i
        i += 1
    return text[open_brace_idx + 1 :], n - 1


def _strip_rust_line_comments(text: str) -> str:
    """Remove `// ...` comments while preserving string literals."""
    out_lines: List[str] = []
    for line in text.splitlines():
        in_str = False
        escape = False
        cut = len(line)
        for i, ch in enumerate(line):
            if in_str:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "/" and i + 1 < len(line) and line[i + 1] == "/":
                    cut = i
                    break
        out_lines.append(line[:cut])
    return "\n".join(out_lines)


def _split_top_level_args(arg_str: str) -> List[str]:
    """Split comma-separated arguments respecting parentheses and double-quoted strings."""
    args: List[str] = []
    cur: List[str] = []
    depth = 0
    in_str = False
    escape = False
    for ch in arg_str:
        if in_str:
            cur.append(ch)
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
                cur.append(ch)
            elif ch in "([{":
                depth += 1
                cur.append(ch)
            elif ch in ")]}":
                depth = max(0, depth - 1)
                cur.append(ch)
            elif ch == "," and depth == 0:
                args.append("".join(cur).strip())
                cur = []
            else:
                cur.append(ch)
    tail = "".join(cur).strip()
    if tail:
        args.append(tail)
    return args


def _unquote_rust_string(token: str) -> Optional[str]:
    token = token.strip()
    if len(token) >= 2 and token[0] == '"' and token[-1] == '"':
        inner = token[1:-1]
        return inner.replace('\\"', '"').replace("\\n", "\n")
    return None


def _parse_rust_float_expr(expr: str, const_map: Dict[str, Tuple[float, float, str]]) -> Optional[float]:
    token = expr.strip()
    if NON_FINITE_RUST_RE.search(token):
        return float("nan")
    if FLOAT_TOKEN_RE.match(token):
        return float(token)
    m_const = re.match(r"^([A-Z0-9_]+)\.(0|1)$", token)
    if m_const and m_const.group(1) in const_map:
        idx = int(m_const.group(2))
        return const_map[m_const.group(1)][idx]
    return None


def _extract_rust_field_string(struct_body: str, field_name: str) -> Optional[str]:
    pattern = re.compile(
        rf"\b{re.escape(field_name)}\s*:\s*\"((?:[^\"\\]|\\.)*)\"\.to_string\(\)",
        re.DOTALL,
    )
    m = pattern.search(struct_body)
    if not m:
        return None
    return m.group(1).replace('\\"', '"').replace("\\n", "\n")


def _extract_rust_opt_string(struct_body: str, field_name: str) -> Optional[str]:
    pattern = re.compile(
        rf"\b{re.escape(field_name)}\s*:\s*Some\(\s*\"((?:[^\"\\]|\\.)*)\"\.to_string\(\)\s*\)",
        re.DOTALL,
    )
    m = pattern.search(struct_body)
    if not m:
        return None
    return m.group(1).replace('\\"', '"').replace("\\n", "\n")


def _extract_rust_float_array(body: str, var_name: str) -> Optional[List[float]]:
    m = re.search(rf"\blet\s+{re.escape(var_name)}\s*=\s*\[([^\]]*)\]", body, re.DOTALL)
    if not m:
        return None
    vals: List[float] = []
    for raw in m.group(1).split(","):
        tok = raw.strip()
        if not tok:
            continue
        if NON_FINITE_RUST_RE.search(tok):
            vals.append(float("nan"))
        elif FLOAT_TOKEN_RE.match(tok):
            vals.append(float(tok))
    return vals


def _validate_redshift_range_str(z_str: str, label: str, summary: CatalogAuditSummary) -> None:
    stripped = z_str.strip()
    if not stripped:
        summary.add("missing_redshift_range", f"{label}: empty redshift_range")
        return
    parts = [p.strip() for p in re.split(r"\s*[-–]\s*", stripped) if p.strip()]
    # Detect explicit leading negative sign like "-0.1" or "-0.1 - 0.5"
    if stripped.startswith("-"):
        summary.add("negative_redshift", f"{label}: negative redshift_range {z_str!r}")
        return
    nums: List[float] = []
    for p in parts:
        try:
            val = float(p)
        except ValueError:
            summary.add("invalid_redshift_range", f"{label}: unparseable redshift_range {z_str!r}")
            return
        if not math.isfinite(val):
            summary.add("non_finite_value", f"{label}: non-finite redshift {z_str!r}")
            return
        if val < MIN_REDSHIFT:
            summary.add("negative_redshift", f"{label}: redshift {val} < {MIN_REDSHIFT}")
            return
        nums.append(val)
    if not nums or len(nums) > 2:
        summary.add("invalid_redshift_range", f"{label}: expected 1 or 2 redshift bounds in {z_str!r}")
        return
    if len(nums) == 2 and nums[0] > nums[1]:
        summary.add("inverted_redshift_range", f"{label}: redshift_range {nums[0]} > {nums[1]}")


def audit_rust_obs_benchmarks(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Audit all embedded observational survey benchmark suites in `obs_benchmarks.rs`."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="rust_obs_benchmarks",
    )
    if not path.is_file():
        summary.add("missing_file", f"Rust observational benchmarks file not found: {path}")
        return summary

    try:
        raw_text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        summary.add("read_error", f"Failed to read Rust observational benchmarks file: {exc}")
        return summary
    # Locate builtin_obs_surveys() registry list
    reg_match = re.search(r"pub\s+fn\s+builtin_obs_surveys\s*\(\s*\)\s*->\s*Vec<ObsSurvey>\s*\{", raw_text)
    if not reg_match:
        summary.add("missing_registry", "Could not locate `pub fn builtin_obs_surveys()`")
        return summary

    reg_body, _ = _extract_brace_block(raw_text, reg_match.end() - 1)
    registered_builders = re.findall(r"\b(build_[a-zA-Z0-9_]+)\s*\(\s*\)", reg_body)
    if not registered_builders:
        summary.add("empty_registry", "No `build_*()` surveys registered in `builtin_obs_surveys()`")
        return summary

    seen_survey_ids: Set[str] = set()

    for builder_name in registered_builders:
        fn_match = re.search(rf"fn\s+{re.escape(builder_name)}\s*\(\s*\)\s*->\s*ObsSurvey\s*\{{", raw_text)
        if not fn_match:
            summary.add("missing_builder", f"Registered builder `{builder_name}` not defined")
            continue

        fn_body_raw, _ = _extract_brace_block(raw_text, fn_match.end() - 1)
        fn_body = _strip_rust_line_comments(fn_body_raw)
        summary.records_checked += 1

        if NON_FINITE_RUST_RE.search(fn_body):
            summary.add("non_finite_value", f"{builder_name}: contains explicit NaN/Infinity token")

        # Locate the returned ObsSurvey { ... } struct literal
        survey_matches = list(re.finditer(r"\bObsSurvey\s*\{", fn_body))
        if not survey_matches:
            summary.add("missing_survey_struct", f"{builder_name}: missing `ObsSurvey {{ ... }}` literal")
            continue
        struct_body, _ = _extract_brace_block(fn_body, survey_matches[-1].end() - 1)

        survey_id = _extract_rust_field_string(struct_body, "id") or ""
        name = _extract_rust_field_string(struct_body, "name") or ""
        citation = _extract_rust_field_string(struct_body, "citation") or ""
        bibcode = _extract_rust_field_string(struct_body, "bibcode") or ""
        bibtex = _extract_rust_field_string(struct_body, "bibtex") or ""
        redshift_range = _extract_rust_field_string(struct_body, "redshift_range") or ""
        x_alt_unit = _extract_rust_opt_string(struct_body, "x_alt_unit")
        domain_m = re.search(r"\bdomain\s*:\s*ObsDomain::([A-Za-z0-9_]+)", struct_body)
        domain = domain_m.group(1) if domain_m else ""

        tag = survey_id or builder_name

        if not survey_id.strip():
            summary.add("missing_id", f"{builder_name}: empty survey id")
        elif survey_id in seen_survey_ids:
            summary.add("duplicate_id", f"{builder_name}: duplicate survey id {survey_id!r}")
        else:
            seen_survey_ids.add(survey_id)

        if not name.strip():
            summary.add("missing_name", f"{tag}: empty survey name")
        if not citation.strip():
            summary.add("missing_citation", f"{tag}: empty survey citation")
        if not bibcode.strip():
            summary.add("missing_bibcode", f"{tag}: empty survey bibcode")
        elif not ADS_BIBCODE_RE.match(bibcode.strip()):
            summary.add("invalid_bibcode", f"{tag}: bibcode {bibcode!r} does not match 19-char NASA ADS format")
        if not bibtex.strip() or "@" not in bibtex:
            summary.add("missing_bibtex", f"{tag}: missing or malformed bibtex provenance")
        if not domain:
            summary.add("missing_domain", f"{tag}: missing ObsDomain")

        _validate_redshift_range_str(redshift_range, tag, summary)

        # Resolve local sightline constants: const J0910: (f64, f64, &str) = (0.15, 40.0, "J0910+1014");
        const_map: Dict[str, Tuple[float, float, str]] = {}
        for cm in re.finditer(
            r'const\s+([A-Z0-9_]+)\s*:\s*\(\s*f64\s*,\s*f64\s*,\s*&str\s*\)\s*=\s*\(\s*([^,]+),\s*([^,]+),\s*"([^"]*)"\s*\)',
            fn_body,
        ):
            cname, c0_s, c1_s, clbl = cm.group(1), cm.group(2).strip(), cm.group(3).strip(), cm.group(4)
            try:
                c0 = float("nan") if NON_FINITE_RUST_RE.search(c0_s) else float(c0_s)
                c1 = float("nan") if NON_FINITE_RUST_RE.search(c1_s) else float(c1_s)
            except ValueError:
                summary.add(
                    "invalid_number",
                    f"{tag}.{cname}: unparseable sightline constant ({c0_s!r}, {c1_s!r})",
                )
                continue
            const_map[cname] = (c0, c1, clbl)
            if not math.isfinite(c0) or c0 < MIN_IMPACT_PARAM:
                summary.add("invalid_impact_param", f"{tag}.{cname}: invalid b/R_vir={c0}")
            if not math.isfinite(c1) or c1 < MIN_IMPACT_PARAM:
                summary.add("invalid_impact_param", f"{tag}.{cname}: invalid b_kpc={c1}")

        has_array_grid = _extract_rust_float_array(fn_body, "r500_grid") is not None
        has_stacked_slice = bool(re.search(r"let\s+stacked\s*:\s*&\[[^\]]+\]\s*=\s*&\[", fn_body))

        # Parse literal pt(...) calls
        seen_point_keys: Set[Tuple[str, str, str]] = set()
        pt_count_for_survey = 0
        for pm in re.finditer(r"\bpt\s*\(", fn_body):
            # Find matching ')'
            depth = 1
            in_str = False
            escape = False
            j = pm.end()
            while j < len(fn_body) and depth > 0:
                ch = fn_body[j]
                if in_str:
                    if escape:
                        escape = False
                    elif ch == "\\":
                        escape = True
                    elif ch == '"':
                        in_str = False
                else:
                    if ch == '"':
                        in_str = True
                    elif ch == "(":
                        depth += 1
                    elif ch == ")":
                        depth -= 1
                j += 1
            if depth != 0:
                summary.add("invalid_schema", f"{tag}: unclosed pt(...) call")
                continue
            args = _split_top_level_args(fn_body[pm.end() : j - 1])
            if len(args) != 9:
                continue

            x_val = _parse_rust_float_expr(args[0], const_map)
            y_val = _parse_rust_float_expr(args[2], const_map)
            ylo_val = _parse_rust_float_expr(args[3], const_map)
            yhi_val = _parse_rust_float_expr(args[4], const_map)
            ion_str = _unquote_rust_string(args[6]) or args[6].strip()
            sub_str = _unquote_rust_string(args[7]) or args[7].strip()

            lbl_raw = args[8].strip()
            lbl_str = _unquote_rust_string(lbl_raw)
            if lbl_str is None:
                m_lbl = re.match(r"^([A-Z0-9_]+)\.2$", lbl_raw)
                if m_lbl and m_lbl.group(1) in const_map:
                    lbl_str = const_map[m_lbl.group(1)][2]

            # Exempt only loop-generated pt(...) calls whose values come from validated
            # r500_grid / stacked arrays; flag any other unparseable point expression.
            is_known_loop_pt = (
                (has_array_grid and args[0].strip() == "x")
                or (has_stacked_slice and args[0].strip() == "lm500")
            )
            if x_val is None or y_val is None or ylo_val is None or yhi_val is None:
                if is_known_loop_pt:
                    continue
                summary.add(
                    "unparseable_point_expr",
                    f"{tag}:{ion_str}/{sub_str}/{lbl_str or '?'}: unsupported numeric expression in pt({args[0]}, ..., {args[2]}, {args[3]}, {args[4]})",
                )
                continue

            pt_count_for_survey += 1
            summary.points_checked += 1
            pt_id = f"{tag}:{ion_str}/{sub_str}/{lbl_str or '?'}"

            for fname, fval in (("x", x_val), ("y", y_val), ("y_err_lo", ylo_val), ("y_err_hi", yhi_val)):
                if not math.isfinite(fval):
                    summary.add("non_finite_value", f"{pt_id}: {fname} is non-finite")

            if math.isfinite(x_val) and domain in ("CgmRadial", "CgmCovering", "IcmProfile") and x_val < MIN_IMPACT_PARAM:
                summary.add("negative_impact_param", f"{pt_id}: x={x_val} < 0")

            # Parse optional x_alt: Some(...)
            x_alt_raw = args[1].strip()
            if x_alt_raw.startswith("Some(") and x_alt_raw.endswith(")"):
                x_alt_val = _parse_rust_float_expr(x_alt_raw[5:-1], const_map)
                if x_alt_val is not None:
                    if not math.isfinite(x_alt_val):
                        summary.add("non_finite_value", f"{pt_id}: x_alt is non-finite")
                    elif x_alt_unit in ("kpc", "R_200c", "R_vir") and x_alt_val < MIN_IMPACT_PARAM:
                        summary.add("negative_impact_param", f"{pt_id}: x_alt={x_alt_val} < 0")

            if math.isfinite(ylo_val) and ylo_val < 0.0:
                summary.add("negative_uncertainty", f"{pt_id}: y_err_lo={ylo_val} < 0")
            if math.isfinite(yhi_val) and yhi_val < 0.0:
                summary.add("negative_uncertainty", f"{pt_id}: y_err_hi={yhi_val} < 0")

            if math.isfinite(y_val):
                if sub_str == "fc":
                    if not (0.0 <= y_val <= 1.0):
                        summary.add("out_of_range_fc", f"{pt_id}: covering fraction y={y_val} not in [0, 1]")
                elif domain == "CgmRadial":
                    if not (LOG_N_MIN <= y_val <= LOG_N_MAX):
                        summary.add(
                            "out_of_range_logN",
                            f"{pt_id}: logN={y_val} outside [{LOG_N_MIN}, {LOG_N_MAX}]",
                        )

            if lbl_str is not None:
                if not lbl_str.strip():
                    summary.add("missing_label", f"{pt_id}: empty point label")
                else:
                    key = (ion_str, sub_str, lbl_str)
                    if key in seen_point_keys:
                        summary.add("duplicate_id", f"{tag}: duplicate point key {key!r}")
                    else:
                        seen_point_keys.add(key)

        # Validate array-driven grids (ACCEPT, TNG-Cluster)
        r500_grid = _extract_rust_float_array(fn_body, "r500_grid")
        if r500_grid is not None:
            if not r500_grid:
                summary.add("empty_grid", f"{tag}: empty r500_grid")
            for idx, rval in enumerate(r500_grid):
                if not math.isfinite(rval) or rval < MIN_IMPACT_PARAM:
                    summary.add("invalid_impact_param", f"{tag}: r500_grid[{idx}]={rval}")
                if idx > 0 and rval <= r500_grid[idx - 1]:
                    summary.add("non_monotonic_grid", f"{tag}: r500_grid not strictly increasing at [{idx}]")

            for prefix in ("k_scc", "k_ncc", "ne_scc", "ne_ncc", "tsl_scc", "tsl_ncc", "tcool_scc", "tcool_ncc"):
                med = _extract_rust_float_array(fn_body, f"{prefix}_med")
                lo = _extract_rust_float_array(fn_body, f"{prefix}_lo")
                hi = _extract_rust_float_array(fn_body, f"{prefix}_hi")
                if med is None and lo is None and hi is None:
                    continue
                if med is None or lo is None or hi is None:
                    summary.add("incomplete_profile", f"{tag}: incomplete {prefix} med/lo/hi arrays")
                    continue
                if not (len(med) == len(lo) == len(hi) == len(r500_grid)):
                    summary.add("length_mismatch", f"{tag}: {prefix} array lengths mismatch r500_grid")
                    continue
                for idx in range(len(r500_grid)):
                    pt_count_for_survey += 1
                    summary.points_checked += 1
                    if not (math.isfinite(lo[idx]) and math.isfinite(med[idx]) and math.isfinite(hi[idx])):
                        summary.add("non_finite_value", f"{tag}.{prefix}[{idx}]: non-finite value")
                    elif lo[idx] <= 0.0 or med[idx] <= 0.0 or hi[idx] <= 0.0:
                        summary.add("non_positive_profile", f"{tag}.{prefix}[{idx}]: non-positive physical value")
                    elif not (lo[idx] <= med[idx] <= hi[idx]):
                        summary.add(
                            "unordered_envelope",
                            f"{tag}.{prefix}[{idx}]: lo={lo[idx]}, med={med[idx]}, hi={hi[idx]}",
                        )

        # Validate stacked tuple slices (e.g., Planck+13 SZ)
        stacked_m = re.search(r"let\s+stacked\s*:\s*&\[[^\]]+\]\s*=\s*&\[(.*?)\];", fn_body, re.DOTALL)
        if stacked_m:
            seen_stacked_labels: Set[str] = set()
            for tm in re.finditer(
                r'\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*"([^"]*)"\s*\)',
                stacked_m.group(1),
            ):
                pt_count_for_survey += 1
                summary.points_checked += 1
                lbl = tm.group(5)
                try:
                    vals = [
                        float("nan") if NON_FINITE_RUST_RE.search(tm.group(k)) else float(tm.group(k))
                        for k in range(1, 5)
                    ]
                except ValueError:
                    summary.add("invalid_number", f"{tag}:{lbl}: unparseable stacked numeric value")
                    continue
                if not all(math.isfinite(v) for v in vals):
                    summary.add("non_finite_value", f"{tag}:{lbl}: non-finite stacked value")
                elif vals[0] <= 0.0:
                    summary.add("invalid_mass", f"{tag}:{lbl}: non-positive logM500={vals[0]}")
                elif vals[2] < 0.0 or vals[3] < 0.0:
                    summary.add("negative_uncertainty", f"{tag}:{lbl}: negative error bar")
                if not lbl.strip():
                    summary.add("missing_label", f"{tag}: empty stacked label")
                elif lbl in seen_stacked_labels:
                    summary.add("duplicate_id", f"{tag}: duplicate stacked label {lbl!r}")
                else:
                    seen_stacked_labels.add(lbl)

        # Validate inline ObsEnvelopeBand { band_x: vec![...], band_lo: vec![...], ... }
        for bm in re.finditer(r"\bObsEnvelopeBand\s*\{", fn_body):
            band_body, _ = _extract_brace_block(fn_body, bm.end() - 1)
            vecs: Dict[str, List[Optional[float]]] = {}
            for vname in ("band_x", "band_lo", "band_med", "band_hi"):
                vm = re.search(rf"\b{vname}\s*:\s*vec!\[([^\]]*)\]", band_body, re.DOTALL)
                if vm:
                    parsed_vec: List[Optional[float]] = []
                    for t in vm.group(1).split(","):
                        tok = t.strip()
                        if not tok:
                            continue
                        if NON_FINITE_RUST_RE.search(tok):
                            parsed_vec.append(float("nan"))
                        else:
                            try:
                                parsed_vec.append(float(tok))
                            except ValueError:
                                summary.add(
                                    "invalid_number",
                                    f"{tag}: ObsEnvelopeBand.{vname} has unparseable value {tok!r}",
                                )
                                parsed_vec.append(None)
                    vecs[vname] = parsed_vec
            if len(vecs) == 4:
                lengths = {len(v) for v in vecs.values()}
                if len(lengths) != 1 or 0 in lengths:
                    summary.add("band_length_mismatch", f"{tag}: ObsEnvelopeBand vector length mismatch")
                else:
                    for idx in range(len(vecs["band_x"])):
                        bx = vecs["band_x"][idx]
                        blo = vecs["band_lo"][idx]
                        bmed = vecs["band_med"][idx]
                        bhi = vecs["band_hi"][idx]
                        finite_vals = [v for v in (bx, blo, bmed, bhi) if v is not None]
                        if any(not math.isfinite(v) for v in finite_vals):
                            summary.add("non_finite_value", f"{tag}: ObsEnvelopeBand[{idx}] non-finite")
                        elif bx is not None and blo is not None and bmed is not None and bhi is not None:
                            if not (blo <= bmed <= bhi):
                                summary.add(
                                    "unordered_envelope",
                                    f"{tag}: ObsEnvelopeBand[{idx}] lo={blo} med={bmed} hi={bhi}",
                                )

        if pt_count_for_survey == 0:
            summary.add("empty_survey_points", f"{tag}: zero observational data points extracted")

    return summary


def audit_portal_catalog_json(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Audit a bundled portal CGM/ICM/IGM/ISM benchmark sightline `catalog.json`."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="portal_sightline_catalog",
    )
    if not path.is_file():
        summary.add("missing_file", f"Portal catalog not found: {path}")
        return summary

    try:
        data = _load_strict_json(path)
    except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
        summary.add("invalid_json", f"Failed strict JSON parse: {exc}")
        return summary

    if not isinstance(data, dict):
        summary.add("invalid_schema", "Top-level JSON must be an object")
        return summary

    galaxy = data.get("galaxy")
    if not isinstance(galaxy, dict):
        summary.add("invalid_schema", "Missing `galaxy` metadata object")
    else:
        sim = galaxy.get("sim")
        if not isinstance(sim, str) or not sim.strip():
            summary.add("missing_provenance", "Missing non-empty `galaxy.sim` provenance")
        z = galaxy.get("redshift")
        if not _is_finite_number(z):
            summary.add("invalid_redshift", f"Non-finite or missing `galaxy.redshift`: {z!r}")
        elif float(z) < MIN_REDSHIFT:
            summary.add("negative_redshift", f"`galaxy.redshift`={z} < {MIN_REDSHIFT}")
        r200 = galaxy.get("R200c_kpc")
        if r200 is not None and (not _is_finite_number(r200) or float(r200) <= 0.0):
            summary.add("invalid_radius", f"`galaxy.R200c_kpc`={r200!r} must be finite and > 0")

    ions = data.get("ions")
    if not isinstance(ions, list) or not ions or not all(isinstance(i, str) and i.strip() for i in ions):
        summary.add("invalid_schema", "Missing non-empty `ions` string list")

    entries = data.get("entries")
    if not isinstance(entries, list) or not entries:
        summary.add("invalid_schema", "Missing non-empty `entries` list")
        return summary

    seen_ids: Set[str] = set()
    for idx, entry in enumerate(entries):
        summary.records_checked += 1
        if not isinstance(entry, dict):
            summary.add("invalid_schema", f"entries[{idx}] must be an object")
            continue

        eid = entry.get("id")
        if not isinstance(eid, str) or not eid.strip():
            summary.add("missing_id", f"entries[{idx}]: missing non-empty `id`")
            entry_tag = f"entries[{idx}]"
        else:
            entry_tag = eid
            if eid in seen_ids:
                summary.add("duplicate_id", f"Duplicate sightline id {eid!r}")
            else:
                seen_ids.add(eid)

        src = entry.get("source")
        if not isinstance(src, str) or not src.strip():
            summary.add("missing_provenance", f"{entry_tag}: missing non-empty `source`")

        b_kpc = entry.get("b_kpc")
        if not _is_finite_number(b_kpc):
            summary.add("non_finite_value", f"{entry_tag}: non-finite `b_kpc`={b_kpc!r}")
        elif float(b_kpc) < MIN_IMPACT_PARAM:
            summary.add("negative_impact_param", f"{entry_tag}: `b_kpc`={b_kpc} < {MIN_IMPACT_PARAM}")

        _check_finite_tree(entry, entry_tag, summary)

        logn = entry.get("logN")
        if not isinstance(logn, dict) or not logn:
            summary.add("invalid_schema", f"{entry_tag}: missing non-empty `logN` map")
        else:
            for ion, val in logn.items():
                if val is None:
                    continue
                summary.points_checked += 1
                if not _is_finite_number(val):
                    summary.add("non_finite_value", f"{entry_tag}.logN.{ion}: non-finite {val!r}")
                    continue
                fval = float(val)
                if fval > LOG_N_MAX:
                    summary.add("out_of_range_logN", f"{entry_tag}.logN.{ion}={fval} > {LOG_N_MAX}")
                if ion == "HI" and not (LOG_N_MIN <= fval <= LOG_N_MAX):
                    summary.add(
                        "out_of_range_logN",
                        f"{entry_tag}.logN.HI={fval} outside [{LOG_N_MIN}, {LOG_N_MAX}]",
                    )

        logn_aod = entry.get("logN_aod")
        if isinstance(logn_aod, dict):
            for ion, val in logn_aod.items():
                if val is None:
                    continue
                if _is_finite_number(val) and float(val) > LOG_N_MAX:
                    summary.add("out_of_range_logN", f"{entry_tag}.logN_aod.{ion}={val} > {LOG_N_MAX}")

    return summary


def audit_cosmic_web_halos_json(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Audit `portals/igm/data/cosmic_web_halos.json`."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="cosmic_web_halos",
    )
    if not path.is_file():
        summary.add("missing_file", f"Cosmic web halos file not found: {path}")
        return summary

    try:
        data = _load_strict_json(path)
    except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
        summary.add("invalid_json", f"Failed strict JSON parse: {exc}")
        return summary

    if not isinstance(data, dict) or not data:
        summary.add("invalid_schema", "Top-level JSON must be a non-empty object")
        return summary

    for suite_key, halos in data.items():
        if not isinstance(halos, list) or not halos:
            summary.add("invalid_schema", f"{suite_key}: expected non-empty halo list")
            continue
        seen_ids: Set[Tuple[str, str]] = set()
        for idx, halo in enumerate(halos):
            summary.records_checked += 1
            summary.points_checked += 1
            if not isinstance(halo, dict):
                summary.add("invalid_schema", f"{suite_key}[{idx}]: expected object")
                continue
            raw_id = halo.get("id")
            raw_kind = halo.get("kind")
            hid = "" if raw_id is None or isinstance(raw_id, (bool, dict, list)) else str(raw_id).strip()
            kind = "" if raw_kind is None or isinstance(raw_kind, (bool, dict, list)) else str(raw_kind).strip()
            if not hid:
                summary.add("missing_id", f"{suite_key}[{idx}]: empty `id`")
            elif (kind, hid) in seen_ids:
                summary.add("duplicate_id", f"{suite_key}: duplicate halo ({kind!r}, {hid!r})")
            else:
                seen_ids.add((kind, hid))
            _check_finite_tree(halo, f"{suite_key}.{hid or idx}", summary)
            r200 = halo.get("R200c_kpc")
            if not _is_finite_number(r200) or float(r200) <= 0.0:
                summary.add("invalid_radius", f"{suite_key}.{hid}: R200c_kpc={r200!r} must be > 0")

    return summary


def audit_ui_halo_catalog_json(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Audit bundled multi-scale halo catalog `ui/src/data/catalog_901.json`."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="ui_halo_catalog",
    )
    if not path.is_file():
        summary.add("missing_file", f"UI halo catalog not found: {path}")
        return summary

    try:
        data = _load_strict_json(path)
    except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
        summary.add("invalid_json", f"Failed strict JSON parse: {exc}")
        return summary

    if not isinstance(data, list) or not data:
        summary.add("invalid_schema", "Top-level JSON must be a non-empty list")
        return summary

    seen_ids: Set[str] = set()
    for idx, entry in enumerate(data):
        summary.records_checked += 1
        summary.points_checked += 1
        if not isinstance(entry, dict):
            summary.add("invalid_schema", f"[{idx}]: expected object")
            continue

        eid = entry.get("id")
        if not isinstance(eid, str) or not eid.strip():
            summary.add("missing_id", f"[{idx}]: missing non-empty `id`")
            tag = f"[{idx}]"
        else:
            tag = eid
            if eid in seen_ids:
                summary.add("duplicate_id", f"Duplicate halo id {eid!r}")
            else:
                seen_ids.add(eid)

        suite = entry.get("suite")
        if not isinstance(suite, str) or not suite.strip():
            summary.add("missing_provenance", f"{tag}: missing non-empty `suite`")

        z = entry.get("redshift")
        if not _is_finite_number(z):
            summary.add("non_finite_value", f"{tag}: non-finite `redshift`={z!r}")
        elif float(z) < MIN_REDSHIFT:
            summary.add("negative_redshift", f"{tag}: `redshift`={z} < {MIN_REDSHIFT}")

        for pos_key in ("r200c", "m200c"):
            val = entry.get(pos_key)
            if val is not None and (not _is_finite_number(val) or float(val) <= 0.0):
                summary.add("invalid_physical_bound", f"{tag}: `{pos_key}`={val!r} must be finite and > 0")

        for nonneg_key in ("mstar", "sfr", "nRays"):
            val = entry.get(nonneg_key)
            if val is not None and (not _is_finite_number(val) or float(val) < 0.0):
                summary.add("invalid_physical_bound", f"{tag}: `{nonneg_key}`={val!r} must be finite and >= 0")

        _check_finite_tree(entry, tag, summary)

    return summary


def audit_literature_registry_ts(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Audit `ui/src/data/literatureRegistry.ts` for unique IDs and valid ADS provenance."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="literature_registry",
    )
    if not path.is_file():
        summary.add("missing_file", f"Literature registry not found: {path}")
        return summary

    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        summary.add("read_error", f"Failed to read literature registry: {exc}")
        return summary
    arr_m = re.search(r"export\s+const\s+LITERATURE_REGISTRY(?:\s*:[^=]*)?\s*=\s*\[", text)
    if not arr_m:
        summary.add("missing_registry", "Could not locate `LITERATURE_REGISTRY` array")
        return summary

    seen_ids: Set[str] = set()
    # Split top-level objects inside LITERATURE_REGISTRY
    i = arr_m.end()
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "]":
            break
        if ch == "{":
            obj_body, end_i = _extract_ts_brace_block(text, i)
            i = end_i + 1
            summary.records_checked += 1
            summary.points_checked += 1

            def _ts_str(key: str) -> str:
                m_single = re.search(rf"\b{key}\s*:\s*'((?:[^'\\]|\\.)*)'", obj_body)
                if m_single:
                    return m_single.group(1)
                m_double = re.search(rf'\b{key}\s*:\s*"((?:[^"\\]|\\.)*)"', obj_body)
                if m_double:
                    return m_double.group(1)
                m_tmpl = re.search(rf"\b{key}\s*:\s*`((?:[^`\\]|\\.)*)`", obj_body, re.DOTALL)
                if m_tmpl:
                    return m_tmpl.group(1)
                return ""

            eid = _ts_str("id").strip()
            bibcode = _ts_str("bibcode").strip()
            authors = _ts_str("authors").strip()
            title = _ts_str("title").strip()
            bibtex = _ts_str("bibtex").strip()
            year_m = re.search(r"\byear\s*:\s*(-?\d+)", obj_body)

            if not eid:
                summary.add("missing_id", f"entry[{summary.records_checked - 1}]: empty `id`")
            elif eid in seen_ids:
                summary.add("duplicate_id", f"Duplicate literature id {eid!r}")
            else:
                seen_ids.add(eid)

            tag = eid or f"entry[{summary.records_checked - 1}]"
            if not bibcode:
                summary.add("missing_bibcode", f"{tag}: empty `bibcode`")
            elif not ADS_BIBCODE_RE.match(bibcode):
                summary.add("invalid_bibcode", f"{tag}: bibcode {bibcode!r} fails 19-char ADS format")
            if not authors:
                summary.add("missing_citation", f"{tag}: empty `authors`")
            if not title:
                summary.add("missing_citation", f"{tag}: empty `title`")
            if not bibtex or "@" not in bibtex:
                summary.add("missing_bibtex", f"{tag}: missing or malformed `bibtex`")
            if not year_m:
                summary.add("missing_year", f"{tag}: missing `year`")
            else:
                year = int(year_m.group(1))
                if not (1900 <= year <= 2100):
                    summary.add("invalid_year", f"{tag}: year={year} outside [1900, 2100]")
        else:
            i += 1

    if summary.records_checked == 0:
        summary.add("empty_registry", "No entries found in `LITERATURE_REGISTRY`")

    return summary


def _validate_obs_record_fields(
    record: Dict[str, Any],
    rec_tag: str,
    seen_ids: Set[str],
    summary: CatalogAuditSummary,
    require_record_citation: bool = False,
) -> None:
    """Validate one observational catalog record dict (shared by JSON and CSV validators)."""
    rid = next(
        (
            val
            for key in ("id", "sightline_id", "name", "label")
            if (val := record.get(key)) is not None
            and isinstance(val, (str, int, float))
            and not isinstance(val, bool)
            and str(val).strip()
        ),
        None,
    )
    if rid is None:
        summary.add("missing_id", f"{rec_tag}: missing non-empty record identifier")
    else:
        rid_str = str(rid).strip()
        if rid_str in seen_ids:
            summary.add("duplicate_id", f"Duplicate record id {rid_str!r}")
        else:
            seen_ids.add(rid_str)
        rec_tag = rid_str

    if require_record_citation:
        cit = next(
            (
                val
                for key in ("citation", "bibcode", "survey", "reference")
                if isinstance((val := record.get(key)), str) and val.strip()
            ),
            None,
        )
        if cit is None:
            summary.add("missing_citation", f"{rec_tag}: missing survey provenance / citation")

    for raw_key, val in record.items():
        if val is None or val == "":
            continue
        k = raw_key.strip().lower()
        if k in REDSHIFT_KEYS:
            summary.points_checked += 1
            if not _is_finite_number(val):
                summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite redshift {val!r}")
            elif float(val) < MIN_REDSHIFT:
                summary.add("negative_redshift", f"{rec_tag}.{raw_key}={val} < {MIN_REDSHIFT}")
        elif k in IMPACT_PARAM_KEYS:
            summary.points_checked += 1
            if not _is_finite_number(val):
                summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite impact parameter {val!r}")
            elif float(val) < MIN_IMPACT_PARAM:
                summary.add("negative_impact_param", f"{rec_tag}.{raw_key}={val} < {MIN_IMPACT_PARAM}")
        elif k in LOG_N_KEYS:
            if isinstance(val, dict):
                for ion, lval in val.items():
                    if lval is None:
                        continue
                    summary.points_checked += 1
                    if not _is_finite_number(lval):
                        summary.add("non_finite_value", f"{rec_tag}.{raw_key}.{ion}: non-finite {lval!r}")
                    elif not (LOG_N_MIN <= float(lval) <= LOG_N_MAX):
                        summary.add(
                            "out_of_range_logN",
                            f"{rec_tag}.{raw_key}.{ion}={lval} outside [{LOG_N_MIN}, {LOG_N_MAX}]",
                        )
            else:
                summary.points_checked += 1
                if not _is_finite_number(val):
                    summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite logN {val!r}")
                elif not (LOG_N_MIN <= float(val) <= LOG_N_MAX):
                    summary.add(
                        "out_of_range_logN",
                        f"{rec_tag}.{raw_key}={val} outside [{LOG_N_MIN}, {LOG_N_MAX}]",
                    )
        elif k in COVERING_FRAC_KEYS:
            summary.points_checked += 1
            if not _is_finite_number(val):
                summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite covering fraction {val!r}")
            elif not (0.0 <= float(val) <= 1.0):
                summary.add("out_of_range_fc", f"{rec_tag}.{raw_key}={val} not in [0, 1]")
        elif k in ERROR_KEYS:
            summary.points_checked += 1
            if not _is_finite_number(val):
                summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite uncertainty {val!r}")
            elif float(val) < 0.0:
                summary.add("negative_uncertainty", f"{rec_tag}.{raw_key}={val} < 0")
        elif isinstance(val, (int, float)) and not isinstance(val, bool):
            summary.points_checked += 1
            if not math.isfinite(float(val)):
                summary.add("non_finite_value", f"{rec_tag}.{raw_key}: non-finite numeric value {val!r}")


def audit_obs_json_file(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Validate a standalone observational survey JSON catalog file."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="obs_json_catalog",
    )
    if not path.is_file():
        summary.add("missing_file", f"JSON catalog not found: {path}")
        return summary

    try:
        data = _load_strict_json(path)
    except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
        summary.add("invalid_json", f"Failed strict JSON parse: {exc}")
        return summary

    has_top_citation = False
    records: Any = None
    if isinstance(data, dict):
        top_cit = data.get("citation") or data.get("bibcode") or data.get("provenance") or data.get("reference")
        has_top_citation = isinstance(top_cit, str) and bool(top_cit.strip())
        if not has_top_citation:
            summary.add("missing_citation", "Top-level observational catalog missing non-empty `citation`/`bibcode`")
        for key in ("entries", "points", "records", "sightlines"):
            if key in data:
                records = data[key]
                break
        if records is None:
            summary.add("invalid_schema", "Expected `entries`, `points`, `records`, or `sightlines` list")
            return summary
    elif isinstance(data, list):
        records = data
    else:
        summary.add("invalid_schema", "Top-level JSON must be an object or array")
        return summary

    if not isinstance(records, list) or not records:
        summary.add("invalid_schema", "Catalog contains no observational records")
        return summary

    seen_ids: Set[str] = set()
    for idx, rec in enumerate(records):
        summary.records_checked += 1
        if not isinstance(rec, dict):
            summary.add("invalid_schema", f"record[{idx}] must be an object")
            continue
        _check_finite_tree(rec, f"record[{idx}]", summary)
        _validate_obs_record_fields(
            rec,
            f"record[{idx}]",
            seen_ids,
            summary,
            require_record_citation=not has_top_citation,
        )

    return summary


def audit_obs_csv_file(path: Path, display_source: Optional[str] = None) -> CatalogAuditSummary:
    """Validate an observational survey CSV/TSV catalog file with optional `#` metadata comments."""
    summary = CatalogAuditSummary(
        source=display_source or str(path),
        kind="obs_csv_catalog",
    )
    if not path.is_file():
        summary.add("missing_file", f"CSV/TSV catalog not found: {path}")
        return summary

    try:
        raw_lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError) as exc:
        summary.add("read_error", f"Failed to read CSV/TSV catalog: {exc}")
        return summary
    if any("\x00" in line for line in raw_lines):
        summary.add("invalid_csv", "CSV/TSV contains unexpected NUL byte")
        return summary
    header_citation = ""
    data_lines: List[str] = []
    for line in raw_lines:
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            cm = re.match(r"^#\s*(?:citation|bibcode|reference|source)\s*[:=]\s*(.+)$", stripped, re.IGNORECASE)
            if cm and cm.group(1).strip():
                header_citation = cm.group(1).strip()
            continue
        data_lines.append(line)

    if len(data_lines) < 2:
        summary.add("invalid_csv", "CSV/TSV must contain a header row and at least one data row")
        return summary

    delimiter = "\t" if "\t" in data_lines[0] and "," not in data_lines[0] else ","
    reader = csv.reader(data_lines, delimiter=delimiter)
    try:
        headers = [h.strip() for h in next(reader)]
    except (csv.Error, StopIteration) as exc:
        summary.add("invalid_csv", f"Failed to parse CSV/TSV header: {exc}")
        return summary
    if not headers or any(not h for h in headers):
        summary.add("invalid_csv", "CSV/TSV contains empty column header")
        return summary
    seen_headers: Set[str] = set()
    for h in headers:
        hl = h.lower()
        if hl in seen_headers:
            summary.add("invalid_csv", f"CSV/TSV contains duplicate column header {h!r}")
        seen_headers.add(hl)

    has_citation_col = any(h.lower() in ("citation", "bibcode", "survey", "reference") for h in headers)
    if not header_citation and not has_citation_col:
        summary.add("missing_citation", "CSV/TSV missing `# citation:` header comment or citation column")

    seen_ids: Set[str] = set()
    numeric_cols = (
        set(REDSHIFT_KEYS)
        | set(IMPACT_PARAM_KEYS)
        | set(LOG_N_KEYS)
        | set(COVERING_FRAC_KEYS)
        | set(ERROR_KEYS)
    )

    try:
        rows = list(enumerate(reader, start=1))
    except csv.Error as exc:
        summary.add("invalid_csv", f"Malformed CSV/TSV data: {exc}")
        return summary

    for row_idx, row in rows:
        summary.records_checked += 1
        if len(row) != len(headers):
            summary.add(
                "invalid_csv",
                f"row[{row_idx}]: expected {len(headers)} columns, got {len(row)}",
            )
            continue

        rec: Dict[str, Any] = {}
        for col, raw_val in zip(headers, row):
            val_str = raw_val.strip()
            if col.lower() in numeric_cols and val_str != "":
                try:
                    rec[col] = float(val_str)
                except ValueError:
                    summary.add("invalid_number", f"row[{row_idx}].{col}: unparseable numeric {val_str!r}")
                    rec[col] = float("nan")
            else:
                rec[col] = val_str

        _validate_obs_record_fields(
            rec,
            f"row[{row_idx}]",
            seen_ids,
            summary,
            require_record_citation=not bool(header_citation),
        )

    return summary


def _audit_repo_target(
    root: Path,
    rel: str,
    kind: str,
    audit_fn: Any,
) -> CatalogAuditSummary:
    """Resolve a repository-relative target safely inside ``root`` before auditing."""
    target = root / rel
    if not _is_within_root(target, root):
        summary = CatalogAuditSummary(source=rel, kind=kind)
        summary.add("path_traversal", f"Repository path escapes repo root: {rel}")
        return summary
    return audit_fn(target, display_source=rel)


def audit_repository(
    repo_root: Path,
    extra_json: Sequence[Path] = (),
    extra_csv: Sequence[Path] = (),
) -> AuditReport:
    """Run all bundled observational & benchmark catalog integrity audits against `repo_root`."""
    root = repo_root.resolve()
    summaries: List[CatalogAuditSummary] = []

    summaries.append(
        _audit_repo_target(root, RUST_OBS_BENCHMARKS_PATH, "rust_obs_benchmarks", audit_rust_obs_benchmarks)
    )

    for rel in PORTAL_CATALOG_PATHS:
        summaries.append(_audit_repo_target(root, rel, "portal_sightline_catalog", audit_portal_catalog_json))

    summaries.append(
        _audit_repo_target(root, COSMIC_WEB_HALOS_PATH, "cosmic_web_halos", audit_cosmic_web_halos_json)
    )

    summaries.append(
        _audit_repo_target(root, UI_HALO_CATALOG_PATH, "ui_halo_catalog", audit_ui_halo_catalog_json)
    )

    summaries.append(
        _audit_repo_target(root, LITERATURE_REGISTRY_PATH, "literature_registry", audit_literature_registry_ts)
    )

    for jpath in extra_json:
        summaries.append(audit_obs_json_file(jpath))
    for cpath in extra_csv:
        summaries.append(audit_obs_csv_file(cpath))

    return AuditReport(root=str(root), summaries=summaries)


def _format_report_text(report: AuditReport) -> str:
    lines = [
        f"Observational Catalog Integrity Audit ({report.root})",
        f"Sources: {report.total_sources} | Records: {report.total_records} | "
        f"Points: {report.total_points} | Violations: {report.total_violations}",
        "-" * 88,
    ]
    for s in report.summaries:
        status = "PASS" if s.ok else "FAIL"
        lines.append(
            f"[{status}] {s.source:<44} ({s.kind:<23}) "
            f"records={s.records_checked:<4} points={s.points_checked:<5} violations={len(s.violations)}"
        )
        for v in s.violations[:20]:
            lines.append(f"       - [{v.code}] {v.message}")
        if len(s.violations) > 20:
            lines.append(f"       ... and {len(s.violations) - 20} more violations")
    return "\n".join(lines)


def _parse_args(argv: Optional[Iterable[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Audit all bundled observational/benchmark catalogs in HaloSight."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (default: parent of scripts/).",
    )
    parser.add_argument(
        "--extra-json",
        type=Path,
        action="append",
        default=[],
        help="Additional observational JSON catalog file(s) to validate.",
    )
    parser.add_argument(
        "--extra-csv",
        type=Path,
        action="append",
        default=[],
        help="Additional observational CSV/TSV catalog file(s) to validate.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON report instead of human-readable table.",
    )
    return parser.parse_args(list(argv) if argv is not None else None)


def main(argv: Optional[Iterable[str]] = None) -> int:
    args = _parse_args(argv)
    try:
        report = audit_repository(
            args.repo_root,
            extra_json=args.extra_json,
            extra_csv=args.extra_csv,
        )
    except (OSError, RuntimeError, ValueError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(_format_report_text(report))
    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main())
