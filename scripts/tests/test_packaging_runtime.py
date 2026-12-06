"""Behaviour tests for the release guards, the Apptainer runscript, the HPC launcher and the
stellar smoothing-length fallback (audit platform.desktop.packaging, round 2)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import release_checks  # noqa: E402

DEF = (ROOT / "packaging" / "halosight.def").read_text(encoding="utf-8")
LAUNCHER = ROOT / "scripts" / "halosight-hpc"


def _section(name: str) -> str:
    m = re.search(rf"(?ms)^%{name}\b[^\n]*\n(.*?)(?=^%[a-z]|\Z)", DEF)
    assert m, f"missing %{name}"
    return m.group(1)


# ---------------------------------------------------------------- release.yml guards

@pytest.mark.parametrize(
    "event,ref,state,ok",
    [
        ("push", "refs/tags/v1.2.3", "none", True),
        ("push", "refs/tags/v1.2.3", "draft", True),
        ("push", "refs/tags/v1.2.3", "published", False),  # never replace published assets
        ("push", "refs/tags/v1.2.4", "none", False),  # tag does not match the manifest
        ("push", "refs/heads/main", "none", False),
        ("workflow_dispatch", "refs/heads/main", "none", True),
        ("workflow_dispatch", "refs/heads/feat/x", "none", False),
        ("workflow_dispatch", "refs/heads/main", "published", False),
        ("pull_request", "refs/pull/1/merge", "none", False),
        ("push", "refs/tags/v1.2.3", "weird", False),
    ],
)
def test_release_ref_guard(event, ref, state, ok):
    assert (release_checks.check_ref(event, ref, "v1.2.3", state) is None) is ok
    rc = release_checks.main(["ref", "--event", event, "--ref", ref, "--tag", "v1.2.3", "--state", state])
    assert (rc == 0) is ok


OBJDUMP = """
0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.2.5) free
0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.34)  __libc_start_main
0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.35)  hypot
0000000000000000      DF *UND*  0000000000000000 (GLIBC_PRIVATE) _dl_x
"""


def test_glibc_parser_takes_numeric_maximum():
    assert release_checks.max_glibc(OBJDUMP) == (2, 35)
    assert release_checks.max_glibc("(GLIBC_2.9) a\n(GLIBC_2.17) b") == (2, 17)  # not string order
    assert release_checks.max_glibc("no versions") is None


@pytest.mark.skipif(shutil.which("objdump") is None, reason="objdump not installed")
def test_glibc_check_on_a_real_binary():
    need = release_checks.max_glibc(subprocess.run(["objdump", "-T", sys.executable], capture_output=True, text=True).stdout)
    if need is None:
        pytest.skip("interpreter is statically linked")
    v = ".".join(map(str, need))
    assert release_checks.main(["glibc", "--max", v, sys.executable, str(LAUNCHER)]) == 0  # scripts are skipped
    lower = ".".join(map(str, need[:-1] + (need[-1] - 1,)))
    assert release_checks.main(["glibc", "--max", lower, sys.executable]) == 1


def test_release_workflow_wiring():
    yaml = pytest.importorskip("yaml")
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    jobs = wf["jobs"]
    assert jobs["ci"]["uses"] == "./.github/workflows/ci.yml"
    assert set(jobs["publish-tauri"]["needs"]) == {"prepare-release", "ci"}
    steps = jobs["publish-tauri"]["steps"]
    tauri = next(s for s in steps if str(s.get("uses", "")).startswith("tauri-apps/tauri-action"))
    assert tauri["with"]["releaseDraft"] is True
    guard = " ".join(s.get("run", "") for s in jobs["prepare-release"]["steps"])
    assert "release_checks.py ref" in guard and "GITHUB_REF" in guard
    assert "release_checks.py updater-config" in guard
    assert "verify_release_readiness.py --base-ref HEAD" in guard
    assert any("release_checks.py updater-config" in s.get("run", "") for s in steps)
    assert any("release_checks.py glibc --max 2.35" in s.get("run", "") for s in steps)
    publish_steps = jobs["publish-release"]["steps"]
    assert any(str(s.get("uses", "")).startswith("actions/checkout@") for s in publish_steps)
    publish = " ".join(s.get("run", "") for s in publish_steps)
    assert publish.index("release_checks.py release-assets") < publish.index("SHA256SUMS") < publish.index("--draft=false")
    ci = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    assert "workflow_call" in ci[True]  # PyYAML reads the "on" key as True
    ci_py_runs = " ".join(s.get("run", "") for s in ci["jobs"]["python"]["steps"])
    assert "verify_release_readiness.py" in ci_py_runs


def _sample_minisign_pubkey_b64() -> str:
    import base64

    return base64.b64encode(
        b"untrusted comment: minisign public key\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3"
    ).decode("ascii")


def _sample_minisign_sig_b64() -> str:
    import base64

    sig_lines = "\n".join(
        [
            "untrusted comment: signature from minisign secret key",
            base64.b64encode(b"ED" + b"\x01" * 72).decode("ascii"),
            "trusted comment: timestamp:1700000000\tfile:HaloSight.tar.gz\tversion:0.8.2",
            base64.b64encode(b"\x02" * 64).decode("ascii"),
        ]
    )
    return base64.b64encode(sig_lines.encode("utf-8")).decode("ascii")


def test_updater_config_validation_and_json_escaping(tmp_path):
    import base64
    import json

    valid_pub = _sample_minisign_pubkey_b64()
    assert release_checks.validate_minisign_pubkey(valid_pub) is None

    # Empty, non-base64, 1-line, wrong-prefix, and truncated keys must be rejected.
    assert release_checks.validate_minisign_pubkey("") is not None
    assert release_checks.validate_minisign_pubkey("not-base64!!!") is not None
    one_line = base64.b64encode(b"untrusted comment: minisign").decode("ascii")
    assert release_checks.validate_minisign_pubkey(one_line) is not None
    bad_prefix = base64.b64encode(
        b"untrusted comment: k\n" + base64.b64encode(b"\x00\x00" + b"\x01" * 40)
    ).decode("ascii")
    assert release_checks.validate_minisign_pubkey(bad_prefix) is not None

    # Partial signing configuration must fail even if allow_unsigned=True.
    _, err_only_priv = release_checks.build_updater_config(pubkey="", has_private_key=True, allow_unsigned=True)
    assert err_only_priv is not None
    _, err_only_pub = release_checks.build_updater_config(pubkey=valid_pub, has_private_key=False, allow_unsigned=True)
    assert err_only_pub is not None

    # Missing both fails by default, succeeds only with allow_unsigned=True.
    _, err_none = release_checks.build_updater_config(pubkey="", has_private_key=False, allow_unsigned=False)
    assert err_none is not None
    cfg_unsigned, err_unsigned = release_checks.build_updater_config(pubkey="", has_private_key=False, allow_unsigned=True)
    assert cfg_unsigned is None and err_unsigned is None

    # CLI writes valid JSON when both keys are valid.
    out_path = tmp_path / "updater.conf.json"
    rc = release_checks.main(
        ["updater-config", "--pubkey", valid_pub, "--has-private-key", "--out", str(out_path)]
    )
    assert rc == 0
    parsed = json.loads(out_path.read_text(encoding="utf-8"))
    assert parsed == {
        "bundle": {"createUpdaterArtifacts": True},
        "plugins": {"updater": {"pubkey": valid_pub}},
    }


def test_release_assets_manifest_verification(tmp_path):
    import json

    sig_b64 = _sample_minisign_sig_b64()
    targets = {
        "darwin-aarch64": "HaloSight_aarch64.app.tar.gz",
        "darwin-x86_64": "HaloSight_x64.app.tar.gz",
        "windows-x86_64": "HaloSight_0.8.2_x64-setup.exe",
        "linux-x86_64": "HaloSight_0.8.2_amd64.AppImage",
    }
    platforms = {}
    for target, fname in targets.items():
        (tmp_path / fname).write_bytes(b"binary")
        (tmp_path / f"{fname}.sig").write_text(sig_b64, encoding="utf-8")
        platforms[target] = {
            "url": f"https://github.com/tanmay-starslab/halosight/releases/download/v0.8.2/{fname}",
            "signature": sig_b64,
        }

    latest_path = tmp_path / "latest.json"
    latest_path.write_text(
        json.dumps({"version": "0.8.2", "notes": "Notes", "platforms": platforms}),
        encoding="utf-8",
    )
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 0

    # Invalid .sig content fails.
    sig_path = tmp_path / "HaloSight_0.8.2_amd64.AppImage.sig"
    sig_path.write_text("not-a-valid-minisign-sig", encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Valid minisign .sig that does NOT match latest.json's signature fails.
    other_sig = _sample_minisign_sig_b64().replace("A", "B", 1) if "A" in sig_b64 else sig_b64[::-1]
    if other_sig != sig_b64 and release_checks.validate_minisign_signature(other_sig) is None:
        sig_path.write_text(other_sig, encoding="utf-8")
        assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Missing .sig fails.
    sig_path.unlink()
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    sig_path.write_text(sig_b64, encoding="utf-8")

    # Non-GitHub-release URL host fails.
    bad_url_platforms = {
        **platforms,
        "linux-x86_64": {
            "url": "https://evil.example.com/HaloSight_0.8.2_amd64.AppImage",
            "signature": sig_b64,
        },
    }
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": bad_url_platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Missing target platform fails.
    bad_platforms = {k: v for k, v in platforms.items() if k != "linux-x86_64"}
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": bad_platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Missing latest.json fails unless --allow-unsigned.
    latest_path.unlink()
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 0


# ---------------------------------------------------------------- Apptainer runscript

def _runscript(args, env=None, tmp_path=None):
    body = _section("runscript").replace(
        "exec /usr/local/bin/cgs-server",
        'echo "BIND=$CGS_BIND"; echo "TOKEN=${CGS_AUTH_TOKEN:-}"; echo "CORS_LOCAL=${CGS_CORS_ALLOW_LOCALHOST:-}"; echo "DOCS=$CGS_DOCS_DIR"; echo "PY=$CGS_PYTHON"',
    )
    assert "BIND=" in body
    e = {"PATH": os.environ["PATH"], "USER": "u", "TMPDIR": str(tmp_path)}
    e.update(env or {})
    return subprocess.run(["sh", "-c", body, "runscript", *args], capture_output=True, text=True, env=e)


@pytest.mark.parametrize(
    "args,env,bind",
    [
        ([], {}, "127.0.0.1:8790"),
        (["--port", "18801"], {}, "127.0.0.1:18801"),
        (["--bind", "::1", "--port", "18801"], {}, "[::1]:18801"),
        (["--bind", "[::1]", "--port", "18801"], {}, "[::1]:18801"),
        (["--bind", "[::1]:18802"], {}, "[::1]:18802"),
        (["--bind", "127.0.0.1:18803"], {}, "127.0.0.1:18803"),
        (["--bind", "localhost"], {}, "localhost:8790"),
        ([], {"CGS_BIND": "127.0.0.1:9000"}, "127.0.0.1:9000"),
        ([], {"CGS_BIND": "::1"}, "[::1]:8790"),
        (["--port", "18804"], {"CGS_BIND": "127.0.0.1:9000"}, "127.0.0.1:18804"),
    ],
)
def test_runscript_bind_table(args, env, bind, tmp_path):
    res = _runscript(args, env, tmp_path)
    assert res.returncode == 0, res.stderr
    assert f"BIND={bind}\n" in res.stdout
    assert "TOKEN=\n" in res.stdout  # loopback: no token forced
    assert "DOCS=/opt/halosight/docs-site\n" in res.stdout
    assert "PY=/opt/halosight/venv/bin/python\n" in res.stdout


@pytest.mark.parametrize("port", ["0", "65536", "99999", "123456", "80a", ""])
def test_runscript_rejects_bad_ports(port, tmp_path):
    res = _runscript(["--port", port], tmp_path=tmp_path)
    assert res.returncode == 2
    assert "1 to 65535" in res.stderr
    res = _runscript(["--bind", f"127.0.0.1:{port}"], tmp_path=tmp_path)
    assert res.returncode == 2


def test_runscript_allows_port_zero_with_port_file(tmp_path):
    res = _runscript(["--port", "0"], env={"CGS_PORT_FILE": str(tmp_path / "port")}, tmp_path=tmp_path)
    assert res.returncode == 0, res.stderr
    assert "BIND=127.0.0.1:0\n" in res.stdout


def test_runscript_generates_token_off_loopback_to_0600_file(tmp_path):
    res = _runscript(["--bind", "0.0.0.0", "--port", "18805"], tmp_path=tmp_path)
    assert res.returncode == 0, res.stderr
    token = re.search(r"^TOKEN=([0-9a-f]+)$", res.stdout, re.M).group(1)
    assert len(token) == 48
    assert "token=" not in res.stderr
    assert token not in res.stderr
    url_file = Path(re.search(r"written to (\S+)", res.stderr).group(1))
    assert url_file.is_file()
    assert (url_file.stat().st_mode & 0o777) == 0o600
    assert url_file.read_text(encoding="utf-8").strip() == f"http://127.0.0.1:18805/?token={token}"
    assert "CORS_LOCAL=1\n" in res.stdout

    kept = _runscript(["--bind", "0.0.0.0"], {"CGS_AUTH_TOKEN": "mine", "CGS_CORS_ALLOW_LOCALHOST": "0"}, tmp_path)
    assert "TOKEN=mine\n" in kept.stdout and "token=" not in kept.stderr
    assert "CORS_LOCAL=0\n" in kept.stdout


def test_def_label_matches_workspace_version_and_tests_runtime():
    ws = re.search(r'(?m)^version\s*=\s*"([^"]+)"', (ROOT / "Cargo.toml").read_text()).group(1)
    assert re.search(rf"(?m)^\s+Version {re.escape(ws)}$", DEF), "bump the Version label in packaging/halosight.def"
    test = _section("test")
    assert "test -f /opt/halosight/docs-site/index.html" in test
    assert "import numpy, h5py, scipy.spatial, yt" in test


@pytest.mark.parametrize("text", [DEF, (ROOT / "Dockerfile").read_text(encoding="utf-8")])
def test_images_ship_scipy_yt_and_docs(text):
    assert re.search(r"pip install --no-cache-dir numpy==[\d.]+ h5py==[\d.]+ scipy==[\d.]+ yt==[\d.]+", text)
    assert "CGS_DOCS_DIR" in text and "docs-site" in text
    assert "/opt/halosight/venv/bin/python" in text


# ---------------------------------------------------------------- HPC launcher

def _launch(*args, env=None):
    e = os.environ.copy()
    e.pop("CGS_AUTH_TOKEN", None)
    e["SLURMD_NODENAME"] = "c042"
    e.update(env or {})
    base = ["--dry-run", "--binary", "/x/cgs-server", "--login-host", "login", "--user", "u"]
    return subprocess.run([str(LAUNCHER), *base, *args], capture_output=True, text=True, env=e)


@pytest.mark.parametrize(
    "bind,expect",
    [("127.0.0.1", "127.0.0.1:18801"), ("::1", "[::1]:18801"), ("[::1]", "[::1]:18801"), ("localhost", "localhost:18801")],
)
def test_launcher_bind_forms(bind, expect):
    res = _launch("--bind", bind, "--port", "18801")
    assert res.returncode == 0, res.stderr
    assert f"CGS_BIND={expect} " in res.stdout.replace("\\", "")  # printf %q escapes brackets
    assert "CGS_AUTH_TOKEN" not in res.stdout
    assert "http://127.0.0.1:18801\n" in res.stdout


@pytest.mark.parametrize("flag,port", [("--port", "0"), ("--port", "99999"), ("--port", "65536"), ("--local-port", "70000")])
def test_launcher_rejects_out_of_range_ports(flag, port):
    args = ["--port", "18801", flag, port] if flag == "--local-port" else [flag, port]
    res = _launch(*args)
    assert res.returncode == 2
    assert "1 to 65535" in res.stderr


def test_launcher_token_off_loopback_not_printed_in_dry_run():
    res = _launch("--bind", "0.0.0.0", "--port", "18806")
    assert res.returncode == 0, res.stderr
    assert "CGS_AUTH_TOKEN=<redacted>" in res.stdout
    assert "?token=" not in res.stdout
    assert not re.search(r"[0-9a-f]{48}", res.stdout)
    kept = _launch("--bind", "0.0.0.0", "--port", "18806", env={"CGS_AUTH_TOKEN": "mine"})
    assert "CGS_AUTH_TOKEN=<redacted>" in kept.stdout and "mine" not in kept.stdout


def test_launcher_auto_port_and_0600_url_file(tmp_path):
    stub = tmp_path / "stub_cgs_server.py"
    stub_state = tmp_path / "stub_env.txt"
    stub.write_text(
        "#!/usr/bin/env python3\n"
        "import os, pathlib, socket\n"
        "bind = os.environ['CGS_BIND']\n"
        "assert bind.endswith(':0'), f'expected :0 bind, got {bind}'\n"
        "with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:\n"
        "    s.bind(('127.0.0.1', 0))\n"
        "    port = s.getsockname()[1]\n"
        "    port_file = pathlib.Path(os.environ['CGS_PORT_FILE'])\n"
        "    tmp = port_file.with_suffix('.tmp')\n"
        "    tmp.write_text(f'{port}\\n')\n"
        "    tmp.replace(port_file)\n"
        "pathlib.Path(os.environ['STUB_OUT']).write_text(f\"{port}\\n{os.environ['CGS_AUTH_TOKEN']}\\n{os.environ.get('CGS_CORS_ALLOW_LOCALHOST', '')}\\n\")\n",
        encoding="utf-8",
    )
    stub.chmod(0o755)
    home = tmp_path / "home"
    cache = tmp_path / "cache"
    env = os.environ.copy()
    env.pop("CGS_AUTH_TOKEN", None)
    env["HOME"] = str(home)
    env["SLURM_JOB_ID"] = "424242"
    env["SLURMD_NODENAME"] = "c042"
    env["STUB_OUT"] = str(stub_state)

    res = subprocess.run(
        [
            str(LAUNCHER),
            "--binary",
            str(stub),
            "--bind",
            "0.0.0.0",
            "--cache-dir",
            str(cache),
            "--login-host",
            "login",
            "--user",
            "u",
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=15,
    )
    assert res.returncode == 0, res.stderr
    bound_port, tok, cors_local = stub_state.read_text(encoding="utf-8").splitlines()
    assert len(tok) == 48
    assert cors_local == "1"
    assert f"ssh -N -L {bound_port}:c042:{bound_port} -- u@login" in res.stdout
    assert tok not in res.stdout and tok not in res.stderr
    assert "?token=" not in res.stdout and "?token=" not in res.stderr

    url_file = home / ".halosight" / "session-424242.url"
    assert url_file.is_file()
    assert (url_file.parent.stat().st_mode & 0o777) == 0o700
    assert (url_file.stat().st_mode & 0o777) == 0o600
    assert url_file.read_text(encoding="utf-8").strip() == f"http://127.0.0.1:{bound_port}/?token={tok}"


def test_launcher_url_file_atomic_replaces_symlink_and_enforces_0600(tmp_path):
    stub = tmp_path / "stub_cgs_server.py"
    stub.write_text(
        "#!/usr/bin/env python3\n"
        "import os, pathlib\n"
        "pathlib.Path(os.environ['CGS_PORT_FILE']).write_text('18911\\n')\n",
        encoding="utf-8",
    )
    stub.chmod(0o755)
    decoy = tmp_path / "decoy.txt"
    decoy.write_text("DO_NOT_OVERWRITE\n", encoding="utf-8")
    decoy.chmod(0o644)
    url_file = tmp_path / "out" / "session.url"
    url_file.parent.mkdir(parents=True)
    url_file.symlink_to(decoy)

    env = os.environ.copy()
    env.pop("CGS_AUTH_TOKEN", None)
    env["SLURMD_NODENAME"] = "c042"
    res = subprocess.run(
        [
            str(LAUNCHER),
            "--binary",
            str(stub),
            "--bind",
            "0.0.0.0",
            "--url-file",
            str(url_file),
            "--cache-dir",
            str(tmp_path / "cache"),
            "--login-host",
            "login",
            "--user",
            "u",
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=15,
    )
    assert res.returncode == 0, res.stderr
    assert not url_file.is_symlink(), "write_url_file must atomically replace symlinks, not follow them"
    assert decoy.read_text(encoding="utf-8") == "DO_NOT_OVERWRITE\n"
    assert (url_file.stat().st_mode & 0o777) == 0o600


def test_launcher_auto_port_signal_forwarding_waits_for_server_exit(tmp_path):
    import signal
    import time

    marker = tmp_path / "server_clean_shutdown.txt"
    ready = tmp_path / "server_ready.txt"
    stub = tmp_path / "stub_sig_server.py"
    stub.write_text(
        "#!/usr/bin/env python3\n"
        "import os, pathlib, signal, sys, time\n"
        "def on_term(_sig, _frame):\n"
        "    time.sleep(0.25)\n"
        "    pathlib.Path(os.environ['SHUTDOWN_MARKER']).write_text('stopped\\n')\n"
        "    sys.exit(0)\n"
        "signal.signal(signal.SIGTERM, on_term)\n"
        "pathlib.Path(os.environ['CGS_PORT_FILE']).write_text('18912\\n')\n"
        "pathlib.Path(os.environ['READY_MARKER']).write_text('ready\\n')\n"
        "while True:\n"
        "    time.sleep(0.1)\n",
        encoding="utf-8",
    )
    stub.chmod(0o755)
    env = os.environ.copy()
    env.pop("CGS_AUTH_TOKEN", None)
    env["SLURMD_NODENAME"] = "c042"
    env["SHUTDOWN_MARKER"] = str(marker)
    env["READY_MARKER"] = str(ready)

    proc = subprocess.Popen(
        [
            str(LAUNCHER),
            "--binary",
            str(stub),
            "--cache-dir",
            str(tmp_path / "cache"),
            "--login-host",
            "login",
            "--user",
            "u",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    deadline = time.time() + 10.0
    while not ready.exists() and time.time() < deadline:
        time.sleep(0.05)
    assert ready.exists(), "stub server did not become ready"
    # Give halosight-hpc a moment to finish reading PORT_FILE and enter `wait "$SERVER_PID"`
    time.sleep(0.15)
    proc.send_signal(signal.SIGTERM)
    out, err = proc.communicate(timeout=10)
    assert marker.exists(), f"halosight-hpc exited before SERVER_PID finished clean shutdown; stderr={err}"
    assert " -- u@c042" in out


def test_launcher_ipv6_apptainer_args_reach_runscript(tmp_path):
    res = _launch("--apptainer", "/img.sif", "--bind", "::1", "--port", "18807")
    assert res.returncode == 0, res.stderr
    assert "--bind ::1 --port 18807" in res.stdout
    rs = _runscript(["--bind", "::1", "--port", "18807"], tmp_path=tmp_path)
    assert "BIND=[::1]:18807\n" in rs.stdout


# ---------------------------------------------------------------- stellar smoothing lengths

np = pytest.importorskip("numpy")
import hdf5_mmap_bridge as bridge  # noqa: E402


def _stars(n, seed=1):
    return np.random.default_rng(seed).normal(scale=5.0, size=(n, 3))


@pytest.mark.parametrize("n", [5, 17, 600, 3000])  # 3000 > 2048 exercises the multi-block loop
def test_numpy_knn_matches_scipy(n):
    spatial = pytest.importorskip("scipy.spatial")
    c = _stars(n)
    k = min(n - 1, 16)
    d, _ = spatial.cKDTree(c).query(c, k=k + 1)
    np.testing.assert_allclose(bridge._knn16_numpy_exact(c, k), d[:, -1], rtol=1e-12, atol=1e-12)


def test_without_scipy_uses_exact_knn_or_raises(monkeypatch):
    c = _stars(600)
    with_scipy = None
    try:
        with_scipy = bridge._compute_adaptive_stellar_hsml(c)
    except Exception:  # pragma: no cover - scipy broken
        pass
    monkeypatch.setitem(sys.modules, "scipy.spatial", None)  # import now raises ImportError
    no_scipy = bridge._compute_adaptive_stellar_hsml(c)
    if with_scipy is not None and "scipy" in sys.modules:
        np.testing.assert_allclose(no_scipy, with_scipy, rtol=1e-12)
    monkeypatch.setattr(bridge, "_NUMPY_KNN_MAX_STARS", 599)
    with pytest.raises(RuntimeError, match="pip install scipy"):
        bridge._compute_adaptive_stellar_hsml(c)
