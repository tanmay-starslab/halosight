"""Lab framework runtime and the PyNeb reference lab.

The runtime tests need only the standard library. The PyNeb tests run the real package
(pinned in CI) on the synthetic demo file, check that the recovered Te, ne and abundances
match the values the file was generated with, and that the exported run.py, executed
outside HaloSight, reproduces the lab's numbers bit for bit.
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "toolkits" / "_runtime" / "halosight_lab_run.py"
PYNEB_DIR = ROOT / "toolkits" / "pyneb"
DEMO = PYNEB_DIR / "examples" / "demo-synthetic-nebula.dat"
MANIFEST = tomllib.loads((PYNEB_DIR / "toolkit.toml").read_text())


def defaults(**over):
    opts = {o["id"]: o["default"] for o in MANIFEST["options"]}
    opts.update(over)
    return opts


def load_runtime():
    spec = importlib.util.spec_from_file_location("halosight_lab_run_mod", RUNTIME)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run_job(
    tmp_path: Path,
    toolkit_dir: Path,
    entry: str,
    inputs: dict,
    options: dict,
    input_limits: dict | None = None,
    py: Path | None = None,
):
    job = tmp_path / "job"
    job.mkdir()
    payload = {
        "toolkit": toolkit_dir.name, "action": "a", "entry": entry,
        "toolkit_dir": str(toolkit_dir), "inputs": inputs, "options": options,
    }
    if input_limits is not None:
        payload["input_limits"] = input_limits
    (job / "request.json").write_text(json.dumps(payload))
    proc = subprocess.run([str(py or sys.executable), "-I", str(RUNTIME), "--job-dir", str(job)],
                          capture_output=True, text=True, timeout=600)
    events = [json.loads(line) for line in (job / "events.ndjson").read_text().splitlines()]
    return proc, job, events


# ---------------------------------------------------------------- runtime (stdlib only)

def test_runtime_records_events_artifacts_provenance_and_failures(tmp_path):
    tk = tmp_path / "fake"
    tk.mkdir()
    (tk / "adapter.py").write_text(
        "def ok(ctx, inputs, options):\n"
        "    ctx.engine('sum', 'fakepkg', '1.0')\n"
        "    rel = ctx.write_json('r.json', {'v': options['x'] * 2})\n"
        "    ctx.artifact('json', rel, 'r')\n"
        "    return {'v': options['x'] * 2}\n"
        "def escape(ctx, inputs, options):\n"
        "    ctx.artifact('raw', '../request.json', 'nope')\n"
        "def boom(ctx, inputs, options):\n"
        "    raise ValueError('bad input file')\n"
        "def run_script(action, inputs, options):\n"
        "    return 'print(1)\\n'\n"
    )
    data = tmp_path / "in.dat"
    data.write_text("1 2 3\n")

    proc, job, ev = run_job(tmp_path, tk, "adapter.py:ok", {"d": str(data)}, {"x": 21})
    assert proc.returncode == 0, proc.stderr
    assert ev[0]["t"] == "start" and ev[-1] == {**ev[-1], "t": "done", "ok": True, "summary": {"v": 42}}
    assert any(e["t"] == "engine" and e["package"] == "fakepkg" for e in ev)
    prov = json.loads((job / "provenance.json").read_text())
    assert prov["inputs"]["d"]["bytes"] == 6 and len(prov["inputs"]["d"]["sha256"]) == 64
    assert (job / "inputs" / "d__in.dat").read_text() == "1 2 3\n"
    assert (job / "run.py").is_file()

    for entry, msg in (("adapter.py:escape", "not a file inside the job"), ("adapter.py:boom", "bad input file")):
        sub = tmp_path / entry.split(":")[1]
        sub.mkdir()
        proc, _, ev = run_job(sub, tk, entry, {}, {})
        assert proc.returncode == 1
        assert ev[-1]["t"] == "done" and ev[-1]["ok"] is False and msg in ev[-1]["error"]


def test_runtime_refuses_adapter_outside_toolkit(tmp_path):
    tk = tmp_path / "fake"
    tk.mkdir()
    (tmp_path / "evil.py").write_text("def run(ctx, i, o):\n    return {}\n")
    proc, _, ev = run_job(tmp_path, tk, "../evil.py:run", {}, {})
    assert proc.returncode == 1 and "not found" in ev[-1]["error"]


def test_runtime_copy_dir_confined_and_caps(tmp_path):
    import os

    rt = load_runtime()
    src = tmp_path / "output_00001"
    (src / "sub").mkdir(parents=True)
    (src / "info.txt").write_bytes(b"hello")
    (src / "sub" / "data.bin").write_bytes(b"world!")

    dst = tmp_path / "dst_ok"
    total, digest = rt._copy_dir_confined(src, dst)
    assert total == 11
    assert len(digest) == 64
    assert (dst / "info.txt").read_bytes() == b"hello"
    assert (dst / "sub" / "data.bin").read_bytes() == b"world!"

    # max_bytes cap enforced across files
    with pytest.raises(ValueError, match="maximum allowed size"):
        rt._copy_dir_confined(src, tmp_path / "dst_small", max_bytes=10)

    # max_entries cap enforced
    with pytest.raises(ValueError, match="maximum entry limit"):
        rt._copy_dir_confined(src, tmp_path / "dst_entries", max_entries=2)

    if hasattr(os, "symlink"):
        # Confined internal regular-file symlink is materialized safely
        src_file_sym = tmp_path / "src_file_sym"
        (src_file_sym / "sub").mkdir(parents=True)
        (src_file_sym / "info.txt").write_bytes(b"abc")
        (src_file_sym / "alias.txt").symlink_to(src_file_sym / "info.txt")
        dst_file_sym = tmp_path / "dst_file_sym"
        total_sym, _ = rt._copy_dir_confined(src_file_sym, dst_file_sym)
        assert total_sym == 6
        assert not (dst_file_sym / "alias.txt").is_symlink()
        assert (dst_file_sym / "alias.txt").read_bytes() == b"abc"

        # Confined internal directory symlink is rejected explicitly (never silently dropped)
        src_dir_sym = tmp_path / "src_dir_sym"
        (src_dir_sym / "actual").mkdir(parents=True)
        (src_dir_sym / "actual" / "data.bin").write_bytes(b"123")
        (src_dir_sym / "snapshot").symlink_to(src_dir_sym / "actual")
        with pytest.raises(ValueError, match="directory symlink"):
            rt._copy_dir_confined(src_dir_sym, tmp_path / "dst_dir_sym")

        # Escaping file symlink is rejected
        outside = tmp_path / "outside.txt"
        outside.write_bytes(b"secret")
        src_esc = tmp_path / "src_esc"
        src_esc.mkdir()
        (src_esc / "leak.txt").symlink_to(outside)
        with pytest.raises(ValueError, match="escapes"):
            rt._copy_dir_confined(src_esc, tmp_path / "dst_esc")

        # Broken symlink is rejected
        src_broken = tmp_path / "src_broken"
        src_broken.mkdir()
        (src_broken / "dangling").symlink_to(tmp_path / "does_not_exist")
        with pytest.raises(ValueError, match="broken or unreadable"):
            rt._copy_dir_confined(src_broken, tmp_path / "dst_broken")

    if hasattr(os, "mkfifo"):
        src_fifo = tmp_path / "src_fifo"
        src_fifo.mkdir()
        os.mkfifo(src_fifo / "pipe.fifo")
        with pytest.raises(ValueError, match="not a regular file"):
            rt._copy_dir_confined(src_fifo, tmp_path / "dst_fifo")


def test_runtime_enforces_allow_dir_and_input_limits_on_run(tmp_path):
    tk = tmp_path / "tk"
    tk.mkdir()
    (tk / "adapter.py").write_text(
        "from pathlib import Path\n"
        "def inspect(ctx, inputs, options):\n"
        "    p = Path(inputs['snap'])\n"
        "    return {'files': sorted(x.name for x in p.iterdir())}\n"
    )
    snap = tmp_path / "output_00001"
    snap.mkdir()
    (snap / "a.dat").write_bytes(b"123456")

    # Without allow_dir, directory input must be rejected
    sub1 = tmp_path / "no_allow"
    sub1.mkdir()
    proc, _, ev = run_job(sub1, tk, "adapter.py:inspect", {"snap": str(snap)}, {})
    assert proc.returncode == 1
    assert "does not accept directories" in ev[-1]["error"]

    # With allow_dir=True and sufficient budget, directory input succeeds
    sub2 = tmp_path / "allow_ok"
    sub2.mkdir()
    proc, job, ev = run_job(
        sub2, tk, "adapter.py:inspect", {"snap": str(snap)}, {},
        input_limits={"snap": {"allow_dir": True, "max_bytes": 100, "max_entries": 10}},
    )
    assert proc.returncode == 0, proc.stderr
    assert ev[-1]["ok"] is True and ev[-1]["summary"] == {"files": ["a.dat"]}
    prov = json.loads((job / "provenance.json").read_text())
    assert prov["inputs"]["snap"]["kind"] == "directory"
    assert prov["inputs"]["snap"]["bytes"] == 6

    # If directory grows past max_bytes after queuing, runtime copy enforces budget
    sub3 = tmp_path / "allow_over"
    sub3.mkdir()
    proc, _, ev = run_job(
        sub3, tk, "adapter.py:inspect", {"snap": str(snap)}, {},
        input_limits={"snap": {"allow_dir": True, "max_bytes": 4, "max_entries": 10}},
    )
    assert proc.returncode == 1
    assert "maximum allowed size" in ev[-1]["error"]


# ---------------------------------------------------------------- PyNeb (real package)


def _upstream_python() -> Path | None:
    if (
        subprocess.run(
            [sys.executable, "-I", "-c", "import pyneb"],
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
        cur = base / "envs" / "cgm" / "current"
        if cur.is_file():
            py = cur.parent / cur.read_text(encoding="utf-8").strip() / rel_py
            if py.is_file():
                return py
    return None


def _require_upstream_python() -> Path:
    py = _upstream_python()
    if py is None:
        pytest.skip("PyNeb not installed and CGS_TEST_ENVS_ROOT/CGS_ENVS_DIR cgm env unavailable")
    return py


def _run_upstream_code(py: Path, code: str) -> str:
    proc = subprocess.run([str(py), "-I", "-c", code], capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    return proc.stdout


def _run_upstream_adapter(py: Path, body: str) -> str:
    return _run_upstream_code(
        py,
        (
            "import importlib.util\n"
            f"spec = importlib.util.spec_from_file_location('pyneb_lab_adapter', {str(PYNEB_DIR / 'adapter.py')!r})\n"
            "mod = importlib.util.module_from_spec(spec)\n"
            "spec.loader.exec_module(mod)\n"
            f"{body}"
        ),
    )


def load_adapter():
    spec = importlib.util.spec_from_file_location("pyneb_lab_adapter", PYNEB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_manifest_choices_exist_in_installed_pyneb():
    py = _require_upstream_python()
    opts = {o["id"]: o for o in MANIFEST["options"]}
    temp_den_choices = opts["temp_diag"]["choices"] + opts["den_diag"]["choices"]
    ext_choices = opts["extinction_law"]["choices"]
    _run_upstream_code(
        py,
        (
            "import pyneb as pn\n"
            f"for diag in {temp_den_choices!r}:\n"
            "    assert diag in pn.diags_dict, diag\n"
            "laws = pn.RedCorr().getLaws()\n"
            f"for law in {ext_choices!r}:\n"
            "    assert law in laws, law\n"
        ),
    )


def test_lab_recovers_demo_values_and_run_py_reproduces_them(tmp_path):
    py = _require_upstream_python()
    opts = defaults(figure=False, mc_samples=20, seed=7)
    proc, job, ev = run_job(tmp_path, PYNEB_DIR, "adapter.py:diagnose", {"lines": str(DEMO)}, opts, py=py)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    pyneb_version = _run_upstream_code(py, "import pyneb as pn; print(pn.__version__)").strip().splitlines()[-1]
    engine = [e for e in ev if e["t"] == "engine"]
    assert engine and engine[0]["package"] == "PyNeb" and engine[0]["version"] == pyneb_version

    res = json.loads((job / "artifacts" / "results.json").read_text())
    by = {o["name"]: o for o in res["objects"]}
    # generated at (1e4 K, 1e2 cm^-3) and (1.2e4 K, 1e3 cm^-3); DEMO_B also reddened, E(B-V)=0.2
    assert by["DEMO_A"]["Te"] == pytest.approx(10000, rel=0.01)
    assert by["DEMO_A"]["ne"] == pytest.approx(100, rel=0.05)
    assert by["DEMO_B"]["Te"] == pytest.approx(12000, rel=0.01)
    assert by["DEMO_B"]["ne"] == pytest.approx(1000, rel=0.05)
    assert by["DEMO_B"]["E_BV"] == pytest.approx(0.2, abs=0.03)
    assert by["DEMO_A"]["Te_p16"] < by["DEMO_A"]["Te"] < by["DEMO_A"]["Te_p84"]
    o3 = [a for a in res["abundances"] if a["name"] == "DEMO_A" and a["line"] == "O3_5007A"][0]
    assert o3["log12"] == pytest.approx(12 + math.log10(1.5e-4), abs=0.01)

    out = subprocess.run([str(py), "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text().lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text()) == res  # bit for bit


def test_upstream_entry_point_is_what_computes():
    py = _require_upstream_python()
    _run_upstream_adapter(
        py,
        (
            "import pyneb as pn\n"
            "calls = []\n"
            "real = pn.Diagnostics.getCrossTemDen\n"
            "def spy(self, *a, **k):\n"
            "    calls.append(a[:2])\n"
            "    return real(self, *a, **k)\n"
            "pn.Diagnostics.getCrossTemDen = spy\n"
            f"res = mod.compute({str(DEMO)!r}, {defaults(figure=False)!r}, log=lambda m: None)\n"
            "assert calls == [('[NII] 5755/6584', '[SII] 6731/6716')], calls\n"
            "assert res['pyneb_version'] == pn.__version__, res\n"
        ),
    )


def test_unreadable_labels_and_missing_balmer_lines_fail_loudly(tmp_path):
    py = _require_upstream_python()
    bad = tmp_path / "bad.dat"
    bad.write_text(DEMO.read_text().replace("O3_5007A ", "O3_5007X ", 1))
    no_balmer = tmp_path / "nobalmer.dat"
    no_balmer.write_text("\n".join(l for l in DEMO.read_text().splitlines() if not l.startswith("H1r_6563A")) + "\n")
    _run_upstream_adapter(
        py,
        (
            "try:\n"
            f"    mod.compute({str(bad)!r}, {defaults(figure=False)!r}, log=lambda m: None)\n"
            "except Exception as exc:\n"
            "    assert 'O3_5007X' in str(exc), exc\n"
            "else:\n"
            "    raise AssertionError('expected unreadable label to fail')\n"
            "try:\n"
            f"    mod.compute({str(no_balmer)!r}, {defaults(figure=False)!r}, log=lambda m: None)\n"
            "except ValueError as exc:\n"
            "    assert 'H1r_6563A' in str(exc), exc\n"
            "else:\n"
            "    raise AssertionError('expected missing H1r_6563A to fail')\n"
            f"res = mod.compute({str(no_balmer)!r}, {defaults(figure=False, corrected=True)!r}, log=lambda m: None)\n"
            "assert res['extinction_law'] == 'No correction', res\n"
        ),
    )


def _demo_table():
    rows = [r.split() for r in DEMO.read_text().splitlines() if r.strip()]
    names = rows[0][1:]
    vals = {r[0]: r[1:] for r in rows[1:]}
    return names, vals


def _write_layout(path: Path, layout: str, sep: str):
    names, vals = _demo_table()
    lines_ = [k for k in vals if not k.endswith("e")]
    j = sep.join
    if layout == "lines_in_rows":
        out = [j(["LINE", *names])] + [j([k, *v]) for k, v in vals.items()]
    elif layout == "lines_in_cols":
        head = ["NAME"] + [c for k in lines_ for c in (k, k + "e")]
        out = [j(head)] + [
            j([n] + [c for k in lines_ for c in (vals[k][i], vals[k + "e"][i])]) for i, n in enumerate(names)
        ]
    else:  # lines_in_rows_err_cols
        head = ["LINE"] + [c for n in names for c in (n, "err" + n)]
        out = [j(head)] + [j([k] + [c for i in range(len(names)) for c in (vals[k][i], vals[k + "e"][i])]) for k in lines_]
    path.write_text("\n".join(out) + "\n")


@pytest.mark.parametrize("layout", ["lines_in_rows", "lines_in_cols", "lines_in_rows_err_cols"])
@pytest.mark.parametrize("delim", ["whitespace", "comma", "tab"])
def test_every_offered_layout_and_delimiter_gives_the_same_answer(tmp_path, layout, delim):
    py = _require_upstream_python()
    f = tmp_path / "lines.dat"
    res_file = tmp_path / "res.json"
    _write_layout(f, layout, {"whitespace": " ", "comma": ",", "tab": "\t"}[delim])
    opts = defaults(figure=False, file_format=layout, delimiter=delim)
    _run_upstream_adapter(
        py,
        (
            "import json\n"
            "from pathlib import Path\n"
            f"res = mod.compute({str(f)!r}, {opts!r}, log=lambda m: None)\n"
            f"Path({str(res_file)!r}).write_text(json.dumps(res))\n"
        ),
    )
    res = json.loads(res_file.read_text())
    by = {o["name"]: o for o in res["objects"]}
    assert by["DEMO_A"]["Te"] == pytest.approx(10000, rel=0.01)
    assert by["DEMO_B"]["ne"] == pytest.approx(1000, rel=0.05)


def test_pyneb_adapter_validates_malformed_uploads_clearly(tmp_path, monkeypatch):
    import types

    fake_pn = types.ModuleType("pyneb")
    fake_pn.__version__ = "0.0.0-test"
    fake_pn.LINE_LABEL_LIST = {"O3": ["5007A"], "H1r": ["4861A", "6563A"]}
    fake_pn.BLEND_LIST = []

    class _FakeObs:
        def readData(self, *args, **kwargs):
            raise RuntimeError("raw internal parser failure")

    fake_pn.Observation = _FakeObs
    monkeypatch.setitem(sys.modules, "pyneb", fake_pn)
    monkeypatch.setitem(sys.modules, "numpy", types.ModuleType("numpy"))

    mod = load_adapter()

    bad_bin = tmp_path / "binary.dat"
    bad_bin.write_bytes(b"\xff\xfe\x00\x01")
    with pytest.raises(ValueError, match="UTF-8"):
        mod.compute(str(bad_bin), defaults(figure=False), log=lambda m: None)

    comments_only = tmp_path / "comments.dat"
    comments_only.write_text("# comment only\n\n")
    with pytest.raises(ValueError, match="empty"):
        mod.compute(str(comments_only), defaults(figure=False), log=lambda m: None)

    single_row = tmp_path / "one_row.dat"
    single_row.write_text("LINE OBJ1\n")
    with pytest.raises(ValueError, match="header row and at least one data row"):
        mod.compute(str(single_row), defaults(figure=False), log=lambda m: None)

    comma_mismatch = tmp_path / "comma_mismatch.dat"
    comma_mismatch.write_text("LINE,OBJ1\nO3_5007A,424.7\n")
    with pytest.raises(ValueError, match="Delimiter"):
        mod.compute(str(comma_mismatch), defaults(figure=False, delimiter="whitespace"), log=lambda m: None)

    comma_space_mismatch = tmp_path / "comma_space_mismatch.dat"
    comma_space_mismatch.write_text("LINE, OBJ1\nO3_5007A, 424.7\n")
    with pytest.raises(ValueError, match="Delimiter"):
        mod.compute(str(comma_space_mismatch), defaults(figure=False, delimiter="whitespace"), log=lambda m: None)

    unparseable = tmp_path / "unparseable.dat"
    unparseable.write_text("LINE OBJ1\nO3_5007A bad_float\n")
    with pytest.raises(ValueError, match="could not parse the line file"):
        mod.compute(str(unparseable), defaults(figure=False), log=lambda m: None)


def test_pyneb_adapter_validates_original_balmer_fluxes_before_mc(tmp_path, monkeypatch):
    import numpy as np
    import types

    fake_pn = types.ModuleType("pyneb")
    fake_pn.__version__ = "0.0.0-test"
    fake_pn.LINE_LABEL_LIST = {"O3": ["5007A"], "H1r": ["4861A", "6563A"], "N2": ["5755A", "6584A"], "S2": ["6716A", "6731A"]}
    fake_pn.BLEND_LIST = []
    fake_pn.diags_dict = {"[NII] 5755/6584": ("N2", "L(5755)/L(6584)"), "[SII] 6731/6716": ("S2", "L(6731)/L(6716)")}

    class _Line:
        def __init__(self, label, vals):
            self.label = label
            self.atom = label.split("_")[0]
            self.obsIntens = np.array(vals, dtype=float)
            self.corrIntens = self.obsIntens
            self.to_eval = "L(5007)"

    class _FakeObs:
        def __init__(self):
            self.lineLabels = ["H1r_4861A", "H1r_6563A"]
            self.n_obs = 1
            self.names = ["OBJ1"]
            self.extinction = types.SimpleNamespace(law="CCM89", E_BV=np.array([0.1]))
            self._lines = {}

        def readData(self, path, *args, **kwargs):
            text = Path(path).read_text()
            for row in text.splitlines()[1:]:
                parts = row.split()
                if parts and parts[0] in ("H1r_4861A", "H1r_6563A"):
                    self._lines[parts[0]] = _Line(parts[0], [float(parts[1])])

        def getLine(self, label):
            return self._lines.get(label)

        def addMonteCarloObs(self, N, random_seed=None):
            # Inject a nonpositive MC realization (e.g. from large err_default) alongside valid orig flux.
            for line in self._lines.values():
                orig = float(line.obsIntens[0])
                line.obsIntens = np.array([orig] + [-5.0 if i == 0 else orig for i in range(N)], dtype=float)
            self.extinction.E_BV = np.array([0.1] * (N + 1), dtype=float)

        def def_EBV(self, **kwargs):
            pass

        def correctData(self, **kwargs):
            pass

        def getUniqueAtoms(self):
            return []

    class _FakeDiags:
        def __init__(self):
            self.diags = {"[NII] 5755/6584": True, "[SII] 6731/6716": True}

        def addDiagsFromObs(self, obs):
            pass

        def getCrossTemDen(self, *args, **kwargs):
            n = kwargs["obs"].extinction.E_BV.size
            te = np.array([10000.0] + [np.nan if i == 0 else 10100.0 for i in range(n - 1)])
            ne = np.array([100.0] + [np.nan if i == 0 else 105.0 for i in range(n - 1)])
            return te, ne

    fake_pn.Observation = _FakeObs
    fake_pn.Diagnostics = _FakeDiags
    monkeypatch.setitem(sys.modules, "pyneb", fake_pn)
    monkeypatch.setitem(sys.modules, "numpy", np)

    mod = load_adapter()

    # Valid positive original Balmer fluxes must succeed even if an MC realization draws <= 0.
    valid_mc = tmp_path / "valid_mc.dat"
    valid_mc.write_text("LINE OBJ1\nH1r_4861A 100.0\nH1r_6563A 286.0\n")
    res = mod.compute(str(valid_mc), defaults(figure=False, abundances=False, mc_samples=4, seed=1), log=lambda m: None)
    assert res["objects"][0]["Te"] == pytest.approx(10000.0)
    assert res["objects"][0]["Te_p16"] == pytest.approx(10100.0)

    # Nonpositive original Balmer flux must still fail clearly even when mc_samples > 0.
    bad_orig = tmp_path / "bad_orig.dat"
    bad_orig.write_text("LINE OBJ1\nH1r_4861A 0.0\nH1r_6563A 286.0\n")
    with pytest.raises(ValueError, match="finite positive"):
        mod.compute(str(bad_orig), defaults(figure=False, abundances=False, mc_samples=4, seed=1), log=lambda m: None)
