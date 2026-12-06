"""Tests for scripts/generate_ac_paper_figures.py (Wave 102A Astronomy & Computing figures)."""

from __future__ import annotations

import json
import re
import shlex
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import benchmark_astro_3dgs as bench  # noqa: E402
import generate_ac_paper_figures as gen  # noqa: E402

EXPECTED_FILES = (
    "fig1_moment_conservation_lod.pdf",
    "fig1_moment_conservation_lod.png",
    "fig2_psnr_vs_prefix_budget.pdf",
    "fig2_psnr_vs_prefix_budget.png",
    "fig3_build_and_render_scaling.pdf",
    "fig3_build_and_render_scaling.png",
    "table1_benchmarks.tex",
)


def _sample_bench_report() -> dict[str, Any]:
    """Build a small deterministic synthetic benchmark report matching astro-3dgs-bench-v1."""
    return bench.run_benchmark(
        counts=(500, 1000),
        ratios=(1.0, 4.0, 16.0, 64.0),
        grid_size=32,
        seed=42,
    )


def _assert_valid_artifacts(out_dir: Path) -> None:
    """Verify all expected PDFs, PNGs, and LaTeX table exist and have valid magic bytes."""
    for filename in EXPECTED_FILES:
        path = out_dir / filename
        assert path.is_file(), f"Missing generated artifact: {filename}"
        size = path.stat().st_size
        assert size > 0, f"Artifact is empty: {filename}"
        raw = path.read_bytes()
        if filename.endswith(".pdf"):
            assert raw.startswith(b"%PDF-"), f"Invalid PDF header in {filename}"
            assert size > 2_000, f"PDF unexpectedly small ({size} B): {filename}"
        elif filename.endswith(".png"):
            assert raw.startswith(b"\x89PNG\r\n\x1a\n"), f"Invalid PNG signature in {filename}"
            assert size > 5_000, f"PNG unexpectedly small ({size} B): {filename}"


def test_cli_with_bench_json_generates_all_artifacts(tmp_path: Path) -> None:
    bench_json = tmp_path / "bench.json"
    out_dir = tmp_path / "figures"
    report = _sample_bench_report()
    bench_json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "generate_ac_paper_figures.py"),
            "--bench-json",
            str(bench_json),
            "--out-dir",
            str(out_dir),
            "--quiet",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"CLI failed: stdout={proc.stdout}\nstderr={proc.stderr}"
    _assert_valid_artifacts(out_dir)


def test_cli_quick_mode_without_bench_json(tmp_path: Path) -> None:
    out_dir = tmp_path / "quick_figures"
    rc = gen.main(["--out-dir", str(out_dir), "--quiet"])
    assert rc == 0
    _assert_valid_artifacts(out_dir)


def test_latex_table_syntax_and_deterministic_values(tmp_path: Path) -> None:
    report = _sample_bench_report()
    tex_a = gen.render_latex_table(report)
    tex_b = gen.render_latex_table(report)
    assert tex_a == tex_b, "LaTeX table generation must be byte-for-byte deterministic"

    # Structural elsarticle + booktabs checks
    assert r"\begin{table*}[t]" in tex_a
    assert r"\end{table*}" in tex_a
    assert r"\begin{tabular}{rrrcrrrrrr}" in tex_a
    assert r"\end{tabular}" in tex_a
    assert r"\toprule" in tex_a
    assert r"\midrule" in tex_a
    assert r"\bottomrule" in tex_a
    assert r"\label{tab:astro3dgs_benchmarks}" in tex_a

    # Scientific boundary statement must be explicit in caption
    assert "1D QSO absorption spectroscopy remains 100\\% on native Voronoi/SPH cells" in tex_a

    # Balanced braces across the entire LaTeX document
    depth = 0
    for ch in tex_a:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            assert depth >= 0, "Unmatched closing brace in LaTeX table"
    assert depth == 0, f"Unbalanced braces in LaTeX table (net depth {depth})"

    # Every data row has exactly 10 columns (9 '&' separators) and ends with '\\'
    data_lines = [
        line
        for line in tex_a.splitlines()
        if line and line[0].isdigit() and "&" in line
    ]
    assert len(data_lines) == len(report["results"])
    for line in data_lines:
        assert line.count("&") == 9, f"Expected 9 '&' separators in row: {line}"
        assert line.rstrip().endswith(r"\\"), f"Row missing LaTeX line break: {line}"

    # Verify exact JSON -> LaTeX numeric values for every row
    for row in report["results"]:
        n_part_str = f"{int(row['n_particles']):,}"
        n_splats_str = f"{int(row['n_splats']):,}"
        rel_l2_str = f"{float(row['projection_2d']['rel_l2']):.4f}"
        splat_mb_str = f"{float(row['memory']['splat_mb']):.3f}"
        build_ms_str = f"{float(row['build_time_ms']):.2f}"
        psnr = row["projection_2d"]["psnr_db"]
        psnr_str = r"$\infty$" if psnr is None else f"{float(psnr):.2f}"

        pattern = (
            re.escape(n_part_str)
            + r"\s*&\s*\$\d+(?:\.\d+)?\\times\$\s*&\s*"
            + re.escape(n_splats_str)
            + r"\s*&.*?"
            + re.escape(rel_l2_str)
            + r"\s*&\s*"
            + re.escape(psnr_str)
            + r"\s*&\s*"
            + re.escape(splat_mb_str)
            + r"\s*&.*?"
            + re.escape(build_ms_str)
        )
        assert re.search(pattern, tex_a), f"Row values not found in LaTeX table for {row['n_particles']} @ {row['target_ratio']}x"


def test_single_count_hdf5_style_report_generates_cleanly(tmp_path: Path) -> None:
    """Verify single-particle-count JSON (as produced by --hdf5 mode) renders all 3 figures + table."""
    report = bench.run_benchmark(
        counts=(800,),
        ratios=(1.0, 4.0, 16.0, 64.0),
        grid_size=32,
        seed=7,
    )
    report["config"]["mode"] = "hdf5"
    report["snapshot"] = {
        "path": "/data/snap_600_fire2.hdf5",
        "sim_code": "FIRE-2 / GIZMO",
        "radius_source": "SmoothingLength",
        "total_gas_particles": 800,
        "loaded_particles": 800,
        "box_size_kpc": 100.0,
        "hubble_param": 0.702,
        "redshift": 0.0,
        "scale_factor": 1.0,
    }

    out_dir = tmp_path / "hdf5_figures"
    artifacts = gen.generate_all_artifacts(report, out_dir)
    assert len(artifacts) == len(EXPECTED_FILES)
    _assert_valid_artifacts(out_dir)

    tex = (out_dir / "table1_benchmarks.tex").read_text(encoding="utf-8")
    assert r"snap\_600\_fire2.hdf5" in tex
    assert "FIRE-2 / GIZMO" in tex


def test_validate_benchmark_report_rejects_malformed_json() -> None:
    with pytest.raises(ValueError, match="missing required top-level key"):
        gen.validate_benchmark_report({"config": {}, "summary": {}})

    with pytest.raises(ValueError, match="non-empty list"):
        gen.validate_benchmark_report({"config": {}, "summary": {}, "results": []})


def test_deterministic_pdf_and_png_bytes(tmp_path: Path) -> None:
    """Two separate runs on the same report must produce byte-for-byte identical PDFs and PNGs."""
    report = _sample_bench_report()
    out_a = tmp_path / "run_a"
    out_b = tmp_path / "run_b"
    gen.generate_all_artifacts(report, out_a)
    gen.generate_all_artifacts(report, out_b)

    for filename in EXPECTED_FILES:
        bytes_a = (out_a / filename).read_bytes()
        bytes_b = (out_b / filename).read_bytes()
        assert bytes_a == bytes_b, f"Artifact is not byte-for-byte deterministic: {filename}"


def test_fractional_ratios_and_edge_cases(tmp_path: Path) -> None:
    """Preserve fractional ratios and handle zero errors, single-ratio 1x, and missing optional keys."""
    report = bench.run_benchmark(
        counts=(400,),
        ratios=(1.0, 1.5, 2.25),
        grid_size=32,
        seed=11,
    )
    out_dir = tmp_path / "fractional"
    gen.generate_all_artifacts(report, out_dir)
    _assert_valid_artifacts(out_dir)

    tex = (out_dir / "table1_benchmarks.tex").read_text(encoding="utf-8")
    assert r"$1\times$" in tex
    assert r"$1.5\times$" in tex
    assert r"$2.25\times$" in tex

    # Minimal report: zero moment errors, single 1x ratio (psnr_db=None), missing optional keys
    minimal_report: dict[str, Any] = {
        "config": {},
        "summary": {},
        "results": [
            {
                "n_particles": 500,
                "target_ratio": 1.0,
                "achieved_ratio": 1.0,
                "n_splats": 500,
                "build_time_ms": 0.0,
                "moments": {
                    "mass_rel_err": 0.0,
                    "com_rel_err": 0.0,
                    "cov_rel_err": 0.0,
                },
                "cgssplt1_moments": {
                    "mass_rel_err": 0.0,
                    "com_rel_err": 0.0,
                    "cov_rel_err": 0.0,
                },
                "projection_2d": {
                    "rel_l2": 0.0,
                    "psnr_db": None,
                },
                "memory": {
                    "splat_mb": 0.031,
                },
            }
        ],
    }
    minimal_dir = tmp_path / "minimal"
    gen.generate_all_artifacts(minimal_report, minimal_dir)
    _assert_valid_artifacts(minimal_dir)
    minimal_tex = (minimal_dir / "table1_benchmarks.tex").read_text(encoding="utf-8")
    assert r"$\infty$" in minimal_tex
    assert r"$0$" in minimal_tex


def test_manuscript_references_all_generated_artifacts() -> None:
    """Verify paper/ac_astro3dgs/manuscript.tex cleanly references all generated figures and table."""
    repo_root = SCRIPTS_DIR.parent
    manuscript_path = repo_root / "paper" / "ac_astro3dgs" / "manuscript.tex"
    readme_path = repo_root / "paper" / "ac_astro3dgs" / "README.md"

    assert manuscript_path.is_file(), f"Missing manuscript: {manuscript_path}"
    assert readme_path.is_file(), f"Missing manuscript README: {readme_path}"

    manuscript_tex = manuscript_path.read_text(encoding="utf-8")
    readme_md = readme_path.read_text(encoding="utf-8")

    # Every generated PDF figure must be wired into an \includegraphics command
    expected_pdfs = [name for name in EXPECTED_FILES if name.endswith(".pdf")]
    assert len(expected_pdfs) == 3
    for pdf_name in expected_pdfs:
        pattern = re.compile(
            r"\\includegraphics(?:\[[^\]]*\])?\{figures/" + re.escape(pdf_name) + r"\}"
        )
        assert pattern.search(manuscript_tex), (
            f"manuscript.tex missing \\includegraphics reference to figures/{pdf_name}"
        )
        assert pdf_name.removesuffix(".pdf") in readme_md, (
            f"README.md missing reference to {pdf_name}"
        )

    # Generated LaTeX benchmark table must be included via \input and cross-referenced
    assert r"\input{figures/table1_benchmarks.tex}" in manuscript_tex
    assert r"\ref{tab:astro3dgs_benchmarks}" in manuscript_tex
    assert "table1_benchmarks.tex" in readme_md

    # Caption wording must match Figure 2's Codex P1 title ("Independent Octree LOD 2D Fidelity")
    assert "Independent Octree LOD 2D Fidelity" in manuscript_tex

    # README must document the full paper-scale figure generator invocation
    assert "scripts/generate_ac_paper_figures.py" in readme_md
    assert "--out-dir paper/ac_astro3dgs/figures" in readme_md
    # Quick smoke run must not overwrite paper/ac_astro3dgs/figures consumed by manuscript.tex
    assert "generate_ac_paper_figures.py --out-dir paper/ac_astro3dgs/figures" not in readme_md
    assert "--out-dir /tmp/halosight_ac_smoke_figures" in readme_md


def test_readme_cli_invocations_parse_cleanly() -> None:
    """Every benchmark_astro_3dgs.py / generate_ac_paper_figures.py command in README must parse cleanly."""
    readme_path = SCRIPTS_DIR.parent / "paper" / "ac_astro3dgs" / "README.md"
    readme_md = readme_path.read_text(encoding="utf-8")

    # Join shell line continuations and split chained commands on '&&'
    normalized = readme_md.replace("\\\n", " ")
    bench_cmds = 0
    fig_cmds = 0
    for block in re.findall(r"```bash\n(.*?)```", normalized, flags=re.DOTALL):
        for stmt in block.split("&&"):
            tokens = shlex.split(stmt.strip())
            if len(tokens) >= 2 and tokens[0] in ("python3", "python"):
                script = tokens[1]
                argv = tokens[2:]
                if script == "scripts/benchmark_astro_3dgs.py":
                    parsed = bench.parse_args(argv)
                    assert parsed.grid_size >= 1
                    bench_cmds += 1
                elif script == "scripts/generate_ac_paper_figures.py":
                    gen.parse_args(argv)
                    fig_cmds += 1

    assert bench_cmds >= 2
    assert fig_cmds >= 3


def test_latex_escape_single_pass_and_hdf5_table_caption(tmp_path: Path) -> None:
    assert gen._latex_escape(r"a\b_c{d}") == r"a\textbackslash{}b\_c\{d\}"
    assert gen._latex_escape("100% & $1 #2 ~ ^") == r"100\% \& \$1 \#2 \textasciitilde{} \textasciicircum{}"

    report = bench.run_benchmark(
        counts=(300,),
        ratios=(1.0, 4.0),
        grid_size=40,
        fov_kpc=55.5,
        seed=19,
    )
    report["config"]["mode"] = "hdf5"
    report["snapshot"] = {
        "path": r"/data/snap_600\sub_01.hdf5",
        "sim_code": "FIRE-2 / GIZMO",
    }
    tex = gen.render_latex_table(report)
    assert r"snap\_600\textbackslash{}sub\_01.hdf5" in tex
    assert "seed 19" in tex
    assert r"40$\times$40 projection over 55.5~kpc FOV" in tex


def test_fig2_single_1x_ratio_limits_and_dynamic_xticks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured_axes: list[tuple[Any, Any]] = []
    orig_subplots = gen.plt.subplots

    def _spy_subplots(*args: Any, **kwargs: Any) -> Any:
        fig, axes = orig_subplots(*args, **kwargs)
        if hasattr(axes, "__len__") and len(axes) == 2:
            captured_axes.append((axes[0], axes[1]))
        return fig, axes

    monkeypatch.setattr(gen.plt, "subplots", _spy_subplots)

    # 1x-only report: psnr_db is None for every row -> ax_psnr x-limits must still be strictly increasing
    report_1x = bench.run_benchmark(counts=(300,), ratios=(1.0,), grid_size=24, seed=5)
    gen.configure_publication_style()
    gen.generate_fig2_psnr_vs_prefix_budget(report_1x, tmp_path / "only_1x")
    ax_psnr_1x, ax_mb_1x = captured_axes[-1]
    x_lo, x_hi = ax_psnr_1x.get_xlim()
    assert x_lo < x_hi
    assert list(ax_mb_1x.get_xticks()) == pytest.approx([1.0])

    # Custom non-default ratios: ax_mb x-ticks must derive from report ratios (not hardcoded 4x/16x/64x)
    report_custom = bench.run_benchmark(counts=(300,), ratios=(1.0, 2.0, 8.0), grid_size=24, seed=5)
    gen.generate_fig2_psnr_vs_prefix_budget(report_custom, tmp_path / "custom")
    ax_psnr_c, ax_mb_c = captured_axes[-1]
    cx_lo, cx_hi = ax_psnr_c.get_xlim()
    assert cx_lo < cx_hi
    assert list(ax_mb_c.get_xticks()) == pytest.approx([1.0 / 8.0, 1.0 / 2.0, 1.0])

