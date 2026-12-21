#!/usr/bin/env python3
"""Release guards used by .github/workflows/release.yml.

  release_checks.py ref --event push --ref refs/tags/v0.8.3 --tag v0.8.3 --state none
  release_checks.py glibc --max 2.35 path/to/elf [...]
  release_checks.py updater-config --pubkey "$KEY" [--has-private-key] [--allow-unsigned] [--out updater.conf.json]
  release_checks.py release-assets --dir assets [--version 0.8.3] [--allow-unsigned]

`ref` fails unless a tag push matches the manifest version (or a manual run is on main) and the
release is not already published, so published assets are never replaced.
`glibc` fails when any ELF file needs a newer GLIBC symbol version than --max (read with objdump -T).
`updater-config` validates minisign pubkey syntax, rejects partial signing config, and writes JSON-escaped updater.conf.json.
`release-assets` verifies latest.json, minisign signatures, and all 4 target platform assets before undrafting.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from urllib.parse import unquote, urlparse

GLIBC_RE = re.compile(r"\bGLIBC_(\d+(?:\.\d+)+)\b")
REQUIRED_UPDATER_TARGETS = (
    "darwin-aarch64",
    "darwin-x86_64",
    "windows-x86_64",
    "linux-x86_64",
)


def _reject_json_constant(token: str) -> None:
    raise ValueError(f"non-finite JSON constant not allowed: {token!r}")


def _parse_glibc_limit(raw: str) -> tuple[int, ...] | None:
    cleaned = raw.strip()
    parts = cleaned.split(".")
    if not cleaned or any(not p.isascii() or not p.isdigit() for p in parts):
        return None
    return tuple(int(p) for p in parts)


def check_ref(
    event: str,
    ref: str,
    tag: str,
    state: str,
    *,
    tag_commit: str | None = None,
    head_commit: str | None = None,
) -> str | None:
    """Return an error message, or None when the release may proceed."""
    if not tag or any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in tag) or "/" in tag:
        return f"invalid release tag {tag!r}"
    if event == "push" and ref != f"refs/tags/{tag}":
        return f"pushed ref {ref} does not match the manifest version tag {tag}"
    if event == "workflow_dispatch" and ref != "refs/heads/main":
        return f"manual release runs must start from main, not {ref}"
    if event not in ("push", "workflow_dispatch"):
        return f"unexpected event {event}"
    if state == "published":
        return f"release {tag} is already published; bump the version instead of replacing its assets"
    if state not in ("none", "draft"):
        return f"unknown release state {state}"
    resolved_tag = (tag_commit or "").strip()
    if event == "workflow_dispatch" and resolved_tag:
        resolved_head = (head_commit or "").strip()
        if not resolved_head or resolved_tag != resolved_head:
            return (
                f"existing tag {tag} points to {resolved_tag}, not HEAD ({resolved_head or 'unknown'}); "
                "bump the version or delete the stale tag before dispatching"
            )
    return None


def _decode_base64_strict(text: str) -> bytes | None:
    if not text or any(ch.isspace() for ch in text):
        return None
    try:
        return base64.b64decode(text.encode("ascii"), validate=True)
    except (binascii.Error, UnicodeEncodeError):
        return None


def validate_minisign_pubkey(pubkey: str) -> str | None:
    """Validate a Tauri-encoded minisign public key; return an error message or None."""
    key = pubkey.strip()
    if not key:
        return "TAURI_UPDATER_PUBKEY is empty"
    outer = _decode_base64_strict(key)
    if outer is None:
        return "TAURI_UPDATER_PUBKEY is not valid base64"
    try:
        decoded = outer.decode("utf-8")
    except UnicodeDecodeError:
        return "TAURI_UPDATER_PUBKEY does not decode to UTF-8"
    lines = decoded.splitlines()
    if len(lines) < 2 or not lines[0].strip():
        return "TAURI_UPDATER_PUBKEY must decode to a two-line minisign public key"
    raw_key = _decode_base64_strict(lines[1].strip())
    if raw_key is None or len(raw_key) != 42:
        return "TAURI_UPDATER_PUBKEY second line must decode to a 42-byte minisign key"
    if raw_key[0] != 0x45 or raw_key[1] not in (0x64, 0x44):
        return "TAURI_UPDATER_PUBKEY has an unsupported minisign algorithm prefix"
    return None


def validate_minisign_signature(signature: str) -> str | None:
    """Validate a Tauri-encoded minisign signature payload; return an error message or None."""
    sig = signature.strip()
    if not sig:
        return "signature is empty"
    outer = _decode_base64_strict(sig)
    if outer is None:
        return "signature is not valid base64"
    try:
        decoded = outer.decode("utf-8")
    except UnicodeDecodeError:
        return "signature does not decode to UTF-8"
    lines = decoded.splitlines()
    if len(lines) < 4 or not lines[0].strip():
        return "signature must decode to a 4-line minisign signature"
    bin1 = _decode_base64_strict(lines[1].strip())
    if bin1 is None or len(bin1) != 74 or bin1[0] != 0x45 or bin1[1] not in (0x64, 0x44):
        return "signature line 2 is not a valid 74-byte minisign signature"
    if not lines[2].startswith("trusted comment: "):
        return "signature line 3 is missing 'trusted comment: '"
    bin2 = _decode_base64_strict(lines[3].strip())
    if bin2 is None or len(bin2) != 64:
        return "signature line 4 is not a valid 64-byte global signature"
    return None


def build_updater_config(
    *,
    pubkey: str,
    has_private_key: bool,
    allow_unsigned: bool = False,
) -> tuple[dict[str, object] | None, str | None]:
    """Validate updater signing inputs and return (config_dict_or_none, error_or_none)."""
    key = pubkey.strip()
    has_pubkey = bool(key)
    if has_private_key != has_pubkey:
        return (
            None,
            "partial updater signing configuration: both TAURI_SIGNING_PRIVATE_KEY secret and "
            "TAURI_UPDATER_PUBKEY variable must be configured together",
        )
    if not has_private_key and not has_pubkey:
        if allow_unsigned:
            return None, None
        return (
            None,
            "missing updater signing configuration: set both TAURI_SIGNING_PRIVATE_KEY and "
            "TAURI_UPDATER_PUBKEY (or opt out explicitly with allow_unsigned)",
        )
    err = validate_minisign_pubkey(key)
    if err is not None:
        return None, err
    return (
        {
            "bundle": {"createUpdaterArtifacts": True},
            "plugins": {"updater": {"pubkey": key}},
        },
        None,
    )


REQUIRED_RELEASE_URL_PREFIX = "https://github.com/tanmay-starslab/halosight/releases/download/"

STANDALONE_INSTALLER_PATTERNS: dict[str, tuple[tuple[str, re.Pattern[str]], ...]] = {
    "darwin-aarch64": (
        ("macOS arm64 .dmg", re.compile(r".*(?:aarch64|arm64).*\.dmg$", re.I)),
    ),
    "darwin-x86_64": (
        ("macOS x64 .dmg", re.compile(r".*(?:x64|x86_64).*\.dmg$", re.I)),
    ),
    "windows-x86_64": (
        ("Windows .msi", re.compile(r".*(?:x64|x86_64).*\.msi$", re.I)),
        ("Windows .exe", re.compile(r".*(?:x64|x86_64).*\.exe$", re.I)),
    ),
    "linux-x86_64": (
        ("Linux .AppImage", re.compile(r".*(?:amd64|x86_64|x64).*\.AppImage$", re.I)),
        ("Linux .deb", re.compile(r".*(?:amd64|x86_64|x64).*\.deb$", re.I)),
        ("Linux .rpm", re.compile(r".*(?:amd64|x86_64|x64).*\.rpm$", re.I)),
    ),
}
_STANDALONE_INSTALLER_SPECS: dict[str, tuple[tuple[str, tuple[str, ...], str], ...]] = {
    "darwin-aarch64": (
        ("macOS arm64 .dmg", ("aarch64", "arm64"), ".dmg"),
    ),
    "darwin-x86_64": (
        ("macOS x64 .dmg", ("x64", "x86_64"), ".dmg"),
    ),
    "windows-x86_64": (
        ("Windows .msi", ("x64", "x86_64"), ".msi"),
        ("Windows .exe", ("x64", "x86_64"), ".exe"),
    ),
    "linux-x86_64": (
        ("Linux .AppImage", ("amd64", "x86_64", "x64"), ".appimage"),
        ("Linux .deb", ("amd64", "x86_64", "x64"), ".deb"),
        ("Linux .rpm", ("amd64", "x86_64", "x64"), ".rpm"),
    ),
}
INSTALLER_EXTENSIONS = (".dmg", ".msi", ".exe", ".appimage", ".deb", ".rpm")


def _check_standalone_installers(
    files: list[Path],
    *,
    required_targets: tuple[str, ...],
    clean_version: str | None,
) -> str | None:
    file_names = [p.name for p in files]
    for target in required_targets:
        specs = _STANDALONE_INSTALLER_SPECS.get(target)
        if specs is None:
            return f"unknown required standalone installer target {target!r}"
        for label, arch_tokens, ext in specs:
            matches = [
                name
                for name in file_names
                if name.lower().endswith(ext) and any(tok in name.lower() for tok in arch_tokens)
            ]
            if not matches:
                return f"missing required standalone installer ({label}) for target {target!r}"
            if clean_version is not None and not any(clean_version in name for name in matches):
                return (
                    f"standalone installer ({label}) for target {target!r} does not match "
                    f"expected version {clean_version!r}: {matches}"
                )
    if clean_version is not None:
        stale = [
            name
            for name in file_names
            if name.lower().endswith(INSTALLER_EXTENSIONS) and clean_version not in name
        ]
        if stale:
            return f"stale installer assets do not match expected version {clean_version!r}: {stale}"
    return None


def _safe_asset_name(raw_url: str) -> str | None:
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw_url):
        return None
    parsed = urlparse(raw_url)
    if parsed.query or parsed.fragment:
        return None
    name = unquote(PurePosixPath(parsed.path).name)
    if not name or name in (".", "..") or "/" in name or "\\" in name or "\x00" in name:
        return None
    return name


def check_release_assets(
    assets_dir: Path,
    *,
    expected_version: str | None = None,
    allow_unsigned: bool = False,
    required_targets: tuple[str, ...] = REQUIRED_UPDATER_TARGETS,
    expected_url_prefix: str = REQUIRED_RELEASE_URL_PREFIX,
) -> str | None:
    """Verify downloaded release assets (installers, sizes, latest.json, and .sig files) before publishing."""
    if not assets_dir.is_dir():
        return f"release assets directory does not exist: {assets_dir}"
    resolved_dir = assets_dir.resolve()
    try:
        files = sorted((p for p in assets_dir.iterdir() if p.is_file()), key=lambda p: p.name)
    except OSError as exc:
        return f"cannot read release assets directory {assets_dir}: {exc}"
    if not files:
        return f"release assets directory is empty: {assets_dir}"
    for path in files:
        try:
            size = path.stat().st_size
        except OSError as exc:
            return f"cannot stat release asset {path.name}: {exc}"
        if size <= 0:
            return f"release asset is empty (0 bytes): {path.name}"

    clean_version: str | None = None
    if expected_version is not None:
        clean_version = expected_version.strip().lstrip("vV")
        if (
            not clean_version
            or any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in clean_version)
            or "/" in clean_version
            or "\\" in clean_version
        ):
            return "expected_version must not be empty or contain path separators/whitespace"

    installer_err = _check_standalone_installers(
        files,
        required_targets=required_targets,
        clean_version=clean_version,
    )
    if installer_err is not None:
        return installer_err

    if allow_unsigned:
        if (assets_dir / "latest.json").exists():
            return "unexpected latest.json in unsigned release assets (stale draft artifact)"
        leftover_sigs = [p.name for p in files if p.name.endswith(".sig")]
        if leftover_sigs:
            return f"unexpected signature files in unsigned release assets: {leftover_sigs}"
        return None

    latest_path = assets_dir / "latest.json"
    if not latest_path.is_file():
        return "missing latest.json updater manifest in release assets"
    try:
        manifest = json.loads(
            latest_path.read_text(encoding="utf-8"),
            parse_constant=_reject_json_constant,
        )
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        return f"invalid latest.json: {exc}"
    if not isinstance(manifest, dict):
        return "latest.json must be a JSON object"

    version = manifest.get("version")
    if not isinstance(version, str) or not version.strip():
        return "latest.json is missing a non-empty version field"
    if clean_version is not None:
        if version.strip().lstrip("vV") != clean_version:
            return f"latest.json version {version!r} does not match expected {expected_version!r}"

    platforms = manifest.get("platforms")
    if not isinstance(platforms, dict) or not platforms:
        return "latest.json is missing a non-empty platforms map"

    for target in required_targets:
        if not any(k == target or k.startswith(f"{target}-") for k in platforms):
            return f"latest.json is missing required updater target {target!r}"

    required_url_prefix = (
        f"{expected_url_prefix}v{clean_version}/" if clean_version is not None else expected_url_prefix
    )

    for plat_key, entry in platforms.items():
        if not isinstance(entry, dict):
            return f"latest.json platform {plat_key!r} must be an object"
        url = entry.get("url")
        if not isinstance(url, str) or not url.startswith(required_url_prefix):
            return f"latest.json platform {plat_key!r} url must start with {required_url_prefix!r}"
        sig = entry.get("signature")
        if not isinstance(sig, str):
            return f"latest.json platform {plat_key!r} is missing signature"
        sig_err = validate_minisign_signature(sig)
        if sig_err is not None:
            return f"latest.json platform {plat_key!r} invalid signature: {sig_err}"
        asset_name = _safe_asset_name(url)
        if asset_name is None:
            return f"latest.json platform {plat_key!r} url has an invalid filename: {url!r}"
        asset_path = (assets_dir / asset_name).resolve()
        if asset_path.parent != resolved_dir:
            return f"latest.json platform {plat_key!r} asset escapes release directory: {asset_name!r}"
        if not asset_path.is_file():
            return f"latest.json references missing asset {asset_name!r} for {plat_key!r}"
        if asset_path.stat().st_size <= 0:
            return f"latest.json references empty asset {asset_name!r} for {plat_key!r}"
        sig_path = (assets_dir / f"{asset_name}.sig").resolve()
        if sig_path.parent != resolved_dir:
            return f"signature file escapes release directory for {plat_key!r}: {asset_name}.sig"
        if not sig_path.is_file():
            return f"missing signature file {asset_name}.sig for {plat_key!r}"
        if sig_path.stat().st_size <= 0:
            return f"signature file {asset_name}.sig is empty for {plat_key!r}"
        try:
            sig_file_text = sig_path.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeDecodeError) as exc:
            return f"unreadable signature file {asset_name}.sig for {plat_key!r}: {exc}"
        file_sig_err = validate_minisign_signature(sig_file_text)
        if file_sig_err is not None:
            return f"signature file {asset_name}.sig for {plat_key!r} invalid: {file_sig_err}"
        if sig_file_text != sig.strip():
            return f"signature file {asset_name}.sig does not match latest.json signature for {plat_key!r}"

    return None


def glibc_versions(objdump_text: str) -> list[tuple[int, ...]]:
    return [tuple(int(p) for p in m.split(".")) for m in GLIBC_RE.findall(objdump_text)]


def max_glibc(objdump_text: str) -> tuple[int, ...] | None:
    return max(glibc_versions(objdump_text), default=None)


def check_tauri_resources(tauri_conf_path: Path) -> str | None:
    """Verify build.frontendDist and every bundle.resources path in tauri.conf.json exists."""
    if not tauri_conf_path.is_file():
        return f"missing Tauri config: {tauri_conf_path}"
    try:
        conf = json.loads(tauri_conf_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        return f"invalid Tauri config {tauri_conf_path}: {exc}"
    if not isinstance(conf, dict):
        return f"Tauri config {tauri_conf_path} must be a JSON object"

    base_dir = tauri_conf_path.resolve().parent
    build_cfg = conf.get("build")
    if not isinstance(build_cfg, dict):
        return "tauri.conf.json is missing build.frontendDist"
    frontend_dist = build_cfg.get("frontendDist")
    if not isinstance(frontend_dist, str) or not frontend_dist.strip() or "\x00" in frontend_dist:
        return "tauri.conf.json is missing build.frontendDist"
    try:
        dist_dir = (base_dir / frontend_dist).resolve()
    except (OSError, ValueError) as exc:
        return f"invalid build.frontendDist path {frontend_dist!r}: {exc}"
    if not (dist_dir / "index.html").is_file():
        return f"build.frontendDist is missing index.html: {dist_dir}"

    bundle_cfg = conf.get("bundle")
    if not isinstance(bundle_cfg, dict):
        return "tauri.conf.json bundle.resources must be an object or array"
    resources = bundle_cfg.get("resources")
    if isinstance(resources, dict):
        src_paths = list(resources.keys())
    elif isinstance(resources, list):
        src_paths = list(resources)
    else:
        return "tauri.conf.json bundle.resources must be an object or array"
    if not src_paths:
        return "tauri.conf.json bundle.resources is empty"

    for raw in src_paths:
        if not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
            return f"invalid resource entry in tauri.conf.json: {raw!r}"
        try:
            resolved = (base_dir / raw).resolve()
            if resolved.is_dir():
                if not any(resolved.iterdir()):
                    return f"bundled resource directory is empty: {raw} ({resolved})"
            elif resolved.is_file():
                if resolved.stat().st_size == 0:
                    return f"bundled resource file is empty: {raw} ({resolved})"
            else:
                return f"bundled resource path does not exist: {raw} ({resolved})"
        except (OSError, ValueError) as exc:
            return f"cannot inspect bundled resource {raw!r}: {exc}"

    return None


def _fmt(v: tuple[int, ...]) -> str:
    return ".".join(map(str, v))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("ref")
    r.add_argument("--event", required=True)
    r.add_argument("--ref", required=True)
    r.add_argument("--tag", required=True)
    r.add_argument("--state", required=True, help="none, draft or published")
    r.add_argument("--tag-commit", default=None, help="Resolved commit SHA of existing git tag, if present")
    r.add_argument("--head-commit", default=None, help="Resolved HEAD commit SHA")
    g = sub.add_parser("glibc")
    g.add_argument("--max", required=True)
    g.add_argument("files", nargs="+")
    uc = sub.add_parser("updater-config")
    uc.add_argument("--pubkey", default="")
    uc.add_argument("--has-private-key", action="store_true")
    uc.add_argument("--allow-unsigned", action="store_true")
    uc.add_argument("--out", type=Path, default=None)
    ra = sub.add_parser("release-assets")
    ra.add_argument("--dir", type=Path, required=True)
    ra.add_argument("--version", default=None)
    ra.add_argument("--allow-unsigned", action="store_true")
    tr = sub.add_parser("tauri-resources")
    tr.add_argument("--conf", type=Path, default=Path("src-tauri/tauri.conf.json"))
    args = ap.parse_args(argv)

    if args.cmd == "ref":
        err = check_ref(
            args.event,
            args.ref,
            args.tag,
            args.state,
            tag_commit=args.tag_commit,
            head_commit=args.head_commit,
        )
        if err:
            print(f"::error::{err}", file=sys.stderr)
            return 1
        print(f"Release {args.tag}: {args.event} on {args.ref}, release state {args.state}")
        return 0

    if args.cmd == "updater-config":
        cfg, err = build_updater_config(
            pubkey=args.pubkey,
            has_private_key=args.has_private_key,
            allow_unsigned=args.allow_unsigned,
        )
        if err:
            print(f"::error::{err}", file=sys.stderr)
            return 1
        if cfg is None:
            print("::notice::Building installers without signed updater artifacts (allow_unsigned enabled).")
            return 0
        payload = json.dumps(cfg, separators=(",", ":"))
        if args.out is not None:
            try:
                args.out.write_text(payload, encoding="utf-8")
            except OSError as exc:
                print(f"::error::cannot write updater config {args.out}: {exc}", file=sys.stderr)
                return 1
        print(f"Validated updater signing configuration ({len(args.pubkey.strip())} chars).")
        return 0

    if args.cmd == "release-assets":
        err = check_release_assets(
            args.dir,
            expected_version=args.version,
            allow_unsigned=args.allow_unsigned,
        )
        if err:
            print(f"::error::{err}", file=sys.stderr)
            return 1
        print(f"Verified release assets in {args.dir} (allow_unsigned={args.allow_unsigned}).")
        return 0

    if args.cmd == "tauri-resources":
        err = check_tauri_resources(args.conf)
        if err:
            print(f"::error::{err}", file=sys.stderr)
            return 1
        print(f"Verified Tauri frontendDist and bundle.resources in {args.conf}.")
        return 0

    limit = _parse_glibc_limit(args.max)
    if limit is None:
        print(f"::error::invalid --max GLIBC version {args.max!r}; expected dotted integers like 2.35", file=sys.stderr)
        return 1
    worst: tuple[int, ...] = ()
    for path in args.files:
        try:
            with open(path, "rb") as fh:
                magic = fh.read(4)
        except OSError as exc:
            print(f"::error::cannot read {path}: {exc}", file=sys.stderr)
            return 1
        if magic != b"\x7fELF":
            print(f"{path}: not ELF, skipped")
            continue
        try:
            out = subprocess.run(["objdump", "-T", path], capture_output=True, text=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError) as exc:
            print(f"::error::objdump failed for {path}: {exc}", file=sys.stderr)
            return 1
        need = max_glibc(out)
        print(f"{path}: needs GLIBC {_fmt(need) if need else 'none'}")
        if need and need > worst:
            worst = need
    if worst > limit:
        print(f"::error::binaries need GLIBC {_fmt(worst)}, above the documented floor {args.max}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
