"""Offline checks of scripts/e2e_atlas_parity_live.py: the galaxy list, the manifest walk and the frame comparison."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import e2e_atlas_parity_live as m  # noqa: E402


class AtlasParityLive(unittest.TestCase):
    def test_galaxy_list_is_the_twelve_with_datasets_in_the_registry(self):
        gal = m.galaxies()
        self.assertEqual(len(gal), 12)
        ids = {r["id"] for r in json.loads((m.ROOT / "data" / "dataset_registry.json").read_text())["datasets"]}
        self.assertTrue({g["dataset"] for g in gal} <= ids)
        self.assertEqual(len({g["label"] for g in gal}), 12)

    def test_walk_cubes_finds_gz_paths(self):
        man = {"stars": {"S0": {"gz": {"path": "a.gz"}}, "S1": {"gz": {"path": "b.gz"}}}, "gas": [{"gz": {"path": "c.gz"}}]}
        self.assertEqual(sorted(c["gz"] for c in m.walk_cubes(man)), ["a.gz", "b.gz", "c.gz"])

    def test_star_gz_gaps_walk_the_real_manifest_shape(self):
        man = json.loads((m.ROOT / "portals" / "cgm" / "data" / "viz" / "manifest_v2.json").read_text())
        self.assertGreaterEqual(len(list(m.walk_cubes(man["stars"], "/stars"))), 5)
        heads = []
        with tempfile.TemporaryDirectory() as d:
            url = m.HF_PREFIX + "x/resolve/main/manifest_v2.json"
            f = Path(d) / m.hashlib.sha1(url.encode(), usedforsecurity=False).hexdigest()
            f.write_text(json.dumps(man))
            f.with_suffix(".ct").write_text("application/json")
            m.hf_head = lambda u: heads.append(u)
            self.assertEqual(m.star_gz_gaps([url], Path(d)), [])
        self.assertGreaterEqual(len(heads), 5)

    def test_compare_is_zero_for_equal_and_over_tolerance_for_a_ring(self):
        import numpy as np
        from PIL import Image
        with tempfile.TemporaryDirectory() as d:
            a = np.full((40, 60, 3), 90, np.uint8)
            b = a.copy()
            b[10:30, 20:40] = 0  # a black centre, the 0.8.2 symptom
            Image.fromarray(a).save(f"{d}/a.png")
            Image.fromarray(b).save(f"{d}/b.png")
            self.assertEqual(m.compare(f"{d}/a.png", f"{d}/a.png")[0], 0.0)
            self.assertGreater(m.compare(f"{d}/a.png", f"{d}/b.png")[0], m.MEAN_TOL)


if __name__ == "__main__":
    unittest.main()
