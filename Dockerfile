# HaloSight — Production Multi-Stage Container Image
# Stages:
#   1. ui-builder   — Node 22 Vite + TypeScript production bundle (ui/dist)
#   2. rust-builder — Rust release build of cgs-server and cgs CLI
#   3. runtime      — Minimal Debian Bookworm slim runtime (non-root user)

# ---------------------------------------------------------------------------
# Stage 1: Build the WebGL2 / TypeScript UI bundle
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS ui-builder

WORKDIR /build/ui

COPY ui/package.json ui/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY ui/ ./
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Build the Rust cgs-server and cgs CLI release binaries
# ---------------------------------------------------------------------------
FROM rust:1.100.1-bookworm AS rust-builder

WORKDIR /build

COPY Cargo.toml Cargo.lock ./
COPY .cargo/ ./.cargo/
COPY crates/ ./crates/
COPY scripts/cgs_backends_probe.py ./scripts/cgs_backends_probe.py
COPY ui/src/data/catalog_901.json ./ui/src/data/catalog_901.json

RUN cargo build --locked --release --bin cgs-server --bin cgs

# ---------------------------------------------------------------------------
# Stage 3: Minimal non-root Debian slim runtime
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/halosight/venv \
    && /opt/halosight/venv/bin/pip install --no-cache-dir numpy==2.4.6 h5py==3.16.0 scipy==1.17.1 yt==4.4.4 \
    && groupadd --system --gid 10001 halosight \
    && useradd --system --uid 10001 --gid halosight --home-dir /app --shell /usr/sbin/nologin halosight

WORKDIR /app

COPY --from=rust-builder /build/target/release/cgs-server /usr/local/bin/cgs-server
COPY --from=rust-builder /build/target/release/cgs /usr/local/bin/cgs
COPY --from=ui-builder /build/ui/dist /app/ui/dist
COPY portals/ /app/portals/
COPY scripts/ /app/scripts/
COPY docs-site/ /app/docs-site/
COPY toolkits/ /app/toolkits/
COPY data/athena_units.json /app/data/athena_units.json
COPY LICENSE THIRD_PARTY_LICENSES.md USEOFDATA.md /app/

# Pinned, sha256-checked uv on PATH for the one-button toolkit environments.
RUN /app/scripts/fetch_uv.sh --install /usr/local/bin \
    && mkdir -p /app/.cgs-cache \
    && chown -R halosight:halosight /app

ENV CGS_BIND="0.0.0.0:8790" \
    CGS_UI_DIR="/app/ui/dist" \
    CGS_PORTALS_DIR="/app/portals" \
    CGS_SCRIPTS_DIR="/app/scripts" \
    CGS_TOOLKITS_DIR="/app/toolkits" \
    CGS_HDF5_BRIDGE="/app/scripts/hdf5_mmap_bridge.py" \
    CGS_CATALOG_BRIDGE="/app/scripts/tng_catalog_bridge.py" \
    CGS_TNG_SPECTRA_BRIDGE="/app/scripts/tng_spectra_bridge.py" \
    CGS_DOCS_DIR="/app/docs-site" \
    CGS_PYTHON="/opt/halosight/venv/bin/python" \
    PATH="/opt/halosight/venv/bin:${PATH}" \
    CGS_CACHE_DIR="/app/.cgs-cache" \
    RUST_LOG="info"

EXPOSE 8790

USER halosight

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD port="${CGS_BIND##*:}"; port="${port:-8790}"; if [ -n "${CGS_AUTH_TOKEN:-}" ]; then curl -fsS -H "Authorization: Bearer ${CGS_AUTH_TOKEN}" "http://127.0.0.1:${port}/api/health"; else curl -fsS "http://127.0.0.1:${port}/api/health"; fi || exit 1

ENTRYPOINT ["/usr/local/bin/cgs-server"]
