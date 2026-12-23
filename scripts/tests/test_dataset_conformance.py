#!/usr/bin/env python3
"""Mutation tests for scripts/dataset_conformance.py: every kind of loss must be caught, and the real registry must be clean."""
from __future__ import annotations

import copy
import gzip
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import dataset_conformance as dc  # noqa: E402

TINY = dc.FIXTURES / "tiny"
REG = dc.load_registry()
CAPS = REG["fixtures"][0]["capabilities"]


class Staged(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="conf-test-"))
        self.d = self.tmp / "tiny"
        shutil.copytree(TINY, self.d)
        self.man_path = self.d / "viz" / "manifest_v2.json"
        self.man = json.loads(self.man_path.read_text())

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_obj(self, caps=CAPS):
        return dc.run_object(dc.fixture_obj(self.d), caps, {})

    def save(self):
        self.man_path.write_text(json.dumps(self.man))


class TestMutations(Staged):
    def test_clean_fixture_passes_everything_declared_yes(self):
        res = self.run_obj()
        bad = {c: r for c, r in res.items() if r[0] == "FAIL"}
        self.assertEqual(bad, {})
        for c in ("manifest", "viz_cubes_gas", "viz_cubes_stars", "star_gzip_fallback", "dust_alpha", "cell_bundles", "bricked"):
            self.assertEqual(res[c][0], "PASS", (c, res[c]))

    def test_gas_only_object_declares_no_star_fallback_without_a_warning(self):
        # Real ISM bundles: gas cubes only, stars.levels [] and no star cube. "n/a" must stay DECL, not a stale-registry WARN.
        self.man["stars"]["levels"], self.man["stars"]["cubes"] = [], {}
        self.man["levels"] = {k: v for k, v in self.man["levels"].items() if not k.startswith("S")}
        self.save()
        caps = dict(CAPS, viz_cubes_stars="no: gas-only", star_gzip_fallback="n/a: no star cubes", dust_alpha="n/a: no star cubes")
        res = self.run_obj(caps)
        self.assertEqual(res["manifest"][0], "PASS", res["manifest"])
        self.assertEqual(res["viz_cubes_gas"][0], "PASS", res["viz_cubes_gas"])
        self.assertEqual(res["star_gzip_fallback"][0], "DECL", res["star_gzip_fallback"])

    def test_broken_manifest_fails(self):
        del self.man["galaxy"]
        self.save()
        self.assertEqual(self.run_obj()["manifest"][0], "FAIL")

    def test_unreadable_manifest_fails(self):
        self.man_path.write_text("{")
        with self.assertRaises(ValueError):
            self.run_obj()

    def test_missing_manifest_fails_every_yes(self):
        self.man_path.unlink()
        res = self.run_obj()
        self.assertEqual(res["manifest"][0], "FAIL")
        self.assertEqual(res["star_gzip_fallback"][0], "FAIL")

    def test_dropped_gzip_fails(self):
        (self.d / "viz" / self.man["stars"]["cubes"]["S0"]["gz"]["path"]).unlink()
        self.assertEqual(self.run_obj()["star_gzip_fallback"][0], "FAIL")

    def test_gzip_with_wrong_bytes_fails_the_sha256_check(self):
        p = self.d / "viz" / self.man["stars"]["cubes"]["S0"]["gz"]["path"]
        raw = bytearray(gzip.decompress(p.read_bytes()))
        raw[0] ^= 1
        p.write_bytes(gzip.compress(bytes(raw), 9, mtime=0))
        r = self.run_obj()["star_gzip_fallback"]
        self.assertEqual(r[0], "FAIL")
        self.assertIn("raw_sha256", r[1])

    def test_flipped_raw_sha256_fails(self):
        c = self.man["stars"]["cubes"]["S0"]
        c["raw_sha256"] = ("0" if c["raw_sha256"][0] != "0" else "1") + c["raw_sha256"][1:]
        self.save()
        res = self.run_obj()
        self.assertEqual(res["manifest"][0], "FAIL")      # the viewer validator ties the file names to the hash
        self.assertEqual(res["star_gzip_fallback"][0], "FAIL")

    def test_flipped_webp_content_fails_the_exact_decode(self):
        p = self.d / "viz" / self.man["stars"]["cubes"]["S0"]["webp"]["paths"][0]
        from PIL import Image
        import numpy as np
        a = np.array(Image.open(p).convert("RGBA"))
        a[0, 0, 0] ^= 1
        Image.fromarray(a, "RGBA").save(p, lossless=True, exact=True)
        self.assertEqual(self.run_obj()["viz_cubes_stars"][0], "FAIL")

    def test_missing_webp_part_fails(self):
        (self.d / "viz" / self.man["stars"]["cubes"]["S0"]["webp"]["paths"][1]).unlink()
        self.assertEqual(self.run_obj()["viz_cubes_stars"][0], "FAIL")

    def test_no_dust_alpha_fails(self):
        import numpy as np
        c = self.man["stars"]["cubes"]["S0"]
        p = self.d / "viz" / c["gz"]["path"]
        raw = np.frombuffer(gzip.decompress(p.read_bytes()), np.uint8).copy()
        raw[3::4] = 255
        import hashlib
        c["raw_sha256"] = hashlib.sha256(raw.tobytes()).hexdigest()   # the validator is not what this test is about
        p.write_bytes(gzip.compress(raw.tobytes(), 9, mtime=0))
        self.save()
        self.assertEqual(self.run_obj()["dust_alpha"][0], "FAIL")

    def test_bundle_that_differs_from_its_record_fails(self):
        (self.d / "cells" / "gas.cgs1").write_bytes(b"x" * 4096)
        self.assertEqual(self.run_obj()["cell_bundles"][0], "FAIL")

    def test_missing_bundle_fails(self):
        (self.d / "cells" / "gas.cgs1").unlink()
        self.assertEqual(self.run_obj()["cell_bundles"][0], "FAIL")

    def test_missing_brick_index_fails(self):
        (self.d / "cells" / "gas.cgsb-idx").unlink()
        self.assertEqual(self.run_obj()["bricked"][0], "FAIL")

    def test_declared_absent_gzip_is_not_a_failure_but_a_present_one_warns(self):
        caps = dict(CAPS, star_gzip_fallback="no: not uploaded yet")
        self.assertEqual(self.run_obj(caps)["star_gzip_fallback"][0], "WARN")
        (self.d / "viz" / self.man["stars"]["cubes"]["S0"]["gz"]["path"]).unlink()
        self.assertEqual(self.run_obj(caps)["star_gzip_fallback"][0], "DECL")

    def test_server_checks_skip_not_pass_without_a_server(self):
        caps = dict(CAPS, sightlines_hosted_raycast="yes", maps_hosted_cells="yes")
        res = self.run_obj(caps)
        self.assertEqual(res["sightlines_hosted_raycast"][0], "SKIP")
        self.assertEqual(res["maps_hosted_cells"][0], "SKIP")

    def test_upload_gate(self):
        dc.require_conformance(self.d, None, skip=False)    # clean: no exception
        (self.d / "viz" / self.man["stars"]["cubes"]["S0"]["gz"]["path"]).unlink()
        with self.assertRaises(SystemExit):
            dc.require_conformance(self.d, None, skip=False)
        dc.require_conformance(self.d, None, skip=True)      # loud warning, no exception
        with self.assertRaises(SystemExit):
            dc.require_conformance(self.d, "no-such-dataset", skip=False)

    def test_cells_only_upload_gate_and_promoted_records_need_viz(self):
        bundle_dir = self.tmp / "standalone_bundle"
        bundle_dir.mkdir()
        shutil.copy2(self.d / "cells" / "gas.cgs1", bundle_dir / "gas.cgs1")
        # A record that declares cells only (no viz cubes) accepts a staged bundle without a manifest ...
        cells_only = copy.deepcopy(dc.find_record(REG, "ism-the-well-supernova-64"))
        for cap in ("viz_cubes_gas", "maps_hosted_cells", "sightlines_hosted_raycast"):
            cells_only["capabilities"][cap] = "no: cells-only test record"
        errs, _ = dc.local_object(bundle_dir, cells_only)
        self.assertEqual(errs, [])
        # ... while the promoted picker records declare viz cubes, so the same staged bundle is refused.
        for rid in ("ism-the-well-supernova-64", "ism-the-well-turbulence-gravity-cooling"):
            with self.assertRaises(SystemExit):
                dc.require_conformance(bundle_dir, rid, skip=False)
        (bundle_dir / "gas.cgs1").unlink()
        errs, _ = dc.local_object(bundle_dir, cells_only)
        self.assertTrue(errs)

    def test_promoted_record_pins_each_bundle_and_must_list_its_catalog_objects(self):
        rec = dc.find_record(REG, "ism-the-well-supernova-64")
        cat = [o for o in json.loads(dc.CATALOG.read_text()) if o["suite"] == rec["suite"]]
        self.assertEqual(len(cat), 2)
        for o in cat:   # the live check compares gas.cgs1 against the size and sha256 recorded for that object
            obj = dc.catalog_object(rec, o)
            b = next(b for b in rec["bundles"] if b["object_id"] == o["rawId"])
            self.assertEqual((obj.bundle_bytes, obj.bundle_sha256), (b["gas_cgs1_bytes"], b["gas_cgs1_sha256"]))
            self.assertEqual(obj.cells.base, o["baseUrl"])
        other = next(o for o in json.loads(dc.CATALOG.read_text()) if o["scale"] == "CGM" and o["baseUrl"].startswith("http"))
        plain = dc.catalog_object(next(r for r in REG["datasets"] if r["suite"] == other["suite"] and r["scale"] == "CGM"), other)
        self.assertIsNone(plain.bundle_bytes)
        reg = copy.deepcopy(REG)
        next(r for r in reg["datasets"] if r["id"] == rec["id"])["bundles"][0]["object_id"] = "not_in_the_catalog"
        self.assertTrue(any("do not match the catalog objects" in e for e in dc.registry_problems(reg)))

    def test_retired_records_are_checked(self):
        self.assertEqual(len(REG["retired_datasets"]), 6)
        reg = copy.deepcopy(REG)
        reg["retired_datasets"][0]["suite"] = reg["datasets"][0]["suite"]
        self.assertTrue(any("retired record still has catalog objects" in e for e in dc.registry_problems(reg)))
        reg = copy.deepcopy(REG)
        reg["retired_datasets"][0]["id"] = reg["datasets"][0]["id"]
        del reg["retired_datasets"][1]["reason"]
        errs = dc.registry_problems(reg)
        self.assertTrue(any("shares its id" in e for e in errs))
        self.assertTrue(any("retired record lacks 'reason'" in e for e in errs))

    def test_require_registered_repo_accepts_standalone_and_rejects_unknown(self):
        dc.require_registered_repo("tanmay-starslab/ism-the-well-web-0", skip=False)
        dc.require_registered_repo("ism-the-well-web-0", skip=False)
        with self.assertRaises(SystemExit):
            dc.require_registered_repo("tanmay-starslab/no-such-repo", skip=False)


class TestRegistry(unittest.TestCase):
    def problems(self, reg):
        return dc.registry_problems(reg)

    def test_real_registry_is_clean_and_offline_run_passes(self):
        self.assertEqual(self.problems(REG), [])
        errs, _ = dc.offline(REG, {})
        self.assertEqual(errs, [])

    def test_every_catalog_suite_has_a_record(self):
        self.assertEqual({(r["scale"], r["suite"]) for r in REG["datasets"]}, set(dc.catalog_groups()))

    def test_removed_record_fails(self):
        reg = copy.deepcopy(REG)
        gone = reg["datasets"].pop(3)
        self.assertTrue(any(gone["suite"] in e and "no registry record" in e for e in self.problems(reg)))

    def test_missing_capability_fails(self):
        reg = copy.deepcopy(REG)
        del reg["datasets"][0]["capabilities"]["bricked"]
        self.assertTrue(any("'bricked' missing" in e for e in self.problems(reg)))

    def test_no_without_reason_fails(self):
        reg = copy.deepcopy(REG)
        reg["datasets"][0]["capabilities"]["bricked"] = "no:"
        self.assertTrue(any("must be 'yes'" in e for e in self.problems(reg)))
        reg["datasets"][0]["capabilities"]["bricked"] = "maybe"
        self.assertTrue(self.problems(reg))

    def test_wrong_object_count_fails(self):
        reg = copy.deepcopy(REG)
        reg["datasets"][0]["object_count"] += 1
        self.assertTrue(any("object_count" in e for e in self.problems(reg)))

    def test_missing_licence_entry_and_parity_fixture_fail(self):
        reg = copy.deepcopy(REG)
        reg["datasets"][0]["licence_key"] = "No Such Simulation"
        reg["datasets"][1]["atlas_parity"] = "fixture:nope"
        errs = self.problems(reg)
        self.assertTrue(any("USEOFDATA" in e for e in errs))
        self.assertTrue(any("atlas_parity" in e for e in errs))

    def test_live_parity_needs_a_galaxy_in_the_live_list(self):
        reg = copy.deepcopy(REG)
        ids = [r["id"] for r in reg["datasets"] if r["atlas_parity"] == "live:atlas_parity_live"]
        self.assertTrue(ids)
        other = next(r for r in reg["datasets"] if r["id"] not in ids)
        other["atlas_parity"] = "live:atlas_parity_live"
        errs = [e for e in self.problems(reg) if "atlas_parity" in e]
        self.assertEqual(len(errs), 1)
        self.assertIn(other["id"], errs[0])

    def test_licence_key_only_outside_section_7_fails(self):
        text = (dc.ROOT / "USEOFDATA.md").read_text()
        head, _, tail = text.partition("## 7. Data-Use Terms")
        reg = copy.deepcopy(REG)
        reg["datasets"][0]["licence_key"] = "Zzzsim"
        self.assertTrue(any("Section 7" in e for e in dc.registry_problems(reg, licence_text=head + "## 7. Data-Use Terms" + tail)))
        self.assertFalse(any("Section 7" in e for e in dc.registry_problems(reg, licence_text=head + "## 7. Data-Use Terms" + tail + "\nZzzsim")))
        self.assertTrue(any("Section 7" in e for e in dc.registry_problems(reg, licence_text="Zzzsim\n" + head + "## 7. Data-Use Terms" + tail)))

    def test_yes_without_its_prerequisite_fails(self):
        reg = copy.deepcopy(REG)
        c = reg["datasets"][0]["capabilities"]
        c["viz_cubes_stars"], c["dust_alpha"] = "no: x", "yes"
        self.assertTrue(any("dust_alpha" in e for e in self.problems(reg)))

    def test_yes_that_no_fixture_exercises_fails(self):
        reg = copy.deepcopy(REG)
        reg["fixtures"][0]["capabilities"]["cell_bundles"] = "no: x"
        errs, _ = dc.offline(reg, {})
        self.assertTrue(any("'cell_bundles'" in e and "no committed fixture" in e for e in errs))

    def test_standalone_record_validation_and_live_object_builder(self):
        # The seven ISM bundle records were promoted into 'datasets' (the picker) on 2026-12-21 and no standalone
        # record is left, so the standalone code path is exercised on a copy with those records moved back.
        self.assertEqual(REG["standalone_datasets"], [])
        SREG = copy.deepcopy(REG)
        SREG["standalone_datasets"] = [r for r in SREG["datasets"] if "bundles" in r]
        SREG["datasets"] = [r for r in SREG["datasets"] if "bundles" not in r]
        reg = copy.deepcopy(SREG)
        # 7 records of ism-the-well-web-0, then TIGRESS, STARFORGE, SILCC and FIRE-2 (2026-12-22), each in its own repo
        self.assertEqual(len(reg["standalone_datasets"]), 11)
        self.assertEqual([r["id"] for r in reg["standalone_datasets"][7:]], ["ism-tigress-r8", "ism-starforge", "ism-silcc", "ism-fire2"])
        st = reg["standalone_datasets"][0]
        self.assertEqual(st["id"], "ism-the-well-supernova-64")
        self.assertEqual(len(st["bundles"]), 2)
        st_tgc = reg["standalone_datasets"][1]
        self.assertEqual(st_tgc["id"], "ism-the-well-turbulence-gravity-cooling")
        self.assertEqual(len(st_tgc["bundles"]), 3)
        st_wib = reg["standalone_datasets"][2]
        self.assertEqual(st_wib["id"], "ism-wibking-krumholz-2023-mw-mhd")
        self.assertEqual(len(st_wib["bundles"]), 1)
        st_wib_h = reg["standalone_datasets"][3]
        self.assertEqual(st_wib_h["id"], "ism-wibking-krumholz-2023-mw-hydro")
        self.assertEqual(len(st_wib_h["bundles"]), 1)
        st_cg = reg["standalone_datasets"][4]
        self.assertEqual(st_cg["id"], "ism-cosmicgrain-ii-cg10")
        self.assertEqual(len(st_cg["bundles"]), 1)
        st_dh = reg["standalone_datasets"][5]
        self.assertEqual(st_dh["id"], "ism-dhandha-2024-arepo-m57")
        self.assertEqual(len(st_dh["bundles"]), 1)
        st_dh_s57 = reg["standalone_datasets"][6]
        self.assertEqual(st_dh_s57["id"], "ism-dhandha-2024-arepo-s57")
        self.assertEqual(len(st_dh_s57["bundles"]), 1)
        st["object_count"] += 1
        self.assertTrue(any("does not match bundles" in e for e in self.problems(reg)))

        reg = copy.deepcopy(SREG)
        del reg["standalone_datasets"][0]["capabilities"]["cell_bundles"]
        self.assertTrue(any("'cell_bundles' missing" in e for e in self.problems(reg)))

        reg = copy.deepcopy(SREG)
        reg["standalone_datasets"][0]["licence_key"] = "Missing Standalone Licence"
        self.assertTrue(any("USEOFDATA" in e for e in self.problems(reg)))

        reg = copy.deepcopy(SREG)
        reg["standalone_datasets"][0]["scale"] = reg["datasets"][0]["scale"]
        reg["standalone_datasets"][0]["suite"] = reg["datasets"][0]["suite"]
        errs = self.problems(reg)
        self.assertTrue(any("duplicate record" in e for e in errs))

        obj_t29 = dc.standalone_object(SREG["standalone_datasets"][0], SREG["standalone_datasets"][0]["bundles"][0])
        self.assertIsNone(obj_t29.viz)
        self.assertEqual(obj_t29.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/supernova_explosion_64_t29/")
        self.assertEqual(obj_t29.bundle_bytes, 12583160)

        obj_t58 = dc.standalone_object(SREG["standalone_datasets"][0], SREG["standalone_datasets"][0]["bundles"][1])
        self.assertIsNone(obj_t58.viz)
        self.assertEqual(obj_t58.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/supernova_explosion_64_t58/")
        self.assertEqual(obj_t58.bundle_bytes, 12583160)

        obj_tgc = dc.standalone_object(SREG["standalone_datasets"][1], SREG["standalone_datasets"][1]["bundles"][0])
        self.assertIsNone(obj_tgc.viz)
        self.assertEqual(obj_tgc.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/turbulence_gravity_cooling_rho4p45_Z1_T100_t49/")
        self.assertEqual(obj_tgc.bundle_bytes, 12583160)
        self.assertEqual(obj_tgc.bundle_sha256, "ad40da9ae79741a950f0b59599015cf009284cebaafa9a64211d9e45c576d2a8")

        obj_tgc_contrast = dc.standalone_object(SREG["standalone_datasets"][1], SREG["standalone_datasets"][1]["bundles"][1])
        self.assertIsNone(obj_tgc_contrast.viz)
        self.assertEqual(obj_tgc_contrast.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49/")
        self.assertEqual(obj_tgc_contrast.bundle_bytes, 12583160)
        self.assertEqual(obj_tgc_contrast.bundle_sha256, "a740ebbea4399250f1282e482836134390b0718d5c6c6cb307fcb7e67f9f16f6")

        obj_tgc_warm = dc.standalone_object(SREG["standalone_datasets"][1], SREG["standalone_datasets"][1]["bundles"][2])
        self.assertIsNone(obj_tgc_warm.viz)
        self.assertEqual(obj_tgc_warm.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/turbulence_gravity_cooling_rho0p445_Z1_T1000_t49/")
        self.assertEqual(obj_tgc_warm.bundle_bytes, 12583160)
        self.assertEqual(obj_tgc_warm.bundle_sha256, "c4171260765ff0d4a0c2d5fa2ca6561ac1cc21541b7c4baa7d1227f0a50a0268")

        obj_wib = dc.standalone_object(SREG["standalone_datasets"][2], SREG["standalone_datasets"][2]["bundles"][0])
        self.assertIsNone(obj_wib.viz)
        self.assertEqual(obj_wib.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/wibking_mhd570_solar_circle/")
        self.assertEqual(obj_wib.bundle_bytes, 13943608)
        self.assertEqual(obj_wib.bundle_sha256, "74edd0702394ce782e944b7c7ad7e22545caba1e9bdec7d9317a617f43109e4d")

        obj_wib_h = dc.standalone_object(SREG["standalone_datasets"][3], SREG["standalone_datasets"][3]["bundles"][0])
        self.assertIsNone(obj_wib_h.viz)
        self.assertEqual(obj_wib_h.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/wibking_hydro1000_solar_circle/")
        self.assertEqual(obj_wib_h.bundle_bytes, 7743724)
        self.assertEqual(obj_wib_h.bundle_sha256, "b06d62124ce9b46c2d4f1e569b93a7a7d3c8f0621fcab33bb44a41bfb4b31333")

        obj_cg = dc.standalone_object(SREG["standalone_datasets"][4], SREG["standalone_datasets"][4]["bundles"][0])
        self.assertIsNone(obj_cg.viz)
        self.assertEqual(obj_cg.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/cosmicgrain_cg10_z0/")
        self.assertEqual(obj_cg.bundle_bytes, 223712)
        self.assertEqual(obj_cg.bundle_sha256, "ca5b62fd4bcf5d28417876009c72c694916b21c51387e301f18bc449bd17fc3f")

        obj_dh = dc.standalone_object(SREG["standalone_datasets"][5], SREG["standalone_datasets"][5]["bundles"][0])
        self.assertIsNone(obj_dh.viz)
        self.assertEqual(obj_dh.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/bundle_dhandha_m57_s1000/")
        self.assertEqual(obj_dh.bundle_bytes, 14493532)
        self.assertEqual(obj_dh.bundle_sha256, "42a7e3d0a8530de12d45d1563246dcab20a8396dea902b2f638269e7abc498fd")

        obj_dh_s57 = dc.standalone_object(SREG["standalone_datasets"][6], SREG["standalone_datasets"][6]["bundles"][0])
        self.assertIsNone(obj_dh_s57.viz)
        self.assertEqual(obj_dh_s57.cells.base, "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/bundle_dhandha_s57_s1000/")
        self.assertEqual(obj_dh_s57.bundle_bytes, 16436928)
        self.assertEqual(obj_dh_s57.bundle_sha256, "ab42595bafc6bada77017ef76a8346fc4f0dc1eea67b2313ac30c588a27ac7b5")

    def test_tng50_native_pack_registry_and_useofdata_accurate(self):
        tng50 = next(r for r in REG["datasets"] if r["id"] == "cgm-tng50-1")
        self.assertIn("tanmay-starslab/tng50-sub488530-native", tng50["hf_repos"])
        self.assertNotIn("not uploaded", tng50["capabilities"]["native_pack"].lower())
        dc.require_registered_repo("tanmay-starslab/tng50-sub488530-native", skip=False)

        useofdata = (dc.ROOT / "USEOFDATA.md").read_text()
        row = next(ln for ln in useofdata.splitlines() if "TNG50-1 subhalo 488530 native gas pack" in ln)
        self.assertIn("tanmay-starslab/tng50-sub488530-native", row)
        self.assertNotIn("not uploaded", row.lower())

    def test_icm_tng300_routes_all_20_objects_to_tng_illustris(self):
        rec = next(r for r in REG["datasets"] if r["id"] == "icm-tng300-1")
        self.assertIn("tanmay-starslab/tng-illustris-z0-web-0", rec["hf_repos"])
        self.assertNotIn("tanmay-starslab/icm-cells-0", rec["hf_repos"])
        for cap in ("cell_bundles", "maps_hosted_cells", "sightlines_hosted_raycast"):
            self.assertEqual(rec["capabilities"][cap], "yes")
        objs = dc.catalog_groups()[("ICM", "TNG300-1")]
        self.assertEqual(len(objs), 20)
        with (
            mock.patch.object(dc.Src, "get", return_value=None) as mock_get,
            mock.patch.object(dc, "_http_get", side_effect=AssertionError("unexpected live HTTP GET")),
        ):
            for o in objs:
                mapped = dc.catalog_object(rec, o)
                want = f"https://huggingface.co/datasets/tanmay-starslab/tng-illustris-z0-web-0/resolve/main/{o['rawId']}/"
                self.assertEqual(mapped.cells_base_url, want)
                self.assertEqual(mapped.cells.base, want)
                self.assertNotIn("icm-cells-0", mapped.cells_base_url)
                self.assertEqual(mapped.viz.base, o["vizUrl"].replace("{id}", o["rawId"]))
            self.assertEqual(mock_get.call_count, 20)

    def test_icm_tng_cluster_and_simba100_route_all_362_objects_to_icm_cells_0(self):
        groups = dc.catalog_groups()
        for ds_id, suite, count in (
            ("icm-tng-cluster", "TNG-Cluster", 352),
            ("icm-simba-100", "SIMBA-100", 10),
        ):
            rec = next(r for r in REG["datasets"] if r["id"] == ds_id)
            self.assertIn("tanmay-starslab/icm-cells-0", rec["hf_repos"])
            self.assertNotIn("tanmay-starslab/tng-illustris-z0-web-0", rec["hf_repos"])
            for cap in ("bricked", "maps_hosted_cells", "sightlines_hosted_raycast"):
                self.assertEqual(rec["capabilities"][cap], "yes", (ds_id, cap))
            objs = groups[("ICM", suite)]
            self.assertEqual(len(objs), count)
            with (
                mock.patch.object(dc.Src, "get", return_value=None) as mock_get,
                mock.patch.object(dc, "_http_get", side_effect=AssertionError("unexpected live HTTP GET")),
            ):
                for o in objs:
                    mapped = dc.catalog_object(rec, o)
                    want = f"https://huggingface.co/datasets/tanmay-starslab/icm-cells-0/resolve/main/{o['rawId']}/"
                    self.assertEqual(mapped.cells_base_url, want)
                    self.assertEqual(mapped.cells.base, want)
                    self.assertEqual(o.get("cellsUrl"), want)
                    self.assertEqual(mapped.viz.base, o["vizUrl"].replace("{id}", o["rawId"]))
                self.assertEqual(mock_get.call_count, count)


if __name__ == "__main__":
    unittest.main()
