"""Write demo_gal_photometry.csv: synthetic z=1.15 galaxy SED photometry generated with bagpipes."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import bagpipes as pipes
import numpy as np


def main() -> None:
    bands = [
        ("sdss_u", 0.3551, 0.0560),
        ("sdss_g", 0.4770, 0.1380),
        ("sdss_r", 0.6231, 0.1370),
        ("sdss_i", 0.7625, 0.1530),
        ("sdss_z", 0.9134, 0.1370),
        ("twomass_J", 1.2350, 0.1620),
        ("twomass_H", 1.6620, 0.2510),
        ("twomass_Ks", 2.1590, 0.2620),
    ]
    with tempfile.TemporaryDirectory() as tmp:
        filt_list = []
        for name, lam_um, fw_um in bands:
            lo = (lam_um - 0.5 * fw_um) * 1.0e4
            hi = (lam_um + 0.5 * fw_um) * 1.0e4
            p = os.path.join(tmp, f"{name}.txt")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(f"{max(100.0, lo - 50.0):.1f} 0.0\n{lo:.1f} 1.0\n{hi:.1f} 1.0\n{hi + 50.0:.1f} 0.0\n")
            filt_list.append(p)
        comp = {
            "redshift": 1.15,
            "dblplaw": {"tau": 2.1, "alpha": 10.0, "beta": 5.0, "massformed": 10.8, "metallicity": 1.0},
            "dust": {"type": "Calzetti", "Av": 0.35, "eta": 2.0},
            "nebular": {"logU": -3.0},
        }
        mg = pipes.model_galaxy(comp, filt_list=filt_list, phot_units="mujy")
        rng = np.random.default_rng(115)
        rows = ["band,wave_um,fwhm_um,flux_ujy,err_ujy"]
        for (name, lam_um, fw_um), flux in zip(bands, mg.photometry):
            err = max(0.05 * float(flux), 0.002)
            obs = max(0.001, float(flux) + float(rng.normal(0.0, 0.5 * err)))
            rows.append(f"{name},{lam_um:.4f},{fw_um:.4f},{obs:.6f},{err:.6f}")
    out = Path(__file__).with_name("demo_gal_photometry.csv")
    out.write_text("\n".join(rows) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(bands)} bands)")


if __name__ == "__main__":
    main()
