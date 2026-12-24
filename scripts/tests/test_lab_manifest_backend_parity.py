"""Cross-system parity tests for toolkits/*/toolkit.toml vs BACKEND_CATALOG and ENGINE_POLICY."""

from __future__ import annotations

import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cgs_backends_probe as probe  # noqa: E402

API_HELPERS_RS = ROOT / "crates" / "cgs-server" / "src" / "api_helpers.rs"
TOOLKITS_DIR = ROOT / "toolkits"


def _parse_engine_policy() -> dict[str, str]:
    src = API_HELPERS_RS.read_text(encoding="utf-8")
    m = re.search(
        r"pub const ENGINE_POLICY:\s*&\[\(&str,\s*&str,\s*bool\)\]\s*=\s*&\[(.*?)\];",
        src,
        re.DOTALL,
    )
    assert m is not None, "Could not locate ENGINE_POLICY in crates/cgs-server/src/api_helpers.rs"
    rows = re.findall(r'\("([^"]+)",\s*"([^"]+)",\s*(?:true|false)\)', m.group(1))
    assert len(rows) == 46, f"Expected 46 ENGINE_POLICY rows, found {len(rows)}"
    return {slug: mod for slug, mod in rows}


def _load_manifests() -> list[tuple[Path, dict]]:
    manifests = []
    for path in sorted(TOOLKITS_DIR.glob("*/toolkit.toml")):
        manifests.append((path, tomllib.loads(path.read_text(encoding="utf-8"))))
    assert len(manifests) >= 41, f"Expected at least 41 toolkit manifests, found {len(manifests)}"
    return manifests


def test_every_manifest_backend_id_exists_in_backend_catalog() -> None:
    catalog_by_id = {spec.id: spec for spec in probe.BACKEND_CATALOG}
    missing: list[str] = []
    mismatched_toolkit: list[str] = []
    mismatched_import: list[str] = []
    mismatched_kind: list[str] = []

    for path, manifest in _load_manifests():
        tid = manifest["id"]
        assert tid == path.parent.name, f"{path}: manifest id {tid!r} != directory {path.parent.name!r}"
        upstream = manifest.get("upstream", {})
        backend_id = upstream.get("backend_id")
        if not backend_id:
            missing.append(f"{tid}: missing upstream.backend_id")
            continue
        spec = catalog_by_id.get(backend_id)
        if spec is None:
            missing.append(f"{tid}: upstream.backend_id={backend_id!r} missing from BACKEND_CATALOG")
            continue
        if spec.toolkit_id != tid:
            mismatched_toolkit.append(
                f"{tid}: BACKEND_CATALOG[{backend_id!r}].toolkit_id={spec.toolkit_id!r} != {tid!r}"
            )
        upstream_import = upstream.get("import")
        if spec.import_name != upstream_import:
            mismatched_import.append(
                f"{tid}: BACKEND_CATALOG[{backend_id!r}].import_name={spec.import_name!r} != upstream.import={upstream_import!r}"
            )
        env = manifest.get("env") or "none"
        if env != "none" and spec.kind != "python":
            mismatched_kind.append(
                f"{tid}: env={env!r} requires BACKEND_CATALOG[{backend_id!r}].kind=='python', got {spec.kind!r}"
            )

    assert not missing, "\n".join(missing)
    assert not mismatched_toolkit, "\n".join(mismatched_toolkit)
    assert not mismatched_import, "\n".join(mismatched_import)
    assert not mismatched_kind, "\n".join(mismatched_kind)


def test_every_manifest_upstream_import_matches_engine_policy() -> None:
    policy = _parse_engine_policy()
    missing_from_policy: list[str] = []
    mismatches: list[str] = []

    for path, manifest in _load_manifests():
        tid = manifest["id"]
        upstream_import = manifest.get("upstream", {}).get("import")
        assert isinstance(upstream_import, str) and upstream_import.strip(), (
            f"{path}: missing non-empty upstream.import"
        )
        if tid not in policy:
            missing_from_policy.append(tid)
            continue
        # rockstar: jobs read halo catalogs with ytree, the window's Run measures its particles with pynbody
        if policy[tid] != {"rockstar": "pynbody"}.get(tid, upstream_import):
            mismatches.append(
                f"{tid}: toolkit.toml upstream.import={upstream_import!r} != ENGINE_POLICY={policy[tid]!r}"
            )

    assert not missing_from_policy, f"Manifests missing from ENGINE_POLICY: {missing_from_policy}"
    assert not mismatches, "\n".join(mismatches)
