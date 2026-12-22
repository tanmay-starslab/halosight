"""Offline unit & integrity tests for `scripts/verify_obs_catalog_integrity.py`.

Validates:
  1. Every bundled observational & benchmark catalog in the repository passes
     with zero violations.
  2. Synthetic corrupted fixtures (NaN/Inf, negative redshift, negative impact
     parameter, out-of-range logN, duplicate IDs, missing citation/provenance,
     invalid ADS bibcode, unordered envelope bands, malformed JSON/CSV) are
     reliably caught with exact violation codes and non-zero CLI exit status.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_obs_catalog_integrity as auditor  # noqa: E402


# ---------------------------------------------------------------------------
# 1. Real repository catalog integrity tests
# ---------------------------------------------------------------------------


def test_real_repository_catalogs_pass_with_zero_violations() -> None:
    report = auditor.audit_repository(REPO_ROOT)
    assert report.ok, f"Unexpected catalog violations: {[v.to_dict() for s in report.summaries for v in s.violations]}"
    assert report.total_sources == 7
    assert report.total_violations == 0

    by_source = {s.source: s for s in report.summaries}
    assert by_source[auditor.RUST_OBS_BENCHMARKS_PATH].records_checked == 6
    assert by_source[auditor.RUST_OBS_BENCHMARKS_PATH].points_checked >= 200
    assert by_source["portals/cgm/data/catalog.json"].records_checked == 672
    assert by_source["portals/icm/data/catalog.json"].records_checked == 120
    assert by_source["portals/igm/data/catalog.json"].records_checked == 160
    assert "portals/ism/data/catalog.json" not in by_source  # no precomputed ISM sightline library exists
    assert not (REPO_ROOT / "portals" / "ism" / "data" / "catalog.json").exists()
    assert by_source[auditor.COSMIC_WEB_HALOS_PATH].records_checked == 357
    assert by_source[auditor.UI_HALO_CATALOG_PATH].records_checked == 905
    assert by_source[auditor.LITERATURE_REGISTRY_PATH].records_checked >= 30


def test_cli_json_and_text_exit_zero_on_real_repo(capsys: pytest.CaptureFixture[str]) -> None:
    rc_json = auditor.main(["--repo-root", str(REPO_ROOT), "--json"])
    assert rc_json == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["total_violations"] == 0
    assert payload["total_sources"] == 7

    rc_text = auditor.main(["--repo-root", str(REPO_ROOT)])
    assert rc_text == 0
    out_text = capsys.readouterr().out
    assert "Violations: 0" in out_text
    assert "[PASS]" in out_text


# ---------------------------------------------------------------------------
# 2. Synthetic JSON observational catalog fixtures (valid + corrupted)
# ---------------------------------------------------------------------------


def test_obs_json_valid_catalog_passes(tmp_path: Path) -> None:
    cat = tmp_path / "valid_obs.json"
    cat.write_text(
        json.dumps(
            {
                "survey": "COS-Halos Subset",
                "citation": "Tumlinson et al. 2011, Science 334, 948",
                "bibcode": "2011Sci...334..948T",
                "entries": [
                    {"id": "J0910+1014", "z": 0.1427, "b_kpc": 40.0, "logN": 14.84, "y_err_lo": 0.09, "y_err_hi": 0.08},
                    {"id": "J1016+4706", "z": 0.2520, "b_kpc": 37.0, "logN": {"OVI": 14.71, "HI": 18.40}},
                ],
            }
        ),
        encoding="utf-8",
    )
    summary = auditor.audit_obs_json_file(cat)
    assert summary.ok
    assert summary.records_checked == 2


def test_obs_json_rejects_nan_and_infinity_literals(tmp_path: Path) -> None:
    for token in ("NaN", "Infinity", "-Infinity"):
        cat = tmp_path / f"bad_{token}.json"
        cat.write_text(
            f'{{"citation": "Test+26", "entries": [{{"id": "S1", "z": 0.2, "b_kpc": 50.0, "logN": {token}}}]}}',
            encoding="utf-8",
        )
        summary = auditor.audit_obs_json_file(cat)
        assert not summary.ok
        assert any(v.code == "invalid_json" for v in summary.violations)


def test_obs_json_catches_negative_z_negative_b_bad_logn_dup_id_missing_citation(tmp_path: Path) -> None:
    cat = tmp_path / "corrupted_obs.json"
    cat.write_text(
        json.dumps(
            {
                "entries": [
                    {"id": "J0001", "z": -0.15, "b_kpc": -5.0, "logN": 8.4, "y_err_lo": -0.05},
                    {"id": "J0001", "z": 0.30, "b_kpc": 42.0, "logN": {"HI": 24.9}},
                ]
            }
        ),
        encoding="utf-8",
    )
    summary = auditor.audit_obs_json_file(cat)
    codes = {v.code for v in summary.violations}
    assert not summary.ok
    assert "missing_citation" in codes
    assert "negative_redshift" in codes
    assert "negative_impact_param" in codes
    assert "out_of_range_logN" in codes
    assert "negative_uncertainty" in codes
    assert "duplicate_id" in codes


# ---------------------------------------------------------------------------
# 3. Synthetic CSV/TSV observational catalog fixtures (valid + corrupted)
# ---------------------------------------------------------------------------


def test_obs_csv_and_tsv_valid_pass(tmp_path: Path) -> None:
    csv_file = tmp_path / "valid.csv"
    csv_file.write_text(
        "# citation: Bordoloi et al. 2014, ApJ 796, 136\n"
        "id,z,b_kpc,logN,err_lo,err_hi\n"
        "Dwarf-01,0.03,13.0,14.22,0.11,0.10\n"
        "Dwarf-02,0.05,20.0,14.08,0.10,0.11\n",
        encoding="utf-8",
    )
    s_csv = auditor.audit_obs_csv_file(csv_file)
    assert s_csv.ok
    assert s_csv.records_checked == 2

    tsv_file = tmp_path / "valid.tsv"
    tsv_file.write_text(
        "# bibcode: 2020MNRAS.497..498C\n"
        "id\tz\tb_kpc\tlogN\n"
        "CUBS-1\t0.52\t46.0\t17.60\n",
        encoding="utf-8",
    )
    s_tsv = auditor.audit_obs_csv_file(tsv_file)
    assert s_tsv.ok
    assert s_tsv.records_checked == 1


def test_obs_csv_catches_nan_negative_z_duplicate_id_and_missing_citation(tmp_path: Path) -> None:
    csv_file = tmp_path / "corrupted.csv"
    csv_file.write_text(
        "id,z,b_kpc,logN\n"
        "S1,-0.02,15.0,NaN\n"
        "S1,0.20,-4.0,25.5\n"
        "S2,0.10,20.0,7.5\n",
        encoding="utf-8",
    )
    summary = auditor.audit_obs_csv_file(csv_file)
    codes = {v.code for v in summary.violations}
    assert not summary.ok
    assert "missing_citation" in codes
    assert "negative_redshift" in codes
    assert "non_finite_value" in codes
    assert "duplicate_id" in codes
    assert "negative_impact_param" in codes
    assert "out_of_range_logN" in codes


# ---------------------------------------------------------------------------
# 4. Synthetic corrupted Rust `obs_benchmarks.rs` fixtures
# ---------------------------------------------------------------------------


def test_rust_obs_benchmarks_catches_corrupted_survey(tmp_path: Path) -> None:
    rs_file = tmp_path / "obs_benchmarks.rs"
    rs_file.write_text(
        """
pub fn builtin_obs_surveys() -> Vec<ObsSurvey> {
    vec![build_bad_one(), build_bad_dup()]
}

fn build_bad_one() -> ObsSurvey {
    let points = vec![
        pt(-0.10, Some(-15.0), 25.4, -0.1, 0.1, Detection, "OVI", "SF", "S1"),
        pt(0.20, Some(50.0), f64::NAN, 0.1, 0.1, Detection, "OVI", "SF", "S1"),
        pt(0.30, Some(80.0), 1.25, 0.1, 0.1, Detection, "OVI", "fc", "FC1"),
    ];
    let bands = vec![ObsEnvelopeBand {
        sub_sample: "SF".to_string(),
        quantity: "OVI".to_string(),
        x_unit: "R_vir".to_string(),
        y_unit: "dex".to_string(),
        band_x: vec![0.1, 0.3],
        band_lo: vec![14.9, 14.2],
        band_med: vec![14.5, 14.4],
        band_hi: vec![15.0, 14.6],
    }];
    ObsSurvey {
        id: "dup_survey".to_string(),
        name: "Bad Survey".to_string(),
        short_label: "Bad".to_string(),
        citation: "".to_string(),
        bibcode: "BAD_BIB".to_string(),
        doi: None,
        bibtex: "".to_string(),
        redshift_range: "-0.10 - 0.50".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec!["OVI".to_string()],
        sub_samples: vec!["SF".to_string()],
        is_custom: false,
        points,
        bands,
    }
}

fn build_bad_dup() -> ObsSurvey {
    let points = vec![
        pt(0.15, Some(40.0), 14.5, 0.1, 0.1, Detection, "OVI", "SF", "S2"),
    ];
    ObsSurvey {
        id: "dup_survey".to_string(),
        name: "Dup Survey".to_string(),
        short_label: "Dup".to_string(),
        citation: "Ref 2025".to_string(),
        bibcode: "2025ApJ...900...10A".to_string(),
        doi: None,
        bibtex: "@ARTICLE{2025ApJ...900...10A, year={2025}}".to_string(),
        redshift_range: "0.80 - 0.20".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec!["OVI".to_string()],
        sub_samples: vec!["SF".to_string()],
        is_custom: false,
        points,
        bands: vec![],
    }
}
""",
        encoding="utf-8",
    )
    summary = auditor.audit_rust_obs_benchmarks(rs_file)
    codes = {v.code for v in summary.violations}
    assert not summary.ok
    assert "non_finite_value" in codes
    assert "negative_impact_param" in codes
    assert "out_of_range_logN" in codes
    assert "out_of_range_fc" in codes
    assert "negative_uncertainty" in codes
    assert "unordered_envelope" in codes
    assert "missing_citation" in codes
    assert "invalid_bibcode" in codes
    assert "missing_bibtex" in codes
    assert "negative_redshift" in codes
    assert "inverted_redshift_range" in codes
    assert "duplicate_id" in codes


# ---------------------------------------------------------------------------
# 5. Synthetic corrupted Portal, UI, Cosmic-Web & Literature fixtures
# ---------------------------------------------------------------------------


def test_portal_catalog_catches_corruption(tmp_path: Path) -> None:
    p = tmp_path / "catalog.json"
    p.write_text(
        json.dumps(
            {
                "version": 2,
                "galaxy": {"sim": "", "redshift": -0.2, "R200c_kpc": 200.0},
                "ions": ["HI", "OVI"],
                "entries": [
                    {"id": "ray_01", "source": "library", "b_kpc": -1.0, "logN": {"HI": 7.5, "OVI": 14.2}},
                    {"id": "ray_01", "source": "", "b_kpc": 50.0, "logN": {"HI": 25.1, "OVI": 14.0}},
                ],
            }
        ),
        encoding="utf-8",
    )
    summary = auditor.audit_portal_catalog_json(p)
    codes = {v.code for v in summary.violations}
    assert not summary.ok
    assert "missing_provenance" in codes
    assert "negative_redshift" in codes
    assert "negative_impact_param" in codes
    assert "out_of_range_logN" in codes
    assert "duplicate_id" in codes


def test_ui_halo_catalog_and_literature_registry_catch_corruption(tmp_path: Path) -> None:
    ui_cat = tmp_path / "catalog_901.json"
    ui_cat.write_text(
        json.dumps(
            [
                {"id": "h1", "suite": "TNG50-1", "redshift": -0.05, "r200c": 200.0, "m200c": 1e12, "mstar": 1e10, "sfr": 1.0, "nRays": 10},
                {"id": "h1", "suite": "", "redshift": 0.0, "r200c": -10.0, "m200c": 1e12, "mstar": 1e10, "sfr": 1.0, "nRays": 10},
            ]
        ),
        encoding="utf-8",
    )
    s_ui = auditor.audit_ui_halo_catalog_json(ui_cat)
    ui_codes = {v.code for v in s_ui.violations}
    assert not s_ui.ok
    assert "negative_redshift" in ui_codes
    assert "duplicate_id" in ui_codes
    assert "missing_provenance" in ui_codes
    assert "invalid_physical_bound" in ui_codes

    lit_ts = tmp_path / "literatureRegistry.ts"
    lit_ts.write_text(
        """
export const LITERATURE_REGISTRY = [
  {
    id: 'Dup2020',
    bibcode: 'NOT_A_BIBCODE',
    year: 2020,
    authors: '',
    title: 'Sample',
    bibtex: '',
  },
  {
    id: 'Dup2020',
    bibcode: '2020MNRAS.497..498C',
    year: 2020,
    authors: 'Chen et al.',
    title: 'CUBS',
    bibtex: `@ARTICLE{2020MNRAS.497..498C, year={2020}}`,
  },
];
""",
        encoding="utf-8",
    )
    s_lit = auditor.audit_literature_registry_ts(lit_ts)
    lit_codes = {v.code for v in s_lit.violations}
    assert not s_lit.ok
    assert "invalid_bibcode" in lit_codes
    assert "missing_citation" in lit_codes
    assert "missing_bibtex" in lit_codes
    assert "duplicate_id" in lit_codes


def test_standalone_json_and_csv_validate_covering_fraction_bounds(tmp_path: Path) -> None:
    good_json = tmp_path / "good_fc.json"
    good_json.write_text(
        json.dumps(
            {
                "citation": "Tumlinson et al. 2011",
                "entries": [{"id": "bin1", "z": 0.2, "b_kpc": 40.0, "fc": 0.85}],
            }
        ),
        encoding="utf-8",
    )
    assert auditor.audit_obs_json_file(good_json).ok

    bad_json = tmp_path / "bad_fc.json"
    bad_json.write_text(
        json.dumps(
            {
                "citation": "Tumlinson et al. 2011",
                "entries": [
                    {"id": "bin1", "z": 0.2, "b_kpc": 40.0, "fc": 1.5},
                    {"id": "bin2", "z": 0.2, "b_kpc": 80.0, "f_c": -0.1},
                ],
            }
        ),
        encoding="utf-8",
    )
    s_json = auditor.audit_obs_json_file(bad_json)
    assert not s_json.ok
    assert sum(1 for v in s_json.violations if v.code == "out_of_range_fc") == 2

    bad_csv = tmp_path / "bad_fc.csv"
    bad_csv.write_text(
        "# citation: Bordoloi et al. 2014\n"
        "id,z,b_kpc,fc\n"
        "B1,0.05,20.0,1.25\n"
        "B2,0.05,40.0,NaN\n",
        encoding="utf-8",
    )
    s_csv = auditor.audit_obs_csv_file(bad_csv)
    csv_codes = {v.code for v in s_csv.violations}
    assert not s_csv.ok
    assert "out_of_range_fc" in csv_codes
    assert "non_finite_value" in csv_codes


def test_rust_obs_benchmarks_flags_unparseable_literal_point_expr(tmp_path: Path) -> None:
    rs_file = tmp_path / "obs_benchmarks_expr.rs"
    rs_file.write_text(
        """
pub fn builtin_obs_surveys() -> Vec<ObsSurvey> {
    vec![build_expr_survey()]
}

fn build_expr_survey() -> ObsSurvey {
    let points = vec![
        pt(0.12, Some(26.0), 18.75 + 100.0, 0.25, 0.25, Detection, "HI", "All", "CUBS-J0028"),
    ];
    ObsSurvey {
        id: "expr_survey".to_string(),
        name: "Expr Survey".to_string(),
        short_label: "Expr".to_string(),
        citation: "Chen et al. 2020".to_string(),
        bibcode: "2020MNRAS.497..498C".to_string(),
        doi: None,
        bibtex: "@ARTICLE{2020MNRAS.497..498C, year={2020}}".to_string(),
        redshift_range: "0.40 - 1.00".to_string(),
        domain: ObsDomain::CgmRadial,
        x_label: "b / R_vir".to_string(),
        y_label: "log10 N".to_string(),
        x_unit: "R_vir".to_string(),
        x_alt_unit: Some("kpc".to_string()),
        y_unit: "dex".to_string(),
        ions: vec!["HI".to_string()],
        sub_samples: vec!["All".to_string()],
        is_custom: false,
        points,
        bands: vec![],
    }
}
""",
        encoding="utf-8",
    )
    summary = auditor.audit_rust_obs_benchmarks(rs_file)
    assert not summary.ok
    assert any(v.code == "unparseable_point_expr" for v in summary.violations)


def test_cli_returns_nonzero_when_extra_corrupted_fixture_supplied(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad_csv = tmp_path / "bad_extra.csv"
    bad_csv.write_text("id,z,b_kpc,logN\nX1,-0.1,10.0,14.5\n", encoding="utf-8")

    rc = auditor.main(["--repo-root", str(REPO_ROOT), "--extra-csv", str(bad_csv), "--json"])
    assert rc == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is False
    assert payload["total_violations"] >= 2
