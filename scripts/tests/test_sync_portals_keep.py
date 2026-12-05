"""sync_portals.sh must not delete HaloSight-owned files inside the synced portal trees.

Runs a copy of the script in a temporary repo with four stub portal sources and checks that every
HALOSIGHT_KEEP path survives a full re-sync, even when the upstream source ships its own version.
"""

import os
import re
import shutil
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "sync_portals.sh"


def keep_list():
    body = re.search(r"HALOSIGHT_KEEP=\((.*?)^\)", SCRIPT.read_text(), re.S | re.M).group(1)
    return re.findall(r'"([^"]+)"', body)


def test_keep_list_names_the_progressive_lod_files_and_they_exist():
    keep = keep_list()
    assert "shared/js/progressive_lod.js" in keep
    assert "cgm/js/viewer3d.js" in keep
    # HaloSight-born modules with no upstream copy: the 3D rule table and the fork Render Studio shim
    for rel in ("shared/js/view3d_rules.js", "cgm/js/renderStudioCompat.js", "cgm/js/webgpu_engine.js"):
        assert rel in keep, rel
    for rel in keep:
        assert (REPO / "portals" / rel).is_file(), rel


def test_full_resync_keeps_halosight_owned_files(tmp_path):
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    shutil.copy2(SCRIPT, root / "scripts" / "sync_portals.sh")
    keep = keep_list()
    for rel in keep:
        dst = root / "portals" / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(f"// halosight copy of {rel}\n")
    src_root = tmp_path / "src"
    for portal in ("cgm", "icm", "igm", "ism"):
        js = src_root / portal / "js"
        js.mkdir(parents=True)
        (src_root / portal / "index.html").write_text("<html><head></head><body></body></html>\n")
        (js / f"{portal}_only.js").write_text(f"// {portal}\n")
    # upstream ships an older viewer3d.js: the HaloSight copy must win, with a warning
    (src_root / "cgm" / "js" / "viewer3d.js").write_text("// upstream viewer3d without progressive LOD\n")

    run = subprocess.run(
        ["bash", str(root / "scripts" / "sync_portals.sh")],
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "CGS_PORTALS_SRC": str(src_root)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0, run.stderr
    for rel in keep:
        assert (root / "portals" / rel).read_text() == f"// halosight copy of {rel}\n", rel
    assert "upstream changed cgm/js/viewer3d.js" in run.stderr
    assert (root / "portals" / "icm" / "js" / "icm_only.js").is_file()
