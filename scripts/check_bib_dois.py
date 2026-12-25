#!/usr/bin/env python3
"""Check that every DOI in the paper bibliographies points at the work the entry describes.

A DOI can be well formed, resolve, and still belong to a different paper. This script
fetches the registered metadata for each DOI (CSL-JSON from doi.org, which covers
Crossref, DataCite/Zenodo and arXiv DOIs) and compares the title and first-author
surname with the BibTeX entry.

  python3 scripts/check_bib_dois.py                    # network check, exit 1 on any mismatch
  python3 scripts/check_bib_dois.py --write-manifest   # also store the registry records

The manifest (paper/bib_doi_manifest.json) holds what the registries returned, never
what the bib says, so scripts/tests/test_bib_doi_manifest.py can enforce the match
offline in CI.
"""

from __future__ import annotations

import argparse
import difflib
import html
from html.parser import HTMLParser
import json
import math
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BIB_PATHS = [ROOT / "paper" / "app_references.bib", ROOT / "paper" / "ac_astro3dgs" / "references.bib"]
MANIFEST_PATH = ROOT / "paper" / "bib_doi_manifest.json"
TITLE_MIN_RATIO = 0.85

_ENTRY_RE = re.compile(r"@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,")
_ASCL_CODE_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_ARXIV_ID_RE = re.compile(r"^[A-Za-z0-9._/-]+$")


def _validate_http_url(url: str) -> str:
    """Validate that a URL uses http:// or https:// with a clean host and valid port."""
    if not isinstance(url, str):
        raise ValueError(f"Invalid URL {url!r}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        raise ValueError("Invalid URL: control characters are not allowed")
    cleaned = url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid URL {url!r}: only http:// and https:// URLs with a host are allowed")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Invalid URL: embedded credentials (userinfo) are not allowed")
    if "\\" in parsed.netloc:
        raise ValueError("Invalid URL: backslash is not allowed in host authority")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in URL {url!r}: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port} in URL {url!r}: must be in 1..=65535")
    return cleaned


def _validate_timeout(timeout: float) -> float:
    if isinstance(timeout, bool):
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    val = float(timeout)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"timeout must be a finite positive number, got {timeout!r}")
    return val


def _validate_doi(doi: str) -> str:
    if not isinstance(doi, str):
        raise ValueError(f"Invalid DOI {doi!r}: expected a string")
    cleaned = doi.strip()
    if (
        not cleaned
        or any(ord(ch) <= 0x20 or ord(ch) == 0x7F for ch in cleaned)
        or cleaned.startswith(("/", "?", "#"))
    ):
        raise ValueError(f"Invalid DOI {doi!r}")
    return cleaned


class _TagTextExtractor(HTMLParser):
    """HTMLParser-based extractor for the first matching element's text content.

    Avoids DOTALL regex backtracking on unclosed tags (note: stdlib HTMLParser
    itself can be quadratic on malformed unclosed attribute quotes).
    """

    def __init__(self, tag: str, css_class: str | None = None) -> None:
        super().__init__(convert_charrefs=True)
        self._tag = tag.lower()
        self._css_class = css_class.lower() if css_class is not None else None
        self._depth = 0
        self._parts: list[str] = []
        self.result: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if self.result is not None:
            return
        if self._depth > 0:
            if t == self._tag:
                self._depth += 1
            self._parts.append(" ")
            return
        if t != self._tag:
            return
        if self._css_class is not None:
            attr_map = {k.lower(): (v or "") for k, v in attrs}
            classes = attr_map.get("class", "").lower().split()
            if self._css_class not in classes:
                return
        self._depth = 1

    def handle_endtag(self, tag: str) -> None:
        if self._depth == 0 or self.result is not None:
            return
        if tag.lower() == self._tag:
            self._depth -= 1
            if self._depth == 0:
                self.result = "".join(self._parts)
        else:
            self._parts.append(" ")

    def handle_data(self, data: str) -> None:
        if self._depth > 0 and self.result is None:
            self._parts.append(data)


class _MetaContentExtractor(HTMLParser):
    """HTMLParser-based extractor for <meta name=... content=...> values."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "meta":
            return
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        name = attr_map.get("name", "").strip().lower()
        if name and name not in self.meta and "content" in attr_map:
            self.meta[name] = attr_map["content"]


def _extract_tag_text(page: str, tag: str, css_class: str | None = None) -> str:
    parser = _TagTextExtractor(tag, css_class)
    parser.feed(page)
    parser.close()
    return parser.result or ""


def _extract_meta_tags(page: str) -> dict[str, str]:
    parser = _MetaContentExtractor()
    parser.feed(page)
    parser.close()
    return parser.meta


def _field(raw: str, name: str) -> str | None:
    """Value of a brace-delimited BibTeX field (nested braces allowed)."""
    m = re.search(rf"\b{re.escape(name)}\s*=\s*(\S)", raw, re.IGNORECASE)
    if not m:
        return None
    if m.group(1) != "{":  # a quoted or bare value would otherwise skip the check silently
        raise ValueError(f"{name} field must be brace-delimited: {raw[m.start() : m.end() + 40]!r}")
    depth, start = 1, m.end()
    for i in range(start, len(raw)):
        depth += {"{": 1, "}": -1}.get(raw[i], 0)
        if depth == 0:
            return raw[start:i].strip()
    return None


def parse_bib(text: str) -> list[dict[str, str | None]]:
    """Entries as dicts with key, doi, title, first-author surname, eprint, archive_prefix and url."""
    matches = list(_ENTRY_RE.finditer(text))
    entries = []
    for i, m in enumerate(matches):
        if m.group(1).lower() in {"comment", "preamble", "string"}:
            continue
        raw = text[m.start() : matches[i + 1].start() if i + 1 < len(matches) else len(text)]
        doi = _field(raw, "doi")
        eprint = _field(raw, "eprint")
        archive_prefix = _field(raw, "archivePrefix")
        url = _field(raw, "url")
        entries.append(
            {
                "key": m.group(2),
                "doi": doi.lower() if doi else None,
                "title": _field(raw, "title"),
                "first_author": first_surname(_field(raw, "author") or ""),
                "eprint": eprint,
                "archive_prefix": archive_prefix,
                "url": url,
            }
        )
    return entries


def first_surname(authors: str) -> str:
    """Surname of the first author in a BibTeX author field."""
    first = re.split(r"\s+and\s+", authors.strip(), maxsplit=1)[0].strip()
    if "," in first:
        return first.split(",", 1)[0].strip()
    parts = first.replace("{", " ").replace("}", " ").split()
    return parts[-1] if parts else ""


def normalize(text: str) -> str:
    """Lowercase ASCII words only: strips LaTeX, HTML tags/entities, braces and accents."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    text = re.sub(r"\\[a-zA-Z]+\s*", " ", text)  # \texttt, \&, \rm ...
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower()).split())


def titles_match(
    bib_title: str | None,
    registry_title: str | None,
    doi: str | None = "",
    source: str = "",
) -> bool:
    a, b = normalize(bib_title or ""), normalize(registry_title or "")
    if not a or not b:
        return False
    if a == b or a in b or b in a:
        return True
    if (doi or "").startswith("10.5281/zenodo."):
        # Zenodo software DOIs carry release titles ("owner/tool: v1.0"); match the tool name.
        tool = normalize((bib_title or "").split(":", 1)[0])
        if tool and f" {tool} " in f" {b} ":
            return True
    if source == "ascl":
        # ASCL titles may vary in subtitle or spacing ("FIREstudio: ..." vs "FIRE Studio: ...").
        tool = normalize((bib_title or "").split(":", 1)[0]).replace(" ", "")
        if len(tool) >= 4 and tool in b.replace(" ", ""):
            return True
    return difflib.SequenceMatcher(None, a, b).ratio() >= TITLE_MIN_RATIO


def surnames_match(bib_surname: str | None, registry_surname: str | None) -> bool:
    a, b = normalize(bib_surname or ""), normalize(registry_surname or "")
    # DataCite records may give only a full name ("J. Xavier Prochaska").
    return bool(a) and bool(b) and (a == b or a.replace(" ", "") == b.replace(" ", "") or b.endswith(" " + a))


def entry_mismatches(entry: dict, record: dict, source: str = "") -> list[str]:
    """Reasons the bib entry disagrees with the registry record (empty when it agrees)."""
    problems = []
    if not titles_match(entry["title"], record.get("title"), entry["doi"] or "", source=source):
        problems.append(f"title {entry['title']!r} != registry {record.get('title')!r}")
    if record.get("first_author") and not surnames_match(entry["first_author"], record["first_author"]):
        problems.append(f"first author {entry['first_author']!r} != registry {record['first_author']!r}")
    return problems


def _urlopen_with_retry(req: urllib.request.Request, timeout: float = 30.0) -> tuple[int, dict[str, str], bytes]:
    """Fetch an http(s) URL with retries for 429/5xx HTTP errors and transient network/timeout failures."""
    _validate_http_url(req.full_url)
    valid_timeout = _validate_timeout(timeout)
    for attempt in range(6):
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            with urllib.request.urlopen(req, timeout=valid_timeout) as resp:  # nosec B310
                status = getattr(resp, "status", 200)
                headers = {k.lower(): v for k, v in resp.headers.items()} if resp.headers else {}
                return status, headers, resp.read()
        except urllib.error.HTTPError as exc:
            # doi.org/Crossref rate-limit shared CI runner IPs (429); back off instead of failing the check.
            if exc.code not in (429, 500, 502, 503, 504) or attempt == 5:
                raise
            retry_after = str((exc.headers.get("Retry-After") if exc.headers else None) or "").strip()
            exc.close()
            is_int = retry_after.isascii() and retry_after.isdigit()
            time.sleep(min(float(retry_after), 60.0) if is_int else 2.0 * 2**attempt)
        except (urllib.error.URLError, TimeoutError):
            if attempt == 5:
                raise
            time.sleep(2.0 * 2**attempt)
    raise RuntimeError("unreachable")


def fetch_record(doi: str, timeout: float = 30.0) -> dict:
    """Title and first-author surname registered for a DOI (raises on HTTP/network errors)."""
    clean_doi = _validate_doi(doi)
    req = urllib.request.Request(
        _validate_http_url(f"https://doi.org/{clean_doi}"),
        headers={"Accept": "application/vnd.citationstyles.csl+json", "User-Agent": "halosight-bibcheck/1.0"},
    )
    _, _, body = _urlopen_with_retry(req, timeout=timeout)
    data = json.loads(body.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"Expected JSON object from doi.org for {clean_doi!r}, got {type(data).__name__}")
    raw_title = data.get("title")
    if isinstance(raw_title, list):
        raw_title = raw_title[0] if raw_title else ""
    title = "" if raw_title is None else str(raw_title)
    authors = data.get("author")
    first = authors[0] if isinstance(authors, list) and authors and isinstance(authors[0], dict) else {}
    surname = first.get("family") or first.get("literal") or ""
    return {"title": " ".join(title.split()), "first_author": str(surname)}


def fetch_ascl_record(ascl_id: str, timeout: float = 30.0) -> dict:
    """Title and first-author surname registered on ascl.net for an ASCL code (e.g. '1408.015')."""
    code = (ascl_id or "").removeprefix("ascl:").strip()
    if not code or ".." in code or not _ASCL_CODE_RE.fullmatch(code):
        raise ValueError(f"Invalid ASCL identifier {ascl_id!r}")
    req = urllib.request.Request(
        _validate_http_url(f"https://ascl.net/{code}"),
        headers={"User-Agent": "halosight-bibcheck/1.0"},
    )
    _, _, body = _urlopen_with_retry(req, timeout=timeout)
    page = body.decode("utf-8", errors="replace")
    title = _extract_tag_text(page, "span", "title")
    credit_raw = _extract_tag_text(page, "div", "credit")
    first_credit = credit_raw.split(";", 1)[0].strip()
    surname = first_surname(first_credit) if first_credit else ""
    return {"title": " ".join(title.split()), "first_author": surname}


def _fetch_aspbooks_record(bibcode: str, timeout: float = 30.0) -> dict | None:
    """Resolve an ASP Conference Series bibcode (YYYYASPC..VVV..PPP*) via aspbooks.org."""
    m = re.match(r"^\d{4}ASPC\.+(\d+)\.+(\d+)[A-Za-z]?$", bibcode)
    if not m:
        return None
    vol, page = m.group(1), int(m.group(2))
    req = urllib.request.Request(
        _validate_http_url(f"https://aspbooks.org/custom/publications/paper/{vol}-{page:04d}.html"),
        headers={"User-Agent": "halosight-bibcheck/1.0"},
    )
    _, _, body = _urlopen_with_retry(req, timeout=timeout)
    txt = html.unescape(re.sub(r"<[^<>]+>", "\n", body.decode("utf-8", errors="replace")))
    title_m = re.search(r"^[ \t]*Paper:[ \t]*(.+)$", txt, re.MULTILINE)
    authors_m = re.search(r"^[ \t]*Authors?:[ \t]*(.+)$", txt, re.MULTILINE)
    if not title_m:
        return None
    first_author_raw = authors_m.group(1).split(";", 1)[0].strip() if authors_m else ""
    return {
        "title": " ".join(title_m.group(1).split()),
        "first_author": first_surname(first_author_raw) if first_author_raw else "",
    }


def verify_non_doi_entry(entry: dict, timeout: float = 30.0) -> list[str]:
    """Verify a BibTeX entry lacking a DOI via arXiv DOI, ASCL, ADS/ASP, or repository URL."""
    eprint = (entry.get("eprint") or "").strip()
    archive_prefix = (entry.get("archive_prefix") or "").strip().lower()
    url = (entry.get("url") or "").strip()

    if eprint and (archive_prefix == "arxiv" or eprint.lower().startswith("arxiv:")):
        arxiv_id = re.sub(r"^arxiv:", "", eprint, flags=re.IGNORECASE).strip()
        if (
            not arxiv_id
            or arxiv_id.startswith("/")
            or ".." in arxiv_id.split("/")
            or not _ARXIV_ID_RE.fullmatch(arxiv_id)
        ):
            raise ValueError(f"Invalid arXiv identifier {eprint!r}")
        record = fetch_record(f"10.48550/arXiv.{arxiv_id}", timeout=timeout)
        return entry_mismatches(entry, record)

    if eprint.lower().startswith("ascl:"):
        record = fetch_ascl_record(eprint, timeout=timeout)
        return entry_mismatches(entry, record, source="ascl")

    if url:
        clean_url = _validate_http_url(url)
        req = urllib.request.Request(clean_url, headers={"User-Agent": "halosight-bibcheck/1.0"})
        status, headers, body = _urlopen_with_retry(req, timeout=timeout)
        page = body.decode("utf-8", errors="replace")

        ads_m = re.match(r"^https?://(?:ui\.)?adsabs\.harvard\.edu/abs/([^/?#]+)", clean_url, re.IGNORECASE)
        if ads_m:
            # ADS may respond with HTTP 202 + x-amzn-waf-action challenge from headless clients.
            if status == 202 or "x-amzn-waf-action" in headers:
                asp_rec = _fetch_aspbooks_record(ads_m.group(1), timeout=timeout)
                if asp_rec is not None:
                    return entry_mismatches(entry, asp_rec)
                return []
            meta = _extract_meta_tags(page)
            meta_title = meta.get("citation_title", "").strip()
            meta_author = meta.get("citation_author", "").strip()
            if meta_title:
                rec = {
                    "title": meta_title,
                    "first_author": first_surname(meta_author) if meta_author else "",
                }
                return entry_mismatches(entry, rec)
            return []

        gh_m = re.match(r"^https?://github\.com/([^/]+)/([^/?#]+)", clean_url, re.IGNORECASE)
        if gh_m:
            owner, repo = gh_m.group(1).lower(), gh_m.group(2).removesuffix(".git").lower()
            raw_title = _extract_tag_text(page, "title")
            page_title = normalize(raw_title) if raw_title else ""
            tool = normalize((entry.get("title") or "").split(":", 1)[0])
            problems: list[str] = []
            if tool and tool not in page_title and repo not in page_title:
                problems.append(f"GitHub page title {page_title!r} does not mention {tool!r}")
            author_norm = normalize(entry.get("first_author") or "")
            if author_norm and author_norm not in owner and author_norm not in page_title:
                problems.append(f"GitHub owner {owner!r} does not match first author {entry.get('first_author')!r}")
            return problems

        if status < 200 or status >= 400:
            return [f"URL {clean_url} returned HTTP {status}"]
        return []

    return ["missing doi, eprint, and url"]


def _display_path(path: Path) -> str:
    return str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)


MAX_UNREACHABLE_FRACTION = 0.25
# 405 is how the ADS web application firewall answers automated clients; it is not a registry verdict on the entry.
_TRANSIENT_HTTP = (405, 429, 500, 502, 503, 504)


def _is_unreachable(exc: Exception) -> bool:
    """Network/TLS/timeout failure (not a registry answer): HTTP 404 etc. stay real failures."""
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code in _TRANSIENT_HTTP
    return isinstance(exc, (urllib.error.URLError, TimeoutError, OSError))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--write-manifest", action="store_true", help=f"write {_display_path(MANIFEST_PATH)}")
    args = parser.parse_args()

    manifest: dict[str, dict] = {}
    failures = 0
    unreachable_total = 0
    for path in BIB_PATHS:
        bad = 0
        unreachable = 0
        entries = parse_bib(path.read_text(encoding="utf-8"))
        for entry in entries:
            doi = entry["doi"]
            if not doi:
                try:
                    problems = verify_non_doi_entry(entry)
                except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                    if _is_unreachable(exc):
                        print(f"[WARN] {path.name}:{entry['key']} unreachable: {exc}")
                        unreachable += 1
                        continue
                    print(f"[FAIL] {path.name}:{entry['key']} verification failed: {exc}")
                    bad += 1
                    continue
                if problems:
                    bad += 1
                    print(f"[FAIL] {path.name}:{entry['key']}: " + "; ".join(problems))
                continue
            if doi not in manifest:
                try:
                    manifest[doi] = fetch_record(doi)
                except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                    if _is_unreachable(exc):
                        print(f"[WARN] {path.name}:{entry['key']} doi {doi} unreachable: {exc}")
                        unreachable += 1
                        continue
                    print(f"[FAIL] {path.name}:{entry['key']} doi {doi} does not resolve: {exc}")
                    bad += 1
                    continue
            problems = entry_mismatches(entry, manifest[doi])
            if problems:
                bad += 1
                print(f"[FAIL] {path.name}:{entry['key']} doi {doi}: " + "; ".join(problems))
        print(f"{_display_path(path)}: {bad} mismatch(es), {unreachable} unreachable of {len(entries)}")
        failures += bad
        unreachable_total += unreachable
        if entries and unreachable / len(entries) > MAX_UNREACHABLE_FRACTION:
            print(f"[FAIL] {path.name}: more than {MAX_UNREACHABLE_FRACTION:.0%} of entries unreachable (outage?)")
            failures += 1

    if args.write_manifest and unreachable_total:
        print("[FAIL] not writing manifest: some DOIs were unreachable")
        return 1
    if args.write_manifest:
        MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
        MANIFEST_PATH.write_text(
            json.dumps(dict(sorted(manifest.items())), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"wrote {_display_path(MANIFEST_PATH)} ({len(manifest)} DOIs)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
