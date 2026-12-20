"""Unit-conversion checks for scripts/hdf5_mmap_bridge.py on a synthetic TNG/FIRE cutout."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
pytest.importorskip("h5py")

HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent / "hdf5_mmap_bridge.py"
sys.path.insert(0, str(HERE))
import hdf5_fixture as fx  # noqa: E402

# CODATA 2018 proton mass and exact SI-2019 Boltzmann constant, in CGS.
M_P = 1.67262192369e-24
K_B = 1.380649e-16
# App-wide solar metallicity convention, applied to every code (Asplund et al. 2009, as adopted by
# Pillepich et al. 2018 for TNG). FIRE-2 papers normalise to 0.02 instead (Hopkins et al. 2018).
Z_SUN = 0.0127


def _load_bridge():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _expected(flavor: str):
    f = fx.fixture_fields()
    x_h = fx.x_h(flavor)
    u_len, u_mass, u_vel = fx.units(flavor)
    a = 1.0 / (1.0 + fx.REDSHIFT)
    h = fx.HUBBLE
    h_coord = 1.0 if flavor == "swift" else h
    rho_scale = 0.5 if flavor == "swift" else 1.0
    pos_kpc = f["Coordinates"] * a / h_coord
    rho_cgs = (rho_scale * f["Density"]) * u_mass / u_len**3 * h_coord**2 / a**3
    xe = 1.16 if flavor in ("swift", "ramses") else f["ElectronAbundance"]
    u_scale = u_vel**2 / a**2 if flavor == "swift" else u_vel**2
    mu = 4.0 / (1.0 + 3.0 * x_h + 4.0 * x_h * xe)
    temp = (2.0 / 3.0) * f["InternalEnergy"] * u_scale * mu * M_P / K_B
    return {
        "pos_kpc": pos_kpc,
        "nh": rho_cgs * x_h / M_P,
        "temp": temp,
        "zsun": f["Metallicity"] / Z_SUN,
        "a": a,
        "h": h,
        "h_coord": h_coord,
    }


@pytest.mark.parametrize(
    "flavor,code_type",
    [("tng", 0), ("fire", 2), ("simba", 3), ("eagle", 4), ("swift", 13), ("ramses", 6), ("gadget4", 1)],
)
def test_bridge_converts_units(tmp_path: Path, flavor: str, code_type: int) -> None:
    path = tmp_path / f"{flavor}_cutout.hdf5"
    fx.write_fixture(str(path), flavor)
    meta, arrays, _stars, _stats = _load_bridge().load_parttype0_multifile(str(path))
    exp = _expected(flavor)

    assert meta["code_type"] == code_type
    assert meta["num_cells"] == fx.N_CELLS
    assert meta["redshift"] == pytest.approx(fx.REDSHIFT)

    # The bridge recentres and rotates, so compare displacements from cell 0 (rotation-invariant).
    pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1).astype(np.float64)
    got_d = np.linalg.norm(pos - pos[0], axis=1)
    exp_d = np.linalg.norm(exp["pos_kpc"] - exp["pos_kpc"][0], axis=1)
    np.testing.assert_allclose(got_d, exp_d, rtol=1e-5, atol=1e-4)
    # Neighbouring grid cells are 10 code length steps apart: 10 * a / h_coord physical kpc.
    assert got_d[1] == pytest.approx(10.0 * exp["a"] / exp["h_coord"], rel=1e-5)

    np.testing.assert_allclose(arrays["nh_cm3"], exp["nh"], rtol=1e-5)
    np.testing.assert_allclose(arrays["temp_k"], exp["temp"], rtol=1e-5)
    np.testing.assert_allclose(arrays["z_zsun"], exp["zsun"], rtol=1e-5)
    if "ne_cm3" in arrays:
        np.testing.assert_allclose(
            arrays["ne_cm3"], exp["nh"] * fx.fixture_fields()["ElectronAbundance"], rtol=1e-5
        )
    if flavor in ("fire", "simba", "eagle", "gadget4"):
        # SmoothingLength wins over SIMBA's AGS-Softening (0.5 ckpc/h).
        np.testing.assert_allclose(arrays["hsml_kpc"], 5.0 * exp["a"] / exp["h"], rtol=1e-5)
    elif flavor == "swift":
        np.testing.assert_allclose(
            arrays["hsml_kpc"], 5.0 * exp["a"] * fx.SWIFT_KERNEL_GAMMA_M4, rtol=1e-5
        )
    if flavor == "gadget4":
        u_len, u_mass, u_vel = fx.units("gadget4")
        b_scale = (exp["h"] / (exp["a"] ** 2)) * np.sqrt(u_mass / (u_len**3)) * u_vel * 1.0e6
        np.testing.assert_allclose(arrays["bx_ug"], 3.0e-6 * b_scale, rtol=1e-5)
        np.testing.assert_allclose(arrays["by_ug"], 4.0e-6 * b_scale, rtol=1e-5)
        np.testing.assert_allclose(arrays["bz_ug"], 0.0, atol=1e-12)
    if flavor == "simba":
        # x_HI from NeutralHydrogenAbundance, not GrackleHI (0.5 in the fixture).
        np.testing.assert_allclose(arrays["x_hi"], 0.01 * (1.0 + np.arange(fx.N_CELLS)), rtol=1e-6)
        # Dust_Masses in 1e10 Msun/h code units, default GIZMO mass unit (exact 1e10 Msun/h).
        want_dust = fx.SIMBA_DUST_CODE * fx.GIZMO_DEFAULT_UNITS[1] / _load_bridge().MSUN_G / exp["h"]
        np.testing.assert_allclose(arrays["dust_msun"], want_dust, rtol=1e-5)
        c, n, o, ne, mg, si, _s, _ca, fe = fx.SIMBA_ELEMENTS
        for key, want in (("c", c), ("n", n), ("o", o), ("ne", ne), ("mg", mg), ("si", si), ("fe", fe)):
            np.testing.assert_allclose(arrays[f"elem_{key}_frac"], want, rtol=1e-6)
    elif flavor == "eagle":
        short_map = {
            "Carbon": "c",
            "Nitrogen": "n",
            "Oxygen": "o",
            "Neon": "ne",
            "Magnesium": "mg",
            "Silicon": "si",
            "Iron": "fe",
        }
        for el_name, want in fx.EAGLE_ELEMENTS:
            np.testing.assert_allclose(arrays[f"elem_{short_map[el_name]}_frac"], want, rtol=1e-6)
        np.testing.assert_allclose(arrays["elem_h_frac"], fx.x_h("eagle"), rtol=1e-6)


def test_bridge_cli_streams_cgs1(tmp_path: Path) -> None:
    path = tmp_path / "tng_cutout.hdf5"
    fx.write_fixture(str(path), "tng")
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), str(path), "--emit-stats"],
        capture_output=True,
        check=True,
    )
    assert proc.stdout[:4] == b"CGS1"
    assert b"cells_loaded" in proc.stderr


def test_bridge_stats_carry_header_cosmology(tmp_path: Path) -> None:
    # Rust sets SnapshotMeta.cosmology from these keys (CGS1 has no cosmology slot).
    import json

    path = tmp_path / "tng_cutout.hdf5"
    fx.write_fixture(str(path), "tng")
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--emit-stats", "--", str(path)],
        capture_output=True,
        check=True,
    )
    line = next(ln for ln in proc.stderr.decode().splitlines() if ln.startswith("CGS_STREAM_STATS:"))
    stats = json.loads(line.split(":", 1)[1])
    assert stats["comoving"] is True
    assert stats["hubble"] == fx.HUBBLE
    assert stats["omega_m"] == 0.3089
    assert stats["omega_lambda"] == 0.6911

    # A missing HubbleParam is defaulted for unit conversion but must not pose as header data.
    import h5py

    with h5py.File(path, "a") as f:
        del f["Header"].attrs["HubbleParam"]
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--emit-stats", "--", str(path)],
        capture_output=True,
        check=True,
    )
    line = next(ln for ln in proc.stderr.decode().splitlines() if ln.startswith("CGS_STREAM_STATS:"))
    assert json.loads(line.split(":", 1)[1])["hubble"] is None


def _cli_cells_loaded(path: Path, *opts: str) -> int:
    import json

    proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--emit-stats", *opts, "--", str(path)],
        capture_output=True,
        check=True,
    )
    line = next(ln for ln in proc.stderr.decode().splitlines() if ln.startswith("CGS_STREAM_STATS:"))
    return json.loads(line.split(":", 1)[1])["cells_loaded"]


def test_bridge_cli_accepts_negative_center_and_bbox_as_separate_tokens(tmp_path: Path) -> None:
    # #1412: argparse read "--center -1,2,3" as an unknown option. Crops are in physical kpc.
    path = tmp_path / "tng_cutout.hdf5"
    fx.write_fixture(str(path), "tng")
    exp = _expected("tng")
    cell0 = exp["pos_kpc"][0]
    box_kpc = fx.BOX_CKPC_H * exp["a"] / exp["h"]
    step_kpc = 10.0 * exp["a"] / exp["h"]

    # The periodic image of cell 0 one box length down is all-negative. A radius just above the
    # grid step keeps cell 0 and its 3 face neighbours; the next cells are sqrt(2) steps away.
    center = ",".join(repr(float(c)) for c in cell0 - box_kpc)
    assert center.startswith("-")
    assert _cli_cells_loaded(path, "--center", center, "--radius", repr(1.05 * step_kpc)) == 4

    # A box from a negative minimum to just past cell 0 holds only cell 0.
    hi = cell0 + 0.5 * step_kpc
    bbox = ",".join(["-1", "-1", "-1", *(repr(float(v)) for v in hi)])
    assert _cli_cells_loaded(path, "--bbox", bbox) == 1


def test_attach_signed_lists_only_rewrites_number_lists() -> None:
    attach = _load_bridge()._attach_signed_lists
    opts = ("--center", "--bbox")
    assert attach(["--center", "-1,2,3", "--radius", "5"], opts) == ["--center=-1,2,3", "--radius", "5"]
    assert attach(["--bbox", "-.5,-1e-3,-inf,1,2,3"], opts) == ["--bbox=-.5,-1e-3,-inf,1,2,3"]
    # Positive values, a missing value followed by another flag, and anything after "--" are untouched.
    assert attach(["--center", "1,2,3"], opts) == ["--center", "1,2,3"]
    assert attach(["--center", "--radius", "5"], opts) == ["--center", "--radius", "5"]
    assert attach(["--", "--center", "-1,2,3"], opts) == ["--", "--center", "-1,2,3"]
    assert attach(["--max-cells", "-1,2,3"], opts) == ["--max-cells", "-1,2,3"]


def test_bridge_fire_without_helium_falls_back_to_default_xh(tmp_path: Path) -> None:
    # A GIZMO file with an empty He column (Metallicity[:, 1] = 0) must not get X_H = 1 - Z ~ 0.99.
    import h5py

    path = tmp_path / "fire_nohe_cutout.hdf5"
    fx.write_fixture(str(path), "fire")
    with h5py.File(path, "r+") as f:
        f["PartType0/Metallicity"][:, 1] = 0.0
    _meta, arrays, _stars, _stats = _load_bridge().load_parttype0_multifile(str(path))
    exp = _expected("tng")  # TNG expectations use X_H = XH_DEFAULT

    np.testing.assert_allclose(arrays["nh_cm3"], exp["nh"], rtol=1e-5)
    np.testing.assert_allclose(arrays["temp_k"], exp["temp"], rtol=1e-5)
    np.testing.assert_allclose(arrays["ne_cm3"], exp["nh"] * fx.fixture_fields()["ElectronAbundance"], rtol=1e-5)


def test_hdf5_bridge_strict_json_sanitizes_nan_and_inf() -> None:
    import json

    bridge = _load_bridge()
    payload = {
        "nan_val": float("nan"),
        "pos_inf": float("inf"),
        "neg_inf": float("-inf"),
        "np_nan": np.float64("nan"),
        "np_arr": np.array([1.5, np.nan, np.inf, -2.0]),
        "nested": {"ok": 42, "bad": [float("nan"), "keep"]},
    }
    raw = bridge._dumps_strict_json(payload)
    assert "NaN" not in raw
    assert "Infinity" not in raw
    parsed = json.loads(raw)
    assert parsed["nan_val"] is None
    assert parsed["pos_inf"] is None
    assert parsed["neg_inf"] is None
    assert parsed["np_nan"] is None
    assert parsed["np_arr"] == [1.5, None, None, -2.0]
    assert parsed["nested"] == {"ok": 42, "bad": [None, "keep"]}


def test_bridge_ramses_hydro_only_hdf5_physical_units(tmp_path: Path) -> None:
    """Converted RAMSES HDF5 with only /hydro attrs (no Gadget Header/Unit*) must use
    physical CGS /hydro units without Gadget a/h rescaling and still emit cosmology."""
    import json
    import h5py

    bridge = _load_bridge()
    path = tmp_path / "ramses_hydro_only.hdf5"
    unit_l = 50.0 * bridge.UNIT_LENGTH_CM  # 50 kpc physical
    unit_d = 2.0e-24
    unit_v = 2.0e7  # 200 km/s
    unit_t = unit_l / unit_v
    aexp = 0.5
    rho_code = np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float32)
    u_code = np.array([1.5, 3.0, 4.5, 6.0], dtype=np.float32)
    mass_code = np.array([0.01, 0.02, 0.03, 0.04], dtype=np.float32)
    coords = np.array([[0.0, 0.0, 0.0], [0.5, 0.0, 0.0], [0.0, 0.5, 0.0], [0.5, 0.5, 0.5]], dtype=np.float32)
    vels = np.array([[0.5, 0.0, 0.0], [-0.5, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]], dtype=np.float32)
    met = np.full(4, 0.5 * Z_SUN, dtype=np.float32)

    with h5py.File(path, "w") as f:
        hydro = f.create_group("hydro")
        hydro.attrs["boxlen"] = 1.0
        hydro.attrs["aexp"] = aexp
        hydro.attrs["H0"] = 67.74
        hydro.attrs["omega_m"] = 0.3089
        hydro.attrs["omega_l"] = 0.6911
        hydro.attrs["unit_l"] = unit_l
        hydro.attrs["unit_d"] = unit_d
        hydro.attrs["unit_t"] = unit_t
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=coords)
        pt0.create_dataset("Velocities", data=vels)
        pt0.create_dataset("Density", data=rho_code)
        pt0.create_dataset("InternalEnergy", data=u_code)
        pt0.create_dataset("Masses", data=mass_code)
        pt0.create_dataset("Metallicity", data=met)

    meta, arrays, _stars, stats = bridge.load_parttype0_multifile(str(path))
    assert meta["code_type"] == 6
    assert meta["redshift"] == pytest.approx(1.0)
    assert meta["box_size_kpc"] == pytest.approx(50.0)
    assert stats["comoving"] is True
    assert stats["hubble"] == pytest.approx(0.6774)
    assert stats["omega_m"] == pytest.approx(0.3089)
    assert stats["omega_lambda"] == pytest.approx(0.6911)

    # Physical displacements: 0.5 * 50 kpc = 25 kpc (no a/h scaling!).
    pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1).astype(np.float64)
    assert np.linalg.norm(pos[1] - pos[0]) == pytest.approx(25.0, rel=1e-5)

    # Physical densities: rho_code * unit_d * X_H / m_p (no h^2/a^3 scaling!).
    want_nh = rho_code.astype(np.float64) * unit_d * bridge.XH_DEFAULT / M_P
    np.testing.assert_allclose(arrays["nh_cm3"], want_nh, rtol=1e-5)

    # Physical masses: mass_code * (unit_d * unit_l^3) / Msun (no 1/h scaling!).
    unit_m_g = unit_d * (unit_l ** 3)
    want_m = mass_code.astype(np.float64) * unit_m_g / bridge.MSUN_G
    np.testing.assert_allclose(arrays["mass_msun"], want_m, rtol=1e-5)

    # Velocities: 200 km/s difference (no sqrt(a) scaling!).
    vel = np.stack([arrays["vx_kms"], arrays["vy_kms"], arrays["vz_kms"]], axis=1).astype(np.float64)
    assert np.linalg.norm(vel[1] - vel[0]) == pytest.approx(200.0, rel=1e-5)

    # CLI stats propagation
    proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--emit-stats", "--", str(path)],
        capture_output=True,
        check=True,
    )
    line = next(ln for ln in proc.stderr.decode().splitlines() if ln.startswith("CGS_STREAM_STATS:"))
    cli_stats = json.loads(line.split(":", 1)[1])
    assert cli_stats["comoving"] is True
    assert cli_stats["hubble"] == pytest.approx(0.6774)


def test_uncropped_auto_centering_ignores_nan_density(tmp_path: Path) -> None:
    """Uncropped auto-centering (n >= 100) must ignore NaN Density cells rather than anchoring on them."""
    import h5py

    path = tmp_path / "nan_density_center.hdf5"
    rng = np.random.default_rng(42)
    n_dense = 40
    n_bg = 80
    # Dense clump near (20, 20, 20); diffuse gas near (20..30); 1 corrupt NaN cell at (950, 950, 950).
    coords_dense = 20.0 + rng.normal(0.0, 0.2, (n_dense, 3))
    coords_bg = 20.0 + rng.uniform(-5.0, 5.0, (n_bg, 3))
    coords_nan = np.array([[950.0, 950.0, 950.0]])
    coords = np.vstack([coords_dense, coords_bg, coords_nan]).astype(np.float32)
    n = coords.shape[0]
    rho = np.concatenate([
        np.full(n_dense, 1.0e-2, dtype=np.float32),
        np.full(n_bg, 1.0e-6, dtype=np.float32),
        np.array([np.nan], dtype=np.float32),
    ])

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = 1000.0
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 1.0
        hdr.attrs["ComovingIntegrationOn"] = 0
        hdr.attrs["Compactify_Version"] = 1
        hdr.attrs["UnitLength_in_cm"] = _load_bridge().UNIT_LENGTH_CM
        hdr.attrs["UnitMass_in_g"] = _load_bridge().UNIT_MASS_G
        hdr.attrs["UnitVelocity_in_cm_per_s"] = _load_bridge().UNIT_VEL_CMS
        hdr.attrs["NumPart_ThisFile"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.int64)
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=coords)
        pt0.create_dataset("Density", data=rho)
        pt0.create_dataset("InternalEnergy", data=np.full(n, 100.0, dtype=np.float32))
        pt0.create_dataset("Masses", data=np.full(n, 1.0e-5, dtype=np.float32))
        pt0.create_dataset("Metallicity", data=np.full(n, 0.0127, dtype=np.float32))
        pt0.create_dataset("SmoothingLength", data=np.full(n, 1.0, dtype=np.float32))

    meta, _arrays, _stars, _stats = _load_bridge().load_parttype0_multifile(str(path))
    center = np.asarray(meta["center_kpc"], dtype=np.float64)
    assert np.all(np.isfinite(center))
    assert np.linalg.norm(center - np.array([20.0, 20.0, 20.0])) < 1.5, f"centered on NaN outlier: {center}"


def test_xh_validity_floor_matches_rust_0_1(tmp_path: Path) -> None:
    """Bridge accepts X_H in (0.1, 1.0] (e.g. 0.25) matching Rust snapshot.rs:867, and falls back <= 0.1."""
    import h5py

    path = tmp_path / "fire_low_xh.hdf5"
    fx.write_fixture(str(path), "fire")
    with h5py.File(path, "r+") as f:
        met = f["PartType0/Metallicity"][:]
        # Row 0: Z=0.05, He=0.70 -> X_H = 0.25 (must be preserved, > 0.1)
        met[0, 0] = 0.05
        met[0, 1] = 0.70
        # Row 1: Z=0.05, He=0.90 -> X_H = 0.05 (<= 0.1, must fall back to XH_DEFAULT=0.76)
        met[1, 0] = 0.05
        met[1, 1] = 0.90
        f["PartType0/Metallicity"][:] = met

    br = _load_bridge()
    _meta, arrays, _stars, _stats = br.load_parttype0_multifile(str(path))
    np.testing.assert_allclose(arrays["elem_h_frac"][0], 0.25, rtol=1e-6)
    np.testing.assert_allclose(arrays["elem_h_frac"][1], br.XH_DEFAULT, rtol=1e-6)

    u_len, u_mass, _ = fx.units("fire")
    a = 1.0 / (1.0 + fx.REDSHIFT)
    h = fx.HUBBLE
    fields = fx.fixture_fields()
    rho0 = fields["Density"][0] * u_mass / (u_len**3) * (h**2) / (a**3)
    rho1 = fields["Density"][1] * u_mass / (u_len**3) * (h**2) / (a**3)
    np.testing.assert_allclose(arrays["nh_cm3"][0], rho0 * 0.25 / br.PROTON_MASS_G, rtol=1e-5)
    np.testing.assert_allclose(arrays["nh_cm3"][1], rho1 * br.XH_DEFAULT / br.PROTON_MASS_G, rtol=1e-5)


def test_build_cgs_idx_and_cli_build_index(tmp_path: Path) -> None:
    import json
    import struct

    h5_path = tmp_path / "tng_idx.hdf5"
    idx_path = tmp_path / "tng_idx.hdf5.cgs-idx"
    fx.write_fixture(str(h5_path), "tng")

    proc = subprocess.run(
        [
            sys.executable,
            str(BRIDGE),
            "--build-index",
            str(idx_path),
            "--brick-cells",
            "16",
            "--",
            str(h5_path),
        ],
        capture_output=True,
        check=True,
    )
    summary = json.loads(proc.stdout.decode())
    assert summary["total_cells"] == fx.N_CELLS
    assert summary["brick_count"] == 4
    assert summary["shard_count"] == 1
    assert idx_path.is_file()

    raw = idx_path.read_bytes()
    magic, ver, n_shards, n_bricks, n_cells = struct.unpack_from("<4sIIIQ", raw, 0)
    assert magic == b"CGSI"
    assert ver == 2
    assert n_shards == 1
    assert n_bricks == 4
    assert n_cells == fx.N_CELLS

    exp = _expected("tng")
    np.testing.assert_allclose(summary["domain_min"], np.min(exp["pos_kpc"], axis=0), rtol=1e-5)
    np.testing.assert_allclose(summary["domain_max"], np.max(exp["pos_kpc"], axis=0), rtol=1e-5)


def test_unix_socket_streaming_and_error_handling(tmp_path: Path) -> None:
    import socket
    import threading

    h5_path = tmp_path / "tng_sock.hdf5"
    fx.write_fixture(str(h5_path), "tng")

    # Non-existent socket must exit cleanly with status 1 and ERROR: on stderr (no traceback).
    bad_sock = tmp_path / "missing.sock"
    bad_proc = subprocess.run(
        [sys.executable, str(BRIDGE), "--unix-socket", str(bad_sock), "--", str(h5_path)],
        capture_output=True,
    )
    assert bad_proc.returncode == 1
    err_txt = bad_proc.stderr.decode()
    assert "ERROR:" in err_txt
    assert "Traceback" not in err_txt

    if not hasattr(socket, "AF_UNIX"):
        return

    sock_path = tmp_path / "cgs1.sock"
    received: list[bytes] = []
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(sock_path))
    srv.listen(1)

    def _accept() -> None:
        conn, _ = srv.accept()
        with conn:
            chunks = []
            while True:
                buf = conn.recv(65536)
                if not buf:
                    break
                chunks.append(buf)
            received.append(b"".join(chunks))

    t = threading.Thread(target=_accept, daemon=True)
    t.start()
    try:
        proc = subprocess.run(
            [sys.executable, str(BRIDGE), "--unix-socket", str(sock_path), "--", str(h5_path)],
            capture_output=True,
            check=True,
        )
        assert proc.stdout == b""
    finally:
        t.join(timeout=5.0)
        srv.close()

    assert len(received) == 1
    assert received[0][:4] == b"CGS1"


def test_discover_shards_and_athena_options_reject_escaping_symlinks(tmp_path: Path) -> None:
    import json

    br = _load_bridge()
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()

    # 1. Symlinked shard inside snapdir escaping to outside/ is excluded during directory/sibling scan,
    #    and rejected with PermissionError if passed directly.
    snapdir = allowed / "snapdir_001"
    snapdir.mkdir()
    s0 = snapdir / "snap_001.0.hdf5"
    fx.write_fixture(str(s0), "tng")
    secret_h5 = outside / "secret.hdf5"
    fx.write_fixture(str(secret_h5), "tng")
    esc_shard = snapdir / "snap_001.1.hdf5"
    esc_shard.symlink_to(secret_h5)

    shards_dir, _ = br.discover_hdf5_shards(str(snapdir))
    assert shards_dir == [str(s0)]
    shards_file, _ = br.discover_hdf5_shards(str(s0))
    assert shards_file == [str(s0)]
    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        br.discover_hdf5_shards(str(esc_shard))

    # 2. Symlinked athena_units.json escaping to outside/
    athena_dir = allowed / "athena_run"
    athena_dir.mkdir()
    dump = athena_dir / "dump.0000.athdf"
    dump.write_bytes(b"")
    secret_json = outside / "secret.json"
    secret_json.write_text(json.dumps({"SECRET_KEY": "leaked"}), encoding="utf-8")
    (athena_dir / "athena_units.json").symlink_to(secret_json)

    with pytest.raises(PermissionError, match="escaping snapshot directory"):
        br._athena_options(str(dump))


def test_discover_hdf5_shards_rejects_gaps_duplicates_and_matches_rust_rules(tmp_path: Path) -> None:
    """discover_hdf5_shards enforces missing/duplicate shard checks, merges .hdf5/.h5, and confines symlinks."""
    import os
    import pytest

    br = _load_bridge()

    # 1. Interior missing shard [0, 1, 3] rejected for both directory and file path
    gappy = tmp_path / "gappy"
    gappy.mkdir()
    for idx in (0, 1, 3):
        (gappy / f"snap_099.{idx}.hdf5").write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    with pytest.raises(ValueError, match="missing shard"):
        br.discover_hdf5_shards(str(gappy))
    with pytest.raises(ValueError, match="missing shard"):
        br.discover_hdf5_shards(str(gappy / "snap_099.0.hdf5"))

    # 2. Duplicate shard index (.1.hdf5 + .01.hdf5) rejected
    duped = tmp_path / "duped"
    duped.mkdir()
    for name in ("snap_099.0.hdf5", "snap_099.1.hdf5", "snap_099.01.hdf5"):
        (duped / name).write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    with pytest.raises(ValueError, match="two files for shard 1"):
        br.discover_hdf5_shards(str(duped))

    # 3. Leading missing shard [1, 2] rejected
    no_zero = tmp_path / "no_zero"
    no_zero.mkdir()
    for idx in (1, 2):
        (no_zero / f"snap_099.{idx}.hdf5").write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    with pytest.raises(ValueError, match="missing shard"):
        br.discover_hdf5_shards(str(no_zero))

    # 4. Mixed .hdf5/.h5 merged, dotfiles and escaping symlinks ignored
    mixed = tmp_path / "mixed"
    outside = tmp_path / "outside"
    mixed.mkdir()
    outside.mkdir()
    s0 = mixed / "snap_050.0.hdf5"
    s1 = mixed / "snap_050.1.h5"
    s0.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    s1.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    (mixed / ".hidden.0.hdf5").write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    (mixed / ".hidden.1.hdf5").write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    ext = outside / "secret.hdf5"
    ext.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    os.symlink(ext, mixed / "snap_050.2.hdf5")

    shards_dir, _ = br.discover_hdf5_shards(str(mixed))
    shards_file, _ = br.discover_hdf5_shards(str(s0))
    assert shards_dir == [str(s0), str(s1)]
    assert shards_file == [str(s0), str(s1)]


def test_spherical_crop_keeps_crop_radius_separate_and_cgs1_writes_origin_and_crop(tmp_path: Path):
    import io
    import struct

    h5py = pytest.importorskip("h5py")
    bridge = _load_bridge()

    path = tmp_path / "cropped_box.hdf5"
    rng = np.random.default_rng(7)
    n = 64
    coords = rng.uniform(450.0, 550.0, size=(n, 3)).astype(np.float32)
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = 1000.0
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 1.0
        hdr.attrs["Omega0"] = 0.3
        hdr.attrs["OmegaLambda"] = 0.7
        hdr.attrs["UnitLength_in_cm"] = 3.085677581491367e21
        hdr.attrs["UnitMass_in_g"] = 1.0e10 * bridge.MSUN_G
        hdr.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=coords)
        pt0.create_dataset("Velocities", data=np.zeros((n, 3), dtype=np.float32))
        pt0.create_dataset("Density", data=np.full(n, 1e-6, dtype=np.float32))
        pt0.create_dataset("InternalEnergy", data=np.full(n, 200.0, dtype=np.float32))
        pt0.create_dataset("Masses", data=np.full(n, 1e-5, dtype=np.float32))

    meta, arrays, stars, _stats = bridge.load_parttype0_multifile(
        str(path), center_kpc=(500.0, 500.0, 500.0), radius_kpc=60.0
    )
    assert not meta.get("periodic")
    assert meta["crop_radius_kpc"] == pytest.approx(60.0)
    assert meta["box_size_kpc"] == pytest.approx(1000.0)

    buf = io.BytesIO()
    meta_with_origin = dict(meta)
    meta_with_origin["periodic_origin_kpc"] = (-500.0, -500.0, -500.0)
    bridge.write_cgs1(buf, meta_with_origin, arrays, stars)
    raw = buf.getvalue()
    flags = struct.unpack_from("<I", raw, 4 + 4 + 8 + 6 * 8 + 4)[0]
    assert flags & bridge.CGS1_FLAG_CROP_RADIUS
    assert flags & bridge.CGS1_FLAG_PERIODIC_ORIGIN
    # Last 32 bytes are 3*f64 periodic_origin_kpc + 1*f64 crop_radius_kpc
    ox, oy, oz, cr = struct.unpack("<4d", raw[-32:])
    assert (ox, oy, oz) == pytest.approx((-500.0, -500.0, -500.0))
    assert cr == pytest.approx(60.0)


def _write_subkpc_ism_hdf5(
    path: Path,
    box_kpc: float | None = 0.06,
    coords_kpc: np.ndarray | None = None,
) -> None:
    h5py = pytest.importorskip("h5py")
    bridge = _load_bridge()
    if coords_kpc is None:
        g = np.linspace(0.01, 0.05, 4, dtype=np.float32)
        xg, yg, zg = np.meshgrid(g, g, g, indexing="ij")
        coords_kpc = np.stack([xg.reshape(-1), yg.reshape(-1), zg.reshape(-1)], axis=1)
    n = coords_kpc.shape[0]
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        if box_kpc is not None:
            hdr.attrs["BoxSize"] = box_kpc
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 1.0
        hdr.attrs["ComovingIntegrationOn"] = 0
        hdr.attrs["UnitLength_in_cm"] = bridge.UNIT_LENGTH_CM
        hdr.attrs["UnitMass_in_g"] = bridge.UNIT_MASS_G
        hdr.attrs["UnitVelocity_in_cm_per_s"] = bridge.UNIT_VEL_CMS
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=coords_kpc)
        pt0.create_dataset("Velocities", data=np.zeros((n, 3), dtype=np.float32))
        pt0.create_dataset("Density", data=np.full(n, 1e-6, dtype=np.float32))
        pt0.create_dataset("InternalEnergy", data=np.full(n, 100.0, dtype=np.float32))
        pt0.create_dataset("Masses", data=np.full(n, 1e-8, dtype=np.float32))


def test_subkpc_ism_box_preserves_view_extent_and_rvir_without_1kpc_floor(tmp_path: Path) -> None:
    import io
    import struct

    bridge = _load_bridge()

    # 1. Full 60 pc (0.06 kpc) periodic ISM box
    p_full = tmp_path / "ism_60pc.hdf5"
    _write_subkpc_ism_hdf5(p_full, box_kpc=0.06)
    meta, arrays, stars, _ = bridge.load_parttype0_multifile(str(p_full))
    assert meta["box_size_kpc"] == pytest.approx(0.06)
    assert meta["view_extent_kpc"] == pytest.approx(0.06)
    assert 0.0 < meta["rvir_kpc"] < 0.06

    # CGS1 header preserves sub-kpc box_size_kpc and rvir_kpc
    buf = io.BytesIO()
    bridge.write_cgs1(buf, meta, arrays, stars)
    _magic, _ver, _n, _z, cgs_box, _cx, _cy, _cz, cgs_rvir, _code, _flags = struct.unpack_from(
        "<4sIQddddddII", buf.getvalue(), 0
    )
    assert cgs_box == pytest.approx(0.06)
    assert cgs_rvir == pytest.approx(meta["rvir_kpc"])

    # 2. Sub-kpc spherical radius crop (25 pc) and bbox crop (30 pc) on a boxless 0.10 kpc ISM volume
    p_boxless = tmp_path / "ism_boxless.hdf5"
    g = np.linspace(-0.05, 0.05, 5, dtype=np.float32)
    xg, yg, zg = np.meshgrid(g, g, g, indexing="ij")
    coords = np.stack([xg.reshape(-1), yg.reshape(-1), zg.reshape(-1)], axis=1)
    _write_subkpc_ism_hdf5(p_boxless, box_kpc=None, coords_kpc=coords)

    meta_boxless, *_ = bridge.load_parttype0_multifile(str(p_boxless))
    assert meta_boxless["center_kpc"] == pytest.approx((0.0, 0.0, 0.0), abs=1e-6)
    assert meta_boxless["box_size_kpc"] == pytest.approx(2.0 * np.sqrt(3.0) * 0.05, rel=1e-5)
    assert 0.05 < meta_boxless["box_size_kpc"] < 0.25
    assert meta_boxless["view_extent_kpc"] == pytest.approx(meta_boxless["box_size_kpc"])
    assert 0.0 < meta_boxless["rvir_kpc"] < 0.25

    meta_rad, *_ = bridge.load_parttype0_multifile(
        str(p_boxless), center_kpc=(0.0, 0.0, 0.0), radius_kpc=0.025
    )
    assert meta_rad["box_size_kpc"] == pytest.approx(0.05)
    assert meta_rad["view_extent_kpc"] == pytest.approx(0.05)
    assert 0.0 < meta_rad["rvir_kpc"] <= 0.025 * 0.85 + 1e-9

    meta_bbox, *_ = bridge.load_parttype0_multifile(
        str(p_boxless), bbox=(-0.015, -0.015, -0.015, 0.015, 0.015, 0.015)
    )
    assert meta_bbox["box_size_kpc"] == pytest.approx(0.03)
    assert meta_bbox["view_extent_kpc"] == pytest.approx(0.03)
    assert 0.0 < meta_bbox["rvir_kpc"] <= 0.03 * 0.35 + 1e-9


@pytest.mark.parametrize("bad_radius", [0.0, -0.1, float("nan"), float("inf")])
def test_hdf5_bridge_rejects_nonpositive_or_nonfinite_radius(tmp_path: Path, bad_radius: float) -> None:
    bridge = _load_bridge()
    p = tmp_path / "ism_60pc.hdf5"
    _write_subkpc_ism_hdf5(p, box_kpc=0.06)
    with pytest.raises(ValueError, match="radius_kpc"):
        bridge.load_parttype0_multifile(str(p), center_kpc=(0.03, 0.03, 0.03), radius_kpc=bad_radius)


def test_hdf5_bridge_rejects_invalid_bbox_center_and_negative_boxsize(tmp_path: Path) -> None:
    bridge = _load_bridge()
    p = tmp_path / "ism_60pc.hdf5"
    _write_subkpc_ism_hdf5(p, box_kpc=0.06)

    # Zero-extent bbox (both CLI-style string parsing and direct API)
    with pytest.raises(ValueError, match="extent must be finite and positive"):
        bridge.load_parttype0_multifile(str(p), bbox=(0.02, 0.02, 0.02, 0.02, 0.02, 0.02))
    with pytest.raises(ValueError, match="finite"):
        bridge._parse_bbox("0,0,0,nan,1,1")
    with pytest.raises(ValueError, match="finite"):
        bridge.load_parttype0_multifile(str(p), center_kpc=(float("nan"), 0.0, 0.0))

    # CLI rejects --radius <= 0 and nan
    for bad_cli_r in ("0", "-1", "nan"):
        proc = subprocess.run(
            [sys.executable, str(BRIDGE), str(p), "--radius", bad_cli_r],
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 1
        assert "radius_kpc" in proc.stderr

    # Negative Header BoxSize rejected
    p_neg_box = tmp_path / "neg_box.hdf5"
    _write_subkpc_ism_hdf5(p_neg_box, box_kpc=-1.0)
    with pytest.raises(ValueError, match="BoxSize"):
        bridge.load_parttype0_multifile(str(p_neg_box))

    # Bool radius_kpc rejected
    with pytest.raises(ValueError, match="radius_kpc"):
        bridge._validate_radius_kpc(True)


@pytest.mark.parametrize(
    "bad_span",
    [
        (1.0, float("nan"), 1.0),
        (1.0, 1.0, float("nan")),
        (float("nan"), 1.0, 1.0),
        (1.0, -5.0, 1.0),
        (1.0, 1.0, -5.0),
        (1.0, float("inf"), 1.0),
        (1.0, 1.0, float("-inf")),
        (0.0, 0.0, 0.0),
        (1.0, 2.0),
    ],
)
def test_validate_bbox_extent_kpc_rejects_nonfinite_or_negative_on_any_axis(bad_span) -> None:
    bridge = _load_bridge()
    with pytest.raises(ValueError, match="Invalid bbox"):
        bridge._validate_bbox_extent_kpc(bad_span)


def test_periodic_bbox_overflow_nan_span_is_rejected(tmp_path: Path) -> None:
    bridge = _load_bridge()
    p = tmp_path / "ism_60pc.hdf5"
    _write_subkpc_ism_hdf5(p, box_kpc=0.06)
    with pytest.raises(ValueError, match="Invalid bbox"):
        bridge.load_parttype0_multifile(
            str(p), bbox=(0.01, 1e308, 0.01, 0.04, -1e308, 0.04)
        )


@pytest.mark.parametrize(
    "bad_box",
    [
        float("nan"),
        float("inf"),
        float("-inf"),
        -1.0,
        np.array([0.06, float("nan"), 0.06]),
        np.array([0.06, -1.0, 0.06]),
    ],
)
def test_hdf5_bridge_rejects_nonfinite_or_negative_boxsize(tmp_path: Path, bad_box) -> None:
    bridge = _load_bridge()
    p = tmp_path / "bad_box.hdf5"
    _write_subkpc_ism_hdf5(p, box_kpc=bad_box)
    with pytest.raises(ValueError, match="BoxSize"):
        bridge.load_parttype0_multifile(str(p))


@pytest.mark.parametrize("bad_boxlen", [float("nan"), float("inf"), float("-inf"), -1.0])
def test_hdf5_bridge_rejects_nonfinite_or_negative_hydro_boxlen(tmp_path: Path, bad_boxlen: float) -> None:
    h5py = pytest.importorskip("h5py")
    bridge = _load_bridge()
    p = tmp_path / "bad_ramses_boxlen.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 1.0
        hdr.attrs["ComovingIntegrationOn"] = 0
        hydro = f.create_group("hydro")
        hydro.attrs["unit_l"] = bridge.UNIT_LENGTH_CM
        hydro.attrs["unit_d"] = 1e-24
        hydro.attrs["unit_t"] = 1e14
        hydro.attrs["boxlen"] = bad_boxlen
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=np.zeros((4, 3), dtype=np.float32))
        pt0.create_dataset("Velocities", data=np.zeros((4, 3), dtype=np.float32))
        pt0.create_dataset("Density", data=np.full(4, 1e-24, dtype=np.float32))
        pt0.create_dataset("InternalEnergy", data=np.full(4, 100.0, dtype=np.float32))
        pt0.create_dataset("Masses", data=np.full(4, 1e-8, dtype=np.float32))
    with pytest.raises(ValueError, match="boxlen"):
        bridge.load_parttype0_multifile(str(p))


def test_zero_boxsize_disables_periodic_with_zero_warning(tmp_path: Path) -> None:
    bridge = _load_bridge()
    p = tmp_path / "zero_box.hdf5"
    _write_subkpc_ism_hdf5(p, box_kpc=0.0)
    meta, _arr, _stars, stats = bridge.load_parttype0_multifile(str(p))
    assert 0.0 < meta["box_size_kpc"] < 0.2
    assert any("BoxSize is 0" in w for w in stats["unit_warnings"])
    with pytest.raises(ValueError, match="non-periodic bbox"):
        bridge.load_parttype0_multifile(str(p), bbox=(0.04, 0.01, 0.01, 0.01, 0.04, 0.04))


