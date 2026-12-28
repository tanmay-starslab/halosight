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
    "event,ref,state,tag_commit,head_commit,ok",
    [
        ("push", "refs/tags/v1.2.3", "none", None, None, True),
        ("push", "refs/tags/v1.2.3", "draft", None, None, True),
        ("push", "refs/tags/v1.2.3", "published", None, None, False),  # never replace published assets
        ("push", "refs/tags/v1.2.4", "none", None, None, False),  # tag does not match the manifest
        ("push", "refs/heads/main", "none", None, None, False),
        ("workflow_dispatch", "refs/heads/main", "none", None, "abc123", True),
        ("workflow_dispatch", "refs/heads/main", "none", "abc123", "abc123", True),
        ("workflow_dispatch", "refs/heads/main", "none", "def456", "abc123", False),  # tag points elsewhere
        ("workflow_dispatch", "refs/heads/main", "none", "def456", "", False),
        ("workflow_dispatch", "refs/heads/feat/x", "none", None, None, False),
        ("workflow_dispatch", "refs/heads/main", "published", None, None, False),
        ("pull_request", "refs/pull/1/merge", "none", None, None, False),
        ("push", "refs/tags/v1.2.3", "weird", None, None, False),
    ],
)
def test_release_ref_guard(event, ref, state, tag_commit, head_commit, ok):
    assert (
        release_checks.check_ref(
            event,
            ref,
            "v1.2.3",
            state,
            tag_commit=tag_commit,
            head_commit=head_commit,
        )
        is None
    ) is ok
    argv = ["ref", "--event", event, "--ref", ref, "--tag", "v1.2.3", "--state", state]
    if tag_commit is not None:
        argv.extend(["--tag-commit", tag_commit])
    if head_commit is not None:
        argv.extend(["--head-commit", head_commit])
    rc = release_checks.main(argv)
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
    assert wf.get("permissions") == {"contents": "read"}
    jobs = wf["jobs"]
    assert jobs["ci"]["uses"] == "./.github/workflows/ci.yml"
    assert set(jobs["clean-draft"]["needs"]) == {"prepare-release", "ci"}
    assert "state == 'draft'" in str(jobs["clean-draft"].get("if", ""))
    assert set(jobs["publish-tauri"]["needs"]) == {"prepare-release", "ci", "clean-draft"}
    steps = jobs["publish-tauri"]["steps"]
    tauri_idx = next(i for i, s in enumerate(steps) if str(s.get("uses", "")).startswith("tauri-apps/tauri-action"))
    glibc_idx = next(i for i, s in enumerate(steps) if "release_checks.py glibc --max 2.35" in s.get("run", ""))
    assert glibc_idx < tauri_idx, "Linux glibc floor check must run before tauri-action uploads packages"
    assert steps[tauri_idx]["with"]["releaseDraft"] is True
    guard = " ".join(s.get("run", "") for s in jobs["prepare-release"]["steps"])
    assert "release_checks.py ref" in guard and "GITHUB_REF" in guard
    assert "--tag-commit" in guard and "--head-commit" in guard
    assert "release_checks.py updater-config" in guard
    assert "verify_release_readiness.py --base-ref HEAD" not in guard
    assert "verify_release_readiness.py --base-ref" in guard
    assert any("release_checks.py updater-config" in s.get("run", "") for s in steps)

    publish_steps = jobs["publish-release"]["steps"]
    assert jobs["publish-release"]["permissions"] == {
        "contents": "write",
        "id-token": "write",
        "attestations": "write",
    }
    assert any(str(s.get("uses", "")).startswith("actions/checkout@") for s in publish_steps)
    assert any(str(s.get("uses", "")).startswith("anchore/sbom-action@") for s in publish_steps)
    assert any(str(s.get("uses", "")).startswith("actions/attest-build-provenance@") for s in publish_steps)
    publish = " ".join(s.get("run", "") for s in publish_steps)
    assert publish.index("release_checks.py release-assets") < publish.index("release_checks.py glibc --max 2.35")
    assert publish.index("release_checks.py glibc --max 2.35") < publish.index("python -m build")
    assert publish.index("python -m build") < publish.index("SHA256SUMS") < publish.index("--draft=false")
    folder = re.search(r'gh release download .* --dir (\S+)', publish).group(1)
    assert not (ROOT / folder).exists(), f"{folder}/ is in the repository: its files would mix with the installers"

    ci = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    assert "workflow_call" in ci[True]  # PyYAML reads the "on" key as True
    ci_py_runs = " ".join(s.get("run", "") for s in ci["jobs"]["python"]["steps"])
    assert "verify_release_readiness.py" in ci_py_runs


def test_all_workflow_actions_pinned_to_commit_shas():
    yaml = pytest.importorskip("yaml")
    sha_ref_re = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$")
    unpinned = []
    for wf_path in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))
        for job_name, job in (data.get("jobs") or {}).items():
            for key_owner, uses in [(job_name, job.get("uses"))] + [
                (f"{job_name}:{step.get('name', idx)}", step.get("uses"))
                for idx, step in enumerate(job.get("steps") or [])
            ]:
                if not uses or str(uses).startswith("./"):
                    continue
                if not sha_ref_re.match(str(uses)):
                    unpinned.append(f"{wf_path.name} ({key_owner}): {uses}")
    assert unpinned == [], f"Workflow actions must be pinned to 40-char commit SHAs: {unpinned}"


def test_prepare_release_gh_state_and_allow_unsigned_precedence(tmp_path):
    yaml = pytest.importorskip("yaml")
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    meta_step = next(s for s in wf["jobs"]["prepare-release"]["steps"] if s.get("id") == "meta")
    script = meta_step["run"]
    # Extract the state parsing + ALLOW_UNSIGNED block up through release_checks.py updater-config
    stop_marker = "PREV_TAG="
    assert stop_marker in script
    harness_body = script.split(stop_marker, 1)[0]

    repo = tmp_path / "repo"
    (repo / "src-tauri").mkdir(parents=True)
    (repo / "src-tauri" / "tauri.conf.json").write_text('{"version":"0.8.2"}\n', encoding="utf-8")
    shutil.copy2(ROOT / "scripts" / "release_checks.py", repo / "release_checks.py")
    (repo / "scripts").mkdir()
    shutil.copy2(ROOT / "scripts" / "release_checks.py", repo / "scripts" / "release_checks.py")

    subprocess.run(["git", "init", "-b", "main"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "ci@example.com"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "CI"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "add", "."], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=str(repo), check=True, capture_output=True)

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    gh_stub = fake_bin / "gh"
    gh_stub.write_text(
        "#!/usr/bin/env bash\n"
        'if [ -n "${STUB_GH_ERR:-}" ]; then printf "%s" "$STUB_GH_ERR" >&2; exit 1; fi\n'
        'printf "%s" "$STUB_GH_OUT"\n',
        encoding="utf-8",
    )
    gh_stub.chmod(0o755)

    def _run_meta(gh_out="", gh_err="", input_allow="false", var_allow="false"):
        env = os.environ.copy()
        env.update(
            {
                "PATH": f"{fake_bin}:{env['PATH']}",
                "GITHUB_REPOSITORY": "tanmay-starslab/halosight",
                "GITHUB_EVENT_NAME": "workflow_dispatch",
                "GITHUB_REF": "refs/heads/main",
                "TAURI_SIGNING_PRIVATE_KEY": "",
                "UPDATER_PUBKEY": "",
                "INPUT_ALLOW_UNSIGNED": input_allow,
                "VAR_ALLOW_UNSIGNED": var_allow,
                "STUB_GH_OUT": gh_out,
                "STUB_GH_ERR": gh_err,
            }
        )
        return subprocess.run(["bash", "-euo", "pipefail", "-c", harness_body], cwd=str(repo), env=env, capture_output=True, text=True)

    # Draft + var opt-out succeeds
    r_draft = _run_meta(gh_out="true", var_allow="true")
    assert r_draft.returncode == 0, r_draft.stderr
    assert "release state draft" in r_draft.stdout

    # Missing release + input opt-out succeeds
    r_none = _run_meta(gh_err="release not found", input_allow="true")
    assert r_none.returncode == 0, r_none.stderr
    assert "release state none" in r_none.stdout

    # Published release fails
    r_pub = _run_meta(gh_out="false", input_allow="true")
    assert r_pub.returncode != 0

    # API error fails
    r_err = _run_meta(gh_err="HTTP 500 Internal Server Error", input_allow="true")
    assert r_err.returncode != 0

    # Neither input nor var allow_unsigned fails closed
    r_fail_closed = _run_meta(gh_err="release not found", input_allow="false", var_allow="false")
    assert r_fail_closed.returncode != 0


def test_deployment_doc_documents_fail_closed_updater_signing():
    text = (ROOT / "docs" / "DEPLOYMENT.md").read_text(encoding="utf-8")
    assert "TAURI_ALLOW_UNSIGNED_RELEASE" in text
    assert "allow_unsigned" in text
    assert "fails closed" in text.lower()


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

    # Empty, non-base64, internal whitespace, non-UTF8, 1-line, wrong-length, and wrong-prefix keys fail.
    assert release_checks.validate_minisign_pubkey("") is not None
    assert release_checks.validate_minisign_pubkey("not-base64!!!") is not None
    ws_pub = valid_pub[:8] + "\n" + valid_pub[8:]
    assert release_checks.validate_minisign_pubkey(ws_pub) is not None
    non_utf8_pub = base64.b64encode(b"\xff\xfe\xfd").decode("ascii")
    assert release_checks.validate_minisign_pubkey(non_utf8_pub) is not None
    one_line = base64.b64encode(b"untrusted comment: minisign").decode("ascii")
    assert release_checks.validate_minisign_pubkey(one_line) is not None
    short_key = base64.b64encode(
        b"untrusted comment: k\n" + base64.b64encode(b"Ed" + b"\x01" * 39)
    ).decode("ascii")
    assert release_checks.validate_minisign_pubkey(short_key) is not None
    bad_prefix = base64.b64encode(
        b"untrusted comment: k\n" + base64.b64encode(b"\x00\x00" + b"\x01" * 40)
    ).decode("ascii")
    assert release_checks.validate_minisign_pubkey(bad_prefix) is not None

    # Uppercase ED (0x45 0x44) algorithm prefix is also valid.
    ed_upper_pub = base64.b64encode(
        b"untrusted comment: k\n" + base64.b64encode(b"ED" + b"\x01" * 40)
    ).decode("ascii")
    assert release_checks.validate_minisign_pubkey(ed_upper_pub) is None

    # Signature validation edge cases: whitespace, non-UTF8, wrong lengths, missing trusted comment.
    valid_sig = _sample_minisign_sig_b64()
    assert release_checks.validate_minisign_signature(valid_sig) is None
    assert release_checks.validate_minisign_signature(valid_sig[:6] + " " + valid_sig[6:]) is not None
    assert release_checks.validate_minisign_signature(non_utf8_pub) is not None
    bad_sig_len = base64.b64encode(
        "\n".join(
            [
                "untrusted comment: sig",
                base64.b64encode(b"ED" + b"\x01" * 71).decode("ascii"),
                "trusted comment: ok",
                base64.b64encode(b"\x02" * 64).decode("ascii"),
            ]
        ).encode("utf-8")
    ).decode("ascii")
    assert release_checks.validate_minisign_signature(bad_sig_len) is not None
    missing_tc = base64.b64encode(
        "\n".join(
            [
                "untrusted comment: sig",
                base64.b64encode(b"ED" + b"\x01" * 72).decode("ascii"),
                "wrong comment: nope",
                base64.b64encode(b"\x02" * 64).decode("ascii"),
            ]
        ).encode("utf-8")
    ).decode("ascii")
    assert release_checks.validate_minisign_signature(missing_tc) is not None
    bad_global_len = base64.b64encode(
        "\n".join(
            [
                "untrusted comment: sig",
                base64.b64encode(b"Ed" + b"\x01" * 72).decode("ascii"),
                "trusted comment: ok",
                base64.b64encode(b"\x02" * 63).decode("ascii"),
            ]
        ).encode("utf-8")
    ).decode("ascii")
    assert release_checks.validate_minisign_signature(bad_global_len) is not None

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
    standalone_installers = [
        "HaloSight_0.8.2_aarch64.dmg",
        "HaloSight_0.8.2_x64.dmg",
        "HaloSight_0.8.2_x64-setup.exe",
        "HaloSight_0.8.2_x64_en-US.msi",
        "HaloSight_0.8.2_amd64.AppImage",
        "HaloSight_0.8.2_amd64.deb",
        "HaloSight-0.8.2-1.x86_64.rpm",
    ]
    for installer in standalone_installers:
        (tmp_path / installer).write_bytes(b"installer")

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

    # URL-encoded filenames (e.g., %20) resolve via unquote to the file on disk.
    encoded_name = "HaloSight 0.8.2.app.tar.gz"
    (tmp_path / encoded_name).write_bytes(b"encoded-bundle")
    (tmp_path / f"{encoded_name}.sig").write_text(sig_b64, encoding="utf-8")
    encoded_platforms = {
        **platforms,
        "darwin-aarch64": {
            "url": "https://github.com/tanmay-starslab/halosight/releases/download/v0.8.2/HaloSight%200.8.2.app.tar.gz",
            "signature": sig_b64,
        },
    }
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": encoded_platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 0
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": platforms}), encoding="utf-8")

    # 0-byte installer asset fails in both signed and unsigned checks.
    dmg_path = tmp_path / "HaloSight_0.8.2_aarch64.dmg"
    dmg_path.write_bytes(b"")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    dmg_path.write_bytes(b"installer")

    # Missing standalone installers (.dmg, .msi, .deb) fail even in signed mode.
    for missing_name in ("HaloSight_0.8.2_x64.dmg", "HaloSight_0.8.2_x64_en-US.msi", "HaloSight_0.8.2_amd64.deb"):
        p = tmp_path / missing_name
        p.unlink()
        assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
        p.write_bytes(b"installer")

    # Mismatched release tag URL (/v0.8.1/ while expecting 0.8.2) fails.
    stale_url_platforms = {
        **platforms,
        "linux-x86_64": {
            "url": "https://github.com/tanmay-starslab/halosight/releases/download/v0.8.1/HaloSight_0.8.2_amd64.AppImage",
            "signature": sig_b64,
        },
    }
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": stale_url_platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Invalid .sig content fails.
    sig_path = tmp_path / "HaloSight_0.8.2_amd64.AppImage.sig"
    sig_path.write_text("not-a-valid-minisign-sig", encoding="utf-8")
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": platforms}), encoding="utf-8")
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

    # Non-dict platforms, non-dict platform entry, mismatched version, and missing referenced asset fail.
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": ["bad"]}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": {**platforms, "linux-x86_64": "bad"}}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    latest_path.write_text(json.dumps({"version": "0.8.1", "platforms": platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    latest_path.write_text(
        json.dumps(
            {
                "version": "0.8.2",
                "platforms": {
                    **platforms,
                    "darwin-x86_64": {
                        "url": "https://github.com/tanmay-starslab/halosight/releases/download/v0.8.2/DoesNotExist.app.tar.gz",
                        "signature": sig_b64,
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Missing target platform fails.
    bad_platforms = {k: v for k, v in platforms.items() if k != "linux-x86_64"}
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": bad_platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1

    # Missing latest.json fails in signed mode; --allow-unsigned rejects leftover latest.json or .sig.
    latest_path.write_text(json.dumps({"version": "0.8.2", "platforms": platforms}), encoding="utf-8")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 1
    latest_path.unlink()
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2"]) == 1
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 1  # leftover .sig

    for leftover_sig in tmp_path.glob("*.sig"):
        leftover_sig.unlink()
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 0

    # --allow-unsigned still fails when a target's standalone installer is missing or 0 bytes, or dir is empty.
    (tmp_path / "HaloSight_0.8.2_amd64.deb").unlink()
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 1
    (tmp_path / "HaloSight_0.8.2_amd64.deb").write_bytes(b"")
    assert release_checks.main(["release-assets", "--dir", str(tmp_path), "--version", "0.8.2", "--allow-unsigned"]) == 1

    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    assert release_checks.main(["release-assets", "--dir", str(empty_dir), "--version", "0.8.2", "--allow-unsigned"]) == 1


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
