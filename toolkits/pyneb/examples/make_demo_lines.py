"""Write demo-synthetic-nebula.dat: synthetic line intensities made with PyNeb itself.

Not an observation. Two made-up objects with known Te, ne and ionic abundances, so a lab
run must recover those values. Object DEMO_B is reddened with E(B-V) = 0.20 (CCM89, R_V 3.1)
to exercise the Balmer-decrement correction. Errors are a flat 3 per cent (relative).

    python make_demo_lines.py  # rewrites demo-synthetic-nebula.dat next to this file
"""

from pathlib import Path

import pyneb as pn

OBJECTS = {
    # name: (Te [K], ne [cm^-3], E(B-V))
    "DEMO_A": (10000.0, 100.0, 0.0),
    "DEMO_B": (12000.0, 1000.0, 0.20),
}
# X^i+/H+ per ion (made-up, typical H II region values)
ABUND = {("O", 3): 1.5e-4, ("O", 2): 1.0e-4, ("N", 2): 1.0e-5, ("S", 2): 2.0e-6}
LINES = [
    ("O", 2, 3726), ("O", 2, 3729), ("O", 3, 4363), ("O", 3, 5007),
    ("N", 2, 5755), ("N", 2, 6584), ("S", 2, 6716), ("S", 2, 6731),
]


def intensities(te, ne, ebv):
    h1 = pn.RecAtom("H", 1)
    hb = h1.getEmissivity(te, ne, label="4_2")
    out = {"H1r_4861A": 100.0, "H1r_6563A": 100.0 * h1.getEmissivity(te, ne, label="3_2") / hb}
    for elem, spec, wave in LINES:
        emis = pn.Atom(elem, spec).getEmissivity(te, ne, wave=wave)
        out[f"{elem}{spec}_{wave}A"] = 100.0 * ABUND[(elem, spec)] * emis / hb
    if ebv:
        rc = pn.RedCorr(E_BV=ebv, law="CCM89", R_V=3.1)
        for label in out:
            wave = float(label.split("_")[1].rstrip("A"))
            out[label] /= rc.getCorrHb(wave)  # observed = intrinsic / correction
    return out


def main():
    cols = {name: intensities(*p) for name, p in OBJECTS.items()}
    labels = list(next(iter(cols.values())))
    lines = ["LINE " + " ".join(OBJECTS)]
    for label in labels:
        lines.append(label + " " + " ".join(f"{cols[n][label]:.6g}" for n in OBJECTS))
        lines.append(label + "e " + " ".join("0.03" for _ in OBJECTS))
    out = Path(__file__).with_name("demo-synthetic-nebula.dat")
    out.write_text("\n".join(lines) + "\n")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
