"""The tooltip counter in scripts/tooltip_sweep.py sees each kind of duplicate (needs Playwright)."""

import importlib.util
from pathlib import Path

import pytest

sync_api = pytest.importorskip("playwright.sync_api")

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
