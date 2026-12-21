#!/usr/bin/env python3
"""Publication-grade figure and LaTeX table generator for Astronomy & Computing.

Generates deterministic, colorblind-safe (Okabe-Ito) vector (.pdf) and 300 DPI
raster (.png) figures plus an Elsevier ``elsarticle``-ready LaTeX benchmark table
from HaloSight's ``benchmark_astro_3dgs.py`` JSON schema (supporting both
synthetic multi-phase galaxy sweeps and ``--hdf5`` FIRE-2 / TNG50 / EAGLE runs).

Scientific Boundary:
  Astro-3DGS is 100% training-free and strictly scoped to real-time 3D & 2D
  rendering. All 1D QSO absorption spectroscopy and sightline raycasting remain
  100% on native simulation particles / Voronoi cells.

Usage:
  python3 scripts/generate_ac_paper_figures.py --out-dir paper/figures
  python3 scripts/generate_ac_paper_figures.py --bench-json bench.json --out-dir paper/figures
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Sequence

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter, LogLocator, NullFormatter  # noqa: E402
import numpy as np  # noqa: E402

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import benchmark_astro_3dgs as bench  # noqa: E402

# Elsevier elsarticle standard figure widths (inches)
SINGLE_COL_IN = 3.55
DOUBLE_COL_IN = 7.05
FIGURE_DPI = 300

# Quick-mode defaults when --bench-json is omitted
QUICK_COUNTS: tuple[int, ...] = (2_000, 5_000, 10_000)
QUICK_RATIOS: tuple[float, ...] = (1.0, 4.0, 16.0, 64.0)
QUICK_GRID_SIZE = 64
QUICK_SEED = 42

# Float64 machine epsilon floor for log-scale plotting of exact 0.0 errors
F64_PLOT_FLOOR = 1.0e-16
F64_EPS = float(np.finfo(np.float64).eps)  # ~2.22e-16
MAX_BENCH_JSON_BYTES = 128 * 1024 * 1024

# Colorblind-safe Okabe-Ito palette
OKABE_ITO: dict[str, str] = {
    "blue": "#0072B2",
    "vermilion": "#D55E00",
    "bluish_green": "#009E73",
    "orange": "#E69F00",
    "reddish_purple": "#CC79A7",
    "sky_blue": "#56B4E9",
    "black": "#1A1A1A",
    "grey": "#666666",
}

SERIES_STYLES: tuple[tuple[str, str, str], ...] = (
    (OKABE_ITO["blue"], "-", "o"),
    (OKABE_ITO["vermilion"], "--", "s"),
    (OKABE_ITO["bluish_green"], "-.", "^"),
    (OKABE_ITO["reddish_purple"], ":", "D"),
    (OKABE_ITO["orange"], "-", "v"),
    (OKABE_ITO["sky_blue"], "--", "P"),
)

SCIENTIFIC_BOUNDARY_NOTE = (
    "Scientific boundary: Training-free Astro-3DGS is strictly for 3D & 2D rendering; "
    "1D QSO absorption spectroscopy remains 100% on native Voronoi/SPH cells."
)


def configure_publication_style() -> None:
    """Configure crisp Computer Modern mathtext without requiring external pdflatex."""
    plt.rcParams.update(
        {
            "text.usetex": False,
            "mathtext.fontset": "cm",
            "font.family": "serif",
            "font.serif": [
                "CMU Serif",
                "Computer Modern Roman",
                "DejaVu Serif",
                "Times New Roman",
            ],
            "axes.formatter.use_mathtext": True,
            "font.size": 8.5,
            "axes.labelsize": 9.0,
            "axes.titlesize": 9.5,
            "xtick.labelsize": 8.0,
            "ytick.labelsize": 8.0,
            "legend.fontsize": 7.5,
            "axes.linewidth": 0.8,
            "lines.linewidth": 1.4,
            "lines.markersize": 4.8,
            "xtick.direction": "in",
            "ytick.direction": "in",
            "xtick.top": True,
            "ytick.right": True,
            "xtick.major.size": 4.0,
            "xtick.minor.size": 2.2,
            "ytick.major.size": 4.0,
            "ytick.minor.size": 2.2,
            "xtick.major.width": 0.75,
            "ytick.major.width": 0.75,
            "xtick.minor.width": 0.55,
            "ytick.minor.width": 0.55,
            "legend.frameon": True,
            "legend.framealpha": 0.92,
            "legend.edgecolor": "#CCCCCC",
            "legend.fancybox": False,
            "pdf.fonttype": 42,
            "ps.fonttype": 42,
            "savefig.facecolor": "white",
            "figure.facecolor": "white",
            "axes.facecolor": "white",
        }
    )


def _style_box_axes(ax: plt.Axes) -> None:
    """Ensure all four spines are visible with inward major and minor ticks."""
    for spine in ax.spines.values():
        spine.set_visible(True)
        spine.set_linewidth(0.8)
    ax.tick_params(which="both", direction="in", top=True, right=True)


def _save_figure(fig: plt.Figure, out_dir: Path, stem: str) -> tuple[Path, Path]:
    """Save byte-for-byte deterministic vector PDF and 300 DPI raster PNG."""
    out_dir.mkdir(parents=True, exist_ok=True)
    pdf_path = out_dir / f"{stem}.pdf"
    png_path = out_dir / f"{stem}.png"
    try:
        fig.savefig(
            pdf_path,
            format="pdf",
            bbox_inches="tight",
            pad_inches=0.06,
            metadata={
                "CreationDate": None,
                "Creator": "HaloSight Astro-3DGS Figure Generator",
                "Producer": "Matplotlib",
            },
        )
        fig.savefig(
            png_path,
            format="png",
            dpi=FIGURE_DPI,
            bbox_inches="tight",
            pad_inches=0.06,
            metadata={
                "Software": "HaloSight Astro-3DGS Figure Generator",
            },
        )
    finally:
        plt.close(fig)
    return pdf_path, png_path


def _reject_non_finite_json(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant in benchmark JSON: {token!r}")


def _require_positive_int(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"Benchmark JSON {label} must be a positive integer, got {value!r}")
    return value


def _require_finite_nonneg(value: Any, label: str, *, strict: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"Benchmark JSON {label} must be a finite number, got {value!r}")
    kind = "positive" if strict else "non-negative"
    try:
        fval = float(value)
    except OverflowError as exc:
        raise ValueError(f"Benchmark JSON {label} must be finite and {kind}, got {value!r}") from exc
    if not math.isfinite(fval) or (fval <= 0.0 if strict else fval < 0.0):
        raise ValueError(f"Benchmark JSON {label} must be finite and {kind}, got {value!r}")
    return fval


def _cfg_float(cfg: dict[str, Any], key: str, default: float) -> float:
    raw = cfg.get(key)
    return float(raw) if raw is not None else default


def validate_benchmark_report(report: dict[str, Any]) -> None:
    """Validate required fields from scripts/benchmark_astro_3dgs.py JSON output."""
    if not isinstance(report, dict):
        raise ValueError("Benchmark JSON root must be a JSON object.")
    for key in ("config", "summary", "results"):
        if key not in report:
            raise ValueError(f"Benchmark JSON missing required top-level key: {key!r}")
    cfg = report["config"]
    if not isinstance(cfg, dict):
        raise ValueError("Benchmark JSON 'config' must be a JSON object.")
    summary = report["summary"]
    if not isinstance(summary, dict):
        raise ValueError("Benchmark JSON 'summary' must be a JSON object.")
    for summary_key in ("max_moment_rel_err", "cgssplt1_max_f32_moment_rel_err"):
        if summary.get(summary_key) is not None:
            _require_finite_nonneg(summary[summary_key], f"summary.{summary_key}")
    for cfg_key in ("grid_256_f32_mb", "grid_256_u8_mb", "fov_kpc"):
        if cfg_key in cfg and cfg[cfg_key] is not None:
            _require_finite_nonneg(cfg[cfg_key], f"config.{cfg_key}", strict=True)
    if "seed" in cfg and cfg["seed"] is not None:
        if isinstance(cfg["seed"], bool) or not isinstance(cfg["seed"], int):
            raise ValueError(f"Benchmark JSON config.seed must be an integer, got {cfg['seed']!r}")
    if "grid_size" in cfg and cfg["grid_size"] is not None:
        _require_positive_int(cfg["grid_size"], "config.grid_size")
    results = report["results"]
    if not isinstance(results, list) or len(results) == 0:
        raise ValueError("Benchmark JSON 'results' must be a non-empty list.")
    required_row_keys = (
        "n_particles",
        "target_ratio",
        "achieved_ratio",
        "n_splats",
        "build_time_ms",
        "moments",
        "cgssplt1_moments",
        "projection_2d",
        "memory",
    )
    for idx, row in enumerate(results):
        if not isinstance(row, dict):
            raise ValueError(f"Benchmark JSON results[{idx}] must be a JSON object.")
        for rk in required_row_keys:
            if rk not in row:
                raise ValueError(f"Benchmark JSON results[{idx}] missing required key {rk!r}")
        _require_positive_int(row["n_particles"], f"results[{idx}].n_particles")
        _require_positive_int(row["n_splats"], f"results[{idx}].n_splats")
        _require_finite_nonneg(row["target_ratio"], f"results[{idx}].target_ratio", strict=True)
        _require_finite_nonneg(row["achieved_ratio"], f"results[{idx}].achieved_ratio", strict=True)
        _require_finite_nonneg(row["build_time_ms"], f"results[{idx}].build_time_ms")

        moments = row["moments"]
        if not isinstance(moments, dict):
            raise ValueError(f"Benchmark JSON results[{idx}].moments must be a JSON object.")
        for mk in ("mass_rel_err", "com_rel_err", "cov_rel_err"):
            if mk not in moments:
                raise ValueError(f"Benchmark JSON results[{idx}].moments missing required key {mk!r}")
            _require_finite_nonneg(moments[mk], f"results[{idx}].moments.{mk}")
        if moments.get("max_moment_rel_err") is not None:
            _require_finite_nonneg(moments["max_moment_rel_err"], f"results[{idx}].moments.max_moment_rel_err")

        rt_moments = row["cgssplt1_moments"]
        if not isinstance(rt_moments, dict):
            raise ValueError(f"Benchmark JSON results[{idx}].cgssplt1_moments must be a JSON object.")
        for mk in ("com_rel_err", "cov_rel_err"):
            if mk not in rt_moments:
                raise ValueError(f"Benchmark JSON results[{idx}].cgssplt1_moments missing required key {mk!r}")
            _require_finite_nonneg(rt_moments[mk], f"results[{idx}].cgssplt1_moments.{mk}")

        proj = row["projection_2d"]
        if not isinstance(proj, dict):
            raise ValueError(f"Benchmark JSON results[{idx}].projection_2d must be a JSON object.")
        if "rel_l2" not in proj:
            raise ValueError(f"Benchmark JSON results[{idx}].projection_2d missing required key 'rel_l2'")
        _require_finite_nonneg(proj["rel_l2"], f"results[{idx}].projection_2d.rel_l2")
        psnr = proj.get("psnr_db")
        if psnr is not None:
            if isinstance(psnr, bool) or not isinstance(psnr, (int, float)):
                raise ValueError(
                    f"Benchmark JSON results[{idx}].projection_2d.psnr_db must be null, finite number, or +inf, got {psnr!r}"
                )
            try:
                psnr_f = float(psnr)
            except OverflowError as exc:
                raise ValueError(
                    f"Benchmark JSON results[{idx}].projection_2d.psnr_db overflows float range: {psnr!r}"
                ) from exc
            if math.isnan(psnr_f) or (math.isinf(psnr_f) and psnr_f < 0.0):
                raise ValueError(
                    f"Benchmark JSON results[{idx}].projection_2d.psnr_db must be null, finite number, or +inf, got {psnr!r}"
                )

        mem = row["memory"]
        if not isinstance(mem, dict):
            raise ValueError(f"Benchmark JSON results[{idx}].memory must be a JSON object.")
        if "splat_mb" not in mem:
            raise ValueError(f"Benchmark JSON results[{idx}].memory missing required key 'splat_mb'")
        _require_finite_nonneg(mem["splat_mb"], f"results[{idx}].memory.splat_mb")
        if mem.get("vs_grid_256_f32_ratio") is not None:
            _require_finite_nonneg(mem["vs_grid_256_f32_ratio"], f"results[{idx}].memory.vs_grid_256_f32_ratio")


def load_or_run_benchmark(
    bench_json: Path | None,
    *,
    quick_counts: Sequence[int] = QUICK_COUNTS,
    quick_ratios: Sequence[float] = QUICK_RATIOS,
    quick_grid_size: int = QUICK_GRID_SIZE,
    quick_seed: int = QUICK_SEED,
) -> dict[str, Any]:
    """Load an existing benchmark JSON or run benchmark_astro_3dgs in quick mode."""
    if bench_json is not None:
        raw_path = str(bench_json)
        if not raw_path or "\x00" in raw_path:
            raise ValueError(f"Invalid benchmark JSON path: {bench_json!r}")
        bench_path = Path(raw_path)
        if not bench_path.is_file():
            raise FileNotFoundError(f"Benchmark JSON not found: {bench_path}")
        if bench_path.stat().st_size > MAX_BENCH_JSON_BYTES:
            raise ValueError(f"Benchmark JSON exceeds {MAX_BENCH_JSON_BYTES} byte limit: {bench_path}")
        try:
            with bench_path.open("rb") as fh:
                raw_bytes = fh.read(MAX_BENCH_JSON_BYTES + 1)
            if len(raw_bytes) > MAX_BENCH_JSON_BYTES:
                raise ValueError(f"Benchmark JSON exceeds {MAX_BENCH_JSON_BYTES} byte limit: {bench_path}")
            text = raw_bytes.decode("utf-8")
            report = json.loads(text, parse_constant=_reject_non_finite_json)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"Invalid benchmark JSON in {bench_path}: {exc}") from exc
    else:
        report = bench.run_benchmark(
            counts=quick_counts,
            ratios=quick_ratios,
            grid_size=quick_grid_size,
            seed=quick_seed,
        )
    validate_benchmark_report(report)
    return report


def _group_by_count(results: Sequence[dict[str, Any]]) -> dict[int, list[dict[str, Any]]]:
    """Group benchmark rows by n_particles, sorted by target_ratio ascending."""
    grouped: dict[int, list[dict[str, Any]]] = {}
    for row in results:
        n_part = int(row["n_particles"])
        grouped.setdefault(n_part, []).append(row)
    for n_part in grouped:
        grouped[n_part].sort(key=lambda r: float(r["target_ratio"]))
    return dict(sorted(grouped.items(), key=lambda kv: kv[0]))


def _format_count_label(n_particles: int) -> str:
    if n_particles >= 1_000_000 and n_particles % 1_000_000 == 0:
        return rf"$N = {n_particles // 1_000_000}\mathrm{{M}}$"
    if n_particles >= 1_000 and n_particles % 1_000 == 0:
        return rf"$N = {n_particles // 1_000}\mathrm{{k}}$"
    return rf"$N = {n_particles:,}$"


def _format_ratio_value(val: float) -> str:
    """Format a compression ratio without rounding non-integral values to integers."""
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f"{val:.3f}".rstrip("0").rstrip(".")


def _format_ratio_tick(val: float, _pos: Any) -> str:
    if val <= 0:
        return ""
    return rf"${_format_ratio_value(val)}\times$"


def _format_pct_tick(val: float, _pos: Any) -> str:
    pct = 100.0 * val
    if pct >= 10.0:
        return f"{pct:.0f}%"
    if pct >= 1.0:
        return f"{pct:.1f}%"
    return f"{pct:.2f}%"


def generate_fig1_moment_conservation_lod(
    report: dict[str, Any],
    out_dir: Path,
) -> tuple[Path, Path]:
    """Figure 1: 0th/1st/2nd moment conservation error vs octree LOD compression ratio."""
    grouped = _group_by_count(report["results"])
    max_n = max(grouped.keys())
    rows = grouped[max_n]

    ratios = np.array([max(float(r["achieved_ratio"]), 1.0) for r in rows], dtype=np.float64)
    target_ratios = [float(r["target_ratio"]) for r in rows]

    err_0 = np.array([max(float(r["moments"]["mass_rel_err"]), F64_PLOT_FLOOR) for r in rows])
    err_1 = np.array([max(float(r["moments"]["com_rel_err"]), F64_PLOT_FLOOR) for r in rows])
    err_2 = np.array([max(float(r["moments"]["cov_rel_err"]), F64_PLOT_FLOOR) for r in rows])
    err_rt_f32 = np.array(
        [
            max(
                float(r["cgssplt1_moments"]["com_rel_err"]),
                float(r["cgssplt1_moments"]["cov_rel_err"]),
                F64_PLOT_FLOOR,
            )
            for r in rows
        ]
    )

    fig, ax = plt.subplots(figsize=(SINGLE_COL_IN * 1.42, 3.25))

    ax.plot(
        ratios,
        err_0,
        color=OKABE_ITO["blue"],
        linestyle="-",
        marker="o",
        label=r"0th moment: Mass $M$ (f64)",
        zorder=4,
    )
    ax.plot(
        ratios,
        err_1,
        color=OKABE_ITO["bluish_green"],
        linestyle="--",
        marker="s",
        label=r"1st moment: COM $\boldsymbol{\mu}$ (f64)",
        zorder=4,
    )
    ax.plot(
        ratios,
        err_2,
        color=OKABE_ITO["vermilion"],
        linestyle="-.",
        marker="^",
        label=r"2nd moment: Cov. $\boldsymbol{\Sigma}$ (f64)",
        zorder=4,
    )
    ax.plot(
        ratios,
        err_rt_f32,
        color=OKABE_ITO["reddish_purple"],
        linestyle=":",
        marker="D",
        label=r"$\mathrm{CGSSPLT1}$ f32 pos/cov round-trip",
        zorder=3,
    )

    # Reference thresholds
    ax.axhline(
        1.0e-12,
        color=OKABE_ITO["black"],
        linestyle="--",
        linewidth=0.85,
        alpha=0.7,
        zorder=2,
    )
    ax.axhline(
        F64_EPS,
        color=OKABE_ITO["grey"],
        linestyle=":",
        linewidth=0.85,
        alpha=0.8,
        zorder=2,
    )

    ax.set_xscale("log", base=2)
    ax.set_yscale("log")

    x_min = max(0.8, float(np.min(ratios)) * 0.82)
    x_max = max(2.0, float(np.max(ratios)) * 1.25)
    y_top = max(8.0e-4, float(np.max(np.concatenate([err_0, err_1, err_2, err_rt_f32]))) * 10.0)
    ax.set_xlim(x_min, x_max)
    ax.set_ylim(5.0e-17, y_top)

    # Place clean threshold annotations in open space on the right
    ax.text(
        x_max * 0.94,
        1.5e-12,
        r"f64 conservation bound ($10^{-12}$)",
        ha="right",
        va="bottom",
        fontsize=7.2,
        color=OKABE_ITO["black"],
    )
    ax.text(
        x_max * 0.94,
        F64_EPS * 1.25,
        r"$\epsilon_{\mathrm{f64}} \approx 2.2 \times 10^{-16}$",
        ha="right",
        va="bottom",
        fontsize=7.0,
        color=OKABE_ITO["grey"],
    )

    ax.set_xticks(sorted(set(target_ratios)))
    ax.xaxis.set_major_formatter(FuncFormatter(_format_ratio_tick))
    ax.xaxis.set_minor_formatter(NullFormatter())
    ax.yaxis.set_major_locator(LogLocator(base=10.0, numticks=7))

    ax.set_xlabel(r"Octree LOD Compression Ratio ($N_{\mathrm{particles}} / N_{\mathrm{splats}}$)")
    ax.set_ylabel("Relative Moment Conservation Error")
    ax.set_title(
        rf"Exact Hierarchical Moment Conservation ({_format_count_label(max_n)})",
        pad=7,
    )

    ax.legend(loc="upper left", frameon=True)
    _style_box_axes(ax)
    fig.tight_layout(rect=(0.0, 0.06, 1.0, 1.0))
    fig.text(
        0.5,
        0.012,
        "3D / 2D rendering only; 1D QSO spectroscopy uses native particles/Voronoi cells.",
        ha="center",
        va="bottom",
        fontsize=6.6,
        style="italic",
        color=OKABE_ITO["black"],
    )
    return _save_figure(fig, out_dir, "fig1_moment_conservation_lod")


def generate_fig2_psnr_vs_prefix_budget(
    report: dict[str, Any],
    out_dir: Path,
) -> tuple[Path, Path]:
    """Figure 2: 2D column-density PSNR (dB) and CGSSPLT1 payload (MB) across independent octree LOD splat budgets."""
    grouped = _group_by_count(report["results"])
    cfg = report["config"]
    grid_f32_mb = _cfg_float(cfg, "grid_256_f32_mb", 64.0)
    grid_u8_mb = _cfg_float(cfg, "grid_256_u8_mb", 16.0)

    fig, (ax_psnr, ax_mb) = plt.subplots(1, 2, figsize=(DOUBLE_COL_IN, 3.25))

    all_budgets: list[float] = []
    all_psnr_budgets: list[float] = []
    all_psnrs: list[float] = []
    all_mbs: list[float] = []

    for idx, (n_part, rows) in enumerate(grouped.items()):
        color, linestyle, marker = SERIES_STYLES[idx % len(SERIES_STYLES)]
        label = _format_count_label(n_part)

        # Left panel: finite PSNR points across independently built octree LOD levels (ratio > 1, budget < 1)
        psnr_budgets: list[float] = []
        psnr_vals: list[float] = []
        for row in rows:
            budget = float(row["n_splats"]) / max(float(row["n_particles"]), 1.0)
            psnr = row["projection_2d"]["psnr_db"]
            if psnr is not None and math.isfinite(float(psnr)):
                psnr_budgets.append(budget)
                psnr_vals.append(float(psnr))
                all_budgets.append(budget)
                all_psnr_budgets.append(budget)
                all_psnrs.append(float(psnr))

        if psnr_budgets:
            order = np.argsort(psnr_budgets)
            ax_psnr.plot(
                np.asarray(psnr_budgets)[order],
                np.asarray(psnr_vals)[order],
                color=color,
                linestyle=linestyle,
                marker=marker,
                label=label,
            )

        # Right panel: all LOD budget fractions including 1.0 (100%)
        mb_budgets = [float(r["n_splats"]) / max(float(r["n_particles"]), 1.0) for r in rows]
        mb_vals = [max(float(r["memory"]["splat_mb"]), 1.0e-6) for r in rows]
        order_mb = np.argsort(mb_budgets)
        ax_mb.plot(
            np.asarray(mb_budgets)[order_mb],
            np.asarray(mb_vals)[order_mb],
            color=color,
            linestyle=linestyle,
            marker=marker,
            label=label,
        )
        all_budgets.extend(mb_budgets)
        all_mbs.extend(mb_vals)

    # Configure left panel (PSNR)
    ax_psnr.set_xscale("log")
    ax_psnr.axhline(
        30.0,
        color=OKABE_ITO["grey"],
        linestyle="--",
        linewidth=0.85,
        alpha=0.85,
    )
    if all_psnrs:
        y_lo = max(0.0, math.floor(min(all_psnrs) / 5.0) * 5.0 - 2.0)
        y_hi = math.ceil(max(all_psnrs) / 5.0) * 5.0 + 6.0
        ax_psnr.set_ylim(y_lo, y_hi)
    else:
        ax_psnr.set_ylim(20.0, 45.0)
    min_b = min(all_budgets) if all_budgets else 1.0 / 64.0
    psnr_x_lo = min_b * 0.78
    max_psnr_b = max(all_psnr_budgets) if all_psnr_budgets else max(all_budgets, default=0.25)
    psnr_x_hi = max(
        min_b * 1.35,
        0.55 if all_psnr_budgets else 1.15,
        min(1.15, max_psnr_b * 1.35),
    )
    if psnr_x_hi <= psnr_x_lo:
        psnr_x_hi = psnr_x_lo * 1.5
    ax_psnr.set_xlim(psnr_x_lo, psnr_x_hi)
    default_psnr_ticks = [
        t
        for t in (1.0 / 64.0, 1.0 / 16.0, 1.0 / 4.0, 0.5, 1.0)
        if psnr_x_lo <= t <= psnr_x_hi
    ]
    if not default_psnr_ticks and all_psnr_budgets:
        default_psnr_ticks = sorted(set(all_psnr_budgets))
    if default_psnr_ticks:
        ax_psnr.set_xticks(default_psnr_ticks)
    ax_psnr.xaxis.set_major_formatter(FuncFormatter(_format_pct_tick))
    ax_psnr.xaxis.set_minor_formatter(NullFormatter())

    ax_psnr.text(
        psnr_x_hi * 0.92,
        30.5,
        "30 dB visual fidelity",
        ha="right",
        va="bottom",
        fontsize=7.2,
        color=OKABE_ITO["grey"],
    )
    ax_psnr.text(
        0.97,
        0.04,
        r"$100\%$ budget: exact $1\times$ ($\mathrm{PSNR}\to\infty$)",
        transform=ax_psnr.transAxes,
        ha="right",
        va="bottom",
        fontsize=6.9,
        color=OKABE_ITO["black"],
    )
    ax_psnr.set_xlabel(r"LOD Splat Budget Fraction ($N_{\mathrm{splats}} / N_{\mathrm{particles}}$)")
    ax_psnr.set_ylabel("2D Column-Density PSNR (dB)")
    ax_psnr.set_title("Independent Octree LOD 2D Fidelity", pad=6)
    if all_psnrs:
        ax_psnr.legend(loc="upper left", frameon=True)
    _style_box_axes(ax_psnr)

    # Configure right panel (Payload Size MB)
    ax_mb.set_xscale("log")
    ax_mb.set_yscale("log")
    ax_mb.axhline(
        grid_f32_mb,
        color=OKABE_ITO["black"],
        linestyle="--",
        linewidth=0.9,
        alpha=0.8,
    )
    ax_mb.axhline(
        grid_u8_mb,
        color=OKABE_ITO["grey"],
        linestyle=":",
        linewidth=0.9,
        alpha=0.9,
    )
    unique_ratios = sorted(
        {float(r["target_ratio"]) for r in report["results"] if float(r["target_ratio"]) > 0.0},
        reverse=True,
    )
    mb_ticks = [1.0 / r for r in unique_ratios] if unique_ratios else [1.0 / 64.0, 1.0 / 16.0, 1.0 / 4.0, 1.0]
    max_b = max(all_budgets) if all_budgets else 1.0
    mb_x_lo = min(min_b, min(mb_ticks)) * 0.78
    mb_x_hi = max(1.35, max_b * 1.35, max(mb_ticks) * 1.35)
    ax_mb.set_xlim(mb_x_lo, mb_x_hi)
    y_min_mb = max(min(all_mbs) * 0.55 if all_mbs else 1.0e-3, 1.0e-6)
    y_max_mb = max(max(all_mbs) if all_mbs else 1.0, grid_f32_mb) * 2.4
    ax_mb.set_ylim(y_min_mb, y_max_mb)
    ax_mb.set_xticks(mb_ticks)
    ax_mb.xaxis.set_major_formatter(FuncFormatter(_format_pct_tick))
    ax_mb.xaxis.set_minor_formatter(NullFormatter())

    ax_mb.text(
        mb_x_lo * 1.09,
        grid_f32_mb * 1.12,
        rf"$256^3$ float32 grid ({grid_f32_mb:.0f} MB)",
        ha="left",
        va="bottom",
        fontsize=7.0,
        color=OKABE_ITO["black"],
    )
    ax_mb.text(
        mb_x_lo * 1.09,
        grid_u8_mb * 1.12,
        rf"$256^3$ uint8 grid ({grid_u8_mb:.0f} MB)",
        ha="left",
        va="bottom",
        fontsize=7.0,
        color=OKABE_ITO["grey"],
    )
    ax_mb.set_xlabel(r"LOD Splat Budget Fraction ($N_{\mathrm{splats}} / N_{\mathrm{particles}}$)")
    ax_mb.set_ylabel(r"$\mathrm{CGSSPLT1}$ Payload Size (MB)")
    ax_mb.set_title(r"$\mathrm{CGSSPLT1}$ Payload Footprint by LOD", pad=6)
    ax_mb.legend(loc="lower right", frameon=True)
    _style_box_axes(ax_mb)

    fig.tight_layout(rect=(0.0, 0.08, 1.0, 1.0), w_pad=1.8)
    fig.text(
        0.5,
        0.015,
        SCIENTIFIC_BOUNDARY_NOTE,
        ha="center",
        va="bottom",
        fontsize=7.3,
        style="italic",
        color=OKABE_ITO["black"],
    )
    return _save_figure(fig, out_dir, "fig2_psnr_vs_prefix_budget")


def generate_fig3_build_and_render_scaling(
    report: dict[str, Any],
    out_dir: Path,
) -> tuple[Path, Path]:
    """Figure 3: Zero-training CPU build time & CGSSPLT1 payload scaling across particle counts."""
    grouped = _group_by_count(report["results"])
    counts = sorted(grouped.keys())
    cfg = report["config"]
    grid_f32_mb = _cfg_float(cfg, "grid_256_f32_mb", 64.0)
    grid_u8_mb = _cfg_float(cfg, "grid_256_u8_mb", 16.0)

    all_ratios = sorted({float(r["target_ratio"]) for r in report["results"]})
    build_ratios = [r for r in all_ratios if r > 1.0 + 1.0e-12] or all_ratios

    fig, (ax_time, ax_mem) = plt.subplots(1, 2, figsize=(DOUBLE_COL_IN, 3.35))

    if len(counts) > 1:
        counts_arr = np.asarray(counts, dtype=np.float64)

        # Left panel: Zero-training CPU build time (ms) vs particle count N
        ref_times_for_slope: list[tuple[float, float]] = []
        for idx, ratio in enumerate(build_ratios):
            color, linestyle, marker = SERIES_STYLES[idx % len(SERIES_STYLES)]
            xs: list[float] = []
            ys: list[float] = []
            for n_part in counts:
                for row in grouped[n_part]:
                    if math.isclose(float(row["target_ratio"]), ratio, rel_tol=1e-6):
                        xs.append(float(n_part))
                        ys.append(max(float(row["build_time_ms"]), 1.0e-3))
            if xs:
                ax_time.plot(
                    xs,
                    ys,
                    color=color,
                    linestyle=linestyle,
                    marker=marker,
                    label=rf"LOD ${_format_ratio_value(ratio)}\times$",
                )
                if idx == 0:
                    ref_times_for_slope = list(zip(xs, ys))

        # O(N log N) reference guide line anchored to the first curve
        if ref_times_for_slope and ref_times_for_slope[0][0] > 1.0:
            x0, y0 = ref_times_for_slope[0]
            ref_y = (
                y0
                * 1.45
                * (counts_arr * np.log2(counts_arr))
                / (x0 * math.log2(x0))
            )
            ax_time.plot(
                counts_arr,
                ref_y,
                color=OKABE_ITO["grey"],
                linestyle="--",
                linewidth=0.9,
                label=r"$\mathcal{O}(N \log N)$ guide",
            )

        ax_time.set_xscale("log")
        ax_time.set_yscale("log")
        ax_time.set_xlabel(r"Input Gas Particle Count ($N_{\mathrm{particles}}$)")
        ax_time.set_ylabel("Zero-Training CPU Build Time (ms)")
        ax_time.set_title("Training-Free Octree Build Scaling", pad=6)
        ax_time.legend(loc="upper left", frameon=True)
        _style_box_axes(ax_time)

        # Right panel: CGSSPLT1 payload size (MB) vs particle count N
        for idx, ratio in enumerate(all_ratios):
            color, linestyle, marker = SERIES_STYLES[idx % len(SERIES_STYLES)]
            xs_m: list[float] = []
            ys_m: list[float] = []
            for n_part in counts:
                for row in grouped[n_part]:
                    if math.isclose(float(row["target_ratio"]), ratio, rel_tol=1e-6):
                        xs_m.append(float(n_part))
                        ys_m.append(float(row["memory"]["splat_mb"]))
            if xs_m:
                ax_mem.plot(
                    xs_m,
                    ys_m,
                    color=color,
                    linestyle=linestyle,
                    marker=marker,
                    label=rf"LOD ${_format_ratio_value(ratio)}\times$",
                )

        ax_mem.axhline(
            grid_f32_mb,
            color=OKABE_ITO["black"],
            linestyle="--",
            linewidth=0.9,
            alpha=0.8,
        )
        ax_mem.axhline(
            grid_u8_mb,
            color=OKABE_ITO["grey"],
            linestyle=":",
            linewidth=0.9,
            alpha=0.9,
        )
        ax_mem.text(
            counts_arr[0],
            grid_f32_mb * 1.12,
            rf"$256^3$ f32 ({grid_f32_mb:.0f} MB)",
            ha="left",
            va="bottom",
            fontsize=7.0,
            color=OKABE_ITO["black"],
        )
        ax_mem.text(
            counts_arr[0],
            grid_u8_mb * 1.12,
            rf"$256^3$ u8 ({grid_u8_mb:.0f} MB)",
            ha="left",
            va="bottom",
            fontsize=7.0,
            color=OKABE_ITO["grey"],
        )

        ax_mem.set_xscale("log")
        ax_mem.set_yscale("log")
        all_mb_vals = [max(float(r["memory"]["splat_mb"]), 1.0e-6) for r in report["results"]]
        ax_mem.set_ylim(max(min(all_mb_vals) * 0.08, 1.0e-6), max(max(all_mb_vals), grid_f32_mb) * 2.6)
        ax_mem.set_xlabel(r"Input Gas Particle Count ($N_{\mathrm{particles}}$)")
        ax_mem.set_ylabel(r"$\mathrm{CGSSPLT1}$ Payload Size (MB)")
        ax_mem.set_title(r"$\mathrm{CGSSPLT1}$ Memory Scaling vs. Voxel Grids", pad=6)
        ax_mem.legend(loc="lower right", frameon=True, ncol=2)
        _style_box_axes(ax_mem)
    else:
        # Single particle count (e.g. --hdf5 snapshot mode): clean bar comparison across LODs
        n_part = counts[0]
        rows = grouped[n_part]
        labels = [rf"${_format_ratio_value(float(r['target_ratio']))}\times$" for r in rows]
        x_pos = np.arange(len(rows), dtype=np.float64)
        build_ms = [float(r["build_time_ms"]) for r in rows]
        splat_mb = [max(float(r["memory"]["splat_mb"]), 1.0e-6) for r in rows]

        ax_time.bar(
            x_pos,
            build_ms,
            color=OKABE_ITO["blue"],
            edgecolor=OKABE_ITO["black"],
            linewidth=0.7,
        )
        ax_time.set_xticks(x_pos)
        ax_time.set_xticklabels(labels)
        ax_time.set_xlabel("Octree LOD Compression Ratio")
        ax_time.set_ylabel("Zero-Training CPU Build Time (ms)")
        ax_time.set_title(rf"CPU Build Time ({_format_count_label(n_part)})", pad=6)
        _style_box_axes(ax_time)

        ax_mem.bar(
            x_pos,
            splat_mb,
            color=OKABE_ITO["bluish_green"],
            edgecolor=OKABE_ITO["black"],
            linewidth=0.7,
            label=r"$\mathrm{CGSSPLT1}$",
        )
        ax_mem.axhline(
            grid_f32_mb,
            color=OKABE_ITO["black"],
            linestyle="--",
            linewidth=0.9,
            label=rf"$256^3$ f32 ({grid_f32_mb:.0f} MB)",
        )
        ax_mem.axhline(
            grid_u8_mb,
            color=OKABE_ITO["grey"],
            linestyle=":",
            linewidth=0.9,
            label=rf"$256^3$ u8 ({grid_u8_mb:.0f} MB)",
        )
        ax_mem.set_yscale("log")
        ax_mem.set_xticks(x_pos)
        ax_mem.set_xticklabels(labels)
        ax_mem.set_xlabel("Octree LOD Compression Ratio")
        ax_mem.set_ylabel(r"$\mathrm{CGSSPLT1}$ Payload Size (MB)")
        ax_mem.set_title(r"$\mathrm{CGSSPLT1}$ Footprint vs. Voxel Grids", pad=6)
        ax_mem.legend(loc="upper right", frameon=True)
        _style_box_axes(ax_mem)

    fig.tight_layout(rect=(0.0, 0.08, 1.0, 1.0), w_pad=1.8)
    fig.text(
        0.5,
        0.015,
        SCIENTIFIC_BOUNDARY_NOTE,
        ha="center",
        va="bottom",
        fontsize=7.3,
        style="italic",
        color=OKABE_ITO["black"],
    )
    return _save_figure(fig, out_dir, "fig3_build_and_render_scaling")


_LATEX_ESCAPE_MAP = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}
_LATEX_ESCAPE_RE = re.compile("|".join(re.escape(k) for k in _LATEX_ESCAPE_MAP))


def _latex_escape(text: str) -> str:
    """Escape special LaTeX characters in plain text strings in a single pass."""
    return _LATEX_ESCAPE_RE.sub(lambda m: _LATEX_ESCAPE_MAP[m.group(0)], text)


def _fmt_sci_tex(val: float) -> str:
    """Format a non-negative float in clean LaTeX scientific notation."""
    if not math.isfinite(val):
        return r"$\mathrm{NaN}$" if math.isnan(val) else r"$\infty$"
    if val == 0.0:
        return r"$0$"
    exp = int(math.floor(math.log10(abs(val))))
    mant = val / (10.0**exp)
    if mant >= 9.995:
        mant /= 10.0
        exp += 1
    return rf"${mant:.2f} \times 10^{{{exp}}}$"


def render_latex_table(report: dict[str, Any]) -> str:
    """Render an Elsevier elsarticle-ready booktabs LaTeX table from benchmark JSON."""
    cfg = report.get("config") or {}
    summary = report.get("summary") or {}
    rows = sorted(
        report["results"],
        key=lambda r: (int(r["n_particles"]), float(r["target_ratio"])),
    )

    grid_f32_mb = _cfg_float(cfg, "grid_256_f32_mb", 64.0)

    raw_seed = cfg.get("seed")
    seed_val = int(raw_seed) if raw_seed is not None else QUICK_SEED
    raw_grid_size = cfg.get("grid_size")
    grid_size_val = int(raw_grid_size) if raw_grid_size is not None else QUICK_GRID_SIZE
    raw_fov = cfg.get("fov_kpc")
    fov_kpc_val = float(raw_fov) if raw_fov is not None else 70.0

    snap = report.get("snapshot")
    if isinstance(snap, dict):
        snap_name = _latex_escape(Path(str(snap.get("path") or "snapshot.hdf5")).name or "snapshot.hdf5")
        sim_code = _latex_escape(str(snap.get("sim_code") or "HDF5"))
        source_desc = (
            f"HDF5 snapshot \\texttt{{{snap_name}}} ({sim_code}; "
            f"seed {seed_val}, {grid_size_val}$\\times${grid_size_val} "
            f"projection over {fov_kpc_val:.1f}~kpc FOV)"
        )
    else:
        source_desc = (
            f"synthetic multi-phase galaxy benchmark "
            f"(seed {seed_val}, {grid_size_val}$\\times${grid_size_val} "
            f"projection over {fov_kpc_val:.1f}~kpc FOV)"
        )

    raw_worst_f64 = summary.get("max_moment_rel_err")
    if raw_worst_f64 is not None:
        worst_f64_mom = float(raw_worst_f64)
    else:
        worst_f64_mom = max(
            float(
                r["moments"]["max_moment_rel_err"]
                if r["moments"].get("max_moment_rel_err") is not None
                else max(
                    float(r["moments"]["mass_rel_err"]),
                    float(r["moments"]["com_rel_err"]),
                    float(r["moments"]["cov_rel_err"]),
                )
            )
            for r in rows
        )
    raw_worst_f32 = summary.get("cgssplt1_max_f32_moment_rel_err")
    if raw_worst_f32 is not None:
        worst_f32_mom = float(raw_worst_f32)
    else:
        worst_f32_mom = max(
            max(
                float(r["cgssplt1_moments"]["com_rel_err"]),
                float(r["cgssplt1_moments"]["cov_rel_err"]),
            )
            for r in rows
        )

    caption = (
        f"Training-free moment-conserving hierarchical Astro-3DGS benchmark results for the "
        f"{source_desc}. Global 0th/1st/2nd moments are conserved to worst-case relative error "
        f"{_fmt_sci_tex(worst_f64_mom)} in float64, while serialized "
        f"64-byte \\texttt{{CGSSPLT1}} records preserve float32 position/covariance moments to "
        f"{_fmt_sci_tex(worst_f32_mom)}. "
        f"Astro-3DGS is strictly scoped to 3D \\& 2D rendering; 1D QSO absorption spectroscopy "
        f"remains 100\\% on native Voronoi/SPH cells."
    )

    lines: list[str] = [
        "% Auto-generated by scripts/generate_ac_paper_figures.py — do not hand-edit.",
        r"\begin{table*}[t]",
        r"\centering",
        rf"\caption{{{caption}}}",
        r"\label{tab:astro3dgs_benchmarks}",
        r"\small",
        r"\setlength{\tabcolsep}{4.5pt}",
        r"\begin{tabular}{rrrcrrrrrr}",
        r"\toprule",
        (
            r"$N_{\mathrm{part}}$ & Target & $N_{\mathrm{splats}}$ & "
            r"$\max \varepsilon_{\mathrm{mom}}$ (f64) & "
            r"$\varepsilon_{\mathrm{CGSSPLT1}}$ (f32) & "
            r"2D Rel.\ $L_2$ & PSNR (dB) & Size (MB) & "
            r"vs.\ $256^3$ f32 & Build (ms) \\"
        ),
        r"\midrule",
    ]

    prev_n: int | None = None
    for row in rows:
        n_part = int(row["n_particles"])
        if prev_n is not None and n_part != prev_n:
            lines.append(r"\midrule")
        prev_n = n_part

        target_ratio = float(row["target_ratio"])
        n_splats = int(row["n_splats"])
        max_mom_err = float(
            row["moments"]["max_moment_rel_err"]
            if row["moments"].get("max_moment_rel_err") is not None
            else max(
                float(row["moments"]["mass_rel_err"]),
                float(row["moments"]["com_rel_err"]),
                float(row["moments"]["cov_rel_err"]),
            )
        )
        rt_f32_err = max(
            float(row["cgssplt1_moments"]["com_rel_err"]),
            float(row["cgssplt1_moments"]["cov_rel_err"]),
        )
        rel_l2 = float(row["projection_2d"]["rel_l2"])
        psnr = row["projection_2d"].get("psnr_db")
        if psnr is None:
            psnr_tex = r"$\infty$"
        else:
            psnr_val = float(psnr)
            if math.isnan(psnr_val):
                psnr_tex = r"$\mathrm{NaN}$"
            elif math.isinf(psnr_val):
                psnr_tex = r"$-\infty$" if psnr_val < 0.0 else r"$\infty$"
            else:
                psnr_tex = f"{psnr_val:.2f}"
        splat_mb = float(row["memory"]["splat_mb"])
        raw_vs_f32 = row["memory"].get("vs_grid_256_f32_ratio")
        vs_f32 = float(raw_vs_f32) if raw_vs_f32 is not None else (grid_f32_mb / max(splat_mb, 1.0e-12))
        build_ms = float(row["build_time_ms"])

        lines.append(
            f"{n_part:,} & "
            f"${_format_ratio_value(target_ratio)}\\times$ & "
            f"{n_splats:,} & "
            f"{_fmt_sci_tex(max_mom_err)} & "
            f"{_fmt_sci_tex(rt_f32_err)} & "
            f"{rel_l2:.4f} & "
            f"{psnr_tex} & "
            f"{splat_mb:.3f} & "
            f"${vs_f32:.1f}\\times$ & "
            f"{build_ms:.2f} \\\\"
        )

    lines.extend(
        [
            r"\bottomrule",
            r"\end{tabular}",
            r"\end{table*}",
            "",
        ]
    )
    return "\n".join(lines)


def generate_all_artifacts(
    report: dict[str, Any],
    out_dir: Path,
) -> dict[str, Path]:
    """Generate all 3 publication figures (.pdf + .png) and Table 1 (.tex)."""
    validate_benchmark_report(report)
    out_path = Path(out_dir)
    if out_path.exists() and not out_path.is_dir():
        raise ValueError(f"Output path exists and is not a directory: {out_path}")
    configure_publication_style()
    out_path.mkdir(parents=True, exist_ok=True)

    fig1_pdf, fig1_png = generate_fig1_moment_conservation_lod(report, out_path)
    fig2_pdf, fig2_png = generate_fig2_psnr_vs_prefix_budget(report, out_path)
    fig3_pdf, fig3_png = generate_fig3_build_and_render_scaling(report, out_path)

    table_tex_path = out_path / "table1_benchmarks.tex"
    table_tex_path.write_text(render_latex_table(report), encoding="utf-8")

    return {
        "fig1_pdf": fig1_pdf,
        "fig1_png": fig1_png,
        "fig2_pdf": fig2_pdf,
        "fig2_png": fig2_png,
        "fig3_pdf": fig3_pdf,
        "fig3_png": fig3_png,
        "table1_tex": table_tex_path,
    }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Generate Astronomy & Computing publication figures (.pdf/.png @ 300 DPI) "
            "and elsarticle LaTeX benchmark table from Astro-3DGS benchmark results."
        )
    )
    parser.add_argument(
        "--bench-json",
        type=Path,
        default=None,
        help=(
            "Path to JSON output from scripts/benchmark_astro_3dgs.py. "
            "If omitted, runs benchmark_astro_3dgs in quick synthetic mode."
        ),
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path("paper/figures"),
        help="Output directory for generated .pdf, .png, and table1_benchmarks.tex files",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress summary stdout output",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        report = load_or_run_benchmark(args.bench_json)
        artifacts = generate_all_artifacts(report, args.out_dir)
    except (FileNotFoundError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if not args.quiet:
        print(f"Generated {len(artifacts)} Astronomy & Computing artifacts in {args.out_dir}:")
        for key, path in artifacts.items():
            print(f"  - {key}: {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
