#!/usr/bin/env bash
set -euo pipefail

# Reproducible sync script: copies ONLY the lightweight production web code,
# metadata, and CLOUDY LUTs from the 4 sibling portal repos (read-only!) into
# halosight/portals/{cgm,icm,igm,ism}/ while keeping total size < 15 MB.
# Multi-GB 3D cubes, sightline .bin archives, and MediaPipe weights are streamed
# on demand and cached on local SSD by cgs-server (/api/hf-cache & portal fallback).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORTALS_DIR="${REPO_ROOT}/portals"

PORTALS_SRC_ROOT="${CGS_PORTALS_SRC:-./portals-src}"
declare -A SOURCES=(
  [cgm]="${CGM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/cgm}"
  [icm]="${ICM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/icm}"
  [igm]="${IGM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/igm}"
  [ism]="${ISM_PORTAL_SRC:-${PORTALS_SRC_ROOT}/ism}"
)

# Paths (relative to portals/) that HaloSight owns and the sync must not delete or overwrite.
# shortcut: kept until these changes are upstreamed to the sibling portal repos; then drop them from this list.
HALOSIGHT_KEEP=(
  "shared/js/progressive_lod.js"
  "cgm/js/viewer3d.js"
  "cgm/js/vizload.js"
  # LOD-window columns, strict shader patches and shader guards (#1567: the upstream portal repos do not have them yet)
  "cgm/js/raymarch.js"
  "icm/js/raymarch.js"
  "icm/js/viewer3d.js"
  "igm/js/raymarch.js"
  "igm/js/viewer3d.js"
  "ism/js/raymarch.js"
  "ism/js/viewer3d.js"
  # born in HaloSight, no upstream copy: a re-sync deletes portals/cgm and portals/shared wholesale
  "cgm/js/renderStudioCompat.js"
  "cgm/js/webgpu_engine.js"
  "shared/js/view3d_rules.js"
  "shared/js/svo_zoom_ladder.js"
  "shared/js/astroSplatStageController.js"
  "shared/js/gaussianSplatRenderer.js"
  "shared/js/gaussianSplatWebGPU.js"
)

DEDUP_ONLY=0
if [[ "${1:-}" == "--dedup-only" ]]; then
  DEDUP_ONLY=1
fi

if [[ "${DEDUP_ONLY}" -eq 0 ]]; then
  missing_sources=0
  for portal in cgm icm igm ism; do
    src="${SOURCES[$portal]}"
    if [[ ! -d "${src}" ]]; then
      echo "ERROR: Portal source not found for '${portal}': ${src}" >&2
      missing_sources=1
    fi
  done
  if [[ "${missing_sources}" -ne 0 ]]; then
    echo "HINT: Set CGS_PORTALS_SRC (or CGM_PORTAL_SRC / ICM_PORTAL_SRC / IGM_PORTAL_SRC / ISM_PORTAL_SRC) to valid portal source directories, or pass --dedup-only." >&2
    exit 1
  fi
  # HaloSight-owned files inside the synced trees: they have no upstream copy yet (progressive LOD, Wave 85A and
  # its fixes), so they are saved here and put back after the copy instead of being deleted by the re-sync.
  KEEP_DIR="$(mktemp -d)"
  trap 'rm -rf "${KEEP_DIR}"' EXIT
  for rel in "${HALOSIGHT_KEEP[@]}"; do
    if [[ -f "${PORTALS_DIR}/${rel}" ]]; then
      mkdir -p "${KEEP_DIR}/$(dirname "${rel}")"
      cp -p "${PORTALS_DIR}/${rel}" "${KEEP_DIR}/${rel}"
    fi
  done
  rm -rf "${PORTALS_DIR}/cgm" "${PORTALS_DIR}/icm" "${PORTALS_DIR}/igm" "${PORTALS_DIR}/ism" "${PORTALS_DIR}/shared"
  mkdir -p "${PORTALS_DIR}"
fi

restore_kept() {
  for rel in "${HALOSIGHT_KEEP[@]}"; do
    [[ -f "${KEEP_DIR}/${rel}" ]] || continue
    dst="${PORTALS_DIR}/${rel}"
    if [[ -f "${dst}" ]] && ! cmp -s "${dst}" "${KEEP_DIR}/${rel}"; then
      echo "WARNING: upstream changed ${rel}; keeping the HaloSight copy. Merge the upstream change into it by hand." >&2
    fi
    mkdir -p "$(dirname "${dst}")"
    cp -p "${KEEP_DIR}/${rel}" "${dst}"
    echo "Kept HaloSight-owned portals/${rel}"
  done
}

copy_portal() {
  local name="$1"
  local src="${SOURCES[$name]}"
  local dst="${PORTALS_DIR}/${name}"

  if [[ ! -d "${src}" ]]; then
    echo "ERROR: Portal source not found: ${src}" >&2
    exit 1
  fi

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

  # Install transparent local SSD Hugging Face cache hook into js/cgs-hf-cache.js
  cat > "${dst}/js/cgs-hf-cache.js" <<'EOF'
/* HaloSight: Transparent Local SSD Hugging Face Cache Proxy Hook */
(function () {
  if (typeof window === "undefined" || window.__CGS_HF_CACHE_HOOKED__) return;
  window.__CGS_HF_CACHE_HOOKED__ = true;

  var HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/";
  var origFetch = window.fetch.bind(window);

  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.indexOf(HF_PREFIX) === 0 && window.location.origin && window.location.origin.indexOf("http") === 0) {
        var proxied = window.location.origin + "/api/hf-cache?url=" + encodeURIComponent(url);
        if (typeof input === "string") {
          return origFetch(proxied, init);
        }
        var nextReq = new Request(proxied, input);
        return origFetch(nextReq, init);
      }
    } catch (_err) {
      // Fall through to native fetch on any unexpected input
    }
    return origFetch(input, init);
  };
})();
EOF

  # Inject <script src="js/cgs-hf-cache.js"></script> right after <head> in index.html
  python3 - "${dst}/index.html" <<'PY'
import sys
from pathlib import Path

p = Path(sys.argv[1])
html = p.read_text(encoding="utf-8")
tag = '<script src="js/cgs-hf-cache.js"></script>'
if tag not in html:
    if "<head>" in html:
        html = html.replace("<head>", "<head>\n" + tag, 1)
    else:
        html = tag + "\n" + html
    p.write_text(html, encoding="utf-8")
PY
}

dedup_portal_js() {
  echo ""
  echo "=== Deduplicating Byte-Identical Portal JS Modules (SHA-256) ==="
  python3 - "${PORTALS_DIR}" <<'PY'
import hashlib
import shutil
import sys
from collections import defaultdict
from pathlib import Path

portals_dir = Path(sys.argv[1])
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
    # If already present in portals/shared/js/ with matching hash, prune any remaining portal copy
    if name in existing_shared and existing_shared[name] in groups:
        canon_hash = existing_shared[name]
        matching = groups[canon_hash]
        sample_data = (shared_js / name).read_bytes()
        line_count = sample_data.count(b"\n") + (1 if sample_data and not sample_data.endswith(b"\n") else 0)
        for p in matching:
            (portals_dir / p / "js" / name).unlink()
            removed_copies += 1
            lines_saved += line_count
            bytes_saved += len(sample_data)
        continue

    best_h, best_portals = max(
        groups.items(),
        key=lambda kv: (len(kv[1]), -portals.index(kv[1][0])),
    )
    if len(best_portals) < 2:
        continue

    src = portals_dir / best_portals[0] / "js" / name
    dst = shared_js / name
    data = src.read_bytes()
    line_count = data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)

    shutil.copy2(src, dst)
    for p in best_portals:
        (portals_dir / p / "js" / name).unlink()

    saved_copies = len(best_portals) - 1
    shared_files += 1
    removed_copies += saved_copies
    lines_saved += line_count * saved_copies
    bytes_saved += len(data) * saved_copies
    print(f"  shared/js/{name:<22} <- {','.join(best_portals)} (saved {saved_copies}x, {line_count * saved_copies} lines)")

total_shared = len(list(shared_js.glob("*.js")))
print(
    f"Deduplicated {shared_files} new shared JS modules ({total_shared} total in portals/shared/js/): "
    f"removed {removed_copies} duplicate copies, saved {lines_saved} lines ({bytes_saved / 1024:.1f} KiB)."
)
PY
}

if [[ "${DEDUP_ONLY}" -eq 0 ]]; then
  for portal in cgm icm igm ism; do
    copy_portal "${portal}"
  done
  restore_kept
fi

dedup_portal_js

echo ""
echo "=== Synced Portal Bundle Sizes ==="
du -sh "${PORTALS_DIR}"/* "${PORTALS_DIR}"
