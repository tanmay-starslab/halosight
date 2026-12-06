"""Unit tests for Wave-77E JupyterLab / IPython rich HTML reprs and HaloSightWidget."""

from __future__ import annotations

import html
from html.parser import HTMLParser
import io
import json
import sys
import urllib.parse
from typing import Any

import pytest

from cgs_client import (
    CgsClient,
    CgsResponse,
    HaloSightWidget,
    embed_workbench,
    render_response_html,
)
from cgs_client.jupyter import wrap_response


# ── HaloSightWidget & embed_workbench URL construction ────────────────────────


def test_embed_workbench_defaults_and_query_encoding():
    w = embed_workbench(
        "http://127.0.0.1:8790/",
        workspace="spectra",
        object_id="cgm-488530",
        height=720,
        theme="dark",
        toolkit="voigtfit",
        extra_params={"mode": "research", "step": 2},
    )
    assert isinstance(w, HaloSightWidget)
    assert w.base_url == "http://127.0.0.1:8790"
    assert w.height == 720
    assert w.width == "100%"

    parsed = urllib.parse.urlsplit(w.iframe_url)
    assert parsed.scheme == "http"
    assert parsed.netloc == "127.0.0.1:8790"
    params = urllib.parse.parse_qs(parsed.query)
    assert params == {
        "workspace": ["spectra"],
        "object": ["cgm-488530"],
        "toolkit": ["voigtfit"],
        "theme": ["dark"],
        "mode": ["research"],
        "step": ["2"],
    }
    assert w.build_url() == w.iframe_url
    assert "HaloSightWidget(" in repr(w)
    assert "workspace='spectra'" in repr(w)
    assert "object_id='cgm-488530'" in repr(w)


def test_embed_workbench_bare_url_and_https():
    w = embed_workbench("https://halosight.example.org/app/")
    assert w.iframe_url == "https://halosight.example.org/app/"
    assert w.height == 680

    rendered = w._repr_html_()
    assert 'src="https://halosight.example.org/app/"' in rendered
    assert 'height="680"' in rendered
    assert 'referrerpolicy="no-referrer"' in rendered
    assert 'loading="lazy"' in rendered
    assert 'sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"' in rendered
    assert 'allow="clipboard-write; fullscreen"' in rendered
    assert "allowfullscreen" in rendered
    assert 'rel="noopener noreferrer"' in rendered
    assert ">ready<" in rendered


def test_widget_width_variants_and_status_badges():
    w_px = embed_workbench("http://127.0.0.1:8790", width=960, status="connected")
    assert w_px.width == "960px"
    html_ok = w_px._repr_html_()
    assert "width:960px;" in html_ok
    assert "#065f46" in html_ok  # green ok badge

    w_warn = embed_workbench("http://127.0.0.1:8790", width="85%", status="degraded")
    html_warn = w_warn._repr_html_()
    assert "width:85%;" in html_warn
    assert "#92400e" in html_warn  # amber warn badge

    w_err = embed_workbench("http://127.0.0.1:8790", status="offline")
    html_err = w_err._repr_html_()
    assert "#991b1b" in html_err  # red error badge


# ── Strict security, URL validation, and XSS escaping ─────────────────────────


@pytest.mark.parametrize(
    "bad_url",
    [
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "http://user:pass@127.0.0.1:8790",
        "https://token@example.org",
        "http://127.0.0.1:8790?workspace=spectra",
        "http://127.0.0.1:8790#frag",
        "http://127.0.0.1:8790\r\nX-Injected: 1",
        "not-a-url",
        "",
        12345,  # type: ignore[list-item]
    ],
)
def test_widget_rejects_unsafe_urls(bad_url: Any):
    with pytest.raises(ValueError):
        embed_workbench(bad_url)


@pytest.mark.parametrize("bad_height", [True, False, 0, -10, 50, 5000, 680.5, "680"])
def test_widget_rejects_invalid_height(bad_height: Any):
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", height=bad_height)


@pytest.mark.parametrize(
    "bad_width",
    [
        True,
        False,
        0,
        100,
        5000,
        "0%",
        "5%",
        "101%",
        "100%;background:url(javascript:alert(1))",
        '100%" onmouseover="alert(1)',
        "calc(100% - 10px)",
    ],
)
def test_widget_rejects_invalid_width(bad_width: Any):
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", width=bad_width)


def test_widget_rejects_control_chars_and_non_finite_extra_params():
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", workspace="spectra\n<script>")
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", extra_params={"z": float("nan")})
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", extra_params={"": "val"})


def _assert_no_dangerous_html(markup: str, allowed_tags: set[str]) -> None:
    """Parse HTML and verify only allowed tags exist and zero event-handler or javascript: attrs exist."""

    class _AuditParser(HTMLParser):
        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            assert tag in allowed_tags, f"Unexpected HTML tag <{tag}>"
            for attr_name, attr_val in attrs:
                lower_name = attr_name.lower()
                assert not lower_name.startswith("on"), f"Event handler attr {attr_name!r} on <{tag}>"
                if lower_name in {"href", "src"} and attr_val is not None:
                    assert not attr_val.strip().lower().startswith(("javascript:", "data:", "vbscript:")), (
                        f"Unsafe URL scheme in {attr_name}={attr_val!r}"
                    )

    parser = _AuditParser()
    parser.feed(markup)
    parser.close()


def test_widget_html_strictly_escapes_xss_payloads():
    xss_title = 'HaloSight <script>alert("xss")</script>'
    xss_status = 'ready"><img src=x onerror=alert(1)>'
    xss_ws = 'spectra" onload="alert(2)'
    xss_obj = "cgm' onmouseover='alert(3)"

    w = embed_workbench(
        "http://127.0.0.1:8790",
        workspace=xss_ws,
        object_id=xss_obj,
        title=xss_title,
        status=xss_status,
    )
    out = w._repr_html_()

    # No raw unescaped script/img tags or attribute breakouts
    assert "<script>" not in out
    assert "<img " not in out
    assert '"><img' not in out
    assert '" onload="' not in out
    assert "' onmouseover='" not in out
    _assert_no_dangerous_html(out, {"div", "span", "strong", "a", "iframe"})

    # Escaped forms are present
    assert html.escape(xss_title, quote=True) in out
    assert html.escape(xss_status, quote=True) in out
    assert html.escape(xss_ws, quote=True) in out
    assert html.escape(xss_obj, quote=True) in out


def test_widget_display_fallback_without_ipython(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setitem(sys.modules, "IPython", None)
    monkeypatch.setitem(sys.modules, "IPython.display", None)
    w = embed_workbench("http://127.0.0.1:8790")
    out = w.display()
    assert isinstance(out, str)
    assert "<iframe " in out


# ── CgsResponse & render_response_html summary cards ──────────────────────────


def test_cgs_response_preserves_full_dict_compatibility():
    raw = {"status": "ok", "version": "0.6.0", "active_objects": 4}
    resp = CgsResponse(raw, endpoint="/api/health")

    assert isinstance(resp, dict)
    assert resp == raw
    assert resp["status"] == "ok"
    assert len(resp) == 3
    assert json.loads(json.dumps(resp)) == raw

    copied = resp.copy()
    assert isinstance(copied, CgsResponse)
    assert copied == raw
    assert "HaloSight Health" in copied._repr_html_()


def test_wrap_response_passes_non_dicts_through():
    assert wrap_response([1, 2, 3]) == [1, 2, 3]
    assert wrap_response("ok") == "ok"
    assert wrap_response(None) is None
    existing = CgsResponse({"a": 1}, title="Custom")
    assert wrap_response(existing) is existing


def test_render_response_html_spectra_summary_and_row_cap():
    spectra = [
        {"name": f"ION_{i}", "log10_n_cm2": 13.5 + i * 0.05, "ew_angstrom": 0.12, "tau_max": 0.8}
        for i in range(30)
    ]
    payload = {
        "object_id": "cgm-488530",
        "scale": "CGM",
        "length_kpc": 400.0,
        "snr": 30.0,
        "spectra": spectra,
    }
    resp = CgsResponse(payload, endpoint="/api/ray")
    out = resp._repr_html_()

    assert "HaloSight Sightline &amp; Spectra" in out
    assert "Spectra Summary" in out
    assert "ION_0" in out
    assert "ION_23" in out
    assert "ION_24" not in out  # capped at 24 rows
    assert "Showing 24 of 30 rows (+6 more)" in out


def test_render_response_html_catalog_and_toolkit_cards():
    catalog = CgsResponse(
        {
            "count": 2,
            "entries": [
                {"id": "cgm-488530", "scale": "CGM", "redshift": 0.25},
                {"id": "ism-cloud-1", "scale": "ISM", "redshift": 0.0},
            ],
        },
        endpoint="/api/catalogs",
    )
    cat_html = catalog._repr_html_()
    assert "HaloSight Object Catalog" in cat_html
    assert "cgm-488530" in cat_html
    assert "ism-cloud-1" in cat_html

    tk = CgsResponse(
        {"toolkit": "galapy", "status": "ok", "engine": "native", "chi2": 1.04},
        endpoint="/api/toolkits/galapy/status",
    )
    tk_html = tk._repr_html_()
    assert "HaloSight Toolkit: galapy" in tk_html
    assert "#065f46" in tk_html
    assert "native" in tk_html


def test_render_response_html_escapes_all_xss_vectors():
    evil = {
        "status": 'ok"><script>alert(1)</script>',
        "<img src=x onerror=alert(2)>": 'javascript:alert("3")',
        "spectra": [
            {
                "name": "<b>OVI</b><script>evil()</script>",
                "log10_n_cm2": 14.2,
                "ew_angstrom": 0.25,
                "tau_max": 1.1,
            }
        ],
    }
    out = render_response_html(
        evil,
        title='<svg onload="alert(4)">',
        endpoint="/api/ray?<script>",
    )
    assert "<script>" not in out
    assert "<img " not in out
    assert "<svg " not in out
    assert "<b>OVI</b>" not in out
    _assert_no_dangerous_html(out, {"div", "span", "strong", "table", "thead", "tbody", "tr", "th", "td"})
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in out
    assert "&lt;svg onload=&quot;alert(4)&quot;&gt;" in out


def test_render_response_html_empty_and_scalar_formatting():
    empty_html = render_response_html({})
    assert "Empty response object" in empty_html

    scalars = render_response_html(
        {
            "flag": True,
            "missing": None,
            "tiny": 1.234e-6,
            "huge": 9.876e8,
            "zero": 0.0,
            "nested": {"a": 1, "b": 2},
            "arr": [1, 2, 3, 4],
            "long_text": "x" * 250,
        }
    )
    assert "true" in scalars
    assert "null" in scalars
    assert "1.234e-06" in scalars
    assert "9.876e+08" in scalars
    assert "object (2 keys)" in scalars
    assert "list (4 items)" in scalars
    assert "…" in scalars


# ── CgsClient Jupyter integration ─────────────────────────────────────────────


def test_cgs_client_repr_html_never_leaks_bearer_token():
    secret_token = "super-secret-bearer-token-999"
    client = CgsClient("http://127.0.0.1:8790", token=secret_token, timeout=15.0)
    out = client._repr_html_()

    assert "HaloSight CgsClient" in out
    assert "http://127.0.0.1:8790" in out
    assert "bearer" in out
    assert secret_token not in out


def test_cgs_client_embed_helper_and_wrapped_json_response():
    client = CgsClient("http://127.0.0.1:8790")
    widget = client.embed(workspace="3d", object_id="cgm-488530", height=600)
    assert isinstance(widget, HaloSightWidget)
    assert widget.base_url == "http://127.0.0.1:8790"
    assert "workspace=3d" in widget.iframe_url
    assert "object=cgm-488530" in widget.iframe_url
    assert widget.height == 600

    class _FakeResp(io.BytesIO):
        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *args: Any) -> None:
            self.close()

    class _FakeOpener:
        def open(self, req: Any, timeout: float | None = None) -> _FakeResp:
            body = json.dumps({"status": "ok", "version": "test-1.0"}).encode("utf-8")
            return _FakeResp(body)

    client._opener = _FakeOpener()  # type: ignore[assignment]
    health = client.health()
    assert isinstance(health, CgsResponse)
    assert isinstance(health, dict)
    assert health == {"status": "ok", "version": "test-1.0"}
    html_card = health._repr_html_()
    assert "HaloSight Health" in html_card
    assert "test-1.0" in html_card


def test_cgs_client_embed_authenticated_mints_single_use_ticket_without_leaking_token():
    secret_token = "super-secret-cgs-auth-token-xyz"
    ticket_value = "a" * 64
    seen_requests: list[tuple[str, str, str | None]] = []

    class _FakeResp(io.BytesIO):
        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *args: Any) -> None:
            self.close()

    class _FakeOpener:
        def open(self, req: Any, timeout: float | None = None) -> _FakeResp:
            seen_requests.append((req.get_method(), req.full_url, req.get_header("Authorization")))
            body = json.dumps(
                {
                    "auth_required": True,
                    "ticket": ticket_value,
                    "expires_in_secs": 60,
                    "redeem_path": "/auth/embed",
                }
            ).encode("utf-8")
            return _FakeResp(body)

    client = CgsClient("http://127.0.0.1:8790", token=secret_token)
    client._opener = _FakeOpener()  # type: ignore[assignment]

    widget = client.embed(workspace="spectra", object_id="cgm-488530", height=640)
    assert len(seen_requests) == 1
    assert seen_requests[0] == (
        "POST",
        "http://127.0.0.1:8790/api/auth/embed-ticket",
        f"Bearer {secret_token}",
    )

    # Clean workbench URL stays on iframe_url / Open-in-tab link; iframe src uses /auth/embed handoff
    assert widget.iframe_url == "http://127.0.0.1:8790/?workspace=spectra&object=cgm-488530"
    parsed_src = urllib.parse.urlsplit(widget.embed_src_url)
    assert parsed_src.path == "/auth/embed"
    qs = urllib.parse.parse_qs(parsed_src.query)
    assert qs["ticket"] == [ticket_value]
    assert qs["next"] == ["/?workspace=spectra&object=cgm-488530"]

    rendered = widget._repr_html_()
    assert secret_token not in rendered
    assert secret_token not in repr(widget)
    assert ticket_value not in repr(widget)
    assert 'allow="clipboard-write; fullscreen"' in rendered
    assert "allowfullscreen" in rendered
    assert "/auth/embed?" in rendered
    assert 'href="http://127.0.0.1:8790/?workspace=spectra&amp;object=cgm-488530"' in rendered

    # authenticate=False skips minting a ticket
    offline_widget = client.embed(workspace="3d", authenticate=False)
    assert len(seen_requests) == 1
    assert offline_widget.embed_src_url == offline_widget.iframe_url


def test_widget_rejects_invalid_auth_redeem_path():
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", auth_ticket="abc", auth_redeem_path="//evil.org/auth")
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", auth_ticket="abc", auth_redeem_path="https://evil.org")
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", auth_ticket="abc", auth_redeem_path="/auth/embed?foo=1")
    with pytest.raises(ValueError):
        embed_workbench("http://127.0.0.1:8790", auth_ticket="abc", auth_redeem_path="/auth/embed#frag")


def test_widget_single_use_ticket_not_reused_across_repeated_renders():
    w = embed_workbench("http://127.0.0.1:8790", workspace="spectra", auth_ticket="one-time-tok")
    first = w._repr_html_()
    assert "ticket=one-time-tok" in first

    with pytest.warns(RuntimeWarning, match="already rendered"):
        second = w._repr_html_()
    assert "one-time-tok" not in second
    assert 'src="http://127.0.0.1:8790/?workspace=spectra"' in second


def test_cgs_client_embed_refreshes_ticket_on_repeated_repr_html():
    tickets = ["ticket-first", "ticket-second"]

    class _FakeResp(io.BytesIO):
        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *args: Any) -> None:
            self.close()

    class _FakeOpener:
        def open(self, req: Any, timeout: float | None = None) -> _FakeResp:
            tok = tickets.pop(0)
            body = json.dumps({"ticket": tok, "redeem_path": "/auth/embed"}).encode("utf-8")
            return _FakeResp(body)

    client = CgsClient("http://127.0.0.1:8790", token="bearer-secret")
    client._opener = _FakeOpener()  # type: ignore[assignment]
    w = client.embed(workspace="3d")

    first = w._repr_html_()
    second = w._repr_html_()
    assert "ticket-first" in first
    assert "ticket-second" in second
    assert "ticket-first" not in second


def test_extract_spectra_table_computes_tau_max_from_ion_spectrum_tau_vec():
    html_out = render_response_html(
        {
            "spectra": [
                {
                    "name": "OVI_1032",
                    "log10_n_cm2": 14.3,
                    "ew_angstrom": 0.18,
                    "tau": [0.2, 1.4, 0.5],
                }
            ]
        },
        endpoint="/api/ray/cast",
    )
    assert "OVI_1032" in html_out
    assert "1.4" in html_out
