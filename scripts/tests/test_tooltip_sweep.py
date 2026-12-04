"""The tooltip sweep counter sees each kind of duplicate (needs Playwright), and the static audit
flags second tooltip systems."""

import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "tooltip_sweep", Path(__file__).resolve().parents[1] / "tooltip_sweep.py"
)
sweep = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sweep)

# One styled tooltip engine, plus the three ways a second tooltip sneaks in.
PAGE = """<!doctype html><style>
button { display:block; margin:30px; width:120px; height:30px }
#pseudo { position:relative }
#pseudo:hover::after { content: attr(data-tooltip); position:absolute; left:0; top:100% }
</style>
<button id="one" data-tooltip="Single">one</button>
<button id="native" data-tooltip="Styled" title="Native">native</button>
<button id="pseudo" data-tooltip="Pseudo">pseudo</button>
<svg id="svg" width="120" height="30" data-tooltip="Svg"><rect width="120" height="30"><title>Svg native</title></rect></svg>
<div id="tt" role="tooltip" hidden></div>
<script>
const tt = document.getElementById('tt');
document.addEventListener('pointerover', (e) => {
  const a = e.target.closest('[data-tooltip]');
  tt.hidden = !a; if (a) tt.textContent = a.dataset.tooltip;
});
</script>"""


def test_counter_flags_each_duplicate_kind():
    sync_api = pytest.importorskip("playwright.sync_api")
    with sync_api.sync_playwright() as pw:
        try:
            browser = pw.chromium.launch()
        except Exception as exc:  # browser binaries not installed
            pytest.skip(f"chromium unavailable: {exc}")
        page = browser.new_page()
        page.set_content(PAGE)
        page.evaluate(sweep.FRAME_JS)
        assert len(page.evaluate("window.__ts.collect()")) == 4
        page.evaluate("window.__ts.baseline()")
        counts = {}
        for el in ("one", "native", "pseudo", "svg"):
            page.hover(f"#{el}")
            counts[el] = page.evaluate("window.__ts.count()")
        browser.close()
    assert len(counts["one"]) == 1, counts["one"]
    assert len(counts["native"]) == 2 and any("native title" in c for c in counts["native"])
    assert len(counts["pseudo"]) == 2 and any("pseudo ::after" in c for c in counts["pseudo"])
    assert len(counts["svg"]) == 2 and any("svg <title>" in c for c in counts["svg"])


def test_audit_flags_second_tooltip_systems(tmp_path):
    spec2 = importlib.util.spec_from_file_location(
        "audit_ui_invariants", Path(__file__).resolve().parents[1] / "audit_ui_invariants.py"
    )
    audit = importlib.util.module_from_spec(spec2)
    spec2.loader.exec_module(audit)
    styles = tmp_path / "ui" / "src" / "styles"
    styles.mkdir(parents=True)
    (styles / "a.css").write_text("[data-tip]:hover::after { content: attr(data-tip); }\n")
    (tmp_path / "ui" / "src" / "icon.ts").write_text(
        "const svg = `<svg><title>Zoom</title></svg>`;\n"
        "const page = `<head>\n<meta charset='utf-8'>\n<title>Figure</title>`;\n"
    )
    _, violations = audit.check_single_tooltip_system(tmp_path)
    assert len(violations) == 2, violations
    assert sorted(v.split(": ")[0] for v in violations) == ["ui/src/icon.ts:1", "ui/src/styles/a.css:1"]
