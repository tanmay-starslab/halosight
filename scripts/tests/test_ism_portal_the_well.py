#!/usr/bin/env python3
"""ISM picker: the ten real CC-BY-4.0 bundles of ism-the-well-web-0 open the picker; the six synthetic presets are retired.

The families hosted in their own repos (TIGRESS, STARFORGE, SILCC, FIRE-2) are checked in test_ism_portal_families.py."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import dataset_conformance as dc  # noqa: E402

RETIRED_PRESET_IDS = [
    "RTML_50pc",
    "CloudCrush_200pc",
    "GMC_STARFORGE_20pc",
    "Superbubble_500pc",
    "ShatteringMist_10pc",
    "ISM_1kpc",
]
EXPECTED_WELL_IDS = [
    "supernova_explosion_64_t29",
    "supernova_explosion_64_t58",
    "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
    "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
    "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
    "wibking_mhd570_solar_circle",
    "wibking_hydro1000_solar_circle",
    "cosmicgrain_cg10_z0",
    "bundle_dhandha_m57_s1000",
    "bundle_dhandha_s57_s1000",
]


def _extract_portal_data(html: str) -> dict:
    marker = "const DATA = "
    start = html.index(marker) + len(marker)
    end = html.index(";\n", start)
    return json.loads(html[start:end])


class TestIsmPortalTheWellWiring(unittest.TestCase):
    def setUp(self) -> None:
        self.galaxies_json = json.loads(
            (ROOT / "portals" / "ism" / "data" / "galaxies.json").read_text(encoding="utf-8")
        )
        self.portal_html = (ROOT / "portals" / "ism" / "index.html").read_text(encoding="utf-8")
        self.portal_data = _extract_portal_data(self.portal_html)
        self.registry = dc.load_registry()
        self.standalone_records = {
            r["id"]: r
            for r in self.registry["datasets"]
            if r["id"]
            in (
                "ism-the-well-supernova-64",
                "ism-the-well-turbulence-gravity-cooling",
                "ism-wibking-krumholz-2023-mw-mhd",
                "ism-wibking-krumholz-2023-mw-hydro",
                "ism-cosmicgrain-ii-cg10",
                "ism-dhandha-2024-arepo-m57",
                "ism-dhandha-2024-arepo-s57",
            )
        }
        self.card = (ROOT / "docs" / "dataset_cards" / "ism-the-well-web-0.md").read_text(
            encoding="utf-8"
        )

    def test_picker_lists_only_real_bundles_and_presets_are_retired(self) -> None:
        catalog = json.loads((ROOT / "ui" / "src" / "data" / "catalog_901.json").read_text(encoding="utf-8"))
        ism = {o["rawId"]: o for o in catalog if o["scale"] == "ISM"}
        n_well = len(EXPECTED_WELL_IDS)
        self.assertEqual(list(ism)[:n_well], EXPECTED_WELL_IDS)
        repo_of = {b["object_id"]: r["hf_repos"][0] for r in self.registry["datasets"] if r["scale"] == "ISM" for b in r["bundles"]}
        for src_name, gx in (("galaxies.json", self.galaxies_json), ("index.html", self.portal_data["galaxies"])):
            self.assertEqual(gx["default"], EXPECTED_WELL_IDS[0], src_name)
            self.assertEqual(
                gx["viz_base"],
                "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{id}/viz/",
                src_name,
            )
            self.assertEqual([e["id"] for e in gx["list"]], list(ism), src_name)
            self.assertEqual(gx["retired_presets"]["ids"], RETIRED_PRESET_IDS, src_name)
            self.assertIn("they were not simulation outputs", gx["retired_presets"]["note"])
            for entry in gx["list"]:
                self.assertTrue(entry["viz"], (src_name, entry["id"]))
                self.assertEqual(entry["n"], 0, "no precomputed sightline library is claimed")
                # no stellar or halo masses, star formation rates or Trident tags invented for a gas box
                for fake in ("Mstar", "M200c", "SFR", "central", "mw", "m31"):
                    self.assertNotIn(fake, entry, (src_name, entry["id"]))
                self.assertEqual(entry["src"], "cgs1")
                self.assertEqual(entry["base"], f"https://huggingface.co/datasets/{repo_of[entry['id']]}/resolve/main/{entry['id']}/")
                # only the ten bundles of ism-the-well-web-0 use the list-level viz_base; every other entry carries its own
                self.assertEqual("viz_base" in entry, repo_of[entry["id"]] != "tanmay-starslab/ism-the-well-web-0", entry["id"])
                # the app catalog says the same thing as the portal entry
                c = ism[entry["id"]]
                self.assertEqual(c["id"], "ism-" + entry["id"])
                self.assertEqual((c["name"], c["suite"], c["baseUrl"], c["vizUrl"]), (entry["label"], entry["sim"], entry["base"], entry.get("viz_base", gx["viz_base"])))
                self.assertEqual((c["boxSize"], c["unit"], c["cells"], c["nRays"]), (entry["box_size_pc"], "pc", entry["num_cells"], 0))
                self.assertEqual(c["r200c"], entry["R200c"])
                self.assertAlmostEqual(entry["R200c"] * 2000.0, entry["box_size_pc"], delta=1e-3 * entry["box_size_pc"])  # half box in kpc
                self.assertEqual(
                    c["provenance"],
                    {"family": entry["family"], "code": entry["code"], "physics": entry["physics"], "time": entry["time_label"],
                     "paper": entry["paper"], "licence": entry["license"]},
                )
                for k in ("family", "code", "physics", "time_label", "paper", "license"):
                    self.assertTrue(str(entry[k]).strip(), (entry["id"], k))
        # the bundled default pack is the real default object; no sightline library exists, so no catalogue is bundled
        self.assertFalse((ROOT / "portals" / "ism" / "data" / "catalog.json").exists(), "no sightline catalogue is bundled")
        self.assertIsNone(self.portal_data["catalog_url"])
        self.assertIsNone(self.portal_data["components_url"])
        self.assertEqual(self.portal_data["galaxy"]["subhalo_id"], EXPECTED_WELL_IDS[0])
        galaxy_json = json.loads((ROOT / "portals" / "ism" / "data" / "galaxy.json").read_text(encoding="utf-8"))
        for k, v in self.portal_data["galaxy"].items():
            self.assertEqual(galaxy_json[k], v, k)
        self.assertEqual(self.portal_data["spectra_source"]["source"], "hosted_cells")
        self.assertEqual(self.portal_data["n_static"], 0)
        self.assertEqual(self.portal_data["viz"]["dataset"], "tanmay-starslab/ism-the-well-web-0")
        import hashlib
        man = (ROOT / "portals" / "ism" / "data" / "viz" / "manifest_v2.json").read_bytes()
        self.assertEqual(hashlib.sha256(man).hexdigest(), self.galaxies_json["list"][0]["viz_manifest_sha256"])
        # nothing in the portal or the app catalog points at the retired dataset any more
        for path in ("portals/ism/js/app.js", "portals/ism/js/galaxies.js", "ui/src/data/catalog_901.json"):
            text = (ROOT / path).read_text(encoding="utf-8")
            self.assertNotIn("ism-atlas-3d", text, path)
            for rid in RETIRED_PRESET_IDS:
                self.assertNotIn(rid, text, path)
        # the slow-device 3D note shows no still: img/og/explorer.jpg pictures the retired RTML preset
        self.assertNotIn("explorer.jpg", (ROOT / "portals" / "ism" / "js" / "app.js").read_text(encoding="utf-8"))

    def test_real_cell_bundles_metadata_and_urls_match_registry(self) -> None:
        rcb_json = self.galaxies_json["real_cell_bundles"]
        rcb_html = self.portal_data["galaxies"]["real_cell_bundles"]
        self.assertEqual(rcb_json, rcb_html)
        self.assertNotIn("list", rcb_json, "the bundles live in galaxies.list now")
        bundle_list = self.galaxies_json["list"][: len(EXPECTED_WELL_IDS)]
        # A size or checksum pinned in both the registry and the picker must be the same value.
        by_id = {b["id"]: b for b in bundle_list}
        for rec in self.standalone_records.values():
            for rb in rec["bundles"]:
                for key in (k for k in rb if k.endswith(("_sha256", "_bytes")) and k in by_id[rb["object_id"]]):
                    self.assertEqual(rb[key], by_id[rb["object_id"]][key], f"{rb['object_id']} {key}")

        self.assertEqual(rcb_json["dataset_id"], "ism-the-well-web-0")
        self.assertEqual(
            rcb_json["dataset_ids"],
            [
                "ism-the-well-supernova-64",
                "ism-the-well-turbulence-gravity-cooling",
                "ism-wibking-krumholz-2023-mw-mhd",
                "ism-wibking-krumholz-2023-mw-hydro",
                "ism-cosmicgrain-ii-cg10",
                "ism-dhandha-2024-arepo-m57",
                "ism-dhandha-2024-arepo-s57",
            ],
        )
        self.assertEqual(rcb_json["hf_repo"], "tanmay-starslab/ism-the-well-web-0")
        self.assertEqual(
            rcb_json["repo_url"],
            "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0",
        )
        self.assertEqual(
            rcb_json["upstream_hf_repos"],
            ["polymathic-ai/supernova_explosion_64", "polymathic-ai/turbulence_gravity_cooling"],
        )
        self.assertEqual(
            rcb_json["upstream_zenodo_records"],
            ["10.5281/zenodo.4744917", "10.5281/zenodo.24602201", "10.5281/zenodo.8176097"],
        )
        self.assertEqual(
            rcb_json["viz_cubes_base"],
            "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{id}/viz/",
        )
        self.assertEqual(rcb_json["license"], "CC-BY-4.0")
        self.assertIn("No precomputed sightline library exists", rcb_json["provenance_note"])

        bundles_by_id = {b["id"]: b for b in bundle_list}
        self.assertEqual(list(bundles_by_id), EXPECTED_WELL_IDS)

        reg_by_id = {
            b["object_id"]: (rec, b)
            for rec in self.standalone_records.values()
            for b in rec["bundles"]
        }
        self.assertEqual(set(bundles_by_id), set(reg_by_id))

        for oid, b in bundles_by_id.items():
            rec, rb = reg_by_id[oid]
            expected_dir = rcb_json["cells_base"].replace("{id}", oid)
            obj = dc.standalone_object(rec, rb)
            self.assertEqual(expected_dir, obj.cells.base)
            self.assertEqual(b["dataset_id"], rec["id"])
            if "upstream_hf_repo" in rb:
                self.assertEqual(b["upstream_hf_repo"], rb["upstream_hf_repo"])
            else:
                self.assertEqual(b["upstream_zenodo_record"], rb["upstream_zenodo_record"])
                self.assertEqual(b["upstream_doi"], rb["upstream_doi"])
            self.assertEqual(b["gas_cgs1_url"], f"{expected_dir}gas.cgs1")
            self.assertEqual(b["manifest_url"], f"{expected_dir}manifest.json")
            self.assertEqual(b["gas_cgs1_bytes"], rb["gas_cgs1_bytes"])
            self.assertEqual(b["gas_cgs1_sha256"], rb["gas_cgs1_sha256"])
            self.assertEqual(b["manifest_bytes"], rb["manifest_bytes"])
            self.assertEqual(b["manifest_sha256"], rb["manifest_sha256"])
            self.assertEqual(b["num_cells"], rb["num_cells"])
            if "grid_shape" in rb:
                self.assertEqual(b["grid_shape"], rb["grid_shape"])
                self.assertEqual(b["hsml_kpc"], rb["hsml_kpc"])
            else:
                self.assertIsNone(b["grid_shape"])
                self.assertEqual(b["hsml_kpc_median"], rb["hsml_kpc_median"])
                self.assertEqual(b["flags"], rb["flags"])
                self.assertEqual(b["code_id"], rb["code_id"])
                if oid == "cosmicgrain_cg10_z0":
                    self.assertEqual(b["geometry"], "native_gadget4_sph_cells")
                    self.assertEqual(b["flags"], 3654)
                    self.assertEqual(b["code_id"], 1)
                elif oid in ("bundle_dhandha_m57_s1000", "bundle_dhandha_s57_s1000"):
                    self.assertEqual(b["geometry"], "native_arepo_voronoi_cells")
                    self.assertEqual(b["flags"], 3074)
                    self.assertEqual(b["code_id"], 11)
                else:
                    self.assertEqual(b["geometry"], "native_gizmo_mfm_cells")
                    self.assertEqual(b["code_id"], 2)
                    self.assertEqual(b["flags"], 3075 if "mhd" in oid else 3074)
            self.assertEqual(b["license"], "CC-BY-4.0")
            self.assertTrue(b["viz"])
            expected_viz_dir = rcb_json["viz_cubes_base"].replace("{id}", oid)
            self.assertEqual(b["viz_manifest_url"], f"{expected_viz_dir}manifest_v2.json")
            self.assertRegex(b["viz_manifest_sha256"], r"^[0-9a-f]{64}$")
            self.assertIn(b["viz_resolution"], (64, 128))
            expected_levels = (
                ["L0", "L1"]
                if oid
                in (
                    "wibking_mhd570_solar_circle",
                    "wibking_hydro1000_solar_circle",
                    "bundle_dhandha_m57_s1000",
                    "bundle_dhandha_s57_s1000",
                )
                else ["L0"]
            )
            self.assertEqual(b["viz_levels"], expected_levels)
            expected_fields = ["nH", "T", "vx", "vy", "vz", "Bmag"] if oid == "wibking_mhd570_solar_circle" else ["nH", "T", "vx", "vy", "vz"]
            self.assertEqual(b["viz_fields"], expected_fields)

    def test_cc_by_4_attribution_and_honest_caveats_present(self) -> None:
        rcb = self.galaxies_json["real_cell_bundles"]
        attr_text = "\n".join(rcb["attribution"])
        self.assertIn("Hirashima", attr_text)
        self.assertIn("10.1093/mnras/stad2864", attr_text)
        self.assertIn("arXiv:2302.00026", attr_text)
        self.assertIn("arXiv:2311.08460", attr_text)
        self.assertIn("Ohana", attr_text)
        self.assertIn("arXiv:2412.00568", attr_text)
        self.assertIn("10.52202/079017-1430", attr_text)
        self.assertIn("Wibking", attr_text)
        self.assertIn("Krumholz", attr_text)
        self.assertIn("10.1093/mnras/stac2648", attr_text)
        self.assertIn("arXiv:2105.04136", attr_text)
        self.assertIn("10.5281/zenodo.4744917", attr_text)
        self.assertIn("Huscher", attr_text)
        self.assertIn("Saydjari", attr_text)
        self.assertIn("Finlator", attr_text)
        self.assertIn("10.5281/zenodo.24602201", attr_text)
        self.assertIn("10.5281/zenodo.24602200", attr_text)
        self.assertIn("10.5281/zenodo.24600005", attr_text)
        self.assertIn("Dhandha", attr_text)
        self.assertIn("Faes", attr_text)
        self.assertIn("Smith", attr_text)
        self.assertIn("10.1093/mnras/stae862", attr_text)
        self.assertIn("arXiv:2307.12428", attr_text)
        self.assertIn("10.5281/zenodo.8176097", attr_text)
        self.assertIn("10.5281/zenodo.7946648", attr_text)

        caveats_text = "\n".join(rcb["caveats"])
        for needle in (
            "hsml=dx",
            "64^3",
            "solar_scaled_Z",
            "X_H=0.76",
            "cloudy_table",
            "217,865",
            "148,913",
            "Grackle",
            "flags=3075",
            "flags=3074",
            "ElectronAbundance=1.0",
            "NeutralHydrogenAbundance=GrackleHI",
            "Z_SOLAR_WIERSMA09",
            "2,660",
            "flags=3654",
            "SH03 eEOS",
            "tracked_element_fractions",
            "PartType6",
            "43,258",
            "278,717",
            "316,090",
            "SGChem",
            "code_id=11",
            "516",
            "952",
            "0.3785",
        ):
            self.assertIn(needle, caveats_text)

        # Credits modal in portals/ism/index.html must also carry CC-BY-4.0 attribution and caveats.
        m = re.search(r'<section id="lic-real-cells">.*?</section>', self.portal_html, re.S)
        self.assertIsNotNone(m, "missing #lic-real-cells in portals/ism/index.html")
        lic_p = m.group(0)
        self.assertIn('<p id="lic-real-cells-the-well">', lic_p)
        self.assertIn('<p id="lic-real-cells-wibking">', lic_p)
        self.assertIn('<p id="lic-real-cells-cosmicgrain">', lic_p)
        self.assertIn('<p id="lic-real-cells-dhandha">', lic_p)
        for needle in (
            "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0",
            "CC-BY-4.0",
            "supernova_explosion_64_t29",
            "supernova_explosion_64_t58",
            "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
            "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
            "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
            "wibking_mhd570_solar_circle",
            "wibking_hydro1000_solar_circle",
            "cosmicgrain_cg10_z0",
            "bundle_dhandha_m57_s1000",
            "bundle_dhandha_s57_s1000",
            "10.5281/zenodo.4744917",
            "10.1093/mnras/stac2648",
            "arXiv:2105.04136",
            "10.5281/zenodo.24602201",
            "10.5281/zenodo.24602200",
            "10.5281/zenodo.24600005",
            "10.5281/zenodo.8176097",
            "10.5281/zenodo.7946648",
            "10.1093/mnras/stae862",
            "arXiv:2307.12428",
            "polymathic-ai/turbulence_gravity_cooling",
            "Hirashima",
            "Ohana",
            "Wibking",
            "Krumholz",
            "Huscher",
            "Saydjari",
            "Finlator",
            "Dhandha",
            "Faes",
            "Smith",
            "flags=3075",
            "flags=3074",
            "flags=3654",
            "code_id=11",
            "SGChem",
            "Grackle",
            "PartType6",
            "SH03 eEOS",
            "tracked_element_fractions",
            "hsml = dx",
            "64³",
            "solar_scaled_Z",
        ):
            self.assertIn(needle, lic_p)

        # Dataset card keeps CC-BY-4.0 attribution and caveats consistent.
        for needle in (
            "cc-by-4.0",
            "hsml = dx",
            "64^3",
            "solar_scaled_Z",
            "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
            "ad40da9ae79741a950f0b59599015cf009284cebaafa9a64211d9e45c576d2a8",
            "67b3f96ecb79c020b7f524663a816ee4023d0673b3f8d34ef02d079485b48e92",
            "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
            "a740ebbea4399250f1282e482836134390b0718d5c6c6cb307fcb7e67f9f16f6",
            "654cde942ce6545a3382320443263792ea5e30b28e0e98b9b10a4886f1c0b1eb",
            "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
            "c4171260765ff0d4a0c2d5fa2ca6561ac1cc21541b7c4baa7d1227f0a50a0268",
            "049940a254d1b8a33b00897aaa56fbd4f7ce1f88f8f4ba6ca4353dcd7c8835b9",
            "wibking_mhd570_solar_circle",
            "74edd0702394ce782e944b7c7ad7e22545caba1e9bdec7d9317a617f43109e4d",
            "9c0a810ce3dd5acb1f6ea8bf9a3e215b3d1c47e103c5e9024b924e0b9950cda3",
            "wibking_hydro1000_solar_circle",
            "b06d62124ce9b46c2d4f1e569b93a7a7d3c8f0621fcab33bb44a41bfb4b31333",
            "841ee8c421a2b00a33bba19d709a67d3820aec2b8101cc3936b68385f3ce4e6d",
            "cosmicgrain_cg10_z0",
            "ca5b62fd4bcf5d28417876009c72c694916b21c51387e301f18bc449bd17fc3f",
            "88b0678ac1e902d690860ce86537a8d3e176e68f745a03cbda0cd452c79100bf",
            "bundle_dhandha_m57_s1000",
            "42a7e3d0a8530de12d45d1563246dcab20a8396dea902b2f638269e7abc498fd",
            "30dfcf297588fbeeac1541d5fd3c980e9943e84fc3791c7b9949b99ed109cb73",
            "bundle_dhandha_s57_s1000",
            "ab42595bafc6bada77017ef76a8346fc4f0dc1eea67b2313ac30c588a27ac7b5",
            "7df32ce38be9ef47e45e9bd2e4e4e57c79154f3305c1b5d42a1e753a2789b857",
            "c13100f17f318d258ab266a2a652a3572d243c90b6e0fb2833c2c5be4ff523f8",
            "10.5281/zenodo.4744917",
            "10.1093/mnras/stac2648",
            "arXiv:2105.04136",
            "10.5281/zenodo.24602201",
            "10.5281/zenodo.24602200",
            "10.5281/zenodo.24600005",
            "10.5281/zenodo.8176097",
            "10.5281/zenodo.7946648",
            "10.1093/mnras/stae862",
            "arXiv:2307.12428",
            "flags=3075",
            "flags=3074",
            "flags=3654",
            "code_id=11",
            "SGChem",
            "Grackle",
            "PartType6",
            "tracked_element_fractions",
        ):
            self.assertIn(needle, self.card)

    def test_galaxies_js_galaxy_index_loads_cleanly(self) -> None:
        node = shutil.which("node")
        if not node:
            self.skipTest("node not found")
        script = (
            "import { galaxyIndex } from './portals/ism/js/galaxies.js';"
            "import fs from 'node:fs';"
            "const g = JSON.parse(fs.readFileSync('./portals/ism/data/galaxies.json', 'utf8'));"
            "const ix = galaxyIndex({ galaxies: g });"
            "if (!ix || ix.default !== 'supernova_explosion_64_t29' || ix.list.length !== 38) process.exit(1);"
            # every listed id (up to 48 characters) is accepted, and every entry names its own simulation
            "if (ix.list.some(e => !e.sim || !e.simKey || e.simKey === 'tng50')) process.exit(2);"
            "import { packFor, resolveGalaxy, unlistedGalaxy } from './portals/ism/js/galaxies.js';"
            "const p = packFor(ix, 'wibking_mhd570_solar_circle', {});"
            "if (p.catalog_url !== null || !p.viz.manifest_url.endsWith('/wibking_mhd570_solar_circle/viz/manifest_v2.json')) process.exit(3);"
            # an old preset link falls back to the default and is reported as unlisted (the page then shows the retired note)
            "if (resolveGalaxy(ix, '#g=RTML_50pc', '') !== ix.default || unlistedGalaxy(ix, '#g=RTML_50pc', '') !== 'RTML_50pc') process.exit(4);"
        )
        res = subprocess.run(
            [node, "--input-type=module", "-e", script],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)


if __name__ == "__main__":
    unittest.main()
