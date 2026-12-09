"""Round trip of scripts/pack_hybrid_zoom.py on synthetic cells (the Rust side reads the committed fixture)."""
import importlib.util
import json
import struct
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("pack_hybrid_zoom", ROOT / "scripts" / "pack_hybrid_zoom.py")
phz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(phz)


def test_synthetic_pack_round_trip(tmp_path):
    pos, h, m, vals, vel, V = phz.synthetic_cells(2000)
    meta = phz.pack(pos, h, m, vals, vel, V, out=str(tmp_path), manifest=None, source={"kind": "synthetic"}, max_brick=100)
    rec = np.fromfile(tmp_path / "gas.cgsn", dtype=phz.RECORD)
    assert len(rec) == 2000 == meta["n_cells"]
    # Morton order
    keys = phz.morton_keys(rec["pos"].astype(np.float64))
    assert np.all(np.diff(keys.astype(np.float64)) >= 0)
    # same multiset of cells (positions) as the input
    assert np.allclose(np.sort(rec["pos"][:, 0]), np.sort(pos[:, 0].astype(np.float32)))
    # every log field decodes within half a u16 step of the input (matched by position)
    order = np.lexsort(pos.T[::-1])
    order_r = np.lexsort(rec["pos"].astype(np.float64).T[::-1])
    for f in meta["fields"][:15]:
        q = rec["q"][order_r, f["slot"]]
        v = vals[f["name"]][order]
        nz = v > 0
        assert np.array_equal(q > 0, nz)
        step = (f["hi"] - f["lo"]) / 65534
        assert np.max(np.abs(np.log10(phz.dequant_log(q[nz], f["lo"], f["hi"])) - np.log10(v[nz]))) <= 0.5 * step + 1e-9
    # CGSI v1 header and per-brick records tile the file, bbox holds x +- h
    raw = (tmp_path / "gas.cgs-idx").read_bytes()
    assert raw[:4] == b"CGSI"
    ver, shards, nb = struct.unpack_from("<III", raw, 4)
    (total,) = struct.unpack_from("<Q", raw, 16)
    assert (ver, shards, total) == (1, 1, 2000) and len(raw) == 48 + 48 * nb == 48 + 48 * len(meta["brick_r10_kpc"])
    nxt = 0
    for i in range(nb):
        key, sh, cnt, off = struct.unpack_from("<QIIQ", raw, 48 + 48 * i)
        bmin = np.array(struct.unpack_from("<3f", raw, 48 + 48 * i + 24))
        bmax = np.array(struct.unpack_from("<3f", raw, 48 + 48 * i + 36))
        assert off == nxt and 0 < cnt <= 100
        r = rec[off:off + cnt]
        assert np.all(r["pos"] - r["h"][:, None] >= bmin) and np.all(r["pos"] + r["h"][:, None] <= bmax)
        nxt += cnt
    assert nxt == 2000
    assert json.loads((tmp_path / "pack.json").read_text())["schema"] == "cgs-native-pack/1"
