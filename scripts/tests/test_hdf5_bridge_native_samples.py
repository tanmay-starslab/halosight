"""Native-load defects in scripts/hdf5_mmap_bridge.py: a cell budget must conserve extensive
totals (stride) or say that it cannot (blocks), and an uncropped cosmological box is periodic."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
h5py = pytest.importorskip("h5py")

BRIDGE = Path(__file__).resolve().parent.parent / "hdf5_mmap_bridge.py"
MSUN_PER_UNIT = 1.989e43 / 1.988409870698051e33  # the fixture's UnitMass_in_g in the bridge's Msun


@pytest.fixture(scope="module")
def br():
    spec = importlib.util.spec_from_file_location("hdf5_mmap_bridge", BRIDGE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write(path, n, box, *, comoving=0, chunks=None, n_stars=0, seed=7, star_chunks=None):
    """kpc / 1e10 Msun / km/s, z = 0, h = 1. Masses, SFR and star masses vary from row to row."""
    rng = np.random.default_rng(seed)
    gas_m = rng.uniform(0.5e-5, 1.5e-5, n)
    sfr = rng.uniform(0.0, 2.0, n)
    star_m = rng.uniform(0.5e-6, 1.5e-6, n_stars)
    kw = {"chunks": (chunks,), "compression": "gzip"} if chunks else {}
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        for k, v in {
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 1.0,
            "Omega0": 0.3,
            "OmegaLambda": 0.7,
            "BoxSize": box,
            "ComovingIntegrationOn": comoving,
            "UnitLength_in_cm": 3.085678e21,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
            "NumPart_ThisFile": np.array([n, 0, 0, 0, n_stars, 0], dtype=np.int64),
            "NumPart_Total": np.array([n, 0, 0, 0, n_stars, 0], dtype=np.int64),
            "MassTable": np.zeros(6),
        }.items():
            hdr.attrs[k] = v
        g = f.create_group("PartType0")
        g.create_dataset(
            "Coordinates",
            data=rng.uniform(0.0, box, (n, 3)),
            **({"chunks": (chunks, 3), "compression": "gzip"} if chunks else {}),
        )
        g.create_dataset("Density", data=rng.uniform(1e-7, 1e-5, n), **kw)
        g.create_dataset("InternalEnergy", data=np.full(n, 100.0), **kw)
        g.create_dataset("Masses", data=gas_m, **kw)
        g.create_dataset("StarFormationRate", data=sfr, **kw)
        g.create_dataset("Velocities", data=rng.normal(0.0, 50.0, (n, 3)))
        if n_stars:
            s = f.create_group("PartType4")
            star_kw = {"chunks": (star_chunks, 3), "compression": "gzip"} if star_chunks else {}
            s.create_dataset("Coordinates", data=rng.uniform(0.0, box, (n_stars, 3)), **star_kw)
            s.create_dataset("Velocities", data=rng.normal(0.0, 50.0, (n_stars, 3)))
            s.create_dataset("Masses", data=star_m)
    return gas_m.sum() * MSUN_PER_UNIT, sfr.sum(), star_m.sum() * MSUN_PER_UNIT


def _total(a) -> float:
    return float(np.sum(np.asarray(a, dtype=np.float64)))


def test_stride_conserves_gas_mass_and_sfr_and_leaves_intensive_fields(br, tmp_path: Path) -> None:
    n, budget = 120_000, 9_000  # ceil stride 14, as the 13x to 15x loads of the audit
    path = tmp_path / "box.hdf5"
    m_true, sfr_true, _ = _write(path, n, 800.0)
    _, full, _, full_stats = br.load_parttype0_multifile(str(path))
    _, sub, _, stats = br.load_parttype0_multifile(str(path), max_cells=budget)

    assert full_stats["sampling"] == "full" and full_stats["extensive_rescaled"] is False
    assert _total(full["mass_msun"]) == pytest.approx(m_true, rel=1e-4)
    assert stats["sampling"] == "stride" and stats["extensive_rescaled"] is True
    k = stats["stride_factor"]
    assert k == pytest.approx(n / sub["x_kpc"].size) and 13.0 < k <= 14.0
    # Totals of the full set, to the sampling error of 8,572 random rows (was 1/k = 0.071).
    assert _total(sub["mass_msun"]) == pytest.approx(m_true, rel=0.01)
    assert _total(sub["sfr_msun_yr"]) == pytest.approx(sfr_true, rel=0.02)
    # Intensive fields are the file's values for the kept rows, not scaled.
    assert float(sub["nh_cm3"].max()) <= float(full["nh_cm3"].max())
    assert float(np.median(sub["hsml_kpc"])) == pytest.approx(float(np.median(full["hsml_kpc"])), rel=0.05)
    assert any("multiplied by the stride" in w for w in stats["unit_warnings"]), stats["unit_warnings"]


def test_block_sampling_is_not_rescaled_and_says_so(br, tmp_path: Path) -> None:
    n, budget = 200_000, 2_000  # step 100 > 16 on a gzip-chunked file: contiguous blocks
    path = tmp_path / "chunked.hdf5"
    _write(path, n, 800.0, chunks=4096)
    _, full, _, _ = br.load_parttype0_multifile(str(path))
    _, sub, _, stats = br.load_parttype0_multifile(str(path), max_cells=budget)

    assert stats["sampling"] == "blocks" and stats["extensive_rescaled"] is False
    assert stats["stride_factor"] > 16.0
    # The kept cells carry their own masses: nothing above the file's largest cell mass.
    assert float(sub["mass_msun"].max()) <= float(full["mass_msun"].max())
    assert any(w.startswith("NOT RESCALED") for w in stats["unit_warnings"]), stats["unit_warnings"]


def test_star_stride_conserves_stellar_mass_and_light(br, tmp_path: Path) -> None:
    n, n_stars, budget = 20_000, 60_000, 9_000  # star stride ceil(60000 / 9000) = 7
    path = tmp_path / "stars.hdf5"
    _, _, mstar_true = _write(path, n, 800.0, n_stars=n_stars)
    _, _, full_stars, full_stats = br.load_parttype0_multifile(str(path))
    _, _, stars, stats = br.load_parttype0_multifile(str(path), max_cells=budget)

    assert full_stats["star_stride_factor"] is None and full_stats["star_sampling"] is None
    assert stats["star_sampling"] == "stride"
    assert _total(full_stars["mass_msun"]) == pytest.approx(mstar_true, rel=1e-4)
    assert stats["star_stride_factor"] == pytest.approx(7.0)  # the weight each kept star carries
    assert stars["x_kpc"].size == pytest.approx(n_stars / 7.0, rel=1e-3)
    assert _total(stars["mass_msun"]) == pytest.approx(mstar_true, rel=0.01)
    for band in ("lum_g", "lum_r", "lum_i"):
        assert _total(stars[band]) == pytest.approx(_total(full_stars[band]), rel=0.01)


def test_block_sampled_stars_are_not_rescaled_whatever_the_gas_does(br, tmp_path: Path) -> None:
    # The gas fits the budget; the stars are 100x over it in a gzip-chunked file.
    path = tmp_path / "starblocks.hdf5"
    _write(path, 2_000, 800.0, n_stars=200_000, star_chunks=4096)
    _, _, stars, stats = br.load_parttype0_multifile(str(path), max_cells=2_000)

    assert stats["sampling"] == "full" and stats["stride_factor"] is None
    assert stats["star_sampling"] == "blocks" and stats["star_stride_factor"] > 16.0
    # Kept stars carry their own mass: the fixture's largest is 1.5e-6 units.
    assert float(stars["mass_msun"].max()) <= 1.5e-6 * MSUN_PER_UNIT * 1.001
    assert any(w.startswith("NOT RESCALED: stars") for w in stats["unit_warnings"]), stats["unit_warnings"]


def test_uncropped_cosmological_box_is_periodic_in_the_file_axes(br, tmp_path: Path) -> None:
    box = 800.0
    path = tmp_path / "cosmo.hdf5"
    _write(path, 20_000, box, comoving=1)
    meta, arrays, _, _ = br.load_parttype0_multifile(str(path))

    assert meta["periodic"] is True
    assert meta["periodic_origin_kpc"] == pytest.approx((-0.5 * box,) * 3)
    assert meta["box_size_kpc"] == pytest.approx(box)
    assert np.allclose(np.array(meta["file_to_local_basis"]), np.eye(3))
    for ax in "xyz":  # minimum image about the centre the bridge chose
        assert float(np.abs(arrays[f"{ax}_kpc"]).max()) <= 0.5 * box * (1.0 + 1e-6)

    # A radius crop of the same file, and an isolated (non-comoving) run, are not periodic.
    cropped, _, _, _ = br.load_parttype0_multifile(str(path), radius_kpc=100.0)
    assert cropped["periodic"] is False and cropped["periodic_origin_kpc"] is None
    iso = tmp_path / "isolated.hdf5"
    _write(iso, 20_000, box, comoving=0)
    assert br.load_parttype0_multifile(str(iso))[0]["periodic"] is False
