#!/usr/bin/env python3
"""Offline check that every paper DOI points at the work its BibTeX entry describes.

paper/bib_doi_manifest.json stores the title and first author that doi.org returned for
each DOI (written by scripts/check_bib_dois.py --write-manifest), so this runs without
network access.
"""

from __future__ import annotations

import io
import json
import re
import ssl
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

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

    def test_ascl_titles_match_handles_spacing_and_subtitles(self) -> None:
        self.assertTrue(
            cbd.titles_match(
                "{FIREstudio}: Visualization software for {FIRE} simulations",
                "FIRE Studio: Movie making utilities for the FIRE simulations",
                source="ascl",
            )
        )
        self.assertFalse(
            cbd.titles_match(
                "Completely Different Tool: Description",
                "FIRE Studio: Movie making utilities for the FIRE simulations",
                source="ascl",
            )
        )


class _FakeResponse:
    def __init__(self, body: bytes, status: int = 200, headers: dict[str, str] | None = None) -> None:
        self._body = body
        self.status = status
        self.headers = headers or {}

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None


class TestFetchAndCli(unittest.TestCase):
    def test_fetch_record_retries_429_and_transient_urlerror_timeout(self) -> None:
        payload = json.dumps({"title": ["Some Title"], "author": [{"literal": "Jane Doe"}]}).encode("utf-8")
        err_429 = urllib.error.HTTPError("https://doi.org/x", 429, "Too Many Requests", {"Retry-After": "1"}, None)
        side_effects = [
            err_429,
            urllib.error.URLError("temporary dns glitch"),
            TimeoutError("read timed out"),
            _FakeResponse(payload),
        ]
        with mock.patch("urllib.request.urlopen", side_effect=side_effects), mock.patch("time.sleep") as sleep_mock:
            rec = cbd.fetch_record("10.1234/example")
        self.assertEqual(rec, {"title": "Some Title", "first_author": "Jane Doe"})
        self.assertEqual([call.args[0] for call in sleep_mock.call_args_list], [1.0, 4.0, 8.0])

    def test_fetch_record_fails_immediately_on_404_and_after_max_timeouts(self) -> None:
        err_404 = urllib.error.HTTPError("https://doi.org/x", 404, "Not Found", {}, None)
        with mock.patch("urllib.request.urlopen", side_effect=err_404), mock.patch("time.sleep") as sleep_mock:
            with self.assertRaises(urllib.error.HTTPError):
                cbd.fetch_record("10.1234/missing")
        sleep_mock.assert_not_called()

        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")), mock.patch(
            "time.sleep"
        ) as sleep_mock:
            with self.assertRaises(TimeoutError):
                cbd.fetch_record("10.1234/slow")
        self.assertEqual(sleep_mock.call_count, 5)

    def test_verify_non_doi_entry_branches(self) -> None:
        arxiv_entry = {
            "key": "K2018",
            "doi": None,
            "title": "VoigtFit: A Python package for Voigt profile fitting",
            "first_author": "Krogager",
            "eprint": "1803.01187",
            "archive_prefix": "arXiv",
            "url": None,
        }
        csl = json.dumps(
            {"title": "VoigtFit: A Python package for Voigt profile fitting", "author": [{"family": "Krogager"}]}
        ).encode("utf-8")
        with mock.patch("urllib.request.urlopen", return_value=_FakeResponse(csl)):
            self.assertEqual(cbd.verify_non_doi_entry(arxiv_entry), [])

        ascl_entry = {
            "key": "Carswell2014",
            "doi": None,
            "title": "VPFIT: Voigt profile fitting program",
            "first_author": "Carswell",
            "eprint": "ascl:1408.015",
            "archive_prefix": None,
            "url": "https://ui.adsabs.harvard.edu/abs/2014ascl.soft08015C",
        }
        ascl_html = (
            b'<span class="title">VPFIT: Voigt profile fitting program</span>'
            b'<div class="credit"><a href="/x">Carswell, R. F.</a>; <a href="/y">Webb, J. K.</a></div>'
        )
        with mock.patch("urllib.request.urlopen", return_value=_FakeResponse(ascl_html)):
            self.assertEqual(cbd.verify_non_doi_entry(ascl_entry), [])

        ads_entry = {
            "key": "Beaumont2015",
            "doi": None,
            "title": "Hackable User Interfaces in Astronomy with Glue",
            "first_author": "Beaumont",
            "eprint": None,
            "archive_prefix": None,
            "url": "https://ui.adsabs.harvard.edu/abs/2015ASPC..495..101B",
        }
        asp_html = b"Paper: Hackable User Interfaces In Astronomy with Glue\nAuthors: Beaumont, C.; Goodman, A.\n"
        with mock.patch(
            "urllib.request.urlopen",
            side_effect=[
                _FakeResponse(b"", status=202, headers={"x-amzn-waf-action": "challenge"}),
                _FakeResponse(asp_html, status=200),
            ],
        ):
            self.assertEqual(cbd.verify_non_doi_entry(ads_entry), [])

        gh_entry = {
            "key": "NelsonTemet",
            "doi": None,
            "title": "temet: Cosmological hydrodynamical simulation analysis and visualization toolkit",
            "first_author": "Nelson",
            "eprint": None,
            "archive_prefix": None,
            "url": "https://github.com/dnelson/temet",
        }
        gh_html = b"<title>GitHub - dnelson/temet: temet simulation analysis framework</title>"
        with mock.patch("urllib.request.urlopen", return_value=_FakeResponse(gh_html)):
            self.assertEqual(cbd.verify_non_doi_entry(gh_entry), [])

        bare_entry = {"key": "Bare", "doi": None, "title": "X", "first_author": "Y", "eprint": None, "url": None}
        self.assertEqual(cbd.verify_non_doi_entry(bare_entry), ["missing doi, eprint, and url"])

    def test_main_write_manifest_and_failure_exit_codes(self) -> None:
        bib_content = (
            "@article{Valid2025,\n"
            "  author = {Doe, Jane},\n"
            "  title = {A Verified Paper},\n"
            "  year = {2025},\n"
            "  doi = {10.1234/ok}\n"
            "}\n"
            "@misc{Ascl2025,\n"
            "  author = {Smith, Alex},\n"
            "  title = {SkyTool: Analysis Package},\n"
            "  year = {2025},\n"
            "  eprint = {ascl:2501.001}\n"
            "}\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            bib_path = tmp_dir / "test.bib"
            manifest_path = tmp_dir / "manifest.json"
            bib_path.write_text(bib_content, encoding="utf-8")

            with (
                mock.patch.object(cbd, "BIB_PATHS", [bib_path]),
                mock.patch.object(cbd, "MANIFEST_PATH", manifest_path),
                mock.patch.object(
                    cbd, "fetch_record", return_value={"title": "A Verified Paper", "first_author": "Doe"}
                ),
                mock.patch.object(cbd, "verify_non_doi_entry", return_value=[]),
                mock.patch("sys.argv", ["check_bib_dois.py", "--write-manifest"]),
                mock.patch("sys.stdout", new_callable=io.StringIO),
            ):
                rc = cbd.main()
            self.assertEqual(rc, 0)
            written = json.loads(manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(written, {"10.1234/ok": {"title": "A Verified Paper", "first_author": "Doe"}})

            with (
                mock.patch.object(cbd, "BIB_PATHS", [bib_path]),
                mock.patch.object(
                    cbd, "fetch_record", return_value={"title": "Completely Different Title", "first_author": "Other"}
                ),
                mock.patch.object(cbd, "verify_non_doi_entry", return_value=["title mismatch"]),
                mock.patch("sys.argv", ["check_bib_dois.py"]),
                mock.patch("sys.stdout", new_callable=io.StringIO),
            ):
                rc_fail = cbd.main()
            self.assertEqual(rc_fail, 1)


class UnreachableTolerance(unittest.TestCase):
    """Network/TLS errors warn; mismatches and real outages still fail."""

    def _run(self, n, side_effect, record=None):
        bib = "".join(
            f"@article{{k{i},\n  author = {{Doe, J.}},\n  title = {{A Verified Paper}},\n  doi = {{10.1234/x{i}}}\n}}\n"
            for i in range(n)
        )
        with tempfile.TemporaryDirectory() as tmp:
            bib_path = Path(tmp) / "t.bib"
            bib_path.write_text(bib, encoding="utf-8")
            with (
                mock.patch.object(cbd, "BIB_PATHS", [bib_path]),
                mock.patch("sys.argv", ["check_bib_dois.py"]),
                mock.patch("sys.stdout", new_callable=io.StringIO) as out,
            ):
                if side_effect is None:  # use the real fetch_record (urlopen mocked by caller)
                    rc = cbd.main()
                else:
                    with mock.patch.object(cbd, "fetch_record", side_effect=side_effect):
                        rc = cbd.main()
        return rc, out.getvalue()

    OK = {"title": "A Verified Paper", "first_author": "Doe"}
    TLS = urllib.error.URLError(ssl.SSLCertVerificationError("CERTIFICATE_VERIFY_FAILED"))

    def test_few_unreachable_warn_only(self):
        rc, out = self._run(5, [self.TLS, self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 0)
        self.assertIn("[WARN]", out)

    def test_urlopen_tls_error_end_to_end(self):
        with (
            mock.patch.object(cbd.urllib.request, "urlopen", side_effect=self.TLS),
            mock.patch.object(cbd.time, "sleep"),
        ):
            rc, out = self._run(5, None)
        self.assertEqual(out.count("[WARN]"), 5)  # all unreachable -> outage rule trips
        self.assertEqual(rc, 1)

    def test_timeout_is_unreachable(self):
        rc, _ = self._run(5, [TimeoutError(), self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 0)

    def test_waf_405_is_unreachable_but_404_stays_a_failure(self):
        rc, _ = self._run(5, [urllib.error.HTTPError("https://ui.adsabs.harvard.edu/x", 405, "Not Allowed", {}, None), self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 0)
        rc, _ = self._run(5, [urllib.error.HTTPError("https://doi.org/x", 404, "Not Found", {}, None), self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 1)

    def test_too_many_unreachable_fails(self):
        rc, out = self._run(4, [self.TLS, self.TLS, self.OK, self.OK])
        self.assertEqual(rc, 1)
        self.assertIn("outage", out)

    def test_mismatch_still_fails(self):
        bad = {"title": "Completely Different Title", "first_author": "Other"}
        rc, out = self._run(5, [bad, self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 1)
        self.assertIn("[FAIL]", out)

    def test_http_404_still_fails(self):
        err = urllib.error.HTTPError("u", 404, "nf", {}, None)
        rc, _ = self._run(5, [err, self.OK, self.OK, self.OK, self.OK])
        self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()
