"""Offline unit and repository-integration tests for verify_modal_pro_ux_coverage.py."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_modal_pro_ux_coverage as mod  # noqa: E402


def _write_modal(tmp_path: Path, name: str, content: str) -> Path:
    components = tmp_path / "ui" / "src" / "components"
    components.mkdir(parents=True, exist_ok=True)
    target = components / name
    target.write_text(content, encoding="utf-8")
    return target


# ---------------------------------------------------------------------------
# Real repository integration tests
# ---------------------------------------------------------------------------


def test_real_repository_passes_with_zero_violations() -> None:
    """The live HaloSight repository must pass all hard-fail modal invariants."""
    report = mod.audit_repository(REPO_ROOT)

    assert report.passed is True, (
        f"Expected 0 violations on real repo, found {report.violation_count}: "
        f"{report.violations}"
    )
    assert report.violation_count == 0
    assert report.violations == []
    assert report.total_modals >= 100
    assert report.skeleton_import_count >= 40
    assert report.skeleton_any_count >= report.skeleton_import_count
    assert report.data_cursor_count >= 40
    assert report.skeleton_helper_call_count >= 100


def test_cli_real_repository_human_and_json(capsys: pytest.CaptureFixture[str]) -> None:
    """CLI exits 0 on the real repo in both human-readable and --json modes."""
    rc_human = mod.main(["--repo-root", str(REPO_ROOT)])
    out_human = capsys.readouterr().out
    assert rc_human == 0
    assert "HaloSight Modal Pro-UX & Accessibility Audit" in out_human
    assert "Status:                    PASS" in out_human

    rc_json = mod.main(["--repo-root", str(REPO_ROOT), "--json"])
    out_json = capsys.readouterr().out
    assert rc_json == 0
    payload = json.loads(out_json)
    assert payload["passed"] is True
    assert payload["summary"]["violation_count"] == 0
    assert payload["summary"]["total_modals"] == len(payload["modals"])
    assert payload["violations"] == []


# ---------------------------------------------------------------------------
# CLI error handling & coverage accounting
# ---------------------------------------------------------------------------


def test_missing_components_dir_returns_exit_code_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    rc = mod.main(["--repo-root", str(tmp_path)])
    err = capsys.readouterr().err
    assert rc == 2
    assert "Components directory not found" in err


def test_coverage_counts_deduplicate_skeleton_mechanisms_and_ignore_non_modals(
    tmp_path: Path,
) -> None:
    _write_modal(
        tmp_path,
        "ImportedOnlyModal.ts",
        """
        import { renderSkeletonLines } from '../lib/skeletonMarkup.js';
        export function render() {
          return renderSkeletonLines({ label: 'Loading spectrum (step 1)' });
        }
        """,
    )
    _write_modal(
        tmp_path,
        "ClassOnlyModal.ts",
        """
        export const html = '<div class="cgs-skeleton-line"></div>';
        """,
    )
    _write_modal(
        tmp_path,
        "BothAndCursorModal.ts",
        """
        import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
        export function render(label: string) {
          const btn = '<button data-cursor="interactive" class="cgs-skeleton-host">Run</button>';
          return btn + renderSkeletonCardStack({ label, cards: [{ titleWidth: 50, lineWidths: [80] }] });
        }
        """,
    )
    _write_modal(
        tmp_path,
        "LegacyModal.ts",
        """
        export const html = '<button style="cursor:pointer">Legacy</button>';
        """,
    )
    # Non-*Modal.ts file must be ignored.
    _write_modal(
        tmp_path,
        "HelperPanel.ts",
        """
        import { renderSkeletonLines } from '../lib/skeletonMarkup';
        export const broken = renderSkeletonLines({});
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.total_modals == 4
    assert report.skeleton_import_count == 2
    assert report.skeleton_class_count == 2
    assert report.skeleton_any_count == 3
    assert report.data_cursor_count == 1
    assert report.skeleton_helper_call_count == 2


# ---------------------------------------------------------------------------
# Hard-fail invariant 1: aria-busy="true" + aria-live="polite" collision
# ---------------------------------------------------------------------------


def test_detects_aria_busy_and_aria_live_collision_on_same_tag(tmp_path: Path) -> None:
    _write_modal(
        tmp_path,
        "CollisionModal.ts",
        """
        import { renderSkeletonLines } from '../lib/skeletonMarkup';
        export function render() {
          const bad1 = `<div class="panel" aria-busy="true" aria-live="polite"></div>`;
          const bad2 = `<section
            data-slot="out"
            aria-live='polite'
            aria-busy='true'
          ></section>`;
          return bad1 + bad2 + renderSkeletonLines({ label: 'Loading telemetry' });
        }
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    rules = [v.rule for v in report.violations]
    assert rules == ["aria-busy-live-collision", "aria-busy-live-collision"]


def test_allows_aria_busy_and_aria_live_on_separate_tags_and_in_comments(
    tmp_path: Path,
) -> None:
    _write_modal(
        tmp_path,
        "CleanLiveModal.ts",
        """
        import { renderSkeletonLines } from '../lib/skeletonMarkup';
        // <div aria-busy="true" aria-live="polite">commented out</div>
        /*
         * <div aria-busy="true" aria-live="polite">block comment</div>
         */
        export function render() {
          const status = '<span role="status" aria-live="polite">Ready</span>';
          const busy = '<div aria-busy="true">' + renderSkeletonLines({ label: 'Loading data' }) + '</div>';
          return status + busy;
        }
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.violations == []


def test_unmigrated_modal_without_skeleton_import_is_not_hard_failed(
    tmp_path: Path,
) -> None:
    """In-flight unmigrated modals without skeletonMarkup.ts do not trigger hard fails."""
    _write_modal(
        tmp_path,
        "LegacyUnmigratedModal.ts",
        """
        export const html = '<div aria-busy="true" aria-live="polite"></div>';
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.violations == []


# ---------------------------------------------------------------------------
# Hard-fail invariant 2: renderSkeleton* / createSkeleton* missing/empty label
# ---------------------------------------------------------------------------


def test_detects_missing_empty_and_nullish_skeleton_labels(tmp_path: Path) -> None:
    _write_modal(
        tmp_path,
        "BrokenSkeletonModal.ts",
        """
        import {
          renderSkeletonCardStack,
          renderSkeletonLines,
          createSkeletonCardStackElement,
        } from '../lib/skeletonMarkup';

        export const exportedBroken = renderSkeletonLines({ label: '' });
        export function oneLineBroken() { return renderSkeletonLines({}); }

        export function renderAll() {
          const a = renderSkeletonCardStack({ cards: [{ titleWidth: 50, lineWidths: [70] }] });
          const b = renderSkeletonLines({ label: '' });
          const c = renderSkeletonLines({ label: "   " });
          const d = createSkeletonCardStackElement({ label: undefined });
          const e = renderSkeletonLines();
          return [a, b, c, d, e];
        }
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    assert report.skeleton_helper_call_count == 7
    assert report.violation_count == 7
    assert all(v.rule == "skeleton-missing-label" for v in report.violations)


def test_accepts_shorthand_dynamic_and_parenthesized_skeleton_labels(
    tmp_path: Path,
) -> None:
    _write_modal(
        tmp_path,
        "ValidSkeletonModal.ts",
        """
        import {
          renderSkeletonCardStack,
          renderSkeletonLines,
          createSkeletonCardStackElement,
        } from '../lib/skeletonMarkup';

        export function renderAll(label: string, opts: { label: string }) {
          const a = renderSkeletonCardStack({ label, cards: [{ titleWidth: 44, lineWidths: [80] }] });
          const b = renderSkeletonLines({ label: 'Loading (z > 2) catalog' });
          const c = renderSkeletonLines({ label: `Fetching ${label}` });
          const d = createSkeletonCardStackElement(opts);
          return [a, b, c, d];
        }
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.skeleton_helper_call_count == 4
    assert report.violations == []


# ---------------------------------------------------------------------------
# Hard-fail invariant 3: unguarded inline role="status" skeleton/busy container
# ---------------------------------------------------------------------------


def test_detects_unguarded_inline_role_status_skeleton_container(
    tmp_path: Path,
) -> None:
    _write_modal(
        tmp_path,
        "UnguardedStatusModal.ts",
        """
        import { renderSkeletonLines } from '../lib/skeletonMarkup';
        export function render() {
          const bad = '<div class="cgs-skeleton-stack" role="status" aria-busy="true"><div class="cgs-skeleton-line" aria-hidden="true"></div></div>';
          const goodAttr = '<div class="cgs-skeleton-stack" role="status" aria-busy="true" aria-label="Loading rows"><div class="cgs-skeleton-line" aria-hidden="true"></div></div>';
          const goodText = '<div class="cgs-skeleton-stack" role="status" aria-busy="true">Loading rows...</div>';
          const goodNestedText = '<div class="cgs-skeleton-stack" role="status" aria-busy="true"><div class="cgs-skeleton-line" aria-hidden="true"></div><span>Loading rows</span></div>';
          return bad + goodAttr + goodText + goodNestedText + renderSkeletonLines({ label: 'Loading panel' });
        }
        """,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    assert [v.rule for v in report.violations] == ["unguarded-status-role"]


# ---------------------------------------------------------------------------
# Hard-fail invariant 4: raw style="cursor:pointer" alongside data-cursor
# ---------------------------------------------------------------------------


def test_detects_raw_cursor_pointer_when_data_cursor_is_adopted(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _write_modal(
        tmp_path,
        "MixedCursorModal.ts",
        """
        export const html = `
          <button data-cursor="interactive">Primary</button>
          <span style="color: #fff; cursor: pointer">Secondary</span>
        `;
        """,
    )

    rc = mod.main(["--repo-root", str(tmp_path), "--json"])
    payload = json.loads(capsys.readouterr().out)
    assert rc == 1
    assert payload["passed"] is False
    assert payload["summary"]["data_cursor_count"] == 1
    assert [v["rule"] for v in payload["violations"]] == [
        "raw-cursor-pointer-with-data-cursor"
    ]
