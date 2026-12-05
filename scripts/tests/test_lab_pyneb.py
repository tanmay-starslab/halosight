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


def run_job(tmp_path: Path, toolkit_dir: Path, entry: str, inputs: dict, options: dict):
    job = tmp_path / "job"
    job.mkdir()
    (job / "request.json").write_text(json.dumps({
        "toolkit": toolkit_dir.name, "action": "a", "entry": entry,
        "toolkit_dir": str(toolkit_dir), "inputs": inputs, "options": options,
    }))
    proc = subprocess.run([sys.executable, "-I", str(RUNTIME), "--job-dir", str(job)],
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


# ---------------------------------------------------------------- PyNeb (real package)

try:
    import pyneb as pn
except ImportError:  # CI pins PyNeb; elsewhere only the runtime tests run
    pn = None
needs_pyneb = pytest.mark.skipif(pn is None, reason="PyNeb not installed")


def load_adapter():
    spec = importlib.util.spec_from_file_location("pyneb_lab_adapter", PYNEB_DIR / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@needs_pyneb
def test_manifest_choices_exist_in_installed_pyneb():
    opts = {o["id"]: o for o in MANIFEST["options"]}
    for diag in opts["temp_diag"]["choices"] + opts["den_diag"]["choices"]:
        assert diag in pn.diags_dict, diag
    laws = pn.RedCorr().getLaws()
    for law in opts["extinction_law"]["choices"]:
        assert law in laws, law


@needs_pyneb
def test_lab_recovers_demo_values_and_run_py_reproduces_them(tmp_path):
    opts = defaults(figure=False, mc_samples=20, seed=7)
    proc, job, ev = run_job(tmp_path, PYNEB_DIR, "adapter.py:diagnose", {"lines": str(DEMO)}, opts)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    engine = [e for e in ev if e["t"] == "engine"]
    assert engine and engine[0]["package"] == "PyNeb" and engine[0]["version"] == pn.__version__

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

    out = subprocess.run([sys.executable, "-I", "run.py"], cwd=job, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr
    assert "halosight" not in (job / "run.py").read_text().lower().split('"""', 2)[-1]
    assert json.loads((job / "run_py_results.json").read_text()) == res  # bit for bit


@needs_pyneb
def test_upstream_entry_point_is_what_computes(monkeypatch):
    calls = []
    real = pn.Diagnostics.getCrossTemDen

    def spy(self, *a, **k):
        calls.append(a[:2])
        return real(self, *a, **k)

    monkeypatch.setattr(pn.Diagnostics, "getCrossTemDen", spy)
    res = load_adapter().compute(str(DEMO), defaults(figure=False), log=lambda m: None)
    assert calls == [("[NII] 5755/6584", "[SII] 6731/6716")]
    assert res["pyneb_version"] == pn.__version__


@needs_pyneb
def test_unreadable_labels_and_missing_balmer_lines_fail_loudly(tmp_path):
    mod = load_adapter()
    bad = tmp_path / "bad.dat"
    bad.write_text(DEMO.read_text().replace("O3_5007A ", "O3_5007X ", 1))
    with pytest.raises(Exception, match="O3_5007X"):
        mod.compute(str(bad), defaults(figure=False), log=lambda m: None)

    no_balmer = tmp_path / "nobalmer.dat"
    no_balmer.write_text("\n".join(l for l in DEMO.read_text().splitlines() if not l.startswith("H1r_6563A")) + "\n")
    with pytest.raises(ValueError, match="H1r_6563A"):
        mod.compute(str(no_balmer), defaults(figure=False), log=lambda m: None)
    # already dereddened intensities need no Balmer pair
    res = mod.compute(str(no_balmer), defaults(figure=False, corrected=True), log=lambda m: None)
    assert res["extinction_law"] == "No correction"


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


@needs_pyneb
@pytest.mark.parametrize("layout", ["lines_in_rows", "lines_in_cols", "lines_in_rows_err_cols"])
@pytest.mark.parametrize("delim", ["whitespace", "comma", "tab"])
def test_every_offered_layout_and_delimiter_gives_the_same_answer(tmp_path, layout, delim):
    f = tmp_path / "lines.dat"
    _write_layout(f, layout, {"whitespace": " ", "comma": ",", "tab": "\t"}[delim])
    res = load_adapter().compute(str(f), defaults(figure=False, file_format=layout, delimiter=delim), log=lambda m: None)
    by = {o["name"]: o for o in res["objects"]}
    assert by["DEMO_A"]["Te"] == pytest.approx(10000, rel=0.01)
    assert by["DEMO_B"]["ne"] == pytest.approx(1000, rel=0.05)
