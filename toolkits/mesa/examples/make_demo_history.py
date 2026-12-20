"""Write demo_1msun_history.data: synthetic 1 Msun MESA history.data track for labs & CI."""

from pathlib import Path


def main():
    header = [
        "         1          2          3",
        "version_number   compiler   build",
        '"r24.08.1"      "gfortran"  "12.3"',
        "",
        "         1          2          3          4          5          6          7          8          9         10",
        "model_number   star_age   star_mass      log_L   log_Teff  center_h1 center_he4 log_center_T log_center_Rho conv_mx1_bot",
    ]
    # Stylized 1 Msun track: ZAMS -> MS -> TAMS -> SGB -> RGB tip -> He core burn -> AGB
    rows = [
        (1,   1.00e6,  1.000, -0.140, 3.758, 0.700, 0.280, 7.13, 1.88, 0.975),
        (25,  2.50e9,  0.999, -0.060, 3.760, 0.500, 0.480, 7.16, 1.96, 0.975),
        (50,  4.60e9,  0.998,  0.000, 3.761, 0.340, 0.640, 7.19, 2.15, 0.975),
        (80,  8.50e9,  0.996,  0.220, 3.754, 0.050, 0.930, 7.26, 2.55, 0.960),
        (95,  9.80e9,  0.995,  0.350, 3.742, 0.000, 0.980, 7.31, 3.10, 0.940),
        (120, 1.04e10, 0.992,  0.480, 3.710, 0.000, 0.980, 7.42, 3.85, 0.850),
        (160, 1.12e10, 0.980,  1.350, 3.635, 0.000, 0.975, 7.68, 4.90, 0.520),
        (200, 1.18e10, 0.940,  2.750, 3.550, 0.000, 0.960, 7.90, 5.70, 0.460),
        (230, 1.19e10, 0.900,  1.720, 3.675, 0.000, 0.620, 8.08, 4.10, 0.720),
        (260, 1.20e10, 0.860,  1.950, 3.665, 0.000, 0.150, 8.15, 4.25, 0.680),
        (290, 1.21e10, 0.810,  2.980, 3.540, 0.000, 0.000, 8.32, 5.45, 0.540),
        (320, 1.22e10, 0.720,  3.250, 3.525, 0.000, 0.000, 8.38, 5.65, 0.530),
    ]
    lines = list(header)
    for r in rows:
        lines.append(
            f"{r[0]:12d} {r[1]:12.4e} {r[2]:10.4f} {r[3]:10.4f} {r[4]:10.4f} "
            f"{r[5]:10.4f} {r[6]:10.4f} {r[7]:12.4f} {r[8]:14.4f} {r[9]:12.4f}"
        )
    out = Path(__file__).with_name("demo_1msun_history.data")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(rows)} models)")


if __name__ == "__main__":
    main()
