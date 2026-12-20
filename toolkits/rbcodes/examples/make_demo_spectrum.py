"""Write demo_cos_ovi_1032.dat: synthetic HST/COS O VI 1031.93 A absorption spectrum at z=0.226."""

from pathlib import Path
import numpy as np


def main():
    c_kms = 299792.458
    lam0 = 1031.9261
    z_abs = 0.226
    lam_center = lam0 * (1.0 + z_abs)
    vel = np.linspace(-650.0, 650.0, 201)
    wave = lam_center * (1.0 + vel / c_kms)

    rng = np.random.default_rng(1032)
    tau = 0.75 * np.exp(-0.5 * ((vel + 18.0) / 22.0) ** 2) + 0.35 * np.exp(-0.5 * ((vel - 32.0) / 16.0) ** 2)
    cont = 1.0 + 0.03 * (vel / 650.0)
    err = np.full_like(wave, 0.04)
    flux = cont * np.exp(-tau) + rng.normal(0.0, 0.02, size=wave.size)

    lines = ["WAVE FLUX ERROR"]
    for w, f, e in zip(wave, flux, err):
        lines.append(f"{w:.6f} {f:.6f} {e:.6f}")
    out = Path(__file__).with_name("demo_cos_ovi_1032.dat")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out} ({wave.size} pixels)")


if __name__ == "__main__":
    main()
