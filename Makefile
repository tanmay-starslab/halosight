# HaloSight — Developer & Verification Makefile
# Run `make help` for available targets.

SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help

CARGO ?= cargo
NPM ?= npm
PYTHON ?= python3
PORT ?= 8790
QA_PORT ?= 8799
SNAPSHOT ?= demo-cgm
QA_OUT ?= qa-gallery

.PHONY: help setup dev check test qa bench desktop icons clean

help:
	@echo "HaloSight — Makefile Targets"
	@echo "  make setup    Install UI dependencies and build release workspace + UI bundle"
	@echo "  make dev      Build UI if needed and start cgs-server on http://127.0.0.1:$(PORT)"
	@echo "  make check    Run local CI checks: workspace + src-tauri clippy/test, ui build+test, invariants, pytest, release readiness, 3DGS gate"
	@echo "  make test     Run Rust workspace tests and clippy lints"
	@echo "  make qa       Run 69-step Playwright visual regression, a11y & SSD cache suite"
	@echo "  make bench    Run release-mode cgs-cli physics & voxelization benchmarks"
	@echo "  make desktop  Build native Tauri 2.0 desktop installer bundle"
	@echo "  make icons    Regenerate native OS app icons (PNG, ICO, ICNS) from HaloSight artwork"
	@echo "  make clean    Remove build artifacts (target/, src-tauri/target/, ui/dist/, qa-gallery/)"

setup:
	cd ui && $(NPM) ci && $(NPM) run build
	$(CARGO) build --release --workspace

dev:
	@if [ ! -d ui/dist ]; then cd ui && $(NPM) ci && $(NPM) run build; fi
	CGS_BIND=127.0.0.1:$(PORT) CGS_UI_DIR=ui/dist CGS_SNAPSHOT=$(SNAPSHOT) $(CARGO) run --release --bin cgs-server

check:
	$(CARGO) clippy --locked --workspace --all-targets -- -D warnings
	$(CARGO) test --locked --workspace
	cd ui && $(NPM) run build && $(NPM) test
	$(CARGO) clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
	$(CARGO) test --locked --manifest-path src-tauri/Cargo.toml
	$(PYTHON) scripts/audit_ui_invariants.py
	$(PYTHON) -m pytest -q scripts/tests python/cgs_client/tests scripts/test_cgs_live_client.py
	$(PYTHON) scripts/verify_release_readiness.py
	$(PYTHON) scripts/benchmark_astro_3dgs.py --counts 2000 --ratios 1 4 16 --grid-size 64 --json-out /tmp/astro3dgs-ci-bench.json
	$(PYTHON) scripts/generate_ac_paper_figures.py --bench-json /tmp/astro3dgs-ci-bench.json --out-dir /tmp/astro3dgs-ci-figures --quiet

test:
	$(CARGO) clippy --locked --workspace --all-targets -- -D warnings
	$(CARGO) test --locked --workspace

qa:
	@if [ ! -d ui/dist ]; then cd ui && $(NPM) run build; fi
	$(CARGO) build --release --bin cgs-server
	$(PYTHON) scripts/qa_visual_suite.py --port $(QA_PORT) --out-dir $(QA_OUT)

bench:
	$(CARGO) build --release --bin cgs
	./target/release/cgs bench --cells 200000 --resolution 128

desktop:
	cd src-tauri && $(CARGO) tauri build

icons:
	$(PYTHON) scripts/generate_icons.py

clean:
	$(CARGO) clean
	rm -rf src-tauri/target ui/dist $(QA_OUT)
