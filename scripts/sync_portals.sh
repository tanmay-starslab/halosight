#!/usr/bin/env bash
set -euo pipefail

# Reproducible sync script: copies ONLY the lightweight production web code,
# metadata, and CLOUDY LUTs from the 4 sibling portal repos (read-only!) into
# halosight/portals/{cgm,icm,igm,ism}/ while keeping the synced trees < 15 MiB (enforced).
# Multi-GB 3D cubes, sightline .bin archives, and MediaPipe weights are streamed
# on demand and cached on local SSD by cgs-server (/api/hf-cache & portal fallback).
#
# Usage: scripts/sync_portals.sh [--force] | --dedup-only
#   A full sync builds the new trees in a staging dir and only swaps them in when every copy succeeded,
#   the bundle is under budget, no HaloSight-modified file would be lost, and every ES module import/export
#   across portals and ui/src resolves cleanly (enforced even with --force).
#   A file counts as HaloSight-modified when it is not in HALOSIGHT_KEEP, the new trees do not reproduce it
#   byte for byte, and its hash is not recorded in portals/SYNC_MANIFEST.json (written by the previous sync).
#   --force overwrites unkept files anyway (listed on stderr), unless doing so would break vendored exports.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORTALS_DIR="${REPO_ROOT}/portals"
HEAD_SNIPPET="${REPO_ROOT}/scripts/portal_assets/head_snippet.html"
EXPORT_CHECKER="${REPO_ROOT}/scripts/portal_assets/check_portal_exports.py"
BUDGET_BYTES=$((15 * 1024 * 1024))

PORTALS_SRC_ROOT="${CGS_PORTALS_SRC:-${REPO_ROOT}/portals-src}"
declare -A SOURCES=(
  [cgm]="${CGM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/cgm}"
  [icm]="${ICM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/icm}"
  [igm]="${IGM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/igm}"
  [ism]="${ISM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/ism}"
)

# Paths (relative to portals/) that HaloSight owns and the sync must not delete or overwrite.
# shortcut: kept until these changes are upstreamed to the sibling portal repos; then drop them from this list.
HALOSIGHT_KEEP=(
  # device-tier gate: Macs reporting Apple GPU are high tier (docs/GPU_TIER.md); upstream index.html still classes them weak
  "shared/js/liquidbg.js"
  "cgm/js/liquidbg.js"
  "cgm/index.html"
  "icm/index.html"
  "igm/index.html"
  "ism/index.html"
  # canonical desktop hf-cache hook with Bearer auth, URL inputs and XHR; head_snippet.html loads it
  "shared/js/cgs-hf-cache.js"
  "shared/js/progressive_lod.js"
  "cgm/js/viewer3d.js"
  "shared/js/vizload.js"
  "shared/js/volcore.js"
  "shared/js/tf.js"
  "shared/js/export3d.js"
  "shared/js/decode_worker.js"
  "shared/js/studioHostBridge.js"
  # HaloSight-only exports / URL resolution required by kept viewers, unified3d, and ui tests (#1567)
  "cgm/js/vizdata.js"
  "cgm/js/cloudy_emissivity.js"
  "cgm/js/headctl.js"
  "shared/js/headctl.js"
  "shared/js/fast_viz_wasm.js"
  "shared/js/picker.js"
  # LOD-window columns, strict shader patches and shader guards (#1567: the upstream portal repos do not have them yet)
  "shared/js/raymarch.js"
  "icm/js/viewer3d.js"
  "igm/js/viewer3d.js"
  "ism/js/viewer3d.js"
  # data-tooltip one-liners, sentence-case labels and input hardening (same reason)
  "shared/js/tfeditor.js"
  "cgm/js/tfeditor.js"
  # born in HaloSight, no upstream copy: a re-sync deletes portals/cgm and portals/shared wholesale
  "cgm/js/renderStudioCompat.js"
  "cgm/js/webgpu_engine.js"
  "shared/js/view3d_rules.js"
  "shared/js/ion_cube_model.js"
  "shared/js/old_cube_rays.js"
  "shared/js/displayprefs.js"
  "shared/js/svo_zoom_ladder.js"
  "shared/js/astroSplatStageController.js"
  "shared/js/gaussianSplatRenderer.js"
  "shared/js/gaussianSplatWebGPU.js"
  # Single unified tooltip system (#1506): standalone bundle built from ui/src/lib/unifiedTooltip.ts
  "shared/js/unifiedTooltip.js"
  "shared/js/ionTips.js"
  # ISM picker = the real CC-BY-4.0 cell bundles (2026-12-21); the upstream multiphase-ism site still lists its presets.
  # ism/js/app.js is HaloSight-modified too but not listed: a sync refuses to drop it, and with --force the export
  # check fails (upstream app.js imports names the kept galaxies.js no longer exports), so the pair cannot go out of step.
  "ism/js/galaxies.js"
  "ism/data/galaxies.json"
  "ism/data/galaxy.json"
  "ism/data/viz/manifest_v2.json"
  # DREAMS suites in the CGM picker (2026-12-22); the upstream galaxies site does not list them.
  "cgm/js/galaxies.js"
)

DEDUP_ONLY=0
FORCE=0
for arg in "$@"; do
  case "${arg}" in
    --dedup-only) DEDUP_ONLY=1 ;;
    --force) FORCE=1 ;;
    *) echo "ERROR: unknown argument '${arg}' (usage: $0 [--force] | --dedup-only)" >&2; exit 2 ;;
  esac
done

copy_portal() {
  local name="$1"
  local src="${SOURCES[$name]}"
  local dst="$2/${name}"

  echo "Syncing portal '${name}' from ${src} -> ${dst}"
  mkdir -p "${dst}/data/viz" "${dst}/vendor"

  # Core HTML, CSS, JS, fonts, images, manifest
  cp -f "${src}/index.html" "${dst}/index.html"
  for f in favicon.ico site.webmanifest; do
    [[ -f "${src}/${f}" ]] && cp -f "${src}/${f}" "${dst}/${f}"
  done

  for dir in css js fonts img; do
    if [[ -d "${src}/${dir}" ]]; then
      cp -a "${src}/${dir}" "${dst}/${dir}"
    fi
  done

  # Lightweight UI sound effects only (exclude 27 MB vendor/mediapipe; cached on demand)
  if [[ -d "${src}/vendor/uisfx" ]]; then
    cp -a "${src}/vendor/uisfx" "${dst}/vendor/uisfx"
  fi

  # Lightweight metadata + CLOUDY c17.03 LUTs
  # (components.json, data/s/*.bin, and data/gal/* are streamed on demand & cached on local SSD by cgs-server)
  for f in catalog.json cloudy_emissivity_meta.json cloudy_emissivity_z0.bin galaxy.json galaxies.json cosmic_web_halos.json; do
    [[ -f "${src}/data/${f}" ]] && cp -f "${src}/data/${f}" "${dst}/data/${f}"
  done

  if [[ -d "${src}/data/luts" ]]; then
    cp -a "${src}/data/luts" "${dst}/data/luts"
  fi

  # Viz manifest + LUT metadata only (no .bin cubes)
  if [[ -f "${src}/data/viz/manifest_v2.json" ]]; then
    cp -f "${src}/data/viz/manifest_v2.json" "${dst}/data/viz/manifest_v2.json"
  fi
  if [[ -f "${src}/data/viz/luts.json" ]]; then
    cp -f "${src}/data/viz/luts.json" "${dst}/data/viz/luts.json"
  fi
  if [[ -d "${src}/data/viz/luts" ]]; then
    cp -a "${src}/data/viz/luts" "${dst}/data/viz/luts"
  fi

  # HaloSight head additions (referrer policy, cookie-free Bearer forwarding for desktop WebViews, hf-cache hook tag),
  # inserted after the leading <meta> tags so <meta charset> stays first. Idempotent via the auth-hook guard name.
  python3 - "${dst}/index.html" "${HEAD_SNIPPET}" <<'PY'
import re
import sys
from pathlib import Path

p = Path(sys.argv[1])
html = p.read_text(encoding="utf-8")
snippet = Path(sys.argv[2]).read_text(encoding="utf-8").rstrip("\n")
if "__CGS_API_AUTH_HOOKED__" not in html:
    m = re.search(r"<head\b[^>]*>(?:\s*<meta\b[^>]*>)*", html, re.I)
    if m:
        html = html[: m.end()] + "\n" + snippet + html[m.end():]
    else:
        # no <head>: never put markup before <!doctype> (that switches the page to quirks mode)
        d = re.match(r"\s*<!doctype[^>]*>", html, re.I)
        pos = d.end() if d else 0
        html = html[:pos] + ("\n" if pos else "") + snippet + "\n" + html[pos:].lstrip("\n")
    p.write_text(html, encoding="utf-8")
PY
}

restore_kept() {
  local out="$1"
  for rel in "${HALOSIGHT_KEEP[@]}"; do
    [[ -f "${PORTALS_DIR}/${rel}" ]] || continue
    dst="${out}/${rel}"
    if [[ -f "${dst}" ]] && ! cmp -s "${dst}" "${PORTALS_DIR}/${rel}"; then
      echo "WARNING: upstream changed ${rel}; keeping the HaloSight copy. Merge the upstream change into it by hand." >&2
    fi
    mkdir -p "$(dirname "${dst}")"
    cp -p "${PORTALS_DIR}/${rel}" "${dst}"
    echo "Kept HaloSight-owned portals/${rel}"
  done
}

# $1 = portals tree to dedup; $2 = space-separated HALOSIGHT_KEEP paths (full sync only: unkept upstream
# portal copies of a HaloSight-owned shared/js module are dropped so the HaloSight copy serves those portals).
dedup_portal_js() {
  echo ""
  echo "=== Deduplicating Byte-Identical Portal JS Modules (SHA-256) ==="
  python3 - "$1" "${2:-}" <<'PY'
import hashlib
import shutil
import sys
from collections import defaultdict
from pathlib import Path

portals_dir = Path(sys.argv[1])
keep = set(sys.argv[2].split())
shared_keep = {r[len("shared/js/"):] for r in keep if r.startswith("shared/js/")}
portals = ["cgm", "icm", "igm", "ism"]
shared_js = portals_dir / "shared" / "js"
shared_js.mkdir(parents=True, exist_ok=True)

# Include any already-shared JS files when running idempotently (--dedup-only)
by_name: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
existing_shared: dict[str, str] = {}

for f in sorted(shared_js.glob("*.js")):
    existing_shared[f.name] = hashlib.sha256(f.read_bytes()).hexdigest()

for p in portals:
    js_dir = portals_dir / p / "js"
    if not js_dir.is_dir():
        continue
    for f in sorted(js_dir.glob("*.js")):
        h = hashlib.sha256(f.read_bytes()).hexdigest()
        by_name[f.name][h].append(p)

shared_files = 0
removed_copies = 0
lines_saved = 0
bytes_saved = 0

for name in sorted(by_name):
    groups = by_name[name]
    if name in existing_shared:
        canon_hash = existing_shared[name]
        sample_data = (shared_js / name).read_bytes()
        line_count = sample_data.count(b"\n") + (1 if sample_data and not sample_data.endswith(b"\n") else 0)
        for h, ps in groups.items():
            drop = [p for p in ps if f"{p}/js/{name}" not in keep]
            if h == canon_hash or name in shared_keep:
                if h != canon_hash and drop:
                    print(f"WARNING: dropping upstream js/{name} from {','.join(drop)}; HaloSight owns shared/js/{name}", file=sys.stderr)
                for p in drop:
                    (portals_dir / p / "js" / name).unlink()
                    removed_copies += 1
                    lines_saved += line_count
                    bytes_saved += len(sample_data)
                kept_ps = [p for p in ps if f"{p}/js/{name}" in keep]
                if h != canon_hash and kept_ps:
                    print(f"WARNING: js/{name} in {','.join(kept_ps)} differs from shared/js/{name}; left both in place", file=sys.stderr)
            else:
                # never overwrite an existing shared module: the portal copies stay and shadow it for those portals
                print(f"WARNING: js/{name} in {','.join(ps)} differs from shared/js/{name}; left both in place", file=sys.stderr)
        continue

    best_h, best_portals = max(
        groups.items(),
        key=lambda kv: (len(kv[1]), -portals.index(kv[1][0])),
    )
    unkept = [p for p in best_portals if f"{p}/js/{name}" not in keep]
    if len(unkept) < 2:
        continue

    src = portals_dir / unkept[0] / "js" / name
    dst = shared_js / name
    data = src.read_bytes()
    line_count = data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)

    shutil.copy2(src, dst)
    for p in unkept:
        (portals_dir / p / "js" / name).unlink()

    saved_copies = len(unkept) - 1
    shared_files += 1
    removed_copies += saved_copies
    lines_saved += line_count * saved_copies
    bytes_saved += len(data) * saved_copies
    print(f"  shared/js/{name:<22} <- {','.join(unkept)} (saved {saved_copies}x, {line_count * saved_copies} lines)")

total_shared = len(list(shared_js.glob("*.js")))
print(
    f"Deduplicated {shared_files} new shared JS modules ({total_shared} total in portals/shared/js/): "
    f"removed {removed_copies} duplicate copies, saved {lines_saved} lines ({bytes_saved / 1024:.1f} KiB)."
)
PY
}

# Budget, lost-work guard and SYNC_MANIFEST.json for the staged trees. Exits non-zero (staging discarded) on failure.
check_stage() {
  local args=()
  for portal in cgm icm igm ism; do args+=("${portal}=${SOURCES[$portal]}"); done
  python3 - "${PORTALS_DIR}" "$1" "${FORCE}" "${BUDGET_BYTES}" "${HALOSIGHT_KEEP[*]}" "${args[@]}" <<'PY'
import hashlib
import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

portals_dir, stage = Path(sys.argv[1]), Path(sys.argv[2])
force, budget = sys.argv[3] == "1", int(sys.argv[4])
keep = set(sys.argv[5].split())
sources = dict(a.split("=", 1) for a in sys.argv[6:])
SYNCED = ["cgm", "icm", "igm", "ism", "shared"]


def tree(root):
    return {f.relative_to(root).as_posix(): f for d in SYNCED for f in sorted((root / d).rglob("*")) if f.is_file()}


def sha(f):
    return hashlib.sha256(f.read_bytes()).hexdigest()


new = tree(stage)
total = sum(f.stat().st_size for f in new.values())
if total > budget:
    big = sorted(new.items(), key=lambda kv: -kv[1].stat().st_size)[:5]
    sys.exit(
        f"ERROR: synced portal trees are {total / 2**20:.1f} MiB, over the {budget / 2**20:.0f} MiB budget. Largest: "
        + ", ".join(f"{rel} ({f.stat().st_size / 2**20:.1f} MiB)" for rel, f in big)
    )

manifest_path = portals_dir / "SYNC_MANIFEST.json"
known = defaultdict(set)  # path -> hash the last sync wrote there; keyed by path so a cross-portal copy is still an edit
if manifest_path.is_file():
    for rel, h in json.loads(manifest_path.read_text())["files"].items():
        known[rel].add(h)


lost = []
for rel, f in tree(portals_dir).items():
    if rel in keep:
        continue
    h = sha(f)
    if rel in new and sha(new[rel]) == h:
        continue
    parts = rel.split("/")
    if len(parts) == 3 and parts[1] == "js" and parts[0] != "shared":
        moved = new.get(f"shared/js/{parts[2]}")  # served to the portal by the shared/js fallback
        if moved and sha(moved) == h:
            continue
    if h in known[rel]:
        continue  # unchanged since the last sync: the upstream change or removal is intended
    lost.append(rel)

if lost:
    print(f"{'WARNING' if force else 'ERROR'}: the re-sync would overwrite or delete {len(lost)} HaloSight-modified "
          "file(s) under portals/:", file=sys.stderr)
    for rel in lost:
        print(f"  {rel}", file=sys.stderr)
    if not force:
        sys.exit("Upstream these changes to the sister portal repos, add HaloSight-owned files to HALOSIGHT_KEEP in "
                 "scripts/sync_portals.sh, or rerun with --force to discard them. portals/ was not modified.")


def git(src, *cmd):
    r = subprocess.run(["git", "-C", src, *cmd], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


prov = {}
for name, src in sorted(sources.items()):
    top = git(src, "rev-parse", "--show-toplevel")
    # a plain directory under portals-src/ would otherwise report HaloSight's own HEAD as the upstream commit
    commit = git(src, "rev-parse", "HEAD") if top and Path(top).resolve() != portals_dir.parent.resolve() else None
    prov[name] = {
        # the manifest is committed: drop any user:token@ from the remote URL
        "repo": re.sub(r"(://)[^/@]*@", r"\1", git(src, "remote", "get-url", "origin") or "") or None if commit else None,
        "subpath": git(src, "rev-parse", "--show-prefix") if commit else None,
        "commit": commit,
        "dirty": bool(git(src, "status", "--porcelain", "--", ".")) if commit else None,
    }
manifest = {
    "generated_by": "scripts/sync_portals.sh",
    "sources": prov,
    "files": {rel: sha(f) for rel, f in new.items()},
}
(stage / "SYNC_MANIFEST.json").write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n")
print(f"Staged {len(new)} files, {total / 2**20:.2f} MiB (budget {budget / 2**20:.0f} MiB).")
PY
}

if [[ "${DEDUP_ONLY}" -eq 0 ]]; then
  # Validate everything before touching portals/.
  missing_sources=0
  for portal in cgm icm igm ism; do
    src="${SOURCES[$portal]}"
    if [[ ! -f "${src}/index.html" ]]; then
      echo "ERROR: Portal source for '${portal}' has no index.html: ${src}" >&2
      missing_sources=1
    fi
  done
  if [[ "${missing_sources}" -ne 0 ]]; then
    echo "HINT: Set CGS_PORTALS_SRC (default: ${REPO_ROOT}/portals-src) to a directory holding cgm, icm, igm, ism" \
      "(symlinks are fine) pointing at cgm-atlas/docs/tng50, icm-atlas/docs, igm-atlas/docs/igm and" \
      "multiphase-ism/docs/ism, or set CGM_PORTAL_SRC / ICM_PORTAL_SRC / IGM_PORTAL_SRC / ISM_PORTAL_SRC." \
      "Pass --dedup-only to skip the copy." >&2
    exit 1
  fi
  if [[ ! -f "${HEAD_SNIPPET}" ]]; then
    echo "ERROR: missing ${HEAD_SNIPPET}" >&2
    exit 1
  fi
  if [[ ! -f "${EXPORT_CHECKER}" ]]; then
    echo "ERROR: missing ${EXPORT_CHECKER}" >&2
    exit 1
  fi

  # Stage inside portals/ so the final swap is a same-filesystem mv.
  mkdir -p "${PORTALS_DIR}"
  STAGE="$(mktemp -d "${PORTALS_DIR}/.sync-stage.XXXXXX")"
  trap 'rm -rf "${STAGE}"' EXIT
  for portal in cgm icm igm ism; do
    copy_portal "${portal}" "${STAGE}"
  done
  restore_kept "${STAGE}"
  if [[ ! -f "${STAGE}/shared/js/cgs-hf-cache.js" ]]; then
    echo "ERROR: portals/shared/js/cgs-hf-cache.js is missing; head_snippet.html loads it. Restore it from git." >&2
    exit 1
  fi
  dedup_portal_js "${STAGE}" "${HALOSIGHT_KEEP[*]}"
  check_stage "${STAGE}"
  python3 "${EXPORT_CHECKER}" --root "${REPO_ROOT}" --portals-dir "${STAGE}"

  for d in cgm icm igm ism shared; do
    rm -rf "${PORTALS_DIR:?}/${d}"
    if [[ -d "${STAGE}/${d}" ]]; then mv "${STAGE}/${d}" "${PORTALS_DIR}/${d}"; fi
  done
  mv "${STAGE}/SYNC_MANIFEST.json" "${PORTALS_DIR}/SYNC_MANIFEST.json"
  echo "Wrote portals/SYNC_MANIFEST.json"
else
  dedup_portal_js "${PORTALS_DIR}"
  if [[ -f "${EXPORT_CHECKER}" ]]; then
    python3 "${EXPORT_CHECKER}" --root "${REPO_ROOT}" --portals-dir "${PORTALS_DIR}"
  fi
fi

echo ""
echo "=== Synced Portal Bundle Sizes ==="
du -sh "${PORTALS_DIR}"/* "${PORTALS_DIR}"
