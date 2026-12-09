#!/usr/bin/env bash
# Fetch the pinned uv release (toolkits/envs/uv-pins.txt) and check its sha256.
#   scripts/fetch_uv.sh --archive [TARGET] DEST   keep the archive in DEST (the desktop app ships it
#                                                 in toolkits/envs and unpacks it on first install)
#   scripts/fetch_uv.sh --install [TARGET] DEST   put the uv binary in DEST (container images)
# TARGET is a Rust target triple (default: this machine); Linux always gets the static musl build.
set -euo pipefail
mode="${1:?usage: fetch_uv.sh --archive|--install [TARGET] DEST}"; shift
if [ "$#" -ge 2 ]; then target="$1"; shift; else target=""; fi
dest="${1:?missing DEST}"
pins="$(cd "$(dirname "$0")/.." && pwd)/toolkits/envs/uv-pins.txt"

if [ -z "$target" ]; then
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target=x86_64-unknown-linux-musl ;;
    Linux-aarch64|Linux-arm64) target=aarch64-unknown-linux-musl ;;
    Darwin-x86_64) target=x86_64-apple-darwin ;;
    Darwin-arm64) target=aarch64-apple-darwin ;;
    *) echo "fetch_uv.sh: no pinned uv for $(uname -sm); pass a target" >&2; exit 2 ;;
  esac
fi
target="${target/-linux-gnu/-linux-musl}"
case "$target" in *windows*) asset="uv-$target.zip" ;; *) asset="uv-$target.tar.gz" ;; esac

version="$(grep -v '^#' "$pins" | grep -v '^[[:space:]]*$' | head -n 1)"
line="$(grep -E "^[0-9a-f]{64}  $asset\$" "$pins" || true)"
[ -n "$line" ] || { echo "fetch_uv.sh: $asset is not pinned in $pins" >&2; exit 2; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 -o "$work/$asset" "https://github.com/astral-sh/uv/releases/download/$version/$asset"
if command -v sha256sum >/dev/null; then
  (cd "$work" && printf '%s\n' "$line" | sha256sum -c -)
else
  (cd "$work" && printf '%s\n' "$line" | shasum -a 256 -c -)
fi

mkdir -p "$dest"
case "$mode" in
  --archive) cp "$work/$asset" "$dest/" ;;
  --install)
    case "$asset" in
      *.zip) unzip -q -j -o "$work/$asset" uv.exe -d "$dest" ;;
      *) tar -xzf "$work/$asset" -C "$work" && install -m 0755 "$work/${asset%.tar.gz}/uv" "$dest/uv" ;;
    esac ;;
  *) echo "fetch_uv.sh: unknown mode $mode" >&2; exit 2 ;;
esac
echo "uv $version ($asset) -> $dest"
