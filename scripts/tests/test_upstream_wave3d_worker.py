"""Unit tests for scripts/upstream_wave3d_worker.py."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1] / "upstream_wave3d_worker.py"
TOOLKITS = ["galpy", "pyneb", "linetools", "pynbody", "trident-yt"]


def _run_worker(mode: str, toolkit: str, payload: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", mode, "--toolkit", toolkit],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def test_probe_reports_all_five_toolkits():
    for tk in TOOLKITS:
        out = _run_worker("probe", tk, {})
        assert out["toolkit"] == tk
        assert out["env_group"] in ("dyn", "cgm")
        assert isinstance(out["packages"], list) and len(out["packages"]) >= 1
        assert isinstance(out["upstream_available"], bool)


def test_inspect_csv_and_json():
    with tempfile.TemporaryDirectory() as tmp:
        csv_path = Path(tmp) / "orbits.csv"
        csv_path.write_text("r_kpc,vr_kms,vt_kms\n8.2,-11.1,232.2\n10.5,4.0,218.0\n", encoding="utf-8")
        out = _run_worker("inspect", "galpy", {"file_path": str(csv_path), "filename": "orbits.csv", "max_rows": 4})
        assert out["format"] == "csv"
        assert out["columns"] == ["r_kpc", "vr_kms", "vt_kms"]
        assert out["row_count"] == 2
        assert len(out["preview_rows"]) == 2

        tsv_path = Path(tmp) / "spec.tsv"
        tsv_path.write_text("wavelength\tflux\tsigma\n1215.5\t0.98\t0.02\n1215.7\t0.42\t0.02\n", encoding="utf-8")
        tout = _run_worker("inspect", "linetools", {"file_path": str(tsv_path), "filename": "spec.tsv", "max_rows": 4})
        assert tout["format"] == "tsv"
        assert tout["columns"] == ["wavelength", "flux", "sigma"]
        assert tout["row_count"] == 2

        json_path = Path(tmp) / "lines.json"
        json_path.write_text(json.dumps([{"o3_4363_5007": 0.0085, "s2_6731_6716": 0.85}]), encoding="utf-8")
        jout = _run_worker("inspect", "pyneb", {"file_path": str(json_path), "filename": "lines.json", "max_rows": 4})
        assert jout["format"] == "json"
        assert jout["row_count"] == 1


def test_inspect_hdf5_when_h5py_available():
    try:
        import h5py  # type: ignore
        import numpy as np  # type: ignore
    except Exception:
        return
    with tempfile.TemporaryDirectory() as tmp:
        h5_path = Path(tmp) / "snap.hdf5"
        with h5py.File(h5_path, "w") as hf:
            grp = hf.create_group("PartType0")
            grp.create_dataset("Density", data=np.array([1e-26, 2e-26], dtype=float))
        out = _run_worker("inspect", "pynbody", {"file_path": str(h5_path), "filename": "snap.hdf5", "max_rows": 4})
        assert out["format"] == "hdf5"
        assert "PartType0" in out["hdf5_groups"]
        assert "PartType0/Density" in out["columns"]


def test_run_returns_honest_provenance_for_all_five_toolkits():
    for tk in TOOLKITS:
        out = _run_worker("run", tk, {"params": {}})
        assert out["engine_mode"] in ("upstream", "analytical_preview")
        assert out["env_group"] in ("dyn", "cgm")
        if out["engine_mode"] == "upstream":
            assert out["upstream_available"] is True
            assert isinstance(out["result"], dict)
        else:
            assert out["result"] is None
            assert isinstance(out["warnings"], list) and len(out["warnings"]) >= 1


def test_pyneb_and_yt_uploaded_tables_when_installed():
    probe_pyneb = _run_worker("probe", "pyneb", {})
    if probe_pyneb["upstream_available"]:
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "neb_lines.csv"
            csv_path.write_text("o3_4363_5007,s2_6731_6716\n0.012,1.10\n", encoding="utf-8")
            out = _run_worker("run", "pyneb", {"file_path": str(csv_path), "params": {"primary_temp_diag": "oiii4363_5007"}})
            assert out["engine_mode"] == "upstream"
            assert out["result"]["input_source"] == "uploaded_table"
            assert out["result"]["uploaded_rows"] == 1
            assert out["result"]["te_k"] > 5000.0
            assert out["result"]["ne_cm3"] > 10.0

        # Live check for [OII] 3726/3729 and [ArIV] 4740/4711 diagnostics when PyNeb is installed
        out_o2 = _run_worker(
            "run",
            "pyneb",
            {
                "params": {
                    "primary_temp_diag": "oiii4363_5007",
                    "primary_density_diag": "oii3729_3726",
                    "o3_4363_5007": 0.0128,
                    "ratio_o2_3729_3726": 1.26,
                }
            },
        )
        assert out_o2["engine_mode"] == "upstream"
        assert out_o2["result"]["dens_diagnostic"] == "[OII] 3726/3729"
        assert out_o2["result"]["te_k"] > 8000.0
        assert out_o2["result"]["ne_cm3"] > 10.0

        out_ar4 = _run_worker(
            "run",
            "pyneb",
            {
                "params": {
                    "primary_temp_diag": "oiii4363_5007",
                    "primary_density_diag": "ariv4711_4740",
                    "o3_4363_5007": 0.0175,
                    "ratio_ar4_4711_4740": 0.58,
                }
            },
        )
        assert out_ar4["engine_mode"] == "upstream"
        assert out_ar4["result"]["dens_diagnostic"] == "[ArIV] 4740/4711"
        assert out_ar4["result"]["te_k"] > 10000.0
        assert out_ar4["result"]["ne_cm3"] > 1000.0


def test_pyneb_oii_and_ariv_diagnostics_with_mock_pyneb(monkeypatch):
    import importlib.util
    import types

    spec = importlib.util.spec_from_file_location("upstream_wave3d_worker", str(WORKER))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    calls: list[tuple[str, str, float, float]] = []

    class FakeDiagnostics:
        def getCrossTemDen(self, t_diag, d_diag, t_val, d_val):
            calls.append((t_diag, d_diag, float(t_val), float(d_val)))
            return (12450.0, 320.0)

    class FakeAtom:
        def __init__(self, elem, ion):
            self.elem = elem
            self.ion = ion

        def getEmissivity(self, tem, den, wave):
            return float(wave) * 1.0e-24

    fake_pn = types.SimpleNamespace(Diagnostics=FakeDiagnostics, Atom=FakeAtom)
    monkeypatch.setitem(sys.modules, "pyneb", fake_pn)

    # 1. [OII] 3729/3726 -> canonical "[OII] 3726/3729" with inverted ratio 1 / 1.26
    res_o2 = mod._run_pyneb(
        {
            "primary_temp_diag": "oiii4363_5007",
            "primary_density_diag": "oii3729_3726",
            "o3_4363_5007": 0.0128,
            "ratio_o2_3729_3726": 1.26,
        },
        None,
    )
    assert calls[-1][0] == "[OIII] 4363/5007"
    assert calls[-1][1] == "[OII] 3726/3729"
    assert abs(calls[-1][2] - 0.0128) < 1e-9
    assert abs(calls[-1][3] - (1.0 / 1.26)) < 1e-9
    assert res_o2["dens_diagnostic"] == "[OII] 3726/3729"
    assert abs(res_o2["o2_3726_3729_in"] - round(1.0 / 1.26, 6)) < 1e-9
    assert res_o2["emissivity_oii_3726"] > 0.0
    assert res_o2["emissivity_oii_3729"] > 0.0

    # 2. [ArIV] 4711/4740 + [NII] 5755/6584 -> canonical "[ArIV] 4740/4711" with inverted ratio 1 / 0.58
    res_ar4 = mod._run_pyneb(
        {
            "primary_temp_diag": "nii5755_6584",
            "primary_density_diag": "ariv4711_4740",
            "ratio_n2_5755_6584": 0.0245,
            "ratio_ar4_4711_4740": 0.58,
        },
        None,
    )
    assert calls[-1][0] == "[NII] 5755/6584"
    assert calls[-1][1] == "[ArIV] 4740/4711"
    assert abs(calls[-1][2] - 0.0245) < 1e-9
    assert abs(calls[-1][3] - (1.0 / 0.58)) < 1e-9
    assert res_ar4["temp_diagnostic"] == "[NII] 5755/6584"
    assert res_ar4["dens_diagnostic"] == "[ArIV] 4740/4711"
    assert abs(res_ar4["n2_5755_6584_in"] - 0.0245) < 1e-9
    assert abs(res_ar4["ar4_4740_4711_in"] - round(1.0 / 0.58, 6)) < 1e-9
    assert res_ar4["emissivity_ariv_4711"] > 0.0
    assert res_ar4["emissivity_ariv_4740"] > 0.0
    assert res_ar4["emissivity_nii_5755"] > 0.0
    assert res_ar4["emissivity_nii_6584"] > 0.0

    probe_yt = _run_worker("probe", "trident-yt", {})
    if probe_yt["upstream_available"]:
        with tempfile.TemporaryDirectory() as tmp:
            ray_csv = Path(tmp) / "sightline.csv"
            ray_csv.write_text("density,temperature\n1.0e-27,3.0e5\n2.0e-27,4.0e5\n1.5e-27,3.5e5\n", encoding="utf-8")
            out = _run_worker("run", "trident-yt", {"file_path": str(ray_csv), "params": {"box_kpc": 200.0}})
            assert out["engine_mode"] == "upstream"
            assert out["result"]["input_source"] == "uploaded_sightline_table"
            assert out["result"]["uploaded_rows"] == 3
            assert out["result"]["mean_temperature_k"] > 1.0e5


def test_linetools_upload_parser_supports_halosight_dat_json_and_rejects_bad_columns():
    import importlib.util
    import pytest

    spec = importlib.util.spec_from_file_location("upstream_wave3d_worker", str(WORKER))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    with tempfile.TemporaryDirectory() as tmp:
        # 1. HaloSight VPFIT/linetools .dat format with lambda_obs_A + continuum
        dat_path = Path(tmp) / "sightline.dat"
        lines = ["lambda_obs_A flux error continuum"]
        for i in range(25):
            w = 1485.0 + i * 0.1
            lines.append(f"{w:.4f} {1.8 if i != 12 else 0.9:.4f} 0.06 2.0")
        dat_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        w, f, s, src = mod._load_linetools_uploaded_arrays(str(dat_path))
        assert src == "uploaded_ascii"
        assert len(w) == 25
        assert abs(float(f[12]) - 0.45) < 1e-6  # continuum-normalized 0.9 / 2.0
        assert abs(float(s[0]) - 0.03) < 1e-6

        # 2. JSON spectrum dict (ObservedSpectrum1D shape)
        json_path = Path(tmp) / "spec.json"
        json_path.write_text(
            json.dumps({
                "wavelength_obs_a": [1485.0 + i * 0.1 for i in range(15)],
                "flux": [1.0] * 15,
                "error": [0.02] * 15,
            }),
            encoding="utf-8",
        )
        wj, fj, sj, srcj = mod._load_linetools_uploaded_arrays(str(json_path))
        assert srcj == "uploaded_json"
        assert len(wj) == 15

        # 3. Unparseable columns must raise ValueError instead of silently falling back
        bad_path = Path(tmp) / "bad.csv"
        bad_path.write_text("foo,bar\n1,2\n3,4\n5,6\n7,8\n9,10\n", encoding="utf-8")
        with pytest.raises(ValueError, match="lacks recognizable wavelength/flux columns"):
            mod._load_linetools_uploaded_arrays(str(bad_path))

        # 4. Preset synthesis covers full v_window_kms even for optical NaI 5891 at z=0
        w_na, f_na, _ = mod._synthesize_linetools_preset_spectrum(
            transitions_meta=[("NaI 5891", 5891.5833, 0.641, "NaI")],
            z_abs=0.0,
            v_window_kms=1500.0,
            resolving_power=40000.0,
            snr=30.0,
            seed=1,
            components=[],
        )
        assert float(w_na[-1] - w_na[0]) > 55.0  # +/-1500 km/s at 5891 A is ~59 A (> 30 A)
        assert all(w_na[i] > w_na[i - 1] for i in range(1, len(w_na)))


def test_linetools_upstream_execution_when_installed():
    import pytest

    pytest.importorskip("linetools")
    with tempfile.TemporaryDirectory() as tmp:
        dat_path = Path(tmp) / "halosight_spec.dat"
        z_abs = 0.226
        w0 = 1215.6701 * (1.0 + z_abs)
        rows = ["lambda_obs_A flux error"]
        for i in range(121):
            v = -300.0 + i * 5.0
            beta = v / 299792.458
            w = w0 * ((1.0 + beta) / (1.0 - beta)) ** 0.5
            tau = 1.1 * (2.718281828 ** (-((v / 28.0) ** 2)))
            rows.append(f"{w:.5f} {2.718281828 ** (-tau):.5f} 0.03")
        dat_path.write_text("\n".join(rows) + "\n", encoding="utf-8")

        out = _run_worker(
            "run",
            "linetools",
            {
                "file_path": str(dat_path),
                "params": {
                    "preset_id": "cos_halos_lstar",
                    "z_abs": z_abs,
                    "v_min_kms": -120.0,
                    "v_max_kms": 120.0,
                    "transitions": ["HI 1215"],
                },
            },
        )
        assert out["engine_mode"] == "upstream"
        assert out["result"]["input_source"] == "uploaded_ascii"
        assert len(out["result"]["transitions"]) == 1
        assert out["result"]["rest_ew_angstrom"] > 0.1


def test_galpy_cartesian_to_cylindrical_projection_and_polar_axis():
    import importlib.util
    import math

    spec = importlib.util.spec_from_file_location("upstream_wave3d_worker", str(WORKER))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # Default gd1_stream: x=-12.4, y=0.8, vx=-65, vy=-205
    # True cylindrical: R = hypot(-12.4, 0.8) = 12.42578, vR = +51.66677, vT = +208.75954
    r, phi_deg, vr, vt = mod._cartesian_to_cylindrical_ic(-12.4, 0.8, -65.0, -205.0)
    assert abs(r - math.hypot(-12.4, 0.8)) < 1e-9
    assert abs(vr - 51.66677) < 1e-3
    assert abs(vt - 208.75954) < 1e-3
    assert abs(phi_deg - math.degrees(math.atan2(0.8, -12.4))) < 1e-9

    # Polar-axis start (x=0, y=0) preserves transverse speed hypot(vx, vy)
    r_p, phi_p, vr_p, vt_p = mod._cartesian_to_cylindrical_ic(0.0, 0.0, 120.0, 50.0)
    assert abs(r_p - 1e-4) < 1e-9
    assert abs(vr_p - 130.0) < 1e-9
    assert abs(vt_p) < 1e-9
    assert abs(phi_p - math.degrees(math.atan2(50.0, 120.0))) < 1e-9


def test_galpy_cartesian_ic_bar_and_uploaded_csv_honest_engine():
    with tempfile.TemporaryDirectory() as tmp:
        # 1. Cartesian ICs with include_bar=True (pal5_bar)
        out_bar = _run_worker(
            "run",
            "galpy",
            {
                "params": {
                    "preset_id": "pal5_bar",
                    "t_max_gyr": 0.5,
                    "n_steps": 64,
                    "include_bar": True,
                    "bar_omega_kms_kpc": 40.0,
                    "ic": {
                        "x_kpc": 8.1,
                        "y_kpc": 0.2,
                        "z_kpc": 16.5,
                        "vx_kms": -48.0,
                        "vy_kms": -115.0,
                        "vz_kms": -12.0,
                    },
                }
            },
        )
        assert out_bar["env_group"] == "dyn"
        assert out_bar["engine_mode"] in ("upstream", "analytical_preview")
        if out_bar["engine_mode"] == "upstream":
            # Must honestly report "galpy" (never "galpy+gala" since gala is not executed)
            assert out_bar["result"]["engine"] == "galpy"
            assert "Bar" in out_bar["result"]["potential"]
            ic_cyl = out_bar["result"]["initial_cylindrical"]
            assert abs(ic_cyl["r_kpc"] - 8.10247) < 1e-3

        # 2. Uploaded Cartesian 6D CSV
        csv_path = Path(tmp) / "gd1_ic.csv"
        csv_path.write_text(
            "x_kpc,y_kpc,z_kpc,vx_kms,vy_kms,vz_kms\n-12.4,0.8,6.5,-65.0,-205.0,-95.0\n",
            encoding="utf-8",
        )
        out_csv = _run_worker(
            "run",
            "galpy",
            {
                "file_path": str(csv_path),
                "params": {"t_max_gyr": 0.5, "n_steps": 64},
            },
        )
        assert out_csv["env_group"] == "dyn"
        if out_csv["engine_mode"] == "upstream":
            assert out_csv["result"]["engine"] == "galpy"
            assert out_csv["result"]["input_source"] == "uploaded_table"
            assert out_csv["result"]["uploaded_rows"] == 1
            ic_cyl = out_csv["result"]["initial_cylindrical"]
            assert abs(ic_cyl["vr_kms"] - 51.66677) < 1e-2
            assert abs(ic_cyl["vt_kms"] - 208.75954) < 1e-2


def test_trident_yt_real_spectrum_synthesis_and_honest_engine_reporting():
    probe_yt = _run_worker("probe", "trident-yt", {})
    if not probe_yt["upstream_available"]:
        return
    trident_installed = any(
        p["name"] == "trident" and p["installed"] for p in probe_yt["packages"]
    )

    # 1. Default H I + custom Mg II 2796 (missing from Trident default lines.txt)
    out_mg = _run_worker(
        "run",
        "trident-yt",
        {
            "params": {
                "ions": ["Mg II", "H I"],
                "instrument": "HIRES",
                "redshift": 0.2,
                "snr": 25.0,
                "box_kpc": 300.0,
            }
        },
    )
    assert out_mg["engine_mode"] == "upstream"
    res = out_mg["result"]
    assert len(res["ray_samples"]) >= 2
    if trident_installed:
        assert res["trident_executed"] is True
        assert res["engine"] == "yt+trident"
        spec = res["spectrum"]
        assert spec is not None
        assert spec["trident_line"] == "Mg II 2796"
        assert spec["n_pixels"] >= 50
        assert len(spec["velocity_kms"]) == spec["n_pixels"]
        assert len(spec["flux_convolved"]) == spec["n_pixels"]
        assert len(spec["flux_noisy"]) == spec["n_pixels"]
        assert spec["lsf_sigma_bins"] >= 1
    else:
        assert res["trident_executed"] is False
        assert res["engine"] == "yt"

    # 2. Soft X-ray O VII 21.6 (also absent from Trident default lines.txt)
    out_ovii = _run_worker(
        "run",
        "trident-yt",
        {
            "params": {
                "ions": ["O VII"],
                "instrument": "X-IFU",
                "redshift": 0.05,
                "snr": 15.0,
                "log_t_k": 6.15,
            }
        },
    )
    assert out_ovii["engine_mode"] == "upstream"
    res_o = out_ovii["result"]
    if trident_installed:
        assert res_o["trident_executed"] is True
        assert res_o["engine"] == "yt+trident"
        assert res_o["spectrum"]["trident_line"] == "O VII 21.6"
        assert res_o["spectrum"]["n_pixels"] >= 50
    else:
        assert res_o["engine"] == "yt"

    # 3. Uploaded yt HDF5 LightRay/dataset round-trip (if yt+h5py can save a small ray)
    if trident_installed:
        import numpy as np  # type: ignore
        import yt  # type: ignore
        import trident  # type: ignore

        yt.set_log_level(40)
        with tempfile.TemporaryDirectory() as tmp:
            ray_h5 = Path(tmp) / "test_ray.h5"
            n = 8
            arr = np.full((n, n, n), 1e-27)
            ds = yt.load_uniform_grid(
                {
                    "density": (arr, "g/cm**3"),
                    "temperature": (np.full((n, n, n), 1e4), "K"),
                    "velocity_x": (np.zeros((n, n, n)), "cm/s"),
                    "velocity_y": (np.zeros((n, n, n)), "cm/s"),
                    "velocity_z": (np.zeros((n, n, n)), "cm/s"),
                    "H_p0_number_density": (np.full((n, n, n), 1e-4), "1/cm**3"),
                },
                (n, n, n),
                length_unit="kpc",
            )
            ds.add_field(
                ("gas", "H_p0_number_density"),
                function=lambda field, data: data[("stream", "H_p0_number_density")],
                sampling_type="cell",
                units="cm**-3",
            )
            trident.make_simple_ray(
                ds,
                start_position=ds.domain_left_edge + np.array([0.1, 0.5, 0.5]) * ds.domain_width,
                end_position=ds.domain_left_edge + np.array([0.9, 0.5, 0.5]) * ds.domain_width,
                data_filename=str(ray_h5),
                fields=[("gas", "density"), ("gas", "temperature"), ("gas", "H_p0_number_density")],
                ftype="gas",
            )
            out_h5 = _run_worker(
                "run",
                "trident-yt",
                {"file_path": str(ray_h5), "params": {"ions": ["H I"], "redshift": 0.0}},
            )
            assert out_h5["engine_mode"] == "upstream"
            assert out_h5["result"]["input_source"] == "uploaded_hdf5_dataset"
            assert out_h5["result"]["engine"] in ("yt", "yt+trident")


def test_pynbody_worker_rejects_bad_tables_and_centers_aligns_snapshots(monkeypatch):
    import importlib.util
    import math
    import types
    import numpy as np  # type: ignore
    import pytest

    spec = importlib.util.spec_from_file_location("upstream_wave3d_worker", str(WORKER))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # Lightweight pynbody mock that executes real NumPy coordinates, centering, rotation, and profiling
    calls: list[str] = []

    class FakeUnitArray(np.ndarray):
        def __new__(cls, arr, units=""):
            obj = np.asarray(arr, dtype=float).view(cls)
            obj.units = units
            return obj

        def in_units(self, _u):
            return np.asarray(self, dtype=float)

    class FakeFamilySlice:
        def __init__(self, parent, sl):
            self._parent = parent
            self._sl = sl

        def __getitem__(self, key):
            return FakeUnitArray(self._parent._data[key][self._sl])

        def __setitem__(self, key, val):
            self._parent._data[key][self._sl] = np.asarray(val, dtype=float)

    class FakeSimSnap:
        def __init__(self, dm=0, star=0, gas=0):
            total = dm + star + gas
            self._counts = [("dm", 0, dm), ("star", dm, dm + star), ("gas", dm + star, total)]
            self._data = {
                "pos": np.zeros((total, 3), dtype=float),
                "vel": np.zeros((total, 3), dtype=float),
                "mass": np.ones(total, dtype=float),
            }
            self.dm = FakeFamilySlice(self, slice(0, dm))
            self.star = FakeFamilySlice(self, slice(dm, dm + star))
            self.gas = FakeFamilySlice(self, slice(dm + star, total))

        def __len__(self):
            return len(self._data["mass"])

        def __getitem__(self, key):
            if isinstance(key, str):
                return FakeUnitArray(self._data[key])
            return self

        def __setitem__(self, key, val):
            self._data[key] = FakeUnitArray(val)

        def families(self):
            return [types.SimpleNamespace(name=n) for n, a, b in self._counts if b > a]

        def rotate(self, mat):
            calls.append("rotate")
            self._data["pos"] = self._data["pos"] @ np.asarray(mat, dtype=float).T
            self._data["vel"] = self._data["vel"] @ np.asarray(mat, dtype=float).T

        def physical_units(self):
            pass

    def fake_center(snap, mode="ssc"):
        calls.append(f"halo.center:{mode}")
        pos = snap._data["pos"]
        m = snap._data["mass"]
        com = np.average(pos, axis=0, weights=np.maximum(m, 1e-30))
        snap._data["pos"] = pos - com

    def fake_faceon(snap, cen_size="10 kpc"):
        calls.append(f"angmom.faceon:{cen_size}")
        fake_center(snap, mode="ssc")

    def fake_sideon(snap, cen_size="10 kpc"):
        calls.append(f"angmom.sideon:{cen_size}")
        fake_center(snap, mode="ssc")

    class FakeProfile:
        def __init__(self, snap, ndim=3, type="log", rmin=None, rmax=None, nbins=16):
            calls.append(f"Profile:{nbins}")
            pos = snap._data["pos"]
            m = snap._data["mass"]
            r = np.linalg.norm(pos, axis=1)
            r_lo = max(0.2, float(np.percentile(r, 5)) if r.size else 0.2)
            r_hi = max(r_lo * 2.0, float(np.percentile(r, 95)) if r.size else 50.0)
            edges = np.geomspace(r_lo, r_hi, nbins + 1)
            rbins = 0.5 * (edges[:-1] + edges[1:])
            m_enc = np.array([float(np.sum(m[r <= rb])) for rb in rbins])
            vol = (4.0 / 3.0) * math.pi * (edges[1:] ** 3 - edges[:-1] ** 3)
            m_shell = np.array([float(np.sum(m[(r >= edges[i]) & (r < edges[i + 1])])) for i in range(nbins)])
            dens = m_shell / np.maximum(vol, 1e-9)
            self._cols = {
                "rbins": FakeUnitArray(rbins, "kpc"),
                "density": FakeUnitArray(dens, "Msol kpc**-3"),
                "mass_enc": FakeUnitArray(m_enc, "Msol"),
                "v_circ": FakeUnitArray(np.sqrt(4.3009e-6 * m_enc / np.maximum(rbins, 1e-3)), "km s**-1"),
            }

        def __getitem__(self, k):
            return self._cols[k]

    fake_pynbody = types.ModuleType("pynbody")
    fake_pynbody.new = lambda dm=0, star=0, gas=0: FakeSimSnap(dm=dm, star=star, gas=gas)
    fake_pynbody.filt = types.SimpleNamespace(Sphere=lambda s: s)
    fake_pynbody.analysis = types.SimpleNamespace(
        halo=types.SimpleNamespace(center=fake_center),
        angmom=types.SimpleNamespace(faceon=fake_faceon, sideon=fake_sideon),
        profile=types.SimpleNamespace(Profile=FakeProfile),
    )
    monkeypatch.setitem(sys.modules, "pynbody", fake_pynbody)

    with tempfile.TemporaryDirectory() as tmp:
        # 1. Missing x/y/z columns must raise ValueError instead of falling back
        bad_csv = Path(tmp) / "not_particles.csv"
        bad_csv.write_text("ra,dec,flux\n10.0,20.0,1.5\n" * 20, encoding="utf-8")
        with pytest.raises(ValueError, match="lacks required particle coordinate"):
            mod._run_pynbody({"alignment": "face_on"}, str(bad_csv))

        # 2. Fewer than 16 rows must raise ValueError
        tiny_csv = Path(tmp) / "tiny.csv"
        tiny_csv.write_text("x,y,z,mass\n1,2,3,1e8\n4,5,6,1e8\n", encoding="utf-8")
        with pytest.raises(ValueError, match="need at least 16 rows"):
            mod._run_pynbody({"alignment": "face_on"}, str(tiny_csv))

        # 3. Off-center particle CSV (centered around (1000, -500, 250) kpc) gets centered + aligned
        off_csv = Path(tmp) / "offcenter.csv"
        rng = np.random.default_rng(7)
        lines = ["x_kpc,y_kpc,z_kpc,mass_msun,vx_kms,vy_kms,vz_kms"]
        for _ in range(32):
            x = 1000.0 + float(rng.normal(0.0, 5.0))
            y = -500.0 + float(rng.normal(0.0, 5.0))
            z = 250.0 + float(rng.normal(0.0, 1.5))
            lines.append(f"{x:.4f},{y:.4f},{z:.4f},1e8,0.0,120.0,0.0")
        off_csv.write_text("\n".join(lines) + "\n", encoding="utf-8")

        calls.clear()
        out_face = mod._run_pynbody({"alignment": "face_on", "n_bins": 12}, str(off_csv))
        assert out_face["input_source"] == "uploaded_table"
        assert out_face["center_shift_kpc"] > 1000.0
        assert out_face["alignment_method"] == "pynbody.analysis.angmom.faceon"
        assert any(c.startswith("angmom.faceon:") for c in calls)
        assert len(out_face["profile_bins"]) == 12

        calls.clear()
        out_edge = mod._run_pynbody({"alignment": "edge_on", "n_bins": 12}, str(off_csv))
        assert out_edge["alignment_method"] == "pynbody.analysis.angmom.sideon"
        assert any(c.startswith("angmom.sideon:") for c in calls)

        calls.clear()
        out_pa = mod._run_pynbody({"alignment": "principal_axes", "n_bins": 12}, str(off_csv))
        assert out_pa["alignment_method"] == "pynbody.analysis.halo.center + principal_axes_rotate"
        assert "rotate" in calls

        # 4. Preset NFW sampling respects concentration & preset
        out_c_lo = mod._run_pynbody({"preset": "tng50_highz_disk", "concentration": 4.0, "n_bins": 16}, None)
        out_c_hi = mod._run_pynbody({"preset": "tng50_highz_disk", "concentration": 18.0, "n_bins": 16}, None)
        assert out_c_lo["input_source"] == "preset_nfw_simsnap:tng50_highz_disk"
        assert out_c_lo["alignment"] == "edge_on"
        assert out_c_lo["concentration"] == 4.0
        assert out_c_hi["concentration"] == 18.0
        assert out_c_hi["profile_bins"][2]["density_msun_kpc3"] > out_c_lo["profile_bins"][2]["density_msun_kpc3"]


def test_pynbody_real_upstream_when_installed():
    import pytest

    pytest.importorskip("pynbody")
    with tempfile.TemporaryDirectory() as tmp:
        bad_csv = Path(tmp) / "bad.csv"
        bad_csv.write_text("foo,bar\n1,2\n" * 20, encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(WORKER), "--mode", "run", "--toolkit", "pynbody"],
            input=json.dumps({"file_path": str(bad_csv), "params": {}}),
            text=True,
            capture_output=True,
        )
        assert proc.returncode != 0
        assert "lacks required particle coordinate" in proc.stderr

        off_csv = Path(tmp) / "particles.csv"
        import math

        rows = ["x,y,z,mass,vx,vy,vz"]
        for i in range(40):
            ang = 2.0 * math.pi * i / 40.0
            r = 2.0 + (i % 8) * 1.5
            rows.append(
                f"{500.0 + r * math.cos(ang):.3f},"
                f"{-300.0 + r * math.sin(ang):.3f},"
                f"{100.0 + (i % 5 - 2) * 0.4:.3f},1e8,{-120.0 * math.sin(ang):.2f},{120.0 * math.cos(ang):.2f},5.0"
            )
        off_csv.write_text("\n".join(rows) + "\n", encoding="utf-8")
        out = _run_worker(
            "run",
            "pynbody",
            {"file_path": str(off_csv), "params": {"alignment": "principal_axes", "n_bins": 10}},
        )
        assert out["engine_mode"] == "upstream"
        assert out["result"]["input_source"] == "uploaded_table"
        assert out["result"]["center_shift_kpc"] > 500.0
        assert out["result"]["alignment"] == "principal_axes"


def test_linetools_worker_rejects_inverted_velocity_window(monkeypatch) -> None:
    """_run_linetools honors v_int_min_kms/v_int_max_kms and rejects v_min >= v_max cleanly."""
    import importlib.util
    import types
    import pytest

    spec = importlib.util.spec_from_file_location("upstream_wave3d_worker_lt_test", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    astropy_mod = types.ModuleType("astropy")
    astropy_units = types.ModuleType("astropy.units")
    lt_mod = types.ModuleType("linetools")
    lt_lists = types.ModuleType("linetools.lists")
    lt_linelist = types.ModuleType("linetools.lists.linelist")
    lt_linelist.LineList = object
    lt_spectra = types.ModuleType("linetools.spectra")
    lt_xspec = types.ModuleType("linetools.spectra.xspectrum1d")
    lt_xspec.XSpectrum1D = object
    lt_sline = types.ModuleType("linetools.spectralline")
    lt_sline.AbsLine = object

    for name, fake in [
        ("astropy", astropy_mod),
        ("astropy.units", astropy_units),
        ("linetools", lt_mod),
        ("linetools.lists", lt_lists),
        ("linetools.lists.linelist", lt_linelist),
        ("linetools.spectra", lt_spectra),
        ("linetools.spectra.xspectrum1d", lt_xspec),
        ("linetools.spectralline", lt_sline),
    ]:
        monkeypatch.setitem(sys.modules, name, fake)

    with pytest.raises(ValueError, match="strictly less than"):
        mod._run_linetools(
            {
                "preset_id": "cos_halos_lstar",
                "v_int_min_kms": 120.0,
                "v_int_max_kms": -120.0,
            },
            None,
        )
