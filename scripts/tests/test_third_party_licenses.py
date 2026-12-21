#!/usr/bin/env python3
"""Offline verification test for THIRD_PARTY_LICENSES.md and bundled license/data files."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
THIRD_PARTY_MD = ROOT / "THIRD_PARTY_LICENSES.md"
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)\s]+)\)")


def _extract_relative_links(markdown_text: str) -> list[str]:
    links: list[str] = []
    for target in MD_LINK_RE.findall(markdown_text):
        if target.startswith(("http://", "https://", "mailto:", "#")):
            continue
        clean = target.split("#", 1)[0]
        if clean:
            links.append(clean)
    return links


class TestThirdPartyLicenses(unittest.TestCase):
    def test_root_license_and_useofdata_exist_and_linked(self) -> None:
        self.assertTrue(THIRD_PARTY_MD.is_file(), "Missing root THIRD_PARTY_LICENSES.md")
        text = THIRD_PARTY_MD.read_text(encoding="utf-8")
        links = set(_extract_relative_links(text))

        for required in ("LICENSE", "USEOFDATA.md"):
            path = ROOT / required
            self.assertTrue(path.is_file(), f"Missing required root file: {required}")
            self.assertGreater(path.stat().st_size, 0, f"Empty root file: {required}")
            self.assertIn(
                required,
                links,
                f"{required} is not referenced via relative markdown link in THIRD_PARTY_LICENSES.md",
            )

    def test_every_vendor_license_and_music_license_exists_and_linked(self) -> None:
        text = THIRD_PARTY_MD.read_text(encoding="utf-8")
        links = set(_extract_relative_links(text))

        vendor_licenses = sorted(
            p.relative_to(ROOT).as_posix()
            for p in (ROOT / "portals").rglob("vendor/*/LICENSE*")
            if p.is_file()
        )
        self.assertGreater(len(vendor_licenses), 0, "Expected at least one portals/**/vendor/*/LICENSE* file")

        music_licenses = sorted(
            p.relative_to(ROOT).as_posix()
            for p in ROOT.rglob("MUSIC_LICENSE.txt")
            if p.is_file()
        )
        self.assertGreater(len(music_licenses), 0, "Expected at least one MUSIC_LICENSE.txt file")

        ofl_files = sorted(
            p.relative_to(ROOT).as_posix()
            for p in (ROOT / "portals").rglob("OFL.txt")
            if p.is_file()
        )
        self.assertGreater(len(ofl_files), 0, "Expected at least one portals/**/OFL.txt file")

        for rel_path in [*vendor_licenses, *music_licenses, *ofl_files]:
            full_path = ROOT / rel_path
            self.assertTrue(full_path.is_file(), f"Missing bundled license file: {rel_path}")
            self.assertGreater(full_path.stat().st_size, 0, f"Empty bundled license file: {rel_path}")
            self.assertIn(
                rel_path,
                links,
                f"Bundled license file '{rel_path}' must be linked in THIRD_PARTY_LICENSES.md",
            )

    def test_all_relative_links_in_third_party_licenses_resolve(self) -> None:
        text = THIRD_PARTY_MD.read_text(encoding="utf-8")
        links = _extract_relative_links(text)
        self.assertGreater(len(links), 0, "Expected relative links in THIRD_PARTY_LICENSES.md")

        missing = [
            target
            for target in links
            if not (ROOT / target).exists()
        ]
        self.assertEqual(missing, [], f"Broken relative links in THIRD_PARTY_LICENSES.md: {missing}")

    def test_attribution_pointers_and_no_google_fonts_cdn_in_csp(self) -> None:
        text = THIRD_PARTY_MD.read_text(encoding="utf-8")
        links = set(_extract_relative_links(text))

        for pointer in (
            "Cargo.lock",
            "src-tauri/Cargo.lock",
            "ui/package-lock.json",
            "python/cgs_client/pyproject.toml",
            "toolkits/envs/uv-pins.txt",
            "crates/cgs-core/data/cloudy_ions_16.bin",
            "crates/cgs-core/data/cloudy_ions_16_c23_fg20.bin",
            "crates/cgs-core/data/cloudy_emissivity_z0.bin",
            "crates/cgs-core/data/cos_lsf/README.md",
        ):
            self.assertTrue((ROOT / pointer).is_file(), f"Missing referenced file: {pointer}")
            self.assertIn(pointer, links, f"Missing link to {pointer} in THIRD_PARTY_LICENSES.md")

        for uv_lock in sorted((ROOT / "toolkits" / "envs").glob("*/uv.lock")):
            rel_uv_lock = uv_lock.relative_to(ROOT).as_posix()
            self.assertIn(rel_uv_lock, links, f"Missing link to {rel_uv_lock} in THIRD_PARTY_LICENSES.md")

        for csp_file in ("ui/index.html", "src-tauri/tauri.conf.json"):
            content = (ROOT / csp_file).read_text(encoding="utf-8")
            self.assertNotIn("fonts.googleapis.com", content)
            self.assertNotIn("fonts.gstatic.com", content)


if __name__ == "__main__":
    unittest.main()
