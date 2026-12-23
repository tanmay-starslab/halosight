"""Unit tests for scripts/e2e_hosted_galaxy_smoke.py and its fixtures (no browser needed; run in the ui-e2e job)."""

import gzip
import hashlib
import io
import json
import sys
from pathlib import Path

import pytest

pytest.importorskip("PIL")  # the generic Python job has no Pillow; the ui-e2e job installs it
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import e2e_hosted_fixtures as fx  # noqa: E402
import e2e_hosted_galaxy_smoke as smoke  # noqa: E402


@pytest.fixture(scope="module")
def router():
    return smoke.Router()


def test_pack_manifest_matches_the_files(router):
    p = router.pack("CGM", "342447")
    m = p.manifest
    assert set(fx.UNKNOWN_FIELDS) <= set(m["gas"]["fields"]) and "nH" in m["gas"]["fields"]
    for f in m["gas"]["fields"].values():
        for cube in f["cubes"].values():
            assert [hashlib.sha256(p.files[x]).hexdigest() for x in cube["webp"]["paths"]] == cube["webp"]["sha256"]
            raw = gzip.decompress(p.files[cube["gz"]["path"]])
            assert hashlib.sha256(raw).hexdigest() == cube["raw_sha256"] and len(raw) == cube["raw_bytes"] == fx.N**3
    for cube in m["stars"]["cubes"].values():
        assert cube["gz"]["path"] in p.never_served and cube["gz"]["path"] not in p.files


def test_star_webp_keeps_rgb_under_alpha_zero(router):
    p = router.pack("CGM", "342447")
    cube = p.manifest["stars"]["cubes"]["S0"]
    img = np.asarray(Image.open(io.BytesIO(p.files[cube["webp"]["paths"][0]])).convert("RGBA"))
    assert ((img[..., 3] == 0) & (img[..., :3].max(axis=-1) > 0)).sum() == 752


def test_router_serves_fixtures_and_refuses_the_rest(router):
    hf = "https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447/viz/"
    assert router.resolve(hf + "manifest_v2.json")[0] == 200
    cube = router.pack("CGM", "342447").manifest["gas"]["fields"]["nH"]["cubes"]["L0"]["webp"]["paths"][0]
    assert router.resolve(hf + cube)[0] == 200
    star_gz = router.pack("CGM", "342447").manifest["stars"]["cubes"]["S0"]["gz"]["path"]
    assert router.resolve(hf + star_gz)[0] == 404
    assert router.resolve(hf + "gas/L0/nH.000000000000.p0.webp")[0] == 404 and router.misses


def test_scale_of():
    assert smoke.Router.scale_of("https://huggingface.co/datasets/a/ism-the-well-web-0/resolve/main/x/viz/manifest_v2.json") == "ISM"
    assert smoke.Router.scale_of("http://h/portals/icm/data/viz/manifest_v2.json") == "ICM"
    assert smoke.Router.scale_of("https://huggingface.co/datasets/a/tng50-mwm31-web-3/resolve/main/1/viz/m.json") == "CGM"


def test_longtask_stats_and_rate():
    assert smoke.longtask_stats([[0, 900], [10, 60], [20, 70], [30, 400]], 5, 25) == (130, 70)
    assert smoke.longtask_stats([], 0, 1) == (0, 0.0)
    assert smoke.rate(250, 5.0) == 50.0 and smoke.rate(1, 0) == float("inf")


def test_expected_console_errors():
    r = "Failed to load resource: the server responded with a status of 404 (Not Found)"
    assert smoke.is_expected_console_error(r, "http://127.0.0.1:8790/api/hybrid-zoom/342447/meta")
    assert not smoke.is_expected_console_error(r, "http://127.0.0.1:8790/api/other")
    assert not smoke.is_expected_console_error("TypeError: x is not a function", "http://127.0.0.1:8790/api/hybrid-zoom/1/meta")


def test_hud_verdict():
    assert smoke.hud_verdict([{"stage": "preview_64", "settled": False}, {"stage": "full_256", "settled": True}]) is None
    assert smoke.hud_verdict([{"stage": "preview_64", "settled": False}]).startswith("HUD never reached Loaded")
    assert smoke.hud_verdict([]) == "the LOD HUD never appeared"


def test_ism_fixture_pack_matches_the_real_bundle_shape():
    """ISM picker objects are real gas-only bundles with gzip-only cubes: the fixture must take that path, offline."""
    assert ("ISM", "ism-supernova_explosion_64_t58", "supernova_explosion_64_t58") in smoke.OBJECTS
    m = fx.load_template("ISM")
    assert m["galaxy"]["subhalo_id"] == "supernova_explosion_64_t29" and m["stars"]["levels"] == []
    pack = fx.Pack("ISM", "supernova_explosion_64_t58", m)
    man = pack.manifest
    assert pack.gas_only and man["stars"]["levels"] == [] and man["stars"]["cubes"] == {}
    assert {"nH", "T", "vx", "vy", "vz"} <= set(man["gas"]["fields"])
    assert "HI" not in man["gas"]["fields"] and "OVI" not in man["gas"]["fields"]
    for key in ("nH", "T", "vx"):
        for cube in man["gas"]["fields"][key]["cubes"].values():
            assert "webp" not in cube
            raw = gzip.decompress(pack.files[cube["gz"]["path"]])
            assert len(raw) == fx.N**3 and hashlib.sha256(raw).hexdigest() == cube["raw_sha256"]
    assert not pack.never_served and all(p.endswith(".u8.gz") for p in pack.files)
    # the other scales keep WebP parts and star cubes
    cgm = fx.Pack("CGM", "342447", fx.load_template("CGM"))
    assert not cgm.gas_only and cgm.manifest["stars"]["levels"] and "webp" in cgm.manifest["gas"]["fields"]["nH"]["cubes"]["L0"]


def test_dreams_and_second_repo_ism_objects_have_offline_fixtures(router):
    """A DREAMS galaxy (one gas level, no stars, no velocity) and an ISM object outside ism-the-well-web-0 open without network."""
    assert ("CGM", "cgm-dreams_cdm_sb5_box_0001", "dreams_cdm_sb5_box_0001") in smoke.OBJECTS
    assert ("ISM", "ism-tigress_r8_4pc_s0280_midplane", "tigress_r8_4pc_s0280_midplane") in smoke.OBJECTS
    base = "https://huggingface.co/datasets/tanmay-starslab/"
    url = base + "dreams-cdm-sb5-optb-0/resolve/main/dreams_cdm_sb5_box_0001/viz/manifest_v2.json"
    assert smoke.Router.scale_of(url) == "CGM"
    status, body, _ = router.resolve(url)
    man = json.loads(body)
    assert status == 200 and man["galaxy"]["subhalo_id"] == "dreams_cdm_sb5_box_0001"
    assert man["gas"]["levels"] == ["L0"] and man["stars"]["levels"] == [] and man["stars"]["cubes"] == {} and "vectors" not in man["gas"]
    assert set(fx.DREAMS_FIELDS) <= set(man["gas"]["fields"]) and not {"vx", "vy", "vz"} & set(man["gas"]["fields"])
    pack = router.pack("CGM", "dreams_cdm_sb5_box_0001")
    assert pack.gas_only and not pack.never_served and all(p.endswith(".u8.gz") for p in pack.files)
    cube = man["gas"]["fields"]["OVI"]["cubes"]["L0"]
    assert "webp" not in cube and router.resolve(base + "dreams-cdm-sb5-optb-0/resolve/main/dreams_cdm_sb5_box_0001/viz/" + cube["gz"]["path"])[0] == 200
    url = base + "ism-tigress-web-0/resolve/main/tigress_r8_4pc_s0280_midplane/viz/manifest_v2.json"
    assert smoke.Router.scale_of(url) == "ISM"
    man = json.loads(router.resolve(url)[1])
    assert man["galaxy"]["subhalo_id"] == "tigress_r8_4pc_s0280_midplane" and man["stars"]["levels"] == []
