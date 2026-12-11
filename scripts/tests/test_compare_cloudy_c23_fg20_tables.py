"""compare_cloudy_c23_fg20_tables.py flags a changed live cell and ignores revived floor cells."""
import json
import subprocess
import sys
from pathlib import Path
import numpy as np

SCRIPT = Path(__file__).resolve().parents[1] / "compare_cloudy_c23_fg20_tables.py"


def _write(d, main, extra):
    d.mkdir()
    (d / "cloudy_ions_16_c23_fg20.bin").write_bytes(main.tobytes())
    (d / "cloudy_ions_extra_c23_fg20.bin").write_bytes(extra.tobytes())
    meta = dict(shape=list(main.shape), ions=["A"], extra=dict(shape=list(extra.shape), ions=["B"]))
    (d / "cloudy_ions_c23_fg20_meta.json").write_text(json.dumps(meta))


def _run(old, new):
    return subprocess.run([sys.executable, str(SCRIPT), str(old), str(new)], capture_output=True, text=True).stdout


def test_flags_changed_live_cells_only(tmp_path):
    base = np.full((1, 1000), 100, np.uint8)
    base[0, :10] = 0
    extra = np.full((1, 1000), 50, np.uint8)
    revived = base.copy()
    revived[0, :10] = 90  # trim revival: expected, still clean
    _write(tmp_path / "old", base, extra)
    _write(tmp_path / "rev", revived, extra)
    assert "VERDICT: CLEAN" in _run(tmp_path / "old", tmp_path / "rev")
    moved = base.copy()
    moved[0, 500:510] = 110  # 10 live cells move by 0.47 dex (1 % of cells)
    _write(tmp_path / "mov", moved, extra)
    assert "NOT CLEAN" in _run(tmp_path / "old", tmp_path / "mov")
