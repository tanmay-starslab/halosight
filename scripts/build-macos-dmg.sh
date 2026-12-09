#!/usr/bin/env bash
# Build a native macOS .dmg installer for HaloSight in one command,
# and optionally upload the resulting .dmg to a GitHub Release tag.
#
# Usage:
#   ./scripts/build-macos-dmg.sh
#   ./scripts/build-macos-dmg.sh --upload v0.6.0
#   ./scripts/build-macos-dmg.sh --target aarch64-apple-darwin --upload v0.6.0

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

UPLOAD_TAG=""
TARGET_TRIPLE=""
SKIP_UI=0

usage() {
  cat <<'EOF'
Usage: scripts/build-macos-dmg.sh [OPTIONS]

Build the HaloSight frontend (ui/dist) and package a native macOS .dmg via
`cargo tauri build --bundles dmg` in `src-tauri/`.

Options:
  --upload <tag>     Upload the built .dmg to GitHub Release <tag> via `gh release upload`
  --target <triple>  Optional Rust target triple (e.g. aarch64-apple-darwin, x86_64-apple-darwin, universal-apple-darwin)
  --skip-ui          Skip `npm ci && npm run build` and reuse existing `ui/dist`
  -h, --help         Show this help message and exit
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --upload)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "Error: --upload requires a release tag (e.g. --upload v0.6.0)." >&2
        exit 1
      fi
      UPLOAD_TAG="$2"
      shift 2
      ;;
    --target)
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "Error: --target requires a Rust target triple." >&2
        exit 1
      fi
      TARGET_TRIPLE="$2"
      shift 2
      ;;
    --skip-ui)
      SKIP_UI=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: scripts/build-macos-dmg.sh must be run on macOS (Darwin)." >&2
  exit 1
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "Error: required command 'cargo' not found in PATH." >&2
  exit 1
fi

if [[ "${SKIP_UI}" -eq 0 ]] && ! command -v npm >/dev/null 2>&1; then
  echo "Error: required command 'npm' not found in PATH." >&2
  exit 1
fi

if ! cargo tauri --version >/dev/null 2>&1; then
  echo "Error: 'cargo tauri' CLI not found. Install it with: cargo install tauri-cli --version '^2'" >&2
  exit 1
fi

if [[ -n "${UPLOAD_TAG}" ]] && ! command -v gh >/dev/null 2>&1; then
  echo "Error: --upload requires the GitHub CLI ('gh') to be installed and authenticated." >&2
  exit 1
fi

if [[ "${SKIP_UI}" -eq 0 ]]; then
  echo "==> [1/2] Building frontend bundle (ui/dist)..."
  (
    cd "${REPO_ROOT}/ui"
    npm ci --no-audit --no-fund
    npm run build
  )
else
  if [[ ! -d "${REPO_ROOT}/ui/dist" ]]; then
    echo "Error: --skip-ui was passed, but ${REPO_ROOT}/ui/dist does not exist." >&2
    exit 1
  fi
  echo "==> [1/2] Reusing existing ui/dist (--skip-ui)..."
fi

echo "==> [2/2] Building native macOS .dmg via cargo tauri..."
TAURI_ARGS=(build --bundles dmg --config '{"build":{"beforeBuildCommand":null}}')
if [[ -n "${TARGET_TRIPLE}" ]]; then
  TAURI_ARGS+=(--target "${TARGET_TRIPLE}")
fi
TAURI_ARGS+=(-- --locked)

# Distributed DMGs keep each target's default CPU: a set RUSTFLAGS (even empty) overrides the
# x86-64-v2 default in .cargo/config.toml, which would drop pre-Nehalem Intel Macs.
export RUSTFLAGS="${RUSTFLAGS-}"

(
  cd "${REPO_ROOT}/src-tauri"
  cargo tauri "${TAURI_ARGS[@]}"
)

if [[ -n "${CARGO_TARGET_DIR:-}" ]]; then
  case "${CARGO_TARGET_DIR}" in
    /*) TARGET_ROOT="${CARGO_TARGET_DIR}" ;;
    *)  TARGET_ROOT="${REPO_ROOT}/src-tauri/${CARGO_TARGET_DIR}" ;;
  esac
else
  TARGET_ROOT="${REPO_ROOT}/src-tauri/target"
fi
if [[ -n "${TARGET_TRIPLE}" ]]; then
  DMG_DIR="${TARGET_ROOT}/${TARGET_TRIPLE}/release/bundle/dmg"
else
  DMG_DIR="${TARGET_ROOT}/release/bundle/dmg"
fi

shopt -s nullglob
DMG_FILES=("${DMG_DIR}"/*.dmg)
shopt -u nullglob

if [[ "${#DMG_FILES[@]}" -eq 0 ]]; then
  echo "Error: no .dmg files found in ${DMG_DIR}" >&2
  exit 1
fi

echo "==> Built macOS installer(s):"
for dmg in "${DMG_FILES[@]}"; do
  ls -lh "${dmg}"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${dmg}"
  fi
done

if [[ -n "${UPLOAD_TAG}" ]]; then
  echo "==> Uploading .dmg asset(s) to GitHub release '${UPLOAD_TAG}'..."
  (
    cd "${REPO_ROOT}"
    gh release upload "${UPLOAD_TAG}" "${DMG_FILES[@]}" --clobber
  )
  echo "==> Upload complete for release '${UPLOAD_TAG}'."
fi
