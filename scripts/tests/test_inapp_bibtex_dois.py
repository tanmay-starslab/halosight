#!/usr/bin/env python3
"""Offline guard for in-app BibTeX DOIs, bibcodes, and UI/core scale claims (#1641)."""

from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import check_bib_dois as cbd  # noqa: E402

SOURCE_ROOTS = ("crates", "ui/src", "scripts")
SOURCE_EXTS = {".rs", ".ts", ".tsx", ".js", ".py"}

FORBIDDEN_STALE_TOKENS = (
    "10.3847/1538-4357/acf4fb",
    "10.1016/j.ascom.2025.100938",
    "10.1051/0004-6361/202348241",
    "10.1051/0004-6361/202348400",
    "10.1093/mnras/stae419",
    "10.1093/mnras/stae372",
    "10.1093/mnras/stad118",
    "10.1086/338699",
    "10.3847/1538-4365/abbc19",
    "10.5281/zenodo.10887574",
    "10.1071/AS12018",
    "Boyd2023",
    "Byrohl2025",
    "Byrohl2023THOR",
    "2023ApJ...956..124B",
    "2025A&C....5100938B",
    "2025A%26C....5100938B",
)

# Registry metadata verified via Crossref/doi.org for corrected toolkit entries not in paper/app_references.bib.
EXTRA_VERIFIED_RECORDS = {
    "10.1086/338497": {
        "title": "Lya Line Formation in Starbursting Galaxies. II. Extremely Thick, Dustless, and Static H I Media",
        "first_author": "Ahn",
    },
    "10.3847/1538-4365/ad9904": {
        "title": "Improved Particle Spray Algorithm for Modeling Globular Cluster Streams",
        "first_author": "Chen",
    },
    "10.1093/mnras/stv565": {
        "title": "The Lyman alpha signature of the first galaxies",
        "first_author": "Smith",
    },
}

ENTRY_START_RE = re.compile(r"@([a-zA-Z]+)\s*\{\s*([A-Za-z0-9_:-]+)\s*,")


def _iter_source_files() -> list[Path]:
    files: list[Path] = []
    for base in SOURCE_ROOTS:
        for path in sorted((ROOT / base).rglob("*")):
            if not path.is_file() or path.suffix not in SOURCE_EXTS:
                continue
            rel = path.relative_to(ROOT)
            if "node_modules" in rel.parts or "target" in rel.parts:
                continue
            if rel.parts[:2] == ("scripts", "tests"):
                continue
            files.append(path)
    return files


def _extract_bibtex_field(cleaned: str, name: str) -> str | None:
    m = re.search(rf"\b{name}\s*=\s*([{{\"])", cleaned, re.IGNORECASE)
    if not m:
        return None
    if m.group(1) == "{":
        depth, start = 1, m.end()
        for i in range(start, len(cleaned)):
            depth += {"{": 1, "}": -1}.get(cleaned[i], 0)
            if depth == 0:
                return cleaned[start:i].strip()
        return None
    start = m.end()
    i = start
    while i < len(cleaned):
        if cleaned[i] == '"' and cleaned[i - 1] != "\\":
            return cleaned[start:i].strip()
        i += 1
    return None


def _extract_inapp_bibtex(path: Path) -> list[dict[str, str | None]]:
    text = path.read_text(encoding="utf-8", errors="replace")
    out: list[dict[str, str | None]] = []
    for m in ENTRY_START_RE.finditer(text):
        kind = m.group(1).lower()
        if kind in {"comment", "preamble", "string", "ts", "jsx", "keyframes", "media", "layer", "import", "property"}:
            continue
        brace_pos = text.find("{", m.start())
        depth = 0
        end_pos = None
        for i in range(brace_pos, min(len(text), brace_pos + 4000)):
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
                if depth == 0:
                    end_pos = i + 1
                    break
        if end_pos is None:
            continue
        cleaned = text[m.start() : end_pos].replace('\\"', '"').replace("\\n", "\n")
        doi = _extract_bibtex_field(cleaned, "doi")
        out.append(
            {
                "file": str(path.relative_to(ROOT)),
                "key": m.group(2),
                "doi": doi.lower() if doi else None,
                "title": _extract_bibtex_field(cleaned, "title"),
                "first_author": cbd.first_surname(_extract_bibtex_field(cleaned, "author") or ""),
            }
        )
    return out


def _non_test_source(path: Path) -> str | None:
    """Return non-test source text so negative-guard unit tests don't self-match."""
    rel = path.relative_to(ROOT)
    if "__tests__" in rel.parts or "tests" in rel.parts or path.name.endswith(".test.ts"):
        return None
    text = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix == ".rs":
        text = text.split("#[cfg(test)]", 1)[0]
    return text


class TestInAppBibtexDois(unittest.TestCase):
    def test_no_stale_wrong_dois_or_bibcodes_in_app(self) -> None:
        for path in _iter_source_files():
            text = _non_test_source(path)
            if text is None:
                continue
            rel = path.relative_to(ROOT)
            for token in FORBIDDEN_STALE_TOKENS:
                self.assertNotIn(token, text, f"Stale wrong DOI/bibcode/key {token!r} still present in {rel}")

    def test_inapp_bibtex_entries_match_verified_manifest_records(self) -> None:
        records = json.loads(cbd.MANIFEST_PATH.read_text(encoding="utf-8"))
        records.update(EXTRA_VERIFIED_RECORDS)
        checked = 0
        for path in _iter_source_files():
            for entry in _extract_inapp_bibtex(path):
                doi = entry["doi"]
                if not doi or doi not in records:
                    continue
                checked += 1
                with self.subTest(file=entry["file"], key=entry["key"], doi=doi):
                    self.assertEqual(cbd.entry_mismatches(entry, records[doi]), [])
        self.assertGreaterEqual(checked, 80, "expected in-app BibTeX entries to cross-check against manifest")

    def test_app_references_are_all_cited_by_the_app(self) -> None:
        cited = {e["doi"] for path in _iter_source_files() for e in _extract_inapp_bibtex(path)}
        listed = {e["doi"] for e in cbd.parse_bib((ROOT / "paper" / "app_references.bib").read_text(encoding="utf-8"))}
        self.assertEqual(listed - cited, set())

    def test_pinned_corrected_dois_present(self) -> None:
        pinned_locations = [
            ("crates/cgs-core/src/vo_interop.rs", "10.21105/joss.02581"),
            ("crates/cgs-core/src/vo_interop.rs", "10.33232/001c.175274"),
            ("crates/cgs-core/src/vo_interop.rs", "10.1051/0004-6361/202556517"),
            ("crates/cgs-core/src/trident_yt_toolkit.rs", "10.21105/joss.02581"),
            ("crates/cgs-core/src/thor_toolkit.rs", "10.1051/0004-6361/202556517"),
            ("crates/cgs-core/src/thor_toolkit.rs", "10.1086/338497"),
            ("crates/cgs-core/src/galapy_toolkit.rs", "10.1051/0004-6361/202346978"),
            ("crates/cgs-core/src/smart_toolkit.rs", "10.1093/mnras/stae1141"),
            ("crates/cgs-core/src/galax_toolkit.rs", "10.5281/zenodo.11553485"),
            ("crates/cgs-core/src/galax_toolkit.rs", "10.3847/1538-4365/ad9904"),
            ("ui/src/data/literatureRegistry.ts", "10.21105/joss.02581"),
            ("ui/src/data/literatureRegistry.ts", "10.33232/001c.175274"),
            ("ui/src/data/literatureRegistry.ts", "10.1051/0004-6361/202556517"),
            ("ui/src/lib/toolkitRegistry.ts", "10.1051/0004-6361/202346978"),
            ("ui/src/lib/toolkitRegistry.ts", "10.1093/mnras/stae1141"),
            ("ui/src/lib/toolkitRegistry.ts", "10.1051/0004-6361/202556517"),
            ("ui/src/lib/toolkitRegistry.ts", "10.5281/zenodo.11553485"),
            ("scripts/upstream_rt_worker.py", "10.1051/0004-6361/202556517"),
            ("scripts/upstream_rt_worker.py", "10.1093/mnras/stae1141"),
            ("scripts/upstream_sed_worker.py", "10.1051/0004-6361/202346978"),
        ]
        for rel, doi in pinned_locations:
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn(doi, text, f"{rel} missing verified DOI {doi}")

    def test_ui_and_core_scale_claims_consistent(self) -> None:
        self.assertIn(
            "spanning 11 orders of magnitude",
            (ROOT / "ui/src/components/HelpModal.ts").read_text(encoding="utf-8"),
        )
        self.assertIn(
            "spanning 11 orders of magnitude",
            (ROOT / "ui/src/components/AskChatDrawer.ts").read_text(encoding="utf-8"),
        )
        self.assertIn(
            "spanning 11 orders of magnitude",
            (ROOT / "crates/cgs-core/src/atlas.rs").read_text(encoding="utf-8"),
        )
        cmd_palette = (ROOT / "ui/src/components/CommandPalette.ts").read_text(encoding="utf-8")
        self.assertIn("Cosmic Scale Ladder (18 Orders of Magnitude)", cmd_palette)
        self.assertIn("across 21 orders of magnitude", cmd_palette)
        scale_modal = (ROOT / "ui/src/components/ScaleLadderModal.ts").read_text(encoding="utf-8")
        self.assertIn("Cosmic Scale Ladder (18 Orders of Magnitude)", scale_modal)
        self.assertNotIn("16 Orders of Magnitude", cmd_palette)
        self.assertNotIn("16 Orders of Magnitude", scale_modal)


if __name__ == "__main__":
    unittest.main()
