#!/usr/bin/env python3
"""ISM picker families hosted in their own repos (TIGRESS, STARFORGE, SILCC, FIRE-2) and DREAMS in the CGM tab.

The expectations are written out here, per family and per object, so a picker entry, a catalog entry and a
registry record that drift together still fail.
"""
from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HF = "https://huggingface.co/datasets/tanmay-starslab/"

# registry id: suite, repo, simKey, licence, object count, objects with a finer L1 cube level, objects without a B field
FAMILIES = {
    "ism-tigress-r8": dict(suite="TIGRESS-R8", repo="ism-tigress-web-0", sim_key="tigress_r8", licence="CC-BY-4.0", n=6,
                           l1=set(), no_b=set()),
    "ism-starforge": dict(suite="STARFORGE", repo="ism-starforge-web-0", sim_key="starforge",
                          licence="LicenseRef-STARFORGE-data-terms", n=7, l1="all", no_b=set()),
    "ism-silcc": dict(suite="SILCC", repo="ism-silcc-web-0", sim_key="silcc", licence="LicenseRef-SILCC-data-terms", n=8,
                      l1={"silcc_b6_1pc_s6000"},
                      no_b={"silcc_s10_ks_rand_s0500", "silcc_fwsn_n1e3_s0700", "silcc_frwsn_n1e4_s0700"}),
    "ism-fire2": dict(suite="FIRE-2", repo="ism-fire2-web-0", sim_key="fire2", licence="CC-BY-4.0", n=7, l1="all",
                      no_b={"fire2_m12i_solar_circle", "fire2_m12i_centre", "fire2_m12f_solar_circle",
                            "fire2_m12m_solar_circle", "fire2_m11b_centre"}),
}
DREAMS = {
    "cgm-dreams-cdm-sb5": dict(suite="DREAMS-CDM_SB5", repo="dreams-cdm-sb5-optb-0", n=7),
    "cgm-dreams-wdm-sb4": dict(suite="DREAMS-WDM_SB4", repo="dreams-wdm-sb4-optb-0", n=5),
}
NO_CELLS = ("cell_bundles", "maps_hosted_cells", "sightlines_hosted_raycast", "viz_cubes_stars", "star_dm_particles", "native_pack")


def _portal_data(scale: str) -> dict:
    html = (ROOT / "portals" / scale / "index.html").read_text(encoding="utf-8")
    start = html.index("const DATA = ") + len("const DATA = ")
    return json.loads(html[start:html.index(";\n", start)])


class TestIsmFamiliesAndDreams(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.catalog = json.loads((ROOT / "ui/src/data/catalog_901.json").read_text(encoding="utf-8"))
        cls.registry = {r["id"]: r for r in json.loads((ROOT / "data/dataset_registry.json").read_text(encoding="utf-8"))["datasets"]}
        cls.picker = {e["id"]: e for e in json.loads((ROOT / "portals/ism/data/galaxies.json").read_text(encoding="utf-8"))["list"]}
        cls.useofdata = (ROOT / "USEOFDATA.md").read_text(encoding="utf-8")

    def test_ism_families_repo_licence_levels_and_fields(self) -> None:
        for rid, fam in FAMILIES.items():
            rec = self.registry[rid]
            self.assertEqual((rec["scale"], rec["suite"], rec["hf_repos"], rec["object_count"], rec["license"]),
                             ("ISM", fam["suite"], ["tanmay-starslab/" + fam["repo"]], fam["n"], fam["licence"]), rid)
            self.assertIn(rec["licence_key"], self.useofdata, f"{rid}: licence_key must be a USEOFDATA.md Section 7 entry")
            ids = [b["object_id"] for b in rec["bundles"]]
            self.assertEqual(len(ids), fam["n"], rid)
            cat = [o for o in self.catalog if o["scale"] == "ISM" and o["suite"] == fam["suite"]]
            self.assertEqual([o["rawId"] for o in cat], ids, rid)
            for oid, bundle, c in zip(ids, rec["bundles"], cat):
                e = self.picker[oid]
                base = f"{HF}{fam['repo']}/resolve/main/{oid}/"
                self.assertEqual((e["dataset_id"], e["sim"], e["simKey"], e["license"]), (rid, fam["suite"], fam["sim_key"], fam["licence"]), oid)
                self.assertEqual((e["base"], e["viz_base"]), (base, f"{HF}{fam['repo']}/resolve/main/{{id}}/viz/"), oid)
                self.assertEqual((e["gas_cgs1_url"], e["manifest_url"], e["viz_manifest_url"]),
                                 (base + "gas.cgs1", base + "manifest.json", base + "viz/manifest_v2.json"), oid)
                self.assertEqual((c["baseUrl"], c["vizUrl"], c["provenance"]["licence"]), (base, e["viz_base"], fam["licence"]), oid)
                for k in ("gas_cgs1_bytes", "gas_cgs1_sha256", "manifest_bytes", "manifest_sha256", "num_cells"):
                    self.assertEqual(e[k], bundle[k], (oid, k))
                self.assertRegex(e["viz_manifest_sha256"], r"^[0-9a-f]{64}$")
                has_l1 = fam["l1"] == "all" or oid in fam["l1"]
                self.assertEqual(e["viz_levels"], ["L0", "L1"] if has_l1 else ["L0"], oid)
                self.assertEqual("Bmag" in e["viz_fields"], oid not in fam["no_b"], oid)
                self.assertEqual(sorted(f for f in e["viz_fields"] if f != "Bmag"), ["T", "nH", "vx", "vy", "vz"], oid)
        # FIRE-2 exists at two scales: the ISM patches and the CGM halos are different records with different repos.
        self.assertEqual(self.registry["cgm-fire-2"]["suite"], "FIRE-2")
        self.assertEqual(sum(o["suite"] == "FIRE-2" for o in self.catalog if o["scale"] == "CGM"), 23)
        self.assertEqual(sum(o["suite"] == "FIRE-2" for o in self.catalog if o["scale"] == "ISM"), 7)

    def test_portal_credits_name_each_family_with_its_own_terms(self) -> None:
        html = (ROOT / "portals/ism/index.html").read_text(encoding="utf-8")
        section = re.search(r'<section id="lic-real-cells">.*?</section>', html, re.S).group(0)
        self.assertNotIn("(CC-BY-4.0)</h4>", section, "the heading must not put one licence on every family")
        for key, needle in (("tigress", "10.34770/ackh-7y71"), ("starforge", "states no licence"),
                            ("silcc", "states no licence"), ("fire2", "approval")):
            para = re.search(rf'<p id="lic-real-cells-{key}">.*?</p>', section, re.S)
            self.assertIsNotNone(para, key)
            self.assertIn(needle, para.group(0), key)
        self.assertNotIn("permission was granted", html)

    def test_dreams_is_a_cgm_suite_with_library_spectra_and_no_cells(self) -> None:
        portal = {e["id"]: e for e in _portal_data("cgm")["galaxies"]["list"]}
        for rid, d in DREAMS.items():
            rec = self.registry[rid]
            self.assertEqual((rec["scale"], rec["suite"], rec["hf_repos"], rec["object_count"], rec["licence_key"]),
                             ("CGM", d["suite"], ["tanmay-starslab/" + d["repo"]], d["n"], "DREAMS"), rid)
            caps = rec["capabilities"]
            self.assertEqual(caps["viz_cubes_gas"], "yes")
            for k in NO_CELLS:
                self.assertTrue(caps[k].startswith("no: "), (rid, k, caps[k]))
            self.assertIn("original snapshots were not kept", caps["cell_bundles"])
            self.assertNotIn("bundles", rec, "no cell bundle is claimed for DREAMS")
            cat = [o for o in self.catalog if o["suite"] == d["suite"]]
            self.assertEqual(len(cat), d["n"])
            for c in cat:
                e = portal[c["rawId"]]
                base = f"{HF}{d['repo']}/resolve/main/{c['rawId']}/"
                self.assertEqual((c["scale"], c["baseUrl"], c["nRays"], c.get("cellsUrl")), ("CGM", base, 672, None), c["id"])
                self.assertEqual((e["sim"], e["base"], e["n"], e["viz"], e["label"]), (d["suite"], base, 672, True, c["name"]), c["id"])
        self.assertRegex(self.useofdata, r"\*\*DREAMS\*\*[^\n]*No licence")
        for path in ("USEOFDATA.md", "docs/ADDING_A_DATASET.md", "docs/ISM_PUBLIC_SIMULATIONS.md"):
            text = (ROOT / path).read_text(encoding="utf-8")
            self.assertNotIn("DREAMS data stays private", text, path)
            self.assertNotIn("DREAMS (private, not covered)", text, path)
        # The DREAMS snapshots are not a public release: the credits must not thank DREAMS for making them public.
        cgm_html = (ROOT / "portals/cgm/index.html").read_text(encoding="utf-8")
        thanks = re.search(r"<p>We thank.*?</p>", cgm_html, re.S).group(0)
        self.assertNotIn("DREAMS", thanks.split("for making these simulations public")[0])
        self.assertIn("not a public release", thanks)
        # ... and the paragraph about the 197 other TNG50 galaxies is not marked "This galaxy" on a DREAMS galaxy.
        app_js = (ROOT / "portals/cgm/js/app.js").read_text(encoding="utf-8")
        self.assertIn('[MEL.lic2, sbi && sk !== "dreams"]', app_js)
        # ... and the hosted source note (it describes the TNG50 library: 53,248 rays, cubes within 400 kpc) is not printed for DREAMS.
        self.assertIn('const srcNote = sbi && sk !== "dreams";', app_js)
        self.assertNotIn('MEL.src.textContent = sbi ?', app_js)


if __name__ == "__main__":
    unittest.main()
