import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1] / "upstream_mcmc_sim_worker.py"


class TestUpstreamMcmcSimWorker(unittest.TestCase):
    def _run(self, mode: str, toolkit: str, payload: dict | None = None) -> dict:
        proc = subprocess.run(
            [sys.executable, str(WORKER), "--mode", mode, "--toolkit", toolkit],
            input=json.dumps(payload or {}),
            text=True,
            capture_output=True,
            timeout=20,
            check=True,
        )
        return json.loads(proc.stdout)

    def test_probe_all_five_toolkits(self) -> None:
        expected_groups = {
            "emcee-dynesty": "cgm",
            "galfit": "sed",
            "eazy-sextractor": "sed",
            "swift": "cgm",
            "enzo-grackle": "cgm",
        }
        for tk, grp in expected_groups.items():
            res = self._run("probe", tk)
            self.assertEqual(res["toolkit"], tk)
            self.assertEqual(res["env_group"], grp)
            self.assertIsInstance(res["packages"], list)
            self.assertIn("upstream_available", res)

    def test_inspect_csv_fits_and_hdf5(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)

            csv_p = td_path / "rv.csv"
            csv_p.write_text("x,y,yerr\n1.0,2.0,0.1\n2.0,4.1,0.1\n3.0,5.9,0.2\n", encoding="utf-8")
            csv_res = self._run("inspect", "emcee-dynesty", {"file_path": str(csv_p), "filename": "rv.csv"})
            self.assertEqual(csv_res["format"], "csv")
            self.assertEqual(csv_res["row_count"], 3)
            self.assertEqual(csv_res["columns"], ["x", "y", "yerr"])

            fits_p = td_path / "gal.fits"
            hdr = (
                f"{'SIMPLE  =                    T / standard FITS':<80}"
                f"{'BITPIX  =                    8 / byte':<80}"
                f"{'NAXIS   =                    2 / 2D':<80}"
                f"{'NAXIS1  =                   32 / width':<80}"
                f"{'NAXIS2  =                   32 / height':<80}"
                f"{'END':<80}"
            ).encode("ascii")
            fits_p.write_bytes(hdr + b" " * (2880 - len(hdr)) + b"\x00" * 2880)
            fits_res = self._run("inspect", "galfit", {"file_path": str(fits_p), "filename": "gal.fits"})
            self.assertEqual(fits_res["format"], "fits")
            self.assertEqual(fits_res["header_cards"].get("NAXIS1"), "32")

            h5_p = td_path / "snap.hdf5"
            h5_p.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 64)
            h5_res = self._run("inspect", "swift", {"file_path": str(h5_p), "filename": "snap.hdf5"})
            self.assertEqual(h5_res["format"], "hdf5")

    def test_honest_run_provenance_without_fake_upstream(self) -> None:
        for tk in ("emcee-dynesty", "galfit", "eazy-sextractor", "swift", "enzo-grackle"):
            res = self._run("run", tk, {"params": {}})
            self.assertIn(res["engine_mode"], ("upstream", "analytical_preview"))
            if not res["upstream_available"]:
                self.assertEqual(res["engine_mode"], "analytical_preview")
                self.assertIsNone(res["result"])


if __name__ == "__main__":
    unittest.main()
