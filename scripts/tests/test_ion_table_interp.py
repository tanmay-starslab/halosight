"""The Python copy of the ion-table interpolation against the Rust one and against CLOUDY itself."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import ion_table_interp as iti  # noqa: E402

DATA = ROOT / "crates" / "cgs-core" / "data"
FIXTURE = ROOT / "crates" / "cgs-core" / "tests" / "data" / "ion_table_direct_cloudy.tsv"
TABLES = {
    "c17-fg11": ("cloudy_ions_16.bin", "cloudy_ions_meta.json"),
    "c23-fg20": ("cloudy_ions_16_c23_fg20.bin", "cloudy_ions_c23_fg20_meta.json"),
}


def rows() -> list[dict]:
    lines = [r for r in FIXTURE.read_text().splitlines() if not r.startswith("#")]
    head = lines[0].split("\t")
    return [dict(zip(head, r.split("\t"))) for r in lines[1:]]


def test_python_and_rust_give_the_same_fractions():
    """`tests/ion_table_direct_cloudy.rs` asserts the same column of the same file."""
    for model, (binary, meta) in TABLES.items():
        m = json.loads((DATA / meta).read_text())
        q = np.fromfile(DATA / binary, np.uint8).reshape(m["shape"])
        axes = (np.array(m["redshifts"]), np.linspace(-7, 4, 56), np.linspace(-3, 1, 6), np.linspace(3, 9, 61))
        sel = [r for r in rows() if r["model"] == model]
        assert len(sel) >= 100
        for ion in {r["ion"] for r in sel}:
            mine = [r for r in sel if r["ion"] == ion]
            logf = -12.0 + q[m["ions"].index(ion)] / 255.0 * 12.0
            p = [np.array([float(r[k]) for r in mine]) for k in ("z", "log_nh", "log_z", "log_t")]
            got = np.clip(iti.interpolate_logf(logf, model[4:], *axes, *p), -12, 0)
            np.testing.assert_allclose(got, [float(r["table"]) for r in mine], atol=2e-5)


def test_the_background_rates_are_the_ones_of_the_grid_script():
    # FG11: the published rates the thin-gas H I test of ionization.rs uses, to their two digits.
    fg11 = 10 ** iti.log_gamma_hi("fg11", np.array([0.0, 0.5, 1.0, 2.0, 3.0]))
    np.testing.assert_allclose(fg11, [3.8e-14, 1.4e-13, 3.4e-13, 6.6e-13, 6.0e-13], rtol=0.12)
    # 3.52e-14 and 2.33e-13 s^-1 (FG20, z = 0 and 0.5) are pinned to the spectrum file in
    # test_validate_ions_lines.py::test_the_document_states_the_fg20_rates.
    np.testing.assert_allclose(10 ** iti.log_gamma_hi("fg20", np.array([0.0, 0.5])), [3.52e-14, 2.33e-13], rtol=5e-3)
    spec = importlib.util.spec_from_file_location("grid", ROOT / "scripts" / "cloudy_c23_fg20_grid.py")
    grid = importlib.util.module_from_spec(spec)
    sys.modules["grid"] = grid
    spec.loader.exec_module(grid)
    if grid.FG20_FILE.exists():
        for z in np.arange(0, 3.01, 0.1):
            assert abs(np.log10(grid.fg20_photoion_params(z)[0]) - iti.log_gamma_hi("fg20", z)) < 1e-3, z


def test_an_ion_that_follows_the_ionisation_parameter_is_exact():
    """A field linear in log(Gamma_HI / nH) and ln(1 + z) comes back exactly between the nodes."""
    z_axis, nh, met, t = np.array([0.0, 0.5, 1.0, 2.0, 3.0]), np.linspace(-7, 4, 56), np.array([-1.0, 0.0]), np.linspace(3, 9, 61)

    def field(z, n):
        return -5.0 + 0.8 * (iti.log_gamma_hi("fg20", z) + 13.0 - n) + 0.5 * np.log1p(z)

    grid = np.broadcast_to(field(z_axis[:, None], nh)[:, :, None, None], (5, 56, 2, 61))
    z = np.array([0.1, 0.25, 0.8, 1.5, 2.6])
    got = iti.interpolate_logf(grid, "fg20", z_axis, nh, met, t, z, np.full(5, -2.93), np.zeros(5), np.full(5, 4.44))
    np.testing.assert_allclose(got, field(z, -2.93), atol=1e-12)


def test_the_document_quotes_the_direct_models():
    doc = (ROOT / "docs" / "IONS_AND_LINES.md").read_text(encoding="utf-8")
    for model, name in (("c23-fg20", "c23.01 / FG20"), ("c17-fg11", "c17.03 / FG11")):
        mine = [r for r in rows() if r["model"] == model]
        for z in sorted({float(r["z"]) for r in mine}):
            at = [r for r in mine if float(r["z"]) == z]
            errors = [np.array([float(r[k]) - float(r["cloudy"]) for r in at]) for k in ("linear", "table")]
            quoted = " | ".join(f"{e.mean():+.3f}, {np.percentile(np.abs(e), 95):.3f}" for e in errors)
            row = f"| {name} | {z:.3g} | {len(at)} | {quoted} |"
            assert row in doc, row


def test_a_fraction_never_exceeds_one():
    """At log nH = -1, log Z = 1, log T = 4.05 the bare cubic gives log f(H I) = +0.018 (c17, z = 0); the engine stops at 0."""
    q = np.fromfile(DATA / "cloudy_ions_16.bin", np.uint8).reshape(16, 5, 56, 6, 61)[0]
    axes = (np.array([0.0, 0.5, 1.0, 2.0, 3.0]), np.linspace(-7, 4, 56), np.linspace(-3, 1, 6), np.linspace(3, 9, 61))
    p = [np.array([v]) for v in (0.0, -1.0, 1.0, 4.05)]
    assert iti.interpolate_logf(-12.0 + q / 255.0 * 12.0, "fg11", *axes, *p)[0] == 0.0
