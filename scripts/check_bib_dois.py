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
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BIB_PATHS = [ROOT / "paper" / "paper.bib", ROOT / "paper" / "ac_astro3dgs" / "references.bib"]
MANIFEST_PATH = ROOT / "paper" / "bib_doi_manifest.json"
TITLE_MIN_RATIO = 0.85

_ENTRY_RE = re.compile(r"@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,")


def _field(raw: str, name: str) -> str | None:
    """Value of a brace-delimited BibTeX field (nested braces allowed)."""
    m = re.search(rf"\b{name}\s*=\s*(\S)", raw, re.IGNORECASE)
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
    """Entries as dicts with key, doi, title and first-author surname."""
    matches = list(_ENTRY_RE.finditer(text))
    entries = []
    for i, m in enumerate(matches):
        if m.group(1).lower() in {"comment", "preamble", "string"}:
            continue
        raw = text[m.start() : matches[i + 1].start() if i + 1 < len(matches) else len(text)]
        doi = _field(raw, "doi")
        entries.append(
            {
                "key": m.group(2),
                "doi": doi.lower() if doi else None,
                "title": _field(raw, "title"),
                "first_author": first_surname(_field(raw, "author") or ""),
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


def titles_match(bib_title: str | None, registry_title: str | None, doi: str = "") -> bool:
    a, b = normalize(bib_title or ""), normalize(registry_title or "")
    if not a or not b:
        return False
    if a == b or a in b or b in a:
        return True
    if doi.startswith("10.5281/zenodo."):
        # Zenodo software DOIs carry release titles ("owner/tool: v1.0"); match the tool name.
        tool = normalize((bib_title or "").split(":", 1)[0])
        if tool and f" {tool} " in f" {b} ":
            return True
    return difflib.SequenceMatcher(None, a, b).ratio() >= TITLE_MIN_RATIO


def surnames_match(bib_surname: str | None, registry_surname: str | None) -> bool:
    a, b = normalize(bib_surname or ""), normalize(registry_surname or "")
    # DataCite records may give only a full name ("J. Xavier Prochaska").
    return bool(a) and bool(b) and (a == b or a.replace(" ", "") == b.replace(" ", "") or b.endswith(" " + a))


def entry_mismatches(entry: dict, record: dict) -> list[str]:
    """Reasons the bib entry disagrees with the registry record (empty when it agrees)."""
    problems = []
    if not titles_match(entry["title"], record.get("title"), entry["doi"] or ""):
        problems.append(f"title {entry['title']!r} != registry {record.get('title')!r}")
    if record.get("first_author") and not surnames_match(entry["first_author"], record["first_author"]):
        problems.append(f"first author {entry['first_author']!r} != registry {record['first_author']!r}")
    return problems


def fetch_record(doi: str, timeout: float = 30.0) -> dict:
    """Title and first-author surname registered for a DOI (raises on HTTP errors)."""
    req = urllib.request.Request(
        f"https://doi.org/{doi}",
        headers={"Accept": "application/vnd.citationstyles.csl+json", "User-Agent": "halosight-bibcheck/1.0"},
    )
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.load(resp)
            break
        except urllib.error.HTTPError as exc:
            # doi.org/Crossref rate-limit shared CI runner IPs (429); back off instead of failing the check.
            if exc.code not in (429, 500, 502, 503, 504) or attempt == 5:
                raise
            retry_after = exc.headers.get("Retry-After", "")
            time.sleep(min(float(retry_after), 60.0) if retry_after.isdigit() else 2.0 * 2**attempt)
    title = data.get("title") or ""
    if isinstance(title, list):
        title = title[0] if title else ""
    authors = data.get("author") or []
    first = authors[0] if authors else {}
    surname = first.get("family") or first.get("literal") or ""
    return {"title": " ".join(str(title).split()), "first_author": surname}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--write-manifest", action="store_true", help=f"write {MANIFEST_PATH.relative_to(ROOT)}")
    args = parser.parse_args()

    manifest: dict[str, dict] = {}
    failures = 0
    for path in BIB_PATHS:
        bad = 0
        for entry in parse_bib(path.read_text(encoding="utf-8")):
            doi = entry["doi"]
            if not doi:
                continue
            if doi not in manifest:
                try:
                    manifest[doi] = fetch_record(doi)
                except (urllib.error.URLError, TimeoutError, ValueError) as exc:
                    print(f"[FAIL] {path.name}:{entry['key']} doi {doi} does not resolve: {exc}")
                    bad += 1
                    continue
            problems = entry_mismatches(entry, manifest[doi])
            if problems:
                bad += 1
                print(f"[FAIL] {path.name}:{entry['key']} doi {doi}: " + "; ".join(problems))
        print(f"{path.relative_to(ROOT)}: {bad} mismatch(es)")
        failures += bad

    if args.write_manifest:
        MANIFEST_PATH.write_text(
            json.dumps(dict(sorted(manifest.items())), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"wrote {MANIFEST_PATH.relative_to(ROOT)} ({len(manifest)} DOIs)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
