"""Unit & live-server integration tests for `cgs_client` (Wave 33)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

# Ensure package importable without editable install
SDK_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = SDK_ROOT.parents[1]
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from cgs_client import CgsClient, CgsError  # noqa: E402
from cgs_client.client import _decode_f32_le_b64, _encode_f32_le_b64  # noqa: E402


def test_encode_decode_f32_roundtrip_pure_python_and_numpy() -> None:
    cube_list = [[[1.0, 2.0], [3.0, 4.0]], [[5.0, 6.0], [7.0, 8.0]]]
    b64, shape = _encode_f32_le_b64(cube_list)
    assert shape == (2, 2, 2)
    decoded = _decode_f32_le_b64(b64, shape=None, as_numpy=False)
    assert decoded == [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]

    np = pytest.importorskip("numpy")
    arr = np.arange(24, dtype=np.float32).reshape(2, 3, 4)
    b64_np, shape_np = _encode_f32_le_b64(arr)
    assert shape_np == (2, 3, 4)
    decoded_np = _decode_f32_le_b64(b64_np, shape=(6, 4), as_numpy=True)
    assert decoded_np.shape == (6, 4)
    assert float(decoded_np[0, 0]) == 0.0
    assert float(decoded_np[-1, -1]) == 23.0


def test_client_rest_mock_payloads() -> None:
    client = CgsClient("http://127.0.0.1:19999")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        if path == "/api/health":
            return {"status": "ok", "engine": "cgs-core-rust", "version": "0.1.0"}
        if path == "/api/trident/load-lightray":
            return {"status": "ok", "num_cells_intersected": 12, "spectra": []}
        if path == "/api/ifu/load":
            return {"status": "ok", "metadata": {"nx": 64, "ny": 64, "nspec": 64}}
        return {"status": "ok"}

    with mock.patch.object(client, "_request_json", side_effect=fake_request):
        assert client.health()["status"] == "ok"
        assert client.load_trident_lightray("/tmp/ray.h5")["num_cells_intersected"] == 12
        assert client.load_ifu(demo="muse_halpha")["metadata"]["nx"] == 64

    assert [c[1] for c in calls] == [
        "/api/health",
        "/api/trident/load-lightray",
        "/api/ifu/load",
    ]


def test_trident_bridge_extract_lightray_h5(tmp_path: Path) -> None:
    """Verify scripts/tng_catalog_bridge.py --extract-lightray on a realistic mock Trident .h5."""
    h5py = pytest.importorskip("h5py")
    np = pytest.importorskip("numpy")

    h5_path = tmp_path / "mock_trident_lightray.h5"
    n = 25
    with h5py.File(h5_path, "w") as f:
        f.attrs["current_redshift"] = 0.25
        g = f.create_group("grid")
        dl = g.create_dataset("dl", data=np.full(n, 4.0 * 3.085677581491367e21))
        dl.attrs["units"] = "cm"
        dens = g.create_dataset("density", data=np.full(n, 2.2e-28))
        dens.attrs["units"] = "g/cm**3"
        temp = g.create_dataset("temperature", data=np.full(n, 3.0e5))
        temp.attrs["units"] = "K"
        met = g.create_dataset("metallicity", data=np.full(n, 0.00635))  # 0.5 Zsun
        vel = g.create_dataset("velocity_los", data=np.linspace(-120e5, 120e5, n))
        vel.attrs["units"] = "cm/s"
        g.create_dataset("O_p5_number_density", data=np.full(n, 1.5e-8))
        g.create_dataset("H_p0_number_density", data=np.full(n, 2.0e-7))

    bridge = REPO_ROOT / "scripts" / "tng_catalog_bridge.py"
    proc = subprocess.run(
        [sys.executable, str(bridge), "--extract-lightray", str(h5_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["layout"] == "trident_grid"
    assert abs(payload["redshift"] - 0.25) < 1e-6
    assert len(payload["dl_kpc"]) == n
    assert abs(payload["dl_kpc"][0] - 4.0) < 1e-3
    assert abs(payload["v_los_kms"][0] - (-120.0)) < 1e-3
    assert abs(payload["z_zsun"][0] - 0.5) < 1e-3
    assert payload["nh_cm3"][0] > 5e-5 and payload["nh_cm3"][0] < 2e-4
    assert "O_p5_number_density" in payload["precomputed_ions"]
    assert "H_p0_number_density" in payload["precomputed_ions"]


@pytest.mark.skipif(
    not os.environ.get("CGS_TEST_SERVER_URL"),
    reason="Set CGS_TEST_SERVER_URL=http://127.0.0.1:19003 to run live-server integration tests",
)
def test_live_server_end_to_end_sdk(tmp_path: Path) -> None:
    """Full live-server round-trip against running cgs-server."""
    np = pytest.importorskip("numpy")
    h5py = pytest.importorskip("h5py")
    base_url = os.environ["CGS_TEST_SERVER_URL"]

    with CgsClient(base_url) as cgs:
        h = cgs.health()
        assert h["status"] == "ok"

        objs = cgs.list_objects(scale="CGM")
        assert isinstance(objs, dict)

        # 1. Push a 3D NumPy volume & cast a ray through it
        vol = np.full((8, 8, 8), 1.5e-3, dtype=np.float32)
        pushed = cgs.push_numpy_volume(vol, name="sdk-live-cube", field_name="nh", half_extent_kpc=60.0)
        assert pushed["status"] == "ok"
        assert pushed["num_cells"] == 512

        ray = cgs.cast_ray(
            origin_kpc=[-50.0, 0.0, 0.0],
            direction=[1.0, 0.0, 0.0],
            length_kpc=100.0,
            resolving_power=20_000.0,
            snr=30.0,
        )
        assert len(ray["spectra"]) == 16
        assert ray["total_nh_cm2"] > 0.0

        # 2. Radial profiles
        prof = cgs.radial_profiles(n_bins=12)
        assert "shells" in prof or "bins" in prof or isinstance(prof, dict)

        # 3. Trident .h5 LightRay upload -> 16-ion Voigt spectra
        h5_path = tmp_path / "live_trident_ray.h5"
        with h5py.File(h5_path, "w") as f:
            f.attrs["current_redshift"] = 0.2
            g = f.create_group("grid")
            dl = g.create_dataset("dl", data=np.full(16, 3.0 * 3.085677581491367e21))
            dl.attrs["units"] = "cm"
            dens = g.create_dataset("density", data=np.full(16, 3.0e-28))
            dens.attrs["units"] = "g/cm**3"
            g.create_dataset("temperature", data=np.full(16, 2.8e5))
            g.create_dataset("metallicity", data=np.full(16, 0.005))
            v = g.create_dataset("velocity_los", data=np.linspace(-80e5, 80e5, 16))
            v.attrs["units"] = "cm/s"
            g.create_dataset("O_p5_number_density", data=np.full(16, 2.0e-8))

        tr_res = cgs.load_trident_lightray(str(h5_path), model="c17-fg11")
        assert tr_res["status"] == "ok"
        assert len(tr_res["spectra"]) == 16
        assert tr_res["num_cells_intersected"] == 16

        # 4. 3D FITS IFU Demo MUSE disk + Moments + Spaxel
        ifu = cgs.load_ifu(demo="muse_halpha", sigma_clip=2.0)
        assert ifu["metadata"]["nx"] == 64
        moms = cgs.ifu_moments(ch_min=4, ch_max=32, channel=17, sigma_clip=2.5)
        assert moms["valid_spaxels"] > 300
        sp = cgs.ifu_spaxel(32, 32, box_radius=1)
        assert sp["npix_averaged"] == 9
        assert sp["peak_flux"] > 5.0

        # 5. Live /ws/live JSON-RPC 2.0 camera + frame round-trip
        cam = cgs.set_camera(preset="iso", projection="perspective", fov=42.0)
        assert isinstance(cam, dict)
        frame = cgs.get_frame(nx=24, ny=24, as_numpy=True)
        assert "value" in frame
        assert frame["value"].shape == (24, 24)
