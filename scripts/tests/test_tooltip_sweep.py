"""The tooltip sweep counter sees each kind of duplicate (needs Playwright), and the static audit
flags second tooltip systems."""

import importlib.util
import subprocess
import types
from pathlib import Path
from unittest import mock

import pytest

spec = importlib.util.spec_from_file_location(
    "tooltip_sweep", Path(__file__).resolve().parents[1] / "tooltip_sweep.py"
)
sweep = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sweep)

# One styled tooltip engine, plus the three ways a second tooltip sneaks in.
PAGE = """<!doctype html><style>
button { display:block; margin:30px; width:120px; height:30px }
label { position:relative; display:inline-block; width:80px; height:26px }
label input { position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0 }
#pseudo { position:relative }
#pseudo:hover::after { content: attr(data-tooltip); position:absolute; left:0; top:100% }
</style>
<button id="one" data-tooltip="Single">one</button>
<button id="native" data-tooltip="Styled" title="Native">native</button>
<button id="pseudo" data-tooltip="Pseudo">pseudo</button>
<svg id="svg" width="120" height="30" data-tooltip="Svg"><rect width="120" height="30"><title>Svg native</title></rect></svg>
<div id="panel"><label><input id="chip" type="radio" data-tooltip="Chip"><span>T</span></label></div>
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
        assert len(page.evaluate("window.__ts.collect()")) == 5
        assert page.evaluate("window.__ts.collect('#panel')") == ['input#chip "Chip"']
        page.evaluate("window.__ts.baseline()")
        counts = {}
        for el in ("one", "native", "pseudo", "svg", "chip"):
            page.hover(f"#{el}")
            counts[el] = page.evaluate("window.__ts.count()")
        browser.close()
    assert len(counts["one"]) == 1, counts["one"]
    assert len(counts["chip"]) == 1, counts["chip"]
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


def test_parse_shard_validation() -> None:
    assert sweep.parse_shard("0/1") == (0, 1)
    assert sweep.parse_shard("2/4") == (2, 4)
    for bad in ("0/0", "2/2", "-1/2", "1/-2", "abc", "0/1/2", ""):
        with pytest.raises(ValueError):
            sweep.parse_shard(bad)


def test_build_states_attaches_auth_only_to_same_origin() -> None:
    seen_reqs: list[tuple[str, str | None]] = []

    class _FakeResp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def _fake_urlopen(req, timeout=10.0):
        seen_reqs.append((req.full_url, req.get_header("Authorization")))
        return _FakeResp()

    fake_page = types.SimpleNamespace(
        goto=lambda *a, **kw: None,
        wait_for_timeout=lambda ms: None,
        frames=[],
        evaluate=lambda *a, **kw: ["gas", "spectrum"],
        close=lambda: None,
    )
    fake_ctx = types.SimpleNamespace(new_page=lambda: fake_page)

    with mock.patch.object(sweep.urllib.request, "urlopen", side_effect=_fake_urlopen):
        states = sweep.build_states(fake_ctx, "http://127.0.0.1:8800", auth_token="tok-sweep")

    assert any(s[0] == "lab:gas" for s in states)
    assert any(s[0] == "page:/docs/" for s in states)
    assert seen_reqs and all(auth == "Bearer tok-sweep" for _, auth in seen_reqs)

    # Off-origin probe must never receive Bearer token
    seen_reqs.clear()
    with mock.patch.object(sweep.urllib.request, "urlopen", side_effect=_fake_urlopen):
        sweep._probe_url_status("http://127.0.0.1:8801/docs/", "http://127.0.0.1:8800", auth_token="tok-sweep")
    assert seen_reqs == [("http://127.0.0.1:8801/docs/", None)]


def test_panel_states_open_the_objects_that_have_offline_packs() -> None:
    """One 3d-panel state per viewer3d.js copy, on the hosted-galaxy smoke's own object of that scale."""
    pytest.importorskip("PIL")
    pytest.importorskip("numpy")
    import e2e_hosted_galaxy_smoke as hosted

    assert sorted(sweep.PANEL_OBJECTS) == sorted((scale, obj) for scale, obj, _ in hosted.OBJECTS)
    page = types.SimpleNamespace(goto=lambda *a, **k: None, wait_for_timeout=lambda *a: None, evaluate=lambda *a: [], close=lambda: None, frames=[])
    with mock.patch.object(sweep, "_probe_url_status", return_value=404):
        states = sweep.build_states(types.SimpleNamespace(new_page=lambda: page), "http://127.0.0.1:8800")
    assert [s[0] for s in states if s[0].startswith("3d-panel:")] == [f"3d-panel:{s}" for s in ("CGM", "ICM", "IGM", "ISM")]


def test_main_validates_url_token_and_server_bin_sigkill_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Invalid --url scheme rejected
    with pytest.raises(ValueError, match="http"):
        sweep.main(["--url", "file:///etc/passwd"])

    # Invalid CGS_AUTH_TOKEN rejected
    monkeypatch.setenv("CGS_AUTH_TOKEN", "bad\ntok")
    with pytest.raises(ValueError, match="CR/LF"):
        sweep.main(["--url", "http://127.0.0.1:8800"])

    # --server-bin uses start_new_session=True and falls back to kill() on TimeoutExpired
    monkeypatch.setenv("CGS_AUTH_TOKEN", "valid-tok")
    captured_popen: dict[str, object] = {}
    fake_proc = mock.MagicMock()
    fake_proc.pid = 999999
    fake_proc.poll.return_value = None
    fake_proc.wait.side_effect = [subprocess.TimeoutExpired(cmd="cgs-server", timeout=10), 0]

    def _fake_popen(cmd, **kwargs):
        captured_popen.update(kwargs)
        return fake_proc

    with mock.patch.object(sweep.subprocess, "Popen", side_effect=_fake_popen), mock.patch.object(
        sweep, "_probe_url_status", return_value=200
    ), mock.patch.object(
        sweep, "run", return_value=([], [])
    ) as mock_run, mock.patch.object(
        sweep.os, "getpgid", return_value=sweep.os.getpgrp()
    ):
        rc = sweep.main(["--server-bin", str(tmp_path / "cgs-server"), "--port", "8899", "--shard", "0/2"])

    assert rc == 0
    assert captured_popen["start_new_session"] is True
    assert mock_run.call_args.kwargs["auth_token"] == "valid-tok"
    fake_proc.terminate.assert_called_once()
    fake_proc.kill.assert_called_once()


def test_sweep_state_on_mock_frames() -> None:
    class _FakeHandle:
        def bounding_box(self):
            return {"x": 10.0, "y": 20.0, "width": 40.0, "height": 28.0}

    class _FakeFrame:
        def evaluate_handle(self, expr, arg=None):
            return types.SimpleNamespace(as_element=lambda: _FakeHandle())

        def evaluate(self, expr, arg=None):
            if "collect()" in expr:
                return ['button#a "Tip A"', 'button#b "Tip B"']
            if "neutral()" in expr:
                return [2, 2]
            if "isConnected" in expr or "reach(" in expr or "hovered(" in expr:
                return True
            if "menuOpenElsewhere" in expr:
                return False
            if "count()" in expr:
                return ['surface div#tt "Tip"']
            return None

    frame = _FakeFrame()
    moved: list[tuple[float, float]] = []
    fake_page = types.SimpleNamespace(
        frames=[frame],
        main_frame=frame,
        viewport_size={"width": 800, "height": 600},
        wait_for_timeout=lambda ms: None,
        mouse=types.SimpleNamespace(move=lambda x, y, **kw: moved.append((x, y))),
    )
    checked, dups, missing = sweep.sweep_state(fake_page, "tab:cgm", max_anchors=0, wait_ms=10)
    assert checked == 2
    assert dups == []
    assert missing == []
    assert len(moved) >= 3
