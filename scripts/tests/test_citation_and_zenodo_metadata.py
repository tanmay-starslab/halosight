#!/usr/bin/env python3
"""Unit tests for the citation file, Zenodo archival metadata and bibliographies."""

from __future__ import annotations

import ast
import datetime
import json
import math
import re
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
ZENODO_PATH = ROOT / ".zenodo.json"
CITATION_PATH = ROOT / "CITATION.cff"
CARGO_TOML_PATH = ROOT / "Cargo.toml"
BIB_PATHS = (ROOT / "paper" / "app_references.bib", ROOT / "paper" / "ac_astro3dgs" / "references.bib")
README_PATH = ROOT / "README.md"
API_MD_PATH = ROOT / "docs" / "API.md"
DOCS_SITE_PATH = ROOT / "docs-site" / "index.html"

VALID_ZENODO_RELATIONS = {
    "isCitedBy",
    "cites",
    "isSupplementTo",
    "isSupplementedBy",
    "isContinuedBy",
    "continues",
    "isDescribedBy",
    "describes",
    "hasMetadata",
    "isMetadataFor",
    "isNewVersionOf",
    "isPreviousVersionOf",
    "isPartOf",
    "hasPart",
    "isReferencedBy",
    "references",
    "isDocumentedBy",
    "documents",
    "isCompiledBy",
    "compiles",
    "isVariantFormOf",
    "isOriginalFormOf",
    "isIdenticalTo",
    "isAlternateIdentifier",
    "isReviewedBy",
    "reviews",
    "isDerivedFrom",
    "isSourceOf",
    "requires",
    "isRequiredBy",
    "isObsoletedBy",
    "obsoletes",
}


def _load_yaml_dict(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert isinstance(data, dict), f"{path.name} must parse to a YAML mapping"
    return data


def _split_bibtex_entries(bib_text: str) -> list[tuple[str, str, str]]:
    """Return list of (entry_type, key, raw_entry_text) for every BibTeX entry."""
    entries: list[tuple[str, str, str]] = []
    header_re = re.compile(r"@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,")
    matches = list(header_re.finditer(bib_text))
    for idx, match in enumerate(matches):
        entry_type = match.group(1).lower()
        key = match.group(2).strip()
        start = match.start()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(bib_text)
        raw = bib_text[start:end].strip()
        if entry_type in {"comment", "preamble", "string"}:
            continue
        entries.append((entry_type, key, raw))
    return entries


class TestCitationAndZenodoMetadata(unittest.TestCase):
    def test_zenodo_json_schema_and_hygiene(self) -> None:
        self.assertTrue(ZENODO_PATH.is_file(), "Missing .zenodo.json at repository root")
        raw = ZENODO_PATH.read_text(encoding="utf-8")
        self.assertNotIn("\u00b7", raw, ".zenodo.json must not contain middle dots")
        self.assertNotIn("\u2022", raw, ".zenodo.json must not contain bullet characters")

        data = json.loads(raw)
        self.assertIsInstance(data, dict)

        required_fields = (
            "title",
            "version",
            "upload_type",
            "access_right",
            "license",
            "creators",
            "description",
            "keywords",
            "related_identifiers",
        )
        for field in required_fields:
            self.assertIn(field, data, f".zenodo.json missing required field '{field}'")
            self.assertTrue(data[field], f".zenodo.json field '{field}' must be non-empty")

        self.assertEqual(data["upload_type"], "software")
        self.assertEqual(data["access_right"], "open")
        self.assertEqual(data["license"], "MIT")
        self.assertIsInstance(data["description"], str)
        self.assertGreaterEqual(len(data["description"]), 100)

        self.assertIsInstance(data["creators"], list)
        for creator in data["creators"]:
            self.assertIn("name", creator)
            self.assertIn(",", creator["name"], f"Zenodo creator name should be 'Family, Given': {creator['name']!r}")
            self.assertTrue(creator.get("affiliation"), "Each Zenodo creator must include an affiliation")

        self.assertIsInstance(data["keywords"], list)
        self.assertEqual(len(data["keywords"]), len(set(data["keywords"])), "Duplicate keywords in .zenodo.json")

        self.assertIsInstance(data["related_identifiers"], list)
        identifiers = []
        for rel in data["related_identifiers"]:
            self.assertIn("identifier", rel)
            self.assertIn("relation", rel)
            self.assertIn("resource_type", rel)
            self.assertIn(rel["relation"], VALID_ZENODO_RELATIONS)
            self.assertTrue(rel["identifier"].startswith("https://"))
            identifiers.append(rel["identifier"])
        self.assertIn("https://github.com/tanmay-starslab/halosight", identifiers)

    def test_zenodo_citation_cff_and_cargo_consistency(self) -> None:
        zenodo = json.loads(ZENODO_PATH.read_text(encoding="utf-8"))
        cff = _load_yaml_dict(CITATION_PATH)
        cff_authors = cff.get("authors")
        cff_keywords = cff.get("keywords")
        self.assertIsInstance(cff_authors, list)
        self.assertIsInstance(cff_keywords, list)
        self.assertEqual(len(cff_keywords), len(set(cff_keywords)), "Duplicate keywords in CITATION.cff")

        cargo_text = CARGO_TOML_PATH.read_text(encoding="utf-8")
        cargo_ver_m = re.search(r'^version\s*=\s*"([^"]+)"', cargo_text, re.MULTILINE)
        cargo_lic_m = re.search(r'^license\s*=\s*"([^"]+)"', cargo_text, re.MULTILINE)
        self.assertIsNotNone(cargo_ver_m)
        self.assertIsNotNone(cargo_lic_m)
        cargo_version = cargo_ver_m.group(1)
        cargo_license = cargo_lic_m.group(1)

        # Version & license parity across Cargo.toml, CITATION.cff, and .zenodo.json
        self.assertEqual(cff["cff-version"], "1.2.0")
        self.assertEqual(cff["type"], "software")
        self.assertEqual(cff["version"], cargo_version)
        self.assertEqual(zenodo["version"], cargo_version)
        self.assertEqual(cff["license"], cargo_license)
        self.assertEqual(zenodo["license"], cargo_license)
        self.assertEqual(zenodo["title"], cff["title"])

        # Authors parity between CITATION.cff and .zenodo.json
        self.assertTrue(cff_authors, "CITATION.cff must list at least one author")
        self.assertEqual(len(zenodo["creators"]), len(cff_authors))
        for z_creator, c_author in zip(zenodo["creators"], cff_authors):
            expected_name = f"{c_author['family-names']}, {c_author['given-names']}"
            self.assertEqual(z_creator["name"], expected_name)
            self.assertEqual(z_creator["affiliation"], c_author["affiliation"])

        # Keywords parity between CITATION.cff and .zenodo.json
        self.assertEqual(set(zenodo["keywords"]), set(cff_keywords))

        # cgs-core public module, cgs-server file/route, and cgs-cli subcommand counts
        core_lib = (ROOT / "crates" / "cgs-core" / "src" / "lib.rs").read_text(encoding="utf-8")
        pub_mod_count = len(re.findall(r"^pub mod\s+\w+;", core_lib, re.MULTILINE))
        server_rs_count = len(list((ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")))
        server_lib = (ROOT / "crates" / "cgs-server" / "src" / "lib.rs").read_text(encoding="utf-8")
        m_router = re.search(r"pub fn build_router_with_cors_origins.*?\n\}", server_lib, re.S)
        self.assertIsNotNone(m_router)
        tk_route_count = len(re.findall(r'\.route\(\s*"(/api/toolkits/[^"]+)"', m_router.group(0)))
        cli_rs = (ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
        cmd_m = re.search(r"enum Commands\s*\{(.*?)\n\}", cli_rs, re.S)
        self.assertIsNotNone(cmd_m)
        cli_count = len(re.findall(r"^\s*(?:#\[.*?\]\s*)*([A-Z][A-Za-z0-9]+)\s*(?:\{|\(|,)", cmd_m.group(1), re.M))

        cff_text = CITATION_PATH.read_text(encoding="utf-8")
        cff_norm = re.sub(r"\s+", " ", cff_text)
        self.assertIn(f"{pub_mod_count} public modules", zenodo["description"])
        self.assertIn(f"{cli_count}-subcommand headless CLI (cgs-cli)", zenodo["description"])
        self.assertIn(f"{pub_mod_count} public modules", cff_norm)
        self.assertIn(f"{server_rs_count}-file Tokio/Axum", cff_norm)
        self.assertIn(f"{tk_route_count} /api/toolkits/* dual-engine routes", cff_norm)
        self.assertIn(f"{cli_count}-subcommand headless CLI (cgs-cli)", cff_norm)

        # Raises unless the release date is an ISO date
        datetime.date.fromisoformat(str(cff["date-released"]))

    def test_bibliographies_are_well_formed(self) -> None:
        for path in BIB_PATHS:
            with self.subTest(bib=path.name):
                self._check_bibliography(path)

    def _check_bibliography(self, path: Path) -> None:
        bib_text = path.read_text(encoding="utf-8")

        # Global brace balance check
        depth = 0
        for idx, ch in enumerate(bib_text):
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                self.assertGreaterEqual(depth, 0, f"Unmatched closing brace in {path.name} near byte {idx}")
        self.assertEqual(depth, 0, f"Unbalanced braces in {path.name} (net depth {depth})")

        entries = _split_bibtex_entries(bib_text)
        self.assertGreater(len(entries), 0)

        seen_keys: set[str] = set()
        doi_re = re.compile(r"\bdoi\s*=\s*\{10\.\d{4,9}/[^}\s]+\}", re.IGNORECASE)
        eprint_re = re.compile(r"\beprint\s*=\s*\{(?:ascl:\d{4}\.\d{3,4}|\d{4}\.\d{4,5}(?:v\d+)?)\}", re.IGNORECASE)
        url_re = re.compile(r"\burl\s*=\s*\{https?://(?:(?:ui\.)?adsabs\.harvard\.edu/abs|github\.com)/[^}\s]+\}", re.IGNORECASE)

        for entry_type, key, raw in entries:
            self.assertNotIn(key, seen_keys, f"Duplicate BibTeX key: {key}")
            seen_keys.add(key)

            # Per-entry brace balance and mandatory fields
            self.assertEqual(raw.count("{"), raw.count("}"), f"Unbalanced braces in BibTeX entry '{key}'")
            self.assertTrue(raw.endswith("}"), f"BibTeX entry '{key}' does not terminate cleanly with '}}'")
            for req_field in ("author", "title", "year"):
                self.assertRegex(
                    raw,
                    rf"\b{req_field}\s*=\s*\{{",
                    f"BibTeX entry '{key}' ({entry_type}) missing required field '{req_field}'",
                )

            # Every BibTeX entry must carry something check_bib_dois.py can verify
            has_valid_ref = bool(doi_re.search(raw) or eprint_re.search(raw) or url_re.search(raw))
            self.assertTrue(
                has_valid_ref,
                f"BibTeX entry '{key}' must include a valid DOI, arXiv/ASCL eprint, or ADS or GitHub URL",
            )

    def test_published_counts_match_code(self) -> None:
        """Every MCP tool, SDK method, module, server, CLI, route and icon count matches the code."""
        mcp_src = (ROOT / "python" / "cgs_client" / "cgs_client" / "mcp.py").read_text(encoding="utf-8")
        mcp_count = len(set(re.findall(r'^\s{8}"name": "(halosight_[^"]+)"', mcp_src, re.MULTILINE)))

        client_src = (ROOT / "python" / "cgs_client" / "cgs_client" / "client.py").read_text(encoding="utf-8")
        client_cls = next(
            n for n in ast.parse(client_src).body if isinstance(n, ast.ClassDef) and n.name == "CgsClient"
        )
        sdk_count = sum(
            isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef)) and not f.name.startswith("_")
            for f in client_cls.body
        )

        settings_src = (ROOT / "ui" / "src" / "state" / "settingsStore.ts").read_text(encoding="utf-8")
        icon_m = re.search(r"ICON_STYLE_OPTIONS.*?=\s*\[(.*?)\];", settings_src, re.S)
        self.assertIsNotNone(icon_m)
        icon_count = len(re.findall(r"label:\s*'", icon_m.group(1)))

        core_lib = (ROOT / "crates" / "cgs-core" / "src" / "lib.rs").read_text(encoding="utf-8")
        pub_mod_count = len(re.findall(r"^pub mod\s+\w+;", core_lib, re.MULTILINE))
        server_rs_count = len(list((ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")))
        server_lib = (ROOT / "crates" / "cgs-server" / "src" / "lib.rs").read_text(encoding="utf-8")
        m_router = re.search(r"pub fn build_router_with_cors_origins.*?\n\}", server_lib, re.S)
        self.assertIsNotNone(m_router)
        tk_route_count = len(re.findall(r'\.route\(\s*"(/api/toolkits/[^"]+)"', m_router.group(0)))
        cli_rs = (ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
        cmd_m = re.search(r"enum Commands\s*\{(.*?)\n\}", cli_rs, re.S)
        self.assertIsNotNone(cmd_m)
        cli_count = len(re.findall(r"^\s*(?:#\[.*?\]\s*)*([A-Z][A-Za-z0-9]+)\s*(?:\{|\(|,)", cmd_m.group(1), re.M))

        claims = {
            r"(\d+)-tool (?:MCP|Model Context Protocol)": mcp_count,
            r"(\d+) (?:HaloSight )?MCP tools": mcp_count,
            r"(\d+)-method Python SDK": sdk_count,
            r"(\d+) public methods": sdk_count,
            r"(\d+)-Style live-switchable Icon System": icon_count,
            r"(\d+) public(?: scientific)? modules": pub_mod_count,
            r"(\d+)-file Tokio/Axum": server_rs_count,
            r"(\d+) (?:<code>|`)?/api/toolkits/(?:<slug>/)?\*(?:</code>|`)? (?:dual-engine |REST )?routes": tk_route_count,
            r"\*\*(\d+) HTTP routes\*\*\s+covering all": tk_route_count,
            r"(\d+)-subcommand headless CLI": cli_count,
            r"cgs-cli(?:\s*\(`cgs`\)\s*—|\))?\s*\(?(\d+) Subcommands": cli_count,
        }
        seen = set()
        for path in (README_PATH, API_MD_PATH, CITATION_PATH, ZENODO_PATH, DOCS_SITE_PATH):
            text = re.sub(r"\s+", " ", path.read_text(encoding="utf-8"))
            for pattern, expected in claims.items():
                for found in re.findall(pattern, text, re.IGNORECASE):
                    seen.add(pattern)
                    self.assertEqual(int(found), expected, f"{path.name}: '{pattern}' says {found}, code has {expected}")
        self.assertEqual(seen, set(claims), f"missing count patterns: {sorted(set(claims) - seen)}")

    def test_orders_of_magnitude_claims_match_ranges(self) -> None:
        """'N orders of magnitude' must equal round(log10(Y/X)) for the 'from X ... to Y' range it states."""
        unit_m = {"km": 1e3, "AU": 1.495978707e11, "pc": 3.0856775814913673e16, "Mpc": 3.0856775814913673e22}
        words = {"ten": 10, "twelve": 12, "sixteen": 16, "eighteen": 18, "twenty-one": 21}
        claim_re = re.compile(r"\b(\d+|" + "|".join(words) + r")[\s-]+orders?[\s-]+of[\s-]+magnitude", re.IGNORECASE)
        lo_re = re.compile(r"\bfrom\W+(\d+(?:\.\d+)?)\W*(km|AU)\b")
        hi_re = re.compile(r"(\d+(?:\.\d+)?)\W*Mpc\b")
        # Ranges the docs use: 10 km (neutron stars) and 1760 AU (median cell of the smallest hosted volume) to 303 Mpc.
        allowed = {round(math.log10(303 * unit_m["Mpc"] / (10 * unit_m["km"]))), round(math.log10(303 * unit_m["Mpc"] / (1760 * unit_m["AU"])))}
        self.assertEqual(allowed, {21, 11})
        docs = (CITATION_PATH, ZENODO_PATH, ROOT / "DEMO.md", ROOT / "docs" / "GUIDE.md")
        checked = 0
        for path in docs:
            text = re.sub(r"\s+", " ", path.read_text(encoding="utf-8"))
            for m in claim_re.finditer(text):
                raw = m.group(1).lower()
                n = int(raw) if raw.isdigit() else words[raw]
                self.assertIn(n, allowed, f"{path.name}: '{m.group(0)}' matches no stated size range")
                window = text[m.end() : m.end() + 700]
                lo = lo_re.search(window)
                hi = hi_re.search(window, lo.end()) if lo else None
                if lo and hi:
                    ratio = float(hi.group(1)) * unit_m["Mpc"] / (float(lo.group(1)) * unit_m[lo.group(2)])
                    self.assertEqual(n, round(math.log10(ratio)), f"{path.name}: '{m.group(0)}' vs {lo.group(0)} ... {hi.group(0)}")
                    checked += 1
        self.assertGreaterEqual(checked, 4, "expected the CFF, Zenodo, DEMO and GUIDE range claims")

    def test_readme_citation_names_paper_in_prep_and_matches_cff(self) -> None:
        readme = README_PATH.read_text(encoding="utf-8")
        m = re.search(r"## Citation\n\n(.*?)\n\n## ", readme, re.S)
        self.assertIsNotNone(m, "README must have a Citation section")
        section = m.group(1)
        self.assertIn("Singh et al. (in prep.)", section)
        self.assertNotRegex(section, r"(?i)\bdoi\b", "no DOI exists for the software or the paper")
        cff = CITATION_PATH.read_text(encoding="utf-8")
        cff_field = lambda key: re.search(rf'^[\s-]*{key}:\s*"([^"]+)"', cff, re.M).group(1)
        bib = dict(re.findall(r"^  (\w+)\s*= \{+(.*?)\}+,?$", section, re.M))
        self.assertEqual(
            bib,
            {
                "author": f"{cff_field('family-names')}, {cff_field('given-names')}",
                "title": cff_field("title"),
                "year": cff_field("date-released")[:4],
                "version": cff_field("version"),
                "url": f"{cff_field('repository-code')}/releases/tag/v{cff_field('version')}",
            },
        )

    def test_benchmark_summary_version_matches_release(self) -> None:
        cargo_text = CARGO_TOML_PATH.read_text(encoding="utf-8")
        cargo_ver_m = re.search(r'^version\s*=\s*"([^"]+)"', cargo_text, re.MULTILINE)
        self.assertIsNotNone(cargo_ver_m)
        cargo_version = cargo_ver_m.group(1)

        summary = json.loads((ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
        self.assertEqual(summary["software_version"], cargo_version)
        self.assertEqual(summary["citation_cff"]["version"], cargo_version)

    def test_withdrawn_joss_draft_has_no_pointers_left(self) -> None:
        """The draft was withdrawn before submission; release notes and this test may still name it."""
        for rel in ("paper/paper.md", "paper/paper.bib", ".github/workflows/joss-paper.yml"):
            self.assertFalse((ROOT / rel).exists(), f"{rel} is back")
        pointer = r"paper/paper\.(md|bib|pdf)|joss-paper|openjournals|JOSS in prep"
        history = ("CHANGELOG.md", "docs/releases", "docs/V0_8_0_RELEASE_NOTES.md", Path(__file__).relative_to(ROOT).as_posix())
        # shortcut: this comment is in a file PR #3310 changes; drop the exception when the comment is fixed.
        later = ("crates/cgs-cli/src/main.rs",)
        cmd = ["git", "grep", "-nIE", pointer, "--", ".", *(f":!{p}" for p in history + later)]
        found = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual((found.returncode, found.stdout), (1, ""), found.stderr)

    def test_bib_doi_workflow_hygiene_and_sha_pins(self) -> None:
        wf_path = ROOT / ".github" / "workflows" / "bib-dois.yml"
        wf = _load_yaml_dict(wf_path)
        triggers = wf.get(True) or wf.get("on")
        self.assertIsInstance(triggers, dict)

        for event_name in ("push", "pull_request"):
            paths = triggers[event_name].get("paths", [])
            self.assertIn(".github/workflows/bib-dois.yml", paths)
            self.assertIn("paper/**", paths)
            self.assertIn("scripts/check_bib_dois.py", paths)

        self.assertEqual(wf.get("permissions"), {"contents": "read"})
        concurrency = wf.get("concurrency")
        self.assertIsInstance(concurrency, dict)
        self.assertTrue(concurrency.get("group"))
        self.assertIs(concurrency.get("cancel-in-progress"), True)

        jobs = wf.get("jobs")
        self.assertIsInstance(jobs, dict)
        self.assertIn("bib-dois", jobs)

        sha_pin_re = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[0-9a-f]{40}$")
        for job_name, job in jobs.items():
            timeout = job.get("timeout-minutes")
            self.assertIsInstance(timeout, int, f"job '{job_name}' must set integer timeout-minutes")
            self.assertGreater(timeout, 0)
            for step in job.get("steps", []):
                uses = step.get("uses")
                if uses:
                    self.assertRegex(
                        uses,
                        sha_pin_re,
                        f"job '{job_name}' uses unpinned action reference {uses!r}; pin a 40-hex commit SHA",
                    )
                    if uses.startswith("actions/upload-artifact@"):
                        with_cfg = step.get("with", {})
                        if with_cfg.get("archive") is False:
                            self.assertNotIn(
                                "name",
                                with_cfg,
                                "upload-artifact ignores 'name' when 'archive: false' is set",
                            )

        bib_runs = " ".join(s.get("run", "") for s in jobs["bib-dois"]["steps"])
        self.assertIn("scripts/check_bib_dois.py", bib_runs)


if __name__ == "__main__":
    unittest.main()
