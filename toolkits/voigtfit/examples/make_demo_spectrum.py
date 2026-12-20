"""Write demo_cos_ovi_doublet.dat: synthetic HST/COS O VI 1032/1038 A doublet spectrum at z=0.226."""

from pathlib import Path
import numpy as np


def main():
    c_kms = 299792.458
    z_abs = 0.226
    wave = np.linspace(1261.0, 1276.0, 320)

    def _tau_profile(lam0: float, f_scale: float) -> np.ndarray:
        vel = c_kms * (wave / (lam0 * (1.0 + z_abs)) - 1.0)
        return f_scale * (
            0.78 * np.exp(-0.5 * ((vel + 18.0) / 18.0) ** 2)
            + 0.36 * np.exp(-0.5 * ((vel - 32.0) / 14.0) ** 2)
        )

    # O VI 1031.9261 (f=0.1325) and O VI 1037.6167 (f=0.0658)
    tau = _tau_profile(1031.9261, 1.0) + _tau_profile(1037.6167, (0.0658 * 1037.6167) / (0.1325 * 1031.9261))
    cont = 1.0 + 0.02 * ((wave - 1268.5) / 7.5)
    rng = np.random.default_rng(1032)
    err = np.full_like(wave, 0.025)
    flux = cont * np.exp(-tau) + rng.normal(0.0, 0.015, size=wave.size)

    lines = ["WAVE FLUX ERROR"]
    for w, f, e in zip(wave, flux, err):
        lines.append(f"{w:.6f} {f:.6f} {e:.6f}")
    out = Path(__file__).with_name("demo_cos_ovi_doublet.dat")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out} ({wave.size} pixels)")


if __name__ == "__main__":
    main()
