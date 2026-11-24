#!/usr/bin/env bash
set -euo pipefail

# Reproducible sync script: copies ONLY the lightweight production web code,
# metadata, and CLOUDY LUTs from the 4 sibling portal repos (read-only!) into
# cosmic-gas-studio/portals/{cgm,icm,igm,ism}/ while keeping total size < 15 MB.
# Multi-GB 3D cubes, sightline .bin archives, and MediaPipe weights are streamed
# on demand and cached on local SSD by cgs-server (/api/hf-cache & portal fallback).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORTALS_DIR="${REPO_ROOT}/portals"

declare -A SOURCES=(
  [cgm]="/scratch/tsingh65/cgm_work/scratch/hfpolish/docs/tng50"
  [icm]="/scratch/tsingh65/icm-atlas/docs/tng50"
  [igm]="/scratch/tsingh65/igm-atlas/docs/igm"
  [ism]="/scratch/tsingh65/ism-absorber-explorer/docs/ism"
)

rm -rf "${PORTALS_DIR}"
mkdir -p "${PORTALS_DIR}"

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
/* Cosmic Gas Studio: Transparent Local SSD Hugging Face Cache Proxy Hook */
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

for portal in cgm icm igm ism; do
  copy_portal "${portal}"
done

echo ""
echo "=== Synced Portal Bundle Sizes ==="
du -sh "${PORTALS_DIR}"/* "${PORTALS_DIR}"
