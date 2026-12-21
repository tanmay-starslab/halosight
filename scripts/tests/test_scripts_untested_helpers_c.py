"""Offline edge-case and security-hardening unit tests for check_bib_dois,
e2e_atlas_parity_live, and verify_live_upstream_matrix.
"""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import io
import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str) -> Any:
    spec = importlib.util.spec_from_file_location(f"{name}_r8_t9w5_c", SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


class _FakeResp:
    def __init__(
        self,
        body: bytes,
        status: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self._buf = io.BytesIO(body)
        self.status = status
        self.headers = headers or {}

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def __enter__(self) -> "_FakeResp":
        return self

    def __exit__(self, *args: object) -> None:
        return None


# ---------------------------------------------------------------------------
# scripts/check_bib_dois.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "file:///etc/passwd",
        "ftp://example.org/paper.pdf",
        "javascript:alert(1)",
        "data:text/html,<script>x</script>",
        "http://",
        "https://user:pass@example.org/paper",
        "https://example.org\\@evil.org/x",
        "https://example.org:99999/x",
        "https://example.org:0/x",
        "https://example.org/a\r\nInjected: 1",
        "https://example.org/a\x00b",
    ],
)
def test_check_bib_dois_rejects_unsafe_urls_before_urlopen(bad_url: str) -> None:
    cbd = _load("check_bib_dois")
    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            cbd._validate_http_url(bad_url)
        entry = {"key": "Bad", "doi": None, "title": "X", "first_author": "Y", "eprint": None, "url": bad_url}
        if bad_url == "":
            assert cbd.verify_non_doi_entry(entry) == ["missing doi, eprint, and url"]
        else:
            with pytest.raises(ValueError):
                cbd.verify_non_doi_entry(entry)
    m_open.assert_not_called()


def test_check_bib_dois_urlopen_with_retry_validates_request_url_and_timeout() -> None:
    cbd = _load("check_bib_dois")
    req = urllib.request.Request("file:///etc/passwd")
    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            cbd._urlopen_with_retry(req)
    m_open.assert_not_called()

    good_req = urllib.request.Request("https://example.org/doc")
    for bad_timeout in (0, -1.0, float("nan"), float("inf"), True):
        with mock.patch("urllib.request.urlopen") as m_open:
            with pytest.raises(ValueError):
                cbd._urlopen_with_retry(good_req, timeout=bad_timeout)
        m_open.assert_not_called()


def test_check_bib_dois_retry_after_unicode_digits_and_error_close() -> None:
    cbd = _load("check_bib_dois")
    # Unicode superscript digit is .isdigit() == True, but is not an ASCII integer.
    err_unicode = urllib.error.HTTPError(
        "https://doi.org/10.1/x", 429, "Too Many Requests", {"Retry-After": "\u00b2"}, None
    )
    err_spaced = urllib.error.HTTPError(
        "https://doi.org/10.1/x", 429, "Too Many Requests", {"Retry-After": " 3 "}, None
    )
    err_none_retry = urllib.error.HTTPError(
        "https://doi.org/10.1/x", 429, "Too Many Requests", {"Retry-After": None}, None  # type: ignore[arg-type]
    )
    payload = json.dumps({"title": "Ok Paper", "author": [{"family": "Doe"}]}).encode("utf-8")
    with (
        mock.patch.object(err_unicode, "close") as close_u,
        mock.patch.object(err_spaced, "close") as close_s,
        mock.patch.object(err_none_retry, "close") as close_n,
        mock.patch(
            "urllib.request.urlopen",
            side_effect=[err_unicode, err_spaced, err_none_retry, _FakeResp(payload)],
        ),
        mock.patch("time.sleep") as sleep_mock,
    ):
        rec = cbd.fetch_record("10.1/x")
    assert rec == {"title": "Ok Paper", "first_author": "Doe"}
    assert [c.args[0] for c in sleep_mock.call_args_list] == [2.0, 3.0, 8.0]
    close_u.assert_called_once()
    close_s.assert_called_once()
    close_n.assert_called_once()


def test_check_bib_dois_rejects_bad_identifiers_and_malformed_json_payloads() -> None:
    cbd = _load("check_bib_dois")
    with mock.patch("urllib.request.urlopen") as m_open:
        for bad_doi in ("", "   ", "10.1/a b", "10.1/a\nb", "/10.1/x", "?x=1", "#frag"):
            with pytest.raises(ValueError):
                cbd.fetch_record(bad_doi)
        for bad_ascl in ("ascl:", "ascl:../secret", "ascl:1408.015/x", "ascl:1408 015", "ascl:a@b"):
            with pytest.raises(ValueError):
                cbd.fetch_ascl_record(bad_ascl)
        for bad_arxiv in ("arxiv:", "arxiv:/0601001", "arxiv:../0601001", "arxiv:1803.01187?x=1"):
            with pytest.raises(ValueError):
                cbd.verify_non_doi_entry(
                    {"key": "A", "doi": None, "title": "T", "first_author": "D", "eprint": bad_arxiv, "url": None}
                )
    m_open.assert_not_called()

    # Non-dict JSON body must raise ValueError (not AttributeError).
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(b'["not-an-object"]')):
        with pytest.raises(ValueError, match="Expected JSON object"):
            cbd.fetch_record("10.1234/list")

    # List with None title and non-dict author must not yield "None" or crash.
    body = json.dumps({"title": [None], "author": ["not-a-dict"]}).encode("utf-8")
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(body)):
        assert cbd.fetch_record("10.1234/nulltitle") == {"title": "", "first_author": ""}


def test_check_bib_dois_html_parser_linear_time_and_entity_handling() -> None:
    cbd = _load("check_bib_dois")
    # Many unclosed <span class="title"> tags would trigger quadratic backtracking with naive DOTALL regexes.
    bomb = '<span class="title">x' * 3000
    t0 = time.perf_counter()
    assert cbd._extract_tag_text(bomb, "span", "title") == ""
    assert (time.perf_counter() - t0) < 0.5

    ascl_html = (
        b'<span class="title">Tool <i>One</i> &amp; Two</span>'
        b'<div class="credit"><a>Doe, Jane</a>; <a>Smith, Bob</a></div>'
    )
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(ascl_html)):
        rec = cbd.fetch_ascl_record("ascl:2401.001")
    assert rec == {"title": "Tool One & Two", "first_author": "Doe"}

    # Meta tags with reversed attribute order (content before name) and entity references.
    ads_html = (
        b'<meta content="A &amp; B: Study" name="citation_title" />'
        b'<meta content="Doe, Jane" name="citation_author" />'
    )
    entry = {
        "key": "Ads2025",
        "doi": None,
        "title": "A & B: Study",
        "first_author": "Doe",
        "eprint": None,
        "archive_prefix": None,
        "url": "https://ui.adsabs.harvard.edu/abs/2025ApJ...900..100D",
    }
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(ads_html)):
        assert cbd.verify_non_doi_entry(entry) == []

    # GitHub URL mismatch reports both title and owner problems.
    gh_entry = {
        "key": "GhBad",
        "doi": None,
        "title": "AlphaTool: Description",
        "first_author": "Doe",
        "eprint": None,
        "archive_prefix": None,
        "url": "https://github.com/otherorg/otherrepo.git",
    }
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(b"<title>GitHub - unrelated/somethingelse</title>")):
        problems = cbd.verify_non_doi_entry(gh_entry)
    assert len(problems) == 2

    # Unrelated URL returning non-2xx/3xx status (404 via direct response).
    other_entry = {
        "key": "Other",
        "doi": None,
        "title": "X",
        "first_author": "Y",
        "eprint": None,
        "archive_prefix": None,
        "url": "https://example.org/ok",
    }
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(b"", status=404)):
        assert cbd.verify_non_doi_entry(other_entry) == ["URL https://example.org/ok returned HTTP 404"]


def test_check_bib_dois_titles_match_none_doi_and_helper_edge_cases() -> None:
    cbd = _load("check_bib_dois")
    assert cbd.titles_match("Title", "Title", doi=None) is True
    assert cbd.titles_match(None, "Title") is False
    assert cbd.first_surname("") == ""
    assert cbd.first_surname(", First") == ""
    assert cbd._field("author = {Doe, Jane}", "author") == "Doe, Jane"
    assert cbd._field("author = {unclosed", "author") is None
    assert cbd._field("author = {Doe}", "a+b") is None
    assert cbd._fetch_aspbooks_record("2025ApJ...900..100D") is None

    asp_html = b"   Paper: Hackable  Tools\n\tAuthor: Beaumont, C.; Goodman, A.\n"
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(asp_html)):
        rec = cbd._fetch_aspbooks_record("2015ASPC..495..101B")
    assert rec == {"title": "Hackable Tools", "first_author": "Beaumont"}

    # Old-style arXiv ID containing a single category slash is accepted.
    csl = json.dumps({"title": "Old Paper", "author": [{"family": "Smith"}]}).encode("utf-8")
    with mock.patch("urllib.request.urlopen", return_value=_FakeResp(csl)):
        res = cbd.verify_non_doi_entry(
            {
                "key": "Old",
                "doi": None,
                "title": "Old Paper",
                "first_author": "Smith",
                "eprint": "astro-ph/0601001",
                "archive_prefix": "arXiv",
                "url": None,
            }
        )
    assert res == []


# ---------------------------------------------------------------------------
# scripts/e2e_atlas_parity_live.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "file:///etc/passwd",
        "ftp://huggingface.co/datasets/tanmay-starslab/a",
        "javascript:alert(1)",
        "https://user:pass@huggingface.co/datasets/tanmay-starslab/a",
        "https://huggingface.co/datasets/tanmay-starslab/a\r\nX: 1",
        "https://huggingface.co:99999/datasets/tanmay-starslab/a",
        "https://evil.example.com/datasets/tanmay-starslab/a",
        "https://huggingface.co/datasets/tanmay-starslab/../../secret",
        "https://huggingface.co/datasets/tanmay-starslab/%2e%2e/secret",
    ],
)
def test_atlas_parity_live_rejects_unsafe_hf_urls(tmp_path: Path, bad_url: str) -> None:
    mod = _load("e2e_atlas_parity_live")
    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            mod._validate_hf_url(bad_url)
    m_open.assert_not_called()

    # Non-http(s) URLs must fail immediately in hf_fetch/hf_head without urlopen or sleep.
    with mock.patch("urllib.request.urlopen") as m_open, mock.patch("time.sleep") as m_sleep:
        with pytest.raises(ValueError):
            mod.hf_fetch("file:///etc/passwd", tmp_path / "cache")
        with pytest.raises(ValueError):
            mod.hf_head("ftp://example.com/x.gz")
    m_open.assert_not_called()
    m_sleep.assert_not_called()


def test_atlas_parity_live_retry_after_and_size_parser() -> None:
    mod = _load("e2e_atlas_parity_live")
    assert mod._parse_retry_after(None, 4.0) == 4.0
    assert mod._parse_retry_after({"Retry-After": "12"}, 4.0) == 12.0
    assert mod._parse_retry_after({"Retry-After": "999"}, 4.0) == 60.0
    assert mod._parse_retry_after({"Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT"}, 8.0) == 8.0
    assert mod._parse_retry_after({"Retry-After": "nan"}, 8.0) == 8.0
    assert mod._parse_retry_after({"Retry-After": "-5"}, 8.0) == 8.0

    assert mod._parse_size("240x150") == [240, 150]
    assert mod._parse_size("320X200") == [320, 200]
    for bad in ("240", "0x150", "-10x20", "axb", "10x20x30", "\u00b2x10"):
        with pytest.raises(ValueError):
            mod._parse_size(bad)


def test_atlas_parity_live_hf_fetch_caches_retries_and_cleans_tmp(tmp_path: Path) -> None:
    mod = _load("e2e_atlas_parity_live")
    cache = tmp_path / "hf_cache"
    url = mod.HF_PREFIX + "demo/resolve/main/file.bin"

    # Retry on HTTP 429 with non-numeric HTTP-date Retry-After, then succeed.
    err_429 = urllib.error.HTTPError(
        url, 429, "Too Many Requests", {"Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT"}, None
    )
    with (
        mock.patch.object(err_429, "close") as close_429,
        mock.patch(
            "urllib.request.urlopen",
            side_effect=[err_429, _FakeResp(b"hello-world", headers={"Content-Type": "application/octet-stream"})],
        ) as m_open,
        mock.patch("time.sleep") as m_sleep,
    ):
        path, ct = mod.hf_fetch(url, cache)
    assert path.read_bytes() == b"hello-world"
    assert ct == "application/octet-stream"
    assert m_open.call_count == 2
    assert m_sleep.call_count == 1
    close_429.assert_called_once()
    assert not list(cache.glob("*.tmp"))

    # Cache hit skips network completely.
    with mock.patch("urllib.request.urlopen") as m_open:
        path2, ct2 = mod.hf_fetch(url, cache)
    assert path2 == path and ct2 == ct
    m_open.assert_not_called()

    # Missing .ct file causes a clean re-fetch instead of FileNotFoundError.
    path.with_suffix(".ct").unlink()
    with mock.patch(
        "urllib.request.urlopen",
        return_value=_FakeResp(b"refreshed", headers={"Content-Type": "application/json"}),
    ):
        path3, ct3 = mod.hf_fetch(url, cache)
    assert path3.read_bytes() == b"refreshed"
    assert ct3 == "application/json"

    # HTTP 404 is raised immediately without leaving .tmp files behind.
    url_404 = mod.HF_PREFIX + "demo/resolve/main/missing.bin"
    err_404 = urllib.error.HTTPError(url_404, 404, "Not Found", {}, None)
    with mock.patch("urllib.request.urlopen", side_effect=err_404), mock.patch("time.sleep") as m_sleep:
        with pytest.raises(urllib.error.HTTPError):
            mod.hf_fetch(url_404, cache)
    m_sleep.assert_not_called()
    assert not list(cache.glob("*.tmp"))


def test_atlas_parity_live_hf_head_and_star_gz_gaps_traversal(tmp_path: Path) -> None:
    mod = _load("e2e_atlas_parity_live")
    url = mod.HF_PREFIX + "demo/resolve/main/stars/S0.rgba.gz"
    err_503 = urllib.error.HTTPError(url, 503, "Unavailable", {"Retry-After": "1"}, None)
    with (
        mock.patch.object(err_503, "close") as close_503,
        mock.patch("urllib.request.urlopen", side_effect=[err_503, _FakeResp(b"")]),
        mock.patch("time.sleep") as m_sleep,
    ):
        mod.hf_head(url)
    close_503.assert_called_once()
    m_sleep.assert_called_once_with(1.0)

    # star_gz_gaps flags traversal paths and ignores non-dict manifests and non-string gz.path.
    man_url = mod.HF_PREFIX + "demo/resolve/main/manifest_v2.json"
    # nosemgrep: python.lang.security.insecure-hash-algorithms.insecure-hash-algorithm-sha1
    digest = hashlib.sha1(man_url.encode(), usedforsecurity=False).hexdigest()
    (tmp_path / digest).write_text(
        json.dumps(
            {
                "stars": {
                    "ok": {"gz": {"path": "stars/ok.gz"}},
                    "bad_rel": {"gz": {"path": "../../../../outside.gz"}},
                    "non_str": {"gz": {"path": 123}},
                    "blank": {"gz": {"path": "   "}},
                }
            }
        ),
        encoding="utf-8",
    )
    (tmp_path / digest).with_suffix(".ct").write_text("application/json", encoding="utf-8")

    head_calls: list[str] = []
    with mock.patch.object(mod, "hf_head", side_effect=lambda u: head_calls.append(u)):
        gaps = mod.star_gz_gaps([man_url, "https://evil.example.com/manifest.json"], tmp_path)
    assert gaps == ["../../../../outside.gz"]
    assert head_calls == [mod.HF_PREFIX + "demo/resolve/main/stars/ok.gz"]


def test_atlas_parity_live_cli_rejects_bad_args(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    mod = _load("e2e_atlas_parity_live")
    # Ensure lazy imports exist in this env or mock them cleanly so CLI arg validation runs offline.
    with mock.patch.dict(sys.modules, {"numpy": object(), "PIL": object(), "playwright": object()}):
        with mock.patch("sys.argv", ["e2e_atlas_parity_live.py", "--out", str(tmp_path), "--size", "bad"]):
            assert mod.main() == 2
        with mock.patch("sys.argv", ["e2e_atlas_parity_live.py", "--out", str(tmp_path), "--views", "bogus"]):
            assert mod.main() == 2
        with mock.patch("sys.argv", ["e2e_atlas_parity_live.py", "--out", str(tmp_path), "--jobs", "0"]):
            assert mod.main() == 2
        with mock.patch("sys.argv", ["e2e_atlas_parity_live.py", "--out", str(tmp_path), "--mean-tol", "nan"]):
            assert mod.main() == 2
    assert "ERROR:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# scripts/verify_live_upstream_matrix.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_base",
    [
        "",
        "file:///etc/passwd",
        "ftp://127.0.0.1:8790",
        "http://user:pass@127.0.0.1:8790",
        "http://127.0.0.1:8790?extra=1",
        "http://127.0.0.1:8790#frag",
        "http://127.0.0.1\\@evil.example:8790",
        "http://127.0.0.1:70000",
        "http://127.0.0.1:8790\r\nX: 1",
    ],
)
def test_verify_live_upstream_matrix_rejects_bad_base_url_before_urlopen(bad_base: str) -> None:
    mod = _load("verify_live_upstream_matrix")
    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            mod.probe_http(bad_base, "/api/health")
    m_open.assert_not_called()


def test_verify_live_upstream_matrix_cli_returns_2_on_invalid_base_or_timeout(
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load("verify_live_upstream_matrix")
    assert mod.main(["--base-url", "file:///etc/passwd"]) == 2
    assert mod.main(["--base-url", "http://127.0.0.1:8790", "--timeout", "nan"]) == 2
    assert mod.main(["--base-url", "http://127.0.0.1:8790", "--timeout", "0"]) == 2
    assert "ERROR:" in capsys.readouterr().err


def test_verify_live_upstream_matrix_numeric_and_path_edge_cases() -> None:
    mod = _load("verify_live_upstream_matrix")
    assert mod.compute_gzip_savings_pct(0, 100) == 0.0
    assert mod.compute_gzip_savings_pct(True, 100) == 0.0
    assert mod.compute_gzip_savings_pct(50, 0) == 0.0
    assert mod.compute_gzip_savings_pct(25, 100) == 75.0

    assert mod.compute_speedup_ratio(10.0, 2.0) == 5.0
    assert mod.compute_speedup_ratio(0.0, 2.0) is None
    assert mod.compute_speedup_ratio(10.0, float("nan")) is None
    assert mod.compute_speedup_ratio(float("inf"), 2.0) is None
    assert mod.compute_speedup_ratio(True, 2.0) is None

    assert mod._summarize_latencies([]) == {"min_ms": 0.0, "median_ms": 0.0, "p95_ms": 0.0, "max_ms": 0.0}
    assert mod._summarize_latencies([float("nan"), float("inf"), True, 10.0, 20.0, 30.0]) == {
        "min_ms": 10.0,
        "median_ms": 20.0,
        "p95_ms": 30.0,
        "max_ms": 30.0,
    }

    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            mod.probe_http("http://127.0.0.1:8790", "api/health")
        with pytest.raises(ValueError):
            mod.probe_http("http://127.0.0.1:8790", "//evil.example/api")
        with pytest.raises(ValueError):
            mod.probe_http("http://127.0.0.1:8790", "/api/health\r\n")
        with pytest.raises(ValueError):
            mod.probe_http("http://127.0.0.1:8790", "/api/x", method="POST", payload={"v": float("nan")})
    m_open.assert_not_called()


def test_verify_live_upstream_matrix_handles_corrupt_gzip_bomb_and_none_headers() -> None:
    mod = _load("verify_live_upstream_matrix")

    # Corrupt gzip payload is reported cleanly in error field instead of raising.
    corrupt_gz = b"\x1f\x8b\x08\x00corrupt-bytes"
    with mock.patch(
        "urllib.request.urlopen",
        return_value=_FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"}),
    ):
        res = mod.probe_http("http://127.0.0.1:8790", "/api/health")
    assert res["status_code"] == 200
    assert res["decoded_bytes"] == 0
    assert res["error"] is not None

    # Decompression size bound rejects oversized gzip payloads.
    big_gz = gzip.compress(b"a" * 1024)
    with pytest.raises(ValueError, match="exceeds"):
        mod._decode_body(big_gz, "gzip", max_bytes=128)
    assert mod._decode_body(big_gz, "gzip", max_bytes=2048) == b"a" * 1024

    # HTTPError with headers=None must not crash and must be closed.
    err_none_hdr = urllib.error.HTTPError("http://127.0.0.1:8790/api/x", 502, "Bad Gateway", None, io.BytesIO(b"err"))
    with (
        mock.patch.object(err_none_hdr, "close") as close_mock,
        mock.patch("urllib.request.urlopen", side_effect=err_none_hdr),
    ):
        res_err = mod.probe_http("http://127.0.0.1:8790", "/api/x")
    assert res_err["status_code"] == 502
    assert res_err["cache_status"] is None
    close_mock.assert_called_once()
    assert math.isfinite(res_err["latency_ms"])


def test_verify_live_upstream_matrix_rejects_bad_hosted_base_url() -> None:
    mod = _load("verify_live_upstream_matrix")
    with mock.patch("urllib.request.urlopen") as m_open:
        with pytest.raises(ValueError):
            mod.run_verification("http://127.0.0.1:8790", hosted_base_url="file:///etc/passwd")
    m_open.assert_not_called()


@pytest.mark.parametrize(
    "corrupt_target",
    [
        "health",
        "backends_warm",
        "envs",
        "hosted_catalog",
        "hosted_raycast_live",
        "hosted_raycast_ssrf",
        "toolkit_status_cold",
        "toolkit_status_warm",
        "toolkit_run",
        "upstream_exec",
    ],
)
def test_verify_live_upstream_matrix_fails_overall_ok_on_decompression_error(corrupt_target: str) -> None:
    mod = _load("verify_live_upstream_matrix")
    corrupt_gz = b"\x1f\x8b\x08\x00corrupt-bytes"

    def _router(req: urllib.request.Request, timeout: float = 30.0) -> _FakeResp:
        url = req.full_url
        path_q = "/" + url.split("://", 1)[1].split("/", 1)[1]
        path, _, query = path_q.partition("?")
        if path == "/api/health":
            if corrupt_target == "health":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(json.dumps({"status": "ok"}).encode("utf-8"))
        if path == "/api/backends/status":
            is_refresh = "refresh=true" in query
            if not is_refresh and corrupt_target == "backends_warm":
                return _FakeResp(
                    corrupt_gz,
                    status=200,
                    headers={"Content-Encoding": "gzip", "x-cgs-cache": "HIT"},
                )
            return _FakeResp(
                json.dumps({"packages": []}).encode("utf-8"),
                headers={"x-cgs-cache": "MISS" if is_refresh else "HIT"},
            )
        if path == "/api/envs":
            if corrupt_target == "envs":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(json.dumps({"groups": [], "free_bytes": 1000}).encode("utf-8"))
        if path == "/api/hosted/catalog":
            if corrupt_target == "hosted_catalog":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(b"{}")
        if path == "/api/hosted/spectrum":
            return _FakeResp(b"{}")
        if path == "/api/hosted/raycast":
            payload = json.loads((req.data or b"{}").decode("utf-8"))
            if payload.get("bundle_url"):
                if corrupt_target == "hosted_raycast_ssrf":
                    return _FakeResp(corrupt_gz, status=400, headers={"Content-Encoding": "gzip"})
                return _FakeResp(b"{}", status=400)
            if not payload.get("prefer_local") and corrupt_target == "hosted_raycast_live":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(
                json.dumps({"available": False, "source": "hosted_option_b_unavailable"}).encode("utf-8"),
                status=404,
            )
        if path == "/api/toolkits/trident-yt/status":
            is_refresh = "refresh=true" in query
            if is_refresh and corrupt_target == "toolkit_status_cold":
                return _FakeResp(
                    corrupt_gz,
                    status=200,
                    headers={"Content-Encoding": "gzip", "x-cgs-cache": "MISS"},
                )
            if not is_refresh and corrupt_target == "toolkit_status_warm":
                return _FakeResp(
                    corrupt_gz,
                    status=200,
                    headers={"Content-Encoding": "gzip", "x-cgs-cache": "HIT"},
                )
            return _FakeResp(b"{}", headers={"x-cgs-cache": "MISS" if is_refresh else "HIT"})
        if path == "/api/toolkits/trident-yt/run":
            if corrupt_target == "toolkit_run":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(b"{}")
        if path == "/api/toolkits/trident-yt/upstream":
            if corrupt_target == "upstream_exec":
                return _FakeResp(corrupt_gz, status=200, headers={"Content-Encoding": "gzip"})
            return _FakeResp(json.dumps({"upstream_executed": True}).encode("utf-8"))
        return _FakeResp(b"{}", status=404)

    with mock.patch("urllib.request.urlopen", side_effect=_router):
        report = mod.run_verification(
            "http://127.0.0.1:8790",
            toolkits=("trident-yt",),
            run_sample_toolkits=("trident-yt",),
            skip_upstream_exec=False,
        )
    assert report["overall_ok"] is False


def test_verify_live_upstream_matrix_passes_when_all_endpoints_clean() -> None:
    mod = _load("verify_live_upstream_matrix")

    def _router(req: urllib.request.Request, timeout: float = 30.0) -> _FakeResp:
        url = req.full_url
        path_q = "/" + url.split("://", 1)[1].split("/", 1)[1]
        path, _, query = path_q.partition("?")
        if path == "/api/health":
            return _FakeResp(json.dumps({"status": "ok"}).encode("utf-8"))
        if path == "/api/backends/status":
            return _FakeResp(
                json.dumps({"packages": []}).encode("utf-8"),
                headers={"x-cgs-cache": "MISS" if "refresh=true" in query else "HIT"},
            )
        if path == "/api/envs":
            return _FakeResp(json.dumps({"groups": [], "free_bytes": 1000}).encode("utf-8"))
        if path in ("/api/hosted/catalog", "/api/hosted/spectrum"):
            return _FakeResp(b"{}")
        if path == "/api/hosted/raycast":
            payload = json.loads((req.data or b"{}").decode("utf-8"))
            if payload.get("bundle_url"):
                return _FakeResp(b"{}", status=400)
            return _FakeResp(
                json.dumps({"available": False, "source": "hosted_option_b_unavailable"}).encode("utf-8"),
                status=404,
            )
        if path == "/api/toolkits/trident-yt/status":
            return _FakeResp(b"{}", headers={"x-cgs-cache": "MISS" if "refresh=true" in query else "HIT"})
        if path == "/api/toolkits/trident-yt/run":
            return _FakeResp(b"{}")
        if path == "/api/toolkits/trident-yt/upstream":
            return _FakeResp(json.dumps({"upstream_executed": True}).encode("utf-8"))
        return _FakeResp(b"{}", status=404)

    with mock.patch("urllib.request.urlopen", side_effect=_router):
        report = mod.run_verification(
            "http://127.0.0.1:8790",
            toolkits=("trident-yt",),
            run_sample_toolkits=("trident-yt",),
            skip_upstream_exec=False,
        )
    assert report["overall_ok"] is True
