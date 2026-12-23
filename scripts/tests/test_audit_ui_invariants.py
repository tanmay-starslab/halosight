"""Fixture tests for the owner-rule checks in scripts/audit_ui_invariants.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "audit_ui_invariants", Path(__file__).resolve().parents[1] / "audit_ui_invariants.py"
)
audit = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(audit)


def _tree(tmp_path: Path, files: dict[str, str]) -> Path:
    for rel, text in files.items():
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    return tmp_path


BAD = {
    "ui/src/components/A.ts": (
        "ctx.fillText('log10(lambda L_lambda / Lsun)', 0, 0);\n"
        "ctx.fillText(\n  `t_quench = ${t} Gyr`,\n  0,\n  0,\n);\n"
        '<span class="x-badge">${historyCount} runs</span>\n'
        "this.catTabBadgeEl.textContent = String(count);\n"
        "el.textContent = 'Done \U0001F680';\n"
        "const css = `.mini-btn { height: 19px; }`;\n"
        '<button type="button" class="ba-btn" style="height:22px;padding:0 7px;">+ Ion</button>\n'
        '<button type="button" class="x-close" title="Close (Esc)">x</button>\n'
        "this.closeBtnEl.title = 'Close (Esc)';\n"
        "el.setAttribute('title', label);\n"
        "const engine = 'Instant Rust Engine';\n"
        "els[i].title = label;\n"
        "(btn as HTMLElement).title = label;\n"
        "el['title'] = label;\n"
        "const frag = 'title=\"x\"';\n"
    ),
    "ui/src/styles/a.css": (
        ".ba-btn-primary { background: #0284c7; color: #ffffff; }\n"
        ".ba-del-btn { width: 22px; height: 22px; }\n"
        ".title { background-clip: text; }\n"
    ),
    "portals/shared/js/x.js": "const s = 'a · b';\n",
}

GOOD = {
    "ui/src/components/A.ts": (
        "drawMathText(ctx, 'log_{10}(λ L_{λ} / L_{⊙})', 0, 0);\n"
        "ctx.fillText(this.view === 'edge_on' ? 'EDGE' : 'FACE', 0, 0);\n"
        "ctx.fillText(`${row.t_quench.toFixed(1)} Gyr`, 0, 0);\n"
        '<span class="agent-ws-muted">${historyCount} runs</span>\n'
        "el.textContent = 'M☉ ★ ✓';\n"
        "const css = `.mini-btn { height: 24px; }`;\n"
        '<button type="button" class="ba-btn" style="height:24px;line-height:14px;">+ Ion</button>\n'
        '<button type="button" class="x-close" data-tooltip="Close (Esc)">x</button>\n'
        '<iframe class="story" title="Interactive story"></iframe>\n'
        "document.title = 'HaloSight';\n"
        "const title = card.dataset.tipTitle;\n"
        "// legacy: btn.title = 'old'\n"
    ),
    "ui/src/styles/a.css": (
        "/* .old-btn { height: 12px; } */\n"
        ".ba-btn-primary { background: #0369a1; color: #ffffff; }\n"
        ".ba-del-btn { width: 22px; height: 22px; min-width: 24px; min-height: 24px; }\n"
        ".chip { height: 18px; }\n"
    ),
    "portals/shared/js/x.js": "// alpha = a · clamp(v)\n/* n³ · c bytes */\nconst url = 'https://x';\n",
}

CHECKS = [
    audit.check_no_ascii_math_in_filltext,
    audit.check_no_emoji,
    audit.check_no_gradient_text,
    audit.check_no_count_badges,
    audit.check_target_size,
    audit.check_hex_text_contrast,
    audit.check_no_middle_dots,
    audit.check_no_raw_title,
    audit.check_plain_names,
]


@pytest.mark.parametrize("check", CHECKS, ids=lambda f: f.__name__)
def test_check_flags_violation(tmp_path: Path, check) -> None:
    _, violations = check(_tree(tmp_path, BAD))
    assert violations, f"{check.__name__} missed the violating fixture"


@pytest.mark.parametrize("check", CHECKS, ids=lambda f: f.__name__)
def test_check_passes_clean_tree(tmp_path: Path, check) -> None:
    _, violations = check(_tree(tmp_path, GOOD))
    assert violations == []


def test_ascii_math_counts_each_bad_label(tmp_path: Path) -> None:
    _, violations = audit.check_no_ascii_math_in_filltext(_tree(tmp_path, BAD))
    assert len(violations) == 2  # single-line and multi-line fillText calls


def test_target_size_flags_css_embedded_and_inline(tmp_path: Path) -> None:
    _, violations = audit.check_target_size(_tree(tmp_path, BAD))
    assert len(violations) == 3, violations  # .ba-del-btn css, embedded .mini-btn, inline style


def test_raw_title_flags_attribute_property_and_setattribute(tmp_path: Path) -> None:
    _, violations = audit.check_no_raw_title(_tree(tmp_path, BAD))
    assert len(violations) == 7, violations


def test_count_badges_flag_tab_counts_and_button_counts(tmp_path: Path) -> None:
    bad = {
        "ui/src/components/H.ts": (
            '<span class="labs-hub-tab-count">${count}</span>\n'
            '<span class="cgs-starred-count" data-slot="starred-count">0</span>\n'
            "<button type=\"button\">Toolkits (${getToolkitRegistry().length})</button>\n"
            "this.toolkitsFilterBtn.textContent = `Toolkits (${total})`;\n"
        )
    }
    _, violations = audit.check_no_count_badges(_tree(tmp_path, bad))
    assert len(violations) == 4, violations


def test_count_badges_allow_hidden_status_and_non_count_buttons(tmp_path: Path) -> None:
    good = {
        "ui/src/components/H.ts": (
            '<span class="sb-activity-count" data-slot="activity-count" hidden>0</span>\n'
            '<button type="button">Upload Data (${escapeHtml(this.cfg.uploadHint)})</button>\n'
            "btn.dataset.tooltip = `Show only toolkits (${total})`;\n"
        )
    }
    assert audit.check_no_count_badges(_tree(tmp_path, good))[1] == []


def test_plain_names_flags_buzzwords_and_studio_titles(tmp_path: Path) -> None:
    bad = {
        "ui/src/components/P.ts": (
            "const a = 'Instant Rust SPS Engine';\n"
            'const k = `<div class="sl-kicker">Flagship Telescopes</div>`;\n'
            "const b = `<span>Pro Looks</span>`;\n"
            "const c = '1 zero-friction AI provider ready';\n"
            "const d = 'Turbo mode';\n"
            'const h = `<h2 class="cloudy-tk-title">CLOUDY Photoionization &amp; Cooling Studio</h2>`;\n'
            "const m = `<h2>${formatMathHtml('AGN Scaling Studio')}</h2>`;\n"
            "title: 'Prospector SED Studio',\n"
            "label: 'Adaptive LOD Studio (SVO)',\n"
        )
    }
    _, violations = audit.check_plain_names(_tree(tmp_path, bad))
    assert len(violations) == 9, violations


def test_plain_names_allows_owner_words_and_identifiers(tmp_path: Path) -> None:
    good = {
        "ui/src/components/P.ts": (
            "export type FlagshipToolkitId = 'prospector';\n"
            "// Pro-Studio comment: Instant Rust\n"
            "const tab = 'Studio';\n"
            "const h = '<h1>Studio Workspace</h1>';\n"
            "const r = 'Open Render Studio';\n"
            "const dust = { label: 'FIRE Studio (Pei+92)' };\n"
            "const f = '600 11px -apple-system, \"SF Pro Text\", sans-serif';\n"
            "const cmap = { id: 'turbo', label: 'Turbo' };\n"
            "const btn = 'Instantiate Pipeline';\n"
            "const x = `<!-- 5.0 Zero-Friction Authentication -->`;\n"
        ),
        "ui/src/components/__tests__/p.test.ts": "expect(t).toBe('CLOUDY Studio');\n",
    }
    assert audit.check_plain_names(_tree(tmp_path, good))[1] == []


def test_contrast_ratio_matches_wcag_reference() -> None:
    assert audit.contrast_ratio("#ffffff", "#000000") == pytest.approx(21.0)
    assert audit.contrast_ratio("#ffffff", "#0284c7") == pytest.approx(4.10, abs=0.01)
    assert audit.contrast_ratio("#ffffff", "#0277bd") >= 4.5  # dark --accent-primary


def test_repository_passes_owner_rule_checks() -> None:
    root = Path(__file__).resolve().parents[2]
    for check in [*CHECKS, audit.check_portal_exports_invariant]:
        _, violations = check(root)
        assert violations == [], violations[:5]


def test_portal_exports_invariant_flags_missing_export(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "portals/cgm/js/viewer3d.js": 'import { multiMessengerList } from "./vizdata.js";\nexport { multiMessengerList };\n',
            "portals/cgm/js/vizdata.js": "export const SCHEMA = 'tng50-viz/2';\n",
        },
    )
    _, violations = audit.check_portal_exports_invariant(tree)
    assert len(violations) == 1
    assert "multiMessengerList" in violations[0]


def test_target_size_closes_select_input_ts_style_and_portal_blind_spots(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "ui/src/styles/controls.css": (
                ".filter-select { height: 21px; }\n"
                ".inline-input { height: 22px; }\n"
                "input[type='range'] { height: 14px; }\n"
                ".obs-sub-pill { height: 20px; }\n"
                ".analysis-chip { height: 22px; }\n"
                ".cgs-subset-chip-del { width: 15px; height: 15px; }\n"
                ".cgs-rs-switch { height: 19px; }\n"
                ".tg input { height: 17px; }\n"
            ),
            "ui/src/components/Modal.ts": (
                "style.textContent = `\n"
                "  .seg button { height: 19px; }\n"
                "  .ok-select { height: 24px; }\n"
                "`;\n"
            ),
            "portals/cgm/css/page.css": (
                "#more-below { height: 20px; }\n"
                ".pbtn svg { height: 14px; }\n"
            ),
        },
    )
    _, violations = audit.check_target_size(tree)
    assert len(violations) == 9, violations
    joined = "\n".join(violations)
    assert ".filter-select" in joined
    assert ".inline-input" in joined
    assert "input[type='range']" in joined
    assert ".obs-sub-pill" in joined
    assert ".analysis-chip" in joined
    assert ".cgs-subset-chip-del" in joined
    assert ".cgs-rs-switch" in joined
    assert ".seg button" in joined
    assert "#more-below" in joined


def test_canvas_and_aria_live_invariants_flag_and_pass(tmp_path: Path) -> None:
    bad_tree = _tree(
        tmp_path / "bad",
        {
            "ui/src/components/Bad.ts": (
                '<canvas class="plot" data-canvas="sed"></canvas>\n'
                '<canvas class="plot" aria-label="Missing role"></canvas>\n'
                '<section class="main" aria-live="polite"></section>\n'
            ),
        },
    )
    _, bad_violations = audit.check_canvas_and_aria_live_invariants(bad_tree)
    assert len(bad_violations) == 3, bad_violations

    good_tree = _tree(
        tmp_path / "good",
        {
            "ui/src/components/Good.ts": (
                '<canvas class="bg" aria-hidden="true"></canvas>\n'
                '<canvas class="plot" role="img" aria-label="SED plot"></canvas>\n'
                '<div role="status" aria-live="polite">Ready</div>\n'
            ),
        },
    )
    _, good_violations = audit.check_canvas_and_aria_live_invariants(good_tree)
    assert good_violations == [], good_violations


def test_contrast_closes_css_var_rgba_and_ts_style_blind_spots(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "ui/src/styles/studio.css": (
                ":root, [data-theme='dark'] { --gold: #dca843; --bg-elevated: #2a2a2a; }\n"
                "[data-theme='light'] { --gold: #855505; --bg-elevated: #f4f4f4; }\n"
            ),
            "ui/src/styles/theme.css": (
                ".bad-light-gold { background: var(--gold); color: #090a0d; }\n"
                ".ok-light-gold { background: var(--gold); color: #090a0d; }\n"
                "[data-theme='light'] .ok-light-gold { color: #ffffff; }\n"
                ".bad-rgba { color: rgb(255, 255, 255); background: rgba(2, 132, 199, 1); }\n"
            ),
            "ui/src/components/InlineModal.ts": (
                "style.textContent = `\n"
                "  .bad-ts-btn { background: #0284c7; color: #ffffff; }\n"
                "  .ok-ts-btn { background: #0369a1; color: #ffffff; }\n"
                "`;\n"
                "const html = '<span style=\"color:#ffffff;background:#0284c7\">bad</span>';\n"
            ),
        },
    )
    _, violations = audit.check_hex_text_contrast(tree)
    joined = "\n".join(violations)
    assert ".bad-light-gold" in joined
    assert ".bad-rgba" in joined
    assert ".bad-ts-btn" in joined
    assert "inline style" in joined
    assert ".ok-light-gold" not in joined
    assert ".ok-ts-btn" not in joined


def test_modal_parity_flags_missing_dynamic_import_target(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "ui/src/lib/lazyModal.ts": "export function createLazyModal() { modalManager.register({}); }\n",
            "ui/src/main.ts": (
                "createLazyModal('missing', () => import('./components/DoesNotExistModal'), (m) => new m.M());\n"
            ),
        },
    )
    _, violations = audit.check_modal_registration_parity(tree)
    assert any("DoesNotExistModal.ts does not exist" in v for v in violations), violations


def test_learn_surface_scanned_for_raw_title_and_pseudo_tooltips(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "portals/learn/how-a-spectrum-is-made/index.html": '<a id="back" title="Back">Back</a>\n',
            "portals/learn/how-a-spectrum-is-made/js/ui/rail.js": "fly.title = 'Play';\n",
            "portals/learn/how-a-spectrum-is-made/css/story2.css": ".x[data-tooltip]:hover::after { content: attr(data-tooltip); }\n",
            "portals/shared/js/tips.js": "export function initTips() {}\n",
        },
    )
    _, title_violations = audit.check_no_raw_title(tree)
    assert len(title_violations) == 2, title_violations
    _, single_violations = audit.check_single_tooltip_system(tree)
    assert len(single_violations) == 2, single_violations


def test_portal_html_inline_style_target_contrast_and_svg_title(tmp_path: Path) -> None:
    tree = _tree(
        tmp_path,
        {
            "portals/unified3d/index.html": (
                "<!doctype html><html><head>\n"
                "<meta charset='utf-8'>\n"
                "<meta name='viewport' content='width=device-width'>\n"
                "<meta name='x1' content='1'>\n"
                "<meta name='x2' content='2'>\n"
                "<meta name='x3' content='3'>\n"
                "<meta name='x4' content='4'>\n"
                "<meta name='x5' content='5'>\n"
                "<title>Unified 3D Stage</title>\n"
                "<style>\n"
                '  :root[data-theme="light"] { --cgs-gold: #b88420; }\n'
                '  .tiny-btn { height: 18px; }\n'
                '  [data-theme="light"] .pri { background: var(--cgs-gold); color: #fff; }\n'
                "</style>\n"
                "</head><body>\n"
                '<button class="tiny-btn">Go</button>\n'
                "<svg><title>Native Tooltip</title></svg>\n"
                "</body></html>\n"
            ),
        },
    )
    _, target_v = audit.check_target_size(tree)
    assert len(target_v) == 1 and "portals/unified3d/index.html:12" in target_v[0], target_v

    _, contrast_v = audit.check_hex_text_contrast(tree)
    assert len(contrast_v) == 1 and "portals/unified3d/index.html:13" in contrast_v[0], contrast_v

    _, tooltip_v = audit.check_single_tooltip_system(tree)
    assert len(tooltip_v) == 1 and "portals/unified3d/index.html:17" in tooltip_v[0], tooltip_v


PIPE_BAD = (
    "el.textContent = 'Hosted cube | c17.03 FG11';\n"
    "meta.textContent = `${name} | ${field}`;\n"
    "toast('Mode', 'Explorer | Shift+E to switch');\n"
)
PIPE_GOOD = (
    "type Axis = 'XY' | 'XZ' | 'YZ';\n"
    "const ok = a || b;\n"
    "const mask = `${flags | 4}`;\n"
    "const row = '| sightline | b_kpc | logN |';\n"
    "const table = `\n| a | b |\n| 1 | 2 |`;\n"
    "const re = /a | b/;\n"
    "// legacy: 'x | y'\n"
    "/* 'x | y' */\n"
    "const html = `<button data-tip-physics=\"T ~ 10^5 K | n_H ~ 1e-3\">UV</button>`;\n"
    "const s = \"it's fine\"; const t = 'a' + 'b';\n"
)


def test_pipe_separator_flags_string_and_template_parts() -> None:
    hits = audit.count_pipe_separators(PIPE_BAD)
    assert [line for line, _ in hits] == [1, 2, 3], hits


def test_pipe_separator_ignores_unions_bitwise_tables_regex_comments_tooltips() -> None:
    assert audit.count_pipe_separators(PIPE_GOOD) == []


def test_pipe_separator_ignores_shell_pipelines_in_copyable_commands() -> None:
    assert audit.count_pipe_separators("const c = 'curl -s u | python3 -m json.tool | head -n 40';\n") == []
    assert len(audit.count_pipe_separators("const c = 'A | B';\n")) == 1


def test_pipe_separator_baseline_is_shrink_only(tmp_path: Path) -> None:
    root = _tree(tmp_path, {"ui/src/components/A.ts": PIPE_BAD})
    rel = "ui/src/components/A.ts"
    assert audit.check_no_pipe_separators(root, baseline={rel: 3})[1] == []
    assert audit.check_no_pipe_separators(root, baseline={rel: 2})[1]
    assert audit.check_no_pipe_separators(root, baseline={})[1]
    clean = _tree(tmp_path / "clean", {"ui/src/components/A.ts": PIPE_GOOD})
    assert audit.check_no_pipe_separators(clean, baseline={})[1] == []


def test_repository_pipe_separators_within_baseline() -> None:
    root = Path(__file__).resolve().parents[2]
    _, violations = audit.check_no_pipe_separators(root)
    assert violations == [], violations[:5]


@pytest.mark.parametrize("rel", audit.VIEW3D_FILES)
def test_3d_panel_file_is_scanned_from_start_to_end(tmp_path: Path, rel: str) -> None:
    """One violation of each kind after a top-level closing brace early, midway and late in the real file."""
    lines = (Path(__file__).resolve().parents[2] / rel).read_text(encoding="utf-8").split("\n")
    start = lines.index('<script type="module">') if rel.endswith(".html") else 0
    ends = [i for i, ln in enumerate(lines) if i > start and ln in ("}", "};")]
    assert len(ends) >= 3, ends
    planted = [ends[-1], ends[len(ends) // 2], ends[0]]
    for i in planted:
        lines.insert(i + 1, 'el.innerHTML = "Star source | 6k"; el.innerHTML = `<b data-tip="x">Live 256³ GPU</b>`; el.textContent = "60 FPS";')
    want = sorted(i + 2 + k for k, i in enumerate(sorted(planted)))
    root = _tree(tmp_path, {rel: "\n".join(lines)})
    _, pipes = audit.check_no_pipe_separators(root, baseline={rel: 2})
    assert len(pipes) == 1 and "3 ' | ' separator(s)" in pipes[0] and f"{rel}:{want[-1]}:" in pipes[0], pipes
    _, found = audit.check_view3d_tips_and_fixed_numbers(root)
    assert sorted(int(v.split(":")[1]) for v in found) == sorted(want * 3), found


def test_3d_page_markup_is_scanned_and_legal_text_passes(tmp_path: Path) -> None:
    rel = "portals/unified3d/index.html"
    good = (
        "<style>/* a | b, 60 FPS */</style>\n<!-- 256³ | 128³ -->\n"
        '<button data-tooltip="Two points" data-tip-placement="left">Rays</button>\n'
        "<script>\nconst a = `${n}³`; const f = `${fps} FPS`; const css = `/* galaxy | ray */ .a{}`; // 256³ | FPS\n</script>\n"
    )
    root = _tree(tmp_path / "good", {rel: good})
    assert audit.check_view3d_tips_and_fixed_numbers(root)[1] == []
    assert audit.check_no_pipe_separators(root, baseline={})[1] == []
    bad = _tree(tmp_path / "bad", {rel: good + "<b>256<sup>3</sup></b>\n<i data-tip-title='x'>A | B</i>\n"})
    assert [v.split(":")[1] for v in audit.check_view3d_tips_and_fixed_numbers(bad)[1]] == ["8", "7"]
    assert f"{rel}:8:" in audit.check_no_pipe_separators(bad, baseline={})[1][0]
