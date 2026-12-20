"""Manifest schema, static-import hygiene, input validation, path confinement,
honest binary/git-lfs/template-DB preflights, offline stub, and real managed uv env tests
for toolkits/{pynbody-tangos, dsps, rockstar, galfit, cigale}/.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tomllib
import types
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"

LAB_SPECS = {
    "pynbody-tangos": {
        "env": "cgm",
        "package": "pynbody",
        "import": "pynbody",
        "tested_version": "2.8.0",
        "licence": "GPL-3.0-or-later",
        "redistributable": True,
        "action": "analyze",
        "demo": ROOT / "toolkits" / "pynbody-tangos" / "examples" / "demo_particles.csv",
        "input_slot": "snapshot",
    },
    "dsps": {
        "env": "jax",
        "package": "dsps",
        "import": "dsps",
        "tested_version": "0.4.8",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "synthesize",
        "demo": ROOT / "toolkits" / "dsps" / "examples" / "demo_sfh.csv",
        "input_slot": "sfh_table",
    },
    "rockstar": {
        "env": "cgm",
        "package": "ytree",
        "import": "ytree",
        "backend_id": "ytree",
        "tested_version": "3.3.1",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "analyze",
        "demo": ROOT / "toolkits" / "rockstar" / "examples" / "demo_rockstar_tree.dat",
        "input_slot": "catalog",
    },
    "galfit": {
        "env": "sed",
        "package": "statmorph",
        "import": "statmorph",
        "backend_id": "statmorph",
        "tested_version": "0.7.3",
        "licence": "BSD-3-Clause",
        "redistributable": True,
        "action": "fit",
        "demo": ROOT / "toolkits" / "galfit" / "examples" / "demo_sersic_image.csv",
        "input_slot": "image",
    },
    "cigale": {
        "env": "cigale",
        "package": "pcigale",
        "import": "pcigale",
        "tested_version": "2025.1",
        "licence": "CeCILL-2.0",
        "redistributable": True,
        "action": "run",
        "demo": ROOT / "toolkits" / "cigale" / "examples" / "demo_cigale_photometry.csv",
        "input_slot": "observations",
    },
}


def _load_manifest(lab_id: str) -> dict:
    return tomllib.loads((ROOT / "toolkits" / lab_id / "toolkit.toml").read_text(encoding="utf-8"))


def _defaults(lab_id: str, **over) -> dict:
    manifest = _load_manifest(lab_id)
    opts = {o["id"]: o["default"] for o in manifest["options"]}
    opts.update(over)
    return opts


def _load_adapter(lab_id: str):
    path = ROOT / "toolkits" / lab_id / "adapter.py"
    spec = importlib.util.spec_from_file_location(f"{lab_id.replace('-', '_')}_lab_adapter", path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_runtime():
    spec = importlib.util.spec_from_file_location("halosight_lab_run_test_w13", RUNTIME)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _upstream_python(env_group: str, import_name: str) -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", f"import {import_name}"],
            capture_output=True,
        ).returncode
        == 0
    ):
        return Path(sys.executable)
    rel_py = (
        Path("venv") / "Scripts" / "python.exe"
        if os.name == "nt"
        else Path("venv") / "bin" / "python"
    )
    candidates = []
    for var in ("CGS_TEST_ENVS_ROOT", "CGS_ENVS_DIR"):
        root = os.environ.get(var)
        if root:
            candidates.append(Path(root))
    candidates.append(Path.home() / ".local" / "share" / "halosight")
    for base in candidates:
        cur = base / "envs" / env_group / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _run_job(lab_id: str, py: Path, tmp_path: Path, inputs: dict, options: dict, env: dict | None = None):
    job = tmp_path / "job"
    job.mkdir(parents=True, exist_ok=True)
    manifest = _load_manifest(lab_id)
    action = manifest["actions"][0]
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": manifest["id"],
                "action": action["id"],
                "entry": action["entry"],
                "toolkit_dir": str(ROOT / "toolkits" / lab_id),
                "inputs": inputs,
                "options": options,
            }
        ),
        encoding="utf-8",
    )
    proc = subprocess.run(
        [str(py), "-I", str(RUNTIME), "--job-dir", str(job)],
        cwd=str(job),
        capture_output=True,
        text=True,
        env=env,
        timeout=300,
    )
    events = [json.loads(line) for line in (job / "events.ndjson").read_text(encoding="utf-8").splitlines()]
    return proc, job, events


def _make_stub_exe(path: Path, body: str) -> Path:
    path.write_text(f"#!{sys.executable}\n{body}\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


# ---------------------------------------------------------------------------
# 1. Manifest schema, static-import hygiene, and missing-env preflight
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("lab_id", sorted(LAB_SPECS))
def test_manifest_schema_static_imports_and_missing_env(lab_id: str, tmp_path: Path) -> None:
    spec = LAB_SPECS[lab_id]
    manifest = _load_manifest(lab_id)
    assert manifest["id"] == lab_id
    assert manifest["env"] == spec["env"]
    assert manifest["native_fallback"] == lab_id
    assert manifest["upstream"]["package"] == spec["package"]
    assert manifest["upstream"]["import"] == spec["import"]
    assert manifest["upstream"]["tested_version"] == spec["tested_version"]
    assert manifest["upstream"]["licence"] == spec["licence"]
    assert manifest["upstream"]["redistributable"] is spec["redistributable"]
    assert manifest["upstream"]["backend_id"] == spec.get("backend_id", lab_id)
    assert manifest["actions"][0]["id"] == spec["action"]
    assert manifest["actions"][0]["entry"] == f"adapter.py:{manifest['actions'][0]['entry'].split(':', 1)[1]}"
    assert manifest["cluster"] == {"supported": False}
    assert spec["demo"].is_file()

    # Validate option defaults, bounds, and conditional references
    opt_ids = {o["id"] for o in manifest["options"]}
    for opt in manifest["options"]:
        assert opt["type"] in ("float", "int", "bool", "enum", "string")
        if opt["type"] == "enum":
            assert opt["default"] in opt["choices"]
        if opt["type"] in ("float", "int"):
            if "min" in opt:
                assert opt["default"] >= opt["min"]
            if "max" in opt:
                assert opt["default"] <= opt["max"]
        if "when" in opt:
            ref_opt = opt["when"].split("==", 1)[0].strip()
            assert ref_opt in opt_ids

    # Static-import hygiene: zero importlib.import_module and zero __import__
    adapter_path = ROOT / "toolkits" / lab_id / "adapter.py"
    tree = ast.parse(adapter_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Attribute) and fn.attr == "import_module":
                raise AssertionError(f"{lab_id}/adapter.py must not call import_module")
            if isinstance(fn, ast.Name) and fn.id == "__import__":
                raise AssertionError(f"{lab_id}/adapter.py must not call __import__")
        if isinstance(node, ast.ImportFrom) and node.module == "importlib":
            for alias in node.names:
                assert alias.name != "import_module"

    # run_script generates valid Python with zero HaloSight mentions in the code body
    mod = _load_adapter(lab_id)
    script = mod.run_script(
        spec["action"],
        {spec["input_slot"]: f"inputs/{spec['input_slot']}__demo{spec['demo'].suffix}"},
        _defaults(lab_id),
    )
    ast.parse(script)
    assert "halosight" not in script.lower().split('"""', 2)[-1]

    # Missing upstream package fails cleanly in isolated subprocess
    blocker = tmp_path / f"{spec['import']}.py"
    blocker.write_text(f"raise ImportError('blocked {spec['import']} for test')\n", encoding="utf-8")
    extra_opts = {"figure": False}
    if lab_id in ("rockstar", "galfit"):
        extra_opts["mode"] = "ytree_reader" if lab_id == "rockstar" else "statmorph"
    code = (
        f"import sys; sys.path.insert(0, {str(tmp_path)!r}); "
        f"import importlib.util; s = importlib.util.spec_from_file_location('ad', {str(adapter_path)!r}); "
        "m = importlib.util.module_from_spec(s); s.loader.exec_module(m); "
        f"m.compute({{}}, {_defaults(lab_id, **extra_opts)!r})"
    )
    env = dict(os.environ)
    env.pop("ROCKSTAR_EXE", None)
    env.pop("GALFIT_EXE", None)
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
    assert proc.returncode == 1
    assert "ImportError" in proc.stderr and spec["package"] in proc.stderr


# ---------------------------------------------------------------------------
# 2. Honest external binary & git-lfs / template DB preflights
# ---------------------------------------------------------------------------


def test_rockstar_binary_preflight_honest_failure_and_stub_execution(tmp_path: Path) -> None:
    clean_env = {k: v for k, v in os.environ.items() if k != "ROCKSTAR_EXE"}
    clean_env["PATH"] = ""
    opts = _defaults("rockstar", mode="rockstar_binary", figure=False)
    proc, _job, events = _run_job("rockstar", Path(sys.executable), tmp_path / "missing", {}, opts, env=clean_env)
    assert proc.returncode == 1
    done = events[-1]
    assert done["t"] == "done" and done["ok"] is False
    assert "needs rockstar, not installed" in done["error"]
    assert "ROCKSTAR_EXE" in done["error"]
    assert not (tmp_path / "missing" / "job" / "artifacts" / "results.json").exists()

    stub = _make_stub_exe(
        tmp_path / "rockstar",
        """import sys
from pathlib import Path
cfg = Path(sys.argv[2]).read_text(encoding="utf-8")
outbase = None
for ln in cfg.splitlines():
    if ln.startswith("OUTBASE"):
        outbase = ln.split("=", 1)[1].strip().strip('"')
assert outbase
Path(outbase).mkdir(parents=True, exist_ok=True)
(Path(outbase) / "halos_0.0.ascii").write_text("# id num_p mvir\\n0 200 1.2e12\\n1 45 2.4e11\\n", encoding="utf-8")
""",
    )
    ok_env = dict(os.environ)
    ok_env["ROCKSTAR_EXE"] = str(stub)
    proc2, job2, events2 = _run_job("rockstar", Path(sys.executable), tmp_path / "stub_ok", {}, opts, env=ok_env)
    assert proc2.returncode == 0, proc2.stderr
    assert events2[-1]["ok"] is True
    res = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "rockstar_binary"
    assert res["rockstar_binary_executed"] is True
    assert res["n_halos"] == 2
    p_exp = subprocess.run([sys.executable, "-I", "run.py"], cwd=job2, env=ok_env, capture_output=True, text=True, timeout=60)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job2 / "run_py_results.json").read_text(encoding="utf-8")) == res
    # ROCKSTAR mvir (M_sun/h) is divided by h0 (0.6774) to emit M_sun
    assert res["halos"][0]["m_vir_msun"] == pytest.approx(1.2e12 / 0.6774, rel=1e-4)

    # Binary mode rejects an uploaded catalog instead of silently running on a hardcoded ring
    with pytest.raises(ValueError, match="cannot consume an uploaded 'catalog'"):
        _load_adapter("rockstar").compute(
            {"catalog": str(LAB_SPECS["rockstar"]["demo"])},
            _defaults("rockstar", mode="rockstar_binary", figure=False),
        )


def test_galfit_binary_preflight_honest_failure_and_stub_execution(tmp_path: Path) -> None:
    clean_env = {k: v for k, v in os.environ.items() if k != "GALFIT_EXE"}
    clean_env["PATH"] = ""
    opts = _defaults("galfit", mode="galfit_binary", figure=False)
    proc, _job, events = _run_job("galfit", Path(sys.executable), tmp_path / "missing", {}, opts, env=clean_env)
    assert proc.returncode == 1
    done = events[-1]
    assert done["t"] == "done" and done["ok"] is False
    assert "needs galfit, not installed" in done["error"]
    assert "GALFIT_EXE" in done["error"]
    assert not (tmp_path / "missing" / "job" / "artifacts" / "results.json").exists()

    stub = _make_stub_exe(
        tmp_path / "galfit",
        """import sys
from pathlib import Path
fm = Path(sys.argv[1]).read_text(encoding="utf-8")
assert "sersic" in fm
print("GALFIT stub converged: n=1.02 r_e=8.45")
""",
    )
    ok_env = dict(os.environ)
    ok_env["GALFIT_EXE"] = str(stub)
    proc2, job2, events2 = _run_job("galfit", Path(sys.executable), tmp_path / "stub_ok", {}, opts, env=ok_env)
    assert proc2.returncode == 0, proc2.stderr
    assert events2[-1]["ok"] is True
    res = json.loads((job2 / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "galfit_binary"
    assert res["compiled_galfit_binary_used"] is True
    assert res["returncode"] == 0
    p_exp = subprocess.run([sys.executable, "-I", "run.py"], cwd=job2, env=ok_env, capture_output=True, text=True, timeout=60)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job2 / "run_py_results.json").read_text(encoding="utf-8")) == res

    # Binary mode rejects an uploaded image instead of silently generating A) none
    with pytest.raises(ValueError, match="cannot fit an uploaded 'image'"):
        _load_adapter("galfit").compute(
            {"image": str(LAB_SPECS["galfit"]["demo"])},
            _defaults("galfit", mode="galfit_binary", figure=False),
        )


def test_cigale_git_lfs_and_template_db_preflight_honesty(monkeypatch, tmp_path: Path) -> None:
    mod = _load_adapter("cigale")

    # 1. Missing pcigale + missing git-lfs emits explicit git-lfs + template DB message
    monkeypatch.setitem(sys.modules, "pcigale", None)
    orig_run = subprocess.run

    def _no_lfs_run(cmd, *args, **kwargs):
        if list(cmd[:3]) == ["git", "lfs", "version"]:
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="git: 'lfs' is not a git command")
        return orig_run(cmd, *args, **kwargs)

    monkeypatch.setattr(subprocess, "run", _no_lfs_run)
    with pytest.raises(ImportError, match="git-lfs"):
        mod.preflight_cigale(require_ready=True)
    status = mod.preflight_cigale(require_ready=False)
    assert status["ok"] is False
    assert status["git_lfs_available"] is False
    assert "template database" in status["reason"].lower()

    # 2. Installed pcigale whose data/ holds an unfetched git-lfs pointer (even past 32 files) fails preflight
    pkg_dir = tmp_path / "pcigale_lfs"
    (pkg_dir / "data" / "bc03").mkdir(parents=True)
    (pkg_dir / "__init__.py").write_text("__version__ = '2025.1'\n", encoding="utf-8")
    for idx in range(40):
        (pkg_dir / "data" / "bc03" / f"a_{idx:03d}.dat").write_text("ok", encoding="utf-8")
    (pkg_dir / "data" / "bc03" / "z_lfs_ptr.dat").write_text(
        "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef\nsize 12345\n",
        encoding="utf-8",
    )
    fake_pc = types.ModuleType("pcigale")
    fake_pc.__version__ = "2025.1"
    fake_pc.__file__ = str(pkg_dir / "__init__.py")
    monkeypatch.setitem(sys.modules, "pcigale", fake_pc)
    monkeypatch.delenv("CIGALE_DB_PATH", raising=False)
    with pytest.raises(RuntimeError, match="git-lfs pointer"):
        mod.preflight_cigale(require_ready=True)

    # 3. Real pcigale 2025.1 SimpleDatabase layout with data/<module>/parameters.pickle passes
    pkg_ok = tmp_path / "pcigale_ok"
    (pkg_ok / "data" / "bc03").mkdir(parents=True)
    (pkg_ok / "__init__.py").write_text("__version__ = '2025.1'\n", encoding="utf-8")
    (pkg_ok / "data" / "bc03" / "parameters.pickle").write_bytes(b"\x80\x04\x95\x02\x00\x00")
    fake_pc_ok = types.ModuleType("pcigale")
    fake_pc_ok.__version__ = "2025.1"
    fake_pc_ok.__file__ = str(pkg_ok / "__init__.py")
    monkeypatch.setitem(sys.modules, "pcigale", fake_pc_ok)
    st_ok = mod.preflight_cigale(require_ready=True)
    assert st_ok["ok"] is True
    assert st_ok["template_db_ok"] is True
    assert st_ok["template_db_path"] == "data/bc03/parameters.pickle"

    # 4. Empty or missing data/ directory fails cleanly
    pkg_empty = tmp_path / "pcigale_empty"
    (pkg_empty / "data").mkdir(parents=True)
    (pkg_empty / "__init__.py").write_text("__version__ = '2025.1'\n", encoding="utf-8")
    fake_pc_empty = types.ModuleType("pcigale")
    fake_pc_empty.__version__ = "2025.1"
    fake_pc_empty.__file__ = str(pkg_empty / "__init__.py")
    monkeypatch.setitem(sys.modules, "pcigale", fake_pc_empty)
    with pytest.raises(RuntimeError, match="template database is missing"):
        mod.preflight_cigale(require_ready=True)

    # 5. Missing CIGALE_DB_PATH fails cleanly
    monkeypatch.setenv("CIGALE_DB_PATH", str(tmp_path / "missing_database.sqlite"))
    with pytest.raises(RuntimeError, match="CIGALE_DB_PATH"):
        mod.preflight_cigale(require_ready=True)


# ---------------------------------------------------------------------------
# 3. Offline stubbed computation, validation, path confinement, and run.py
# ---------------------------------------------------------------------------


def _install_stub_pynbody_tangos(monkeypatch):
    pb = types.ModuleType("pynbody")
    pb.__version__ = "2.8.0-stub"

    class _Arr(np.ndarray):
        def __new__(cls, arr, units=""):
            obj = np.asarray(arr, dtype=float).view(cls)
            obj.units = units
            return obj

        def in_units(self, _u):
            return np.asarray(self, dtype=float)

    class _Snap(dict):
        def __init__(self, dm=0, star=0, gas=0):
            super().__init__()
            self._sizes = {"dm": dm, "star": star, "gas": gas}
            self._sub = {}
            for fam, n in self._sizes.items():
                setattr(self, fam, _SubDict(self, fam))
                if n > 0:
                    s = types.SimpleNamespace(
                        __setitem__=lambda self_s, k, v, _f=fam: self._set_fam(_f, k, v),
                    )
                    self._sub[fam] = s

        def _set_fam(self, fam, k, v):
            self.setdefault(f"_{fam}", {})[k] = np.asarray(v, dtype=float)

        def _rebuild(self):
            for k in ("pos", "vel", "mass"):
                parts = []
                for fam, n in self._sizes.items():
                    fam_key = f"_{fam}"
                    if n > 0 and fam_key in self and k in dict.__getitem__(self, fam_key):
                        parts.append(dict.__getitem__(self, fam_key)[k])
                if parts:
                    self[k] = _Arr(np.concatenate(parts, axis=0))

        def __getitem__(self, key):
            if key not in self and any(f"_{f}" in self for f in self._sizes):
                self._rebuild()
            if isinstance(key, tuple) or str(type(key).__name__) == "_Sphere":
                return self
            val = super().__getitem__(key)
            return val if isinstance(val, _Arr) else _Arr(val)

        def __setitem__(self, key, val):
            super().__setitem__(key, _Arr(val))

        def __len__(self):
            if "pos" in self:
                return len(self["pos"])
            if any(f"_{f}" in self for f in self._sizes):
                self._rebuild()
                return len(self["pos"])
            return sum(self._sizes.values())

        def physical_units(self):
            return None

        def rotate(self, rot):
            self["pos"] = np.asarray(self["pos"], dtype=float) @ np.asarray(rot, dtype=float).T
            if "vel" in self:
                self["vel"] = np.asarray(self["vel"], dtype=float) @ np.asarray(rot, dtype=float).T

        def families(self):
            return [types.SimpleNamespace(name=f) for f, n in self._sizes.items() if n > 0]

    class _SubDict:
        def __init__(self, parent, fam):
            self._p = parent
            self._f = fam

        def __len__(self):
            return self._p._sizes[self._f]

        def __setitem__(self, k, v):
            self._p._set_fam(self._f, k, v)

    class _Sphere:
        def __init__(self, _spec):
            pass

    def _new(dm=0, star=0, gas=0):
        return _Snap(dm=dm, star=star, gas=gas)

    def _center(snap, mode="ssc"):
        pos = np.asarray(snap["pos"], dtype=float)
        mass = np.asarray(snap["mass"], dtype=float)
        com = np.average(pos, axis=0, weights=np.maximum(mass, 1e-30))
        snap["pos"] = pos - com

    class _Profile:
        def __init__(self, target, ndim=3, type="log", rmin=None, rmax=None, nbins=16):
            pos = np.asarray(target["pos"], dtype=float)
            mass = np.asarray(target["mass"], dtype=float)
            r = np.linalg.norm(pos, axis=1)
            r_lo = max(0.3, float(np.percentile(r, 5)))
            r_hi = max(r_lo + 1.0, float(np.percentile(r, 95)))
            edges = np.geomspace(r_lo, r_hi, nbins + 1)
            rbins = 0.5 * (edges[:-1] + edges[1:])
            m_enc = np.array([float(np.sum(mass[r <= e])) for e in edges[1:]])
            vols = (4.0 / 3.0) * np.pi * (edges[1:] ** 3 - edges[:-1] ** 3)
            m_shell = np.diff(np.concatenate([[0.0], m_enc]))
            dens = m_shell / np.maximum(vols, 1e-9)
            v_circ = np.sqrt(4.3009e-6 * m_enc / np.maximum(rbins, 1e-6))
            self._d = {
                "rbins": _Arr(rbins),
                "density": _Arr(dens),
                "mass_enc": _Arr(m_enc),
                "v_circ": _Arr(v_circ),
            }

        def __getitem__(self, k):
            return self._d[k]

    angmom_calls = []

    def _faceon(s, disk_size=None):
        angmom_calls.append(("faceon", disk_size))

    def _sideon(s, disk_size=None):
        angmom_calls.append(("sideon", disk_size))

    pb.new = _new
    pb.filt = types.SimpleNamespace(Sphere=_Sphere)
    pb.analysis = types.SimpleNamespace(
        halo=types.SimpleNamespace(center=_center),
        angmom=types.SimpleNamespace(
            faceon=_faceon,
            sideon=_sideon,
            spin_parameter=lambda s: 0.037,
        ),
        profile=types.SimpleNamespace(Profile=_Profile),
    )

    # Stub tangos + tangos.core
    tg = types.ModuleType("tangos")
    tg.__version__ = "1.13.0-stub"
    tg_core = types.ModuleType("tangos.core")
    state = {"halos": {}, "fail_m200": False, "sim_halo_num": 1, "angmom_calls": angmom_calls}

    class _HaloObj:
        def __init__(self, ts, hid):
            self.ts = ts
            self.halo_number = hid
            self.NDM = 500
            self.NStar = 200
            self.NGas = 100
            self.props = {}

        def calculate_for_progenitors(self, *_cols):
            if state["fail_m200"]:
                raise RuntimeError("M200 missing in uploaded DB")
            zs = [h.ts.redshift for h in state["chain"]]
            m2 = [h.props.get("M200", 1e12) for h in state["chain"]]
            ms = [h.props.get("Mstar", 1e10) for h in state["chain"]]
            return zs, m2, ms

    class _Session:
        def add(self, obj):
            if isinstance(obj, _HaloObj):
                state["chain"].append(obj)

        def commit(self):
            pass

    def _init_db(_uri):
        state["chain"] = []
        state["session"] = _Session()

    def _all_simulations():
        h_up = _HaloObj(types.SimpleNamespace(redshift=0.25), state["sim_halo_num"])
        ts_up = types.SimpleNamespace(extension="step_0", redshift=0.25, halos=[h_up])
        return [types.SimpleNamespace(basename="uploaded_sim", timesteps=[ts_up])]

    tg.init_db = _init_db
    tg.get_halo = lambda _path: state["chain"][-1]
    tg.all_simulations = _all_simulations
    tg_core.get_default_session = lambda: state["session"]
    tg_core.Simulation = lambda name: types.SimpleNamespace(basename=name)
    tg_core.TimeStep = lambda sim, ext: types.SimpleNamespace(sim=sim, extension=ext, redshift=0.0, time_gyr=13.8)
    tg_core_halo = types.ModuleType("tangos.core.halo")
    tg_core_halo.Halo = lambda ts, hid, *_args: _HaloObj(ts, hid)
    tg_core.get_or_create_dictionary_item = lambda _s, name: name
    tg_core.HaloProperty = lambda h, key, val: h.props.__setitem__(key, val)
    tg_core.HaloLink = lambda *_args: None
    tg_core.halo = tg_core_halo
    tg.core = tg_core

    monkeypatch.setitem(sys.modules, "pynbody", pb)
    monkeypatch.setitem(sys.modules, "tangos", tg)
    monkeypatch.setitem(sys.modules, "tangos.core", tg_core)
    monkeypatch.setitem(sys.modules, "tangos.core.halo", tg_core_halo)
    return state


def _install_stub_dsps(monkeypatch):
    dsps_mod = types.ModuleType("dsps")
    dsps_mod.__version__ = "0.4.8-stub"
    cosmo_pkg = types.ModuleType("dsps.cosmology")
    flat_wcdm = types.ModuleType("dsps.cosmology.flat_wcdm")
    flat_wcdm.age_at_z = lambda z, om0, w0, wa, h: np.array([13.79 * (0.6766 / float(h)) / ((1.0 + float(z)) ** 1.15)])
    dust_pkg = types.ModuleType("dsps.dust")
    att_curves = types.ModuleType("dsps.dust.att_curves")
    sbl18_calls = []
    att_curves.calzetti00_k_lambda = lambda w: 2.659 * (-1.857 + 1.040 / np.maximum(np.asarray(w, dtype=float), 0.05)) + 4.05

    def _sbl18(w, uv_bump_ampl, plaw_slope):
        sbl18_calls.append((float(uv_bump_ampl), float(plaw_slope)))
        return att_curves.calzetti00_k_lambda(w) * np.power(np.asarray(w, dtype=float) / 0.55, float(plaw_slope)) + float(uv_bump_ampl) * 0.2

    att_curves.sbl18_k_lambda = _sbl18
    const_mod = types.ModuleType("dsps.constants")
    const_mod.L_SUN_CGS = 3.828e33

    dsps_mod.load_ssp_templates = lambda _p: types.SimpleNamespace(
        ssp_wave=np.geomspace(1000.0, 25000.0, 120),
        ssp_lgmet=np.array([-1.0, 0.0]),
        ssp_lg_age_gyr=np.linspace(-3.0, 1.1, 20),
        ssp_flux=np.ones((2, 20, 120)),
    )
    dsps_mod.calc_rest_sed_sfh_table_lognormal_mdf = lambda t, sfr, *_args: types.SimpleNamespace(
        rest_sed=np.full(120, float(np.mean(sfr)) * 1e-4)
    )
    dsps_mod.cosmology = cosmo_pkg
    dsps_mod.dust = dust_pkg
    dsps_mod.constants = const_mod

    jax_mod = types.ModuleType("jax")
    jax_mod.__version__ = "0.4.35-stub"
    jax_mod.device_get = lambda x: np.asarray(x)
    jnp_mod = types.ModuleType("jax.numpy")
    jnp_mod.asarray = lambda x, dtype=None: np.asarray(x, dtype=dtype or float)
    jnp_mod.float32 = np.float32
    jax_mod.numpy = jnp_mod

    monkeypatch.setitem(sys.modules, "dsps", dsps_mod)
    monkeypatch.setitem(sys.modules, "dsps.cosmology", cosmo_pkg)
    monkeypatch.setitem(sys.modules, "dsps.cosmology.flat_wcdm", flat_wcdm)
    monkeypatch.setitem(sys.modules, "dsps.dust", dust_pkg)
    monkeypatch.setitem(sys.modules, "dsps.dust.att_curves", att_curves)
    monkeypatch.setitem(sys.modules, "dsps.constants", const_mod)
    monkeypatch.setitem(sys.modules, "jax", jax_mod)
    monkeypatch.setitem(sys.modules, "jax.numpy", jnp_mod)
    return sbl18_calls


def _install_stub_ytree(monkeypatch):
    yt_mod = types.ModuleType("ytree")
    yt_mod.__version__ = "3.3.1-stub"

    class _Qty:
        def __init__(self, val):
            self.value = val

        def to(self, _u):
            return self

    class _Node(dict):
        pass

    class _Arbor(list):
        pass

    def _load(path):
        lines = [
            ln.strip()
            for ln in Path(path).read_text(encoding="utf-8", errors="replace").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
        nodes = []
        for idx, ln in enumerate(lines):
            parts = ln.split()
            if len(parts) == 1 and parts[0].isdigit():
                continue
            nodes.append(
                _Node(
                    uid=int(parts[1]) if len(parts) > 1 else idx,
                    scale_factor=float(parts[0]),
                    mass=_Qty(float(parts[10]) if len(parts) > 10 else 1e12),
                    virial_radius=_Qty(float(parts[11]) if len(parts) > 11 else 180.0),
                    spin=float(parts[26]) if len(parts) > 26 else 0.036,
                )
            )
        if nodes:
            nodes[0]["prog"] = nodes
        return _Arbor(nodes[:1])

    yt_mod.load = _load
    monkeypatch.setitem(sys.modules, "ytree", yt_mod)


def _install_stub_statmorph(monkeypatch):
    sm = types.ModuleType("statmorph")
    sm.__version__ = "0.7.3-stub"
    seen_psfs = []

    def _source_morphology(img_sub, segmap, **kwargs):
        psf = kwargs.get("psf")
        if psf is not None:
            if not isinstance(psf, np.ndarray):
                raise TypeError("psf must be a numpy ndarray so psf / np.sum(psf) succeeds")
            _ = psf / np.sum(psf)
        seen_psfs.append(psf)
        gy, gx = np.gradient(np.asarray(img_sub, dtype=float))
        grad = float(np.mean(np.hypot(gy, gx)))
        return [
            types.SimpleNamespace(
                gini=0.54,
                m20=-1.82,
                concentration=2.95 + 0.01 * min(grad, 10.0),
                asymmetry=0.06,
                smoothness=0.02,
                sersic_n=1.15,
                sersic_rhalf=8.1,
                sersic_ellip=0.28,
                sersic_theta=0.55,
                rpetro_circ=14.2,
                rhalf_circ=7.6,
            )
        ]

    sm.source_morphology = _source_morphology
    monkeypatch.setitem(sys.modules, "statmorph", sm)
    return seen_psfs


def test_pynbody_validation_confinement_and_offline(monkeypatch, tmp_path: Path) -> None:
    state = _install_stub_pynbody_tangos(monkeypatch)
    mod = _load_adapter("pynbody-tangos")

    with pytest.raises(ValueError, match="log10_m200"):
        mod.compute({}, _defaults("pynbody-tangos", log10_m200=20.0, figure=False))
    with pytest.raises(ValueError, match="alignment"):
        mod.compute({}, _defaults("pynbody-tangos", alignment="bad_mode", figure=False))

    bad_ext = tmp_path / "bad.json"
    bad_ext.write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError, match="extension"):
        mod.compute(
            {"snapshot": str(bad_ext)},
            _defaults("pynbody-tangos", allowed_roots=[str(tmp_path)], figure=False),
        )

    outside = tmp_path / "outside" / "part.csv"
    outside.parent.mkdir()
    outside.write_text(LAB_SPECS["pynbody-tangos"]["demo"].read_text(encoding="utf-8"), encoding="utf-8")
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    # Absolute path outside cwd is rejected even when neither allowed_roots nor CGS_LAB_INPUT_ROOT is set
    monkeypatch.chdir(allowed)
    with pytest.raises(ValueError, match="escapes working directory"):
        mod.compute({"snapshot": str(outside)}, _defaults("pynbody-tangos", figure=False))
    # CGS_LAB_INPUT_ROOT takes precedence over opt['allowed_roots']
    monkeypatch.setenv("CGS_LAB_INPUT_ROOT", str(allowed))
    with pytest.raises(ValueError, match="outside allowed input roots"):
        mod.compute(
            {"snapshot": str(outside)},
            _defaults("pynbody-tangos", allowed_roots=[str(outside.parent)], figure=False),
        )
    monkeypatch.delenv("CGS_LAB_INPUT_ROOT", raising=False)
    # Leaf symlink rejected by O_NOFOLLOW
    sym_csv = allowed / "link.csv"
    sym_csv.symlink_to(outside)
    with pytest.raises(ValueError, match="could not be opened"):
        mod.compute({"snapshot": str(sym_csv)}, _defaults("pynbody-tangos", figure=False))

    # Run via runtime with demo CSV (cwd=job, matching labs_api.rs)
    rt = _load_runtime()
    job = tmp_path / "pb_job"
    job.mkdir()
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": "pynbody-tangos",
                "action": "analyze",
                "entry": "adapter.py:analyze",
                "toolkit_dir": str(ROOT / "toolkits" / "pynbody-tangos"),
                "inputs": {"snapshot": str(LAB_SPECS["pynbody-tangos"]["demo"])},
                "options": _defaults("pynbody-tangos", figure=True),
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.chdir(job)
    assert rt.run_job(job) == 0
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "pynbody+tangos"
    assert res["n_particles"] == 24
    assert len(res["tangos_track"]) == 8
    assert (job / "artifacts" / "profile.png").is_file()
    assert (job / "run.py").is_file()

    # Check disk_size is passed to angmom.faceon (not cen_size)
    state["angmom_calls"].clear()
    mod.compute({}, _defaults("pynbody-tangos", align_radius_kpc=15.0, figure=False))
    assert state["angmom_calls"] == [("faceon", "15.0 kpc")]

    # Uploaded Tangos DB with missing halo_id and failing M200 query must warn & avoid particle-count fabrication
    fake_db = allowed / "broken.db"
    fake_db.write_bytes(b"SQLite format 3\x00" + b"\x00" * 64)
    state["fail_m200"] = True
    state["sim_halo_num"] = 7
    res_fail_db = mod.compute(
        {"tangos_db": str(fake_db)},
        _defaults("pynbody-tangos", halo_id=99, allowed_roots=[str(allowed)], figure=False),
    )
    assert res_fail_db["tangos_executed"] is False
    assert res_fail_db["tangos_track"] == []
    assert res_fail_db["halo_id"] == 7
    assert any("halo_id=99" in w for w in res_fail_db["warnings"])
    assert any("M200" in w for w in res_fail_db["warnings"])


def test_dsps_validation_ssp_preflight_and_offline(monkeypatch, tmp_path: Path) -> None:
    sbl18_calls = _install_stub_dsps(monkeypatch)
    mod = _load_adapter("dsps")

    monkeypatch.delenv("CGS_DSPS_SSP_FILE", raising=False)
    monkeypatch.delenv("DSPS_DRN", raising=False)

    with pytest.raises(FileNotFoundError, match="SSP templates not found"):
        mod.compute({}, _defaults("dsps", mode="sps", figure=False))

    with pytest.raises(ValueError, match="redshift"):
        mod.compute({}, _defaults("dsps", redshift=-1.0, figure=False))

    # Valid cosmology_dust + SFH run without SSP file; mstar_formed_msun truncates at t_obs_gyr
    monkeypatch.chdir(ROOT)
    res_lo = mod.compute({"sfh_table": str(LAB_SPECS["dsps"]["demo"])}, _defaults("dsps", mode="auto", redshift=0.5, figure=False))
    res_hi = mod.compute({"sfh_table": str(LAB_SPECS["dsps"]["demo"])}, _defaults("dsps", mode="auto", redshift=1.5, figure=False))
    assert res_lo["upstream_scope"] == "cosmology_dust"
    assert res_lo["t_obs_gyr"] > 0.0
    assert len(res_lo["attenuation_curve"]) == 11
    assert res_hi["mstar_formed_msun"] < res_lo["mstar_formed_msun"]

    # With valid HDF5 magic bytes SSP file, runs full SPS with sbl18 in upstream (uv_bump, dust_delta) order
    ssp_h5 = tmp_path / "ssp_data_fsps_v3.2_lgmet_age.h5"
    ssp_h5.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 64)
    rt = _load_runtime()
    job = tmp_path / "dsps_job"
    job.mkdir()
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": "dsps",
                "action": "synthesize",
                "entry": "adapter.py:synthesize",
                "toolkit_dir": str(ROOT / "toolkits" / "dsps"),
                "inputs": {
                    "sfh_table": str(LAB_SPECS["dsps"]["demo"]),
                    "ssp_templates": str(ssp_h5),
                },
                "options": _defaults("dsps", mode="sps", dust_law="sbl18", uv_bump=2.5, dust_delta=-0.3, figure=True),
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.chdir(job)
    sbl18_calls.clear()
    assert rt.run_job(job) == 0
    assert sbl18_calls == [(2.5, -0.3), (2.5, -0.3)]
    res2 = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res2["upstream_scope"] == "sps"
    assert len(res2["sed_samples"]) == 120
    assert (job / "artifacts" / "dsps.png").is_file()


def test_rockstar_ytree_validation_and_offline(monkeypatch, tmp_path: Path) -> None:
    _install_stub_ytree(monkeypatch)
    mod = _load_adapter("rockstar")
    monkeypatch.delenv("ROCKSTAR_EXE", raising=False)

    with pytest.raises(ValueError, match="fof_linking_length"):
        mod.compute({}, _defaults("rockstar", mode="ytree_reader", fof_linking_length=0.99, figure=False))

    # CSV halo catalog parsing (subhalo catalog computes shmf_alpha)
    csv_cat = tmp_path / "subhalos.csv"
    csv_cat.write_text(
        "id,m_vir_msun,r_vir_kpc,spin_bullock\n1,9.0e10,45.0,0.042\n2,3.0e10,31.0,0.031\n3,1.2e10,22.0,0.028\n",
        encoding="utf-8",
    )
    res_csv = mod.compute(
        {"catalog": str(csv_cat)},
        _defaults("rockstar", mode="ytree_reader", allowed_roots=[str(tmp_path)], figure=False),
    )
    assert res_csv["engine"] == "ytree"
    assert res_csv["n_halos"] == 3
    assert res_csv["shmf_alpha"] is not None

    # Runtime execution with demo Consistent-Trees .dat file: progenitor track has n_halos == 4 and shmf_alpha is None
    rt = _load_runtime()
    job = tmp_path / "rs_job"
    job.mkdir()
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": "rockstar",
                "action": "analyze",
                "entry": "adapter.py:analyze",
                "toolkit_dir": str(ROOT / "toolkits" / "rockstar"),
                "inputs": {"catalog": str(LAB_SPECS["rockstar"]["demo"])},
                "options": _defaults("rockstar", mode="ytree_reader", figure=True),
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.chdir(job)
    assert rt.run_job(job) == 0
    res_tree = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res_tree["n_halos"] == 4
    assert res_tree["shmf_alpha"] is None
    assert res_tree["rockstar_binary_executed"] is False
    assert (job / "artifacts" / "shmf.png").is_file()


def test_galfit_statmorph_validation_and_offline(monkeypatch, tmp_path: Path) -> None:
    seen_psfs = _install_stub_statmorph(monkeypatch)
    mod = _load_adapter("galfit")
    monkeypatch.delenv("GALFIT_EXE", raising=False)

    # Stub astropy.convolution.Gaussian2DKernel that rejects direct division (matching real Astropy)
    astropy_mod = types.ModuleType("astropy")
    astropy_conv = types.ModuleType("astropy.convolution")

    class _FakeKernel:
        def __init__(self, x_stddev=1.0):
            self.array = np.ones((5, 5), dtype=float) / 25.0

        def normalize(self):
            self.array = self.array / np.sum(self.array)

        def __truediv__(self, _other):
            raise TypeError("unsupported operand type(s) for /: 'Gaussian2DKernel' and 'float'")

    astropy_conv.Gaussian2DKernel = _FakeKernel
    astropy_conv.convolve = lambda img, _k, boundary="extend": img
    astropy_mod.convolution = astropy_conv
    monkeypatch.setitem(sys.modules, "astropy", astropy_mod)
    monkeypatch.setitem(sys.modules, "astropy.convolution", astropy_conv)

    with pytest.raises(ValueError, match="snr"):
        mod.compute({}, _defaults("galfit", mode="statmorph", snr=1.0, figure=False))

    # Non-rectangular grid rejected
    bad_grid = tmp_path / "bad_grid.csv"
    bad_grid.write_text("1,2,3,4,5,6,7,8\n" * 7 + "1,2,3\n", encoding="utf-8")
    with pytest.raises(ValueError, match="expected rectangular"):
        mod.compute(
            {"image": str(bad_grid)},
            _defaults("galfit", mode="statmorph", allowed_roots=[str(tmp_path)], figure=False),
        )

    rt = _load_runtime()
    job = tmp_path / "gf_job"
    job.mkdir()
    (job / "request.json").write_text(
        json.dumps(
            {
                "toolkit": "galfit",
                "action": "fit",
                "entry": "adapter.py:fit",
                "toolkit_dir": str(ROOT / "toolkits" / "galfit"),
                "inputs": {"image": str(LAB_SPECS["galfit"]["demo"])},
                "options": _defaults("galfit", mode="statmorph", figure=True),
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.chdir(job)
    assert rt.run_job(job) == 0
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "statmorph"
    assert res["compiled_galfit_binary_used"] is False
    assert res["shape"] == [24, 24]
    assert (job / "artifacts" / "morphology.png").is_file()

    # Direct compute with psf_fwhm_px > 0 passes ndarray psf_kernel.array to statmorph
    seen_psfs.clear()
    mod.compute({}, _defaults("galfit", mode="statmorph", psf_fwhm_px=2.2, figure=False))
    assert len(seen_psfs) == 1 and isinstance(seen_psfs[0], np.ndarray)


def test_cigale_validation_and_offline_stub(monkeypatch, tmp_path: Path) -> None:
    mod = _load_adapter("cigale")
    fake_pc = types.ModuleType("pcigale")
    fake_pc.__version__ = "2025.1-stub"
    monkeypatch.setitem(sys.modules, "pcigale", fake_pc)
    monkeypatch.delenv("CIGALE_DB_PATH", raising=False)

    # Newline in bands is rejected to prevent ConfigObj injection outside HTTP
    with pytest.raises(ValueError, match="single-line"):
        mod.compute({}, _defaults("cigale", bands="sdss.gp\n[evil]", figure=False))

    # pdf_analysis without observations must fail honestly
    with pytest.raises(ValueError, match="requires an uploaded observations"):
        mod.compute({}, _defaults("cigale", analysis_method="pdf_analysis", figure=False))

    # Stub astropy.table.Table for savefluxes models-block-0.fits + 0_model.fits parsing
    astropy_mod = types.ModuleType("astropy")
    astropy_tbl = types.ModuleType("astropy.table")

    class _FakeTable(dict):
        def __init__(self, cols):
            super().__init__(cols)
            self.colnames = list(cols.keys())
            self._len = len(next(iter(cols.values()))) if cols else 0

        def __len__(self):
            return self._len

        def __getitem__(self, key):
            if isinstance(key, int):
                return {c: self[c][key] for c in self.colnames}
            return super().__getitem__(key)

        @classmethod
        def read(cls, path):
            p = Path(path)
            if p.name.startswith("models-block-"):
                return cls({
                    "id": [0],
                    "sfh.sfr": [2.45],
                    "stellar.m_star": [1.5e10],
                    "sfhdelayed.tau_main": [2000.0],
                    "sdss.gp": [0.85],
                    "sdss.rp": [1.42],
                })
            if p.name.endswith("_model.fits"):
                return cls({
                    "wavelength": [400.0, 600.0, 800.0],
                    "Fnu": [0.75, 1.35, 1.80],
                    "L_lambda_total": [1e35, 1.2e35, 9e34],
                })
            raise AssertionError(f"Unexpected FITS path: {p}")

    astropy_tbl.Table = _FakeTable
    astropy_mod.table = astropy_tbl
    monkeypatch.setitem(sys.modules, "astropy", astropy_mod)
    monkeypatch.setitem(sys.modules, "astropy.table", astropy_tbl)

    captured_inis = []

    # Mock subprocess.run for git lfs + pcigale check + pcigale run
    def _fake_subproc(cmd, *args, **kwargs):
        if list(cmd[:3]) == ["git", "lfs", "version"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="git-lfs/3.5.1\n", stderr="")
        if list(cmd[-2:]) == ["pcigale", "check"]:
            cwd = Path(kwargs["cwd"])
            ini_txt = (cwd / "pcigale.ini").read_text(encoding="utf-8")
            captured_inis.append(ini_txt)
            return subprocess.CompletedProcess(cmd, 0, stdout="check ok", stderr="")
        if list(cmd[-2:]) == ["pcigale", "run"]:
            cwd = Path(kwargs["cwd"])
            out = cwd / "out"
            out.mkdir(exist_ok=True)
            if "analysis_method = savefluxes" in (cwd / "pcigale.ini").read_text(encoding="utf-8"):
                (out / "models-block-0.fits").write_bytes(b"FAKEFITS")
                (out / "0_model.fits").write_bytes(b"FAKEFITS")
            return subprocess.CompletedProcess(cmd, 0, stdout="run ok", stderr="")
        raise AssertionError(f"Unexpected subprocess command: {cmd}")

    monkeypatch.setattr(subprocess, "run", _fake_subproc)
    monkeypatch.chdir(ROOT)
    res = mod.compute(
        {"observations": str(LAB_SPECS["cigale"]["demo"])},
        _defaults("cigale", figure=False),
    )
    assert res["analysis_method"] == "pdf_analysis"
    assert res["observation_count"] == 10
    assert res["git_lfs_available"] is True

    # savefluxes parses models-block-*.fits + *_model.fits and preserves uploaded pcigale.ini redshift
    custom_ini = tmp_path / "custom_pcigale.ini"
    custom_ini.write_text(
        (ROOT / "toolkits" / "cigale" / "examples" / "demo_pcigale.ini")
        .read_text(encoding="utf-8")
        .replace("redshift = 0.15", "redshift = 0.72"),
        encoding="utf-8",
    )
    captured_inis.clear()
    res_sf = mod.compute(
        {"pcigale_ini": str(custom_ini)},
        _defaults("cigale", analysis_method="savefluxes", allowed_roots=[str(tmp_path)], figure=False),
    )
    assert res_sf["analysis_method"] == "savefluxes"
    assert res_sf["redshift"] == pytest.approx(0.72)
    assert "redshift = 0.72" in captured_inis[-1]
    assert res_sf["metrics"]["sfh.sfr"] == pytest.approx(2.45)
    assert [b["band"] for b in res_sf["photometry"]] == ["sdss.gp", "sdss.rp"]
    assert res_sf["sed_point_count"] == 3

    # Database error from pcigale check surfaces actionable template DB + git-lfs hint
    def _db_fail_subproc(cmd, *args, **kwargs):
        if list(cmd[:3]) == ["git", "lfs", "version"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="git-lfs/3.5.1\n", stderr="")
        return subprocess.CompletedProcess(cmd, 2, stdout="", stderr="sqlite database missing")

    monkeypatch.setattr(subprocess, "run", _db_fail_subproc)
    with pytest.raises(RuntimeError, match="template database"):
        mod.compute({}, _defaults("cigale", analysis_method="savefluxes", figure=False))


# ---------------------------------------------------------------------------
# 4. Real managed uv environment tests + run.py export parity
# ---------------------------------------------------------------------------


def test_real_upstream_pynbody_tangos_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("cgm", "pynbody")
    if py is None:
        pytest.skip("pynbody not installed and managed cgm env unavailable")
    opts = _defaults("pynbody-tangos", n_particles=600, n_bins=12, n_tree_steps=5, figure=True)
    proc, job, ev = _run_job("pynbody-tangos", py, tmp_path / "run", {}, opts)
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["v_max_kms"] > 0
    assert len(res["profile_bins"]) >= 6

    p_exp = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=180)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_dsps_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("jax", "dsps")
    if py is None:
        pytest.skip("dsps not installed and managed jax env unavailable")
    opts = _defaults("dsps", mode="cosmology_dust", dust_law="sbl18", figure=True)
    proc, job, ev = _run_job(
        "dsps", py, tmp_path / "run", {"sfh_table": str(LAB_SPECS["dsps"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["t_obs_gyr"] > 0.0
    assert res["dust_law"] == "sbl18"

    p_exp = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=180)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_rockstar_ytree_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("cgm", "ytree")
    if py is None:
        pytest.skip("ytree not installed and managed cgm env unavailable")
    opts = _defaults("rockstar", mode="ytree_reader", figure=True)
    proc, job, ev = _run_job(
        "rockstar", py, tmp_path / "run", {"catalog": str(LAB_SPECS["rockstar"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "ytree"
    assert res["n_halos"] == 4
    assert res["shmf_alpha"] is None

    p_exp = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=180)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_galfit_statmorph_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("sed", "statmorph")
    if py is None:
        pytest.skip("statmorph not installed and managed sed env unavailable")
    opts = _defaults("galfit", mode="statmorph", figure=True)
    proc, job, ev = _run_job(
        "galfit", py, tmp_path / "run", {"image": str(LAB_SPECS["galfit"]["demo"])}, opts
    )
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["engine"] == "statmorph"
    assert res["compiled_galfit_binary_used"] is False
    assert res["gini"] is not None

    p_exp = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=180)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res


def test_real_upstream_cigale_and_run_py_parity(tmp_path: Path) -> None:
    py = _upstream_python("cigale", "pcigale")
    if py is None:
        pytest.skip("pcigale not installed and managed cigale env unavailable")
    opts = _defaults("cigale", analysis_method="savefluxes", figure=True)
    proc, job, ev = _run_job("cigale", py, tmp_path / "run", {}, opts)
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True
    res = json.loads((job / "artifacts" / "results.json").read_text(encoding="utf-8"))
    assert res["analysis_method"] == "savefluxes"

    p_exp = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=180)
    assert p_exp.returncode == 0, p_exp.stderr
    assert json.loads((job / "run_py_results.json").read_text(encoding="utf-8")) == res
