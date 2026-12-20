#!/usr/bin/env python3
"""Automated validation tests for Wave-73E HPC, Docker, Apptainer & PyPI packaging."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import unittest
from pathlib import Path

try:
    import tomllib  # Python 3.11+
except ModuleNotFoundError:  # pragma: no cover - Python < 3.11 fallback
    tomllib = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parents[2]


class TestPackagingArtifacts(unittest.TestCase):
    def test_dockerfile_multistage_nonroot_and_healthcheck(self) -> None:
        dockerfile = ROOT / "Dockerfile"
        self.assertTrue(dockerfile.is_file(), "Missing root Dockerfile")
        text = dockerfile.read_text(encoding="utf-8")

        from_lines = re.findall(r"(?im)^FROM\s+.+$", text)
        self.assertGreaterEqual(len(from_lines), 3, "Dockerfile must have >= 3 stages (UI, Rust, runtime)")
        self.assertRegex(text, r"(?im)^FROM\s+node:22\S*\s+AS\s+ui-builder\b")
        self.assertRegex(text, r"(?im)^FROM\s+rust:\d+\.\d+\.\d+-bookworm\s+AS\s+rust-builder\b")
        self.assertRegex(text, r"(?im)^FROM\s+debian:\S*-slim\s+AS\s+runtime\b")

        self.assertIn("npm run build", text)
        self.assertIn("scripts/cgs_backends_probe.py", text)
        self.assertIn("ui/src/data/catalog_901.json", text)
        self.assertIn("Cargo.lock", text)
        self.assertIn("cargo build --locked --release --bin cgs-server", text)
        self.assertIn("/app/ui/dist", text)
        self.assertIn("/app/portals", text)
        self.assertIn("/app/scripts", text)
        self.assertIn("python3", text)
        self.assertRegex(text, r"pip install --no-cache-dir numpy==\S+ h5py==\S+ scipy==\S+ yt==\S+")
        self.assertIn("CGS_UI_DIR", text)
        self.assertIn("CGS_PORTALS_DIR", text)
        self.assertIn("CGS_SCRIPTS_DIR", text)
        self.assertIn("CGS_HDF5_BRIDGE", text)

        # Non-root user check
        user_matches = re.findall(r"(?im)^USER\s+(\S+)", text)
        self.assertTrue(user_matches, "Dockerfile must declare a non-root USER")
        self.assertNotEqual(user_matches[-1].lower(), "root")
        self.assertNotEqual(user_matches[-1], "0")

        # Healthcheck hitting /api/health with dynamic CGS_BIND port + optional CGS_AUTH_TOKEN
        self.assertRegex(text, r"(?im)^HEALTHCHECK\b")
        self.assertIn("${CGS_BIND##*:}", text)
        self.assertNotIn("http://127.0.0.1:8790/api/health", text)
        self.assertIn("/api/health", text)
        self.assertIn("CGS_AUTH_TOKEN", text)
        self.assertIn("Authorization: Bearer", text)
        self.assertRegex(text, r"(?im)^EXPOSE\s+8790\b")

        # .dockerignore hygiene
        dockerignore = ROOT / ".dockerignore"
        self.assertTrue(dockerignore.is_file(), "Missing .dockerignore")
        ignore_text = dockerignore.read_text(encoding="utf-8")
        for entry in (".git", "target", "ui/node_modules"):
            self.assertIn(entry, ignore_text)

    def test_apptainer_definition_sections_and_hpc_targets(self) -> None:
        def_path = ROOT / "packaging" / "halosight.def"
        self.assertTrue(def_path.is_file(), "Missing packaging/halosight.def")
        text = def_path.read_text(encoding="utf-8")

        self.assertIn("Bootstrap: docker", text)
        self.assertRegex(text, r"(?m)^From:\s*rust:\d+\.\d+\.\d+-bookworm$")
        self.assertIn("Cargo.lock /build/Cargo.lock", text)
        self.assertIn("cargo build --locked --release --bin cgs-server", text)
        self.assertIn("scripts/cgs_backends_probe.py", text)
        self.assertIn("ui/src/data/catalog_901.json /build/ui/src/data/catalog_901.json", text)
        self.assertIn("/opt/halosight/scripts", text)
        self.assertRegex(text, r"pip install --no-cache-dir numpy==\S+ h5py==\S+ scipy==\S+ yt==\S+")
        self.assertIn("CGS_SCRIPTS_DIR", text)
        self.assertIn("CGS_HDF5_BRIDGE", text)
        for section in ("%labels", "%help", "%files", "%post", "%environment", "%runscript", "%test"):
            self.assertRegex(text, rf"(?m)^{re.escape(section)}\b", f"Missing Apptainer section {section}")

        for cluster in ("ASU Sol", "NERSC Perlmutter", "TACC Frontera"):
            self.assertIn(cluster, text, f"Missing HPC cluster target '{cluster}' in halosight.def")

        runscript_match = re.search(r"(?ms)^%runscript\b(.*?)(?:^%[a-z]+|\Z)", text)
        self.assertIsNotNone(runscript_match)
        runscript = runscript_match.group(1)
        self.assertIn("cgs-server", runscript)
        self.assertIn("--bind", runscript)
        self.assertIn("--port", runscript)
        self.assertIn("CGS_BIND", runscript)

    def test_every_build_ships_the_pinned_sha256_checked_uv(self) -> None:
        pins = (ROOT / "toolkits" / "envs" / "uv-pins.txt").read_text(encoding="utf-8")
        lines = [ln for ln in pins.splitlines() if ln.strip() and not ln.startswith("#")]
        self.assertRegex(lines[0], r"^\d+\.\d+\.\d+$", "first line is the uv version")
        assets = {ln.split("  ")[1] for ln in lines[1:] if re.match(r"^[0-9a-f]{64}  uv-\S+$", ln)}
        self.assertEqual(len(assets), len(lines) - 1, "every other line is '<sha256>  <asset>'")
        release = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
        for arch in re.findall(r"(?m)^\s+arch:\s*(\S+)", release):
            arch = arch.replace("-linux-gnu", "-linux-musl")
            ext = "zip" if "windows" in arch else "tar.gz"
            self.assertIn(f"uv-{arch}.{ext}", assets, f"no pinned uv for release target {arch}")

        script = ROOT / "scripts" / "fetch_uv.sh"
        self.assertTrue(os.access(script, os.X_OK), "scripts/fetch_uv.sh must be executable")
        text = script.read_text(encoding="utf-8")
        self.assertIn("uv-pins.txt", text)
        self.assertIn("sha256sum -c", text)
        syntax = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
        self.assertEqual(syntax.returncode, 0, syntax.stderr)

        docker = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("/app/scripts/fetch_uv.sh --install /usr/local/bin", docker)
        apptainer = (ROOT / "packaging" / "halosight.def").read_text(encoding="utf-8")
        self.assertIn("/opt/halosight/scripts/fetch_uv.sh --install /usr/local/bin", apptainer)
        self.assertIn("/usr/local/bin/uv --version", apptainer)
        # The desktop ships the archive inside the bundled toolkits/ folder.
        self.assertIn('scripts/fetch_uv.sh --archive "${{ matrix.arch }}" toolkits/envs', release)

    def test_fetch_uv_sh_cli_paths_and_checksum_verification(self) -> None:
        import hashlib
        import io
        import tarfile
        import tempfile

        script_src = ROOT / "scripts" / "fetch_uv.sh"
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            (tmp / "scripts").mkdir()
            (tmp / "toolkits" / "envs").mkdir(parents=True)
            (tmp / "bin").mkdir()
            script = tmp / "scripts" / "fetch_uv.sh"
            shutil.copy2(script_src, script)

            # Build a fake uv-x86_64-unknown-linux-musl.tar.gz payload
            tar_bytes_io = io.BytesIO()
            with tarfile.open(fileobj=tar_bytes_io, mode="w:gz") as tf:
                payload = b"#!/usr/bin/env sh\necho uv 0.99.0\n"
                info = tarfile.TarInfo("uv-x86_64-unknown-linux-musl/uv")
                info.size = len(payload)
                info.mode = 0o755
                tf.addfile(info, io.BytesIO(payload))
            tar_bytes = tar_bytes_io.getvalue()
            good_sha = hashlib.sha256(tar_bytes).hexdigest()
            src_tar = tmp / "good.tar.gz"
            src_tar.write_bytes(tar_bytes)

            pins = tmp / "toolkits" / "envs" / "uv-pins.txt"
            pins.write_text(f"0.99.0\n{good_sha}  uv-x86_64-unknown-linux-musl.tar.gz\n", encoding="utf-8")

            curl_log = tmp / "curl.log"
            fake_curl = tmp / "bin" / "curl"
            fake_curl.write_text(
                "#!/usr/bin/env bash\n"
                'out=""\n'
                'url=""\n'
                'while [ "$#" -gt 0 ]; do\n'
                '  case "$1" in\n'
                '    -o) out="$2"; shift 2 ;;\n'
                '    http*) url="$1"; shift ;;\n'
                '    *) shift ;;\n'
                '  esac\n'
                'done\n'
                'echo "$url" >> "$FAKE_CURL_LOG"\n'
                'cp "$FAKE_CURL_PAYLOAD" "$out"\n',
                encoding="utf-8",
            )
            fake_curl.chmod(0o755)

            env = os.environ.copy()
            env["PATH"] = f"{tmp / 'bin'}:{env['PATH']}"
            env["FAKE_CURL_LOG"] = str(curl_log)
            env["FAKE_CURL_PAYLOAD"] = str(src_tar)

            # 1. Valid --archive with -linux-gnu mapped to -linux-musl
            arch_dest = tmp / "arch_dest"
            r_arch = subprocess.run(
                [str(script), "--archive", "x86_64-unknown-linux-gnu", str(arch_dest)],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_arch.returncode, 0, r_arch.stderr)
            self.assertTrue((arch_dest / "uv-x86_64-unknown-linux-musl.tar.gz").is_file())
            self.assertIn("uv-x86_64-unknown-linux-musl.tar.gz", curl_log.read_text(encoding="utf-8"))

            # 2. Valid --install extracts executable uv binary
            inst_dest = tmp / "inst_dest"
            r_inst = subprocess.run(
                [str(script), "--install", "x86_64-unknown-linux-gnu", str(inst_dest)],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_inst.returncode, 0, r_inst.stderr)
            self.assertTrue(os.access(inst_dest / "uv", os.X_OK))

            # 3. Unknown mode fails with exit code 2
            r_mode = subprocess.run(
                [str(script), "--bogus", "x86_64-unknown-linux-gnu", str(inst_dest)],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_mode.returncode, 2)

            # 4. Unpinned target fails with exit code 2
            r_unpinned = subprocess.run(
                [str(script), "--archive", "riscv64-unknown-linux-gnu", str(arch_dest)],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(r_unpinned.returncode, 2)

            # 5. SHA-256 mismatch fails non-zero
            bad_tar = tmp / "bad.tar.gz"
            bad_tar.write_bytes(b"corrupted-payload")
            env["FAKE_CURL_PAYLOAD"] = str(bad_tar)
            r_bad_sha = subprocess.run(
                [str(script), "--archive", "x86_64-unknown-linux-gnu", str(tmp / "bad_dest")],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(r_bad_sha.returncode, 0)

    def test_halosight_hpc_launcher_executable_help_and_dry_run(self) -> None:
        script = ROOT / "scripts" / "halosight-hpc"
        self.assertTrue(script.is_file(), "Missing scripts/halosight-hpc")
        self.assertTrue(os.access(script, os.X_OK), "scripts/halosight-hpc must be executable")

        # Syntax check
        syntax = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
        self.assertEqual(syntax.returncode, 0, f"bash -n failed: {syntax.stderr}")

        # --help exits 0 cleanly
        help_res = subprocess.run([str(script), "--help"], capture_output=True, text=True, check=False)
        self.assertEqual(help_res.returncode, 0, f"--help failed: {help_res.stderr}")
        for flag in ("--apptainer", "--binary", "--port", "--bind", "--dry-run"):
            self.assertIn(flag, help_res.stdout)

        # --dry-run with auto-picked free port in Apptainer mode
        env = os.environ.copy()
        env["SLURMD_NODENAME"] = "c042"
        dry_app = subprocess.run(
            [
                str(script),
                "--dry-run",
                "--apptainer",
                "/opt/images/halosight.sif",
                "--data-dir",
                "/scratch/astro",
                "--login-host",
                "sol.asu.edu",
                "--user",
                "astrouser",
            ],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        self.assertEqual(dry_app.returncode, 0, f"Apptainer dry-run failed: {dry_app.stderr}")
        tunnel_match = re.search(
            r"ssh -N -L (\d+):127\.0\.0\.1:(\d+) -J astrouser@sol\.asu\.edu -- astrouser@c042",
            dry_app.stdout,
        )
        self.assertIsNotNone(tunnel_match, f"Missing expected jump-host ssh -N -L line in:\n{dry_app.stdout}")
        port_num = int(tunnel_match.group(1))
        self.assertEqual(port_num, int(tunnel_match.group(2)))
        self.assertGreaterEqual(port_num, 1024)
        self.assertLessEqual(port_num, 65535)
        self.assertIn("/opt/images/halosight.sif", dry_app.stdout)

        # --dry-run in local binary mode with explicit port (loopback bind -> ProxyJump tunnel)
        dry_bin = subprocess.run(
            [
                str(script),
                "--dry-run",
                "--binary",
                "/usr/local/bin/cgs-server",
                "--port",
                "19876",
                "--login-host",
                "perlmutter.nersc.gov",
                "--user",
                "astrouser",
            ],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        self.assertEqual(dry_bin.returncode, 0, f"Local binary dry-run failed: {dry_bin.stderr}")
        self.assertIn(
            "ssh -N -L 19876:127.0.0.1:19876 -J astrouser@perlmutter.nersc.gov -- astrouser@c042",
            dry_bin.stdout,
        )
        self.assertIn("CGS_BIND=127.0.0.1:19876", dry_bin.stdout)

        # --dry-run with non-loopback bind (direct login-host -> compute-node tunnel)
        dry_net = subprocess.run(
            [
                str(script),
                "--dry-run",
                "--binary",
                "/usr/local/bin/cgs-server",
                "--bind",
                "0.0.0.0",
                "--port",
                "19877",
                "--login-host",
                "perlmutter.nersc.gov",
                "--user",
                "astrouser",
            ],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )
        self.assertEqual(dry_net.returncode, 0, f"Non-loopback dry-run failed: {dry_net.stderr}")
        self.assertIn("ssh -N -L 19877:c042:19877 -- astrouser@perlmutter.nersc.gov", dry_net.stdout)
        self.assertIn("CGS_BIND=0.0.0.0:19877", dry_net.stdout)

    def test_deployment_doc_coverage_and_links(self) -> None:
        doc = ROOT / "docs" / "DEPLOYMENT.md"
        self.assertTrue(doc.is_file(), "Missing docs/DEPLOYMENT.md")
        text = doc.read_text(encoding="utf-8")

        for token in (
            "docker build",
            "docker run",
            "/api/health",
            "apptainer build",
            "packaging/halosight.def",
            "scripts/halosight-hpc",
            "ASU Sol",
            "NERSC Perlmutter",
            "TACC Frontera",
            "ssh -N -L",
            "pip install",
            "python/cgs_client",
        ):
            self.assertIn(token, text, f"Missing '{token}' in docs/DEPLOYMENT.md")

        # Verify all relative markdown links in docs/DEPLOYMENT.md resolve
        for link in re.findall(r"!?\[[^\]]*\]\(([^)\s]+)", text):
            if link.startswith(("http://", "https://", "mailto:", "#")):
                continue
            clean = link.split("#", 1)[0].split("?", 1)[0].strip()
            if clean:
                target = (doc.parent / clean).resolve()
                self.assertTrue(target.exists(), f"Broken link '{link}' in docs/DEPLOYMENT.md")

    def test_cgs_client_pyproject_validity_and_version_parity(self) -> None:
        pyproject_path = ROOT / "python" / "cgs_client" / "pyproject.toml"
        self.assertTrue(pyproject_path.is_file(), "Missing python/cgs_client/pyproject.toml")
        raw = pyproject_path.read_text(encoding="utf-8")

        cargo_toml = (ROOT / "Cargo.toml").read_text(encoding="utf-8")
        ws_ver_match = re.search(r'(?m)^version\s*=\s*"([^"]+)"', cargo_toml)
        self.assertIsNotNone(ws_ver_match)
        ws_version = ws_ver_match.group(1)

        if tomllib is not None:
            data = tomllib.loads(raw)
            self.assertEqual(data["build-system"]["build-backend"], "setuptools.build_meta")
            self.assertEqual(data["project"]["name"], "cgs-client")
            self.assertEqual(data["project"]["version"], ws_version)
            self.assertIn("requires-python", data["project"])
            self.assertIn("numpy", data["project"]["optional-dependencies"])
            # PyPI metadata (A54A-08)
            urls = data["project"].get("urls", {})
            for key in ("Homepage", "Repository", "Issues", "Documentation"):
                self.assertIn(key, urls, f"Missing [project.urls].{key} in pyproject.toml")
                self.assertTrue(urls[key].startswith("https://"))
            classifiers = data["project"].get("classifiers", [])
            self.assertIn("License :: OSI Approved :: MIT License", classifiers)
            self.assertIn("Topic :: Scientific/Engineering :: Astronomy", classifiers)
            for py_ver in ("3.10", "3.11", "3.12", "3.13"):
                self.assertIn(f"Programming Language :: Python :: {py_ver}", classifiers)
            keywords = data["project"].get("keywords", [])
            self.assertGreaterEqual(len(keywords), 5)
            self.assertIn("astronomy", keywords)
        else:
            self.assertIn('build-backend = "setuptools.build_meta"', raw)
            self.assertIn('name = "cgs-client"', raw)
            self.assertIn(f'version = "{ws_version}"', raw)
            self.assertIn("[project.urls]", raw)
            self.assertIn("classifiers =", raw)
            self.assertIn("keywords =", raw)

        self.assertTrue((ROOT / "python" / "cgs_client" / "cgs_client" / "__init__.py").is_file())
        self.assertTrue((ROOT / "python" / "cgs_client" / "cgs_client" / "client.py").is_file())

    def test_lockfiles_pinned_toolchain_and_dmg_shellcheck(self) -> None:
        gitignore = (ROOT / ".gitignore").read_text(encoding="utf-8")
        self.assertNotIn("Cargo.lock", gitignore.splitlines())
        self.assertTrue((ROOT / "Cargo.lock").is_file(), "Missing root Cargo.lock")
        self.assertTrue((ROOT / "src-tauri" / "Cargo.lock").is_file(), "Missing src-tauri/Cargo.lock")

        tc_file = ROOT / "rust-toolchain.toml"
        self.assertTrue(tc_file.is_file(), "Missing rust-toolchain.toml")
        tc_match = re.search(r'(?m)^channel\s*=\s*"(\d+\.\d+\.\d+)"', tc_file.read_text(encoding="utf-8"))
        self.assertIsNotNone(tc_match, "rust-toolchain.toml must pin an exact semver channel")
        pinned_rust = tc_match.group(1)

        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn(f"rust:{pinned_rust}-bookworm", dockerfile)
        def_text = (ROOT / "packaging" / "halosight.def").read_text(encoding="utf-8")
        self.assertIn(f"From: rust:{pinned_rust}-bookworm", def_text)

        for wf_name in ("ci.yml", "release.yml"):
            wf = (ROOT / ".github" / "workflows" / wf_name).read_text(encoding="utf-8")
            self.assertNotIn("dtolnay/rust-toolchain@stable", wf)
            self.assertIn(f"toolchain: {pinned_rust}", wf)
            self.assertIn("--locked", wf)

        dmg_script = ROOT / "scripts" / "build-macos-dmg.sh"
        self.assertIn("--locked", dmg_script.read_text(encoding="utf-8"))
        syntax = subprocess.run(["bash", "-n", str(dmg_script)], capture_output=True, text=True, check=False)
        self.assertEqual(syntax.returncode, 0, syntax.stderr)
        shellcheck = shutil.which("shellcheck")
        if shellcheck is not None:
            sc_res = subprocess.run(
                [shellcheck, str(dmg_script), str(ROOT / "scripts" / "halosight-hpc")],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(sc_res.returncode, 0, f"shellcheck failed:\n{sc_res.stdout}\n{sc_res.stderr}")

    def test_third_party_licenses_bundled_and_portal_links_local(self) -> None:
        notices_path = ROOT / "THIRD_PARTY_LICENSES.md"
        self.assertTrue(notices_path.is_file(), "Missing root THIRD_PARTY_LICENSES.md")
        notices = notices_path.read_text(encoding="utf-8")
        for token in ("KaTeX", "Three.js", "uisfx", "OFL", "xterm", "uv"):
            self.assertIn(token, notices, f"THIRD_PARTY_LICENSES.md missing '{token}' notice")

        three_lic = ROOT / "portals" / "learn" / "how-a-spectrum-is-made" / "vendor" / "three" / "LICENSE"
        self.assertTrue(three_lic.is_file(), "Missing MIT LICENSE alongside vendored Three.js")

        tauri_conf = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
        resources = tauri_conf.get("bundle", {}).get("resources", {})
        if isinstance(resources, dict):
            self.assertIn("../THIRD_PARTY_LICENSES.md", resources)
        else:
            self.assertIn("../THIRD_PARTY_LICENSES.md", resources)

        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("THIRD_PARTY_LICENSES.md", dockerfile)
        halosight_def = (ROOT / "packaging" / "halosight.def").read_text(encoding="utf-8")
        self.assertIn("THIRD_PARTY_LICENSES.md", halosight_def)

        # No portal HTML or JS may link to external THIRD_PARTY_LICENSES outside tanmay-starslab/halosight
        bad_links: list[str] = []
        for path in (ROOT / "portals").rglob("*"):
            if path.suffix not in (".html", ".js") or not path.is_file():
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
            for url in re.findall(r"https?://[^\s\"'<>`]+THIRD_PARTY_LICENSES[^\s\"'<>`]*", text):
                if not url.startswith("https://github.com/tanmay-starslab/halosight/"):
                    bad_links.append(f"{path.relative_to(ROOT)}: {url}")
        self.assertEqual(bad_links, [], f"Cross-repo THIRD_PARTY_LICENSES links found: {bad_links}")

    def test_story_media_has_no_proprietary_audio_and_npm_licenses_permissive(self) -> None:
        media_dir = ROOT / "portals" / "learn" / "how-a-spectrum-is-made" / "media"
        m4a_files = sorted(p.name for p in media_dir.glob("*.m4a"))
        self.assertEqual(m4a_files, [], f"Unexpected .m4a audio files in media/: {m4a_files}")

        music_json = json.loads((media_dir / "music.json").read_text(encoding="utf-8"))
        music_lic = (media_dir / "MUSIC_LICENSE.txt").read_text(encoding="utf-8")
        allowed_spdx = {"CC0-1.0", "CC-BY-4.0"}
        for track in music_json.get("tracks", []):
            spdx = track.get("license")
            self.assertIn(spdx, allowed_spdx, f"Track {track.get('id')} missing open SPDX license")
            self.assertIn(spdx, music_lic, f"MUSIC_LICENSE.txt missing {spdx}")
            self.assertNotIn(".m4a", track.get("file", ""))

        lock = json.loads((ROOT / "ui" / "package-lock.json").read_text(encoding="utf-8"))
        approved = {"MIT", "ISC", "BSD-3-Clause", "BSD-2-Clause", "Apache-2.0"}
        bad_npm = [
            (pkg, info.get("license"))
            for pkg, info in lock.get("packages", {}).items()
            if pkg
            and info.get("license") not in approved
            # Dev-only build tooling (vite 8 -> lightningcss) may be MPL-2.0; never shipped.
            and not (info.get("license") == "MPL-2.0" and info.get("dev"))
        ]
        self.assertEqual(bad_npm, [], f"Unapproved npm package licenses: {bad_npm}")


if __name__ == "__main__":
    unittest.main()
