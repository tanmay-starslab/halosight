#!/usr/bin/env python3
"""Offline check that every paper DOI points at the work its BibTeX entry describes.

paper/bib_doi_manifest.json stores the title and first author that doi.org returned for
each DOI (written by scripts/check_bib_dois.py --write-manifest), so this runs without
network access.
"""

from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import check_bib_dois as cbd  # noqa: E402

PAPER_MD = ROOT / "paper" / "paper.md"
MANUSCRIPT = ROOT / "paper" / "ac_astro3dgs" / "manuscript.tex"


def _entries(path: Path) -> dict[str, dict]:
    return {e["key"]: e for e in cbd.parse_bib(path.read_text(encoding="utf-8"))}


class TestBibDoiManifest(unittest.TestCase):
    def setUp(self) -> None:
        self.manifest = json.loads(cbd.MANIFEST_PATH.read_text(encoding="utf-8"))

    def test_bib_dois_match_manifest(self) -> None:
        for path in cbd.BIB_PATHS:
            for key, entry in _entries(path).items():
                if not entry["doi"]:
                    continue
                with self.subTest(bib=path.name, key=key):
                    self.assertIn(
                        entry["doi"], self.manifest, "DOI missing; run scripts/check_bib_dois.py --write-manifest"
                    )
                    self.assertEqual(cbd.entry_mismatches(entry, self.manifest[entry["doi"]]), [])

    def test_manifest_has_no_stale_dois(self) -> None:
        used = {e["doi"] for p in cbd.BIB_PATHS for e in _entries(p).values() if e["doi"]}
        self.assertEqual(sorted(set(self.manifest) - used), [])

    def test_salsa_and_thor_records_pinned(self) -> None:
        pinned = {
            "Boyd2020": "10.21105/joss.02581",  # Boyd+2020 JOSS, yt/Trident absorber catalogues
            "Nelson2026salsa": "10.33232/001c.175274",  # Nelson+2026 OJAp, TNG Voronoi almanac
            "Byrohl2026": "10.1051/0004-6361/202556517",  # Byrohl & Nelson 2026 A&A, THOR RT code
        }
        for path in cbd.BIB_PATHS:
            entries = _entries(path)
            self.assertNotIn("Boyd2023", entries)
            self.assertNotIn("Byrohl2025", entries)
            for key, doi in pinned.items():
                with self.subTest(bib=path.name, key=key):
                    self.assertEqual(entries[key]["doi"], doi)

    def test_salsa_style_claims_cite_nelson2026(self) -> None:
        for path, cite in ((PAPER_MD, "@Nelson2026salsa"), (MANUSCRIPT, r"\citep{Nelson2026salsa}")):
            for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                if "SALSA-style" in line or ("SALSA" in line and "Voronoi" in line):
                    self.assertIn(cite, line, f"{path.name}:{n} claims SALSA Voronoi stepping without citing Nelson+2026")

    def test_thor_not_described_as_voronoi_renderer(self) -> None:
        for path in (PAPER_MD, MANUSCRIPT):
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"(?i)THOR[^.]{0,80}(real-time|volumetric rendering)[^.]{0,40}Voronoi")

    def test_manuscript_cites_resolve(self) -> None:
        tex = MANUSCRIPT.read_text(encoding="utf-8")
        cited = {k.strip() for grp in re.findall(r"\\cite[a-z]*\{([^}]*)\}", tex) for k in grp.split(",")}
        self.assertEqual(sorted(cited - set(_entries(cbd.BIB_PATHS[1]))), [])


class TestMatcher(unittest.TestCase):
    def test_wrong_paper_detected(self) -> None:
        bib = {
            "doi": "10.3847/1538-4357/acf4fb",
            "title": "SALSA: Synthetic Absorption Line Surveyor Application",
            "first_author": "Boyd",
        }
        rec = {
            "title": "Standardized Luminosity of the Tip of the Red Giant Branch Utilizing Multiple Fields",
            "first_author": "Li",
        }
        self.assertEqual(len(cbd.entry_mismatches(bib, rec)), 2)

    def test_reworded_title_detected(self) -> None:
        bib = {
            "doi": "10.3847/x",
            "title": "FLIMFLAM DR1: ... from Eight Foreground-mapped Localized FRBs",
            "first_author": "Khrykin",
        }
        rec = {
            "title": "FLIMFLAM DR1: The First Constraints on the Cosmic Baryon Distribution from Eight Fast Radio Burst Sight Lines",
            "first_author": "Khrykin",
        }
        self.assertTrue(cbd.entry_mismatches(bib, rec))

    def test_latex_html_and_datacite_names_tolerated(self) -> None:
        bib = {
            "doi": "10.1051/x",
            "title": "{GalaPy}: A highly optimised C++/Python spectral modelling tool",
            "first_author": "{Ronconi}",
        }
        rec = {
            "title": "GalaPy: A highly optimised C<sub>++</sub>/Python spectral modelling tool",
            "first_author": "Ronconi",
        }
        self.assertEqual(cbd.entry_mismatches(bib, rec), [])
        self.assertTrue(cbd.surnames_match("Prochaska", "J. Xavier Prochaska"))
        self.assertFalse(cbd.surnames_match("Boyd", "Li"))

    def test_zenodo_release_title_matches_tool_name_only(self) -> None:
        self.assertTrue(
            cbd.titles_match(
                "rbcodes: Python spectroscopy tools", "rongmon/rbcodes: rbcodes v1.0.0", "10.5281/zenodo.6079263"
            )
        )
        self.assertFalse(
            cbd.titles_match("rbcodes: Python spectroscopy tools", "rongmon/rbcodes: rbcodes v1.0.0", "10.1093/mnras/x")
        )
        self.assertFalse(
            cbd.titles_match("pyigm: tools", "linetools/linetools: Third Minor Release", "10.5281/zenodo.1036773")
        )

    def test_unbraced_field_rejected(self) -> None:
        with self.assertRaises(ValueError):
            cbd.parse_bib('@article{X,\n  title = {T},\n  doi = "10.1/x"\n}\n')

    def test_first_surname_formats(self) -> None:
        self.assertEqual(cbd.first_surname("Boyd, Brendan and Silvia, Devin"), "Boyd")
        self.assertEqual(cbd.first_surname("Brendan Boyd and Devin Silvia"), "Boyd")
        self.assertEqual(cbd.first_surname("{Byrohl}, Chris"), "{Byrohl}")
        self.assertTrue(re.fullmatch(r"\w+", cbd.normalize("{Byrohl}")))


if __name__ == "__main__":
    unittest.main()
